import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick, setTimeout as wait } from 'node:timers/promises'
import { createLogger, currentTrace } from 'trace-please'

function collector(options = {}) {
  const reports = []
  const logger = createLogger({ reporter: report => reports.push(report), ...options })
  return { logger, reports }
}

test('explicit handles record a history independently of the final state', async () => {
  const { logger, reports } = collector({ redact: ['email'] })
  const input = { user: { id: 7, email: 'private' } }
  const root = logger.start('publish', input)
  const network = root.start('upload', { attempt: 1 })
  assert.equal(currentTrace(), undefined)
  input.user.id = 8
  const error = new Error('timeout')
  network.start('put').fail(error)
  network.event('retry', { delayMs: 50 })
  network.set({ attempt: 2 })
  network.start('put').end({ status: 200 })
  network.end()
  root.end({ published: true })
  root.end({ published: false })
  root.fail(error)
  network.set({ attempt: 3 })
  assert.equal(reports.length, 0)
  assert.equal(await logger.flush(), true)
  assert.equal(reports.length, 1)
  const [report] = reports
  assert.equal(report.traceId, root.traceId)
  assert.equal(network.traceId, root.traceId)
  assert.equal(report.status, 'ok')
  assert.deepEqual(report.context, { user: { id: 7, email: '[REDACTED]' }, published: true })
  const [storage] = report.children
  assert.deepEqual(storage.context, { attempt: 2 })
  assert.deepEqual(
    storage.children.map(n => n.status ?? n.name),
    ['error', 'retry', 'ok'],
  )
  assert.equal(storage.children[0].error.message, 'timeout')
  assert.equal(storage.children[1].context.delayMs, 50)
  assert.equal(storage.children[2].context.status, 200)
  assert.ok(storage.startMs >= 0 && report.durationMs >= storage.durationMs)
})

test('overlapping requests and parallel steps keep independent async contexts', async () => {
  const { logger, reports } = collector()
  const work = async (index, name) => {
    await tick()
    currentTrace().set({ index, name })
    return name
  }
  const results = await Promise.all(
    Array.from({ length: 32 }, (_, index) =>
      logger.trace('request', async log => {
        assert.equal(currentTrace(), log)
        log.set({ index })
        const names = await Promise.all([
          log.step('db', () => work(index, 'db')),
          log.step('api', () => work(index, 'api')),
        ])
        assert.equal(currentTrace(), log)
        return names.join('/')
      }),
    ),
  )
  assert.equal(currentTrace(), undefined)
  assert.ok(results.every(value => value === 'db/api'))
  await logger.flush()
  assert.equal(new Set(reports.map(r => r.traceId)).size, 32)
  for (const { context, children } of reports) {
    assert.deepEqual(
      children.map(n => n.context),
      [
        { index: context.index, name: 'db' },
        { index: context.index, name: 'api' },
      ],
    )
  }
})

test('an unawaited step is marked pending without cancelling work or mutating a finished report', async () => {
  const { logger, reports } = collector()
  let release
  const waitForParent = new Promise(resolve => {
    release = resolve
  })
  let child
  await logger.trace('parent', log => {
    child = log.step('detached', async inner => {
      await waitForParent
      assert.equal(currentTrace(), undefined)
      inner.event('too late')
      return 42
    })
  })
  await logger.flush()
  const before = structuredClone(reports)
  release()
  assert.equal(await child, 42)
  assert.deepEqual(reports, before)
  assert.equal(reports[0].children[0].status, 'pending')
})

test('filters consider final outcomes, with all failures kept even at zero sampling', async () => {
  for (const options of [{ mode: 'errors' }, { sampleRate: 0 }, { mode: 'slow', slowMs: 60_000 }]) {
    const { logger, reports } = collector(options)
    const recovered = logger.start('recovered')
    recovered.start('retry').fail(new Error('first attempt'))
    recovered.end()
    logger.start('failed').fail(new Error('failed'))
    await logger.flush()
    assert.deepEqual(
      reports.map(r => r.name),
      ['failed'],
    )
  }
  const { logger, reports } = collector({ mode: 'slow', slowMs: 1 })
  await logger.trace('slow', () => wait(5))
  await logger.flush()
  assert.equal(reports[0].name, 'slow')
})

test('limits bound recording without skipping real work', async () => {
  const { logger, reports } = collector({ maxEntries: 2, maxBytes: 64 })
  let calls = 0
  const value = await logger.trace('upload', async log => {
    log.event('one')
    log.event('two')
    log.event('three')
    log.set({ large: 'a'.repeat(1024) })
    return log.step('extra', child => child.step('more', () => ++calls))
  })
  assert.equal(calls, 1)
  assert.equal(value, 1)
  await logger.flush()
  assert.equal(reports[0].children.length, 2)
  assert.ok(reports[0].dropped >= 3)
  assert.ok(reports[0].context.large.length < 64)
})

test('excessive nesting stops recording at the depth limit', async () => {
  const { logger, reports } = collector()
  const log = logger.start('deep')
  let active = log
  for (let i = 0; i < 1000; i++) active = active.start('nested')
  log.end()
  await logger.flush()
  assert.ok(reports[0].dropped > 0)
  let depth = 0
  for (let node = reports[0]; node.children.length > 0; node = node.children[0]) depth++
  assert.equal(depth, 24)
})

test('exhausted metadata cannot evict the terminal error', async () => {
  const { logger, reports } = collector({ maxBytes: 1024 })
  const log = logger.start('images')
  log.set({ payload: 'x'.repeat(4096) })
  const reason = new Error('Unable to write image')
  log.start('put').fail(reason)
  log.fail(reason)
  await logger.flush()
  assert.equal(reports[0].error.message, reason.message)
  assert.ok(reports[0].dropped > 0)
})
