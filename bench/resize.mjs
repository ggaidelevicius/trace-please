// Measure the actual async API separately from the flat logger comparison.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { createLogger } from '../dist/index.js'

const mode = process.argv[2]
const count = mode === 'failure' ? 2048 : 16384
const expected = mode === 'success' || mode === 'failure' ? count : 0
let outputs = 0,
  bytes = 0

const logger = createLogger({
  enabled: mode !== 'disabled',
  mode: mode === 'filtered' ? 'errors' : 'always',
  reporter(report) {
    bytes += Buffer.byteLength(JSON.stringify(report))
    outputs++
  },
})

async function resize(file) {
  await Promise.resolve()
  if (mode === 'failure') throw new Error('Resize failed')
  return file
}

async function upload(file) {
  if (mode === 'direct') return await resize(file)
  const log = logger.start('media.upload', { requestId: file })
  log.event('File validated')
  const result = await log.run('thumbnail', resize, file)
  log.end()
  return result
}

async function round() {
  let failures = 0,
    total = 0
  outputs = bytes = 0
  const now = performance.now()
  for (let i = 0; i < count; i++) {
    try {
      total += await upload(i)
    } catch (error) {
      if (error.message !== 'Resize failed') throw error
      failures++
    }
    if (expected && i % 64 === 63 && !(await logger.flush())) throw new Error('Reporter timeout')
  }
  const us = ((performance.now() - now) * 1000) / count
  assert.equal(failures, mode === 'failure' ? count : 0)
  assert.equal(total, failures ? 0 : (count * (count - 1)) / 2)
  assert.equal(outputs, expected)
  assert.equal(logger.stats().droppedReports, 0)
  return us
}

for (let i = 0; i < 3; i++) await round()
const times = []
for (let i = 0; i < 9; i++) times.push(await round())
console.log(JSON.stringify({ mode, count, times, bytes: outputs ? Math.round(bytes / outputs) : 0 }))
