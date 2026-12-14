# Trace Please

**Stop reading logs. Start reading what happened.**

Trace Please turns each operation in your app (a request, an upload, a job) into one readable tree of steps, timings, facts, retries, and errors. You add a few calls to the code you already have. It follows your async code on its own, keeps out of your way when things go right, and hands you the whole story when they don't.

[![npm](https://img.shields.io/npm/v/trace-please)](https://www.npmjs.com/package/trace-please)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)
![browser: 5 KB gzip](https://img.shields.io/badge/browser-5%20KB%20gzip-blue)
![license: MIT](https://img.shields.io/badge/license-MIT-blue)

```text
ERROR  media.upload  144ms    05:52:53.412Z  #3e0402a2-48a0-4df5-9045-1aacefd168d0
│  file=hero-banner.jpg  sizeMB=4.2
├─ • File accepted                +0.32ms
│     type=image/jpeg
├─ ✓ thumbnail                    +0.36ms      36ms
│     width=480  format=webp  sizeKB=124
├─ ✓ metadata                     +0.45ms      13ms
│  └─ • Removed GPS coordinates     +14ms
└─ ✗ storage                        +36ms     108ms
   │  region=ap-southeast-2  authorization="[REDACTED]"
   ├─ ✗ PUT attempt 1               +36ms      41ms
   │     requestId=req_7fa1
   │     TimeoutError: Storage did not respond within 40 ms
   │       at putObject (examples/upload.mjs:47:40)
   │       at async saveWithRetry (examples/upload.mjs:31:14)
   ├─ • Retry scheduled             +78ms
   │     delayMs=25
   └─ ✗ PUT attempt 2              +103ms      41ms
         requestId=req_7fa2
         TimeoutError: Storage did not respond within 40 ms
```

That's one failed upload, printed once. It shows two parallel steps, both storage attempts with their own timings and stacks, the retry between them, and a credential masked before it ever left the process. Here's all the tracing code it took:

```js
import * as log from 'trace-please'

async function uploadPhoto(file) {
  log.set({ file: file.name, sizeMB: file.sizeMB })
  log.event('File accepted', { type: file.type })

  await Promise.all([
    log.step('thumbnail', resize, file, 480),
    log.step('metadata', readMetadata, file),
  ])

  return log.step('storage', saveWithRetry, file)
}

await log.run('media.upload', uploadPhoto, file)
```

There's no logger instance to pass around, no `try`/`catch` added for logging, and no span objects to open and close. `resize`, `saveWithRetry`, and every function they call can use `log.set()`, `log.event()`, and `log.step()` from anywhere, and each call lands on the right step, even across `await` and in parallel. The full source is in [`examples/upload.mjs`](examples/upload.mjs).

```sh
npm install trace-please
```

---

## Why Trace Please

**One record per operation, not hundreds of log lines.** A normal logger records messages, and you put the story back together later from timestamps and request IDs. Trace Please records the operation itself: what it set, what happened, what it called, how long each part took, and how it ended.

**History, not just the final state.** If a payment goes `pending`, then `declined`, then `retrying`, then `successful`, a logger that merges fields ends up with `successful` and loses the interesting part. Here, `set()` keeps the current facts and `event()` keeps the timeline. A retry that recovers still shows the attempt that failed.

**Instrumentation that can't break your app.** Tracing never changes your return values, never swallows or replaces your exceptions, and never runs your function twice. Reporters run after your code returns. A reporter that throws, rejects, or hangs is contained and counted. If capture fails, you get partial data or a no-op handle, never an exception from a logging call.

**Pino-class speed.** On Node 26, Trace Please writes complete trace trees to disk as fast as Pino writes flat JSON lines, serves more HTTP requests per second with logging on, and writes about three times faster than evlog. See [the numbers](#performance), including where Pino still wins.

**Safe defaults.** Common secrets such as `authorization`, `cookie`, `password`, `apiKey`, and `accessToken` are masked at any depth, before a value is stored. Every trace has a memory budget, so a runaway loop can't take the process down with it.

**Runs anywhere.** It has zero runtime dependencies and works in Node.js 20+ and modern browsers. The browser build is about 5 KB gzipped. TypeScript types are included, and you can declare a field schema to catch typos.

---

## Contents

- [Quick start](#quick-start)
- [The four calls you need](#the-four-calls-you-need)
- [Only print what matters](#only-print-what-matters)
- [Express and Node HTTP](#express-and-node-http)
- [Send traces to your existing logger](#send-traces-to-your-existing-logger)
- [Browsers](#browsers)
- [Explicit handles](#explicit-handles)
- [TypeScript](#typescript)
- [Rust file writer (optional)](#rust-file-writer-optional)
- [Configuration](#configuration)
- [Report format](#report-format)
- [Safety guarantees and limits](#safety-guarantees-and-limits)
- [Performance](#performance)
- [Developing Trace Please](#developing-trace-please)

---

## Quick start

```js
import * as log from 'trace-please'

const user = await log.run('account.load', loadAccount, userId)
```

`log.run(name, fn, ...args)` calls your existing function with the arguments you pass and gives you back exactly what it returns or throws. While `fn` runs, `log.set()`, `log.event()`, and `log.step()` anywhere below it attach to this trace. When `fn` settles, the trace is reported once.

The default reporter prints the tree above to your terminal, in color when it's a TTY. To pick what gets printed and where, create a configured logger once and start traces from it. The helper calls stay the same:

```js
import * as log from 'trace-please'

export const tracer = log.createLogger({ mode: 'errors', reporter: 'json' })

await tracer.run('checkout', checkout, cart)
// checkout() and everything it calls still use log.set(), log.event(), and log.step()
```

Try the demos in a built checkout:

```sh
node examples/upload.mjs             # the trace at the top of this page
node examples/upload.mjs --success   # the retry recovers, and the failed attempt is still recorded
```

---

## The four calls you need

| Call | What it records | Use it for |
| --- | --- | --- |
| `log.run(name, fn, ...args)` | A new trace around `fn` | The edge of an operation: a request, job, command, or message |
| `log.step(name, fn, ...args)` | A timed child step around `fn` | Any meaningful unit of work: a query, an API call, a resize |
| `log.set(fields)` | Facts on the current step, where a later value replaces an earlier one | IDs, sizes, statuses, and results |
| `log.event(name, fields?)` | A timestamped entry in the step's history | Things that happened: cache misses, retries, state changes |

A few details make these easy to drop into existing code:

- **They're safe to call anywhere.** Outside a trace, `set()` and `event()` do nothing, and `step()` just calls your function. You can instrument a shared helper without worrying about who calls it.
- **A failed step doesn't fail the operation.** `step()` records the error on that step and rethrows it. Catch it and retry, and the trace shows the failed attempt next to the one that worked. The operation only fails if the error leaves `run()`.
- **Pass the function and its arguments separately.** Write `log.step('resize', resize, file, 480)`, not `log.step('resize', resize(file, 480))`. That way Trace Please can time the call and catch errors it throws synchronously. For methods, pass a closure: `log.step('save', () => db.save(row))`.
- **Arguments and return values stay private.** Nothing is recorded unless you pass it to `set()` or `event()`.

`log.flush()` waits for queued reports to finish, which is handy at the end of a CLI script or a test. `log.stats()` returns counters for dropped reports and internal errors.

---

## Only print what matters

Recording is cheap. Printing is where the cost is. Trace Please captures everything and lets you decide what's worth reporting:

```js
log.createLogger({ mode: 'errors' })             // only operations that failed
log.createLogger({ mode: 'slow', slowMs: 500 })  // failures, plus anything slower than 500 ms
log.createLogger({ sampleRate: 0.05 })           // 5% of successes, plus every failure
```

Filters look at how the **whole operation** ended. An upload that failed its first storage attempt but recovered counts as a success. When you do print it, the failed attempt is still in the tree.

Failures are never sampled out.

---

## Express and Node HTTP

`trace-please/http` creates one trace per request. Register the middleware before your routes and its error handler after them:

```js
import express from 'express'
import * as log from 'trace-please'
import { requestTrace } from 'trace-please/http'

const app = express()
const requests = requestTrace({ name: 'http.request' })

app.use(express.json())
app.use(requests)

app.post('/photos', async (req, res) => {
  log.set({ albumId: req.body.albumId })
  const photo = await log.step('save', savePhoto, req.body)
  res.json(photo)
})

app.use(requests.errorHandler) // records the original exception, then passes it on
app.use(yourErrorHandler)
```

The trace ends when the response finishes or the client disconnects. Responses with a 5xx status, closed connections, and errors that reach the error handler are marked as failures. Only `method` and `status` are recorded automatically. Headers, URLs, query strings, and bodies are left out unless you add them yourself.

The middleware works with a plain `node:http` server too:

```js
const requests = requestTrace()
http.createServer((req, res) => requests(req, res, () => handle(req, res)))
```

To use your own logger configuration, pass it in with `requestTrace({ logger: tracer })`.

---

## Send traces to your existing logger

A reporter is just a function that receives a finished report. If you already use Pino, Winston, Datadog, or anything else, keep it and hand it the trace:

```js
import pino from 'pino'
import * as log from 'trace-please'

const pinoLogger = pino()

export const tracer = log.createLogger({
  mode: 'slow',
  slowMs: 1000,
  reporter: report =>
    report.status === 'error'
      ? pinoLogger.error({ trace: report }, report.name)
      : pinoLogger.warn({ trace: report }, report.name),
})
```

The built-in reporters are `'pretty'` for a terminal tree (the default in Node), `'json'` for one JSON line per operation, and `'console'` for collapsible `console.group` output (the default in browsers). To render a report yourself, use `formatTrace(report, { color: false })`.

---

## Browsers

Browsers have no `AsyncLocalStorage`, so concurrent work can't be traced implicitly. In a browser, use the handle that `trace()` gives you and pass it to the code you want included:

```js
import { trace } from 'trace-please'  // bundlers pick the browser build automatically

await trace('checkout.submit', { cartId }, async log => {
  log.event('Validated')
  const order = await log.step('create order', () => api.createOrder(cart))
  log.set({ orderId: order.id })
})
```

The import is safe in code shared between server and client. In a browser, the ambient `set()` and `event()` calls do nothing and `step()` just runs the function, so nothing breaks, but only work recorded through a handle is captured. You can also import the browser build directly with `trace-please/browser`.

---

## Explicit handles

Sometimes a callback doesn't fit your control flow: an event emitter, a state machine, or a step that starts in one place and ends in another. `start()` gives you a handle you can finish yourself:

```js
import { start } from 'trace-please'

const job = start('import.csv', { file: name })
const parse = job.start('parse')

stream.on('end', () => {
  parse.end({ rows })
  job.end()
})
stream.on('error', error => {
  parse.fail(error)
  job.fail(error)
})
```

Every handle has the same methods:

| Method | Behavior |
| --- | --- |
| `set(fields)` / `event(name, fields?)` | Record facts or history on this step |
| `start(name, fields?)` | Open a child step that you close yourself |
| `step(name, fields?, log => ...)` | Run a child step that closes itself. A failure stays on the child |
| `run(name, fn, ...args)` | Run a required child. A failure fails the whole trace |
| `end(fields?)` / `fail(error)` | Close the step. The first call wins and later calls are ignored |
| `active` | `false` once the step has closed or capture is off. Check it before you compute expensive fields |
| `traceId` | A UUIDv4 shared by every step in the operation |

Closing the root queues the report. A child that is still open when its parent closes is shown as `pending`. Trace Please never waits on it or cancels it.

`trace(name, fields?, log => ...)` is the callback form: you get a handle, and the trace closes automatically when the callback returns or throws. It's the same in Node and in browsers.

---

## TypeScript

Types are included. Every API accepts ordinary interfaces as fields. To catch misspelled keys and wrong value types, declare a schema on the logger:

```ts
interface UploadFields {
  file: string
  sizeMB: number
  status: number
}

const tracer = createLogger<UploadFields>()

await tracer.trace('upload', { file: 'hero.jpg' }, async log => {
  log.set({ sizeMB: 4.2 })   // ok
  log.set({ sizeMb: 4.2 })   // error: did you mean 'sizeMB'?
  log.set({ status: 'ok' })  // error: string is not assignable to number
})
```

`run()` and `step()` infer the wrapped function's parameter and return types, so `log.step('resize', resize, 'a.jpg')` is a type error when `resize` also expects a width.

---

## Rust file writer (optional)

If you write traces to a file at high volume, `trace-please/rust` moves serialization finishing, gzip compression, and disk I/O into a separate Rust process. Your app keeps capture and redaction. The writer gets batches over a pipe and shares no memory with Node, so a crash or a stall in the writer can't take your process with it.

```sh
npx trace-please-build   # needs Rust with Cargo 1.79+; nothing runs at install time
```

```js
import * as log from 'trace-please'
import { createRustLogger } from 'trace-please/rust'

const tracer = createRustLogger({
  destination: './traces.ndjson.gz',
  compression: 'gzip',
  onReporterError: error => console.warn('Trace writer failed', error),
})

await tracer.ready() // optional startup check, resolves false if the writer can't start
await tracer.run('media.upload', uploadPhoto, file)

// During graceful shutdown:
await tracer.close()
```

<details>
<summary>How delivery works</summary>

- **Format.** NDJSON, one report per line. With `compression: 'gzip'`, each batch is a complete gzip member. Standard tools such as `zcat` and `gunzip` read concatenated members.
- **Batching.** Up to `batchSize` reports (default 128) per batch, sent after at most `batchDelayMs` (default 2 ms). Up to four batches can wait for acknowledgement at once.
- **Backpressure.** `maxPending` (default 1,024) caps reports that are queued or awaiting acknowledgement. When the queue is full, new reports are dropped and counted. Reports over 4 MiB once encoded are dropped.
- **Failure.** If startup or a write goes unacknowledged for `ackTimeoutMs` (default 5,000 ms), the writer is stopped. Your app keeps running, and the logger drops reports until you create a new one. Unacknowledged reports are counted as dropped and are never replayed.
- **Durability.** Acknowledgement means the operating system accepted the bytes. There is no `fsync`, automatic restart, or file rotation. A forced exit can lose buffered reports.
- **Files.** Use one destination per process. New files are created with mode `0600` on Unix.
- **Observability.** `tracer.stats()` returns `deliveredReports`, `pendingReports`, `droppedReports`, and `internalErrors`. Check them after `close()`.
- **Read-only installs.** Run `npx trace-please-build --output ./trace-writer` and pass the absolute path as `binaryPath`.

</details>

---

## Configuration

Every option is optional. `createRustLogger` accepts the same options except `reporter` and `color`, plus the Rust options above.

| Option | Default | Behavior |
| --- | --- | --- |
| `reporter` | `'pretty'` in Node, `'console'` in browsers | `'pretty'`, `'json'`, `'console'`, or `(report) => unknown` |
| `mode` | `'always'` | `'errors'` reports failed operations. `'slow'` reports failures plus operations that take at least `slowMs` |
| `slowMs` | `1000` | Threshold for `mode: 'slow'` |
| `sampleRate` | `1` | Fraction of successful operations to report in `'always'` mode. Failures are always kept |
| `redact` | none | Extra field names to mask, in addition to the built-in list |
| `enabled` | `true` | Set to `false` to turn off capture completely. Your functions still run |
| `maxEntries` | `100` | Steps and events recorded per operation. Nesting is capped at 24 levels |
| `maxBytes` | `32768` | Approximate budget for captured field data per operation. Up to a quarter, at most 8 KiB, is held back for the final error |
| `maxPending` | `128` | Reports queued for the reporter before new ones are dropped |
| `color` | auto | Force ANSI color on or off for `'pretty'` output. `NO_COLOR` is respected |
| `onReporterError` | none | Called when a reporter throws or rejects. Don't log back into the same logger from it |

**Built-in redaction** masks these field names at any depth, ignoring case, `-`, and `_`: `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `password`, `passwd`, `passphrase`, `secret`, `client_secret`, `private_key`, `secret_access_key`, `api_key`, `x-api-key`, `token`, `access_token`, `refresh_token`, `id_token`, `auth_token`, `bearer_token`, `api_token`, and `jwt`. Matching is by whole name, so `stripeToken` is not masked unless you add it to `redact`.

**Value capture.** Fields are copied when you record them, so changing an object afterwards doesn't change the trace. Objects nested more than six levels deep are shown as `[Truncated]`, and arrays and objects keep their first 50 entries. Circular references, getters, and `BigInt` values are handled safely. Anything cut by a limit is counted in `report.dropped`.

---

## Report format

Every reporter receives a `TraceReport`, which is also exactly what the `'json'` reporter prints:

```ts
interface TraceReport extends TraceStep {
  traceId: string     // UUIDv4
  startedAt: string   // ISO 8601
  dropped: number     // entries or bytes cut by capture limits
}

interface TraceStep {
  kind: 'step'
  name: string
  status: 'ok' | 'error' | 'pending'
  startMs: number     // offset from the start of the operation
  durationMs: number
  context: Record<string, unknown>        // everything from set()
  children: (TraceStep | TraceEvent)[]    // steps and events, in the order they began
  error?: { name: string; message: string; stack?: string; cause?: TraceError }
  errorRef?: 'root'   // this step's error is stored once at report.error
}

interface TraceEvent {
  kind: 'event'
  name: string
  startMs: number
  context: Record<string, unknown>
}
```

In the pretty tree, the `+` column is the time since the operation started and the right-hand column is the step's duration. `✓`, `✗`, and `…` mark finished, failed, and pending steps, and `•` marks events.

---

## Safety guarantees and limits

Trace Please is designed so that adding it can't make your app worse.

**Guaranteed:**

- Your function runs exactly once, with the arguments you passed, and you get back exactly what it returned or threw.
- Logging calls never throw. Bad input, unreadable objects, and broken configuration degrade to partial data or a no-op handle. Internal failures are counted in `stats().internalErrors`.
- Reporters run on a later turn of the event loop, after your code has continued. A reporter that throws, rejects, or never settles can't change your result or delay your request. Its slot in the queue is bounded by `maxPending`.
- Memory per operation is bounded by `maxEntries` and `maxBytes`.

**Worth knowing:**

- Delivery is best effort and happens in the same process. A crash or forced exit can lose reports that are still queued. Call `flush()` or `close()` during graceful shutdown.
- A reporter that does heavy synchronous work still runs on your event loop. Keep reporters lean, or use the Rust writer.
- Redaction goes by field name. Free text, error messages, stack traces, and URLs aren't scanned, so only record what you mean to keep.
- Proxy traps and custom stack formatters on values you log can run your own code during capture.
- Trace Please traces one process. It doesn't propagate context between services yet.

---

## Performance

All numbers below are from Trace Please 0.1.0 on an Apple M3 Pro running Node 26.8.2, measured against Pino 10.4.0 and evlog 2.40.1. Each logger handles the same `media.upload` operation, and every twentieth operation fails with a stack trace. Every record is read back and verified, so no logger can look faster by dropping work. Across the Node 26 and Node 24 runs, 6,149,120 records were verified and none were dropped.

**End to end, writing to a file and serving HTTP** (higher is better, except latency):

| | Trace Please | Trace Please + Rust | Pino | evlog |
| --- | ---: | ---: | ---: | ---: |
| Records/s to an NDJSON file | **779,820** | 741,613 | 777,949 | 267,286 |
| HTTP requests/s with logging | **102,748** | 99,960 | 99,111 | 72,659 |
| HTTP p99 latency | **698 µs** | 756 µs | 795 µs | 942 µs |

**Cost per operation, in memory** (lower is better):

| | Trace Please | Pino | evlog |
| --- | ---: | ---: | ---: |
| Success, serialized to JSON | 0.91 µs | **0.85 µs** | 2.82 µs |
| Failure with stack, serialized to JSON | 5.57 µs | **4.85 µs** | 9.11 µs |
| Browser bundle, gzipped | **5,182 B** | 5,436 B | 14,440 B |

To be fair about it, Pino is a flat logger. In these tests it writes one preassembled object per operation. Trace Please does more for each record: it snapshots fields, masks secrets, keeps a timeline, builds a tree, times every step, and generates a trace ID. It does all that and still matches Pino on disk, edges ahead of it over HTTP, and writes to disk about three times faster than evlog. The file throughput gap between Trace Please and Pino is well within run-to-run variation, so call that one a tie.

Pino is faster where you'd expect. When output is suppressed, a disabled Pino call costs about 0.007 µs against our 0.36 µs, because Trace Please still records in case the operation fails. Pino also leads on Node 24. Capture costs the same there, so the gap comes from serializing our larger reports: 0.76 µs against 1.18 µs in memory, and 748,310 against 605,477 records/s to a file (660,570 with the Rust writer). If you're on Node 24 and throughput is your only concern, Pino is the faster choice.

The synchronous work your code waits on is small on either runtime. Capturing a typical flat trace takes **0.42 µs**, and a trace with a nested step and an event takes 1.15 µs.

Full Node 26 results, methods, and caveats: [file and HTTP benchmarks](RUST-BENCHMARKS.md) · [in-memory, heap, and bundle benchmarks](BENCHMARKS.md). The Node 24 samples are in `bench/node24/`. Interactive charts are in `bench/*.html` in [the source repository](https://github.com/ggaidelevicius/trace-please/tree/main/bench). Open them locally after cloning.

---

## Developing Trace Please

You'll need Node 20+, pnpm, and, for the Rust writer, Cargo 1.79+.

```sh
pnpm install --frozen-lockfile
pnpm test                # build, type-check, and run the test suite
pnpm run test:rust       # also build and test the Rust writer
pnpm run release:check   # everything above, plus a packed-install check
```

To run the benchmarks:

```sh
pnpm run bench:install   # benchmark dependencies, kept out of the package
pnpm run bench           # in-memory, heap, and bundle size → BENCHMARKS.md
pnpm run build:rust && pnpm run bench:rust   # file and HTTP → RUST-BENCHMARKS.md
pnpm run bench:capture   # synchronous capture time
```

Other demos: `examples/quickstart.mjs`, `examples/demo.mjs` (explicit handles), `examples/isolation.mjs` (a broken reporter), and `examples/rust.mjs`.

## License

MIT © Gus Gaidelevicius
