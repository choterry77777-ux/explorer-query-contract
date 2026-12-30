import test from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { once } from 'node:events'
import { httpService } from '../server/http.mjs'
import { configure } from '../server/config.mjs'
import { address, networks } from '../server/network.mjs'
import { database } from '../server/database.mjs'
import { prepare, schema } from '../server/plan.mjs'
import { ReadCache } from '../server/cache.mjs'
import { resolve } from '../server/reads.mjs'
import { sandbox, read } from '../scripts/sandbox.mjs'

const h = (n) => '0x' + n.toString(16).padStart(64, '0')
const tx = (n, i = 0) => h(100000 + 2 * n + i)
const id = (n, i) => (9007199254740993n + BigInt(3 * n + i)).toString()
const acct = '0x' + 'a'.repeat(64)
const addr = address('tmfcx', acct)
const max = '9'.repeat(78)
const exactly = '{"exact": 123456789012345678901234567890}'
const all = (name) => Object.keys(schema.getType(name).getFields()).join(' ')
const code = (want) => (e) => e.code === want
const info = 'pageInfo {asOfBlock nextCursor hasMore scanLimited}'

test('GraphQL through node-postgres against a disposable PostgreSQL 16 index', async (t) => {
  const box = sandbox({ synthetic: true })
  t.after(() => box.close())
  const write = new pg.Client(box.fixture)
  await write.connect()
  t.after(() => write.end())
  const admin = (text, values) => write.query({ text, values })
  const config = configure(box.config)
  const db = database(config)
  t.after(() => db.close())
  await admin('UPDATE explorer.chain_state SET genesis_hash=$1', [config.genesis])
  await db.ready()
  const cache = new ReadCache()
  const seen = []
  const tracked = {
    snapshot(signal, work) {
      return db.snapshot(signal, (run) =>
        work((name, values) => {
          seen.push(name)
          return run(name, values)
        }),
      )
    },
  }
  const query = async (source, variables = {}, pool = tracked, store = cache, settings = config) => {
    seen.length = 0
    const plan = prepare({ query: source, variables }, settings)
    const bytes = await resolve(settings, plan, pool, store, AbortSignal.timeout(2000))
    assert.ok(seen.length <= 9)
    return JSON.parse(bytes).data
  }

  await t.test(
    'A dedicated reader has SELECT and no writes, temporary objects or index ownership',
    async () => {
      const reader = new pg.Client(config.postgres)
      await reader.connect()
      try {
        const r = (
          await reader.query(
            "SELECT current_setting('transaction_read_only') AS ro, " +
              "has_table_privilege('explorer.assets','SELECT') AS ok, " +
              "has_table_privilege('explorer.assets','UPDATE,INSERT,DELETE') AS can_write, " +
              "has_database_privilege(current_database(),'TEMP,CREATE') AS can_create",
          )
        ).rows[0]
        assert.deepEqual(r, { ro: 'on', ok: true, can_write: false, can_create: false })
      } finally {
        await reader.end()
      }
      const adminDb = database({ ...config, postgres: box.fixture })
      try {
        await assert.rejects(adminDb.ready(), code('UNAVAILABLE'))
      } finally {
        await adminDb.close()
      }
      await admin('GRANT UPDATE (issuer) ON explorer.assets TO explorer_reader')
      try {
        await assert.rejects(db.ready(), code('UNAVAILABLE'))
      } finally {
        await admin('REVOKE UPDATE (issuer) ON explorer.assets FROM explorer_reader')
      }
      await db.ready()
    },
  )

  await t.test(
    'Every contract example executes with unchanged price and at most nine reads',
    async () => {
      for (const name of ['exchange', 'block', 'filtered', 'ceiling', 'portfolio', 'token']) {
        const result = await query(read('examples/' + name + '.graphql'))
        assert.ok(Object.keys(result).length > 0)
        assert.equal(seen[0], 'read_state')
      }
      const batch =
        '{' +
        Array.from(
          { length: 4 },
          (_, i) => 't' + i + ':transactions(first:2,fromBlock:' + i + '){nodes{hash}}',
        ).join(' ') +
        '}'
      await query(batch)
      assert.equal(seen.length, 9)
      await query(batch)
      assert.deepEqual(seen, ['read_state'])
      await assert.rejects(query(read('examples/ceiling.graphql'), { headers: 62 }), code('COST_LIMIT'))
      assert.deepEqual(seen, [])
    },
  )

  await t.test(
    'Status, block zero, hash and height selectors, nullable lookups and canonical output',
    async () => {
      const result = await query(
        '{indexStatus{' +
          all('IndexStatus') +
          '} a:block(number:0){' +
          all('Block') +
          '} b:block(hash:"' +
          h(0) +
          '"){' +
          all('Block') +
          '} missing:block(number:3000){number}}',
      )
      assert.deepEqual(result.indexStatus, {
        chainName: 'Design fixture',
        genesisHash: config.genesis,
        finalizedNumber: 2047,
        finalizedHash: h(2047),
        updatedAt: '2026-01-01T03:25:00.123Z',
      })
      assert.deepEqual(result.a, result.b)
      assert.equal(result.a.number, 0)
      assert.equal(result.a.hash, h(0))
      assert.equal(result.a.timestamp, '2026-01-01T00:00:00.000Z')
      assert.equal(result.missing, null)
      const absent = '{transaction(hash:"' + h(300000) + '"){index} asset(assetId:0){name}}'
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(await query(absent), { transaction: null, asset: null })
        assert.deepEqual(seen, ['read_state', 'transaction_hash', 'asset_one'])
      }
      const x = await query('{transaction(hash:"' + tx(5, 1) + '"){' + all('Transaction') + '}}')
      assert.deepEqual(x.transaction, {
        hash: tx(5, 1),
        blockNumber: 5,
        blockHash: h(5),
        index: 1,
        signer: acct,
        signerAddress: addr,
        nonce: '5',
        section: 'balances',
        method: 'transfer',
        args: exactly,
        argsTooLarge: false,
        success: true,
        error: null,
        fee: max,
        tip: null,
        timestamp: null,
      })
    },
  )

  await t.test('All 20 filter plans agree with independent keys across adjacent pages', async () => {
    const expected = { transactions: [], balanceEvents: [], assetEvents: [] }
    for (let n = 18; n >= 8; n--) {
      for (const i of [1, 0])
        expected.transactions.push({
          blockNumber: n,
          index: i,
          signer: i ? acct : null,
          section: i ? 'balances' : 'timestamp',
          method: !i ? 'set' : n % 5 === 0 ? 'transfer' : 'deposit',
        })
      for (const i of [2, 1, 0]) {
        const row = {
          id: id(n, i),
          blockNumber: n,
          kind: i === 2 ? 'deposit' : 'transfer',
          fromAccount: i === 2 ? null : acct,
          toAccount: i === 0 ? '0x' + 'b'.repeat(64) : acct,
        }
        expected.balanceEvents.push(row)
        expected.assetEvents.push({ ...row, assetId: n % 7 === 0 ? 9 : 7 })
      }
    }
    const probes = new Set()
    for (const [root, opts] of Object.entries({
      transactions: { signer: acct, section: 'balances', method: 'transfer' },
      balanceEvents: { account: acct, kind: 'transfer' },
      assetEvents: { account: acct, assetId: 7, kind: 'transfer' },
    })) {
      const keys = Object.keys(opts)
      const fields = Object.keys(expected[root][0]).join(' ')
      for (let mask = 0; mask < 2 ** keys.length; mask++) {
        const chosen = keys.filter((k, i) => mask & (1 << i))
        const filters = chosen.map((k) => k + ':' + JSON.stringify(opts[k])).join(' ')
        const wanted = expected[root].filter((r) =>
          chosen.every((k) =>
            k === 'account' ? r.fromAccount === acct || r.toAccount === acct : r[k] === opts[k],
          ),
        )
        const actual = []
        let after = null
        do {
          const q =
            'query P($c:Cursor){' +
            root +
            '(after:$c first:7 fromBlock:8 toBlock:18 ' +
            filters +
            '){nodes{' +
            fields +
            '}' +
            info +
            '}}'
          const page = (await query(q, { c: after }, tracked, new ReadCache(0)))[root]
          probes.add(seen[1])
          assert.equal(page.pageInfo.asOfBlock, 2047)
          assert.equal(page.pageInfo.scanLimited, false)
          assert.equal(page.pageInfo.hasMore, !!page.pageInfo.nextCursor)
          assert.ok(page.nodes.length <= 7)
          actual.push(...page.nodes)
          after = page.pageInfo.nextCursor
          assert.ok(actual.length <= wanted.length && (!after || page.nodes.length > 0))
        } while (after)
        assert.deepEqual(actual, wanted, root + ' mask ' + mask)
      }
    }
    assert.equal(probes.size, 20)
    assert.ok([...probes].every((q) => q.startsWith('probe_')))
  })

  await t.test(
    'Self-transfers, nullable token parameters, sparse windows and 78-digit balances',
    async () => {
      const q =
        'query Event($who:AccountInput!,$c:Cursor){assetEvents(first:2,toBlock:99,after:$c,account:$who,kind:"rare",assetId:7){nodes{' +
        all('AssetEvent') +
        '}' +
        info +
        '}}'
      const first = (await query(q, { who: acct })).assetEvents
      assert.deepEqual(first.nodes, [])
      assert.equal(first.pageInfo.scanLimited, true)
      assert.equal(first.pageInfo.hasMore, true)
      assert.deepEqual(seen, ['read_state', 'probe_asset_account_asset_id_kind'])
      const next = (await query(q, { who: addr, c: first.pageInfo.nextCursor })).assetEvents
      assert.equal(next.pageInfo.nextCursor, null)
      assert.equal(next.nodes.length, 1)
      const [row] = next.nodes
      assert.deepEqual(
        [
          row.id,
          row.fromAccount,
          row.toAccount,
          row.fromAddress,
          row.toAddress,
          row.amount,
          row.details,
        ],
        [id(1, 1), acct, acct, addr, addr, null, null],
      )
      const r = await query(
        '{balanceEvents(first:3,fromBlock:2047,account:"' +
          addr +
          '"){nodes{' +
          all('BalanceEvent') +
          '}' +
          info +
          '} ' +
          'assets(first:3){nodes{' +
          all('Asset') +
          '}' +
          info +
          '} ' +
          'assetBalances(first:5,account:"' +
          acct +
          '"){nodes{' +
          all('AssetBalance') +
          '}' +
          info +
          '} ' +
          'assetEvents(first:1,assetId:7){nodes{details}}}',
      )
      assert.deepEqual(
        r.balanceEvents.nodes.map((n) => n.id),
        [id(2047, 2), id(2047, 1), id(2047, 0)],
      )
      assert.equal(r.balanceEvents.pageInfo.hasMore, false)
      assert.ok(r.balanceEvents.nodes.every((n) => n.amount === max))
      assert.equal(r.balanceEvents.nodes[0].fromAddress, null)
      assert.equal(r.assetEvents.nodes[0].details, '{"units": "999"}')
      assert.deepEqual(
        r.assets.nodes.map((x) => x.assetId),
        [7, 9, 11],
      )
      assert.equal(r.assets.nodes[2].destroyed, true)
      assert.equal(r.assets.nodes[0].ownerAddress, addr)
      assert.equal(r.assets.nodes[0].supply, max)
      assert.deepEqual(
        r.assetBalances.nodes.map((x) => [x.assetId, x.balance, x.accountAddress]),
        [
          [7, max, addr],
          [9, '0', addr],
        ],
      )
      assert.deepEqual(
        (await query('{assetBalances(first:1,account:"' + h(9) + '"){nodes{assetId}}}')).assetBalances
          .nodes,
        [],
      )
    },
  )

  await t.test('Boundary flag and selected text limits work through both query paths', async () => {
    // Synthetic changes only. Use a fresh store to isolate each independent fixture.
    const fresh = (q) => query(q, {}, tracked, new ReadCache(0))
    await admin(
      "UPDATE explorer.extrinsics SET args=CASE WHEN block_number=14 THEN to_jsonb(repeat('é',8191)) " +
        "WHEN block_number=13 THEN to_jsonb(repeat('é',8191)||'!') ELSE 'null'::jsonb END WHERE block_number BETWEEN 12 AND 14 AND extrinsic_index=0",
    )
    const list =
      '{transactions(first:3,section:"timestamp",fromBlock:12,toBlock:14){nodes{args argsTooLarge hash}}}'
    const r = (await fresh(list)).transactions.nodes
    assert.deepEqual(r, [
      { args: JSON.stringify('é'.repeat(8191)), argsTooLarge: false, hash: tx(14) },
      { args: null, argsTooLarge: true, hash: tx(13) },
      { args: 'null', argsTooLarge: false, hash: tx(12) },
    ])
    for (const row of r) {
      const q = '{transaction(hash:"' + row.hash + '"){args argsTooLarge hash}}'
      assert.deepEqual((await fresh(q)).transaction, row)
      assert.deepEqual((await fresh(q.replace('args argsTooLarge hash', 'argsTooLarge'))).transaction, {
        argsTooLarge: row.argsTooLarge,
      })
    }
    const alias = await fresh(
      '{t:transaction(hash:"' +
        tx(13) +
        '"){overflow:argsTooLarge} t:transaction(hash:"' +
        tx(13) +
        '"){body:args}}',
    )
    assert.deepEqual(alias.t, { overflow: true, body: null })
    await admin(
      "UPDATE explorer.extrinsics SET error=repeat('é',513) WHERE block_number=14 AND extrinsic_index=0",
    )
    await assert.rejects(fresh(list.replace('args argsTooLarge', 'error')), code('RESULT_LIMIT'))
    assert.deepEqual((await fresh(list)).transactions.nodes, r)
    await admin(
      "UPDATE explorer.asset_events SET details=to_jsonb(repeat('x',16384)) WHERE block_number=8 AND event_index=5",
    )
    const event = '{assetEvents(first:1,toBlock:8){nodes{amount details}}}'
    await assert.rejects(fresh(event), code('RESULT_LIMIT'))
    assert.equal((await fresh(event.replace(' details', ''))).assetEvents.nodes[0].amount, max)
  })

  await t.test(
    'Snapshot isolation, fresh issuer without a revision, microsecond invalidation and index advance',
    async () => {
      const list =
        'query Cat($a:Cursor,$b:Cursor){assets(first:1,after:$a){nodes{assetId issuer}' +
        info +
        '}' +
        'assetBalances(account:"' +
        acct +
        '",first:1,after:$b){nodes{balance}' +
        info +
        '}}'
      const begin = await query(list)
      const a = begin.assets.pageInfo.nextCursor,
        b = begin.assetBalances.pageInfo.nextCursor
      assert.ok(a && b)
      assert.equal(begin.assets.nodes[0].issuer, null)
      await admin("UPDATE explorer.assets SET issuer='Issuer' WHERE asset_id IN (7,9)")
      assert.equal((await query(list)).assets.nodes[0].issuer, 'Issuer')
      assert.deepEqual(seen, ['read_state', 'list_assets', 'list_holdings'])
      assert.equal((await query(list, { a, b })).assets.nodes[0].issuer, 'Issuer')
      await admin("UPDATE explorer.chain_state SET updated_at=updated_at+interval '1 microsecond'")
      for (const args of [{ a }, { b }]) {
        await assert.rejects(query(list, args), code('STALE_CURSOR'))
        assert.deepEqual(seen, ['read_state'])
      }
      const history =
        'query H($cursor:Cursor,$size:Int!=2){indexStatus{finalizedNumber} ' +
        'balanceEvents(first:$size,account:"' +
        acct +
        '",after:$cursor){nodes{id}' +
        info +
        '}}'
      const old = await query(history)
      const previous = (await query(list)).assetBalances.pageInfo.nextCursor
      // Commit an entire next block on a separate client between state and payload.
      const interleave = {
        snapshot: (signal, work) =>
          db.snapshot(signal, (run) =>
            work(async (name, values) => {
              const rows = await run(name, values)
              if (name === 'read_state') {
                await admin('BEGIN')
                await admin(
                  'INSERT INTO explorer.blocks (number,hash,parent_hash,state_root,extrinsics_root,extrinsics_count,events_count) ' +
                    'SELECT 2048,$1,hash,state_root,extrinsics_root,0,1 FROM explorer.blocks WHERE number=2047',
                  [h(2048)],
                )
                await admin(
                  'INSERT INTO explorer.balance_events (id,block_number,block_hash,event_index,kind,to_account,amount) ' +
                    "VALUES ($1,2048,$2,0,'deposit',$3,1)",
                  [id(2048, 0), h(2048), acct],
                )
                await admin(
                  'UPDATE explorer.chain_state SET finalized_number=2048, finalized_hash=$1, updated_at=now()',
                  [h(2048)],
                )
                await admin('COMMIT')
              }
              return rows
            }),
          ),
      }
      const during = await query(
        '{block(number:2048){number} indexStatus{finalizedNumber}}',
        {},
        interleave,
      )
      assert.deepEqual(during, { block: null, indexStatus: { finalizedNumber: 2047 } })
      const resumed = await query(history, { cursor: old.balanceEvents.pageInfo.nextCursor, size: 4 })
      assert.equal(resumed.indexStatus.finalizedNumber, 2048)
      assert.equal(resumed.balanceEvents.pageInfo.asOfBlock, 2047)
      assert.deepEqual(
        [...old.balanceEvents.nodes, ...resumed.balanceEvents.nodes].map((e) => e.id),
        [id(2047, 2), id(2047, 1), id(2047, 0), id(2046, 2), id(2046, 1), id(2046, 0)],
      )
      const head = await query(history)
      assert.equal(head.balanceEvents.nodes[0].id, id(2048, 0))
      await assert.rejects(query(list, { b: previous }), code('STALE_CURSOR'))
      const empty = await query('{blocks(first:20,fromBlock:2049){nodes{number}' + info + '}}')
      assert.deepEqual(empty.blocks.nodes, [])
      assert.deepEqual(seen, ['read_state'])
      await admin('UPDATE explorer.chain_state SET finalized_number=2047, finalized_hash=$1', [h(2047)])
      await assert.rejects(
        query(history, { cursor: head.balanceEvents.pageInfo.nextCursor }),
        code('INDEX_BEHIND'),
      )
      assert.deepEqual(seen, ['read_state'])
    },
  )

  await t.test(
    'Lock timeout, canceled operation and next acquisition on a healthy snapshot',
    async () => {
      await admin('BEGIN')
      try {
        await admin('LOCK TABLE explorer.assets IN ACCESS EXCLUSIVE MODE')
        await assert.rejects(
          query('{asset(assetId:7){issuer}}'),
          (e) => e.code === 'TIMEOUT' && e.limit === 100,
        )
        const controller = new AbortController()
        const p = db.snapshot(controller.signal, async (run) => {
          await run('read_state', [1])
          setTimeout(() => controller.abort(), 5)
          await run('asset_one', [7, 1025])
        })
        await assert.rejects(p, code('TIMEOUT'))
      } finally {
        await admin('ROLLBACK')
      }
      assert.equal((await query('{asset(assetId:7){issuer}}')).asset.issuer, 'Issuer')
    },
  )

  await t.test(
    'A real 500 ms statement timeout is logged safely and the next HTTP request works',
    async () => {
      // Only in this disposable cluster. Delay the existing reader SELECT via a
      // temporary policy, without changing production SQL or mocking the driver.
      const single = database({ ...config, poolSize: 1 })
      const logs = []
      const service = httpService(config, single, (line) => logs.push(JSON.parse(line)))
      const request = async () => {
        const res = await fetch('http://127.0.0.1:' + service.address().port + '/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ query: '{indexStatus{chainName}}' }),
          signal: AbortSignal.timeout(4000),
        })
        return { id: res.headers.get('x-request-id'), status: res.status, body: await res.json() }
      }
      try {
        await single.ready()
        service.listen(0, '127.0.0.1')
        await once(service, 'listening')
        await admin(`CREATE POLICY test_delay ON explorer.chain_state FOR SELECT TO explorer_reader
        USING ((SELECT 1 FROM pg_catalog.pg_sleep(1.5)) = 1)`)
        try {
          await admin('ALTER TABLE explorer.chain_state ENABLE ROW LEVEL SECURITY')
          const failed = await request()
          assert.equal(failed.status, 504)
          assert.match(failed.id, /^[0-9a-f-]{36}$/)
          assert.deepEqual(failed.body.errors[0].extensions, {
            code: 'TIMEOUT',
            bound: 'statementMs',
            limit: 500,
            requestId: failed.id,
          })
          assert.doesNotMatch(JSON.stringify(failed.body), /sqlstate|57014|pg_sleep|chain_state/i)
          assert.deepEqual(logs, [{ requestId: failed.id, code: 'TIMEOUT', sqlState: '57014' }])
        } finally {
          await admin('ALTER TABLE explorer.chain_state DISABLE ROW LEVEL SECURITY')
          await admin('DROP POLICY test_delay ON explorer.chain_state')
        }
        const ok = await request()
        assert.equal(ok.status, 200)
        assert.equal(typeof ok.body.data.indexStatus.chainName, 'string')
        assert.equal(logs.length, 1)
        assert.notEqual(ok.id, logs[0].requestId)
      } finally {
        if (service.listening) await new Promise((done) => service.close(done))
        await single.close()
      }
    },
  )

  await t.test('A one-client pool limits queue length and wait duration, then recovers', async () => {
    const small = database({ ...config, poolSize: 1 })
    const held = Promise.withResolvers(),
      unhold = Promise.withResolvers()
    try {
      await small.ready()
      const read = () => small.snapshot(AbortSignal.timeout(2000), (run) => run('read_state', [1]))
      const first = small.snapshot(AbortSignal.timeout(2000), async (run) => {
        const state = await run('read_state', [1])
        held.resolve()
        await unhold.promise
        return state
      })
      try {
        await Promise.race([held.promise, first])
        const waiting = Array.from({ length: 16 }, () =>
          assert.rejects(read(), (e) => e.code === 'TIMEOUT' && e.limit === 200),
        )
        await assert.rejects(read(), (e) => e.code === 'UNAVAILABLE' && e.limit === 16)
        await Promise.all(waiting)
      } finally {
        unhold.resolve()
        await first
      }
      assert.equal((await read())[0].genesis_hash, config.genesis)
    } finally {
      await small.close()
    }
  })

  await t.test(
    'A second genesis fails closed, mainnet uses its own HRP, missing state is explicit',
    async () => {
      await admin('UPDATE explorer.chain_state SET genesis_hash=$1', [networks.mainnet.genesis])
      await assert.rejects(query('{indexStatus{chainName}}'), code('UNAVAILABLE'))
      const main = configure({ ...box.config, NETWORK: 'mainnet' })
      const answer = await query('{asset(assetId:7){ownerAddress}}', {}, tracked, cache, main)
      assert.equal(answer.asset.ownerAddress, address('mfcx', acct))
      await admin('UPDATE explorer.chain_state SET genesis_hash=$1, finalized_number=-1', [
        config.genesis,
      ])
      for (let i = 0; i < 2; i++) {
        assert.deepEqual(await query('{indexStatus{chainName}}'), { indexStatus: null })
        await assert.rejects(
          query('{indexStatus{chainName} block(number:2){hash}}'),
          code('INDEX_NOT_READY'),
        )
        await admin('DELETE FROM explorer.chain_state')
      }
    },
  )
})
