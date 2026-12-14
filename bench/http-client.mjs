// A separate process so making and timing requests does not use the server's loop.
// Each socket has exactly one request outstanding. Responses have empty bodies.
import { connect } from 'node:net'
import { performance } from 'node:perf_hooks'

const [port, concurrency, warmup, count] = process.argv.slice(2).map(Number)
const request = Buffer.from(
  'POST /media.upload HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n',
)
const sockets = []
const samples = new Float64Array(count)
let opened = 0
let sent = 0
let received = 0
let failed = 0
let limit = warmup
let start = 0
let measured = false
let finished = false

function send(socket) {
  sent++
  socket.requestTime = performance.now()
  socket.write(request)
}

function begin() {
  sent = received = failed = 0
  start = performance.now()
  sockets.forEach(send)
}

function onData(text) {
  this.header += text
  if (!this.header.endsWith('\r\n\r\n')) return
  const now = performance.now()
  if (this.header.startsWith('HTTP/1.1 500 ')) failed++
  else if (!this.header.startsWith('HTTP/1.1 200 ')) throw new Error('Unexpected response')
  this.header = ''
  if (measured) samples[received] = (now - this.requestTime) * 1000
  received++
  if (sent < limit) send(this)
  if (received !== limit) return
  if (failed !== limit / 20) throw new Error('Unexpected failure count')
  if (!measured) {
    process.send('warm')
    return
  }

  const elapsedMs = now - start
  finished = true
  process.send('finished')
  for (const socket of sockets) socket.destroy()
  samples.sort()
  const percentile = p => samples[Math.ceil((count * p) / 100) - 1]
  process.send(
    {
      elapsedMs,
      rps: Math.round((count * 1000) / elapsedMs),
      p50: percentile(50),
      p95: percentile(95),
      p99: percentile(99),
    },
    () => process.disconnect(),
  )
}

process.once('message', message => {
  if (message !== 'measure' || received !== warmup) throw new Error('Invalid warmup state')
  measured = true
  limit = count
  begin()
})
process.on('disconnect', () => {
  for (const socket of sockets) socket.destroy()
})
for (let i = 0; i < concurrency; i++) {
  const socket = connect({ host: '127.0.0.1', port })
  sockets.push(socket)
  socket.header = ''
  socket.setEncoding('latin1')
  socket.setNoDelay(true)
  socket.setTimeout(15_000, () => socket.destroy(new Error('Client idle timeout')))
  socket.on('connect', () => {
    if (++opened === concurrency) begin()
  })
  socket.on('data', onData)
  socket.on('close', () => {
    if (!finished) throw new Error('Premature socket close')
  })
}
