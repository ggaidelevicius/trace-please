import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createLogger as browserLogger } from 'trace-please/browser'

function demo(...flags) {
  return execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../examples/demo.mjs', import.meta.url)), ...flags],
    {
      encoding: 'utf8',
      timeout: 5000,
    },
  )
}

test('CLI shows both failed attempts and redacts credentials in a single JSON line', () => {
  const text = demo('--json', '--quiet')
  assert.equal(text.trim().split('\n').length, 1)
  assert.doesNotMatch(text, /demo-token/)
  const report = JSON.parse(text)
  assert.equal(report.status, 'error')
  assert.equal(report.error.cause.name, 'TimeoutError')
  const storage = report.children.find(child => child.name === 'storage')
  assert.equal(storage.context.authorization, '[REDACTED]')
  assert.deepEqual(
    storage.children.map(child => child.name),
    ['PUT attempt 1', 'Retry scheduled', 'PUT attempt 2'],
  )
})

test('a recovered upload retains the first attempt unless filtered out', () => {
  const text = demo('--success')
  assert.match(text, /^OK  media.upload/)
  assert.match(text, /✗ PUT attempt 1/)
  assert.match(text, /✓ PUT attempt 2/)
  assert.equal(demo('--success', '--quiet'), '')
})

test('browser entry groups steps in balanced console groups', async t => {
  const entries = []
  for (const key of ['groupCollapsed', 'log', 'error', 'groupEnd']) {
    t.mock.method(console, key, (...args) => entries.push([key, ...args]))
  }
  const logger = browserLogger()
  const action = logger.start('submit')
  action.start('save').fail(new Error('timeout'))
  action.end()
  await logger.flush()
  assert.deepEqual(
    entries.map(e => e[0]),
    ['groupCollapsed', 'log', 'groupCollapsed', 'error', 'groupEnd', 'groupEnd'],
  )
})
