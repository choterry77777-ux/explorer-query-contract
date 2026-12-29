-- Proposed access paths. For review and disposable PG16 checks only.
-- A database owner would create these before enabling the corresponding
-- filter. Never run DDL from a public endpoint or grant it this ability.
-- All equality columns precede the two-part history order.

CREATE INDEX gql_tx_signer ON explorer.extrinsics (signer, block_number DESC, extrinsic_index DESC);
CREATE INDEX gql_tx_section ON explorer.extrinsics (section, block_number DESC, extrinsic_index DESC);
CREATE INDEX gql_tx_method ON explorer.extrinsics (method, block_number DESC, extrinsic_index DESC);
CREATE INDEX gql_tx_call ON explorer.extrinsics (section, method, block_number DESC, extrinsic_index DESC);

CREATE INDEX gql_mfc_from ON explorer.balance_events (from_account, block_number DESC, id DESC);
CREATE INDEX gql_mfc_to ON explorer.balance_events (to_account, block_number DESC, id DESC);
CREATE INDEX gql_mfc_kind ON explorer.balance_events (kind, block_number DESC, id DESC);

CREATE INDEX gql_asset_from ON explorer.asset_events (from_account, block_number DESC, id DESC);
CREATE INDEX gql_asset_to ON explorer.asset_events (to_account, block_number DESC, id DESC);
CREATE INDEX gql_asset_kind ON explorer.asset_events (kind, block_number DESC, id DESC);
CREATE INDEX gql_asset_id ON explorer.asset_events (asset_id, block_number DESC, id DESC);
CREATE INDEX gql_asset_id_kind ON explorer.asset_events (asset_id, kind, block_number DESC, id DESC);
