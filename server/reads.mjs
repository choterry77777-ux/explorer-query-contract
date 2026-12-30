import { cacheKey } from './cache.mjs'
import { current, encodeCursor, verifySnapshot } from './cursor.mjs'
import { ensure, reject } from './errors.mjs'
import { mapRow } from './map.mjs'
import { hex, int } from './network.mjs'
import { project } from './plan.mjs'

const streams = {
  transactions: ['tx', 'signer', 'section', 'method'],
  balanceEvents: ['mfc', 'account', 'kind'],
  assetEvents: ['asset', 'account', 'assetId', 'kind'],
}
const txLimits = (item) => [
  item.fields.has('args') || item.fields.has('argsTooLarge') ? 16384 : null,
  1025,
]

async function point(run, item) {
  const { root, args: a } = item
  if (root === 'block')
    return a.hash != null ? run('block_hash', [a.hash]) : run('block_number', [a.number])
  if (root === 'transaction') return run('transaction_hash', [a.hash, ...txLimits(item)])
  return run('asset_one', [a.assetId, 1025])
}

function probe(run, item, low, upper, limit) {
  const [name, ...selectors] = streams[item.root]
  const keys = selectors.filter((k) => item.args[k] != null)
  const suffix = keys.length ? keys.map((k) => (k === 'assetId' ? 'asset_id' : k)).join('_') : 'all'
  return run('probe_' + name + '_' + suffix, [low, ...upper, limit, ...keys.map((k) => item.args[k])])
}

async function hydrate(run, item, chosen) {
  if (!chosen.length || !item.wantNodes) return []
  if (!streams[item.root]) return chosen
  const ids = chosen.map((x) => x.pos)
  let rows
  if (item.root === 'transactions') {
    rows = await run('load_tx', [chosen.map((x) => x.block_number), ids, ...txLimits(item)])
  } else {
    rows =
      item.root === 'assetEvents'
        ? await run('load_asset', [ids, item.fields.has('details') ? 16385 : null])
        : await run('load_mfc', [ids])
  }
  ensure(
    rows.length === chosen.length &&
      rows.every(
        (r, i) =>
          r.block_number === chosen[i].block_number &&
          (item.root === 'transactions' ? r.extrinsic_index : r.id) === ids[i],
      ),
  )
  return rows
}

async function candidates(run, item, height) {
  const { root, args: a, window, cursor } = item
  const limit = window + 1
  const position = cursor?.position
  if (root === 'assets') return run('list_assets', [position ?? -1, limit, 1025])
  if (root === 'assetBalances') return run('list_holdings', [a.account, position ?? -1, limit])
  const lo = a.fromBlock ?? 0,
    hi = Math.min(height, a.toBlock ?? height)
  if (lo > hi) return []
  if (root === 'blocks') return run('list_blocks', [lo, position ?? hi + 1, limit])
  return probe(run, item, lo, position ?? [hi + 1, 0], limit)
}

async function page(run, config, item, state, height) {
  const { root, args, window } = item
  const keys = await candidates(run, item, height)
  const chosen = []
  let k = 0
  ensure(keys.length <= window + 1)
  while (k < keys.length && k < window && chosen.length < args.first) {
    const candidate = keys[k++]
    if (!streams[root] || candidate.hit === true) chosen.push(candidate)
  }
  const hasMore = keys.length > k
  const scanLimited = hasMore && k === window && chosen.length < args.first
  let nextCursor = null
  if (hasMore) {
    const last = keys[k - 1]
    const pos = streams[root]
      ? [last.block_number, last.pos]
      : root === 'blocks'
        ? last.number
        : last.asset_id
    nextCursor = encodeCursor(config, item, state, height, pos)
  }
  const rows = await hydrate(run, item, chosen)
  const nodes = rows.map((row) => mapRow(config, item, row))
  return { nodes, pageInfo: { asOfBlock: height, hasMore, scanLimited, nextCursor } }
}

async function read(run, config, item, state, cache, staged) {
  const { root, list } = item
  if (root === 'indexStatus') return state ? mapRow(config, item, state) : null
  const height = item.cursor?.height ?? state.finalized_number
  const immutable = root !== 'asset' && !current(root)
  const key = immutable ? cacheKey(config, item, height) : null
  if (key) {
    const hit = cache.get(key)
    if (hit !== undefined) return hit
  }
  let value
  if (list) value = await page(run, config, item, state, height)
  else {
    const rows = await point(run, item)
    if (!rows.length) return null
    ensure(rows.length === 1)
    const row = rows[0]
    const n =
      root === 'block' ? row.number : root === 'transaction' ? row.block_number : row.updated_block
    ensure(int(n) && n <= height)
    value = mapRow(config, item, row)
  }
  if (key && (!list || value.nodes.length)) staged.push([key, value])
  return value
}

async function snapshot(run, config, plan, cache) {
  const rows = await run('read_state', [1])
  ensure(rows.length <= 1)
  const row = rows[0]
  if (row)
    ensure(
      row.genesis_hash === config.genesis &&
        (row.finalized_hash === null || hex(row.finalized_hash)) &&
        Number.isInteger(row.finalized_number),
    )
  const state = row && row.finalized_number >= 0 ? row : null
  // No root is executed until all continuations match this same state.
  for (const item of plan.reads.values()) {
    if (!state && item.root !== 'indexStatus') reject('INDEX_NOT_READY', undefined, undefined, 503)
    verifySnapshot(config, item.cursor, state)
  }
  const values = new Map(),
    staged = []
  for (const [alias, item] of plan.reads) {
    values.set(alias, await read(run, config, item, state, cache, staged))
  }
  return { values, staged }
}

export async function resolve(config, plan, database, cache, signal) {
  const { values, staged } = await database.snapshot(signal, (run) =>
    snapshot(run, config, plan, cache),
  )
  const result = project(plan, values)
  signal.throwIfAborted()
  for (const [key, value] of staged) cache.put(key, value)
  return result
}
