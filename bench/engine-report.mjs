import { readFileSync, writeFileSync } from 'node:fs'
import { render } from './engine-html.mjs'

const path = name => new URL(name, import.meta.url)
const data = JSON.parse(readFileSync(path('engine-results.json'), 'utf8'))
const { trials, versions, http, file } = data
const number = (x, digits = 0) =>
  x == null
    ? '—'
    : x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const median = a => {
  const sorted = a.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return null
  const i = sorted.length >> 1
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2
}
const names = {
  baseline: 'No logger',
  typescript: 'Trace Please',
  rust: 'Trace Please + Rust',
  pino: 'Pino',
  evlog: 'evlog',
}
const samples = [...http, ...file]
const sum = (rows, key) => rows.reduce((total, row) => total + row.stats[key], 0)
const recorded = sum(samples, 'recorded')
const dropped = sum(samples, 'dropped')
const labels = { none: 'Plain NDJSON', gzip: 'Gzip' }
const modes = Object.keys(labels)
const env = [
  data.cpu,
  data.platform + ' ' + data.arch,
  'Node ' + data.node,
  data.date.slice(0, 10) + ' UTC',
].join(' · ')
const builds = `trace-please ${versions.tracePlease} · ${data.engine} (${number(data.binaryBytes / 1024, 1)} KiB) · Pino ${versions.pino} · evlog ${versions.evlog}`

function group(source, compression, impl) {
  const rows = source.filter(
    r => r.impl === impl && r.compression === (impl === 'baseline' ? 'none' : compression),
  )
  if (rows.length !== trials) throw new Error('Missing benchmark samples for ' + impl)
  const stat = key => median(rows.map(r => r.stats[key]))
  const metric = key => median(rows.map(r => r[key]))
  const rates = rows.map(r => r.rps)
  return {
    impl,
    name: names[impl],
    rate: metric('rps'),
    range: number(Math.min(...rates)) + '–' + number(Math.max(...rates)),
    rates: rates.map(x => number(x)).join(' / '),
    p50: metric('p50'),
    p95: metric('p95'),
    p99: metric('p99'),
    loop: metric('loopP99'),
    rss: metric('rssMiB'),
    gc: metric('gcMs'),
    child: stat('workerMiB'),
    drain: stat('closeMs'),
    bytes: median(rows.map(r => r.stats.bytes / r.stats.recorded)),
    drops: sum(rows, 'dropped'),
  }
}
const groups = modes.map(mode => {
  const rank = (source, list) =>
    list.map(impl => group(source, mode, impl)).sort((a, b) => b.rate - a.rate)
  const impls = Object.keys(names).filter(k => k !== 'baseline')
  const server = rank(http, impls)
  const writer = rank(file, impls)
  function delta(rows, rival) {
    const get = name => rows.find(row => row.impl === name).rate
    const d = 100 * (get('rust') / get(rival) - 1)
    return (d > 0 ? '+' : '') + number(d, 1) + '%'
  }
  const comparisons = ['typescript', 'pino', 'evlog'].map(key => [
    key === 'typescript' ? 'Trace Please (TypeScript)' : names[key],
    delta(writer, key),
    delta(server, key),
  ])
  return { mode, title: labels[mode], server, writer, comparisons }
})
const baseline = group(http, 'none', 'baseline')
const description = [
  [
    'Runs',
    `Each value is the median of ${trials} fresh processes per configuration, rotating the logger order and alternating the compression order. Ranges show the slowest and fastest individual runs. Drop and verification counts are totals, including warm-up. Treat any gap smaller than the run-to-run variation as a tie.`,
  ],
  [
    'HTTP',
    `A separate load process sends empty POST requests to a Node server on loopback over ${http[0].concurrency} keep-alive sockets with one request outstanding on each. After ${number(http[0].warmup)} warm-ups and a drain, it times ${number(http[0].count)} responses. Latency runs from sending the request to receiving the response headers. The server does no real image processing. The no-logger baseline skips error creation and recording. Shutdown and verification are not timed.`,
  ],
  [
    'File',
    `Each process warms up with ${number(file[0].warmup)} records and times ${number(file[0].count)} more. Throughput includes capture, serialization, any compression, and a drain every ${number(file[0].cadence)} records, including the final batch. Writes go to temporary files through the OS page cache without fsync, so these numbers say nothing about crash durability. Bytes per record include warm-up.`,
  ],
  [
    'Workload',
    'Each operation produces one media.upload record with a request ID, method, user ID, format, size, and status. Every twentieth operation records an Error with a stack. After timing, the runner decompresses and parses every file and checks IDs, order, fields, status, error stacks, counts, and reported losses. The file test fails on any loss.',
  ],
  [
    'Adapters',
    'Pino logs one preassembled object with base metadata disabled. evlog uses set() and a silent emit() followed by JSON.stringify. Trace Please defers JSON.stringify of its report to its reporter. These three share the same benchmark file adapter, with ordered writes and concurrent level-1 zlib compression. Other transports and defaults can change the ranking.',
  ],
  [
    'Rust',
    'Node captures and redacts fields, encodes JSON fragments, and sends batches over a pipe. The separate Rust process assembles the final records, optionally compresses them with flate2 at its fast level, then writes and acknowledges each batch. Both writers target 128 records per batch and a 4,096-record writer capacity. The TypeScript logger also has its own 4,096-report delivery queue. Rust can send partial batches after 2 ms. Each gzip batch is a separate gzip member.',
  ],
  [
    'Scope',
    'This is a flat workload, and Pino creates no trace. Generated metadata, redaction, timestamps, compression ratios, and bytes written differ between loggers. These results do not cover deeply nested traces, automatic error capture with run(), network transports, or long production runs.',
  ],
  [
    'Resources',
    'HTTP latency and event-loop percentiles are medians of per-run percentiles. Loop delay has a nominal 1 ms sampling interval. Node RSS is the process high-water mark during the HTTP measurement, including warm-up. Child RSS is a single sample of the Rust process after warm-up. GC time totals the Node collections observed during measurement. Drain covers the remaining writes and shutdown after the last response. The raw CPU figures cover the Node server only.',
  ],
]
const sections = [
  {
    title: 'HTTP requests',
    key: 'server',
    cols: ['Logger', 'Requests/s', 'Range', 'p50 µs', 'p95 µs', 'p99 µs', 'Drops'],
    row: r => [
      r.name,
      number(r.rate),
      r.range,
      number(r.p50),
      number(r.p95),
      number(r.p99),
      number(r.drops),
    ],
  },
  {
    title: 'File throughput',
    key: 'writer',
    cols: ['Logger', 'Records/s', 'Range', 'Bytes/record', 'Drops'],
    row: r => [r.name, number(r.rate), r.range, number(r.bytes, 1), number(r.drops)],
  },
  {
    title: 'HTTP resources',
    key: 'server',
    cols: ['Logger', 'Loop p99 ms', 'Node RSS MiB', 'Child RSS MiB', 'GC ms', 'Drain ms'],
    row: r => [
      r.name,
      number(r.loop, 2),
      number(r.rss, 1),
      number(r.child, 1),
      number(r.gc, 1),
      number(r.drain, 2),
    ],
  },
]
function table(cols, rows) {
  return [cols, cols.map((_, i) => (i ? '---:' : '---')), ...rows]
    .map(c => '| ' + c.join(' | ') + ' |')
    .join('\n')
}
const outcome = `${number(recorded)} records verified · ${number(dropped)} dropped · ${samples.length} runs including baseline`
const reference = `The unlogged HTTP baseline handled ${number(baseline.rate)} requests/s with p99 latency of ${number(baseline.p99)} µs.`
const instructions =
  'From a source checkout with Node, pnpm, and Cargo installed, run pnpm install --frozen-lockfile, pnpm run build:rust, pnpm run bench:install, and pnpm run bench:rust. The runner needs loopback access. To regenerate this report from bench/engine-results.json without rerunning the tests, run node bench/engine-report.mjs.'
