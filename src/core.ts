import { createCapture, createKeyPolicy } from './capture.js'
import { createDelivery, type Delivery, type Schedule } from './delivery.js'
import { getReporter } from './report.js'
import type {
  Logger,
  LoggerOptions,
  Operation,
  Trace,
  TraceError,
  TraceReport,
  TraceStep,
} from './types.js'

type Bind = (log: Trace, run: () => void) => void

function limit(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function webId() {
  return (
    globalThis.crypto.randomUUID?.() ??
    Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b =>
      b.toString(16).padStart(2, '0'),
    ).join('')
  )
}

function msBetween(start: number, end: number) {
  return Math.max(0, Math.round((end - start) * 100) / 100)
}

// A recoverable step only becomes terminal if its original exception escapes
// the root. Keep distinct retries and any richer snapshot made before truncation.
function sameFailure(a: TraceError, b: TraceError): boolean {
  if (a === b) return true
  if (a.name !== b.name || a.message !== b.message || a.stack !== b.stack) return false
  return a.cause && b.cause ? sameFailure(a.cause, b.cause) : a.cause === b.cause
}

function closePending(parent: TraceStep, shared?: TraceError): void {
  for (const child of parent.children) {
    if (child.kind === 'event') continue
    if (child.status === 'pending') {
      child.durationMs = msBetween(child.startMs, parent.startMs + parent.durationMs)
    } else if (shared && child.error === shared) {
      delete child.error
      child.errorRef = 'root'
    }
    closePending(child, shared)
  }
}

interface Recording {
  report: TraceReport
  origin: number
  started: number
  remaining: number
  capture: ReturnType<typeof createCapture>
  errors?: WeakMap<object, TraceError>
}

