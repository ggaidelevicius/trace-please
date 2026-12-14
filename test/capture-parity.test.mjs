import assert from 'node:assert/strict'
import test from 'node:test'
import { createLogger } from 'trace-please'
import { createCapture } from '../dist/capture.js'

test('repeated keys follow each logger’s original policy after hundreds of other fields', async () => {
  const redact = ['EMAIL-Id', '0']
  const reports = []
  const reporter = r => reports.push(r)
  const plain = createLogger({ reporter })
  const masked = createLogger({ reporter, redact })
  redact.splice(0, redact.length, 'emailId')
  const input = {
    'email-ID': 'user',
    emailId: 42,
    ApI_tO_keN: 'secret',
    tokens: [1, 2],
    constructor: 'field',
    hasOwnProperty: true,
  }
  for (const logger of [plain, masked, plain, masked]) {
    const log = logger.start('before', input)
    for (let i = 0; i < 512; i++) log.set({ ['field' + i]: i })
    log.event('after', input)
    log.end()
    assert.ok(await logger.flush())
    const report = reports.shift()
    const expected = { ...input, ApI_tO_keN: '[REDACTED]' }
    if (logger === masked) {
      expected['email-ID'] = '[REDACTED]'
      expected.tokens = ['[REDACTED]', 2]
    }
    assert.equal(report.dropped, 0)
    for (const key of Object.keys(expected)) assert.deepEqual(report.context[key], expected[key])
    assert.deepEqual(report.children[0].context, expected)
  }
})

test('the same key can change from data to accessor to inherited between observations', async () => {
  const reports = []
  const logger = createLogger({ reporter: r => reports.push(r) })
  let reads = 0
  const input = { size: 1 }
  const log = logger.start('upload', input)
  const changed = { nested: 2 }
  input.size = changed
  log.event('changed', input)
  changed.nested++
  Object.defineProperty(input, 'size', { get: () => ++reads })
  log.event('getter', input)
  delete input.size
  Object.setPrototypeOf(input, {
    get size() {
      return ++reads
    },
  })
  log.event('inherited', input)
  const proxied = new Proxy({ size: 4 }, { get: () => ++reads })
  log.event('proxy', proxied)
  log.end()
  assert.ok(await logger.flush())
  assert.equal(reads, 0)
  assert.deepEqual(reports[0].context, { size: 1 })
  assert.deepEqual(
    reports[0].children.map(c => c.context),
    [{ size: { nested: 2 } }, { size: '[Getter]' }, {}, { size: 4 }],
  )
})

test('primitive values cost their JS string length for both ASCII and multibyte keys', () => {
  const values = [
    null,
    true,
    false,
    -0,
    9,
    10,
    -100,
    99999,
    100000,
    2 ** 31,
    2 ** 32,
    Number.MAX_SAFE_INTEGER,
    1.25,
    -0.000001,
    1e-7,
    1e21,
    Number.MIN_VALUE,
    Number.MAX_VALUE,
    NaN,
    Infinity,
  ]
  for (const value of values) {
    const expected = typeof value === 'number' && !Number.isFinite(value) ? String(value) : value
    for (const key of ['count', '📷']) {
      const maxBytes = Buffer.byteLength(key) + 3 + String(value).length + 1
      let dropped = 0
      const capture = createCapture({ maxBytes }, () => dropped++)
      assert.deepEqual(capture.fields({ [key]: value }), { [key]: expected })
      assert.equal(capture.label('ab'), 'a…', String(value))
      assert.equal(dropped, 1)
    }
  }
})

test('equal start times share no IDs and timestamps follow start order even if the clock reverses', async t => {
  const reports = []
  const logger = createLogger({ reporter: r => reports.push(r) })
  const start = Date.parse('2026-12-31T23:59:59.999Z')
  let now = start
  t.mock.method(Date, 'now', () => now)
  const times = [start, start, start + 1, start - 1]
  const roots = times.map(ms => {
    now = ms
    return logger.start('upload')
  })
  const id = roots[0].traceId
  now = start + 5000
  for (const root of roots.toReversed()) root.end()
  assert.ok(await logger.flush())
  reports.reverse()
  assert.equal(new Set(reports.map(r => r.traceId)).size, roots.length)
  assert.equal(reports[0].traceId, id)
  for (const [i, report] of reports.entries()) {
    assert.ok(report.traceId)
    assert.equal(report.traceId, roots[i].traceId)
    assert.equal(report.startedAt, new Date(times[i]).toISOString())
  }
})
