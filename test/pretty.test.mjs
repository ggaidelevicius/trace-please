import assert from 'node:assert/strict'
import test from 'node:test'
import { formatTrace } from '../dist/index.js'

function step(name, startMs, durationMs, extra = {}) {
  return { kind: 'step', name, startMs, durationMs, context: {}, children: [], status: 'ok', ...extra }
}

function upload(extra = {}) {
  return step('media.upload', 0, 1234, {
    startedAt: '2026-01-01T03:04:05.123Z',
    traceId: 'demo',
    dropped: 0,
    context: { file: 'hero.png', size: 123 },
    children: [
      step('validate', 0, 12),
      step('resize', 12, 110, {
        children: [{ kind: 'event', name: 'cache miss', startMs: 13, context: { hit: false } }],
      }),
      step('store', 12, 1200, { status: 'pending' }),
    ],
    ...extra,
  })
}

test('pretty reports show offsets, durations, nesting and parallel work', () => {
  const report = upload({ dropped: 3 })
  const before = structuredClone(report)
  const plain = formatTrace(report)
  assert.equal(
    plain,
    [
      'OK  media.upload  1.234s    03:04:05.123Z  #demo',
      '│  file=hero.png  size=123',
      '├─ ✓ validate           +0ms      12ms',
      '├─ ✓ resize            +12ms     110ms',
      '│  └─ • cache miss     +13ms',
      '│        hit=false',
      '└─ … store             +12ms      1.2s',
      '… 3 omitted',
    ].join('\n'),
  )
  const ansi = formatTrace(report, { color: true })
  assert.match(ansi, /\x1b\[/)
  assert.equal(ansi.replace(/\x1b\[\d+m/g, ''), plain)
  assert.deepEqual(report, before)
})

test('keep each retry, put errors at the source and avoid repeating propagated stacks', () => {
  const error = {
    name: 'TimeoutError',
    message: 'No response',
    stack: [
      'TimeoutError: No response',
      '    at put (file:///tmp/project/src/storage.ts:12:25)',
      '    at file:///tmp/trace-please/dist/core.js:21:9',
      '    at processTicksAndRejections (node:internal/process/task_queues:88:5)',
    ].join('\n'),
    cause: { name: 'Error', message: 'Connection closed' },
  }
  const failure = { status: 'error', error }
  const plain = formatTrace(
    upload({
      ...failure,
      children: [
        step('upload', 0, 1200, {
          ...failure,
          children: [step('first', 0, 600, failure), step('second', 600, 600, failure)],
        }),
      ],
    }),
  )
  assert.match(plain, /^ERROR  media.upload/)
  assert.match(
    plain,
    /✗ first[\s\S]+TimeoutError: No response[\s\S]+✗ second[\s\S]+TimeoutError: No response/,
  )
  assert.equal(plain.match(/TimeoutError:/g).length, 2)
  assert.equal(plain.match(/at put \(src\/storage.ts:12:25\)/g).length, 1)
  assert.match(plain, /Caused by Error: Connection closed/)
  assert.doesNotMatch(plain, /node:internal|\/tmp|dist\/core/)
})

test('untrusted input cannot inject terminal escapes or forge a new line', () => {
  const report = upload({
    name: 'hello\x1b[31m\nFORGED',
    traceId: 'bad\x1b]0;title\x07',
    context: { ['long'.repeat(20)]: 'x'.repeat(500), ['key\r']: 'user\ninput' },
    children: [step('x'.repeat(500), 0, 10)],
  })
  const plain = formatTrace(report)
  assert.doesNotMatch(plain, /[\x00-\x09\x0b-\x1f]|^FORGED/m)
  assert.ok(plain.split('\n').every(line => line.length <= 100))
  assert.match(plain, /…/)
})
