-- Owner setup for the disposable, otherwise empty demo cluster only.
CREATE ROLE explorer_reader LOGIN;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE postgres TO explorer_reader;
GRANT USAGE ON SCHEMA explorer TO explorer_reader;
GRANT SELECT ON explorer.chain_state, explorer.blocks, explorer.extrinsics,
  explorer.balance_events, explorer.assets, explorer.asset_events,
  explorer.asset_accounts TO explorer_reader;
ALTER ROLE explorer_reader SET default_transaction_read_only = on;
ALTER ROLE explorer_reader SET search_path = pg_catalog;
ALTER ROLE explorer_reader SET statement_timeout = '500ms';
ALTER ROLE explorer_reader SET lock_timeout = '100ms';
ALTER ROLE explorer_reader SET idle_in_transaction_session_timeout = '2s';
ALTER ROLE explorer_reader SET timezone = 'UTC';
