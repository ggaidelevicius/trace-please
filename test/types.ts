import { createLogger, currentTrace, start, trace, type TraceReport } from 'trace-please'
import { createLogger as createBrowserLogger } from 'trace-please/browser'

interface UploadFields {
  file: string
  sizeMB: number
  status: number
}

const logger = createLogger<UploadFields>({
  reporter(report: TraceReport) {
    console.log(report.name)
  },
})
const root = logger.start('upload', { file: 'photo.jpg' })
root.set({ sizeMB: 4.2 })
const child = root.start('write')
child.event('retry', { attempt: 1 })
child.end({ status: 200 })
// @ts-expect-error Wrong field name
root.set({ fil: 'photo.jpg' })
// @ts-expect-error Wrong field type in child
child.end({ status: 'ok' })
// @ts-expect-error Initial fields are checked too
logger.start('upload', { file: 12 })
// @ts-expect-error Only supported modes are valid
createLogger({ mode: 'verbose' })
root.end()
const typed: Promise<number> = logger.trace('upload', async log => {
  log.set({ sizeMB: 1 })
  return log.step('query', () => 1)
})
const result: Promise<string> = trace('plain', () => 'ok')
start('manual').event('start')
currentTrace()?.set({ customer: 41 })
const web: Promise<boolean> = createBrowserLogger().trace('click', async () => true)

const resize = async (file: string, width: number) => ({ file, width })
const resized: Promise<{ file: string; width: number }> = root.run('thumbnail', resize, 'test.jpg', 480)
const sync: Promise<number> = root.run('calculate', (n: number) => n + 1, 1)
// @ts-expect-error width must be numeric
root.run('thumbnail', resize, 'test.jpg', '480')
// @ts-expect-error missing width
root.run('thumbnail', resize, 'test.jpg')

import { createRustLogger, type RustLogger } from 'trace-please/rust'
const writer: RustLogger<UploadFields> = createRustLogger({
  destination: 'uploads.gz',
  compression: 'gzip',
})
writer.start('upload', { file: 'hero.jpeg' }).end()
const delivered: number = writer.stats().deliveredReports
const closed: Promise<boolean> = writer.close(5000)
// @ts-expect-error A file destination is required
createRustLogger({ compression: 'gzip' })
// @ts-expect-error The Rust writer replaces the JS reporter
createRustLogger({ destination: 'out', reporter: 'json' })

import { run, step, event, set } from 'trace-please'
import { requestTrace } from 'trace-please/http'
import type { IncomingMessage, ServerResponse } from 'node:http'

const runExisting: Promise<{ file: string; width: number }> = run('upload', resize, 'a.jpg', 480)
const callExisting: Promise<number> = logger.run('job', (n: number) => n + 1, 1)
const callStep: Promise<{ file: string; width: number }> = step('image', resize, 'photo.jpg', 64)
const callScoped: Promise<string> = logger.trace('upload', { file: 'test.jpg' }, async log => {
  const active: boolean = log.active
  return log.step('write', { sizeMB: 42 }, child => {
    child.set({ status: 201 })
    return 'ok'
  })
})
const browserScoped: Promise<number> = createBrowserLogger().trace('click', { x: 1 }, log =>
  log.step('render', { y: 2 }, () => 3),
)
const topLevel: Promise<number> = trace('file', { filename: 'hello' }, log => log.step('copy', () => 3))
set({ requestId: 123 })
event('checked', { count: 1 })
// @ts-expect-error run infers the original function's parameter types
run('image', resize, 99, 'bad')
// @ts-expect-error step forwards the full argument list
step('image', resize, 'a.jpg')
// @ts-expect-error initial metadata uses the typed logger's context
logger.trace('upload', { status: 'wrong' }, () => 1)
// @ts-expect-error typed initial fields in nested steps
root.step('upload', { notAField: 42 }, () => 1)
const ready: Promise<boolean> = writer.ready()
declare const req: IncomingMessage
declare const res: ServerResponse
const handler = requestTrace({ logger: createLogger(), name: 'photos' })
const forwarded: string = handler(req, res, () => 'ok')
handler.errorHandler(new Error('example'), req, res, error => {})

// Consumers often have interfaces without a generic string index signature.
declare const metadata: UploadFields
set(metadata)
event('metadata', metadata)
start('upload', metadata).end(metadata)
trace('upload', metadata, log => log.set(metadata))
// @ts-expect-error fields must be objects
start('upload', 'string')
// @ts-expect-error initial fields cannot be a number
trace('upload', 123, log => log.end())
// @ts-expect-error typed fields still reject unknown facts
logger.trace('upload', { other: 'hi' }, () => 3)
