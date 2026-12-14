import assert from 'node:assert/strict'
import test from 'node:test'
import { createCapture } from '../dist/capture.js'

function capture(options = {}) {
  let drops = 0
  return Object.assign(
    createCapture(options, () => drops++),
    { drops: () => drops },
  )
}

test('snapshots deeply, preserving repeated references and handling cycles', () => {
  const log = capture()
  const item = { quantity: 3n, created: new Date('2026-01-01') }
  const source = { cart: [item], selected: item }
  source.self = source
  source.cart.push(source.cart)
  const result = log.fields(source)
  item.quantity = 99n
  source.cart.length = 0

  const snapshot = { quantity: '3', created: '2026-01-01T00:00:00.000Z' }
  assert.deepEqual(result, { cart: [snapshot, '[Circular]'], selected: snapshot, self: '[Circular]' })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

test('redacts nested secrets and case-insensitive additional keys, including inside arrays', () => {
  const log = capture({ redact: ['EmailAddress'] })
  const hidden = '[REDACTED]'
  const data = log.fields({
    headers: { authorization: 'Bearer 1', 'X-API-Key': '2', 'set-cookie': '3' },
    profiles: [{ refresh_token: '4', emailAddress: '5', Password: '6', tokenCount: 3 }],
  })
  assert.deepEqual(data, {
    headers: { authorization: hidden, 'X-API-Key': hidden, 'set-cookie': hidden },
    profiles: [{ refresh_token: hidden, emailAddress: hidden, Password: hidden, tokenCount: 3 }],
  })
})

test('avoids getters, JSON hooks, inherited properties and prototype assignment', () => {
  const log = capture()
  let calls = 0
  const source = {
    __proto__: { inherited: 'secret' },
    ['__proto__']: { hidden: 'secret' },
    get secret() {
      calls++
      return 'secret'
    },
    get unknown() {
      calls++
      throw new Error('whoops')
    },
    toJSON() {
      calls++
      return 'secret'
    },
    bytes: new Uint8Array([1, 2]),
  }
  const result = log.fields(source)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    secret: '[REDACTED]',
    unknown: '[Getter]',
    toJSON: '[Function]',
    bytes: '[Binary]',
  })
  assert.equal(calls, 0)
  assert.equal(Object.getPrototypeOf(result), Object.prototype)
})

test('retains error stacks and causes while tolerating untrusted throwables', () => {
  const log = capture()
  const failure = new TypeError('failed', { cause: new Error('offline', { cause: 42 }) })
  const result = log.error(failure)
  assert.equal(result.name, 'TypeError')
  assert.equal(result.message, 'failed')
  assert.match(result.stack, /capture\.test\.mjs/)
  assert.equal(result.cause.message, 'offline')
  assert.deepEqual(result.cause.cause, { name: 'NonError', message: '42' })
  assert.equal(log.fields({ failure }).failure.cause.message, 'offline')

  const cyclic = new Error('recursive')
  cyclic.cause = cyclic
  assert.doesNotThrow(() => JSON.stringify(log.error(cyclic)))
  assert.ok(log.drops() > 0)
  assert.equal(
    log.error({
      message: 'test',
      get stack() {
        throw 1
      },
    }).message,
    'test',
  )
  const { proxy, revoke } = Proxy.revocable({}, {})
  revoke()
  assert.doesNotThrow(() => log.error(proxy))
  assert.doesNotThrow(() => log.fields({ proxy }))
})

test('error capture never calls custom getters, including through lazy stack formatting', () => {
  const log = capture()
  let calls = 0
  const trap = () => {
    calls++
    throw new Error('side effect')
  }
  const thrown = Object.create({
    get name() {
      return trap()
    },
  })
  for (const key of ['message', 'stack', 'cause']) {
    Object.defineProperty(thrown, key, { get: trap })
  }
  assert.equal(log.error(thrown).name, 'NonError')
  for (const key of ['name', 'message', 'stack', 'cause']) {
    const error = new Error('original')
    Object.defineProperty(error, key, { get: trap })
    const result = log.error(error)
    if (key !== 'message') assert.equal(result.message, 'original')
    if (key !== 'cause') assert.equal(result.stack, undefined)
  }
  const failure = new Error()
  failure.message = { toString: trap }
  log.fields({ failure })
  log.label({ toString: trap })
  assert.equal(calls, 0)
})

test('bounds error prototype lookup and ignores binary fields at the root', () => {
  const log = capture()
  let visits = 0
  const thrown = new Proxy(
    {},
    {
      getPrototypeOf() {
        if (++visits > 30) throw new Error('too many visits')
        return thrown
      },
    },
  )
  assert.equal(log.error(thrown).name, 'NonError')
  assert.ok(visits <= 30)
  assert.deepEqual(log.fields(new Uint8Array([1, 2])), {})
})

test('a shared budget bounds UTF-8 keys, labels, values and error text', () => {
  const log = capture({ maxBytes: 32 })
  assert.equal(log.label('start'), 'start')
  assert.deepEqual(log.fields({ ['x'.repeat(1000)]: 1 }), {})
  const result = log.fields({ key: '🌸'.repeat(1000) })
  assert.match(result.key, /^(?:🌸){1,6}…$/u)
  assert.equal(log.label('longer label').includes('longer'), false)
  assert.equal(log.error(new Error('secret')).message.includes('secret'), false)
  assert.deepEqual(log.fields({ new: 1 }), {})
  assert.ok(log.drops() >= 4)
})

test('depth, breadth and per-string limits also apply with a large total budget', () => {
  const log = capture({ maxBytes: 1_000_000 })
  const wide = Object.fromEntries(Array.from({ length: 100 }, (_, n) => [n, n]))
  const deep = Array.from({ length: 10000 }).reduce(nested => ({ nested }), 'bottom')
  const result = log.fields({ wide, deep, array: Array(5000), value: 'x'.repeat(3000) })
  assert.equal(Object.keys(result.wide).length, 50)
  assert.equal(result.array.length, 50)
  assert.match(JSON.stringify(result.deep), /Truncated/)
  assert.ok(result.value.length < 2100)
  assert.ok(log.label('x'.repeat(1000)).length < 260)
  assert.ok(log.drops() >= 5)
})

test('ASCII and Unicode values spend the same shared byte budget without splitting code points', () => {
  const exact = capture({ maxBytes: 18 })
  assert.equal(exact.label('upload'), 'upload')
  assert.deepEqual(exact.fields({ café: '🌸' }), { café: '🌸' })
  assert.equal(exact.drops(), 0)
  assert.equal(exact.label('a'), '…')

  const short = capture({ maxBytes: 17 })
  short.label('upload')
  assert.deepEqual(short.fields({ café: '🌸' }), { café: '…' })
  assert.equal(short.label('rest'), 'res…')

  const key = '🌸'.repeat(64)
  const log = capture()
  assert.deepEqual(log.fields({ [key]: 1, [key + 'a']: 2 }), { [key]: 1 })
  assert.equal(log.drops(), 1)
})

test('writing into an existing context still snapshots new values and applies precomputed policies', () => {
  const target = { status: 'pending', id: 7 }
  const log = capture({ keys: new Set(['email']) })
  const source = { status: 'saved', user: { Email: 'private', id: 4 }, 'X-API-Key': 'secret' }
  assert.equal(log.fields(source, target), target)
  source.user.id = 5
  assert.deepEqual(target, {
    id: 7,
    status: 'saved',
    user: { Email: '[REDACTED]', id: 4 },
    'X-API-Key': '[REDACTED]',
  })
})
