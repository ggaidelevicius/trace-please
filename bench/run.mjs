import { html } from './html.mjs'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { markdown } from './report.mjs'

const here = fileURLToPath(new URL('.', import.meta.url))
const read = path => JSON.parse(readFileSync(here + path, 'utf8'))
const libraries = ['trace-please', 'evlog', 'pino']
const scenarios = ['success', 'failure', 'filtered']
const versions = Object.fromEntries(
  libraries.map(lib => [
    lib,
    read(lib === 'trace-please' ? '../package.json' : 'node_modules/' + lib + '/package.json').version,
  ]),
)
function run(...args) {
  const output = execFileSync(process.execPath, args, {
    cwd: here,
    stdio: 'pipe',
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production' },
  })
  return JSON.parse(output)
}

function summary(times) {
  const ordered = [...times].sort((a, b) => a - b)
  return { median: ordered[Math.floor(ordered.length / 2)], min: ordered[0], max: ordered.at(-1) }
}

const results = {
  date: new Date().toISOString(),
  cpu: cpus()[0]?.model,
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  versions,
  esbuild: read('node_modules/esbuild/package.json').version,
  scenarios: {},
  resize: {},
}
for (const scenario of scenarios) {
  console.log('Measuring', scenario, 'in fresh processes…')
  const entries = (results.scenarios[scenario] = {})
  for (let pass = 0; pass < libraries.length; pass++) {
    for (let i = 0; i < libraries.length; i++) {
      const lib = libraries[(pass + i) % libraries.length]
      const { count, times, bytes } = run('worker.mjs', lib, scenario, '5')
      const result = (entries[lib] ??= { count, times: [], bytes })
      result.times.push(...times)
      Object.assign(result, summary(result.times))
    }
  }
}
console.log('Measuring asynchronous thumbnail call and memory…')
for (const mode of ['direct', 'disabled', 'filtered', 'success', 'failure']) {
  const row = run('resize.mjs', mode)
  results.resize[mode] = { ...row, ...summary(row.times) }
}
results.footprint = run('--expose-gc', 'footprint.mjs')
const report = markdown(results)
writeFileSync(here + 'results.json', JSON.stringify(results, null, 2) + '\n')
writeFileSync(here + '../BENCHMARKS.md', report)
writeFileSync(here + 'results.html', html(results))
console.log(report)
