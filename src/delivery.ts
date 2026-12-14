import type { LoggerOptions, Reporter, TraceReport } from './types.js'

export type Schedule = (send: () => void) => void
export type Delivery = ReturnType<typeof createDelivery>

// Share a single scheduling turn and promise across bursts of synchronous reports.
// A promise from an async reporter occupies one slot only until that report settles.
export function createDelivery(
  reporter: Reporter,
  schedule: Schedule,
  limit: number,
  onError: LoggerOptions['onReporterError'],
  stats: { internalErrors: number; droppedReports: number },
) {
  const pending = new Set<Promise<void>>()
  let queued: TraceReport[] | undefined
  let outstanding = 0

  async function failed(reason: unknown) {
    stats.droppedReports++
    stats.internalErrors++
    try {
      await onError?.(reason)
    } catch {
      stats.internalErrors++
    }
  }

  function deliver(report: TraceReport) {
    try {
      const result = reporter(report)
      if (result && (typeof result === 'object' || typeof result === 'function')) {
        return Promise.resolve(result)
          .catch(failed)
          .finally(() => outstanding--)
      }
    } catch (error) {
      return failed(error).finally(() => outstanding--)
    }
    outstanding--
  }

  function drain(batch: TraceReport[], schedulingError?: { reason: unknown }) {
    queued = undefined
    let running: Promise<unknown>[] | undefined
    for (const report of batch) {
      const task = schedulingError
        ? failed(schedulingError.reason).finally(() => outstanding--)
        : deliver(report)
      if (task) (running ??= []).push(task)
    }
    batch.length = 0
    if (running) return Promise.all(running).then(() => {})
  }

  function send(report: TraceReport) {
    if (outstanding >= limit) {
      stats.droppedReports++
      return
    }
    outstanding++
    if (queued) {
      queued.push(report)
      return
    }
    const batch = (queued = [report])
    const job = new Promise<void>(resolve => schedule(resolve))
      .then(
        () => drain(batch),
        reason => drain(batch, { reason }),
      )
      .finally(() => pending.delete(job))
    pending.add(job)
  }

  async function flush(timeoutMs = 1000) {
    if (!pending.size) return true
    const done = Promise.all([...pending]).then(() => true)
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<boolean>(resolve => {
      const ms = Number.isSafeInteger(timeoutMs) && timeoutMs >= 0 ? timeoutMs : 1000
      timer = setTimeout(() => resolve(false), ms)
    })
    try {
      return await Promise.race([done, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  return { send, flush }
}
