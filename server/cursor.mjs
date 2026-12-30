import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { checkLimit, ensure, reject, requireValue } from './errors.mjs'
import { hex, int } from './network.mjs'

export const current = (root) => root === 'assets' || root === 'assetBalances'
export const maxToken = 1024
export const keyName = (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(x)
export const generationName = (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x)
const check = (ok) => requireValue(ok, 'INVALID_CURSOR')
const sign = (key, input) => createHmac('sha256', key).update(input, 'ascii').digest()
const digest = (tuple) => createHash('sha256').update(JSON.stringify(tuple)).digest('base64url')
export const eventID = (x) =>
  typeof x === 'string' && /^[1-9][0-9]{0,18}$/.test(x) && BigInt(x) <= 9223372036854775807n

// Fixed order independent of argument order. Include explicit range ends even
// when clipped to the snapshot. A digest bounds the cost of escaped labels.
export function filterKey(args) {
  return digest([
    args.signer,
    args.section,
    args.method,
    args.account,
    args.assetId,
    args.kind,
    args.fromBlock,
    args.toBlock,
  ])
}

function validPosition({ root, args }, height, position) {
  if (current(root)) return int(position)
  const lo = args.fromBlock ?? 0,
    hi = Math.min(height, args.toBlock ?? height)
  const within = (n) => int(n) && n >= lo && n <= hi
  if (root === 'blocks') return within(position)
  return (
    Array.isArray(position) &&
    position.length === 2 &&
    within(position[0]) &&
    (root === 'transactions' ? int(position[1]) : eventID(position[1]))
  )
}

export function encodeCursor(config, plan, state, height, position) {
  const { active, keys, genesis, generation } = config
  ensure(validPosition(plan, height, position))
  const revision = current(plan.root) ? [state.finalized_hash, state.revision] : null
  const tuple = [1, genesis, generation, plan.root, filterKey(plan.args), height, revision, position]
  const part = 'v1.' + active + '.' + Buffer.from(JSON.stringify(tuple)).toString('base64url')
  const cursor = part + '.' + sign(keys.get(active), part).toString('base64url')
  ensure(cursor.length <= maxToken)
  return cursor
}

function decode64(part) {
  check(typeof part === 'string' && /^[A-Za-z0-9_-]+$/.test(part))
  const bytes = Buffer.from(part, 'base64url')
  check(bytes.toString('base64url') === part)
  return bytes
}
export function decodeCursor(config, plan, token) {
  check(typeof token === 'string')
  checkLimit(Buffer.byteLength(token), maxToken, 'INVALID_CURSOR', 'cursorBytes')
  const parts = token.split('.')
  const [version, kid, payload, tag] = parts
  check(
    parts.length === 4 && version === 'v1' && keyName(kid) && config.keys.has(kid) && tag.length === 43,
  )
  const signature = decode64(tag)
  const expected = sign(config.keys.get(kid), [version, kid, payload].join('.'))
  check(signature.length === expected.length && timingSafeEqual(signature, expected))
  let tuple
  try {
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decode64(payload))
    tuple = JSON.parse(json)
    check(JSON.stringify(tuple) === json)
  } catch {
    reject('INVALID_CURSOR')
  }
  check(Array.isArray(tuple) && tuple.length === 8)
  const [format, genesis, generation, root, filters, height, revision, position] = tuple
  check(
    format === 1 &&
      genesis === config.genesis &&
      generationName(generation) &&
      root === plan.root &&
      filters === filterKey(plan.args) &&
      int(height) &&
      validPosition(plan, height, position),
  )
  if (current(root)) {
    check(
      Array.isArray(revision) &&
        revision.length === 2 &&
        (revision[0] === null || hex(revision[0])) &&
        typeof revision[1] === 'string' &&
        /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?\+00$/.test(revision[1]),
    )
  } else check(revision === null)
  return { generation, height, revision, position }
}

export function verifySnapshot(config, cursor, state) {
  if (!cursor) return
  if (cursor.generation !== config.generation) reject('STALE_CURSOR')
  if (cursor.revision) {
    if (
      cursor.height !== state.finalized_number ||
      cursor.revision[0] !== state.finalized_hash ||
      cursor.revision[1] !== state.revision
    )
      reject('STALE_CURSOR')
  } else if (cursor.height > state.finalized_number) reject('INDEX_BEHIND', undefined, undefined, 503)
}
