// Render the measured capture, memory and writer samples together. Additional
// directories let the same report compare multiple locally tested Node releases.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const here = fileURLToPath(new URL('.', import.meta.url))
const number = (n, d = 0) =>
  n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
const change = (value, base) => (value > base ? '+' : '') + number(100 * (value / base - 1), 1) + '%'
const median = list => {
  const a = [...list].sort((a, b) => a - b)
  assert.ok(a.length)
  return (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2
}
const ranges = a => number(Math.min(...a)) + '–' + number(Math.max(...a))
const esc = x => String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const clockLabels = { flat: 'Flat success', nested: 'Nested success', failure: 'Failure with stack' }
const labels = ['trace-please · TS', 'trace-please · Rust', 'Pino', 'evlog']
function read(dir) {
  const get = f => JSON.parse(readFileSync(resolve(dir, f + '.json'), 'utf8'))
  const capture = get('capture-results'),
    js = get('results'),
    writer = get('engine-results')
  const { versions, node, cpu, platform, arch } = js
  for (const src of [capture, writer]) {
    for (const k of ['node', 'cpu', 'platform', 'arch'])
      assert.equal(js[k], src[k], 'Rerun all benchmarks for the same runtime')
  }
  assert.equal(capture.versions.at(-1), versions['trace-please'])
  assert.equal(writer.versions.tracePlease, versions['trace-please'])
  for (const lib of ['pino', 'evlog']) assert.equal(writer.versions[lib], versions[lib])
  const timings = Object.entries(capture.scenarios).map(([key, series]) => ({
    label: clockLabels[key],
    series,
  }))
  const header = ['Workload', 'trace-please', 'Pino', 'evlog']
  const memory = Object.entries(js.scenarios).map(([name, metrics]) => [
    { success: 'Success with JSON', failure: 'Failure with JSON', filtered: 'Suppressed success' }[name],
    ...['trace-please', 'pino', 'evlog'].map(id => number(metrics[id].median, 3)),
  ])
  const fileTables = ['none', 'gzip'].map(compression => {
    const rates = [
      ['file', 'rps'],
      ['http', 'rps'],
      ['http', 'p99'],
    ].map(([type, metric]) =>
      ['typescript', 'rust', 'pino', 'evlog'].map(impl => {
        const values = writer[type]
          .filter(r => r.impl === impl && r.compression === compression)
          .map(r => r[metric])
        assert.equal(values.length, writer.trials)
        return { median: median(values), range: ranges(values) }
      }),
    )
    const rows = labels.map((name, i) => [name, ...rates.map(row => number(row[i].median))])
    const bounds = labels.map((name, i) => [name, ...rates.map(row => row[i].range)])
    return {
      title: compression === 'none' ? 'Plain NDJSON' : 'Gzip',
      cols: ['Logger', 'Records/s', 'HTTP req/s', 'HTTP p99 µs'],
      rows,
      bounds,
    }
  })
  const all = [...writer.http, ...writer.file]
  const total = key => all.reduce((sum, s) => sum + s.stats[key], 0)
  return {
    node,
    meta: [cpu, platform, arch, writer.date.slice(0, 10) + ' UTC'].join(' · '),
    timings,
    ver: capture.versions,
    header,
    memory,
    fileTables,
    count: total('recorded'),
    drops: total('dropped'),
    heap: js.footprint['trace-please'].heap,
    memoryNote: `Median of 15 rounds. The successful trace-please record averaged ${js.scenarios.success['trace-please'].bytes} bytes and Pino averaged ${js.scenarios.success.pino.bytes} bytes. Pino receives an assembled object. trace-please snapshots and masks fields, adds timings and generates an ID. On a suppressed success Pino skips almost all work.`,
    runInfo: `${writer.trials} runs per configuration. 32 concurrent loopback connections. Every twentieth record includes an error stack. The file test waits for writes every 2,048 records. HTTP latency ends at the response, before final drain. Higher throughput and lower p99 latency are better. Small differences with overlapping ranges are inconclusive.`,
    detail: `trace-please ${versions['trace-please']}   /   Pino ${versions.pino}   /   evlog ${versions.evlog}`,
  }
}
const data = [here, ...process.argv.slice(2)].map(read)
const methodology =
  'The capture timer includes start, incremental fields, optional children, failure recording, ID generation, completion and enqueue. Each 256-operation batch drains and verifies delivery outside the timer. Nested runs include redaction, an event and a child operation. Failure runs create a new Error. Four fresh processes per build run three warm-ups and five measured rounds each, alternating build order. The bars show median time in microseconds. Each workload has its own scale.'
const notes =
  'The three JavaScript variants use the same ordered benchmark file adapter with asynchronous compression. Rust uses its own process and pipe. Metadata and compressed sizes differ. All files are read back and checked, including warm-up. These tests measure temporary file writes without fsync on one machine.'
const table = (cols, rows) =>
  `<div class="scroll" tabindex="0"><table><thead><tr>${cols.map(x => '<th scope="col">' + esc(x) + '</th>').join('')}</tr></thead><tbody>${rows
    .map(
      r =>
        '<tr><th scope="row">' +
        esc(r[0]) +
        '</th>' +
        r
          .slice(1)
          .map(c => '<td>' + esc(c) + '</td>')
          .join('') +
        '</tr>',
    )
    .join('')}</tbody></table></div>`
function output(d, i) {
  const charts = d.timings
    .map(({ label, series }) => {
      const max = Math.max(...series.map(s => s.median))
      const delta = series.length > 1 ? change(series.at(-1).median, series[0].median) : ''
      return `<article><h3>${label}</h3><strong>${delta || number(series[0].median, 3) + ' µs'}</strong>
    ${series.map((s, j) => `<div class="value"><span>${esc(s.version.split('-').at(-1))}</span><b>${number(s.median, 3)} µs</b></div><div class="track"><i style="width:${(100 * s.median) / max}%" class="${j === series.length - 1 ? 'new' : ''}"></i></div>`).join('')}</article>`
    })
    .join('')
  return `<div id="run-${i}" class="panel" ${i === 0 ? '' : 'hidden'}>
  <p class="meta">${esc(d.meta)} · Node ${esc(d.node)}</p>
  <h2>Time spent capturing a trace</h2><p>Lower is better.${d.ver.length > 1 ? ' The percentage shows the change from the earlier build.' : ''}</p>
  <div class="grid">${charts}</div>
  <details><summary>Capture method and ranges</summary><p>${methodology}</p>${table(
    ['Workload', 'Build', 'Min µs', 'Median µs', 'Max µs'],
    d.timings.flatMap(t =>
      t.series.map(s => [t.label, s.version, number(s.min, 3), number(s.median, 3), number(s.max, 3)]),
    ),
  )}</details>
  <h2>In-memory logging</h2><p>Microseconds per operation including delivery. Lower is better.</p>
  ${table(d.header, d.memory)}<p>${esc(d.memoryNote)}</p>
  <h2>File and HTTP performance</h2>
  <div class="strip"><span><b>${number(d.count)}</b> records verified</span><span><b>${number(d.drops)}</b> dropped</span><span><b>${number(d.heap)} B</b> retained per open trace</span></div>
  ${d.fileTables.map(t => `<h3>${t.title}</h3>${table(t.cols, t.rows)}<details><summary>Show run ranges</summary>${table(t.cols, t.bounds)}</details>`).join('')}
  <p>${esc(d.runInfo)}</p><p>${notes}</p><footer>${esc(d.detail)}</footer>
  </div>`
}
const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>trace-please · Capture benchmarks</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f1;color:#173b32;font:15px/1.5 -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums}main{max-width:1050px;padding:24px 30px 60px;margin:auto}
header,.value,.strip{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}header{border-bottom:1px solid #c7d4cb;padding-bottom:18px;font-size:19px;font-weight:750;letter-spacing:-.6px}.switch{display:flex;gap:5px}button{border:1px solid #ced9d1;border-radius:7px;padding:9px 14px;background:white;color:#173b32;font-weight:600;cursor:pointer}button[aria-pressed=true]{background:#104937;color:white}
h1,h2,h3,p{margin:0}h1{font-size:clamp(34px,5vw,54px);letter-spacing:-.055em;margin-top:26px;line-height:1.1}h2{font-size:24px;margin:28px 0 1px;letter-spacing:-.8px}h3{letter-spacing:-.45px;font-size:17px;margin-top:18px}p,footer{color:#4a6157;margin:7px 0 12px}p.meta{font:13px/1.6 ui-monospace,monospace}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}article,.scroll{border-radius:12px;background:white;border:1px solid #d6dfd8}article{padding:20px}article h3{margin:0}strong{font-size:36px;letter-spacing:-2px;color:#007957}b{font-weight:650}.value{font-size:14px;margin-top:9px}.track{height:9px;width:100%;background:#eef2ee;border-radius:3px;overflow:hidden;margin-top:4px}i{display:block;background:#93a2ac;height:100%}i.new{background:#008564}
details{margin:10px 0 20px}summary{cursor:pointer;font-size:14px;font-weight:600;color:#08634a}summary:hover{text-decoration:underline}
.strip{background:#123f34;color:#f6f9f4;padding:16px 20px;border-radius:12px;margin:14px 0;gap:12px}.strip b{font-size:20px;margin-right:4px}
.scroll{overflow:auto;margin:9px 0}table{border-collapse:collapse;width:100%;white-space:nowrap}th,td{padding:11px 18px;text-align:right}thead th{font-size:13px;font-weight:550;color:#52665a;background:#edf2ec}tbody tr+tr{border-top:1px solid #e0e8e1}th:first-child{text-align:left}tbody tr:hover{background:#f1f7f2}footer{font-size:13px;margin-top:24px;border-top:1px solid #cfdbd1;padding-top:14px;white-space:pre-wrap}
@media(max-width:730px){main{padding:14px}.grid{grid-template-columns:1fr;gap:8px}article{padding:14px 16px}article h3{float:left}strong{display:block;text-align:right;font-size:24px;letter-spacing:-1px}.value{margin-top:4px;font-size:13px}.track{height:7px}th,td{padding:10px 9px;font-size:13px}th:first-child{position:sticky;left:0;background:white}button{padding:8px;font-size:12px}header{font-size:17px}h2{font-size:21px;margin-top:20px}p{font-size:14px}.strip{gap:4px;flex-direction:column;align-items:flex-start}}
@media print{.panel[hidden]{display:block;break-before:page}.switch{display:none}*{print-color-adjust:exact}.scroll,article{break-inside:avoid}}
</style>
<main><header>trace-please<div class="switch" role="group" aria-label="Node runtime">${data.map((d, i) => `<button aria-controls="run-${i}" aria-pressed="${i === 0}">Node ${esc(d.node.slice(1))}</button>`).join('')}</div></header>
<h1>Trace capture benchmarks</h1>${data.map(output).join('')}</main>
<script>
const buttons = document.querySelectorAll('button')
for (const button of buttons) button.onclick = () => {
 for (const other of buttons) {
   other.setAttribute('aria-pressed',String(button===other))
   document.getElementById(other.getAttribute('aria-controls')).hidden = button!==other
 }
}
</script></html>`
writeFileSync(resolve(here, 'capture-results.html'), html)
