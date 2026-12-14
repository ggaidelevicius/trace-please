import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { makeNodeLogger } from './node-context.js'
import type { Logger, LoggerOptions, TraceReport } from './types.js'
export { currentTrace } from './node-context.js'
export type * from './types.js'

export interface RustLoggerOptions extends Omit<LoggerOptions, 'reporter' | 'color'> {
  /** Output file, opened for append by a separate process. */
  destination: string
  /** One complete gzip member per batch. Defaults to plain NDJSON. */
  compression?: 'none' | 'gzip'
  /** Trusted executable built with trace-please-build --output FILE. Omit for the default build. */
  binaryPath?: string
  /** Maximum reports per frame, 1–4096. Default 128. */
  batchSize?: number
  /** Maximum time to accumulate a partial batch, in milliseconds. Default 2. */
  batchDelayMs?: number
  /** Maximum startup time or interval without an acknowledgement, in milliseconds. Default 5000. */
  ackTimeoutMs?: number
}

export interface RustLogger<C extends object = object> extends Logger<C> {
  readonly pid: number | undefined
  /** Wait for the writer to open its destination. False if disabled, unavailable or closing.
   * Logging can start immediately. Use this optional check once at application startup. */
  ready(): Promise<boolean>
  /** Stop accepting reports, drain pending writes, and shut down the child. */
  close(timeoutMs?: number): Promise<boolean>
  stats(): {
    deliveredReports: number
    droppedReports: number
    pendingReports: number
    internalErrors: number
  }
}

const maxFrame = 4 * 1024 * 1024
const defaultBinary = fileURLToPath(
  new URL('../bin/trace-please-engine' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url),
)
let warnedMissingWriter = false
const missingWriter =
  'Trace Please cannot find the Rust writer. Run trace-please-build with Cargo installed or pass binaryPath to createRustLogger().'
const integer = (n: number | undefined, defaultValue: number, min: number, max: number) =>
  n !== undefined && Number.isSafeInteger(n) && n >= min && n <= max ? n : defaultValue

// JSON fragments preserve JS string escaping, numbers, redaction and captured
// nesting. The Rust process assembles the final NDJSON envelope and handles I/O.
function encode(r: TraceReport, name: string) {
  return (
    name +
    '\t"' +
    r.traceId +
    '"\t"' +
    r.startedAt +
    '"\t' +
    r.status +
    '\t' +
    r.durationMs +
    '\t' +
    r.dropped +
    '\t' +
    JSON.stringify(r.context) +
    '\t' +
    (r.children.length ? JSON.stringify(r.children) : '[]') +
    '\t' +
    (r.error ? JSON.stringify(r.error) : 'null') +
    '\n'
  )
}

type Waiter = { target: number; done: (ok: boolean) => void }

