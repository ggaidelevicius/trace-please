import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { createLogger, currentTrace, event, set, step } from 'trace-please'
import { requestTrace } from 'trace-please/http'

function fixture(name) {
  const reports = []
  const logger = createLogger({ reporter: report => reports.push(report) })
  return { logger, requests: requestTrace({ logger, name }), reports }
}

function response(statusCode = 200) {
  return Object.assign(new EventEmitter(), { statusCode, writableFinished: false, headersSent: false })
}

test('request middleware isolates concurrent work and records only method, status and explicit facts', async () => {
  const { logger, requests, reports } = fixture('photo.upload')
  assert.equal(requests.length, 3)
  assert.equal(requests.errorHandler.length, 4)
  const req = Object.freeze({
    method: 'POST',
    url: '/private?access_token=hidden',
    headers: { authorization: 'hidden' },
    body: 'hidden',
  })
  const work = Array.from({ length: 12 }, (_, id) => {
    const res = response()
    const promise = requests(req, res, async () => {
      const root = currentTrace()
      await tick()
      assert.equal(currentTrace(), root)
      set({ id })
      event('validated')
      await step('resize', async () => {
        await tick()
        set({ width: 100 + id })
      })
      assert.equal(currentTrace(), root)
      res.statusCode = 201
      res.emit('finish')
      assert.equal(currentTrace(), undefined)
      assert.equal(res.listenerCount('close'), 0)
      res.emit('close')
      return id
    })
    assert.equal(currentTrace(), undefined)
    return promise
  })
  assert.deepEqual(
    await Promise.all(work),
    work.map((_, i) => i),
  )
  await logger.flush()
  assert.equal(reports.length, work.length)
  assert.equal(new Set(reports.map(r => r.traceId)).size, work.length)
  for (const report of reports) {
    const { id } = report.context
    assert.equal(report.name, 'photo.upload')
    assert.equal(report.status, 'ok')
    assert.deepEqual(report.context, { method: 'POST', id, status: 201 })
    assert.deepEqual(
      report.children.map(c => c.name),
      ['validated', 'resize'],
    )
    assert.deepEqual(report.children[1].context, { width: 100 + id })
    assert.ok(!JSON.stringify(report).includes('hidden'))
  }
})

test('the error handler forwards the original exception and the report includes the final response status', async () => {
  const { logger, requests, reports } = fixture()
  const req = { method: 'GET' }
  const res = response()
  const original = new Error('Missing image', { cause: new TypeError('Invalid file') })
  requests(req, res, () => event('lookup'))
  assert.equal(currentTrace(), undefined)
  let forwarded = 0
  requests.errorHandler(original, req, res, error => {
    forwarded++
    assert.equal(error, original)
    res.statusCode = 422
    res.emit('finish')
  })
  assert.equal(forwarded, 1)
  assert.equal(
    requests.errorHandler(original, req, res, error => error),
    original,
  )
  res.emit('close')
  await logger.flush()
  assert.equal(reports.length, 1)
  assert.equal(reports[0].name, 'http.request')
  assert.equal(reports[0].status, 'error')
  assert.equal(reports[0].context.status, 422)
  assert.equal(reports[0].error.stack, original.stack)
  assert.equal(reports[0].error.cause.message, 'Invalid file')
})

test('5xx and premature close fail the request, 4xx and finished connections complete normally', async () => {
  const { logger, requests, reports } = fixture()
  for (const [status, signal, finished] of [
    [503, 'finish', true],
    [404, 'finish', true],
    [200, 'close', false],
    [204, 'close', true],
  ]) {
    const res = response(status)
    requests({}, res, () => {})
    res.writableFinished = finished
    res.emit(signal)
    assert.equal(res.listenerCount('finish'), 0)
    assert.equal(res.listenerCount('close'), 0)
    res.emit('finish')
  }
  await logger.flush()
  assert.deepEqual(
    reports.map(r => r.status),
    ['error', 'ok', 'error', 'ok'],
  )
  assert.equal(reports[0].error.message, 'HTTP 503')
  assert.equal(reports[2].error.message, 'Connection closed early')
  assert.deepEqual(reports[2].context, {})
  assert.equal(reports[3].context.status, 204)
})

test('context failure before or after next cannot replay it or mask an application throw', async t => {
  const { logger, requests, reports } = fixture()
  const original = new Error('failed in next')
  let calls = 0
  for (const after of [false, true]) {
    const res = response()
    const bind = t.mock.method(AsyncLocalStorage.prototype, 'run', (_, run) => {
      if (after) run()
      throw new Error('context failed')
    })
    try {
      assert.throws(
        () =>
          requests({}, res, () => {
            calls++
            throw original
          }),
        error => error === original,
      )
      assert.equal(res.listenerCount('finish'), 0)
      assert.equal(res.listenerCount('close'), 0)
      const success = response()
      assert.equal(
        requests({}, success, () => {
          calls++
          success.emit('finish')
          return 42
        }),
        42,
      )
    } finally {
      bind.mock.restore()
    }
  }
  await logger.flush()
  assert.equal(calls, 4)
  assert.deepEqual(
    reports.map(r => r.status),
    ['error', 'ok', 'error', 'ok'],
  )
  assert.equal(reports[0].error.stack, original.stack)
})

test('disabled and broken instrumentation leave the request pipeline running', () => {
  const res = response()
  const disabled = requestTrace({ logger: createLogger({ enabled: false }) })
  const broken = requestTrace({
    logger: {
      start() {
        throw new Error('unavailable')
      },
    },
  })
  let calls = 0
  for (const handle of [disabled, broken]) {
    handle({}, res, () => {
      calls++
      assert.equal(currentTrace(), undefined)
    })
    assert.equal(res.listenerCount('finish'), 0)
    assert.equal(res.listenerCount('close'), 0)
  }
  assert.equal(calls, 2)
})
