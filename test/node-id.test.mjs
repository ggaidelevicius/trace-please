import assert from 'node:assert/strict'
import test from 'node:test'
import { createLogger } from 'trace-please'
import { formatUuid } from '../dist/node-id.js'

test('UUID formatter preserves every input bit except version and variant at arbitrary offsets', () => {
  const bytes = Buffer.alloc(37)
  for (let n = 0; n < 256; n++) {
    // Traverse all 256 byte values in each position, with different adjacent bytes.
    const offset = n % 22
    for (let j = 0; j < bytes.length; j++) bytes[j] = (n + (j - offset) * 37) & 255
    const expected = Buffer.from(bytes.subarray(offset, offset + 16))
    expected[6] = (expected[6] & 0x0f) | 0x40
    expected[8] = (expected[8] & 0x3f) | 0x80
    const id = formatUuid(bytes, offset)
    assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    assert.equal(id.replaceAll('-', ''), expected.toString('hex'))
  }
})

test('eager and lazy IDs across pool refills stay unique and reach the reporter unchanged', async () => {
  const reports = []
  const options = { maxPending: 1024, reporter: r => reports.push(r) }
  const loggers = [createLogger(options), createLogger(options)]
  const roots = Array.from({ length: 1025 }, (_, i) => {
    const log = loggers[i % 2].start('image', { i })
    if (i % 3 === 0) assert.equal(log.start('upload').traceId, log.traceId)
    log.end()
    return log
  })
  for (const logger of loggers) assert.ok(await logger.flush())
  assert.equal(reports.length, roots.length)
  assert.equal(new Set(reports.map(r => r.traceId)).size, roots.length)
  for (const r of reports) {
    assert.equal(r.traceId.length, 36)
    assert.equal(r.traceId, roots[r.context.i].traceId)
  }
})
