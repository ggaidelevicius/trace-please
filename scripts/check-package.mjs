// Exercise the exact archive as a consumer in an isolated temporary project.
// No publish command, registry access or install hooks.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'trace-please-pack-'))
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
// A nested project must not inherit the outer package's npm lifecycle flags.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)))
Object.assign(env, {
  npm_config_cache: join(dir, 'cache'),
  npm_config_offline: 'true',
  CARGO_NET_OFFLINE: 'true',
})
const run = (cmd, args, cwd = dir) =>
  execFileSync(cmd, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 120_000,
  })
function npm(args, cwd) {
  const cli = process.env.npm_execpath
  return cli?.endsWith('npm-cli.js') ? run(process.execPath, [cli, ...args], cwd) : run('npm', args, cwd)
}
const check = (code, ...flags) =>
  run(process.execPath, [
    ...flags,
    '--input-type=module',
    '--eval',
    "import assert from 'node:assert/strict';\n" + code,
  ])
try {
  // npm pack runs prepack so the archive is built from source.
  npm(['pack', '--pack-destination', dir, '--silent'], root)
  const tarball = 'trace-please-' + manifest.version + '.tgz'
  assert.ok(existsSync(join(dir, tarball)))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + tarball])
  const pkg = join(dir, 'node_modules', 'trace-please')
  const installed = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.equal(installed.version, manifest.version)
  assert.equal(installed.license, 'MIT')
  assert.match(readFileSync(join(pkg, 'LICENSE'), 'utf8'), /MIT License/)
  for (const name of ['preinstall', 'install', 'postinstall']) assert.ok(!installed.scripts?.[name])
  assert.equal(Object.keys(installed.dependencies ?? {}).length, 0)
  assert.equal(existsSync(join(pkg, 'bin')), false, 'do not ship the build host executable')
  const files = directory =>
    readdirSync(directory, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  const expected = readdirSync(join(root, 'src'))
    .filter(f => f.endsWith('.ts'))
    .flatMap(f => [f.replace(/\.ts$/, '.js'), f.replace(/\.ts$/, '.d.ts')])
  assert.deepEqual(
    readdirSync(join(pkg, 'dist')).sort(),
    expected.sort(),
    'Missing or stale module in the archive',
  )
  for (const file of files(pkg)) assert.doesNotMatch(file.name, /\.(tgz|exe|node|log|env)$/)
  for (const name of ['.', './browser', './http', './rust']) assert.ok(installed.exports[name])
  check(`
    import { createLogger, step, set, event, currentTrace } from 'trace-please'
    import { requestTrace } from 'trace-please/http'
    const rows = []
    const logger = createLogger({ reporter: r => rows.push(r) })
    const value = await logger.run('job', () => step('work', async n => {
      set({n,password:'secret'})
      event('entered')
      assert.ok(currentTrace().active)
      return n
    },7))
    assert.equal(value,7)
    await logger.flush()
    assert.equal(rows[0].children[0].context.password,'[REDACTED]')
    assert.equal(requestTrace({logger}).errorHandler.length,4)
  `)
  check(
    `
    import * as root from 'trace-please'
    import * as web from 'trace-please/browser'
    assert.equal(root.createLogger,web.createLogger)
    const rows=[]
    const logger=root.createLogger({reporter:r=>rows.push(r)})
    await logger.trace('web',{n:1},log=>log.step('child',()=>true))
    await logger.flush()
    assert.equal(rows[0].children[0].name,'child')
  `,
    '--conditions=browser',
  )
  // No @types/node or ambient globals should be needed by a browser consumer.
  writeFileSync(
    join(dir, 'check.ts'),
    `
    import { createLogger, run, step } from 'trace-please'
    import { trace as browserTrace } from 'trace-please/browser'
    import { createRustLogger } from 'trace-please/rust'
    import { requestTrace } from 'trace-please/http'
    const typed = createLogger<{id: number}>()
    const result: Promise<number> = typed.trace('job',{id:1}, log=>log.step('load',{id:1}, child=>child.active?1:0))
    const value: Promise<string> = run('read', (s:string) => s, 'ok')
    const inner: Promise<number> = step('write', () => 10)
    const web: Promise<boolean> = browserTrace('click', log => log.active)
    const ready: Promise<boolean> = createRustLogger({destination:'log.ndjson'}).ready()
    requestTrace({logger:createLogger()})
  `,
  )
  for (const customConditions of [[], ['browser']]) {
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          target: 'ES2022',
          lib: ['ES2022'],
          strict: true,
          exactOptionalPropertyTypes: true,
          noEmit: true,
          types: [],
          customConditions,
        },
      }),
    )
    const output = run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', '.'])
    if (output) console.log(output)
  }
  const cli = join(pkg, installed.bin['trace-please-build'])
  assert.ok(
    existsSync(
      join(
        dir,
        'node_modules',
        '.bin',
        'trace-please-build' + (process.platform === 'win32' ? '.cmd' : ''),
      ),
    ),
  )
  run(process.execPath, [cli])
  check(`
    import { createRustLogger } from 'trace-please/rust'
    import { readFileSync } from 'node:fs'
    const logger=createRustLogger({destination:'out.ndjson'})
    try {
      assert.ok(await logger.ready())
      assert.equal(await logger.run('rust',()=>42),42)
    } finally {
      assert.ok(await logger.close())
    }
    assert.equal(JSON.parse(readFileSync('out.ndjson','utf8')).name,'rust')
  `)
  // Pass the exact archive that passed the consumer checks to the separate publish job.
  const packDir = process.env.TRACE_PLEASE_PACK_DIR
  if (packDir) copyFileSync(join(dir, tarball), join(packDir, 'trace-please.tgz'))
  console.log(
    tarball,
    'verified offline with Node, browser conditions, strict types, HTTP and an opt-in Rust build.',
  )
} catch (error) {
  if (error.stdout) console.error(String(error.stdout))
  throw error
} finally {
  rmSync(dir, { recursive: true, force: true })
}
