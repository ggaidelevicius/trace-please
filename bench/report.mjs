const titles = {
  success: 'Success with JSON',
  failure: 'Failure with stack and JSON',
  filtered: 'Success with output suppressed',
}
const modes = {
  direct: 'Direct call without logging',
  disabled: 'Recording disabled',
  filtered: 'Capture and discard a success',
  success: 'Capture and emit a success',
  failure: 'Catch, emit, and rethrow a failure',
}
const decimal = n => n.toFixed(n < 0.1 ? 3 : 2)
const integer = n => n.toLocaleString('en-US')
function ranking(values, render) {
  const best = Math.min(...values.filter(v => v !== null))
  return values
    .map(v => (v == null ? 'Unavailable' : v === best ? '**' + render(v) + '**' : render(v)))
    .join(' | ')
}

export function markdown(data) {
  const { versions, scenarios, footprint, resize } = data
  const names = Object.keys(versions)
  const table = Object.entries(scenarios)
    .map(
      ([key, rows]) =>
        '| ' +
        titles[key] +
        ' | ' +
        ranking(
          names.map(n => rows[n].median),
          decimal,
        ) +
        ' |',
    )
    .join('\n')
  const details = Object.entries(scenarios)
    .flatMap(([key, rows]) =>
      names.map(n => {
        const row = rows[n]
        return (
          '| ' +
          [
            titles[key],
            n,
            decimal(row.min) + '–' + decimal(row.max),
            integer(Math.round(1e6 / row.median)),
            row.bytes,
          ].join(' | ') +
          ' |'
        )
      }),
    )
    .join('\n')
  const sizes = [
    ['heap', 'Retained bytes per open operation'],
    ['minified', 'Browser JS, minified bytes'],
    ['gzip', 'Browser JS, gzip bytes'],
  ]
    .map(
      ([key, title]) =>
        '| ' +
        title +
        ' | ' +
        ranking(
          names.map(n => footprint[n][key]),
          integer,
        ) +
        ' |',
    )
    .join('\n')
  const asyncRows = Object.entries(resize)
    .map(
      ([key, row]) =>
        '| ' +
        [modes[key], decimal(row.median), decimal(row.min) + '–' + decimal(row.max), row.bytes].join(
          ' | ',
        ) +
        ' |',
    )
    .join('\n')
  return `# In-memory benchmarks

How long Trace Please, evlog, and Pino take per operation when output goes to memory, plus retained heap and browser bundle size. For end-to-end file and HTTP results, see [RUST-BENCHMARKS.md](RUST-BENCHMARKS.md).

Measured on ${data.date.slice(0, 10)} with an ${data.cpu} (${data.platform} ${data.arch}) and Node ${data.node}. Lower times and smaller sizes are better. **Bold** marks the best unrounded median or size in each row. These results describe this machine and workload. Yours will differ.

## Time per operation

Median microseconds per operation, including serialization and delivery to an in-memory JSON sink whenever a record is kept.

| Workload | ${names.map(n => n + ' ' + versions[n]).join(' | ')} |
| --- | ---: | ---: | ---: |
${table}

The three libraries do different amounts of work for the same task. Pino writes a plain object that the application assembled, and when its \`info\` level is disabled it can skip almost everything. evlog and Trace Please both build up fields over the course of the operation. Trace Please also snapshots every value, masks secrets by default, records a tree, and generates a trace ID, which is why its records are larger.

## Memory and browser size

| Measurement | ${names.join(' | ')} |
| --- | ---: | ---: | ---: |
${sizes}

**Heap** is the median change in live V8 heap, divided across 10,000 operations open at the same time, after a forced GC, over five warmed samples. The Pino column measures the application's plain object, since Pino has no per-operation state. Shared logger setup, total allocation, and process RSS are not included.

**Browser size** uses esbuild ${data.esbuild} with an ES2022 target, tree shaking, and minification, then gzip at level 9. Each bundle exports one factory: the Trace Please browser \`createLogger\`, evlog's \`createLogger\`, and Pino's default browser export. They offer different features. Application code is not included.

## The cost of automatic error capture

This experiment measures \`log.run()\` around a simulated thumbnail resize that awaits one promise and does no real image processing. Instrumented runs start a trace, add an event, and call \`log.run()\`. The failure run includes a fresh \`throw\`, automatic capture, the rethrow, and the caller's error handler. Rows that emit include JSON delivery. The first row is the cost of the application code alone.

| Async path | Median µs/op | Min–max µs/op | Bytes/output |
| --- | ---: | ---: | ---: |
${asyncRows}

Each row runs in its own process, with three warm-up rounds and nine measured rounds of 16,384 uploads or 2,048 failures. Ranges are round averages, not per-request latency.

## Variability and record size

| Workload | Library | Min–max µs/op | Ops/s at median | Mean bytes/output |
| --- | --- | ---: | ---: | ---: |
${details}

## Method

- Each workload runs in production mode in three fresh processes per library, rotating the library order. Each process warms up for three rounds, then records five, so every table cell summarizes 15 round averages. A round is 24,576 successes or 6,144 failures.
- Every library gets the same operation name, request ID, and method, followed by a user ID, format, size, and HTTP status. Every failure constructs a new \`Error\` with a stack. Every kept record is serialized once, counted, and measured as UTF-8. The runner checks delivery counts and validates the final record of each round.
- Pino writes its own JSON to a memory stream. evlog suppresses console output, and the benchmark serializes the event it returns. Trace Please serializes inside its reporter and waits for delivery every 64 records. Any dropped record fails the run. No terminal formatting, disk I/O, or network transport is timed.
- The suppressed path uses Pino's \`error\` level, evlog's zero \`info\` sampling rate, and Trace Please's \`errors\` mode. Timings include normal GC. Short runs are sensitive to JIT, scheduling, and power state.

## Reproduce

From a source checkout, run \`pnpm install --frozen-lockfile\`, \`pnpm run bench:install\`, and \`pnpm run bench\`. Benchmark dependencies are locked separately in \`bench/\` and are not part of the published package. The runner regenerates this page, an interactive chart at \`bench/results.html\`, and [the raw measurements](bench/results.json).

Source: [flat workloads](bench/worker.mjs) · [async workload](bench/resize.mjs) · [memory and bundle sizing](bench/footprint.mjs)
`
}
