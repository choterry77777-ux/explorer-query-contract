# Admission and cost

[Executable worksheet](../checks/cost.mjs) · [Query at the limit](../examples/ceiling.graphql) · [Access matrix](sql.md)

For each operation the server puts a hard limit on selected work, even if the index is empty. Cached responses, directives that skip fields, possible row misses and duplicate field merges never buy extra capacity.

## Before checking out a database client

The code in [http](../server/http.mjs), [document](../server/document.mjs) and [plan](../server/plan.mjs) enforces these limits. The server reserves the IP slot before reading the body. It checks literal page sizes, depth and field counts during the bounded pre-pass, and checks effective arguments after standard validation. Each refusal identifies the first failing gate. Cache hits take the same path.

1. Accept one uncompressed UTF-8 JSON object in a POST, with `query`, optional `operationName` and optional `variables`. Refuse arrays, duplicate JSON keys, unsupported keys, non-object variables, additional operations and batching. Stream a maximum of 32 KiB of body and 8 KiB of headers even without a content length. Limit raw JSON nesting to 12, query text to 16 KiB and transport body read time to 5 seconds. Give headers 3 seconds. Use a single request per TCP connection and at most 128 open connections. Operation names may be omitted or null. Supply variables as an object containing only declared scalar variables.
2. Apply a budget per IPv4 address or IPv6 /64 prefix of 60 operations per rolling minute, burst 10 and four in flight. Enforce both local and global concurrency bounds. A token bucket refills at one per second. There are at most 24 active requests and 4,096 peer records per process. Use the socket peer unless a configured trusted reverse proxy supplies the client IP. Compare the proxy's entire address before grouping clients. IPv4-mapped IPv6 addresses use the corresponding IPv4 bucket. A /64 shares all three limits and occupies one record. Keep HTTP work off the database queue.
3. Lex with a 1,024-token budget and cap lexical delimiter nesting at 24 before recursive parsing. Count GraphQL tokens, excluding comments and text inside string values from delimiter counting. Bound the parse with `maxTokens` too. Allow one query, 16 fragment definitions, 32 variables, 16 aliases and 160 syntax selections. Reject mutations, subscriptions, incremental delivery and executable directives other than standard `@skip` and `@include`.
4. Check fragment references and cycles across all definitions. Bound spread nesting at 12. Walk reachable selections with a counter and an explicit stack. Stop before expanding a 161st selection, including spreads and inline fragments. Count every use even if a fragment was already visited elsewhere. Avoid building a copied expansion tree. Refuse `__schema` and `__type` anywhere on the public endpoint. Allow `__typename` as a charged leaf. Publish the SDL separately.
5. Apply standard GraphQL validation, including field merging, type and fragment validity, with a maximum of ten reported errors. Use one operation with matching name if supplied. Coerce variables and defaults, then field arguments. Enforce [domain limits](contract.md), mandatory page sizes, filter and cursor binding, even on conditionally skipped selections. No user-controlled arrays of keys are accepted.
6. Count expanded root occurrences (maximum 4), field occurrences including aliases and repeated fragment fields (80), and field depth (3). A root is depth 1. A page’s `nodes` is depth 2 and `nodes.amount` is depth 3. Fragments do not add field depth. Apply the 2,500-unit ceiling below. There is no per-root reset.

A strictly bounded pre-pass also protects standard validation from excessive syntax. Depth, cost and syntactic errors are resolved before any database query, including `read_state`. A stale state revision is a later consistency check requiring a snapshot.

## Cost in integers

Compute W for every selected leaf according to this complete table. A field’s response alias never changes its weight.

| Leaf | W |
| --- | ---: |
| `Transaction.args` and `Transaction.argsTooLarge` | 24 alone, 25 for one of each |
| Other `JSONText` (`details`) | 24 |
| `Transaction.error` | 8 |
| `Address` or `Cursor` | 3 |
| `IntegerString` | 2 |
| All others, including `__typename` | 1 |

A transaction must account for the JSON document even to report its size flag. Count all expanded occurrences in one root, including aliases, fragments and skipped fields. With A argument fields (`args`) and T flags (`argsTooLarge`), charge `24 × max(A, T) + min(A, T)` per row for the pair of projections. For example, one of each costs 25, two flags alone cost 48 and two flags plus one argument field cost 49. Duplicate roots have separate budgets even when their response names match. A page with only `nodes { argsTooLarge }` costs 2,492 units for 95 rows and 2,518 for 96 rows.

A root `__typename` costs one. Each point lookup, including `indexStatus`, costs 20 plus the sum of its selected leaf weights. A page costs

```text
20 + B × (L + 1) + F + M + F × Wnodes
```

- F is the coerced `first`. B is 2 for a native or asset **event** query with an account filter and 1 otherwise. The single-account holdings table has one stream.
- L is 256 for a signer combined with section or method, a native event account combined with kind, or an asset event account combined with asset ID or kind. All other shapes use L = F. The extra candidate per stream pays for lookahead.
- M charges one per `nodes` occurrence, one per `pageInfo` occurrence, all selected PageInfo leaf weights and any `__typename` at page level. A full `pageInfo` costs 7. With one `nodes` container, M = 8.
- Wnodes sums the leaf weights inside **all** selected `nodes` occurrences. An aliased second selection pays for its own fields again. The standalone F covers per-row bookkeeping, even for a page-info-only request.

