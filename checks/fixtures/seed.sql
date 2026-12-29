-- Local, synthetic data. All hashes and accounts here are dummy strings.
-- The saved public REST projections are tested separately.
CREATE ROLE specimen_reader LOGIN;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT ON DATABASE postgres TO specimen_reader;
GRANT USAGE ON SCHEMA explorer TO specimen_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA explorer TO specimen_reader;
ALTER ROLE specimen_reader SET default_transaction_read_only = on;
ALTER ROLE specimen_reader SET search_path = pg_catalog;
ALTER ROLE specimen_reader SET statement_timeout = '500ms';
ALTER ROLE specimen_reader SET timezone = 'UTC';

INSERT INTO explorer.blocks
  (number, hash, parent_hash, state_root, extrinsics_root, timestamp, extrinsics_count, events_count)
SELECT n, '0x'||lpad(to_hex(n),64,'0'), '0x'||lpad(to_hex(greatest(0,n-1)),64,'0'),
       '0x'||repeat('3',64), '0x'||repeat('4',64),
       '2026-01-01 00:00+00'::timestamptz + n * interval '6 seconds', 2, 6
FROM generate_series(0,2047) AS g(n);

INSERT INTO explorer.chain_state
  (id, genesis_hash, chain_name, finalized_number, finalized_hash, updated_at)
SELECT 1, '0x'||repeat('0',64), 'Design fixture', number, hash, '2026-01-01 03:25:00.123456+00'
FROM explorer.blocks WHERE number=2047;

INSERT INTO explorer.extrinsics
  (block_number, block_hash, extrinsic_index, hash, signer, nonce, section, method, args, success, fee, tip)
SELECT number, hash, i, '0x'||lpad(to_hex(100000+2*number+i),64,'0'),
       CASE WHEN i=1 THEN '0x'||repeat('a',64) END,
       CASE WHEN i=1 THEN number END,
       CASE WHEN i=0 THEN 'timestamp' ELSE 'balances' END,
       CASE WHEN i=0 THEN 'set' WHEN number%5=0 THEN 'transfer' ELSE 'deposit' END,
       '{"exact":123456789012345678901234567890}'::jsonb, true,
       CASE WHEN i=1 THEN repeat('9',78)::numeric END, NULL
FROM explorer.blocks CROSS JOIN generate_series(0,1) AS t(i);

INSERT INTO explorer.balance_events
  (id, block_number, block_hash, event_index, kind, from_account, to_account, amount, timestamp)
SELECT 9007199254740993::bigint + number*3+i, number, hash, i,
       CASE WHEN number=1 AND i=1 THEN 'rare' WHEN i=2 THEN 'deposit' ELSE 'transfer' END,
       CASE WHEN i<>2 THEN '0x'||repeat('a',64) END,
       CASE WHEN i<>0 THEN '0x'||repeat('a',64) ELSE '0x'||repeat('b',64) END,
       repeat('9',78)::numeric, timestamp
FROM explorer.blocks CROSS JOIN generate_series(0,2) AS t(i);

INSERT INTO explorer.asset_events
  (id, block_number, block_hash, event_index, asset_id, kind, from_account, to_account, amount, details, timestamp)
SELECT id, block_number, block_hash, event_index+3, CASE WHEN block_number%7=0 THEN 9 ELSE 7 END,
       kind, from_account, to_account, CASE WHEN event_index<>1 THEN amount END,
       CASE WHEN event_index=2 THEN '{"units":"999"}'::jsonb END, timestamp
FROM explorer.balance_events;

INSERT INTO explorer.assets
  (asset_id, name, symbol, decimals, owner, admin, freezer, supply, min_balance, is_sufficient, destroyed, updated_block)
SELECT i, 'Test asset '||i, 'A'||i, i, '0x'||repeat('a',64), '0x'||repeat('b',64),
       '0x'||repeat('c',64), repeat('9',78)::numeric, 1, true, i=11, 2047
FROM unnest(ARRAY[7,9,11]) AS g(i);
INSERT INTO explorer.asset_accounts
SELECT i,'0x'||repeat('a',64),CASE WHEN i=7 THEN repeat('9',78)::numeric ELSE 0 END
FROM unnest(ARRAY[7,9]) AS g(i);
ANALYZE;
