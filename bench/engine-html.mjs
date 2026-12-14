// Single-file report. All values are embedded so the charts work offline.
const escape = text =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
function table(headers, rows) {
  return `<div class="scroll" tabindex="0"><table><thead><tr>${headers.map(c => '<th scope="col">' + escape(c) + '</th>').join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map((x, i) => (i ? '<td>' + escape(x) + '</td>' : '<th scope="row">' + escape(x) + '</th>')).join('')}</tr>`).join('')}</tbody></table></div>`
}
export function render({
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
  runCount,
}) {
  function chart(title, subtitle, rows, unit, delta) {
    return `<article><div class="row"><h2>${title}</h2><span class="unit">${unit}</span></div><p>${subtitle}</p>
    ${rows
      .map(
        r => `<div class="measure ${r.impl}"><div class="row"><span>${r.name}</span><b>${number(r.rate)}</b></div>
    <div class="track"><i style="width:${(r.rate / rows[0].rate) * 100}%"></i></div>
    <small>Range &nbsp; ${r.range}</small></div>`,
      )
      .join('')}
    <div class="delta">Rust vs TypeScript <b>${delta}</b></div></article>`
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>trace-please / Rust benchmarks</title>
<style>
:root{color-scheme:light;--bg:#f5f5f0;--ink:#142820;--muted:#51625d;--green:#00694f;--orange:#bd4924;--edge:#d9dfd8}
*{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:1120px;padding:0 40px 56px}header{border-bottom:1px solid #c8d0c6;padding:25px 0 20px;font-weight:650}
header,.row,.controls,.delta{display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;gap:10px;align-items:center;font-size:18px;letter-spacing:-.6px}
.logo{width:26px;height:26px;display:flex;align-items:center;justify-content:center;gap:2px;background:var(--green);border-radius:7px}
.logo i{display:block;background:white;width:3px;height:7px}.logo i:nth-child(2){height:16px}.logo i:last-child{height:11px}
.kicker,.unit,.stat span{font:600 11px/1.4 ui-monospace,monospace;text-transform:uppercase;letter-spacing:1.3px;color:var(--muted)}
h1{font-size:clamp(35px,6vw,63px);line-height:1.01;letter-spacing:-.055em;margin:36px 0 12px}h2,h3{letter-spacing:-.6px;margin:0;font-size:22px}
p{color:var(--muted);margin:5px 0 0}h1+p{font-size:16px;text-wrap:balance}.stats{display:grid;grid-template-columns:1.5fr 1fr 1fr 1.25fr;background:#103d33;color:white;border-radius:14px;padding:22px 0;margin:26px 0}
.stat{padding:0 26px;border-right:1px solid #ffffff33}.stat:last-child{border:0}.stat span{color:#c4e4d5}.stat strong{display:block;font-size:clamp(22px,3vw,30px);line-height:1.25;letter-spacing:-1px}.stat.warn{color:#ffc59e}
.controls{flex-wrap:wrap;margin:30px 0 14px}.switch{background:#e6eae2;border:1px solid var(--edge);border-radius:10px;display:flex;padding:4px}
button{cursor:pointer;color:var(--muted);background:none;font:inherit;font-weight:600;border:none;border-radius:7px;padding:7px 17px}
button[aria-pressed=true]{color:var(--ink);background:white;box-shadow:0 1px 3px #14282025}
.charts{display:grid;grid-template-columns:1fr 1fr;gap:16px}article,section,details{padding:24px;background:#fff;border-radius:14px;border:1px solid var(--edge);min-width:0}
article p{font-size:14px}article .row b,.delta b{font:600 15px/1.3 ui-monospace,monospace}.measure{margin:20px 0}.measure .row{font-weight:550}
.track{height:10px;border-radius:3px;background:#eff1ee;margin:6px 0;overflow:hidden}.track i{background:var(--bar,#737f88);height:100%;display:block;border-radius:3px}
.rust{color:var(--orange);--bar:var(--orange)}.typescript{color:var(--green);--bar:var(--green)}.evlog{--bar:#899ab0}.pino{--bar:#344459}
small{display:none;color:var(--muted);font-size:12px}main.ranges small{display:block}
.delta{margin-top:20px;border-top:1px solid var(--edge);padding-top:15px;color:var(--muted)}.delta b{color:var(--orange)}
.note{margin:12px 0 25px;font-size:14px}label{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:14px;color:var(--muted)}input{accent-color:var(--green);width:16px;height:16px}
section,details{margin:16px 0}summary{cursor:pointer;font-size:17px;font-weight:650}details p{max-width:87ch;margin-top:13px}details b{color:var(--ink);margin-right:8px}
.scroll{max-width:100%;overflow:auto;margin:10px 0 18px}.scroll:last-child{margin-bottom:0}table{border-collapse:collapse;width:100%;white-space:nowrap;font-size:14px}
th,td{padding:10px 10px;text-align:right;border-bottom:1px solid #e6e9e4}th:first-child{text-align:left;padding-left:0}td:last-child,th:last-child{padding-right:0}
thead th{font-weight:500;color:var(--muted);font-size:13px}tbody tr:last-child>*{border:0}tbody tr:hover{background:#f6f8f6}footer{font-size:13px;color:var(--muted);margin-top:22px}
@media(max-width:760px){main{padding:0 16px 30px}.charts{grid-template-columns:1fr}.stats{grid-template-columns:1fr 1fr;gap:18px 0}.stat:nth-child(2){border:0}.stat{padding:0 16px}.kicker,.stat span{font-size:10px;letter-spacing:.7px}article,section,details{padding:18px}h2{font-size:20px}.controls{margin-top:20px}.controls label{font-size:13px}button{font-size:14px;padding:7px 12px}th:first-child{position:sticky;left:0;background:white;padding-right:12px}h1+p{font-size:14px}}
@media print{.switch,label{display:none}.panel[hidden]{display:block}.panel:before{content:attr(aria-label);font-weight:700}article,section{break-inside:avoid}*{print-color-adjust:exact}}
</style></head>
<body><main>
<header><div class="brand"><div class="logo" aria-hidden="true"><i></i><i></i><i></i></div>trace-please</div><div class="kicker">Benchmark report</div></header>
<h1>Rust writer benchmarks</h1><p>${escape(env)}</p>
<div class="stats">${[
    [number(recorded), 'Records verified'],
    [number(dropped), 'Dropped'],
    [number(runCount), 'Test runs'],
    [number(baseline.rate), 'HTTP baseline /s'],
  ]
    .map(
      ([v, l], i) =>
        `<div class="stat ${i === 1 && dropped ? 'warn' : ''}"><strong>${v}</strong><span>${l}</span></div>`,
    )
    .join('')}</div>
<div class="controls"><div class="switch" role="group" aria-label="Output format">${groups.map(g => `<button type="button" aria-pressed="${g.mode === 'none'}" aria-controls="${g.mode}">${g.title}</button>`).join('')}</div>
<label><input type="checkbox">Show run ranges</label></div>
${groups
  .map(
    g => `<div id="${g.mode}" class="panel" aria-label="${g.title}" ${g.mode === 'none' ? '' : 'hidden'}>
