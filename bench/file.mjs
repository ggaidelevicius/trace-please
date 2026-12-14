// Measure sustained capture + delivery, with no HTTP work. The same explicit
// drain cadence keeps the producers below queue capacity for all sinks.
import { openSink } from './sinks.mjs'
import assert from 'node:assert/strict'
const [impl, compression] = process.argv.slice(2)
const sink = await openSink(impl, compression)
const warmup = 4096,
  count = 32768,
  cadence = 2048
async function send(start, count) {
  for (let i = start; i < start + count; i += cadence) {
    for (let j = 0; j < cadence; j++) sink.record(i + j)
    await sink.flush()
  }
}
let stats
try {
  await send(0, warmup)
  const begin = performance.now()
  await send(warmup, count)
  const elapsedMs = performance.now() - begin
  stats = await sink.close()
  assert.equal(stats.dropped, 0)
  console.log(
    JSON.stringify({
      impl,
      compression,
      warmup,
      count,
      cadence,
      elapsedMs,
      rps: Math.round((1000 * count) / elapsedMs),
      stats,
    }),
  )
} finally {
  if (!stats) await sink.close().catch(() => {})
}
