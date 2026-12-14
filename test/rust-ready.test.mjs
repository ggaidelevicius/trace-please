import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRustLogger } from 'trace-please/rust'

const name = 'trace-please-engine' + (process.platform === 'win32' ? '.exe' : '')
const installed = existsSync(new URL('../bin/' + name, import.meta.url))
const real = { skip: installed ? false : 'Build the Rust engine first', timeout: 15000 }

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trace-please-ready-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('ready waits for the output file, then returns false once close starts', real, async t => {
  const destination = join(temp(t), 'out.ndjson')
  const logger = createRustLogger({ destination })
  try {
    const first = logger.ready()
    logger.start('early').end()
    assert.deepEqual(await Promise.all([first, logger.ready()]), [true, true])
    assert.equal(existsSync(destination), true)
    const closing = logger.close()
    assert.equal(await logger.ready(), false)
    assert.ok(await closing)
    assert.equal(logger.stats().deliveredReports, 1)
    assert.equal(await logger.ready(), false)
  } finally {
    await logger.close()
  }
})

test(
  'disabled, misconfigured and failed writers resolve readiness without hanging',
  { timeout: 10000 },
  async t => {
    const dir = temp(t)
    for (const options of [
      { destination: dir, enabled: false },
      { destination: '' },
      { destination: dir, binaryPath: join(dir, 'nonexistent') },
    ]) {
      const logger = createRustLogger(options)
      assert.equal(await logger.ready(), false)
      assert.equal(await logger.trace('work', () => 42), 42)
      await logger.close()
    }
  },
)

test(
  'a readiness check started before a shutdown or startup timeout resolves false',
  { timeout: 10000 },
  async t => {
    // A local Node script stands in for a child that never responds to the handshake.
    const script = join(temp(t), 'silent.mjs')
    writeFileSync(script, 'process.stdin.resume()')
    for (const immediateClose of [true, false]) {
      const logger = createRustLogger({
        binaryPath: process.execPath,
        destination: script,
        ackTimeoutMs: immediateClose ? 5000 : 50,
      })
      const ready = logger.ready()
      const closing = immediateClose && logger.close()
      assert.equal(await ready, false)
      assert.equal(await (closing || logger.close()), false)
      assert.equal(await logger.ready(), false)
    }
  },
)

test(
  'an unbuilt install reports a private, actionable diagnostic exactly once',
  { timeout: 10000 },
  async t => {
    // Recreate a clean installation without touching the development binary.
    const pkg = temp(t)
    writeFileSync(join(pkg, 'package.json'), '{"type":"module"}')
    cpSync(new URL('../dist/', import.meta.url), join(pkg, 'dist'), { recursive: true })
    const { createRustLogger: open } = await import(pathToFileURL(join(pkg, 'dist', 'rust.js')).href)
    const destination = join(pkg, 'private-destination')
    const warnings = []
    t.mock.method(process, 'emitWarning', (message, options) => {
      warnings.push({ message, code: options?.code })
      throw new Error('broken warning channel')
    })
    const errors = []
    const hooked = open({ destination, onReporterError: error => errors.push(error) })
    assert.equal(await hooked.ready(), false)
    assert.equal(errors.length, 1)
    assert.match(errors[0].message, /trace-please-build/)
    assert.doesNotMatch(errors[0].message, /private-destination/)
    assert.equal(warnings.length, 0)
    for (let i = 0; i < 2; i++) {
      const logger = open({ destination })
      logger.start('work').end()
      assert.equal(await logger.ready(), false)
      assert.equal(logger.stats().droppedReports, 1)
      assert.equal(await logger.close(), false)
    }
    assert.equal(warnings.length, 1)
    assert.equal(warnings[0].code, 'TRACE_PLEASE_RUST_NOT_BUILT')
    assert.match(warnings[0].message, /trace-please-build/)
    assert.doesNotMatch(warnings[0].message, /private-destination/)
  },
)

test('the build command explains --output and rejects a missing path from another directory', t => {
  const cli = fileURLToPath(new URL('../scripts/build-engine.mjs', import.meta.url))
  const cwd = temp(t)
  const run = arg => spawnSync(process.execPath, [cli, arg], { cwd, encoding: 'utf8', timeout: 5000 })
  const help = run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--output FILE/)
  assert.match(help.stdout, /binaryPath/)
  const invalid = run('--output')
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /--output FILE/)
})
