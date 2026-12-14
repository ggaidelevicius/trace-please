// Offline report. Keep chart data in the document so results are easy to share.
export function html(data) {
  const { versions, resize, scenarios, footprint } = data
  const names = Object.keys(versions)
  const labels = { 'trace-please': 'trace-please', evlog: 'evlog', pino: 'Pino' }
  const integer = n => n.toLocaleString('en-US')
  const micros = n => n.toFixed(n < 0.1 ? 3 : 2)
  const clean = value =>
    String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

  function chart(title, values, unit, format, ranges = false) {
    const max = Math.max(...values.map(v => v ?? 0))
    return `<section><h3>${title}</h3>${values
      .map((v, i) => {
        const name = names[i]
        const width = v == null || !max ? 0 : (v / max) * 100
        const range = ranges
          ? '<small>' + micros(ranges[name].min) + '–' + micros(ranges[name].max) + '</small>'
          : ''
        return `<div class="row ${name}"><span>${labels[name]}</span><div class="track"><i style="width:${width}%"></i></div>
        <b>${v == null ? 'N/A' : format(v) + ' ' + unit}</b>${range}</div>`
      })
      .join('')}</section>`
  }
  function timing(title, scenario) {
    return chart(
      title,
      names.map(n => scenario[n].median),
      'µs',
      micros,
      scenario,
    )
  }
  function size(title, key) {
    return chart(
      title,
      names.map(n => footprint[n][key]),
      'B',
      integer,
    )
  }
  const paths = {
    direct: 'Direct call',
    disabled: 'Instrumentation disabled',
    filtered: 'Errors only · successful resize',
    success: 'Success with JSON',
    failure: 'Exception, JSON and rethrow',
  }
  const rows = Object.entries(resize)
    .map(
      ([key, row]) =>
        `<tr><td>${paths[key]}</td><td>${micros(row.median)}</td><td>${micros(row.min)}–${micros(row.max)}</td><td>${integer(row.bytes)}</td></tr>`,
    )
    .join('')
  const info = names.map(n => labels[n] + ' ' + versions[n]).join('   /   ')
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>trace-please | Benchmark report</title>
<style>
*{box-sizing:border-box}body{margin:0;color:#142e33;background:#f6f8f7;font:16px/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums}main{max-width:1000px;margin:auto;padding:40px 5% 60px}header{border-top:4px solid #12685b;padding:16px 0 12px}header div,code,b,small,summary,.row span,.versions{font-family:ui-monospace,SFMono-Regular,monospace}header div{color:#066351;font-size:13px;font-weight:600}h1{font-size:clamp(33px,5vw,52px);letter-spacing:-.055em;line-height:1.1;margin:16px 0}p{margin:10px 0 16px;color:#435a60}h2{font-size:24px;letter-spacing:-.035em;margin:26px 0 8px}h3{font-size:16px;margin:0 0 14px}section{border:1px solid #d6e0dc;background:white;border-radius:10px;padding:19px 22px;margin:10px 0;break-inside:avoid}label{font-size:14px;cursor:pointer}input{accent-color:#086952} .row{display:flex;align-items:center;gap:14px;margin:10px 0;font-size:14px} .row:last-child{margin-bottom:0}.row span{width:110px}.track{flex:1;background:#f2f4f4;border-radius:2px}i{display:block;height:13px;background:#087965;border-radius:2px}.pino i{background:#b46027}.evlog i{background:#5266a7}.row b{text-align:right;width:87px}small{display:none;text-align:right;width:112px;color:#577074}main:has(input:checked) small{display:block}.versions{color:#466064;font-size:13px}table{width:100%;border-collapse:collapse;text-align:right;font-size:14px}th,td{padding:11px 8px;border-bottom:1px solid #cedbd8}td:first-child,th:first-child{text-align:left}th{font-size:13px}.scroll{overflow:auto}summary{cursor:pointer;font-size:14px;color:#125a51;font-weight:bold}details{margin-top:26px;padding:18px 0;border-top:1px solid #b7c7c3}li{margin:8px 0}code{font-size:.9em;color:#125a51}
@media(max-width:580px){main{padding:22px 4%}section{padding:13px}.row{gap:7px;font-size:12px;flex-wrap:wrap}.row span{width:88px}.row b{width:69px}small{width:100%}body{font-size:15px}td,th{padding:7px 4px;font-size:12px}}
@media print{body{background:white}main{padding:0}label{display:none}i,.track{print-color-adjust:exact}header{padding-bottom:0}section{padding:12px}table{break-inside:avoid}}
</style>
<main><header><div>trace-please &nbsp;/&nbsp; ${data.date.slice(0, 10)}</div>
<h1>Logging benchmarks</h1>
<div class="versions">${clean(info)}</div>
<p>${clean(data.cpu)} · ${clean(data.platform)} ${clean(data.arch)} · Node ${clean(data.node)}<br>Each chart has its own scale. Shorter bars mean less time or fewer bytes.</p></header>
<h2>Time per operation</h2>
<p>Median of 15 rounds per library. Each operation accumulates the same application fields. Timings include serialization and delivery to memory for emitted records.</p>
<label><input type="checkbox"> Show measured ranges in microseconds</label>
${timing('Success with JSON', scenarios.success)}${timing('Failure with stack and JSON', scenarios.failure)}${timing('Successful request with output suppressed', scenarios.filtered)}
<p>Pino receives an object assembled by the application. Its disabled info call can skip almost all the work. The two scoped loggers collect context as the operation runs. With trace-please, key masking and snapshots stay on.</p>
<h2>Memory and browser size</h2>
${size('Live heap per open operation', 'heap')}${size('Browser factory · minified and gzipped', 'gzip')}
<p>Heap estimates use 10,000 simultaneous operations. Pino's result measures a plain application object. The browser bundles expose different sets of features.</p>
<h2>Automatic capture with <code>log.run()</code></h2>
<p>One simulated async resize, with a validation event for traced paths. On a successful resize, errors-only recording added ${micros(resize.filtered.median - resize.direct.median)} µs over the direct call in this experiment.</p>
<div class="scroll"><table><thead><tr><th>Resize path</th><th>Median µs</th><th>Range µs</th><th>JSON bytes</th></tr></thead><tbody>${rows}</tbody></table></div>
<details><summary>Method and reproduction</summary>
<ul><li>Three fresh processes per library and workload in rotating order. Three warm-up rounds and five measured rounds in each. Each round has 24,576 successes or 6,144 errors. Ranges are round averages. Individual request latency was not measured.</li>
<li>Each logger receives an operation, request ID, method and three updates. Each failure gets a fresh exception. The JSON sink counts UTF-8 bytes. A count mismatch fails the run. Pino writes its JSON directly. evlog returns its event for serialization. trace-please flushes every 64 records. Storage, terminal output and network I/O are excluded.</li>
<li>Success payloads average ${names.map(n => labels[n] + ' ' + scenarios.success[n].bytes + ' B').join(', ')}. Failure payloads average ${names.map(n => labels[n] + ' ' + scenarios.failure[n].bytes + ' B').join(', ')}. The metadata and error formats differ.</li>
<li>Retained V8 heap uses the median of five warmed comparisons after forced GC. Bundle sizes use esbuild ${data.esbuild}, ES2022, minification and gzip level 9.</li>
<li>Each async resize path runs nine measured rounds after three warm-ups. It awaits one promise without doing actual image processing. Failure includes capturing and rethrowing the error.</li></ul>
<p>From the source checkout, run <code>pnpm install --frozen-lockfile</code>, <code>pnpm run bench:install</code> and <code>pnpm run bench</code>. See <code>bench/results.json</code> for all samples.</p></details>
</main></html>`
}
