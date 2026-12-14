import assert from 'node:assert/strict'
import test from 'node:test'
import { createLogger, currentTrace, formatTrace } from 'trace-please'
import { createLogger as createBrowserLogger } from 'trace-please/browser'

for (const style of ['throw', 'reject']) {
  test(
    'required resize captures a ' + style + ' without intervention and preserves error identity',
    async () => {
      const reports = []
      const logger = createLogger({ mode: 'errors', reporter: report => reports.push(report) })
      const original = new TypeError('resize failed', { cause: new Error('jpeg') })
      let calls = 0
      function resize(file, width) {
        calls++
        assert.equal(file, 'a.jpg')
        currentTrace().set({ width })
        if (style === 'throw') throw original
        return Promise.reject(original)
      }
      const log = logger.start('upload', { filename: 'a.jpg' })
      log.event('validated')
      const sibling = log.start('parallel')
      const parent = log.start('pipeline')
      await assert.rejects(parent.run('thumbnail', resize, 'a.jpg', 480), err => err === original)
      sibling.end()
      log.end()
      assert.equal(currentTrace(), undefined)
      assert.equal(calls, 1)
      assert.equal(reports.length, 0)
      assert.ok(await logger.flush())
      assert.equal(reports.length, 1)
      const [report] = reports
      assert.equal(report.status, 'error')
      assert.equal(report.context.filename, 'a.jpg')
      assert.equal(report.children[0].name, 'validated')
      assert.equal(report.children[1].status, 'pending')
      const pipeline = report.children[2]
      assert.equal(pipeline.status, 'error')
      const thumbnail = pipeline.children[0]
      assert.equal(thumbnail.context.width, 480)
      assert.equal(thumbnail.status, 'error')
      assert.equal(thumbnail.errorRef, 'root')
      assert.equal(pipeline.errorRef, 'root')
      assert.equal(report.error.cause.message, 'jpeg')
      const json = JSON.stringify(report)
      assert.equal(json.split(JSON.stringify(original.stack)).length, 2)
      const tree = formatTrace(JSON.parse(json))
      assert.equal(tree.match(/TypeError: resize failed/g).length, 1)
      assert.match(tree, /Caused by Error: jpeg/)
      assert.equal(report.error.stack, original.stack)
    },
  )
}

test('successful run keeps the root open and a handled step can still be retried', async () => {
  const reports = []
  const logger = createLogger({ reporter: report => reports.push(report) })
  const log = logger.start('upload')
  const id = log.traceId
  await assert.rejects(
    log.step('retryable', async () => {
      throw new Error('retry')
    }),
  )
  const output = { name: 'result' }
  assert.equal(await log.run('retry', x => x, output), output)
  log.event('success')
  log.end()
  await logger.flush()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].status, 'ok')
  assert.equal(reports[0].traceId, id)
  assert.deepEqual(
    reports[0].children.map(n => n.status ?? n.name),
    ['error', 'ok', 'success'],
  )
})

test('terminal failure is reported after a child exceeds the recording limit', async () => {
  const reports = []
  const logger = createLogger({ maxEntries: 0, reporter: report => reports.push(report) })
  const log = logger.start('upload')
  await assert.rejects(
    log.run('too many', () => Promise.reject('offline')),
    err => err === 'offline',
  )
  await logger.flush()
  assert.equal(reports[0].error.message, 'offline')
  assert.equal(reports[0].dropped, 1)
})

test('disabled traces run application code once and suppress their ambient context', async () => {
  let calls = 0
  const reports = []
  const logger = createLogger({ enabled: false, reporter: report => reports.push(report) })
  const outer = createLogger({ reporter: () => {} })
  await outer.trace('active', async parent => {
    assert.equal(currentTrace(), parent)
    const log = logger.start('disabled')
    assert.equal(log.traceId, '')
    assert.equal(
      await log.run('write', () => {
        assert.equal(currentTrace(), undefined)
        return ++calls
      }),
      1,
    )
    assert.equal(currentTrace(), parent)
    const e = new Error('failure')
    await assert.rejects(
      log.run('fail', () => {
        throw e
      }),
      err => err === e,
    )
    log.end()
  })
  await outer.flush()
  await logger.flush()
  assert.deepEqual(reports, [])
})

test('a failing reporter cannot clobber an automatic failure in the browser entry', async () => {
  const reports = []
  const logger = createBrowserLogger({
    reporter(report) {
      reports.push(report)
      throw new Error('reporter failed')
    },
  })
  const reason = new Error('codec unavailable')
  await assert.rejects(
    logger.start('upload').run('resize', () => Promise.reject(reason)),
    e => e === reason,
  )
  await logger.flush()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].error.message, reason.message)
  assert.equal(logger.stats().droppedReports, 1)
})

test('batched delivery releases completed slots even when a sibling stalls', async () => {
  let release
  const held = new Promise(resolve => {
    release = resolve
  })
  const names = []
  const logger = createLogger({
    maxPending: 3,
    reporter(report) {
      names.push(report.name)
      if (report.name === 'held') return held
      if (report.name === 'broken') throw new Error('boom')
    },
  })
  for (const name of ['held', 'broken', 'ok', 'overflow']) logger.start(name).end()
  assert.equal(await logger.flush(10), false)
  logger.start('accepted').end()
  release()
  assert.ok(await logger.flush())
  assert.deepEqual(names, ['held', 'broken', 'ok', 'accepted'])
  assert.deepEqual(logger.stats(), { internalErrors: 1, droppedReports: 2 })
})

test('only the first terminal failure wins across parallel branches', async () => {
  const reports = []
  const logger = createLogger({ reporter: r => reports.push(r) })
  const root = logger.start('parallel')
  const results = await Promise.allSettled([
    root.run('a', async () => {
      throw new Error('first')
    }),
    root.run('b', async () => {
      throw new Error('second')
    }),
  ])
  assert.deepEqual(
    results.map(result => result.reason.message),
    ['first', 'second'],
  )
  await logger.flush()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].error.message, 'first')
  assert.deepEqual(
    reports[0].children.map(n => n.status),
    ['error', 'pending'],
  )
})
