import * as log from 'trace-please'

// Both functions also work when called directly, outside tracing.
async function upload(file) {
  log.set({ filename: file.name })
  log.event('File validated')
  return log.step('thumbnail', resizeImage, file, 480)
}

async function resizeImage(file, width) {
  log.set({ width })
  await Promise.resolve()
  if (!file.valid) throw new Error('JPEG truncated')
  return { width }
}

const file = { name: 'photo.jpg', valid: !process.argv.includes('--fail') }

// The catch belongs to this demo's CLI. Removing it lets the original error
// propagate to your application's usual handler. The trace still completes.
await log.run('media.upload', upload, file).catch(error => {
  if (file.valid || error.message !== 'JPEG truncated') throw error
  console.log('Application caught', error.message)
})
await log.flush()
