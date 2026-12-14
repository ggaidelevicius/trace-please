// One implementation and one workload per process. All reported times include delivery.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

const [library, scenario, samples = '9'] = process.argv.slice(2)
const batchSize = 64
const filtered = scenario === 'filtered'
const failure = scenario === 'failure'
const batches = failure ? 96 : 384
const count = batchSize * batches
let records = 0,
  bytes = 0,
  last = ''
function consume(line) {
  records++
  bytes += Buffer.byteLength(line)
  last = line
}

function newFailure() {
  return new Error('Image could not be resized')
}

// No logger-specific transforms, timestamps or IDs added by the benchmark.
// Pino accumulates the fields in ordinary JS and writes the outcome once.
function context(id) {
  const fields = { name: 'media.upload', requestId: id, method: 'POST' }
  fields.userId = 42
  fields.format = 'webp'
  fields.sizeKB = 124
  fields.status = failure ? 500 : 200
  return fields
}

function updates(log) {
  log.set({ userId: 42 })
  log.set({ format: 'webp', sizeKB: 124 })
  log.set({ status: failure ? 500 : 200 })
}

let operation, flush
if (library === 'pino') {
  const { default: pino } = await import('pino')
  const logger = pino({ level: filtered ? 'error' : 'info', base: null }, { write: consume })
  operation = id => {
    const data = context(id)
    if (failure) logger.error({ ...data, err: newFailure() })
    else logger.info(data)
  }
} else if (library === 'evlog') {
  const { initLogger, createLogger } = await import('evlog')
  initLogger({
    pretty: false,
    silent: true,
    sampling: filtered ? { rates: { info: 0, error: 100 } } : undefined,
  })
  operation = id => {
    const log = createLogger({ name: 'media.upload', requestId: id, method: 'POST' })
    updates(log)
    if (failure) log.error(newFailure())
    const record = log.emit()
    if (record) consume(JSON.stringify(record))
  }
} else if (library === 'trace-please') {
  const { createLogger } = await import('../dist/index.js')
  const logger = createLogger({
    mode: filtered ? 'errors' : 'always',
    reporter(report) {
      consume(JSON.stringify(report))
    },
  })
  operation = id => {
    const log = logger.start('media.upload', { requestId: id, method: 'POST' })
    updates(log)
    if (failure) log.fail(newFailure())
    else log.end()
  }
  flush = logger.flush
} else throw new Error('Unknown library')

async function round() {
  records = bytes = 0
  last = ''
  const start = performance.now()
  for (let i = 0; i < count; i += batchSize) {
    for (let j = 0; j < batchSize; j++) operation(i + j)
    if (flush && !filtered && !(await flush())) throw new Error('Delivery deadline exceeded')
  }
  const elapsed = performance.now() - start
  if (flush && filtered) await flush()
  assert.equal(records, filtered ? 0 : count)
  if (records) {
    const record = JSON.parse(last)
    const fields = record.context ?? record
    for (const [key, expected] of Object.entries(context(count - 1))) {
      assert.equal(key === 'name' ? record.name : fields[key], expected)
    }
    if (failure) assert.match((record.error ?? record.err).stack, /Image could not be resized/)
  }
  return { us: (elapsed * 1000) / count, bytes: records ? Math.round(bytes / records) : 0 }
}

for (let n = 0; n < 3; n++) await round()
const times = []
let size
for (let n = 0; n < Number(samples); n++) {
  const { us, bytes } = await round()
  times.push(us)
  size = bytes
}
console.log(JSON.stringify({ library, scenario, count, times, bytes: size }))
