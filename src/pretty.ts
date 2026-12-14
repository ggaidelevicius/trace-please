import type { TraceError, TraceEvent, TraceReport, TraceStep } from './types.js'

const badge = { ok: '✓', error: '✗', pending: '…' }
const tone = { ok: 32, error: 31, pending: 33 }
const sgr = /\x1b\[[\d;]*m/g

function clip(text: string, limit: number): string {
  // Keep user input on one line and prevent it from controlling the terminal.
  const clean = text.replace(sgr, '').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g, ' ')
  return clean.length <= limit ? clean : clean.slice(0, limit - 1) + '…'
}

function time(ms: number): string {
  if (ms >= 1000) return Math.round(ms) / 1000 + 's'
  return Number(ms.toFixed(ms < 10 ? 2 : 0)) + 'ms'
}

function valueText(value: unknown): string {
  if (typeof value === 'string' && /^[\w./:@+-]+$/.test(value)) return value
  return JSON.stringify(value) ?? String(value)
}

/** Render a captured report without changing the data sent to other sinks. */
export function formatTrace(report: TraceReport, options: { color?: boolean } = {}): string {
  const paint = (code: number, text: string) => (options.color ? `\x1b[${code}m${text}\x1b[0m` : text)
  const dim = (text: string) => paint(2, text)
  const width = (text: string) => text.replace(sgr, '').length
  const rows: (string | { label: string; offset: string; duration: string })[] = []
  const stacks = new Set<string>()
  let labelWidth = 0

  function fields(node: TraceStep | TraceEvent, indent: string) {
    let line = ''
    for (const [key, value] of Object.entries(node.context)) {
      const title = clip(key, 24) + '='
      const pair = dim(title) + clip(valueText(value), Math.max(10, 94 - width(indent) - title.length))
      if (line && width(indent + line + '  ' + pair) > 94) {
        rows.push(indent + line)
        line = ''
      }
      line += (line ? '  ' : '') + pair
    }
    if (line) rows.push(indent + line)
  }

  // Distinct retries can share a call site. Show each failure but print a given stack once.
  function failure(error: TraceError, indent: string, cause = false) {
    const label = (cause ? 'Caused by ' : '') + error.name + ': ' + error.message
    rows.push(indent + paint(31, clip(label, 100 - width(indent))))
    if (error.stack && stacks.has(error.stack)) return
    if (error.stack) stacks.add(error.stack)
    const frames =
      error.stack
        ?.split('\n')
        .map(s => s.trim())
        .filter(s => s.startsWith('at ')) ?? []
    const app = frames.filter(s => !/node:internal|\/trace-please\/dist\//.test(s))
    for (const frame of (app.length ? app : frames).slice(0, 3)) {
      const short = frame.replace(/(?:file:\/\/)?\/(?:[^/()]+\/)+([^/()]+\/[^/()]+:\d+:\d+)/, '$1')
      rows.push(indent + dim('  ' + clip(short, 98 - width(indent))))
    }
    if (error.cause) failure(error.cause, indent, true)
  }

  const errorOf = (node: TraceStep) => (node.errorRef === 'root' ? report.error : node.error)

  function branch(step: TraceStep, prefix: string) {
    const indent = prefix + (step.children.length ? dim('│  ') : '   ')
    fields(step, indent)
    for (const [index, node] of step.children.entries()) {
      const last = index === step.children.length - 1
      const edge = dim(last ? '└─ ' : '├─ ')
      const marker = node.kind === 'event' ? paint(36, '•') : paint(tone[node.status], badge[node.status])
      const label = prefix + edge + marker + ' ' + clip(node.name, Math.max(10, 56 - width(prefix)))
      labelWidth = Math.max(labelWidth, width(label))
      const offset = '+' + time(node.startMs)
      const duration = node.kind === 'step' ? time(node.durationMs) : ''
      rows.push({ label, offset, duration })
      const next = prefix + (last ? '   ' : dim('│  '))
      if (node.kind === 'step') branch(node, next)
      else fields(node, next + '   ')
    }
    // Leave a bubbled exception at the child that actually failed.
    const error = errorOf(step)
    if (!error) return
    const bubbled = step.children.some(child => {
      if (child.kind === 'event') return false
      const cause = errorOf(child)
      return (
        cause &&
        cause.name === error.name &&
        cause.message === error.message &&
        cause.stack === error.stack
      )
    })
    if (!bubbled) failure(error, prefix + '   ')
  }

  const status = paint(tone[report.status], report.status.toUpperCase())
  const title = status + '  ' + paint(1, clip(report.name, 48)) + '  ' + time(report.durationMs)
  const details = clip(report.startedAt.slice(11), 16) + '  #' + clip(report.traceId, 36)
  rows.push(title + dim((width(title) + details.length > 96 ? '\n   ' : '    ') + details))
  branch(report, '')
  if (report.dropped) rows.push(paint(33, `… ${report.dropped} omitted`))

  return rows
    .map(row => {
      if (typeof row === 'string') return row
      const gap = ' '.repeat(labelWidth - width(row.label) + 2)
      return (
        row.label +
        gap +
        dim(row.offset.padStart(8)) +
        (row.duration ? '  ' + row.duration.padStart(8) : '')
      )
    })
    .join('\n')
}