const markdown =
  [
    '# File and HTTP benchmarks',
    'How Trace Please, Pino, and evlog hold up end to end: writing records to a file, and serving HTTP requests with logging turned on. Trace Please appears twice, once with a custom JSON reporter using the same batched Node file writer as Pino and evlog and once with the optional Rust file writer. For per-operation, heap, and bundle size measurements, see [BENCHMARKS.md](BENCHMARKS.md).',
    env,
    builds,
    outcome,
    reference,
    '## Summary',
    'Throughput of the Rust writer relative to each alternative, using median rates. Positive numbers favour the Rust writer. Higher throughput and lower latency are better.',
    table(
      ['Compared with', 'Plain file', 'Plain HTTP', 'Gzip file', 'Gzip HTTP'],
      groups[0].comparisons.map((row, i) => [...row, ...groups[1].comparisons[i].slice(1)]),
    ),
    ...groups.flatMap(g => [
      '## ' + g.title,
      ...sections.flatMap(s => ['### ' + s.title, table(s.cols, g[s.key].map(s.row))]),
    ]),
    '## Method and limits',
    ...description.map(([title, text]) => '**' + title + '**  ' + text),
    '## Reproduce',
    'From a source checkout with Node, pnpm, and Cargo installed:',
    '```sh\npnpm install --frozen-lockfile\npnpm run build:rust\npnpm run bench:install\npnpm run bench:rust\n```',
    'The runner needs loopback access. To regenerate this page from `bench/engine-results.json` without rerunning the tests, run `node bench/engine-report.mjs`. Interactive charts and every individual run are in `bench/engine-results.html`.',
  ].join('\n\n') + '\n'
writeFileSync(path('../RUST-BENCHMARKS.md'), markdown)
writeFileSync(
  path('engine-results.html'),
  render({
    env,
    builds,
    groups,
    sections,
    baseline,
    number,
    description,
    recorded,
    dropped,
    trials,
    instructions,
    reference,
    runCount: samples.length,
  }),
)
console.log(markdown.split('## Method')[0])
