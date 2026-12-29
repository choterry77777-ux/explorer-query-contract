-- New finalized data, plus a simultaneous balance and metadata change.
BEGIN;
INSERT INTO explorer.blocks
  (number, hash, parent_hash, state_root, extrinsics_root, extrinsics_count, events_count)
SELECT 2048, '0x'||lpad(to_hex(2048),64,'0'), hash, state_root, extrinsics_root, 0, 1
FROM explorer.blocks WHERE number=2047;
INSERT INTO explorer.balance_events
  (id, block_number, block_hash, event_index, kind, to_account, amount)
SELECT 9007199254740993::bigint+2048*3, number, hash, 0, 'deposit', '0x'||repeat('a',64), 1
FROM explorer.blocks WHERE number=2048;
UPDATE explorer.asset_accounts SET balance=4 WHERE asset_id=9;
UPDATE explorer.assets SET name='Updated', updated_block=2048 WHERE asset_id=9;
UPDATE explorer.chain_state
SET finalized_number=2048, finalized_hash='0x'||lpad(to_hex(2048),64,'0'),
    updated_at=updated_at+interval '6 seconds' WHERE id=1;
COMMIT;
