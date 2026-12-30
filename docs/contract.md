# Reading the index

[Query schema](../schema.graphql) · [Pagination](pagination.md) · [Limits](limits.md) · [Database](sql.md) · [REST comparison](rest.md)

One deployment serves one configured genesis. A consumer checks `indexStatus.genesisHash` before interpreting the results. Every successful operation sees a single snapshot of the finalized index. No field reads a node or makes a second HTTP request.

## The four primary lookups

| User question | Starting point | Check |
| --- | --- | --- |
| Did this transfer execute? | `transaction(hash:)` | Compare the hash, finalized block, `index`, `success` and optional error. An included extrinsic can fail. |
| What reached this account? | `balanceEvents(account:, first:)` | Match both account directions. Reconcile native value by event identity. Include events with no associated extrinsic. |
| What changed for this token? | `assetEvents(assetId:, first:)` | Keep `kind`, nullable `amount` and the event identity. Query `asset(assetId:)` for current metadata. |
| How fresh is this answer? | `indexStatus` | Use the indexed height and time. The node may have reached a later block. |

The [exchange](../examples/exchange.graphql) and [token](../examples/token.graphql) documents cover these four cases. Each includes the index status in the same operation. The other roots are `block`, `blocks`, `transactions`, `assets` and `assetBalances`. To view the extrinsics in one block, set both range ends to that number. This keeps related collections independently pageable. No field fans out into per-row database lookups.

## Inputs

| Argument | Accepted values |
| --- | --- |
| Block selector | Exactly one of `number` or `hash` must have a non-null value. Check this after variable and default coercion. |
| Block numbers and asset IDs | GraphQL `Int` in 0…2,147,483,647, matching the non-negative domain of this index. Block zero and asset zero are valid. |
| `fromBlock` and `toBlock` | Inclusive. Default lower bound 0. Upper bound capped at the first page’s indexed height. Reject an explicitly inverted interval. A well-formed interval wholly above the anchor yields an empty page. |
| `hash` | `0x` plus 64 lowercase hex digits. No whitespace, byte reversal or abbreviated identifiers. |
| `section`, `method`, `kind` | Case-sensitive exact text, 1…128 UTF-8 bytes. Reject NUL and control characters. Preserve spelling. Filters combine by conjunction. An unknown but valid value can give no matches. |
| `account` and `signer` | One network-checked address or a canonical hex account as described below. |
| `first` and `after` | A mandatory integer in 1…100 and an optional cursor. See [page traversal](pagination.md). |

For optional filters, omission and explicit null both mean absent. Validate variables and literals identically. No caller-controlled SQL identifiers, sorting expressions, offsets, arbitrary paths into JSON or pattern syntax are exposed.

A point lookup miss returns null without an error. A present row with an absent optional field returns that field as null. `assetBalances` lists the indexed rows including zero balances. A missing holding produces no row. Include destroyed assets with `destroyed: true` when their catalogue row exists. Since the published DDL has no foreign key from asset events or holdings to assets, preserve these records even if metadata is unavailable.

An empty `chain_state` gives null for `indexStatus` alone. An operation requiring data before an indexed tip exists fails as `INDEX_NOT_READY`. If a row has `finalized_number < 0`, treat it as uninitialized. A wrong genesis always fails closed. An empty initialized catalogue yields an empty page with a terminal cursor.

## Values and field mapping

Names follow the supplied columns in lower camel case. `extrinsic_index` on an extrinsic is `Transaction.index`. On events it remains `extrinsicIndex`. The state row supplies `indexStatus`. Address fields are derived from their corresponding account columns. The only source of chain data is the seven published tables.

