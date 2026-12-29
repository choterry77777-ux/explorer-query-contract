import { strict as assert } from 'node:assert'
import bech from 'bech32'
import { parse, validate } from 'graphql'
import { file, schema } from './schema.mjs'
import './cost.mjs'
const { bech32m } = bech
const vectors = JSON.parse(file('checks/fixtures/address-v0.json')).valid
assert.equal(vectors.length, 6)
for (const v of vectors) {
  assert.match(v.publicKey, /^0x[0-9a-f]{64}$/)
  assert.ok(['mfcx', 'tmfcx'].includes(v.hrp))
  const payload = Buffer.concat([Buffer.from([0]), Buffer.from(v.publicKey.slice(2), 'hex')])
  const actual = bech32m.encode(v.hrp, bech32m.toWords(payload))
  assert.equal(actual, v.address)
  assert.equal(actual.length, v.hrp === 'tmfcx' ? 65 : 64)
  const { prefix, words } = bech32m.decode(v.address)
  assert.equal(prefix, v.hrp)
  assert.deepEqual(Buffer.from(bech32m.fromWords(words)), payload)
}
console.log('PASS v0 addresses | 6 upstream public vectors, both networks, encode + decode')
const s = JSON.parse(file('checks/fixtures/rest-sample.json'))
assert.equal(s.network, 'Testnet 2')
assert.ok(s.truncation.block100 && s.truncation.block289949)
assert.equal(s.snapshots[1].finalizedNumber - s.snapshots[0].finalizedNumber, 162)
assert.equal(s.equalJsonObservations.transaction.url.split('/').at(-1), s.txByHash.hash)
assert.match(s.genesisHash, /^0x[0-9a-f]{64}$/)
assert.deepEqual(s.txAtBlock, s.txByHash)
assert.equal(s.txByHash.hash.length, 66)
assert.equal(s.txByHash.blockHash, s.blockByNumber.hash)
assert.equal(s.txByHash.blockNumber, s.blockByNumber.number)
assert.equal(s.txByHash.index, 0)
assert.equal(s.txByHash.signer, null)
assert.equal(s.txByHash.fee, null)
assert.equal(s.txByHash.args.now, '1,796,801,584,846')
assert.ok(file('examples/exchange.graphql').includes(s.txByHash.hash))
assert.ok(file('examples/block.graphql').includes(s.blockByNumber.hash))
assert.equal(s.eventsAtBlock.length, 2)
assert.deepEqual(s.eventsAtBlock.toReversed(), s.eventsOnActivity)
for (const e of s.eventsAtBlock) {
  assert.equal(e.blockNumber, s.blockWithDeposits.number)
  assert.equal(e.blockHash, s.blockWithDeposits.hash)
  assert.equal(e.extrinsicIndex, null)
  assert.equal(e.asset, 'MFC')
  assert.equal(typeof e.amount, 'string')
}
assert.equal(
  s.eventsAtBlock.reduce((v, e) => v + BigInt(e.amount), 0n),
  1236681887367n,
)
assert.equal(s.assetCountOnPage, 0)
assert.equal(s.accountAssetSupport, true)
console.log(
  'PASS Saved REST projections | block and transaction agree, 2 deposits reconcile, MFC20 page empty',
)
for (const doc of [
  '{blocks{nodes{hash}}}',
  '{assetBalances(first:1){nodes{balance}}}',
  '{transaction(hash:"a"){args{key}}}',
  '{unknown}',
])
  assert.ok(validate(schema, parse(doc)).length > 0)
console.log(
  'PASS Static rejection | missing page size, missing account, bad scalar selection, unknown field',
)
