import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { currentTrace } from 'trace-please'
import { createRustLogger } from 'trace-please/rust'

const executable = 'trace-please-engine' + (process.platform === 'win32' ? '.exe' : '')
const installed = existsSync(new URL('../bin/' + executable, import.meta.url))
const real = { skip: installed ? false : 'Build the Rust engine first', timeout: 15000 }
const signals = { ...real, skip: real.skip || process.platform === 'win32' }

function signalWorker(logger, signal) {
  const pid = logger.pid
  assert.ok(Number.isInteger(pid) && pid > 1 && pid !== process.pid)
  process.kill(pid, signal)
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trace-please-'))
  const destination = join(dir, 'traces with spaces.ndjson')
  const loggers = []
  t.after(async () => {
    try {
      for (const logger of loggers) await logger.close(1000)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  function open(options = {}) {
    const logger = createRustLogger({ destination, ...options })
    loggers.push(logger)
    return logger
  }
  function read(compression = 'none') {
    const bytes = readFileSync(destination)
    const text = (compression === 'gzip' ? gunzipSync(bytes) : bytes).toString('utf8')
    assert.ok(text.endsWith('\n'))
    assert.ok(!text.includes('sensitive-value'))
    return text
      .slice(0, -1)
      .split('\n')
      .map(line => JSON.parse(line))
  }
  return { open, read, dir, destination }
}

for (const compression of ['none', 'gzip']) {
  test(`Rust ${compression} flush yields readable batches and appends across workers`, real, async t => {
    const { open, read } = fixture(t)
    const options = { compression, batchSize: 2, redact: ['contact'] }
    const first = open(options)
    const ids = []
    for (let index = 0; index < 5; index++) {
      const log = first.start('upload\t"📷"\n', { index, contact: 'sensitive-value' })
      ids.push(log.traceId)
      log.event('checked', { headers: { 'X-API-Key': 'sensitive-value' } })
      log.start('resize').end({ bytes: 42n })
      log.end()
    }
    assert.ok(await first.flush(5000))
    const reports = read(compression)
    assert.deepEqual(
      reports.map(r => r.traceId),
      ids,
    )
    for (const [index, report] of reports.entries()) {
      assert.equal(report.name, 'upload\t"📷"\n')
      assert.equal(report.kind, 'step')
      assert.equal(report.status, 'ok')
      assert.equal(report.startMs, 0)
      assert.ok(report.durationMs >= 0)
      assert.ok(Number.isFinite(Date.parse(report.startedAt)))
      assert.equal(report.dropped, 0)
      assert.equal(Object.hasOwn(report, 'error'), false)
      assert.deepEqual(report.context, { index, contact: '[REDACTED]' })
      assert.deepEqual(report.children[0].context.headers, { 'X-API-Key': '[REDACTED]' })
      assert.deepEqual(report.children[1].context, { bytes: '42' })
    }
    assert.equal(first.stats().deliveredReports, 5)
    assert.equal(first.stats().pendingReports, 0)
    assert.ok(await first.close())
    assert.ok(await first.close())

    const second = open(options)
    second.start('appended').end()
    assert.ok(await second.close(5000))
    const all = read(compression)
    assert.deepEqual(all.slice(0, 5), reports)
    assert.equal(all.length, 6)
    assert.equal(all[5].name, 'appended')
  })
}

test('Rust delivery preserves the application error and the original nested trace', real, async t => {
  const { open, read } = fixture(t)
  const logger = open({ mode: 'errors' })
  const error = new Error('decode\tfailed\n📷', { cause: new TypeError('invalid JPEG') })
  logger.start('filtered').end()
  const log = logger.start('upload', { file: 'hero.jpg' })
  log.event('validated')
  await assert.rejects(
    log.run('thumbnail', async () => {
      await Promise.resolve()
      currentTrace()?.set({ width: 480 })
      throw error
    }),
    e => e === error,
  )
  assert.ok(await logger.close(5000))
  const reports = read()
  assert.equal(reports.length, 1)
  const [report] = reports
  assert.equal(report.traceId, log.traceId)
  assert.equal(report.status, 'error')
  assert.equal(report.error.stack, error.stack)
  assert.equal(report.error.cause.name, 'TypeError')
  assert.equal(report.children[0].name, 'validated')
  assert.equal(report.children[1].context.width, 480)
  assert.equal(report.children[1].errorRef, 'root')
  assert.equal(logger.stats().droppedReports, 0)
})

test('Rust queue sheds excess reports and recovers capacity after acknowledgments', real, async t => {
  const { open, read } = fixture(t)
  const logger = open({ maxPending: 2, batchSize: 2 })
  for (const name of ['one', 'two', 'overflow']) logger.start(name).end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.stats().droppedReports, 1)
  logger.start('accepted').end()
  assert.ok(await logger.close(5000))
  assert.deepEqual(
    read().map(report => report.name),
    ['one', 'two', 'accepted'],
  )
  assert.equal(logger.stats().deliveredReports, 3)
  assert.equal(logger.stats().pendingReports, 0)
})

test('Rust transport splits batches at the frame byte limit with no lost reports', real, async t => {
  const { open, read } = fixture(t)
  const count = 200
  const logger = open({ maxPending: count, batchSize: count })
  // 200 × 11 × 2,048 UTF-8 bytes exceeds the 4 MiB protocol limit, even before metadata.
  const payload = Array(11).fill('📷'.repeat(512))
  for (let i = 0; i < count; i++) logger.start('large', { i, payload }).end()
  assert.ok(await logger.close(10000))
  const reports = read()
  assert.equal(reports.length, count)
  for (const [i, report] of reports.entries()) {
    assert.equal(report.context.i, i)
    assert.deepEqual(report.context.payload, payload)
  }
  assert.equal(logger.stats().droppedReports, 0)
})

test('disabled Rust logging leaves application work intact without spawning', async t => {
  const { open, destination } = fixture(t)
  const logger = open({ enabled: false })
  const result = {}
  assert.equal(await logger.trace('save', () => result), result)
  assert.equal(logger.pid, undefined)
  assert.ok(await logger.close())
  assert.equal(existsSync(destination), false)
})

for (const failure of ['missing binary', 'unwritable destination']) {
  test(
    `Rust ${failure} cannot mask a result or rejection`,
    failure === 'missing binary' ? { timeout: 10000 } : real,
    async t => {
      const { open, dir } = fixture(t)
      const logger = open({
        ...(failure === 'missing binary' ? { binaryPath: join(dir, 'missing') } : { destination: dir }),
        onReporterError: async () => {
          throw new Error('diagnostic hook failed')
        },
      })
      const result = {}
      assert.equal(await logger.trace('save', () => result), result)
      const error = new Error('application failure')
      await assert.rejects(
        logger.trace('update', async () => {
          throw error
        }),
        e => e === error,
      )
      assert.ok(await logger.flush(5000))
      const stats = logger.stats()
      assert.equal(stats.droppedReports, 2)
      assert.equal(stats.deliveredReports, 0)
      assert.equal(stats.pendingReports, 0)
      assert.ok(stats.internalErrors > 0)
    },
  )
}

test('a crashed worker loses only unacknowledged reports and never replays a write', signals, async t => {
  const { open, read } = fixture(t)
  const logger = open()
  logger.start('acknowledged').end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.stats().deliveredReports, 1)
  signalWorker(logger, 'SIGKILL')
  let writes = 0
  assert.equal(await logger.trace('lost', () => ++writes), 1)
  assert.ok(await logger.flush(5000))
  assert.equal(await logger.trace('after crash', () => ++writes), 2)
  assert.ok(await logger.flush(5000))
  assert.equal(writes, 2)
  assert.equal(logger.stats().droppedReports, 2)
  assert.equal(logger.stats().pendingReports, 0)
  assert.deepEqual(
    read().map(r => r.name),
    ['acknowledged'],
  )
})

test('a stalled worker never holds up application work and close has a deadline', signals, async t => {
  const { open } = fixture(t)
  const logger = open({ ackTimeoutMs: 10000 })
  logger.start('ready').end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.stats().deliveredReports, 1)
  signalWorker(logger, 'SIGSTOP')
  assert.equal(await logger.trace('still runs', () => 42), 42)
  assert.equal(await logger.flush(20), false)
  assert.equal(await logger.close(50), false)
  assert.equal(logger.stats().droppedReports, 1)
  assert.equal(logger.stats().pendingReports, 0)
})

test('one oversized report does not poison the rest of its batch', real, async t => {
  const { open, read } = fixture(t)
  const logger = open({ maxBytes: 8 * 1024 * 1024 })
  const payload = Array(50).fill(Array(50).fill('x'.repeat(2048)))
  logger.start('before').end()
  logger.start('too large', { payload }).end()
  logger.start('after').end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.stats().droppedReports, 1)
  assert.equal(logger.stats().deliveredReports, 2)
  assert.deepEqual(
    read().map(report => report.name),
    ['before', 'after'],
  )
})

test('a worker that stops acknowledging batches is retired automatically', signals, async t => {
  const { open } = fixture(t)
  const logger = open({ ackTimeoutMs: 500 })
  logger.start('ready').end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.stats().deliveredReports, 1)
  signalWorker(logger, 'SIGSTOP')
  logger.start('unacknowledged').end()
  assert.ok(await logger.flush(5000))
  assert.equal(logger.pid, undefined)
  assert.equal(logger.stats().droppedReports, 1)
  assert.ok(logger.stats().internalErrors > 0)
  assert.equal(await logger.trace('no worker', () => 7), 7)
  assert.equal(logger.stats().droppedReports, 2)
})
