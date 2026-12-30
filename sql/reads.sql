-- Reference SELECTs against the published names. All data arguments are bound.
-- See docs/sql.md for trusted limits, projections and handling of lookahead rows.

PREPARE read_state(smallint) AS
SELECT chain_name, genesis_hash, finalized_number, finalized_hash, updated_at,
       updated_at::text AS revision
FROM explorer.chain_state WHERE id = $1;

PREPARE block_number(integer) AS
SELECT number, hash, parent_hash, state_root, extrinsics_root,
       timestamp, extrinsics_count, events_count, indexed_at
FROM explorer.blocks WHERE number = $1;

PREPARE block_hash(text) AS
SELECT number, hash, parent_hash, state_root, extrinsics_root,
       timestamp, extrinsics_count, events_count, indexed_at
FROM explorer.blocks WHERE hash = $1;

PREPARE transaction_hash(text, integer, integer) AS
SELECT t.block_number, t.block_hash, t.extrinsic_index, t.hash, t.signer,
       t.nonce::text AS nonce, t.section, t.method,
       CASE WHEN $2 IS NOT NULL AND octet_length(t.args::text) <= $2
            THEN t.args::text END AS args,
       t.success, left(t.error, $3) AS error,
       t.fee::text AS fee, t.tip::text AS tip, t.timestamp,
       CASE WHEN $2 IS NOT NULL THEN octet_length(t.args::text) > $2
            ELSE FALSE END AS args_too_large
FROM explorer.extrinsics AS t WHERE t.hash = $1;

PREPARE asset_one(integer, integer) AS
SELECT asset_id, left(name, $2) AS name, left(symbol, $2) AS symbol, decimals,
       owner, admin, freezer, supply::text AS supply, min_balance::text AS min_balance,
       is_sufficient, destroyed, updated_block, left(website, $2) AS website,
       left(x_handle, $2) AS x_handle, left(issuer, $2) AS issuer
FROM explorer.assets WHERE asset_id = $1;

PREPARE list_blocks(integer, bigint, integer) AS
SELECT number, hash, parent_hash, state_root, extrinsics_root,
       timestamp, extrinsics_count, events_count, indexed_at
FROM explorer.blocks
WHERE number >= $1 AND number < $2
ORDER BY number DESC LIMIT $3;

PREPARE list_assets(bigint, integer, integer) AS
SELECT asset_id, left(name, $3) AS name, left(symbol, $3) AS symbol, decimals,
       owner, admin, freezer, supply::text AS supply, min_balance::text AS min_balance,
       is_sufficient, destroyed, updated_block, left(website, $3) AS website,
       left(x_handle, $3) AS x_handle, left(issuer, $3) AS issuer
FROM explorer.assets
WHERE asset_id > $1
ORDER BY asset_id ASC LIMIT $2;

PREPARE list_holdings(text, bigint, integer) AS
SELECT asset_id, account_id, balance::text AS balance
FROM explorer.asset_accounts
WHERE account_id = $1 AND asset_id > $2
ORDER BY asset_id ASC LIMIT $3;

-- Pass only returned keys, never the lookahead key or nonmatches.
-- The two transaction arrays have identical length and paired indices.
PREPARE load_tx(integer[], integer[], integer, integer) AS
SELECT t.block_number, t.block_hash, t.extrinsic_index, t.hash, t.signer,
       t.nonce::text AS nonce, t.section, t.method,
       CASE WHEN $3 IS NOT NULL AND octet_length(t.args::text) <= $3
            THEN t.args::text END AS args,
       t.success, left(t.error, $4) AS error,
       t.fee::text AS fee, t.tip::text AS tip, t.timestamp,
       CASE WHEN $3 IS NOT NULL THEN octet_length(t.args::text) > $3
            ELSE FALSE END AS args_too_large
FROM unnest($1, $2) WITH ORDINALITY AS k(b, i, ord)
JOIN explorer.extrinsics AS t ON (t.block_number, t.extrinsic_index) = (k.b, k.i)
ORDER BY k.ord;

PREPARE load_mfc(bigint[]) AS
SELECT e.id::text AS id, e.block_number, e.block_hash, e.extrinsic_hash, e.extrinsic_index,
       e.event_index, e.kind, e.from_account, e.to_account, e.amount::text AS amount, e.asset, e.timestamp
FROM unnest($1) WITH ORDINALITY AS k(id, ord)
JOIN explorer.balance_events AS e ON e.id = k.id
ORDER BY k.ord;

PREPARE load_asset(bigint[], integer) AS
SELECT e.id::text AS id, e.block_number, e.block_hash, e.extrinsic_hash, e.extrinsic_index,
       e.event_index, e.kind, e.from_account, e.to_account, e.amount::text AS amount, e.asset_id,
       CASE WHEN $2 IS NOT NULL THEN left(e.details::text, $2) END AS details,
       e.timestamp
FROM unnest($1) WITH ORDINALITY AS k(id, ord)
JOIN explorer.asset_events AS e ON e.id = k.id
ORDER BY k.ord;
