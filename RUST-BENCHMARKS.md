# File and HTTP benchmarks

How Trace Please, Pino, and evlog hold up end to end: writing records to a file, and serving HTTP requests with logging turned on. Trace Please appears twice, once with a custom JSON reporter using the same batched Node file writer as Pino and evlog and once with the optional Rust file writer. For per-operation, heap, and bundle size measurements, see [BENCHMARKS.md](BENCHMARKS.md).

Apple M3 Pro · darwin arm64 · Node v26.8.2 · 2026-12-14 UTC

trace-please 0.1.0 · trace-please-engine 0.1.0 (369.4 KiB) · Pino 10.4.0 · evlog 2.40.1

3,074,560 records verified · 0 dropped · 85 runs including baseline

The unlogged HTTP baseline handled 128,829 requests/s with p99 latency of 647 µs.

## Summary

Throughput of the Rust writer relative to each alternative, using median rates. Positive numbers favour the Rust writer. Higher throughput and lower latency are better.

| Compared with | Plain file | Plain HTTP | Gzip file | Gzip HTTP |
| --- | ---: | ---: | ---: | ---: |
| Trace Please (TypeScript) | -4.9% | -2.7% | -2.5% | +4.7% |
| Pino | -4.7% | +0.9% | -2.4% | +8.0% |
| evlog | +177.5% | +37.6% | +145.1% | +45.7% |

## Plain NDJSON

### HTTP requests

| Logger | Requests/s | Range | p50 µs | p95 µs | p99 µs | Drops |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trace Please | 102,748 | 101,688–106,674 | 293 | 408 | 698 | 0 |
| Trace Please + Rust | 99,960 | 98,852–102,529 | 288 | 517 | 756 | 0 |
| Pino | 99,111 | 97,564–100,982 | 296 | 552 | 795 | 0 |
| evlog | 72,659 | 71,075–74,968 | 407 | 742 | 942 | 0 |

### File throughput

| Logger | Records/s | Range | Bytes/record | Drops |
| --- | ---: | ---: | ---: | ---: |
| Trace Please | 779,820 | 710,475–805,666 | 312.2 | 0 |
| Pino | 777,949 | 754,240–786,235 | 164.7 | 0 |
| Trace Please + Rust | 741,613 | 716,191–787,679 | 316.1 | 0 |
| evlog | 267,286 | 256,786–269,267 | 260.1 | 0 |

### HTTP resources

| Logger | Loop p99 ms | Node RSS MiB | Child RSS MiB | GC ms | Drain ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Trace Please | 1.31 | 96.7 | — | 3.7 | 0.69 |
| Trace Please + Rust | 1.34 | 98.8 | 2.1 | 4.2 | 1.45 |
| Pino | 1.31 | 102.8 | — | 5.0 | 0.77 |
| evlog | 1.53 | 129.5 | — | 4.7 | 0.66 |

## Gzip

### HTTP requests

| Logger | Requests/s | Range | p50 µs | p95 µs | p99 µs | Drops |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trace Please + Rust | 101,962 | 98,513–102,301 | 284 | 504 | 752 | 0 |
| Trace Please | 97,430 | 95,006–99,632 | 306 | 469 | 784 | 0 |
| Pino | 94,387 | 90,386–98,056 | 308 | 567 | 790 | 0 |
| evlog | 69,965 | 60,986–71,921 | 419 | 735 | 1,202 | 0 |

### File throughput

| Logger | Records/s | Range | Bytes/record | Drops |
| --- | ---: | ---: | ---: | ---: |
| Trace Please | 641,072 | 553,002–665,561 | 30.7 | 0 |
| Pino | 640,257 | 536,928–652,620 | 6.7 | 0 |
| Trace Please + Rust | 624,811 | 470,467–631,259 | 33.9 | 0 |
| evlog | 254,915 | 248,660–257,073 | 7.2 | 0 |

### HTTP resources

| Logger | Loop p99 ms | Node RSS MiB | Child RSS MiB | GC ms | Drain ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Trace Please + Rust | 1.32 | 98.5 | 2.7 | 3.9 | 1.49 |
| Trace Please | 1.41 | 135.3 | — | 4.3 | 0.84 |
| Pino | 1.39 | 131.6 | — | 4.5 | 0.47 |
| evlog | 1.73 | 159.9 | — | 5.3 | 0.52 |

## Method and limits

**Runs**  Each value is the median of 5 fresh processes per configuration, rotating the logger order and alternating the compression order. Ranges show the slowest and fastest individual runs. Drop and verification counts are totals, including warm-up. Treat any gap smaller than the run-to-run variation as a tie.

**HTTP**  A separate load process sends empty POST requests to a Node server on loopback over 32 keep-alive sockets with one request outstanding on each. After 8,000 warm-ups and a drain, it times 32,000 responses. Latency runs from sending the request to receiving the response headers. The server does no real image processing. The no-logger baseline skips error creation and recording. Shutdown and verification are not timed.

**File**  Each process warms up with 4,096 records and times 32,768 more. Throughput includes capture, serialization, any compression, and a drain every 2,048 records, including the final batch. Writes go to temporary files through the OS page cache without fsync, so these numbers say nothing about crash durability. Bytes per record include warm-up.

**Workload**  Each operation produces one media.upload record with a request ID, method, user ID, format, size, and status. Every twentieth operation records an Error with a stack. After timing, the runner decompresses and parses every file and checks IDs, order, fields, status, error stacks, counts, and reported losses. The file test fails on any loss.

**Adapters**  Pino logs one preassembled object with base metadata disabled. evlog uses set() and a silent emit() followed by JSON.stringify. Trace Please defers JSON.stringify of its report to its reporter. These three share the same benchmark file adapter, with ordered writes and concurrent level-1 zlib compression. Other transports and defaults can change the ranking.

**Rust**  Node captures and redacts fields, encodes JSON fragments, and sends batches over a pipe. The separate Rust process assembles the final records, optionally compresses them with flate2 at its fast level, then writes and acknowledges each batch. Both writers target 128 records per batch and a 4,096-record writer capacity. The TypeScript logger also has its own 4,096-report delivery queue. Rust can send partial batches after 2 ms. Each gzip batch is a separate gzip member.

**Scope**  This is a flat workload, and Pino creates no trace. Generated metadata, redaction, timestamps, compression ratios, and bytes written differ between loggers. These results do not cover deeply nested traces, automatic error capture with run(), network transports, or long production runs.

**Resources**  HTTP latency and event-loop percentiles are medians of per-run percentiles. Loop delay has a nominal 1 ms sampling interval. Node RSS is the process high-water mark during the HTTP measurement, including warm-up. Child RSS is a single sample of the Rust process after warm-up. GC time totals the Node collections observed during measurement. Drain covers the remaining writes and shutdown after the last response. The raw CPU figures cover the Node server only.

## Reproduce

From a source checkout with Node, pnpm, and Cargo installed:

```sh
pnpm install --frozen-lockfile
pnpm run build:rust
pnpm run bench:install
pnpm run bench:rust
```

The runner needs loopback access. To regenerate this page from `bench/engine-results.json` without rerunning the tests, run `node bench/engine-report.mjs`. Interactive charts and every individual run are in `bench/engine-results.html`.
