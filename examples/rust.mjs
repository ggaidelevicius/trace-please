import { createRustLogger, currentTrace } from 'trace-please/rust'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { gunzipSync } from 'node:zlib'
import { formatTrace } from 'trace-please'

const dir = await mkdtemp(join(tmpdir(), 'trace-demo-'))
const destination = join(dir, 'upload.ndjson.gz')
const logger = createRustLogger({ destination, compression: 'gzip' })

async function resize(width) {
  currentTrace()?.set({ width })
  await Promise.resolve()
  throw new Error('JPEG truncated')
}

try {
  const upload = logger.start('media.upload', { file: 'photo.jpg', authorization: 'demo-token' })
  upload.event('File validated')
  await upload.run('thumbnail', resize, 480).catch(error => {
    if (error.message !== 'JPEG truncated') throw error
    console.log('Application caught', error.message)
  })
  const processId = logger.pid
  if (!(await logger.close()) || logger.stats().deliveredReports !== 1) {
    throw new Error(
      'Rust writer unavailable. Run npx trace-please-build or pnpm run build:rust in a source checkout.',
    )
  }
  const compressed = await readFile(destination)
  const text = gunzipSync(compressed).toString()
  console.log(
    'Rust process',
    processId,
    'wrote',
    compressed.length,
    'gzip bytes for',
    Buffer.byteLength(text),
    'bytes of JSON',
  )
  console.log(formatTrace(JSON.parse(text)))
  console.log(logger.stats())
} finally {
  await logger.close()
  await rm(dir, { recursive: true, force: true })
}
