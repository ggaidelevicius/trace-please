import { makeLogger } from './core.js'
import type { Logger, LoggerOptions, Trace } from './types.js'

export type * from './types.js'
export { formatTrace } from './pretty.js'

/** Pass the callback's log explicitly to helpers in a browser. */
export function createLogger<Context extends object = object>(
  options: LoggerOptions = {},
): Logger<Context> {
  return makeLogger<Context>(
    options,
    (_, run) => run(),
    send => setTimeout(send, 0),
    'console',
  )
}

const defaults = createLogger()
/** Automatically finish an existing function call. Pass handles explicitly for nested browser work. */
export const run = defaults.run
/** Give the callback an explicit handle and finish when it settles. */
export const trace = defaults.trace
/** Start an operation that you will finish with end() or fail(). */
export const start = defaults.start
/** Wait for the default reporter to settle. */
export const flush = defaults.flush
/** Check the default logger for dropped reports or internal errors. */
export const stats = defaults.stats

// Keep imports safe for shared server/client modules. Browsers cannot reliably
// infer an async parent across concurrent work. Never use a global stack here.
/** Always undefined in a browser. Use the handle passed to trace(). */
export function currentTrace(): Trace | undefined {
  return undefined
}
/** No ambient context in a browser. Use log.set() on the callback handle. */
export function set(_fields: object): void {}
/** No ambient context in a browser. Use log.event() on the callback handle. */
export function event(_name: string, _fields?: object): void {}
/** Runs the function without a parent. To record a browser step, use log.step() on the handle. */
export async function step<A extends unknown[], T>(
  _name: string,
  fn: (...args: A) => T | PromiseLike<T>,
  ...args: A
): Promise<T> {
  return fn(...args)
}
