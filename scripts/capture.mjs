// Six GETs to fixed public Testnet 2 paths. No URLs from the response are used.
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'
import { strictJSON } from '../server/input.mjs'
import { address, hex, int, networks, integerText } from '../server/network.mjs'
import { eventID } from '../server/cursor.mjs'
import { read } from './sandbox.mjs'

const network = networks.testnet2
const sample = JSON.parse(read('checks/fixtures/rest-sample.json'))
const anchors = [
  { number: 100, hash: sample.blockByNumber.hash, tx: sample.txAtBlock.hash },
  {
    number: 289949,
    hash: '0xea63a25b40d0d12ac665e0d09bf87e23aa3422ac1afa249e68b1e63c3c3550f2',
    tx: '0x5c9f079091061fdbd162801bfd2be071d69de90ff3349b3d8648526c97c752ba',
  },
]
const paths = [
  'status',
  'blocks/100',
  'transactions/' + anchors[0].tx,
  'blocks/289949',
  'assets?limit=3',
  'status',
]
const ok = (b) => {
  if (!b) throw Error('Unexpected Explorer sample. No import made')
}
const time = (x) =>
  typeof x === 'string' && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x
const selected = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]))

function status(s) {
  ok(s.status === 'synced' && s.genesisHash === network.genesis && s.chain === 'MFCoin 2.0 Testnet 2')
  const i = s.indexed
  ok(int(i.finalizedNumber) && i.finalizedNumber >= 289949 && hex(i.finalizedHash) && time(i.updatedAt))
  return {
    chain: s.chain,
    genesisHash: s.genesisHash,
    ...selected(i, ['finalizedNumber', 'finalizedHash', 'updatedAt']),
  }
}
function transaction(t, b, anchor) {
  ok(
    t.status === 'finalized' &&
      t.hash === anchor.tx &&
      t.blockHash === b.hash &&
      t.blockNumber === b.number,
  )
  ok(
    t.index === 0 &&
      t.section === 'timestamp' &&
      t.method === 'set' &&
      t.success === true &&
      t.timestamp === b.timestamp,
  )
  ok(['signer', 'signerAddress', 'nonce', 'error', 'fee', 'tip'].every((key) => t[key] === null))
  // Only timestamp.set calls with an exact string are admitted. No arbitrary
  // JSON numbers are parsed and re-serialized into a database payload.
  ok(isDeepStrictEqual(t.args, { now: Date.parse(t.timestamp).toLocaleString('en-US') }))
  return selected(t, Object.keys(sample.txAtBlock))
}
function block(raw, anchor) {
  const b = raw.block
  ok(
    b.number === anchor.number &&
      b.hash === anchor.hash &&
      b.status === 'finalized' &&
      time(b.timestamp),
  )
  ok(
    [b.parentHash, b.stateRoot, b.extrinsicsRoot].every(hex) &&
      int(b.eventsCount) &&
      b.extrinsicsCount === 1,
  )
  ok(Array.isArray(raw.extrinsics) && raw.extrinsics.length === 1 && typeof raw.truncated === 'boolean')
  return {
    header: selected(
      b,
      Object.keys(sample.blockByNumber).filter((k) => k !== 'status'),
    ),
    tx: transaction(raw.extrinsics[0], b, anchor),
    truncated: raw.truncated,
  }
}
function deposits(rows, header) {
  ok(Array.isArray(rows) && rows.length === 2 && new Set(rows.map((r) => r.id)).size === 2)
  const used = new Set()
  for (const row of rows) {
    if (row.eventIndex != null) {
      ok(int(row.eventIndex) && row.eventIndex < header.eventsCount && !used.has(row.eventIndex))
      used.add(row.eventIndex)
    }
  }
  return rows.map((r) => {
    ok(
      r.blockHash === header.hash &&
        r.blockNumber === header.number &&
        r.timestamp === header.timestamp,
    )
    ok(
      r.status === 'finalized' &&
        r.asset === 'MFC' &&
        r.kind === 'deposit' &&
        eventID(r.id) &&
        integerText(r.amount),
    )
    ok(['extrinsicHash', 'extrinsicIndex', 'fromAccount', 'fromAddress'].every((k) => r[k] === null))
    ok(hex(r.toAccount) && r.toAddress === address(network.hrp, r.toAccount))
    let eventIndex = r.eventIndex
    if (eventIndex == null) {
      eventIndex = 0
      while (used.has(eventIndex)) eventIndex++
      ok(eventIndex < header.eventsCount)
      used.add(eventIndex)
    }
    return {
      ...selected(r, [
        'id',
        'blockNumber',
        'blockHash',
        'extrinsicHash',
        'extrinsicIndex',
        'kind',
        'fromAccount',
        'fromAddress',
        'toAccount',
        'toAddress',
        'amount',
        'asset',
        'timestamp',
      ]),
      eventIndex,
      localIndex: r.eventIndex == null,
    }
  })
}

