import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
const here = fileURLToPath(new URL('.', import.meta.url))
const read = key => JSON.parse(readFileSync(here + key, 'utf8'))
const exe = '../bin/trace-please-engine' + (process.platform === 'win32' ? '.exe' : '')
const engine = execFileSync(here + exe, ['--version'], { encoding: 'utf8' }).trim()
const order = ['pino', 'evlog', 'typescript', 'rust']
const trials = 5
const data = {
  date: new Date().toISOString(),
  cpu: cpus()[0]?.model,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  engine,
  binaryBytes: statSync(here + exe).size,
  versions: {
    tracePlease: read('../package.json').version,
    pino: read('node_modules/pino/package.json').version,
    evlog: read('node_modules/evlog/package.json').version,
  },
  trials,
  http: [],
  file: [],
}
function measure(kind, impl, compression) {
  const result = JSON.parse(
    execFileSync(process.execPath, [kind + '.mjs', impl, compression], {
      cwd: here,
      encoding: 'utf8',
      timeout: 60000,
      stdio: 'pipe',
      env: { ...process.env, NODE_ENV: 'production' },
    }),
  )
  data[kind].push(result)
  const rate = result.rps.toLocaleString('en-US')
  console.log(
    kind.padEnd(5),
    impl.padEnd(11),
    compression.padEnd(5),
    rate.padStart(8),
    'ops/s',
    result.p99 ? 'p99 ' + Math.round(result.p99) + ' µs' : '',
    result.stats.dropped,
    'dropped',
  )
}
for (let pass = 0; pass < trials; pass++) {
  console.log('Round', pass + 1, 'of', trials)
  const names = [...order.slice(pass % 4), ...order.slice(0, pass % 4)]
  names.splice(pass, 0, 'baseline')
  for (const impl of names) {
    if (impl === 'baseline') {
      measure('http', impl, 'none')
      continue
    }
    for (const compression of pass % 2 ? ['gzip', 'none'] : ['none', 'gzip']) {
      measure('http', impl, compression)
      measure('file', impl, compression)
    }
  }
}
writeFileSync(here + 'engine-results.json', JSON.stringify(data, null, 2) + '\n')
if (process.env.TRACE_BENCH_RAW_ONLY !== '1') await import('./engine-report.mjs')
