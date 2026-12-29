-- Full set of history key probes. Parameter order and bounds in docs/sql.md.
-- $1 low, $2 exclusive block, $3 exclusive tie, $4 probe cap, $5+ named filters.
-- Paired arms are limited separately before deduplication.

-- extrinsics_pkey | exact seek
PREPARE probe_tx_all(integer, bigint, bigint, integer) AS
SELECT block_number, extrinsic_index AS pos, TRUE AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_signer | exact seek
PREPARE probe_tx_signer(integer, bigint, bigint, integer, text) AS
SELECT block_number, extrinsic_index AS pos, TRUE AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND signer = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_section | exact seek
PREPARE probe_tx_section(integer, bigint, bigint, integer, text) AS
SELECT block_number, extrinsic_index AS pos, TRUE AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND section = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_signer | 256-candidate window
PREPARE probe_tx_signer_section(integer, bigint, bigint, integer, text, text) AS
SELECT block_number, extrinsic_index AS pos, section = $6 AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND signer = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_method | exact seek
PREPARE probe_tx_method(integer, bigint, bigint, integer, text) AS
SELECT block_number, extrinsic_index AS pos, TRUE AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND method = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_signer | 256-candidate window
PREPARE probe_tx_signer_method(integer, bigint, bigint, integer, text, text) AS
SELECT block_number, extrinsic_index AS pos, method = $6 AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND signer = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_call | exact seek
PREPARE probe_tx_section_method(integer, bigint, bigint, integer, text, text) AS
SELECT block_number, extrinsic_index AS pos, TRUE AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND section = $5
  AND method = $6
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- gql_tx_signer | 256-candidate window
PREPARE probe_tx_signer_section_method(integer, bigint, bigint, integer, text, text, text) AS
SELECT block_number, extrinsic_index AS pos, section = $6 AND method = $7 AS hit
FROM explorer.extrinsics
WHERE block_number >= $1
  AND (block_number, extrinsic_index) < ($2, $3)
  AND signer = $5
ORDER BY block_number DESC, extrinsic_index DESC LIMIT $4;

-- balance_events_block_desc | exact seek
PREPARE probe_mfc_all(integer, bigint, bigint, integer) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_mfc_from + gql_mfc_to | exact seek
PREPARE probe_mfc_account(integer, bigint, bigint, integer, text) AS
(SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;

-- gql_mfc_kind | exact seek
PREPARE probe_mfc_kind(integer, bigint, bigint, integer, text) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND kind = $5
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_mfc_from + gql_mfc_to | 256-candidate window
PREPARE probe_mfc_account_kind(integer, bigint, bigint, integer, text, text) AS
(SELECT block_number, id AS pos, kind = $6 AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, kind = $6 AS hit
FROM explorer.balance_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;

-- asset_events_block_desc | exact seek
PREPARE probe_asset_all(integer, bigint, bigint, integer) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_asset_from + gql_asset_to | exact seek
PREPARE probe_asset_account(integer, bigint, bigint, integer, text) AS
(SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;

-- gql_asset_id | exact seek
PREPARE probe_asset_asset_id(integer, bigint, bigint, integer, integer) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND asset_id = $5
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_asset_from + gql_asset_to | 256-candidate window
PREPARE probe_asset_account_asset_id(integer, bigint, bigint, integer, text, integer) AS
(SELECT block_number, id AS pos, asset_id = $6 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, asset_id = $6 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;

-- gql_asset_kind | exact seek
PREPARE probe_asset_kind(integer, bigint, bigint, integer, text) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND kind = $5
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_asset_from + gql_asset_to | 256-candidate window
PREPARE probe_asset_account_kind(integer, bigint, bigint, integer, text, text) AS
(SELECT block_number, id AS pos, kind = $6 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, kind = $6 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;

-- gql_asset_id_kind | exact seek
PREPARE probe_asset_asset_id_kind(integer, bigint, bigint, integer, integer, text) AS
SELECT block_number, id AS pos, TRUE AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND asset_id = $5
  AND kind = $6
ORDER BY block_number DESC, id DESC LIMIT $4;

-- gql_asset_from + gql_asset_to | 256-candidate window
PREPARE probe_asset_account_asset_id_kind(integer, bigint, bigint, integer, text, integer, text) AS
(SELECT block_number, id AS pos, asset_id = $6 AND kind = $7 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND from_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
UNION
(SELECT block_number, id AS pos, asset_id = $6 AND kind = $7 AS hit
FROM explorer.asset_events
WHERE block_number >= $1
  AND (block_number, id) < ($2, $3)
  AND to_account = $5
ORDER BY block_number DESC, id DESC LIMIT $4)
ORDER BY block_number DESC, pos DESC LIMIT $4;
