import { currentTrace, makeNodeLogger } from './node-context.js'
import type { Logger, LoggerOptions } from './types.js'

export type * from './types.js'
export { formatTrace } from './pretty.js'
export { currentTrace }

/** Configure a reporter, filtering and capture limits once for your application. */
export function createLogger<Context extends object = object>(
  options: LoggerOptions = {},
): Logger<Context> {
  return makeNodeLogger<Context>(options)
}

const defaults = createLogger()

/** Call an existing function once, automatically recording its timing and outcome. */
export const run = defaults.run
/** Get a callback handle and automatic completion. Optional initial fields precede the callback. */
export const trace = defaults.trace
/** Manually finish the operation with end() or fail(). Does not establish async context. */
export const start = defaults.start
/** Wait for reports from the default logger to settle. */
export const flush = defaults.flush
/** Check the default logger for dropped reports or internal errors. */
export const stats = defaults.stats

/** Add facts to the current Node.js trace. Safe to call from an untraced helper. */
export function set(fields: object): void {
  currentTrace()?.set(fields)
}

/** Append an observation to the current Node.js trace, if there is one. */
export function event(name: string, fields?: object): void {
  currentTrace()?.event(name, fields)
}

/**
 * Call a function with its own arguments. Inside a Node.js trace it becomes a
 * timed child. Outside a trace it still runs. A caught error allows a retry.
 */
export function step<A extends unknown[], T>(
  name: string,
  fn: (...args: A) => T | PromiseLike<T>,
  ...args: A
): Promise<T> {
  const parent = currentTrace()
  return parent ? parent.step(name, () => fn(...args)) : untraced(fn, args)
}

async function untraced<A extends unknown[], T>(
  fn: (...args: A) => T | PromiseLike<T>,
  args: A,
): Promise<T> {
  return fn(...args)
}