export function makeLogger<C extends object>(
  input: LoggerOptions,
  bind: Bind,
  schedule: Schedule,
  defaultReporter: 'pretty' | 'console' = 'pretty',
  transport?: Delivery,
  generateId: () => string = webId,
): Logger<C> {
  const stats = { internalErrors: 0, droppedReports: 0 }
  // Copy the redaction policy once. Unreadable options must disable capture.
  let options: LoggerOptions = {}
  let keys: Set<string> | undefined
  let enabled = false
  try {
    options = { ...input }
    if (options.redact) keys = new Set(options.redact.map(key => key.toLowerCase()))
    enabled = options.enabled !== false
  } catch {
    stats.internalErrors++
  }

  const { mode, slowMs, sampleRate } = options
  const cap = limit(options.maxEntries, 100)
  const bytes = limit(options.maxBytes, 32768)
  const reserveBytes = Math.min(8192, Math.floor(bytes / 4))
  const captureOptions = { maxBytes: bytes - reserveBytes, policy: createKeyPolicy(keys) }
  const errorOptions = { maxBytes: reserveBytes, policy: captureOptions.policy }
  // Keep the exact start time even for concurrent operations that finish out of order.
  let lastStart = NaN
  let lastISO = ''
  const delivery =
    transport ??
    createDelivery(
      getReporter({ ...options, reporter: options.reporter ?? defaultReporter }),
      schedule,
      limit(options.maxPending, 128),
      options.onReporterError,
      stats,
    )

  // Schedule only retained outcomes. Avoid allocating ISO strings and UUIDs for
  // successful traces that will be discarded, unless the app requested the ID.
  function emit(state: Recording, original?: unknown) {
    const report = state.report
    if (report.status === 'ok') {
      if (mode === 'errors') return
      if (mode === 'slow') {
        if (report.durationMs < (slowMs ?? 1000)) return
      } else if (sampleRate !== undefined && Math.random() >= sampleRate) return
    }
    report.traceId ||= generateId()
    if (state.started !== lastStart) {
      lastISO = new Date(state.started).toISOString()
      lastStart = state.started
    }
    report.startedAt = lastISO
    if (report.children.length) {
      const shared =
        original !== null && typeof original === 'object' ? state.errors?.get(original) : undefined
      closePending(
        report,
        shared && report.error && sameFailure(shared, report.error) ? shared : undefined,
      )
    }
    delivery.send(report)
  }

  function failure(state: Recording, error: unknown, root: boolean) {
    if (root && reserveBytes) {
      return createCapture(errorOptions, state.report).error(error)
    }
    if (!error || typeof error !== 'object') return state.capture.error(error)
    const cached = state.errors?.get(error)
    if (cached) return cached
    const snapshot = state.capture.error(error)
    ;(state.errors ??= new WeakMap()).set(error, snapshot)
    return snapshot
  }

  // All open operations share methods. Only the node and its ancestry are per handle.
  class Handle implements Trace<C> {
    readonly #state?: Recording
    readonly #node?: TraceStep
    readonly #parent?: Handle
    readonly #depth: number

    constructor(state?: Recording, node?: TraceStep, parent?: Handle) {
      this.#state = state
      this.#node = node
      this.#parent = parent
      this.#depth = parent ? parent.#depth + 1 : 0
      Object.freeze(this)
    }

    get traceId(): string {
      try {
        return this.#state ? (this.#state.report.traceId ||= generateId()) : ''
      } catch {
        stats.internalErrors++
        return ''
      }
    }

    get active(): boolean {
      for (let scope: Handle | undefined = this; scope; scope = scope.#parent) {
        if (scope.#node?.status !== 'pending') return false
      }
      return true
    }

    #reserve() {
      const state = this.#state
      if (!state || !this.active) return false
      if (!state.remaining || this.#depth >= 24) {
        state.report.dropped++
        return false
      }
      state.remaining--
      return true
    }

    set(data: Partial<C>) {
      try {
        if (this.active) this.#state!.capture.fields(data, this.#node!.context)
      } catch {
        stats.internalErrors++
      }
    }

    event(label: string, data?: object) {
      try {
        if (!this.#reserve()) return
        const { origin, capture } = this.#state!
        this.#node!.children.push({
          kind: 'event',
          name: capture.label(label),
          startMs: msBetween(origin, performance.now()),
          context: data ? capture.fields(data) : {},
        })
      } catch {
        stats.internalErrors++
      }
    }

    start(label: string, data?: Partial<C>): Handle {
      try {
        if (!this.#reserve()) return noop
        const { origin, capture } = this.#state!
        const child: TraceStep = {
          kind: 'step',
          name: capture.label(label),
          context: {},
          children: [],
          status: 'pending',
          startMs: msBetween(origin, performance.now()),
          durationMs: 0,
        }
        this.#node!.children.push(child)
        const handle = new Handle(this.#state, child, this)
        if (data) handle.set(data)
        return handle
      } catch {
        stats.internalErrors++
        return noop
      }
    }

    #finish(status: 'ok' | 'error', error?: unknown, terminal = false) {
      try {
        if (!this.active) return
        const state = this.#state!
        const node = this.#node!
        node.status = status
        if (!this.#parent && status === 'ok' && mode === 'errors') return
        node.durationMs = msBetween(state.origin + node.startMs, performance.now())
        if (terminal && this.#parent) {
          // A required call propagates a single error up the branch. Keep only
          // the root copy so JSON doesn't repeat large stacks and cause chains.
          node.errorRef = 'root'
        } else if (status === 'error') {
          try {
            node.error = failure(state, error, !this.#parent)
          } catch {
            stats.internalErrors++
            node.error = { name: 'Error', message: '[Unavailable]' }
          }
        }
        if (!this.#parent) emit(state, error)
      } catch {
        stats.internalErrors++
      }
    }

    end(data?: Partial<C>) {
      if (data) this.set(data)
      this.#finish('ok')
    }

    fail(error: unknown) {
      this.#finish('error', error)
    }

    step<T>(name: string, fieldsOrRun: Partial<C> | Operation<T, C>, run?: Operation<T, C>) {
      return run === undefined
        ? invoke(this.start(name), fieldsOrRun as Operation<T, C>)
        : invoke(this.start(name, fieldsOrRun as Partial<C>), run)
    }

    run<A extends unknown[], T>(name: string, fn: (...args: A) => T | PromiseLike<T>, ...args: A) {
      // The caller chose a terminal step. Even a dropped child must fail its root.
      const child = this.start(name)
      return invoke(
        child,
        () => fn(...args),
        error => {
          child.#finish('error', error, true)
          for (let scope: Handle | undefined = this; scope && scope.active; scope = scope.#parent) {
            scope.#finish('error', error, true)
          }
        },
      )
    }
  }

  const noop = new Handle()

  // Context management may fail before OR after entering the scope. Never retry the operation.
  function invoke<T>(log: Handle, run: Operation<T, C>, terminal?: (error: unknown) => void): Promise<T> {
    async function execute(): Promise<T> {
      try {
        const value = await run(log)
        log.end()
        return value
      } catch (error) {
        if (terminal) terminal(error)
        else log.fail(error)
        throw error
      }
    }
    let result: Promise<T> | undefined
    const enter = () => {
      result ??= execute()
    }
    try {
      bind(log as Trace, enter)
    } catch {
      stats.internalErrors++
    }
    enter()
    return result!
  }

  function start(name: string, fields?: Partial<C>): Handle {
    if (!enabled) return noop
    try {
      const origin = performance.now()
      const report: TraceReport = {
        kind: 'step',
        name: '',
        status: 'pending',
        startMs: 0,
        durationMs: 0,
        children: [],
        context: {},
        dropped: 0,
        startedAt: '',
        traceId: '',
      }
      const capture = createCapture(captureOptions, report)
      report.name = capture.label(name)
      const root = new Handle({ report, origin, started: Date.now(), remaining: cap, capture }, report)
      if (fields) root.set(fields)
      return root
    } catch {
      stats.internalErrors++
      return noop
    }
  }

  function trace<T>(name: string, fieldsOrRun: Partial<C> | Operation<T, C>, run?: Operation<T, C>) {
    return run === undefined
      ? invoke(start(name), fieldsOrRun as Operation<T, C>)
      : invoke(start(name, fieldsOrRun as Partial<C>), run)
  }

  return {
    start,
    trace,
    run: (name, fn, ...args) => invoke(start(name), () => fn(...args)),
    flush: delivery.flush,
    stats: () => ({ ...stats }),
  }
}
