import { createLogger, currentTrace } from 'trace-please'

const logger = createLogger({ reporter: process.argv.includes('--json') ? 'json' : 'pretty' })

// No try/catch or explicit failure calls inside the upload or image processor.
async function upload(file) {
  const log = logger.start('media.upload', { filename: file.name })
  log.event('File validated', { format: file.format })
  const image = await log.run('thumbnail', resizeImage, file, 480)
  log.end({ bytes: image.length })
  return image
}

async function resizeImage(file, width) {
  currentTrace()?.set({ width, sourceWidth: file.width })
  await Promise.resolve()
  throw new Error('Could not resize image', { cause: new Error('Truncated JPEG') })
}

// The application still owns error handling. A CLI can handle an expected demo
// exception here, just as a framework can turn an upload exception into a response.
await upload({ name: 'hero.jpg', format: 'jpeg', width: 3840 }).catch(error => {
  if (error.cause?.message !== 'Truncated JPEG') throw error
})
