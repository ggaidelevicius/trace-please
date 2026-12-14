import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRustLogger } from 'trace-please/rust'

const executable = 'trace-please-engine' + (process.platform === 'win32' ? '.exe' : '')
const installed = existsSync(new URL('../bin/' + executable, import.meta.url))

test(
  'Rust preserves adjacent labels and skips a report oversized only in UTF-8',
  { skip: installed ? false : 'Build the Rust engine first', timeout: 15000 },
  async t => {
    const dir = mkdtempSync(join(tmpdir(), 'trace-frame-'))
    const destination = join(dir, 'traces.ndjson')
    const logger = createRustLogger({ destination, maxBytes: 8 * 1024 * 1024, batchSize: 4 })
    t.after(async () => {
      await logger.close()
      rmSync(dir, { recursive: true, force: true })
    })

    const names = ['', '', '\ud800\t"\n', '📷', '📷', '📷', 'end']
    const payload = Array(50).fill(Array(43).fill('€'.repeat(682)))
    // 1.47 million code units, but 4.4 million UTF-8 bytes, over the 4 MiB frame limit.
    for (const [i, name] of names.entries()) {
      if (i === 5) logger.start(name, { payload }).end()
      const log = logger.start(name, { i })
      if (i === 1) log.event('event')
      log.end()
    }
    assert.ok(await logger.close(10000))
    assert.equal(logger.stats().droppedReports, 1)
    assert.equal(logger.stats().deliveredReports, names.length)
    const records = readFileSync(destination, 'utf8')
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.deepEqual(
      records.map(r => r.name),
      names,
    )
    assert.deepEqual(
      records.map(r => r.context.i),
      names.map((_, i) => i),
    )
    assert.deepEqual(
      records.map(r => r.children.length),
      [0, 1, 0, 0, 0, 0, 0],
    )
  },
)
