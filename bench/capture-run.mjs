import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const inputs = [resolve(here, '..')]
if (process.argv[2]) inputs.unshift(resolve(process.argv[2]))
const entries = inputs.map(root => ({
  url: pathToFileURL(resolve(root, 'dist/index.js')).href,
  version: JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version,
}))
const report = {
  date: new Date().toISOString(),
  node: process.version,
  cpu: cpus()[0]?.model,
  platform: process.platform,
  arch: process.arch,
  versions: entries.map(e => e.version),
  scenarios: {},
}
for (const scenario of ['flat', 'nested', 'failure']) {
  const rows = entries.map(({ version }) => ({ version, times: [] }))
  for (let pass = 0; pass < 4; pass++) {
    for (const index of pass % 2 ? [...entries.keys()].reverse() : entries.keys()) {
      const sample = JSON.parse(
        execFileSync(process.execPath, ['capture-worker.mjs', entries[index].url, scenario], {
          cwd: here,
          encoding: 'utf8',
          env: { ...process.env, NODE_ENV: 'production' },
        }),
      )
      const row = rows[index]
      row.count = sample.count
      row.batchSize = sample.batchSize
      row.times.push(...sample.times)
    }
  }
  for (const row of rows) {
    const times = [...row.times].sort((a, b) => a - b)
    const mid = times.length / 2
    row.median = (times[mid - 1] + times[mid]) / 2
    row.min = times[0]
    row.max = times.at(-1)
    console.log(scenario, row.version, row.median.toFixed(3), 'µs per trace')
  }
  report.scenarios[scenario] = rows
}
writeFileSync(here + 'capture-results.json', JSON.stringify(report, null, 2) + '\n')
