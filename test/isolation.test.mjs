import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createLogger } from 'trace-please'
import { makeLogger } from '../dist/core.js'

test('manual work keeps its identity and returns before the reporter runs', async () => {
  const calls = []
  const logger = createLogger({
    reporter() {
      calls.push('report')
      throw new Error('broken')
    },
  })
  const value = { id: 12 }
  function save() {
    const log = logger.start('save')
    calls.push('save')
    log.end({ id: value.id })
    return value
  }
  assert.equal(save(), value)
  assert.deepEqual(calls, ['save'])
  assert.equal(await logger.flush(), true)
  assert.deepEqual(calls, ['save', 'report'])
  assert.deepEqual(logger.stats(), { internalErrors: 1, droppedReports: 1 })
})

test('throwing sinks, rejected promises and broken error hooks cannot mask a result or an error', async () => {
  for (const reporter of [
    () => {
      throw new Error('sync failure')
    },
    async () => {
      throw new Error('async failure')
    },
  ]) {
    const logger = createLogger({
      reporter,
      onReporterError: async () => {
        throw new Error('broken hook')
      },
    })
    const value = { saved: true }
    const original = new Error('constraint violation')
    assert.equal(await logger.trace('ok', () => value), value)
    await assert.rejects(
      logger.trace('bad', log =>
        log.step('save', () => {
          throw original
        }),
      ),
      e => e === original,
    )
    await assert.rejects(
      logger.trace('primitive', () => Promise.reject('original')),
      e => e === 'original',
    )
    await logger.flush()
    assert.deepEqual(logger.stats(), { internalErrors: 6, droppedReports: 3 })
  }
})

test(
  'a stalled reporter is bounded and never awaited in the application path',
  { timeout: 1000 },
  async () => {
    let finish
    const blocked = new Promise(resolve => {
      finish = resolve
    })
    const logger = createLogger({ maxPending: 1, reporter: () => blocked })
    assert.equal(await logger.trace('held', () => 'ok'), 'ok')
    await tick()
    assert.equal(await logger.trace('overflow', () => 22), 22)
    assert.equal(await logger.flush(5), false)
    assert.equal(logger.stats().droppedReports, 1)
    finish()
    assert.equal(await logger.flush(), true)
    logger.start('accepted again').end()
    await logger.flush()
    assert.equal(logger.stats().droppedReports, 1)
  },
)

test('failed configuration or trace setup yields a usable no-op logger', async () => {
  let calls = 0
  for (const options of [
    {
      get redact() {
        throw new Error('cannot read config')
      },
    },
    {
      redact: new Proxy([], {
        get() {
          throw new Error('bad setting')
        },
      }),
    },
  ]) {
    const logger = createLogger(options)
    const log = logger.start('start')
    log.start('child').end()
    log.event('event')
    log.fail('error')
    const value = await logger.trace('action', log => log.step('save', () => ++calls))
    assert.equal(value, calls)
    assert.ok(logger.stats().internalErrors > 0)
  }
  assert.equal(calls, 2)
})

test('a context manager that breaks before or after starting never duplicates a write', async () => {
  for (const entered of [true, false]) {
    let writes = 0
    const logger = makeLogger(
      { reporter: () => {} },
      (_, run) => {
        if (entered) run()
        throw new Error('async scope unavailable')
      },
      setImmediate,
    )
    const result = await logger.trace('order', log => log.step('insert', async () => ++writes))
    assert.equal(result, 1)
    const original = new Error('db down')
    await assert.rejects(
      logger.trace('order', () => {
        writes++
        throw original
      }),
      e => e === original,
    )
    assert.equal(writes, 2)
    await logger.flush()
    assert.equal(logger.stats().internalErrors, 3)
  }
})

test('broken scheduler and malformed snapshots never escape logging calls', async () => {
  const logger = makeLogger(
    {},
    (_, run) => run(),
    () => {
      throw new Error('scheduler failed')
    },
  )
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  const root = logger.start('input', proxy)
  root.set({ proxy })
  root.event('unreadable', proxy)
  root.start('cause').fail(proxy)
  root.fail(proxy)
  await logger.flush()
  assert.equal(logger.stats().droppedReports, 1)
})
