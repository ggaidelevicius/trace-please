import { createLogger } from 'trace-please'
import assert from 'node:assert/strict'

const articles = new Map()
const logger = createLogger({
  reporter() {
    throw new Error('Telemetry offline')
  },
  onReporterError(error) {
    console.log('  Reporter failed:', error.message)
  },
})

// This function stays synchronous. The reporter never receives the function.
function publish(article) {
  const log = logger.start('article.publish', { id: article.id })
  articles.set(article.id, article)
  log.end({ published: true })
  return article
}

const article = { id: 7, title: 'Hello' }
const saved = publish(article)
assert.equal(saved, article)
assert.equal(articles.get(7), article)
console.log('✓ Saved and returned the original article before reporting')

// Only this demo waits to show the diagnostic counters.
await logger.flush()
console.log('  Logger stats:', logger.stats())

const broken = createLogger({
  reporter: async () => {
    throw new Error('Reporter rejected')
  },
})
const original = new Error('Database offline')
const log = broken.start('article.update')
try {
  throw original
} catch (error) {
  log.fail(error)
  assert.equal(error, original)
  console.log('✓ Application handler still received:', error.message)
}
await broken.flush()
console.log('  Logger stats:', broken.stats())
