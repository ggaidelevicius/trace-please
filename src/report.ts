import { formatTrace } from './pretty.js'
import type { LoggerOptions, Reporter, TraceReport, TraceStep } from './types.js'

function group(step: TraceStep, root?: TraceReport): void {
  const title = `${step.status.toUpperCase()}  ${step.name}  ${step.durationMs} ms`
  console.groupCollapsed('%s', title)
  try {
    if (root) console.log({ traceId: root.traceId, startedAt: root.startedAt, dropped: root.dropped })
    if (Object.keys(step.context).length) console.log(step.context)
    for (const entry of step.children) {
      if (entry.kind === 'step') group(entry)
      else console.log('%s', `+${entry.startMs} ms  ${entry.name}`, entry.context)
    }
    if (step.error) console.error(step.error)
  } finally {
    console.groupEnd()
  }
}

export function getReporter({ reporter, color }: LoggerOptions): Reporter {
  switch (reporter) {
    case 'console':
      return report => group(report, report)
    case 'json':
      return report => console.log(JSON.stringify(report))
    case 'pretty':
    case undefined:
      return report => {
        const ansi =
          color ??
          Boolean(typeof process !== 'undefined' && process.stdout?.isTTY && !process.env.NO_COLOR)
        console.log(formatTrace(report, { color: ansi }))
      }
    default:
      return reporter
  }
}
