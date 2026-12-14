import { start } from './index.js'
import { bindTrace } from './node-context.js'
import type { Logger, Trace } from './types.js'

// Structural types work with both Node and Express without a framework dependency.
interface RequestLike {
  readonly method?: string | undefined
}

interface ResponseLike {
  readonly statusCode: number
  readonly writableFinished?: boolean
  readonly headersSent?: boolean
  once(event: 'finish' | 'close', listener: () => void): unknown
  removeListener(event: 'finish' | 'close', listener: () => void): unknown
}

export interface RequestTraceOptions {
  /** Defaults to the shared Node logger. */
  logger?: Pick<Logger, 'start'>
  /** A fixed operation name. Defaults to http.request. */
  name?: string
}

/**
 * Start a trace for each request and finish it when the response finishes or closes.
 * Only method and status are collected automatically. Register the error handler
 * after the routes and before your existing error handler to retain the exception.
 *
 * @example
 * import { requestTrace } from 'trace-please/http'
 * const requests = requestTrace()
 * app.use(requests)
 * app.use('/photos', photos)
 * app.use(requests.errorHandler)
 */
export function requestTrace(options: RequestTraceOptions = {}) {
  // Error middleware can run outside the original async scope. A response identity
  // also lets us wait for the application's final status before reporting an error.
  const pending = new WeakMap<ResponseLike, (error: unknown) => void>()

  function requests<T>(req: RequestLike, res: ResponseLike, next: () => T): T {
    if (pending.has(res)) return next()
    let log: Trace
    try {
      const { logger, name = 'http.request' } = options
      const method = req.method
      const fields = typeof method === 'string' ? { method } : undefined
      log = logger ? logger.start(name, fields) : start(name, fields)
    } catch {
      return next()
    }

    let done = false
    let failure: { error: unknown } | undefined
    function remember(error: unknown) {
      failure ??= { error }
    }
    function detach() {
      pending.delete(res)
      try {
        res.removeListener('finish', finish)
      } catch {}
      try {
        res.removeListener('close', close)
      } catch {}
    }
    function finish() {
      complete(false)
    }
    function close() {
      complete(true)
    }
    function complete(early: boolean) {
      if (done) return
      done = true
      detach()
      let status: number | undefined
      try {
        early = early && !res.writableFinished
        // Node's default 200 can be misleading when a client left before headers.
        if (!early || res.headersSent) {
          const code = res.statusCode
          if (Number.isInteger(code)) {
            status = code
            log.set({ status })
          }
        }
      } catch {}
      try {
        if (failure) log.fail(failure.error)
        else if (early) log.fail('Connection closed early')
        else if (status !== undefined && status >= 500) log.fail('HTTP ' + status)
        else log.end()
      } catch {}
    }

    try {
      if (log.active) {
        pending.set(res, remember)
        res.once('finish', finish)
        res.once('close', close)
      }
    } catch {
      detach()
    }

    // Keep the application result separate from any context setup/teardown
    // exception. Even a binder that fails after calling next cannot replay it.
    let entered = false
    let result!: T
    let thrown: { error: unknown } | undefined
    function enter() {
      if (entered) return
      entered = true
      try {
        result = next()
      } catch (error) {
        thrown = { error }
      }
    }
    try {
      bindTrace(log, enter)
    } catch {}
    if (!entered) enter()
    if (thrown) {
      remember(thrown.error)
      close()
      throw thrown.error
    }
    return result
  }

  function errorHandler<T>(
    error: unknown,
    _req: RequestLike,
    res: ResponseLike,
    next: (error: unknown) => T,
  ): T {
    pending.get(res)?.(error)
    return next(error)
  }

  return Object.assign(requests, { errorHandler })
}
