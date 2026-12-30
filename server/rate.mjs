import { isIP } from 'node:net'
import { reject, requireValue } from './errors.mjs'

// Normalize mapped IPv4 and alternate spellings of IPv6 to one budget.
function normalize(value) {
  requireValue(typeof value === 'string' && !value.includes('%') && isIP(value), 'BAD_REQUEST')
  if (isIP(value) === 4) return value
  const ip = new URL('http://[' + value + ']/').hostname.slice(1, -1)
  if (ip.startsWith('::ffff:')) {
    const [hi, lo] = ip
      .slice(7)
      .split(':')
      .map((x) => parseInt(x, 16))
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.')
  }
  return ip
}
export function clientIP(req, proxy) {
  const peer = normalize(req.socket.remoteAddress)
  if (!proxy || peer !== normalize(proxy)) return peer
  // A trusted reverse proxy must overwrite, never append, one address.
  const values = req.headersDistinct['x-forwarded-for']
  requireValue(values?.length === 1, 'BAD_REQUEST')
  return normalize(values[0])
}

// Canonical IPv6 may compress zero words on either side of the /64 boundary.
// Only group peers after the exact trusted-proxy comparison above.
function budgetKey(ip) {
  if (!ip.includes(':')) return ip
  const [left, right] = ip.split('::')
  const head = left ? left.split(':') : []
  const tail = right ? right.split(':') : []
  const words = head.concat(Array(8 - head.length - tail.length).fill('0'), tail)
  return words.slice(0, 4).join(':') + '::/64'
}

// Per-process rolling window, token bucket and strict in-flight bound.
// Expire only idle buckets whose complete history is outside the minute.
export class RateGate {
  #peers = new Map()
  #active = 0
  constructor(now = () => performance.now()) {
    this.now = now
  }
  enter(ip) {
    const key = budgetKey(ip)
    const time = this.now()
    if (this.#active >= 24) reject('RATE_LIMIT', 24, undefined, 429, 'concurrent')
    let item = this.#peers.get(key)
    if (!item) {
      if (this.#peers.size >= 4096) {
        for (const [peer, value] of this.#peers) {
          if (!value.active && time - value.last >= 60000) this.#peers.delete(peer)
        }
        if (this.#peers.size >= 4096) reject('RATE_LIMIT', 4096, undefined, 429, 'peerCapacity')
      }
      item = { active: 0, tokens: 10, last: time, times: [] }
      this.#peers.set(key, item)
    }
    if (item.active >= 4) reject('RATE_LIMIT', 4, undefined, 429, 'concurrentPerIP')
    while (item.times.length && time - item.times[0] >= 60000) item.times.shift()
    if (item.times.length >= 60) reject('RATE_LIMIT', 60, undefined, 429, 'operationsPerMinute')
    item.tokens = Math.min(10, item.tokens + (time - item.last) / 1000)
    item.last = time
    if (item.tokens < 1) reject('RATE_LIMIT', 10, undefined, 429, 'burst')
    item.tokens--
    item.times.push(time)
    item.active++
    this.#active++
    let closed = false
    return () => {
      if (closed) return
      closed = true
      item.active--
      this.#active--
    }
  }
}