export function compare([first, one, lookup, two, catalogue, last]) {
  const start = status(first),
    end = status(last)
  ok(end.finalizedNumber >= start.finalizedNumber)
  if (end.finalizedNumber === start.finalizedNumber) ok(end.finalizedHash === start.finalizedHash)
  for (const [header, reference] of [
    [one.block, sample.blockByNumber],
    [two.block, sample.blockWithDeposits],
  ]) {
    ok(isDeepStrictEqual(selected(header, Object.keys(reference)), reference))
  }
  const blocks = [block(one, anchors[0]), block(two, anchors[1])]
  const byHash = transaction(lookup.transaction, blocks[0].header, anchors[0])
  ok(isDeepStrictEqual(byHash, blocks[0].tx) && isDeepStrictEqual(byHash, sample.txAtBlock))
  const events = deposits(two.balanceEvents, blocks[1].header)
  ok(isDeepStrictEqual(events.map((e) => e.amount).sort(), ['380517503806', '856164383561']))
  ok(Array.isArray(catalogue.assets) && catalogue.assets.length <= 3)
  const assetIds = catalogue.assets.map((a) => a.assetId)
  ok(assetIds.every(int))
  const manifest = {
    start,
    end,
    anchors: blocks.map((b) => b.header.number),
    truncated: blocks.filter((b) => b.truncated).map((b) => b.header.number),
    fixtureOnly: ['indexedAt', 'local status update time', 'sparse high watermark'],
    assignedEventOrdinals: events.filter((e) => e.localIndex).map((e) => [e.id, e.eventIndex]),
    catalogueObserved: assetIds,
    assetRowsImported: 0,
    catalogueHasOlder: catalogue.hasOlder,
    catalogueHasNewer: catalogue.hasNewer,
  }
  return { blocks, events, manifest }
}

async function parseResponse(res) {
  ok(/^application\/json\b/i.test(res.headers.get('content-type')))
  const chunks = []
  let bytes = 0
  for await (const chunk of res.body) {
    bytes += chunk.length
    ok(bytes <= 262144)
    chunks.push(chunk)
  }
  return strictJSON(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)), 24)
}

// Keep the request budget shared by the entire run. A 429 stops all further
// attempts. The operator must respect Retry-After before any fresh run.
export async function capture({ request = fetch, now = () => performance.now(), sleep = pause } = {}) {
  let next = 0,
    attempts = 0
  const rows = []
  for (const path of paths) {
    for (let i = 0; i < 3; i++) {
      ok(++attempts <= 24)
      if (now() < next) await sleep(Math.ceil(next - now()))
      next = now() + 1100
      const result = await request('https://mf.life/api/explorer/' + path, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Accept: 'application/json', 'User-Agent': 'mfchain-explorer-graphql-fixture/2' },
      })
      if (result.ok) {
        rows.push(await parseResponse(result))
        break
      }
      await result.body?.cancel()
      if (result.status === 429) {
        const value = result.headers.get('retry-after')
        const seconds = /^\d{1,8}$/.test(value)
          ? Number(value)
          : Math.ceil((Date.parse(value) - Date.now()) / 1000)
        throw Error(
          'REST rate limit. Wait at least ' +
            Math.max(60, seconds || 0) +
            ' seconds and check Retry-After',
        )
      }
      if (result.status < 500 || i === 2) throw Error('REST sample unavailable')
      next = now() + 2000 * 2 ** i
    }
  }
  const fixture = compare(rows)
  fixture.manifest.requests = attempts
  fixture.manifest.capturedAt = new Date().toISOString()
  return fixture
}