Add every root’s price. Arithmetic uses bounded non-negative integers. Check before multiplying and stop at the first complete root that puts the running total over the limit. No configuration value, variable or alias can turn an overflow into a discount.

### Maximum-cost example and boundary cases

The maximum accepted score is reachable. In [ceiling.graphql](../examples/ceiling.graphql) 100 full native events by account cost `20 + 2 × 101 + 100 + 8 + 100 × 19 = 2,230`. The 61 block headers each select number and hash. The page selects only a next cursor alongside its nodes, giving `20 + 62 + 61 + 5 + 61 × 2 = 270`. Total **2,500**. Change `headers` to 62 and the score becomes **2,504**, refused before checkout. A third `indexStatus { updatedAt }` added to the original would cost another 21 and is also refused.

These single-root maxima select every row field once and all four PageInfo fields. They illustrate why page size alone is insufficient. The page-size limit wins wherever the next size is 101.

| Shape | Wnodes | Cost | Largest F | Score | Next size |
| --- | ---: | --- | ---: | ---: | --- |
| Blocks | 9 | 29 + 11F | 100 | 1,129 | Page limit |
| Transactions, direct | 51 | 29 + 53F | 46 | 2,467 | 2,520 |
| Native events by account | 19 | 30 + 22F | 100 | 2,230 | Page limit |
| Asset events by account | 43 | 30 + 46F | 53 | 2,468 | 2,514 |
| Asset events by account, asset and kind | 43 | 542 + 44F | 44 | 2,478 | 2,522 |
| Asset catalogue | 26 | 29 + 28F | 88 | 2,493 | 2,521 |
| Holdings | 7 | 29 + 9F | 100 | 929 | Page limit |

For the other [examples](../examples), the scores are 572 for Exchange, 1,315 for TokenActivity, 774 for Portfolio, 377 for Block100 and 1,453 for Filtered. The worksheet verifies each score, plus repeat uses of a fragment, duplicate fields and aliases. A query with aliases for `nodes { hash }` and `nodes { number }` at F = 2 costs 31 even when they use a shared physical read.

## Work after admission

| Bound | Stage 2 behavior |
| --- | --- |
| Processes and pool | Standalone process. One PostgreSQL pool with up to 8 clients per process, 16 waiters at most, 200 ms acquisition timeout. Limit aggregate connections at deployment. |
| Database time | The connection sets 500 ms statement timeout, 100 ms lock timeout and 2 s idle-in-transaction timeout on the read role. Use a 2 s overall operation deadline including pool wait. Reduce remaining time per statement. Cancel a query on disconnect or deadline. Roll back or discard a failed client. Never return a client with a live transaction. |
| SQL count | One state read, then at most a probe and a single bounded payload fetch for each of four roots. Up to nine SELECTs total. Run serially on the same snapshot. |
| Text and output | 16,384 UTF-8 bytes per JSONText scalar, 1,024 per free-text field including error, 128 for filter labels. For an oversized transaction argument document return null and set `argsTooLarge` without failing its siblings. Reject other oversized selected fields. Cap the serialized response at 1 MiB including escaped JSON and aliases. Check before sending any bytes. A 5 s write timeout protects against slow readers. |
| Cache | Up to 32 MiB per process, 256 KiB per entry, bounded LRU with at most 4,096 entries. Only immutable data keyed by genesis, generation, field set, normalized arguments and frozen upper key. At most 60 s per entry. Read state per request. Never cache failures, mutable pages, unanchored tips or negative lookups. A hit retains its original cost. |

The score controls expected reads and response work. It cannot guarantee a physical tuple-visit count. Empty ranges, stale statistics, TOAST storage or dead tuples can change the plan. The keyset bounds, proposed indexes, timeouts, queue cap and byte cap are independent safeguards.

## Refusals

Use stable public codes such as `REQUEST_TOO_LARGE`, `BATCH_DISABLED`, `DOCUMENT_LIMIT`, `INTROSPECTION_DISABLED`, `INVALID_ARGUMENT`, `PAGE_LIMIT`, `DEPTH_LIMIT`, `ROOT_LIMIT`, `FIELD_LIMIT`, `COST_LIMIT`, `INVALID_CURSOR` and `RATE_LIMIT`. Include the specific bound in `extensions.limit` and a safe numeric observed value when available. Report a bounded request ID. Keep query text, addresses, variables, cursor bytes, database messages, raw SQL, stack traces and environment details out of errors and routine logs.

```json
{"errors":[{"message":"Query cost exceeds 2500 units","extensions":{"code":"COST_LIMIT","limit":2500,"observed":2504}}]}
```

An HTTP refusal may use 400, 413 or 429 as appropriate. After admission, return a sanitized `STALE_CURSOR`, `INDEX_BEHIND`, `RESULT_LIMIT`, `TIMEOUT` or `UNAVAILABLE` error without partial data. A client may reduce the page size or select fewer fields on a result limit. Availability and timeout failures never authorize a new snapshot in the middle of a traversal.