<div class="charts">
${chart('File throughput', 'Includes capture, writes and regular drains.', g.writer, 'Records/s', g.comparisons[0][1])}
${chart('HTTP throughput', '32 local connections with logging enabled.', g.server, 'Requests/s', g.comparisons[0][2])}
</div>
<p class="note">Medians of ${trials} runs. Higher throughput is better. ${reference} Pino receives a preassembled object. The other loggers collect fields incrementally. Metadata and record sizes vary.</p>
<section><h2>Rust throughput difference</h2><p>Positive values favour Rust. Check the ranges before interpreting small differences.</p>${table(['Compared with', 'File', 'HTTP'], g.comparisons)}</section>
${sections.map(s => `<section><h2>${s.title}</h2>${table(s.cols, g[s.key].map(s.row))}</section>`).join('')}
<details><summary>Individual runs</summary><p>Throughput in run order, including slower runs.</p>${[
      'writer',
      'server',
    ]
      .map(key =>
        table(
          ['Logger', key === 'writer' ? 'Records/s' : 'Requests/s'],
          g[key].map(r => [r.name, r.rates]),
        ),
      )
      .join('')}</details></div>`,
  )
  .join('')}
<details><summary>Method, limitations and reproduction</summary>${[...description, ['Reproduce', instructions]].map(([heading, text]) => `<p><b>${escape(heading)}</b>${escape(text)}</p>`).join('')}</details>
<footer>${escape(builds)}</footer>
</main><script>
const main=document.querySelector('main')
const tabs=document.querySelectorAll('button')
for(const button of tabs) button.addEventListener('click',()=>{
  for(const tab of tabs) {
    const active=tab===button
    tab.setAttribute('aria-pressed',String(active))
    document.getElementById(tab.getAttribute('aria-controls')).hidden=!active
  }
})
document.querySelector('input').addEventListener('change',e=>main.classList.toggle('ranges',e.target.checked))
</script></body></html>`
}