- `IntegerString` is a JSON string of decimal digits with an optional leading minus sign. Use `0` for zero, no leading zeros, no plus, exponent or separators. Up to 78 digits exclude the sign. Select `numeric(78,0)` as text. Keep `null` distinct from `"0"` throughout. Render MFC using 12 decimals only in the consumer. Each community asset has its own decimals. The current catalogue cannot establish historical decimals at an earlier block.
- `id` on events is the index-local `bigserial` serialized as a decimal string. Use `(genesisHash, event family, blockHash, eventIndex)` for durable reconciliation across index rebuilds. Neither a JavaScript number nor a GraphQL Int can carry every event ID.
- `Instant` is UTC, with exactly three fractional digits for interoperability with Explorer. Truncate to milliseconds on output. Preserve the full database precision internally for page validity.
- At exactly 16,384 UTF-8 bytes the transaction includes `args` and `argsTooLarge` is false. Above that, the transaction stays in the result with `args: null` and `argsTooLarge: true`. The flag works by itself. This applies equally to point queries and lists.
- `args` and `details` are bounded JSON text. Read `jsonb::text` directly so large nested numbers survive. Keep a JSON literal null as the string `"null"` and SQL NULL as null. Compare parsed JSON by value with a lossless parser for numbers. Key order, white space and source formatting can differ. A formatted string such as the `now` in the saved timestamp call remains a string. These are scalar documents, with no nested GraphQL collection or traversal.
- `assetEvents(account:)` returns MFC20 events with that account on either side (`from` or `to`). A self-transfer appears once. Explorer REST `accounts/{address}/asset-activity` also includes events from transactions the account signed. For example, if an account signed a `metadataSet` transaction and its address appears on neither side of that event, the event can appear in REST and is absent from this GraphQL account filter. Compare the two results only after filtering for matching endpoints. For signer history, query `transactions(signer:)` separately.
- The contract exposes the index projection. For example, reserved REST hybrid flags, node peers and a current native balance cannot be inferred from these columns. Native balance activity shows individual events. Use the indexed update timestamp to measure freshness.

## Account conversion

Configure the network from the operator’s independently pinned genesis hash and HRP. Check the pair against `chain_state` before serving. Main Net uses `mfcx` and Testnet 2 uses `tmfcx`. A hex AccountId is network-neutral and uses the deployment context. Return canonical hex and the matching address, or both null when the source is nullable and absent.

Follow the project’s [version 0 address specification](https://github.com/PavelMuntyan/mfcoin-2/tree/19625bfe808f9c93d7e02cc759d0e0211283de07/packages/address). Require lowercase ASCII and the expected total length, 64 or 65 respectively. Use the Bech32m variant. Check the exact HRP, canonical padding, 33 decoded bytes and zero version byte. The remaining 32 bytes are the AccountId. Re-encode and compare exactly. Reject mixed case, all uppercase, SS58, wrong network and unsupported versions. Validate the prefix independently of checksum validation. No private material is involved. [Six public vectors](../checks/fixtures/address-v0.json) cover both networks.

## Library choices

| Component | Choice | Reason |
| --- | --- | --- |
| Language and schema | Node.js 22 and GraphQL.js 17.2.0 | Standard SDL parser, validation, variable coercion and source locations. The same library validates the six examples offline. |
| Address format | `bech32` 2.0.0, `bech32m` export | A small implementation with strict bit conversion. The project’s reference package is private. The surrounding length, case, version and HRP rules remain explicit. |
| PostgreSQL 16 | `pg` 8.23.1 | Parameterized queries, cancellation controls and a bounded pool. Use one checked-out client per snapshot. Text projections preserve precise numbers and JSON. |
| Request handling | Node `http`, `Buffer`, `TextDecoder`, `crypto` and `node:test` | Fixed request budgets, strict UTF-8, standard authenticated cursor facilities and dependency-free tests. No general SQL builder is required. |

The dependencies and integrity data are pinned in [package-lock.json](../package-lock.json). Use the [operator guide](run.md) to connect the service. See the [GraphQL specification](https://spec.graphql.org/September2025/), [node-postgres type handling](https://node-postgres.com/features/types) and [Explorer REST guide](https://mf.life/developers/#api).
