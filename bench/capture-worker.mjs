// Isolate the caller's synchronous work. Reporting and verification happen
// between timed batches. Use the public API with every outcome retained.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const [entry, scenario] = process.argv.slice(2)
const { createLogger } = await import(entry)
const batchSize = 256
const failure = scenario === 'failure'
const nested = scenario === 'nested'
const count = failure ? 8192 : 32768
let last,
  delivered = 0,
  mismatch = false
const logger = createLogger({
  maxPending: batchSize,
  reporter(report) {
    if (report.context.requestId !== delivered++ || report.dropped) mismatch = true
    last = report
  },
})
function operation(id) {
  const log = logger.start('media.upload', { requestId: id, method: 'POST' })
  log.set({ userId: 42 })
  log.set({ format: 'webp', sizeKB: 124 })
  if (nested) {
    log.event('validated', { headers: { Authorization: 'secret' }, tags: ['hero', '📷'] })
    log.start('resize', { dimensions: { width: 640, height: 480 } }).end({ bytes: 18422 })
  }
  log.set({ status: failure ? 500 : 200 })
  if (failure) log.fail(new Error('Image could not be resized'))
  else log.end()
}

async function sample() {
  let elapsed = 0
  delivered = 0
  for (let i = 0; i < count; i += batchSize) {
    const start = performance.now()
    for (let n = i; n < i + batchSize; n++) operation(n)
    elapsed += performance.now() - start
    assert.ok(await logger.flush())
  }
  assert.equal(delivered, count)
  assert.equal(mismatch, false)
  assert.equal(last.traceId.length, 36)
  assert.equal(last.context.status, failure ? 500 : 200)
  if (failure) assert.match(last.error.stack, /Image could not be resized/)
  if (nested) {
    assert.equal(last.children[0].context.headers.Authorization, '[REDACTED]')
    assert.equal(last.children[1].context.dimensions.width, 640)
    assert.equal(last.children[1].status, 'ok')
  }
  assert.deepEqual(logger.stats(), { droppedReports: 0, internalErrors: 0 })
  return (elapsed * 1000) / count
}
for (let i = 0; i < 3; i++) await sample()
const times = []
for (let i = 0; i < 5; i++) times.push(await sample())
console.log(JSON.stringify({ scenario, batchSize, count, times }))
