import test from 'node:test'
import assert from 'node:assert/strict'
import { address } from '../server/network.mjs'
import { capture, compare } from '../scripts/capture.mjs'
import { load } from '../scripts/load.mjs'
import { read, sandbox } from '../scripts/sandbox.mjs'

// A local projection for testing the loader. Use a public vector in place of
// a live recipient. No external address is required for the offline suite.
function mock() {
  const s = JSON.parse(read('checks/fixtures/rest-sample.json'))
  const recipient = JSON.parse(read('checks/fixtures/address-v0.json')).valid[0].publicKey
  const before = {
    status: 'synced',
    chain: 'MFCoin 2.0 Testnet 2',
    genesisHash: s.genesisHash,
    indexed: s.snapshots[1],
  }
  const a = {
    block: s.blockByNumber,
    truncated: true,
    extrinsics: [{ ...s.txAtBlock, status: 'finalized' }],
  }
  const header = s.blockWithDeposits
  const b = {
    block: header,
    truncated: true,
    extrinsics: [
      {
        ...s.txAtBlock,
        hash: '0x5c9f079091061fdbd162801bfd2be071d69de90ff3349b3d8648526c97c752ba',
        blockNumber: header.number,
        blockHash: header.hash,
        timestamp: header.timestamp,
        args: { now: '1,798,582,959,618' },
        status: 'finalized',
      },
    ],
    balanceEvents: s.eventsAtBlock.map((r) => ({
      ...r,
      fromAccount: null,
      fromAddress: null,
      toAccount: recipient,
      toAddress: address('tmfcx', recipient),
      status: 'finalized',
    })),
  }
  return [
    before,
    a,
    { transaction: { ...s.txByHash, status: 'finalized' } },
    b,
    { assets: [], hasNewer: false, hasOlder: false },
    structuredClone(before),
  ]
}

test('Six sequential fixed-origin reads, with a bounded retry in the shared request budget', async () => {
  let t = 0
  const starts = [],
    rows = mock()
  const fixture = await capture({
    now: () => t,
    sleep: async (ms) => {
      t += ms
    },
    request: async (url, options) => {
      assert.ok(url.startsWith('https://mf.life/api/explorer/'))
      assert.equal(options.redirect, 'error')
      assert.equal(options.method, 'GET')
      starts.push(t)
      if (starts.length === 2) return new Response('', { status: 503 })
      return Response.json(rows.shift())
    },
  })
  assert.ok(starts.every((v, i) => i === 0 || v - starts[i - 1] >= 1000))
  assert.equal(fixture.manifest.requests, 7)
  assert.equal(rows.length, 0)
  assert.equal(fixture.manifest.assignedEventOrdinals.length, 2)
  assert.deepEqual(fixture.manifest.truncated, [100, 289949])
})
test('A rate limit stops the run. Inconsistent networks, calls and event keys never import', async () => {
  let n = 0
  await assert.rejects(
    capture({
      request: async () => {
        n++
        return new Response(null, { status: 429, headers: { 'retry-after': '120' } })
      },
    }),
    /120 seconds/,
  )
  assert.equal(n, 1)
  for (const edit of [
    (rows) => (rows[5].genesisHash = '0x' + '1'.repeat(64)),
    (rows) => (rows[5].indexed.finalizedHash = '0x' + '0'.repeat(64)),
    (rows) => (rows[3].block.stateRoot = '0x' + '1'.repeat(64)),
    (rows) => (rows[1].extrinsics[0].args = { now: 1796801584846 }),
    (rows) => (rows[2].transaction.success = false),
    (rows) => (rows[3].balanceEvents[0].amount = 856164383561),
    (rows) => (rows[3].balanceEvents[0].toAddress = 'other'),
    (rows) => (rows[3].balanceEvents[0].id = rows[3].balanceEvents[1].id),
  ]) {
    const rows = mock()
    edit(rows)
    assert.throws(() => compare(rows))
  }
})
test('A supplied event index wins. Local ordinals avoid it. Imports are atomic and refuse nonempty state', async (t) => {
  const box = sandbox()
  t.after(() => box.close())
  const rows = mock()
  rows[3].balanceEvents[1].eventIndex = 0
  const fixture = compare(rows)
  assert.deepEqual(
    fixture.events.map((e) => e.eventIndex),
    [1, 0],
  )
  assert.equal(fixture.manifest.assignedEventOrdinals.length, 1)
  const broken = structuredClone(fixture)
  broken.events[1].id = broken.events[0].id
  await assert.rejects(load(box, broken), (e) => e.code === '23505')
  assert.equal(box.owner('SELECT count(*) FROM explorer.blocks'), '0')
  await load(box, fixture)
  assert.equal(box.owner('SELECT finalized_number FROM explorer.chain_state'), '289949')
  assert.equal(box.owner('SELECT sum(amount) FROM explorer.balance_events'), '1236681887367')
  await assert.rejects(load(box, fixture), /empty database/)
  assert.equal(box.owner('SELECT count(*) FROM explorer.blocks'), '2')
})
