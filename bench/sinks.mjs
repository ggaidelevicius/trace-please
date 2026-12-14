// Shared application workload for HTTP and transport-only benchmarks.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip, gunzipSync } from 'node:zlib'

const compress = promisify(gzip)
const batchSize = 128
const maxPending = 4096

// Use the same batched, ordered Node file writer for all JS libraries. Gzip
// uses the libuv worker pool asynchronously, not synchronous compression.
async function nodeWriter(path, compression) {
  const file = await open(path, 'ax', 0o600)
  let batch = [],
    pending = 0,
    dropped = 0,
    chain = Promise.resolve(),
    failure
  function drain() {
    if (!batch.length) return
    const lines = batch
    batch = []
    // Encode as soon as a batch is ready. Waiting for the previous file write
    // before even starting gzip can starve the writer under heavy socket I/O.
    const compressed =
      compression === 'gzip'
        ? compress(lines.join(''), { level: 1 }).catch(error => {
            failure = error
          })
        : undefined
    chain = chain
      .then(async () => {
        const data = compressed ? await compressed : lines.join('')
        if (failure) return
        await file.writeFile(data)
        pending -= lines.length
      })
      .catch(error => {
        failure = error
      })
  }
  return {
    write(line) {
      if (pending >= maxPending) {
        dropped++
        return
      }
      batch.push(line)
      pending++
      if (batch.length === batchSize) drain()
    },
    async flush() {
      drain()
      await chain
      if (failure) throw failure
    },
    async close() {
      await file.close()
    },
    drops: () => dropped,
  }
}

function sampleRSS(pid) {
  if (!pid || process.platform === 'win32') return null
  try {
    return (
      Number(
        execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], {
          encoding: 'utf8',
          stdio: 'pipe',
        }).trim(),
      ) / 1024 || null
    )
  } catch {
    return null
  }
}

export async function openSink(impl, compression) {
  if (impl === 'baseline')
    return {
      record() {},
      async flush() {},
      async close() {
        return { closeMs: 0, recorded: 0, dropped: 0, bytes: 0, workerMiB: null }
      },
    }
  const dir = await mkdtemp(join(tmpdir(), 'trace-bench-'))
  const destination = join(dir, 'out')
  let writer,
    logger,
    workerMiB = null,
    submit,
    count = 0
  try {
    if (impl !== 'rust') writer = await nodeWriter(destination, compression)
    if (impl === 'rust' || impl === 'typescript') {
      if (impl === 'rust') {
        const { createRustLogger } = await import('../dist/rust.js')
        logger = createRustLogger({
          destination,
          compression,
          batchSize,
          maxPending,
          ackTimeoutMs: 10000,
        })
      } else {
        const { createLogger } = await import('../dist/index.js')
        logger = createLogger({
          maxPending,
          reporter(report) {
            writer.write(JSON.stringify(report) + '\n')
          },
        })
      }
      submit = (id, error) => {
        const log = logger.start('media.upload', { requestId: id, method: 'POST' })
        log.set({ userId: 42 })
        log.set({ format: 'webp', sizeKB: 124 })
        log.set({ status: error ? 500 : 200 })
        if (error) log.fail(error)
        else log.end()
      }
    } else if (impl === 'evlog') {
      const { initLogger, createLogger } = await import('evlog')
      initLogger({ pretty: false, silent: true })
      submit = (id, error) => {
        const log = createLogger({ name: 'media.upload', requestId: id, method: 'POST' })
        log.set({ userId: 42 })
        log.set({ format: 'webp', sizeKB: 124 })
        log.set({ status: error ? 500 : 200 })
        if (error) log.error(error)
        writer.write(JSON.stringify(log.emit()) + '\n')
      }
    } else if (impl === 'pino') {
      const { default: pino } = await import('pino')
      const log = pino({ base: null }, { write: writer.write })
      submit = (id, error) => {
        const data = {
          name: 'media.upload',
          requestId: id,
          method: 'POST',
          userId: 42,
          format: 'webp',
          sizeKB: 124,
          status: error ? 500 : 200,
        }
        if (error) log.error({ ...data, err: error })
        else log.info(data)
      }
    } else throw new Error('Unknown sink')
  } catch (error) {
    await writer?.close()
    await rm(dir, { recursive: true, force: true })
    throw error
  }

  async function drain() {
    if (logger && !(await logger.flush(10000))) throw new Error('Drain timeout')
    await writer?.flush()
  }

  return {
    get pid() {
      return logger?.pid
    },
    record(id) {
      count++
      submit(id, id % 20 === 0 ? new Error('Image could not be resized') : null)
    },
    async flush() {
      await drain()
      workerMiB ??= sampleRSS(logger?.pid)
    },
    async close() {
      try {
        const start = performance.now()
        await drain()
        if (impl === 'rust') assert.ok(await logger.close(10000), 'Rust writer failed')
        await writer?.close()
        const closeMs = performance.now() - start
        const file = await readFile(destination)
        const raw = compression === 'gzip' ? gunzipSync(file) : file
        const lines = raw.toString('utf8').trimEnd().split('\n')
        const dropped = (logger?.stats().droppedReports ?? 0) + (writer?.drops() ?? 0)
        assert.equal(logger?.stats().internalErrors ?? 0, 0)
        assert.equal(lines.length + dropped, count, 'unaccounted records')
        if (impl === 'rust') assert.equal(logger.stats().deliveredReports, lines.length)
        let prev = -1
        for (const line of lines) {
          const report = JSON.parse(line)
          const fields = report.context ?? report
          assert.ok(
            Number.isInteger(fields.requestId) && fields.requestId > prev && fields.requestId < count,
          )
          prev = fields.requestId
          assert.equal(report.name, 'media.upload')
          assert.equal(fields.method, 'POST')
          assert.equal(fields.userId, 42)
          assert.equal(fields.format, 'webp')
          assert.equal(fields.sizeKB, 124)
          assert.equal(fields.status, prev % 20 === 0 ? 500 : 200)
          if (prev % 20 === 0)
            assert.match((report.err ?? report.error).stack, /Image could not be resized/)
        }
        return {
          closeMs,
          recorded: lines.length,
          dropped,
          bytes: file.length,
          rawBytes: raw.length,
          workerMiB,
        }
      } finally {
        await logger?.close?.(1000)
        await writer?.close()
        await rm(dir, { recursive: true, force: true })
      }
    },
  }
}
