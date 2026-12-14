import type { Fields, TraceError } from './types.js'

const privateKeys = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'password',
  'passwd',
  'passphrase',
  'secret',
  'clientsecret',
  'privatekey',
  'secretaccesskey',
  'apikey',
  'xapikey',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'bearertoken',
  'apitoken',
  'jwt',
])
const maxDepth = 6
const maxItems = 50
const maxBigInt = 10n ** 2048n
const nonAscii = /[^\x00-\x7f]/
const keySeparator = /[-_]/
const encoder = new TextEncoder()
const scratch = new Uint8Array(8192)
const keyBytes = scratch.subarray(0, 256)
const nativeStack = Object.getOwnPropertyDescriptor(new Error(), 'stack')?.get

function keyLength(key: string): number {
  if (key.length > keyBytes.length) return Infinity
  if (!nonAscii.test(key)) return key.length
  const { read, written } = encoder.encodeInto(key, keyBytes)
  return read === key.length ? written : Infinity
}

interface CaptureOptions {
  redact?: readonly string[]
  keys?: ReadonlySet<string>
  maxBytes?: number
  policy?: ReturnType<typeof createKeyPolicy>
}

// A logger's redaction policy is fixed. Cache only bounded field names and their
// cost, never descriptors, values, or any assumptions about the source object.
export function createKeyPolicy(redact?: ReadonlySet<string>) {
  const cache = new Map<string, { bytes: number; masked: boolean }>()
  return (key: string) => {
    const known = cache.get(key)
    if (known) return known
    const bytes = keyLength(key) + 3
    if (bytes === Infinity) return { bytes, masked: false }
    const lower = key.toLowerCase()
    const normalized = keySeparator.test(lower) ? lower.replace(/[-_]/g, '') : lower
    const rule = { bytes, masked: privateKeys.has(normalized) || !!redact?.has(lower) }
    if (cache.size < 256) cache.set(key, rule)
    return rule
  }
}

type DropCounter = { dropped: number } | (() => void)

export function createCapture(options: CaptureOptions, dropped: DropCounter) {
  return new Capture(options, dropped)
}

/** One approximate UTF-8 data budget per operation, excluding report structure and JSON escaping. */
class Capture {
  private readonly policy: ReturnType<typeof createKeyPolicy>
  private left: number

  constructor(
    options: CaptureOptions,
    private readonly counter: DropCounter,
  ) {
    const customKeys = options.redact
    this.policy =
      options.policy ??
      createKeyPolicy(options.keys ?? (customKeys && new Set(customKeys.map(key => key.toLowerCase()))))
    this.left = options.maxBytes ?? 32 * 1024
  }

  private dropped() {
    if (typeof this.counter === 'function') this.counter()
    else this.counter.dropped++
  }

  label(value: string): string {
    return this.text(typeof value === 'string' ? value : '[Invalid label]', 256)
  }

  error(value: unknown): TraceError {
    return this.captureError(value, 0)
  }

  // The ancestor stack is temporary. A finished snapshot retains no references to its source.
  fields(value: object, target: Fields = {}): Fields {
    return this.copyFields(value, undefined, target)
  }

  private text(value: string, limit = 2048): string {
    // ASCII takes one byte per code unit. Check length first to bound work on large strings.
    const room = Math.min(this.left, limit)
    if (value.length <= room && !nonAscii.test(value)) {
      this.left -= value.length
      return value
    }
    // Encode into fixed scratch space instead of allocating a copy of a potentially huge string.
    const { read, written } = encoder.encodeInto(value, scratch.subarray(0, room))
    this.left -= written
    if (read === value.length) return value
    this.dropped()
    return value.slice(0, read) + '…'
  }

  private primitive(value: unknown): string {
    if (typeof value === 'function') return this.text('[Function]')
    if (typeof value === 'bigint' && (value >= maxBigInt || value <= -maxBigInt)) {
      this.dropped()
      return this.text('[Large BigInt]')
    }
    return this.text(String(value))
  }

  // Inspect descriptors rather than running application getters on thrown objects.
  // Error names normally live on the prototype. Bound the walk even for proxies.
  private readError(value: object, key: string): unknown {
    try {
      let owner: object | null = value
      for (let i = 0; owner && i < maxDepth; i++) {
        const desc = Object.getOwnPropertyDescriptor(owner, key)
        if (desc) {
          if ('value' in desc) return desc.value
          if (key === 'stack' && nativeStack && desc.get === nativeStack) return nativeStack.call(value)
          break
        }
        owner = Object.getPrototypeOf(owner)
      }
      if (!owner) return undefined
    } catch {
      /* A revoked proxy can reject descriptor inspection. */
    }
    this.dropped()
    return undefined
  }

