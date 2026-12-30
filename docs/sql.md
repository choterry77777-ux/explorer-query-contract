# SQL map and operator choices

[Published DDL used for tests](../checks/fixtures/explorer.sql) · [Point, list and detail reads](../sql/reads.sql) · [History probes](../sql/history.sql) · [Proposed indexes](../sql/indexes.sql)

## Plan for the main callers

An exchange can resolve a hash with one unique lookup. Its native event feed merges two ordered account probes. A token project can seek directly to an asset, optionally narrowing its events to one kind. Every operation first reads the singleton state row. A data-bearing operation uses at most two further SELECTs per root and runs them serially within the same read-only snapshot.

The SQL files use PostgreSQL `PREPARE` to show the complete set of parameter types and statements. The same definitions run in psql for plan verification and in the server. At startup the [statement loader](../server/statements.mjs) adds the declared types as casts to the fixed placeholders. At request time it selects a statement from a closed enumeration by root and presence of non-null filters, then sends the corresponding SQL and parameter vector. No SQL is constructed from caller text. No identifiers, fragments of predicates, table names, column names or sort orders come from arguments.

## Direct reads

| Statement | Parameters in order | Existing access path |
| --- | --- | --- |
| `read_state` | singleton key 1 | `chain_state_pkey`. The planner may prefer reading the one row directly. |
| `block_number` | height | `blocks_pkey` |
| `block_hash` | hash | `blocks_hash_key` |
| `transaction_hash` | hash, JSON cap, text cap | `extrinsics_hash_key` |
| `asset_one` | asset ID, text cap | `assets_pkey` |
| `list_blocks` | low, exclusive upper height, F + 1 | `blocks_number_desc` or a backward `blocks_pkey` scan |
| `list_assets` | exclusive lower ID, F + 1, text cap | `assets_pkey` |
| `list_holdings` | account hex, exclusive lower ID, F + 1 | `asset_accounts_account` on account then asset ID |
| `load_tx` | paired block numbers and indices, JSON cap, text cap | `extrinsics_pkey` |
| `load_mfc` | ordered list of native IDs | `balance_events_pkey` |
| `load_asset` | ordered list of asset event IDs, JSON cap | `asset_events_pkey` |

Use bigint `hi + 1` on initial `list_blocks` and the last inspected height thereafter. For ascending asset ID keys, use bigint −2,147,483,649 initially, below the entire SQL integer domain. In both cases take at most F rows and use the extra row only for lookahead. Reject a purported point row above the snapshot height as an index consistency failure. Only initialized finalized snapshots are admissible.

The detail statements consume internal key arrays of length 1…F, never client arrays. Skip this step when no payload is required. Assert that paired arrays have the same length and positions, no key is duplicated, and the returned keys match in order. `WITH ORDINALITY` keeps output in page order independent of physical index order. A missing retained row within the snapshot is an index inconsistency. Keep event IDs as exact decimal strings while binding bigint arrays.

## Twenty history shapes

Every key probe binds four common inputs. `$1` is the inclusive low block, `$2` the exclusive block component, `$3` the exclusive position component and `$4` the candidate limit L + 1. The other parameters start at `$5` in the order printed below. The terms `account` and `signer` mean canonical AccountId hex strings. An asset ID is an integer. Map `assetId` to `asset_id`.

The initial exclusive pair is `(hi + 1, 0)` using bigint parameters. The next pair is the exact last inspected key. Neither limit requires incrementing or decrementing an event ID. The tuple comparison supplies a strict descending bound on both keys. Always apply the independent lower height condition in each arm. The first page and all later pages share the same statement.

| Prepared name | Further bindings | Intended B-tree | L |
| --- | --- | --- | ---: |
| `probe_tx_all` | — | `extrinsics_pkey` | F |
| `probe_tx_signer` | `signer` | `gql_tx_signer` | F |
| `probe_tx_section` | `section` | `gql_tx_section` | F |
| `probe_tx_signer_section` | `signer`, `section` | `gql_tx_signer` | 256 |
| `probe_tx_method` | `method` | `gql_tx_method` | F |
| `probe_tx_signer_method` | `signer`, `method` | `gql_tx_signer` | 256 |
| `probe_tx_section_method` | `section`, `method` | `gql_tx_call` | F |
| `probe_tx_signer_section_method` | `signer`, `section`, `method` | `gql_tx_signer` | 256 |
| `probe_mfc_all` | — | `balance_events_block_desc` | F |
| `probe_mfc_account` | `account` | `gql_mfc_from` + `gql_mfc_to` | F |
| `probe_mfc_kind` | `kind` | `gql_mfc_kind` | F |
| `probe_mfc_account_kind` | `account`, `kind` | `gql_mfc_from` + `gql_mfc_to` | 256 |
| `probe_asset_all` | — | `asset_events_block_desc` | F |
| `probe_asset_account` | `account` | `gql_asset_from` + `gql_asset_to` | F |
| `probe_asset_asset_id` | `asset_id` | `gql_asset_id` | F |
| `probe_asset_account_asset_id` | `account`, `asset_id` | `gql_asset_from` + `gql_asset_to` | 256 |
| `probe_asset_kind` | `kind` | `gql_asset_kind` | F |
| `probe_asset_account_kind` | `account`, `kind` | `gql_asset_from` + `gql_asset_to` | 256 |
| `probe_asset_asset_id_kind` | `asset_id`, `kind` | `gql_asset_id_kind` | F |
| `probe_asset_account_asset_id_kind` | `account`, `asset_id`, `kind` | `gql_asset_from` + `gql_asset_to` | 256 |

