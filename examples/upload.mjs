// The README's opening example. Everything is simulated in memory.
// Run it with `node examples/upload.mjs`, or add --success to see a recovered retry.
import { setTimeout as wait } from 'node:timers/promises'
import * as log from 'trace-please'

const succeed = process.argv.includes('--success')

async function uploadPhoto(file) {
  log.set({ file: file.name, sizeMB: file.sizeMB })
  log.event('File accepted', { type: file.type })

  await Promise.all([log.step('thumbnail', resize, file, 480), log.step('metadata', readMetadata, file)])

  return log.step('storage', saveWithRetry, file)
}

async function resize(file, width) {
  await wait(35)
  log.set({ width, format: 'webp', sizeKB: 124 })
}

async function readMetadata(file) {
  await wait(12)
  log.event('Removed GPS coordinates')
}

async function saveWithRetry(file) {
  log.set({ region: 'ap-southeast-2', authorization: 'Bearer demo-token' })
  for (let attempt = 1; ; attempt++) {
    try {
      return await log.step(`PUT attempt ${attempt}`, putObject, file, attempt)
    } catch (error) {
      if (attempt === 2) throw error
      log.event('Retry scheduled', { delayMs: 25 })
      await wait(25)
    }
  }
}

class TimeoutError extends Error {
  name = 'TimeoutError'
}

async function putObject(file, attempt) {
  log.set({ requestId: `req_7fa${attempt}` })
  await wait(40)
  if (attempt === 1 || !succeed) throw new TimeoutError('Storage did not respond within 40 ms')
  log.set({ status: 200 })
}

const file = { name: 'hero-banner.jpg', sizeMB: 4.2, type: 'image/jpeg' }

// Your application would let this error reach its usual handler. The demo catches
// it so the command exits cleanly after printing the trace.
await log.run('media.upload', uploadPhoto, file).catch(error => {
  if (!(error instanceof TimeoutError)) throw error
})
await log.flush()
