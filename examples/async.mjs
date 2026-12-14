import { setTimeout as wait } from 'node:timers/promises'
import { currentTrace, trace } from 'trace-please'

// Optional Node API for applications that prefer automatic context propagation.
async function lookup(key) {
  await wait(key === 'profile' ? 10 : 20)
  currentTrace()?.event('Cache hit', { key })
  return key
}

const result = await trace('page.render', async log => {
  log.set({ path: '/account' })
  return Promise.all([
    log.step('profile', () => lookup('profile')),
    log.step('settings', () => lookup('settings')),
  ])
})
console.log('Application returned', result)
