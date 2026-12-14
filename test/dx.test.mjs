import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import * as log from 'trace-please'
import * as web from 'trace-please/browser'
import { makeLogger } from '../dist/core.js'

function collector(options = {}, api = log) {
  const reports = []
  const logger = api.createLogger({ reporter: r => reports.push(r), ...options })
  return { logger, reports }
}

test('run preserves the result and exact arguments, without capturing arguments or return values', async () => {
  const { logger, reports } = collector()
  const file = { name: 'photo.jpg', data: 'private input' }
  const output = { content: 'private output' }
  async function upload(actual) {
    assert.equal(arguments.length, 1)
    assert.equal(actual, file)
    log.set({ filename: actual.name })
    log.event('validated')
    return log.step('resize', resize, actual, 480)
  }
  async function resize(actual, width) {
    assert.deepEqual([...arguments], [file, 480])
    await tick()
    log.set({ width })
    return output
  }
  assert.equal(await logger.run('upload', upload, file), output)
  await logger.flush()
  assert.equal(reports.length, 1)
  const [r] = reports
  assert.equal(r.status, 'ok')
  assert.deepEqual(r.context, { filename: file.name })
  assert.equal(r.children[0].name, 'validated')
  assert.deepEqual(r.children[1].context, { width: 480 })
  assert.doesNotMatch(JSON.stringify(r), /private/)
})

test('step always runs once outside a scope, with disabled capture, and at the step limit', async () => {
  for (const api of [log, web]) {
    let calls = 0
    const work = n => ++calls + n
    api.event('orphan')
    api.set({ missing: true })
    assert.equal(await api.step('untraced', work, 10), 11)
    const error = new Error('plain function threw')
    await assert.rejects(
      api.step('untraced', () => {
        throw error
      }),
      e => e === error,
    )
    const { logger, reports } = collector({ enabled: false }, api)
    assert.equal(await logger.run('disabled', () => api.step('work', work, 10)), 12)
    assert.equal(calls, 2)
    assert.deepEqual(reports, [])
  }
  const { logger, reports } = collector({ maxEntries: 0 })
  let calls = 0
  const result = await logger.run('limited', () => log.step('work', () => ++calls))
  assert.equal(result, 1)
  await logger.flush()
  assert.equal(reports[0].dropped, 1)
  assert.equal(reports[0].children.length, 0)
})

for (const api of [log, web]) {
  test(
    'initial fields are snapshotted for roots and steps · ' + (api === log ? 'Node' : 'browser'),
    async () => {
      const { logger, reports } = collector({ redact: ['email'] }, api)
      const input = { id: 2, nested: { quantity: 1 }, email: 'private' }
      let handle
      const value = await logger.trace('checkout', input, async root => {
        handle = root
        assert.equal(root.active, true)
        input.nested.quantity = 8
        return root.step('charge', input, async child => {
          input.nested.quantity = 17
          assert.equal(child.traceId, root.traceId)
          assert.equal(api.currentTrace(), api === web ? undefined : child)
          await tick()
          child.event('done')
          return 3
        })
      })
      assert.equal(handle.active, false)
      assert.equal(value, 3)
      await logger.flush()
      assert.equal(reports[0].context.nested.quantity, 1)
      assert.equal(reports[0].children[0].context.nested.quantity, 8)
      assert.doesNotMatch(JSON.stringify(reports), /private/)
    },
  )
}

test('ambient helpers attach to the innermost operation, including concurrent requests and recoveries', async () => {
  const { logger, reports } = collector({ maxPending: 64 })
  await Promise.all(
    Array.from({ length: 32 }, (_, id) =>
      logger.run('request', async () => {
        log.set({ id })
        const error = new Error('retry')
        await assert.rejects(
          log.step('attempt', async () => {
            await tick()
            log.set({ id })
            throw error
          }),
          e => e === error,
        )
        await log.step('retry', async () => {
          await tick()
          log.event('ok', { id })
        })
        log.set({ done: true })
      }),
    ),
  )
  await logger.flush()
  assert.equal(reports.length, 32)
  for (const report of reports) {
    assert.equal(report.status, 'ok')
    assert.equal(report.context.done, true)
    const [first, second] = report.children
    assert.equal(first.error.message, 'retry')
    assert.equal(first.context.id, report.context.id)
    assert.equal(second.children[0].context.id, report.context.id)
  }
})

test('run captures sync and asynchronous failures exactly once and honours errors-only mode', async () => {
  const { logger, reports } = collector({ mode: 'errors' })
  const error = new RangeError('bad jpeg')
  let calls = 0
  for (const reject of [false, true]) {
    await assert.rejects(
      logger.run('upload', () =>
        log.step('resize', () => {
          calls++
          log.event('decoding')
          if (reject) return Promise.reject(error)
          throw error
        }),
      ),
      e => e === error,
    )
  }
  assert.equal(await logger.run('quiet', () => 42), 42)
  await logger.flush()
  assert.equal(calls, 2)
  assert.equal(reports.length, 2)
  for (const r of reports) {
    assert.equal(r.error.stack, error.stack)
    assert.equal(r.children[0].status, 'error')
    assert.equal(r.children[0].errorRef, 'root')
    assert.equal(JSON.stringify(r).split(JSON.stringify(error.stack)).length, 2)
    assert.equal(r.children[0].children[0].name, 'decoding')
  }
})

test('setup, teardown and delivery failures cannot replay work or change its result', async () => {
  for (const after of [false, true]) {
    const logger = makeLogger(
      {
        reporter() {
          throw new Error('reporter')
        },
      },
      (_, enter) => {
        if (after) enter()
        throw new Error('binder')
      },
      setImmediate,
    )
    let calls = 0
    assert.equal(await logger.run('save', n => ++calls + n, 5), 6)
    const original = {}
    await assert.rejects(
      logger.run('failed', () => {
        calls++
        throw original
      }),
      e => e === original,
    )
    assert.equal(calls, 2)
    await logger.flush()
    assert.equal(logger.stats().droppedReports, 2)
  }
})

test('identical stacks from distinct exceptions stay on their own attempts', async () => {
  const { logger, reports } = collector()
  const first = new Error('failed')
  const second = new Error('failed')
  second.stack = first.stack
  await assert.rejects(
    logger.run('write', async () => {
      await assert.rejects(
        log.step('retry', () => {
          throw first
        }),
      )
      throw second
    }),
  )
  await logger.flush()
  assert.equal(reports[0].children[0].error.stack, first.stack)
  assert.equal(reports[0].error.stack, second.stack)
})

test('a changed error message does not overwrite the original snapshot', async () => {
  const { logger, reports } = collector()
  const error = new Error('at step')
  await assert.rejects(
    logger.run('write', async () => {
      await assert.rejects(
        log.step('retry', () => {
          throw error
        }),
      )
      error.message = 'at root'
      throw error
    }),
  )
  await logger.flush()
  assert.equal(reports[0].children[0].error.message, 'at step')
  assert.equal(reports[0].error.message, 'at root')
})
