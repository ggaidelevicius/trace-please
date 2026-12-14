import { randomFillSync } from 'node:crypto'

// Each Node isolate has its own small pool. Reserve a fresh 16 bytes per ID,
// only after a successful fill. Never cache complete IDs or reuse a slice.
const pool = new Uint8Array(128 * 16)
let cursor = pool.length
const hex = new TextEncoder().encode('0123456789abcdef')
const dash = 45

export function nodeId(): string {
  if (cursor === pool.length) {
    randomFillSync(pool)
    cursor = 0
  }
  const offset = cursor
  cursor += 16
  return formatUuid(pool, offset)
}

// Produce one flat ASCII string, which also helps V8 serialize the containing
// report. The high nibble of byte 6 is 4. The top two bits of byte 8 are 10.
export function formatUuid(b: Uint8Array, i: number): string {
  // prettier-ignore
  return String.fromCharCode(
    hex[b[i] >>> 4], hex[b[i] & 15],
    hex[b[i + 1] >>> 4], hex[b[i + 1] & 15],
    hex[b[i + 2] >>> 4], hex[b[i + 2] & 15],
    hex[b[i + 3] >>> 4], hex[b[i + 3] & 15],
    dash,
    hex[b[i + 4] >>> 4], hex[b[i + 4] & 15],
    hex[b[i + 5] >>> 4], hex[b[i + 5] & 15],
    dash,
    hex[4], hex[b[i + 6] & 15],
    hex[b[i + 7] >>> 4], hex[b[i + 7] & 15],
    dash,
    hex[8 | ((b[i + 8] >>> 4) & 3)], hex[b[i + 8] & 15],
    hex[b[i + 9] >>> 4], hex[b[i + 9] & 15],
    dash,
    hex[b[i + 10] >>> 4], hex[b[i + 10] & 15],
    hex[b[i + 11] >>> 4], hex[b[i + 11] & 15],
    hex[b[i + 12] >>> 4], hex[b[i + 12] & 15],
    hex[b[i + 13] >>> 4], hex[b[i + 13] & 15],
    hex[b[i + 14] >>> 4], hex[b[i + 14] & 15],
    hex[b[i + 15] >>> 4], hex[b[i + 15] & 15],
  )
}
