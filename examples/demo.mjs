import { setTimeout as wait } from 'node:timers/promises'
import { createLogger } from 'trace-please'

const flags = new Set(process.argv.slice(2))
const logger = createLogger({
  reporter: flags.has('--json') ? 'json' : 'pretty',
  mode: flags.has('--quiet') ? 'errors' : 'always',
})

// Everything is simulated locally. Only the expected upload failure is caught.
class UploadError extends Error {
  name = 'UploadError'
}

class TimeoutError extends Error {
  name = 'TimeoutError'
}

const log = logger.start('media.upload', { file: 'hero-banner.jpg', sizeMB: 4.2 })

try {
  log.set({ articleId: 48291 })
  log.event('File accepted', { type: 'image/jpeg' })

  await Promise.all([resize(log.start('thumbnail')), readMetadata(log.start('metadata'))])

  await upload(log.start('storage', { region: 'ap-southeast-2' }))
  log.event('Media attached to article')
  log.end()
} catch (error) {
  log.fail(error)
  if (!(error instanceof UploadError)) throw error
}

async function resize(image) {
  await wait(35)
  image.end({ width: 480, format: 'webp', sizeKB: 124 })
}

async function readMetadata(photo) {
  await wait(12)
  photo.event('Removed GPS coordinates')
  photo.end({ width: 3840, height: 2160 })
}

async function upload(storage) {
  storage.set({ authorization: 'Bearer demo-token' })

  for (let attempt = 1; attempt <= 2; attempt++) {
    const request = storage.start(`PUT attempt ${attempt}`, { requestId: `req_7fa${attempt}` })
    try {
      await putObject(attempt)
      request.end({ status: 200 })
      storage.end()
      return
    } catch (cause) {
      request.fail(cause)
      if (attempt === 1 && cause instanceof TimeoutError) {
        storage.event('Retry scheduled', { delayMs: 25 })
        await wait(25)
        continue
      }

      storage.fail(cause)
      if (!(cause instanceof TimeoutError)) throw cause
      throw new UploadError('Could not save image', { cause })
    }
  }
}

async function putObject(attempt) {
  await wait(40)
  if (attempt === 1 || !flags.has('--success')) {
    throw new TimeoutError('Storage did not respond within 40 ms')
  }
}
