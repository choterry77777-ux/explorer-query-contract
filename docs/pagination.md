# Cursor contract

A cursor marks the last candidate that the reader can safely pass. On a normal page this is the last returned key. A selective filter can also consume nonmatching candidates. A client follows `pageInfo.nextCursor` until it is null, including when `nodes` is empty. `first` is mandatory on every call and may change between pages.

## Orders and read boundary

| Collection | Total order | Frozen context |
| --- | --- | --- |
| `blocks` | `number DESC` | First page’s finalized height H |
| `transactions` | `block_number DESC, extrinsic_index DESC` | H |
| `balanceEvents` and `assetEvents` | `block_number DESC, id DESC` | H and index generation |
| `assets` | `asset_id ASC` | Current committed state revision |
| `assetBalances` for a fixed account | `asset_id ASC` | Current committed state revision |

The block number, composite extrinsic primary key, event primary keys and asset primary keys supply unique positions. Multiple events in a block share its timestamp. Event order by ID matches the specified descending index even if IDs have gaps. Comparisons use integer order throughout.

After admission, check out one client. Start a read-only PostgreSQL 16 [repeatable read transaction](https://www.postgresql.org/docs/16/transaction-iso.html). Read the state row once, then validate every cursor against this snapshot before running the data reads. The index publisher commits the complete finalized prefix and its state row atomically. The server does not retain a transaction or pool client between HTTP requests.

### Immutable history

1. On page one take H from `chain_state.finalized_number`. Retain H even if a lower explicit range end was supplied. The interval is `[fromBlock or 0, min(toBlock or H, H)]`, where an explicit zero is meaningful. For an empty interval, stop immediately.
2. On subsequent pages use the original H as `asOfBlock`. The published index may be ahead. A replica behind H returns `INDEX_BEHIND` and the same token can be retried. Never silently lower H. The operation’s `indexStatus` still reports the current snapshot.
3. Use the strict upper key from the cursor for descending pages. The initial upper key uses `hi + 1` in bigint arithmetic. Bound the low end inclusively on every call. Do not recompute the upper bound from a new tip.
4. A token remains valid across normal index advances. No wall-clock expiry applies to finalized history. Keep historical verification keys while supporting those cursors. Mark an explicit index generation change on destructive repair or reindexing that can renumber IDs. A cursor from that prior generation requires a restart.

Each next search is a strict suffix of the original total order. New blocks are above its frozen ceiling. Every discarded candidate has already been tested against the same filters. The resulting traversal visits each matching key exactly once. Replaying the same request can of course return the same page.

### Mutable catalogue and balances

The tables retain only the latest state. A catalogued asset may change, or a balance row may appear or disappear below the reader’s position. Reusing an old key against a later version would silently mix values from different times.

The first page binds the full revision `(finalized_number, finalized_hash or null, updated_at with microseconds)`. Each continuation compares that tuple for equality in the new transaction. A mismatch returns `STALE_CURSOR`, no partial data, and an instruction to restart the list without `after`. Discard accumulated pages from the old traversal. The key comparison is strictly `asset_id > last_id` with the same account filter if present. A different row order cannot fix an old revision.

This is a conservative freshness rule. Even a block with no asset changes can expire the traversal. Use larger pages and fetch them consecutively. A large export that must survive tip changes would need versioned balances or a bounded materialized snapshot. Neither is present in this DDL. A service cache must recheck the current revision before serving any mutable page.

**Publisher prerequisite and issuer exception.** The [index owner confirmed](https://github.com/PavelMuntyan/mfcoin-2/issues/10#issuecomment-8203220568) one atomic writer per block, including assets and state. The writer may also populate a missing `assets.issuer` at startup without publishing a new revision. This annotation can therefore differ between requests at the same revision. It has no effect on asset membership, sort order, holdings or filters. The server always rereads the catalogue, point asset and holdings. Each answer sees its own snapshot. A consumer needing an identical issuer observation must read it in that same operation. The schema offers no historical issuer store.

Any other change to holdings or catalogue membership requires a new state revision in the same transaction. The DDL alone cannot enforce this. Operators must preserve this invariant or stop the reader before changing those records. `assets.updated_block` alone cannot attest to changes in `asset_accounts`. The server compares full UTC state timestamps with microseconds even when the public `Instant` displays only milliseconds.

## Taking a page

Let F be `first`. For a direct ordered seek take L = F. For a combination with a residual filter in the [access matrix](sql.md) take L = 256. The probe asks for L + 1 raw keys. Inspect the first L at most. The extra key is evidence of remaining work and never advances the cursor.

- For an account, obtain at most L + 1 keys on each of the sender and recipient streams. Combine with `UNION` over `(block_number, id, hit)` and apply the same order and outer L + 1 limit. Both copies of a self-transfer have the same ID and the same residual result. They collapse to one. An item beyond the first L + 1 of either stream cannot be in the global first L + 1 distinct keys because that stream alone has L + 1 distinct predecessors.
- Visit the merged candidates in order. Keep a key when its `hit` flag is true. Stop immediately after the Fth match, after L inspected candidates, or at exhaustion, whichever comes first. Load payloads only for retained keys and preserve their order.
- Let K be the number inspected. `hasMore` means the bounded probe returned more than K rows. `scanLimited` equals `hasMore && K == L && matches < F`. Set `nextCursor` to the Kth inspected position only when `hasMore` is true. A nonterminal page always consumes at least one candidate. A false `scanLimited` never overrides a non-null cursor.
- A page can be full and final. It can be empty and nonterminal when all 256 tested keys missed. With residual filters, `hasMore` means unexamined candidates remain. No unbounded search is used to promise another match. For a direct seek the lookahead is an actual match.

**Worked trace.** Request two native events. The candidate keys are `(2047, C)`, `(2047, B)` and `(2047, A)` in descending order where C > B > A. B is a self-transfer. Return C and B once. After block 2048 arrives, continue strictly below B with H = 2047. A is the first row of the next page. In the separate sparse test, 256 misses yield a cursor. The next 44 candidates contain the only match. Both cases run in [the PostgreSQL check](../checks/postgres.mjs).

## Token format and validation

The [server](../server/cursor.mjs) uses a versioned, authenticated envelope `v1.kid.payload.tag`. The payload is unpadded base64url of a canonical UTF-8 JSON tuple with fixed slots. Use the Node crypto library’s HMAC-SHA-256 over the ASCII version, key identifier and encoded payload separated by dots. Verify the complete fixed-size tag with `timingSafeEqual`. Keep the bounded verification key ring outside the repository. The fixed-order tuple holds a SHA-256 digest of normalized filters to bound token size. This is an integrity mechanism. Treat the cursor as opaque, with no promise of confidentiality.

| Slot | Purpose |
| --- | --- |
| Contract and order version | Prevent reuse under a different traversal rule |
| Genesis and generation | Prevent crossing a network or rebuilt index |
| Root name and digest of the ordered filter tuple | Exact root, normalized hex account, other equality values, explicit inclusive range ends or null |
| H and revision | Original height for history, full revision for mutable data |
| Position | Block number, a two-part key, or asset ID. Positive bigint event IDs use canonical decimal strings. Other positions fit the GraphQL Int domain. |

Before database access enforce a 1,024-byte cap per token, four components, bounded known key ID, strict base64url and expected tag length. Authenticate before interpreting payload fields. Reject unknown versions, noncanonical forms, wrong tuple sizes, out-of-domain positions, wrong deployment, and mismatched root or normalized filters. Reject a history position outside the original interval. Ignore alias, selection, `first` and `after` when deriving filter identity. Absence and null have the same meaning. Canonical hex and its matching address have the same meaning. An explicit range end stays bound even when it was initially above H.

Return `INVALID_CURSOR` for malformed or mismatched tokens without echoing them. After snapshot acquisition, check the real genesis, generation, availability and mutable revision. On a generation change or stale revision, return `STALE_CURSOR`. A database error rolls back the operation. A retry with a valid history token has no side effects.
