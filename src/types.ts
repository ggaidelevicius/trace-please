export type Fields = Record<string, unknown>

export interface TraceEvent {
  kind: 'event'
  name: string
  /** Milliseconds since the root operation began. */
  startMs: number
  context: Fields
}

export interface TraceError {
  name: string
  message: string
  stack?: string
  cause?: TraceError
}

export interface TraceStep {
  kind: 'step'
  name: string
  status: 'ok' | 'error' | 'pending'
  startMs: number
  durationMs: number
  context: Fields
  children: (TraceStep | TraceEvent)[]
  error?: TraceError
  /** This step shares the same terminal exception stored at report.error. */
  errorRef?: 'root'
}

export interface TraceReport extends TraceStep {
  traceId: string
  startedAt: string
  /** Number of items dropped or truncated by capture limits. */
  dropped: number
}

export interface Trace<Context extends object = object> {
  /** False once this step or a parent closes, or when recording was skipped. */
  readonly active: boolean
  /** Shared by every step of this operation. Empty when capture is disabled. */
  readonly traceId: string
  /** Snapshot fields onto this step. A repeated key replaces the preceding value. */
  set(fields: Partial<Context>): void
  /** Append a timestamped observation, preserving earlier values. */
  event(name: string, fields?: object): void
  /** Begin a child step. Close it explicitly with end() or fail(error). */
  start(name: string, fields?: Partial<Context>): Trace<Context>
  /** Finish successfully. Repeated closes and late writes are ignored. */
  end(fields?: Partial<Context>): void
  /** Record failure without throwing, swallowing or otherwise handling the application error. */
  fail(error: unknown): void
  /** Time a required call. On throw or rejection, fail the active branch and root, then rethrow. */
  run<A extends unknown[], T>(
    name: string,
    fn: (...args: A) => T | PromiseLike<T>,
    ...args: A
  ): Promise<T>
  /** Time an attempt. You can catch its error and retry without closing the parent. */
  step<T>(name: string, run: Operation<T, Context>): Promise<T>
  /** Start an attempt with a snapshot of these fields. A failure stays on the child. */
  step<T>(name: string, fields: Partial<Context>, run: Operation<T, Context>): Promise<T>
}

export type Operation<T, Context extends object = object> = (log: Trace<Context>) => T | PromiseLike<T>

export interface Logger<Context extends object = object> {
  /** Start recording without giving the logger a callback or changing async scope. */
  start(name: string, fields?: Partial<Context>): Trace<Context>
  /** Wait for queued jobs to settle. Returns false at the deadline (default 1000 ms). */
  flush(timeoutMs?: number): Promise<boolean>
  /** Diagnostic counters for losses inside this logger, excluding intentional filtering. */
  stats(): { droppedReports: number; internalErrors: number }
  /** Call an existing function with its original arguments as a new trace. No handle is injected. */
  run<A extends unknown[], T>(
    name: string,
    fn: (...args: A) => T | PromiseLike<T>,
    ...args: A
  ): Promise<T>
  /** Start a trace and pass its handle to the callback. Automatically finish on return or throw. */
  trace<T>(name: string, run: Operation<T, Context>): Promise<T>
  /** Snapshot fields at the start, then automatically finish when the callback settles. */
  trace<T>(name: string, fields: Partial<Context>, run: Operation<T, Context>): Promise<T>
}

export type Reporter = (report: TraceReport) => unknown

export interface LoggerOptions {
  /** Set to false to skip recording while continuing to run application code. */
  enabled?: boolean
  /** Defaults to a terminal tree on Node and grouped console output in browsers. */
  reporter?: 'pretty' | 'json' | 'console' | Reporter
  /** 'slow' includes errors. 'errors' considers the final outcome of the root. */
  mode?: 'always' | 'errors' | 'slow'
  /** Slow threshold in milliseconds (default 1000). */
  slowMs?: number
  /** Fraction of successful operations to keep in 'always' mode (default 1). */
  sampleRate?: number
  /** Additional case-insensitive keys to mask recursively in structured data. */
  redact?: readonly string[]
  /** Maximum recorded steps and events per operation, excluding the root (default 100). */
  maxEntries?: number
  /** Approximate budget for captured text and fields per operation (default 32768). */
  maxBytes?: number
  /** Maximum queued and in-flight reports before dropping new ones (default 128). */
  maxPending?: number
  /** Override automatic terminal colour detection. */
  color?: boolean
  /** A reporting failure never replaces the operation's result or error. */
  onReporterError?: (error: unknown) => unknown
}