Each probe returns the block, a position (`extrinsic_index` for transactions and `id` for events) and a Boolean `hit`. For the seven windowed shapes the residual predicates appear in the SELECT list. This matters for rare or absent matches. The ordered access path can stop after 257 candidates per stream without searching all history for 100 hits. For account filters the two branches each have a limit before `UNION`. The outer merge handles at most 514 rows and produces at most 257. Apply [the stop rule](pagination.md#taking-a-page) to that result.

## Why add twelve paths?

PostgreSQL can [return a B-tree’s rows in index order](https://www.postgresql.org/docs/16/indexes-ordering.html). Put the equality prefix first, then the range and unique tie-breaker together. Existing event account indexes order by ID alone. The DDL provides no guarantee that ID increases with block number, so those paths cannot promise the chosen block order and range. The unique event constraint is useful for identity but has no account prefix.

| Proposed group | Reason |
| --- | --- |
| `gql_tx_signer` | Complete the signer order with descending extrinsic index for a deterministic tie in a busy block. The unfiltered primary key already works backward. |
| `gql_tx_section`, `gql_tx_method`, `gql_tx_call` | Serve either independent selector and the common exact call pair. A section + method prefix cannot provide the right order across all methods of a section alone. |
| `gql_mfc_from`, `gql_mfc_to`, `gql_mfc_kind` | Serve both directions cleanly and bound the independent kind feed. |
| `gql_asset_from`, `gql_asset_to`, `gql_asset_kind` | Provide the corresponding key order for MFC20. The asset events table has no standalone kind path. |
| `gql_asset_id`, `gql_asset_id_kind` | Give the token project a seek for either all its events or one kind. Its existing ID-first suffix cannot guarantee block order. |

Indexes increase storage and ingestion work. The proposal avoids another index for every combination of signer, account and residual flags. It also avoids including wide event payloads in the keys. Before deployment the operator should measure write overhead on representative data, check protocol bounds on the indexed text columns and verify deterministic equality collation and canonical lowercase AccountIds. Each required path must exist before its filter shape is enabled. Apply additions separately through a privileged migration, using concurrent builds where appropriate. No existing indexes are dropped.

## Size and read privileges

In a UTF-8 database `transaction_hash` and `load_tx` bind 16,384 when either `args` or `argsTooLarge` is selected, otherwise NULL. `octet_length` gates the complete JSON string, returning SQL NULL and a true flag on overflow. For asset event details and descriptive text the caps passed into `left` are 16,385 and 1,025 respectively. Use SQL NULL for a JSON cap when its field is not selected. These are character ceilings of one more than the byte limits. The consumer checks UTF-8 byte length on selected fields and refuses an overrun without returning the clipped prefix. Trusted protocol fields (hashes, AccountIds, asset ticker and filter labels) require the documented storage bounds. Cap each response separately. Converting a large JSON value to text still costs database work. The statement deadline and preflight of the source data remain necessary.

The service role can connect, use the schema and SELECT the required tables. Give it no object ownership, write privileges, CREATE or temporary table privilege. Set default read-only transactions, an explicit trusted search path, UTC and stable ISO date formatting. Revoke inherited public privileges where necessary. Hold a single client in `REPEATABLE READ READ ONLY` and always release or discard it. Index creation and fixture loading run on a separate, disposable test owner. The [preflight](../sql/preflight.sql) runs at startup. Its catalogue reads are separate from the 31 data statements.

## What the plan evidence means

The [PostgreSQL check](../checks/postgres.mjs) prepares 31 statements against the base schema with the proposed indexes. It checks all twenty history shapes against an independent sequence of expected keys and filter results. It runs `EXPLAIN` for every parameter set as the reader. On the supplied PG16 fixture the very common test account appears in every event. Default plans use ten of the twelve proposed paths across that workload. Including an absent account brings the observed set to twelve. A separate set of order checks discourages sequential scans, bitmap scans and sorts to verify that every proposed equality prefix can support the required order. Those planner preferences apply only to this diagnostic.

Plans depend on statistics and data distribution. A limit bounds returned candidates, while actual index and heap visits may be higher. The fixture establishes syntax, semantics and index eligibility. Latency distributions, capacity and write overhead require later measurements.
