#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const engine = join(root, 'engine')
const name = 'trace-please-engine' + (process.platform === 'win32' ? '.exe' : '')
const usage = 'Usage: trace-please-build [--output FILE]'

function build(output) {
  // Keep incremental builds in a source checkout. Installed packages can be
  // read-only, so avoid filling node_modules with Cargo's intermediate files.
  const temporary =
    !process.env.CARGO_TARGET_DIR && (output || !existsSync(join(root, 'src', 'rust.ts')))
      ? mkdtempSync(join(tmpdir(), 'trace-please-build-'))
      : undefined
  try {
    const target = temporary ?? resolve(engine, process.env.CARGO_TARGET_DIR || 'target')
    const destination = output ? resolve(output) : join(root, 'bin', name)
    execFileSync('cargo', ['build', '--locked', '--release', '--target-dir', target], {
      cwd: engine,
      stdio: 'inherit',
    })
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(target, 'release', name), destination)
    console.log('Built', destination)
    if (output) console.log('Pass this path as binaryPath to createRustLogger().')
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  }
}

const args = process.argv.slice(2)
if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
  console.log(usage)
  console.log('Build the optional Rust writer with Cargo 1.79 or newer.')
  console.log('For read-only installs, use --output FILE and pass the resulting path as binaryPath.')
} else if (
  args.length &&
  (args.length !== 2 || args[0] !== '--output' || !args[1] || args[1].startsWith('-'))
) {
  console.error(usage)
  process.exitCode = 1
} else {
  try {
    build(args[1])
  } catch (error) {
    if (error.code === 'ENOENT' && error.syscall === 'spawnSync cargo') {
      console.error('Install Rust with Cargo 1.79 or newer, then rerun trace-please-build.')
    } else {
      console.error(error.message)
      if (['EACCES', 'EROFS', 'EPERM'].includes(error.code)) {
        console.error('Choose a writable destination with trace-please-build --output FILE.')
      }
    }
    process.exitCode = 1
  }
}