  private captureError(value: unknown, depth: number): TraceError {
    if (depth >= maxDepth || this.left <= 0) {
      this.dropped()
      return { name: 'Error', message: '[Truncated]' }
    }
    if (!value || typeof value !== 'object') {
      return { name: 'NonError', message: this.primitive(value) }
    }

    const name = this.readError(value, 'name')
    const message = this.readError(value, 'message')
    const result: TraceError = {
      name: typeof name === 'string' ? this.text(name, 256) : 'NonError',
      message: typeof message === 'string' ? this.text(message) : '[Object thrown]',
    }
    // V8's lazy stack formatter itself reads name and message and coerces them to strings.
    if (typeof name === 'string' && typeof message === 'string') {
      const stack = this.readError(value, 'stack')
      if (typeof stack === 'string') result.stack = this.text(stack, 8192)
    }
    const cause = this.readError(value, 'cause')
    if (cause !== undefined) result.cause = this.captureError(cause, depth + 1)
    return result
  }

  private copyFields(value: object, ancestors: object[] | undefined, result: Fields): Fields {
    if (this.left <= 0 || ArrayBuffer.isView(value)) {
      this.dropped()
      return result
    }
    try {
      let count = 0
      for (const key in value) {
        if (++count > maxItems || this.left <= 0) {
          this.dropped()
          break
        }
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        if (!descriptor) continue
        const { bytes, masked } = this.policy(key)
        if (key === '__proto__' || bytes > this.left) {
          this.dropped()
          continue
        }
        this.left -= bytes
        result[key] = masked ? this.text('[REDACTED]') : this.readField(descriptor, value, ancestors)
      }
    } catch {
      this.dropped()
    }
    return result
  }

  private readField(descriptor: PropertyDescriptor, owner: object, ancestors?: object[]): unknown {
    if (!('value' in descriptor)) return this.text('[Getter]')
    const value: unknown = descriptor.value
    if (typeof value === 'string') return this.text(value)
    if (typeof value === 'number' && Number.isFinite(value)) {
      this.left = Math.max(0, this.left - numberWidth(value))
      return value
    }
    if (value === null || typeof value === 'boolean') {
      this.left = Math.max(0, this.left - (value === false ? 5 : 4))
      return value
    }
    if (typeof value !== 'object') return this.primitive(value)
    return this.snapshot(value, ancestors ?? [owner])
  }

  private snapshot(value: object, ancestors: object[]): unknown {
    if (ancestors.includes(value)) return this.text('[Circular]')
    if (ancestors.length >= maxDepth) {
      this.dropped()
      return this.text('[Truncated]')
    }
    try {
      if (value instanceof Date) return this.text(Date.prototype.toISOString.call(value))
      if (value instanceof Error) return this.captureError(value, ancestors.length)
      if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return this.text('[Binary]')
      ancestors.push(value)
      try {
        if (!Array.isArray(value)) return this.copyFields(value, ancestors, {})
        const array: unknown[] = []
        const length = value.length
        for (let i = 0; i < length; i++) {
          if (i >= maxItems || this.left <= 0) {
            this.dropped()
            break
          }
          this.left--
          const key = String(i)
          if (this.policy(key).masked) array.push(this.text('[REDACTED]'))
          else {
            const descriptor = Object.getOwnPropertyDescriptor(value, key)
            array.push(descriptor ? this.readField(descriptor, value, ancestors) : null)
          }
        }
        return array
      } finally {
        ancestors.pop()
      }
    } catch {
      this.dropped()
      return this.text('[Unserializable]')
    }
  }
}

// Short integers are common in IDs, HTTP statuses and sizes. For all other
// numbers defer to JS so fractions, signs and exponent notation cost the same.
function numberWidth(value: number): number {
  if (value >= 0 && value < 1_000_000 && Number.isInteger(value)) {
    if (value < 1000) return value < 10 ? 1 : value < 100 ? 2 : 3
    return value < 10_000 ? 4 : value < 100_000 ? 5 : 6
  }
  return String(value).length
}
