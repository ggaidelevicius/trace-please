import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const factories = {
  'trace-please': "export { createLogger } from '../dist/browser.js'",
  evlog: "export { createLogger } from 'evlog'",
  pino: "export { default } from 'pino'",
}
const count = 10_000

async function opener(name) {
  if (name === 'trace-please') {
    const { createLogger } = await import('../dist/index.js')
    const logger = createLogger()
    return i => logger.start('media.upload', { requestId: i, method: 'POST' })
  }
  if (name === 'evlog') {
    const { initLogger, createLogger } = await import('evlog')
    initLogger({ pretty: false })
    return i => createLogger({ name: 'media.upload', requestId: i, method: 'POST' })
  }
  // Pino only receives this plain accumulator at the final .info() call.
  return i => ({ name: 'media.upload', requestId: i, method: 'POST' })
}

function retained(name, open) {
  // Allocate the holder before taking the baseline and keep it live across GC.
  const held = (globalThis.held = new Array(count).fill(null))
  function fill() {
    for (let i = 0; i < count; i++) {
      const log = open(i)
      if (name === 'pino') {
        Object.assign(log, { userId: 42 }, { format: 'webp', sizeKB: 124 }, { status: 200 })
      } else {
        log.set({ userId: 42 })
        log.set({ format: 'webp', sizeKB: 124 })
        log.set({ status: 200 })
      }
      held[i] = log
    }
  }
  function heap() {
    globalThis.gc()
    globalThis.gc()
    return process.memoryUsage().heapUsed
  }
  fill()
  const heapSamples = []
  for (let i = 0; i < 5; i++) {
    held.fill(null)
    const before = heap()
    fill()
    heapSamples.push(Math.round((heap() - before) / count))
  }
  return { heap: [...heapSamples].sort((a, b) => a - b)[2], heapSamples, count }
}

async function browser(factory) {
  const { build } = await import('esbuild')
  try {
    const result = await build({
      stdin: { contents: factory, resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      bundle: true,
      minify: true,
      write: false,
      logLevel: 'silent',
    })
    const js = result.outputFiles[0].contents
    return { factory, minified: js.length, gzip: gzipSync(js, { level: 9 }).length }
  } catch (error) {
    if (!error.errors?.length) throw error
    return { factory, minified: null, gzip: null, bundleError: error.errors[0].text }
  }
}

const name = process.argv[2]
if (name) {
  console.log(JSON.stringify(retained(name, await opener(name))))
} else {
  const results = {}
  for (const [lib, factory] of Object.entries(factories)) {
    const output = execFileSync(process.execPath, ['--expose-gc', process.argv[1], lib], {
      encoding: 'utf8',
    })
    results[lib] = { ...JSON.parse(output), ...(await browser(factory)) }
  }
  console.log(JSON.stringify(results))
}