/** Start a separate file writer. Run trace-please-build once after installation, or supply binaryPath. */
export function createRustLogger<C extends object = object>(input: RustLoggerOptions): RustLogger<C> {
  let options: RustLoggerOptions
  let configError: unknown
  try {
    options = { ...input }
  } catch (error) {
    options = { destination: '', enabled: false }
    configError = error
  }

  const capacity = integer(options.maxPending, 1024, 0, 1_000_000)
  const batchSize = integer(options.batchSize, 128, 1, 4096)
  const delay = integer(options.batchDelayMs, 2, 0, 60000)
  const deadline = integer(options.ackTimeoutMs, 5000, 1, 2_147_483_647)
  const stats = { deliveredReports: 0, droppedReports: 0, internalErrors: 0, pendingReports: 0 }

  const queue: TraceReport[] = []
  const inFlight: { first: number; count: number }[] = []
  const waiters = new Set<Waiter>()
  let accepted = 0
  let child: ChildProcessWithoutNullStreams | undefined
  let ready = false,
    stopped = false,
    closing = false,
    stalled = false
  let closed: Promise<boolean> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let immediate: ReturnType<typeof setImmediate> | undefined
  let response = '',
    diagnostic = ''
  let started!: (ok: boolean) => void
  const startup = new Promise<boolean>(resolve => {
    started = resolve
  })
  let exited!: (ok: boolean) => void
  const exit = new Promise<boolean>(resolve => {
    exited = resolve
  })

  function notify(error: unknown) {
    stats.internalErrors++
    if (options.onReporterError) {
      Promise.resolve()
        .then(() => options.onReporterError!(error))
        .catch(() => {
          stats.internalErrors++
        })
    }
  }

  function settle() {
    const first = inFlight[0]?.first ?? accepted - queue.length + 1
    for (const w of waiters) if (w.target < first) w.done(true)
  }

  function cancelTimers() {
    clearTimeout(watchdog)
    clearTimeout(timer)
    clearImmediate(immediate)
    watchdog = timer = immediate = undefined
  }

  // Never retry an unacknowledged write. It may already be in the destination.
  function stop(error: unknown) {
    if (stopped) return
    stopped = true
    cancelTimers()
    stats.droppedReports += stats.pendingReports
    stats.pendingReports = 0
    queue.length = inFlight.length = 0
    settle()
    notify(error)
    try {
      child?.kill('SIGKILL')
    } catch {
      /* Already exited. */
    }
    started(false)
    exited(false)
  }

  function arm() {
    clearTimeout(watchdog)
    if (!ready || inFlight.length || stalled) {
      watchdog = setTimeout(() => stop(new Error('Rust writer acknowledgement timed out')), deadline)
    }
  }

  function schedule(force = false) {
    if (stopped || !ready || stalled || !queue.length || inFlight.length >= 4 || immediate) return
    if (!force && !closing && !waiters.size && delay && queue.length < batchSize) {
      timer ??= setTimeout(pump, delay)
    } else {
      clearTimeout(timer)
      timer = undefined
      immediate = setImmediate(pump)
    }
  }

  function pump() {
    immediate = timer = undefined
    if (!child || stopped || stalled || !ready || !queue.length) return
    try {
      const first = accepted - queue.length + 1
      const lines: string[] = []
      let units = 0,
        read = 0
      let exactBytes: number | undefined
      let previousName: string | undefined
      let encodedName = ''
      while (read < queue.length && read < batchSize) {
        const report = queue[read]
        if (report.name !== previousName) {
          previousName = report.name
          encodedName = JSON.stringify(previousName)
        }
        const line = encode(report, encodedName)
        // UTF-8 needs at most three bytes per UTF-16 code unit. Ordinary batches
        // can be sized in one pass after joining, without flattening each line.
        units += line.length
        if (units * 3 > maxFrame) {
          exactBytes ??= lines.reduce((sum, s) => sum + Buffer.byteLength(s), 0)
          const bytes = Buffer.byteLength(line)
          if (bytes > maxFrame) {
            stats.pendingReports--
            stats.droppedReports++
            notify(new RangeError('Report exceeds the 4 MiB Rust transport limit'))
            read++
            continue
          }
          if (exactBytes + bytes > maxFrame) break
          exactBytes += bytes
        }
        lines.push(line)
        read++
      }
      queue.splice(0, read)
      if (lines.length) {
        const payload = lines.join('')
        const size = exactBytes ?? Buffer.byteLength(payload)
        const frame = Buffer.allocUnsafe(size + 8)
        frame.writeUInt32LE(size, 0)
        frame.writeUInt32LE(lines.length, 4)
        if (frame.write(payload, 8, 'utf8') !== size) throw new Error('Incomplete Rust transport frame')
        inFlight.push({ first, count: lines.length })
        stalled = !child.stdin.write(frame)
        if (inFlight.length === 1) arm()
      } else settle()
      schedule()
    } catch (error) {
      stop(error)
    }
  }

  function receive(chunk: string) {
    if (stopped) return
    response += chunk
    while (response.includes('\n')) {
      const end = response.indexOf('\n')
      const ack = response.slice(0, end)
      response = response.slice(end + 1)
      if (!ready && ack === 'READY 1') {
        ready = true
        started(!closing)
      } else if (ready && inFlight.length && ack === 'OK ' + inFlight[0].count) {
        const { count } = inFlight.shift()!
        stats.deliveredReports += count
        stats.pendingReports -= count
        settle()
      } else {
        stop(new Error('Unexpected response from Rust writer'))
        return
      }
      arm()
      schedule()
    }
    if (response.length > 64) stop(new Error('Invalid Rust writer response'))
  }

  function launch() {
    try {
      if (typeof options.destination !== 'string' || !options.destination)
        throw new Error('Missing destination')
      child = spawn(
        options.binaryPath ?? defaultBinary,
        [options.destination, options.compression ?? 'none'],
        {
          stdio: 'pipe',
          windowsHide: true,
        },
      )
      child.on('error', (error: NodeJS.ErrnoException) => {
        if (stopped) return
        if (options.binaryPath != null || error.code !== 'ENOENT') return stop(error)
        // The original spawn error includes argv. Keep the destination private.
        stop(Object.assign(new Error(missingWriter), { code: error.code }))
        if (!options.onReporterError && !warnedMissingWriter) {
          warnedMissingWriter = true
          try {
            process.emitWarning(missingWriter, { code: 'TRACE_PLEASE_RUST_NOT_BUILT' })
          } catch {
            // Diagnostics must never interrupt application code.
          }
        }
      })
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        stream.on('error', stop)
        // An idle writer must not pin short-lived CLI applications.
        ;(stream as Socket).unref?.()
      }
      child.unref()
      child.stdout.setEncoding('utf8').on('data', receive)
      child.stderr.setEncoding('utf8').on('data', data => {
        diagnostic = (diagnostic + data).slice(-1024)
      })
      child.stdin.on('drain', () => {
        if (!stopped) {
          stalled = false
          arm()
          schedule()
        }
      })
      child.on('close', (code, signal) => {
        if (stopped) return
        if (closing && ready && !stats.pendingReports && code === 0) {
          stopped = true
          cancelTimers()
          exited(true)
        } else stop(new Error(diagnostic.trim() || 'Rust writer exited: ' + (signal ?? code)))
      })
      arm()
    } catch (error) {
      stop(error)
    }
  }

  function send(report: TraceReport) {
    if (closing || stopped || stats.pendingReports >= capacity) {
      stats.droppedReports++
      return
    }
    accepted++
    stats.pendingReports++
    queue.push(report)
    schedule()
  }

  function flush(timeoutMs = 1000): Promise<boolean> {
    if (!stats.pendingReports) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      const waiter: Waiter = {
        target: accepted,
        done(ok) {
          clearTimeout(timeout)
          waiters.delete(waiter)
          resolve(ok)
        },
      }
      const timeout = setTimeout(() => waiter.done(false), integer(timeoutMs, 1000, 0, 2_147_483_647))
      waiters.add(waiter)
      schedule(true)
    })
  }

  async function shutdown(ms: number) {
    closing = true
    started(false)
    if (stopped) return false
    if (!child) return true
    const timeout = setTimeout(() => stop(new Error('Rust writer shutdown timed out')), ms)
    try {
      if (!(await flush(ms))) {
        stop(new Error('Rust writer failed to drain'))
        return false
      }
      if (!stopped) child.stdin.end()
      return await exit
    } catch (error) {
      stop(error)
      return false
    } finally {
      clearTimeout(timeout)
    }
  }

  const base = makeNodeLogger<C>(options, { send, flush })
  if (configError) stop(configError)
  else if (options.enabled !== false && !base.stats().internalErrors) launch()
  else started(false)
  return {
    ...base,
    get pid() {
      return stopped ? undefined : child?.pid
    },
    ready: () => (closing || stopped ? Promise.resolve(false) : startup),
    stats: () => ({ ...stats, internalErrors: stats.internalErrors + base.stats().internalErrors }),
    close(timeoutMs = 5000) {
      return (closed ??= shutdown(integer(timeoutMs, 5000, 0, 2_147_483_647)))
    },
  }
}
