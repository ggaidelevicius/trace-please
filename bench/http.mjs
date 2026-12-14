import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { monitorEventLoopDelay, PerformanceObserver } from 'node:perf_hooks'
import { openSink } from './sinks.mjs'

const [impl, compression] = process.argv.slice(2)
const concurrency = 32
const warmup = 8000
const count = 32000
const sink = await openSink(impl, compression)
let requests = 0
let handlerError
const server = createServer((req, res) => {
  const id = requests++
  try {
    sink.record(id)
  } catch (error) {
    handlerError = error
    res.destroy()
    return
  }
  res.sendDate = false
  res.writeHead(id % 20 === 0 ? 500 : 200, { 'Content-Length': '0' })
  res.end()
})

const loop = monitorEventLoopDelay({ resolution: 1 })
let gcCount = 0
let gcMs = 0
function collect(entries) {
  for (const entry of entries) {
    gcMs += entry.duration
    gcCount++
  }
}
const observer = new PerformanceObserver(list => collect(list.getEntries()))
let client
let stats
let closing
function closeSink() {
  return (closing ??= Promise.resolve().then(() => sink.close()))
}

async function run(port) {
  client = fork(
    new URL('./http-client.mjs', import.meta.url),
    [port, concurrency, warmup, count].map(String),
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      execArgv: [],
      timeout: 30_000,
    },
  )
  let metrics
  let cpuStart
  let response
  await new Promise((resolve, reject) => {
    client.once('error', reject)
    client.once('exit', (code, signal) => {
      if (code === 0 && response && metrics) resolve()
      else reject(handlerError ?? new Error('Load client exited unexpectedly (' + (signal ?? code) + ')'))
    })
    client.on('message', message => {
      if (message === 'warm') {
        // End the warm-up on an empty queue before starting latency measurements.
        Promise.resolve()
          .then(() => sink.flush())
          .then(() => {
            assert.equal(requests, warmup)
            observer.observe({ entryTypes: ['gc'] })
            loop.enable()
            cpuStart = process.cpuUsage()
            client.send('measure')
          })
          .catch(reject)
      } else if (message === 'finished') {
        loop.disable()
        const cpu = process.cpuUsage(cpuStart)
        collect(observer.takeRecords())
        observer.disconnect()
        metrics = {
          loopP99: loop.percentile(99) / 1e6,
          loopMax: loop.max / 1e6,
          loopMean: loop.mean / 1e6,
          loopSamples: loop.count,
          rssMiB: process.resourceUsage().maxRSS / 1024,
          cpuMs: (cpu.user + cpu.system) / 1000,
          gcCount,
          gcMs,
        }
        // Start draining before the client sorts its latency samples. Verification
        // and decompression of the result must not inflate the server's peak RSS.
        closeSink().catch(reject)
      } else {
        response = message
      }
    })
  })
  assert.equal(requests, warmup + count)
  assert.ok(metrics.loopSamples > 0, 'No event loop samples')
  stats = await closeSink()
  return { impl, compression, count, warmup, concurrency, ...response, ...metrics, stats }
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  console.log(JSON.stringify(await run(server.address().port)))
} finally {
  loop.disable()
  observer.disconnect()
  if (client && client.exitCode === null && !client.signalCode) client.kill()
  server.close()
  server.closeAllConnections()
  await closeSink()
}
