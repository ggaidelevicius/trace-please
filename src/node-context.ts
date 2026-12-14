import { AsyncLocalStorage } from 'node:async_hooks'
import { makeLogger } from './core.js'
import { nodeId } from './node-id.js'
import type { Delivery } from './delivery.js'
import type { LoggerOptions, Trace } from './types.js'

export function makeNodeLogger<C extends object>(options: LoggerOptions, transport?: Delivery) {
  return makeLogger<C>(options, bindTrace, send => setImmediate(send), 'pretty', transport, nodeId)
}

const storage = new AsyncLocalStorage<Trace>()
export function bindTrace(log: Trace, run: () => void) {
  storage.run(log, run)
}

/** The innermost active Node.js step, or undefined outside an operation. */
export function currentTrace(): Trace | undefined {
  try {
    const active = storage.getStore()
    return active?.active ? active : undefined
  } catch {
    return undefined
  }
}
