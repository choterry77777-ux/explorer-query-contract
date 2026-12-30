import assert from 'node:assert/strict'

const header = 'number hash parentHash stateRoot extrinsicsRoot timestamp extrinsicsCount eventsCount'
const transaction =
  'hash blockNumber blockHash index signer signerAddress nonce section method args argsTooLarge success error fee tip timestamp'
const event =
  'id blockNumber blockHash extrinsicHash extrinsicIndex kind fromAccount fromAddress toAccount toAddress amount asset timestamp'

// Compare only common fields. Local ordinals, indexedAt and import time are
// intentionally not compared with REST. The two deposits may share an account.
export async function compareHttp(post, fixture) {
  const { blocks, events, manifest } = fixture
  for (const b of blocks) {
    const result = await post(
      'query Compare($number:Int!, $hash:Hash!, $tx:Hash!){' +
        'a:block(number:$number){' +
        header +
        '} b:block(hash:$hash){' +
        header +
        '} ' +
        'transaction(hash:$tx){' +
        transaction +
        '} ' +
        'transactions(first:2,fromBlock:$number,toBlock:$number){nodes{' +
        transaction +
        '} pageInfo{hasMore}}}',
      { number: b.header.number, hash: b.header.hash, tx: b.tx.hash },
    )
    assert.deepEqual(result.a, b.header)
    assert.deepEqual(result.b, b.header)
    assert.deepEqual(result.transactions.nodes, [result.transaction])
    assert.equal(result.transactions.pageInfo.hasMore, false)
    assert.equal(result.transaction.argsTooLarge, false)
    const { args, argsTooLarge, ...fields } = result.transaction
    assert.deepEqual({ ...fields, args: JSON.parse(args) }, b.tx)
  }
  console.log(
    'PASS Both number/hash pairs, both timestamp.set calls by hash and range, JSON strings and nulls',
  )
  const status = await post(
    '{indexStatus{chainName genesisHash finalizedNumber finalizedHash updatedAt}}',
  )
  const tip = blocks.at(-1).header
  assert.deepEqual(status.indexStatus, {
    chainName: manifest.start.chain,
    genesisHash: manifest.start.genesisHash,
    finalizedNumber: tip.number,
    finalizedHash: tip.hash,
    updatedAt: status.indexStatus.updatedAt,
  })
  assert.ok(Number.isFinite(Date.parse(status.indexStatus.updatedAt)))
  const sorted = events
    .map(({ localIndex, eventIndex, ...record }) => record)
    .sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? -1 : 1))
  const query =
    'query Deposits($after:Cursor,$account:AccountInput){' +
    'balanceEvents(first:1,account:$account,kind:"deposit",fromBlock:289949,toBlock:289949,after:$after)' +
    '{nodes{' +
    event +
    '}pageInfo{asOfBlock hasMore nextCursor scanLimited}}}'
  let after = null
  for (const [i, row] of sorted.entries()) {
    const { nodes, pageInfo } = (await post(query, { after })).balanceEvents
    assert.deepEqual(nodes, [row])
    assert.equal(pageInfo.asOfBlock, tip.number)
    assert.equal(pageInfo.hasMore, i < sorted.length - 1)
    assert.equal(pageInfo.scanLimited, false)
    after = pageInfo.nextCursor
    assert.equal(Boolean(after), pageInfo.hasMore)
  }
  const ids = new Set(events.map((row) => row.toAccount))
  for (const id of ids) {
    const subset = sorted.filter((r) => r.toAccount === id)
    const addr = subset[0].toAddress
    for (const account of [id, addr]) {
      const page = (await post(query.replace('first:1', 'first:3'), { account })).balanceEvents
      assert.deepEqual(page.nodes, subset)
      assert.equal(page.pageInfo.nextCursor, null)
    }
  }
  assert.equal(
    sorted.reduce((t, e) => t + BigInt(e.amount), 0n),
    1236681887367n,
  )
  console.log(
    'PASS Sparse status, two deposits by cursor, account hex and address, total 1236681887367 base units',
  )
}
