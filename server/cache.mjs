import { createHash } from 'node:crypto'

// Cache normalized, positive reads, never an entire GraphQL operation.
// Store serialized buffers and a fixed-length key so byte accounting cannot
// be bypassed by a large filter, alias or many tiny values.
export class ReadCache {
  #entries = new Map()
  #bytes = 0
  constructor(maxBytes = 32 * 1024 * 1024, now = () => performance.now()) {
    this.maxBytes = maxBytes
    this.now = now
  }
  get size() {
    return this.#entries.size
  }
  get bytes() {
    return this.#bytes
  }
  #remove(key) {
    const prior = this.#entries.get(key)
    if (prior) {
      this.#bytes -= prior.weight
      this.#entries.delete(key)
    }
  }
  get(key) {
    const entry = this.#entries.get(key)
    if (!entry) return
    if (this.now() >= entry.expires) {
      this.#remove(key)
      return
    }
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return JSON.parse(entry.body.toString('utf8'))
  }
  put(key, data) {
    if (!this.maxBytes || data == null) return
    const text = JSON.stringify(data)
    const length = Buffer.byteLength(text)
    const weight = length + 512
    if (length > 256 * 1024 || weight > this.maxBytes) return
    this.#remove(key)
    while (this.#bytes + weight > this.maxBytes || this.size >= 4096) {
      this.#remove(this.#entries.keys().next().value)
    }
    const body = Buffer.alloc(length, text, 'utf8')
    this.#entries.set(key, { body, weight, expires: this.now() + 60000 })
    this.#bytes += weight
  }
}

export function cacheKey(config, plan, height) {
  const { root, args, cursor, fields, wantNodes } = plan
  const params = Object.keys(args)
    .filter((k) => k !== 'after')
    .sort()
    .map((k) => [k, args[k]])
  return createHash('sha256')
    .update(
      JSON.stringify([
        config.genesis,
        config.generation,
        config.active,
        root,
        params,
        height,
        cursor?.position,
        !!wantNodes,
        [...fields].sort(),
      ]),
    )
    .digest('hex')
}
