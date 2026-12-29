-- Published table definitions from PavelMuntyan/mfcoin-2 issue #10.
-- https://github.com/PavelMuntyan/mfcoin-2/issues/10
-- Test database only. The service role runs none of these statements.
CREATE SCHEMA explorer;

CREATE TABLE explorer.chain_state (
  id smallint PRIMARY KEY CHECK (id = 1),
  genesis_hash text NOT NULL,
  chain_name text NOT NULL,
  finalized_number integer NOT NULL,
  finalized_hash text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE explorer.blocks (
  number integer PRIMARY KEY,
  hash text NOT NULL UNIQUE,
  parent_hash text NOT NULL,
  state_root text NOT NULL,
  extrinsics_root text NOT NULL,
  timestamp timestamptz,
  extrinsics_count integer NOT NULL,
  events_count integer NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE explorer.extrinsics (
  block_number integer NOT NULL REFERENCES explorer.blocks(number) ON DELETE CASCADE,
  block_hash text NOT NULL,
  extrinsic_index integer NOT NULL,
  hash text NOT NULL UNIQUE,
  signer text,
  nonce numeric(78, 0),
  section text NOT NULL,
  method text NOT NULL,
  args jsonb NOT NULL,
  success boolean NOT NULL,
  error text,
  fee numeric(78, 0),
  tip numeric(78, 0),
  timestamp timestamptz,
  PRIMARY KEY (block_number, extrinsic_index)
);

CREATE TABLE explorer.balance_events (
  id bigserial PRIMARY KEY,
  block_number integer NOT NULL REFERENCES explorer.blocks(number) ON DELETE CASCADE,
  block_hash text NOT NULL,
  extrinsic_hash text,
  extrinsic_index integer,
  event_index integer NOT NULL,
  kind text NOT NULL,
  from_account text,
  to_account text,
  amount numeric(78, 0) NOT NULL,
  asset text NOT NULL DEFAULT 'MFC',
  timestamp timestamptz,
  UNIQUE (block_hash, event_index)
);

CREATE INDEX blocks_number_desc ON explorer.blocks (number DESC);
CREATE INDEX extrinsics_block_desc ON explorer.extrinsics (block_number DESC, extrinsic_index);
CREATE INDEX extrinsics_signer ON explorer.extrinsics (signer, block_number DESC);
CREATE INDEX balance_events_block_desc ON explorer.balance_events (block_number DESC, id DESC);
CREATE INDEX balance_events_from_account ON explorer.balance_events (from_account, id DESC);
CREATE INDEX balance_events_to_account ON explorer.balance_events (to_account, id DESC);
CREATE INDEX balance_events_extrinsic ON explorer.balance_events (extrinsic_hash);
CREATE INDEX balance_events_kind ON explorer.balance_events (kind, id DESC);

CREATE TABLE explorer.assets (
  asset_id integer PRIMARY KEY,
  name text NOT NULL,
  symbol text NOT NULL,
  decimals smallint NOT NULL,
  owner text NOT NULL,
  admin text NOT NULL,
  freezer text NOT NULL,
  supply numeric(78, 0) NOT NULL,
  min_balance numeric(78, 0) NOT NULL,
  is_sufficient boolean NOT NULL,
  destroyed boolean NOT NULL DEFAULT false,
  updated_block integer NOT NULL,
  website text,
  x_handle text,
  issuer text
);

CREATE TABLE explorer.asset_accounts (
  asset_id integer NOT NULL,
  account_id text NOT NULL,
  balance numeric(78, 0) NOT NULL,
  PRIMARY KEY (asset_id, account_id)
);
CREATE INDEX asset_accounts_account ON explorer.asset_accounts (account_id, asset_id);

CREATE TABLE explorer.asset_events (
  id bigserial PRIMARY KEY,
  block_number integer NOT NULL,
  block_hash text NOT NULL,
  extrinsic_hash text,
  extrinsic_index integer,
  event_index integer NOT NULL,
  asset_id integer NOT NULL,
  kind text NOT NULL,
  from_account text,
  to_account text,
  amount numeric(78, 0),
  details jsonb,
  timestamp timestamptz,
  UNIQUE (block_hash, event_index)
);

CREATE INDEX asset_events_block_desc ON explorer.asset_events (block_number DESC, id DESC);
CREATE INDEX asset_events_asset ON explorer.asset_events (asset_id, id DESC);
CREATE INDEX asset_events_from_account ON explorer.asset_events (from_account, id DESC);
CREATE INDEX asset_events_to_account ON explorer.asset_events (to_account, id DESC);
CREATE INDEX asset_events_extrinsic ON explorer.asset_events (extrinsic_hash);
