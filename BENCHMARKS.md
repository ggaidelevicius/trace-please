# In-memory benchmarks

How long Trace Please, evlog, and Pino take per operation when output goes to memory, plus retained heap and browser bundle size. For end-to-end file and HTTP results, see [RUST-BENCHMARKS.md](RUST-BENCHMARKS.md).

Measured on 2026-12-14 with an Apple M3 Pro (darwin arm64) and Node v26.8.2. Lower times and smaller sizes are better. **Bold** marks the best unrounded median or size in each row. These results describe this machine and workload. Yours will differ.

## Time per operation

Median microseconds per operation, including serialization and delivery to an in-memory JSON sink whenever a record is kept.

| Workload | trace-please 0.1.0 | evlog 2.40.1 | pino 10.4.0 |
| --- | ---: | ---: | ---: |
| Success with JSON | 0.91 | 2.82 | **0.85** |
| Failure with stack and JSON | 5.57 | 9.11 | **4.85** |
| Success with output suppressed | 0.36 | 0.47 | **0.007** |

The three libraries do different amounts of work for the same task. Pino writes a plain object that the application assembled, and when its `info` level is disabled it can skip almost everything. evlog and Trace Please both build up fields over the course of the operation. Trace Please also snapshots every value, masks secrets by default, records a tree, and generates a trace ID, which is why its records are larger.

## Memory and browser size

| Measurement | trace-please | evlog | pino |
| --- | ---: | ---: | ---: |
| Retained bytes per open operation | 442 | 1,242 | **112** |
| Browser JS, minified bytes | **12,230** | 38,697 | 14,969 |
| Browser JS, gzip bytes | **5,182** | 14,440 | 5,436 |

**Heap** is the median change in live V8 heap, divided across 10,000 operations open at the same time, after a forced GC, over five warmed samples. The Pino column measures the application's plain object, since Pino has no per-operation state. Shared logger setup, total allocation, and process RSS are not included.

**Browser size** uses esbuild 0.28.2 with an ES2022 target, tree shaking, and minification, then gzip at level 9. Each bundle exports one factory: the Trace Please browser `createLogger`, evlog's `createLogger`, and Pino's default browser export. They offer different features. Application code is not included.

## The cost of automatic error capture

This experiment measures `log.run()` around a simulated thumbnail resize that awaits one promise and does no real image processing. Instrumented runs start a trace, add an event, and call `log.run()`. The failure run includes a fresh `throw`, automatic capture, the rethrow, and the caller's error handler. Rows that emit include JSON delivery. The first row is the cost of the application code alone.

| Async path | Median µs/op | Min–max µs/op | Bytes/output |
| --- | ---: | ---: | ---: |
| Direct call without logging | 0.10 | 0.10–0.12 | 0 |
| Recording disabled | 0.35 | 0.35–0.36 | 0 |
| Capture and discard a success | 0.65 | 0.65–0.67 | 0 |
| Capture and emit a success | 1.30 | 1.29–1.41 | 389 |
| Catch, emit, and rethrow a failure | 6.32 | 6.19–6.62 | 977 |

Each row runs in its own process, with three warm-up rounds and nine measured rounds of 16,384 uploads or 2,048 failures. Ranges are round averages, not per-request latency.

## Variability and record size

| Workload | Library | Min–max µs/op | Ops/s at median | Mean bytes/output |
| --- | --- | ---: | ---: | ---: |
| Success with JSON | trace-please | 0.89–1.05 | 1,094,581 | 292 |
| Success with JSON | evlog | 2.76–2.89 | 354,891 | 240 |
| Success with JSON | pino | 0.81–0.91 | 1,183,058 | 144 |
| Failure with stack and JSON | trace-please | 5.36–6.99 | 179,408 | 782 |
| Failure with stack and JSON | evlog | 8.94–10.09 | 109,817 | 722 |
| Failure with stack and JSON | pino | 4.58–4.91 | 206,334 | 658 |
| Success with output suppressed | trace-please | 0.33–0.38 | 2,771,299 | 0 |
| Success with output suppressed | evlog | 0.46–0.50 | 2,137,051 | 0 |
| Success with output suppressed | pino | 0.005–0.007 | 148,757,929 | 0 |

## Method

- Each workload runs in production mode in three fresh processes per library, rotating the library order. Each process warms up for three rounds, then records five, so every table cell summarizes 15 round averages. A round is 24,576 successes or 6,144 failures.
- Every library gets the same operation name, request ID, and method, followed by a user ID, format, size, and HTTP status. Every failure constructs a new `Error` with a stack. Every kept record is serialized once, counted, and measured as UTF-8. The runner checks delivery counts and validates the final record of each round.
- Pino writes its own JSON to a memory stream. evlog suppresses console output, and the benchmark serializes the event it returns. Trace Please serializes inside its reporter and waits for delivery every 64 records. Any dropped record fails the run. No terminal formatting, disk I/O, or network transport is timed.
- The suppressed path uses Pino's `error` level, evlog's zero `info` sampling rate, and Trace Please's `errors` mode. Timings include normal GC. Short runs are sensitive to JIT, scheduling, and power state.

## Reproduce

From a source checkout, run `pnpm install --frozen-lockfile`, `pnpm run bench:install`, and `pnpm run bench`. Benchmark dependencies are locked separately in `bench/` and are not part of the published package. The runner regenerates this page, an interactive chart at `bench/results.html`, and [the raw measurements](bench/results.json).

Source: [flat workloads](bench/worker.mjs) · [async workload](bench/resize.mjs) · [memory and bundle sizing](bench/footprint.mjs)
