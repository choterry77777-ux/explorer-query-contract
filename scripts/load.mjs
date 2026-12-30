// Import only into the newly created disposable socket. No connection string
// or administrator credentials are accepted by the public server.
import pg from 'pg'

export async function load(box, fixture) {
  const { blocks, events, manifest } = fixture
  const { host, user } = box.fixture
  if (!/^\/tmp\/explorer-local-[A-Za-z0-9]{6}$/.test(host) || user !== 'fixture_owner')
    throw Error('Expected a disposable fixture database')
  const client = new pg.Client({
    ...box.fixture,
    connectionTimeoutMillis: 2000,
    statement_timeout: 3000,
    idle_in_transaction_session_timeout: 5000,
    lock_timeout: 250,
  })
  try {
    await client.connect()
    await client.query('BEGIN')
    await client.query(
      'LOCK TABLE explorer.chain_state, explorer.blocks, explorer.extrinsics, explorer.balance_events, explorer.asset_events, explorer.assets, explorer.asset_accounts IN EXCLUSIVE MODE',
    )
    const empty = await client.query(
      'SELECT 1 FROM explorer.chain_state UNION ALL SELECT 1 FROM explorer.blocks ' +
        'UNION ALL SELECT 1 FROM explorer.extrinsics UNION ALL SELECT 1 FROM explorer.balance_events ' +
        'UNION ALL SELECT 1 FROM explorer.asset_events UNION ALL SELECT 1 FROM explorer.assets ' +
        'UNION ALL SELECT 1 FROM explorer.asset_accounts LIMIT 1',
    )
    if (empty.rowCount) throw Error('The fixture requires an empty database')
    for (const { header: b, tx: t } of blocks) {
      await client.query(
        'INSERT INTO explorer.blocks (number,hash,parent_hash,state_root,extrinsics_root,timestamp,extrinsics_count,events_count) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [
          b.number,
          b.hash,
          b.parentHash,
          b.stateRoot,
          b.extrinsicsRoot,
          b.timestamp,
          b.extrinsicsCount,
          b.eventsCount,
        ],
      )
      await client.query(
        'INSERT INTO explorer.extrinsics (block_number,block_hash,extrinsic_index,hash,signer,nonce,section,method,args,success,error,fee,tip,timestamp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14)',
        [
          t.blockNumber,
          t.blockHash,
          t.index,
          t.hash,
          t.signer,
          t.nonce,
          t.section,
          t.method,
          JSON.stringify(t.args),
          t.success,
          t.error,
          t.fee,
          t.tip,
          t.timestamp,
        ],
      )
    }
    for (const e of events) {
      await client.query(
        'INSERT INTO explorer.balance_events (id,block_number,block_hash,extrinsic_hash,extrinsic_index,event_index,kind,from_account,to_account,amount,asset,timestamp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [
          e.id,
          e.blockNumber,
          e.blockHash,
          e.extrinsicHash,
          e.extrinsicIndex,
          e.eventIndex,
          e.kind,
          e.fromAccount,
          e.toAccount,
          e.amount,
          e.asset,
          e.timestamp,
        ],
      )
    }
    const hi = blocks.at(-1).header
    await client.query(
      'INSERT INTO explorer.chain_state (id,genesis_hash,chain_name,finalized_number,finalized_hash) VALUES ($1,$2,$3,$4,$5)',
      [1, manifest.start.genesisHash, manifest.start.chain, hi.number, hi.hash],
    )
    await client.query('COMMIT')
  } catch (error) {
    if (client.getTransactionStatus() === 'E' || client.getTransactionStatus() === 'T') {
      await client.query('ROLLBACK').catch(() => {})
    }
    throw error
  } finally {
    await client.end()
  }
}
