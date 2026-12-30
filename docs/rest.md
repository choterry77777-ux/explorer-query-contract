# Small comparison fixture

Run `npm run verify:rest` after dependency installation for a fresh end-to-end comparison. Use `npm run demo:sample` to keep the same kind of disposable server running. These commands use the public [capture script](../scripts/capture.mjs), [transactional loader](../scripts/load.mjs) and [HTTP comparison](../scripts/compare.mjs). The separate [saved projection](../checks/fixtures/rest-sample.json) anchors offline checks. The loader is scoped to a disposable sample. It cannot synchronize a production index.

The script checks both finalized headers, both timestamp calls and a second representation of the block-100 transaction. It imports the two deposits, compares the GraphQL account filters in both encodings, and prints the two status observations, local ordinals, truncation flags and request count. The catalogue read records visible IDs and pagination flags. MFC20 writes are confined to synthetic tests. The sample refuses a mismatched source, a changed anchor or a nonempty destination. A failed insert rolls back the entire load.

## A reproducible core

Use the public [Explorer GET methods](https://mf.life/developers/#api) on Testnet 2. Pin the chain by genesis `0xfb9eb1e056d815df2090d33f049d1e823430eb7d700cc12eb6949acac470382a`. All paths below are under `https://mf.life/api/explorer/`. Use the published mainnet deployment and its own pinned genesis separately. Never mix chains in a fixture.

| GET | Keep | Purpose |
| --- | --- | --- |
| [status](https://mf.life/api/explorer/status) | `chain`, `genesisHash` and `indexed` | Verify the network and require a synced tip at or above both anchors |
| [blocks/100](https://mf.life/api/explorer/blocks/100) | Header and timestamp call at index zero | Both block selectors, null signer, null fee, JSON strings |
| [transactions/<hash>](https://mf.life/api/explorer/transactions/0x651b32cd6ddee9e5c9806b130aee5ea8ee3ab07feb46bb698e5fb2e586242a9d) | The same extrinsic fetched by the returned hash | Cross-check the independent transaction response |
| [blocks/289949](https://mf.life/api/explorer/blocks/289949) | Header and two native deposits | Same-block ties, null extrinsic references, exact amounts |
| [assets?limit=3](https://mf.life/api/explorer/assets?limit=3) | Visible metadata, pagination flags and acquisition time | An empty collection is a valid response |
| [status](https://mf.life/api/explorer/status) | Recheck genesis, sync state and height | Detect a switched network or a lagging response |

1. Check server status and validate every returned hash, height and referenced key. Reject a wrong network or unavailable anchor. Keep the source status records in a comparison manifest. Restrict cross-checks to the specified keys and ranges.
2. Store the two actual headers and the selected extrinsics. Match on both transaction hash and block. Load a transaction once when two GETs return it. The block-100 call is `timestamp.set`. Its `args.now` is the JSON string `"1,796,801,584,846"`. Converting that string to a number would change the API value.
3. Read `balanceEvents` on block 289949 and preserve the exposed decimal IDs, nullable extrinsic references, account hex, amount strings and timestamp. Validate derived addresses against the network. The saved projection omits individual event accounts. A tester can obtain the account for a live filter from either deposit on that block. The two amounts are `856164383561` and `380517503806` base units. Their sum is `1236681887367`. This tests exact addition, without asserting the block has no other fee or event types.
4. For a sparse comparison database, set its local high watermark to the greatest **loaded** header, with its matching hash. Label the import time and `indexed_at` as fixture-local. The live status may be far ahead. Compare the status mapping separately against the saved status fixture. The sparse database represents two lookups and a bounded event example. It cannot establish a complete history between the anchors.
5. Use an inclusive one-block filter for 289949 and `first: 1`. The global activity view showed ID `1260765` followed by `1260764`. The block detail returned the opposite array order. Verify ID order on the feed and identity on the block. Preserve exact decimal strings. Index-local IDs may change on a rebuilt index. Reconcile by the available event fields if running against a different generation.

### Limits of the REST projection

Both sampled block details had `truncated: true`. Use the listed rows only. An empty array in a truncated response cannot prove absence. The two native event objects omitted `eventIndex`, and the payload did not expose `indexedAt`. Never infer an original event index from ID arithmetic, ordinal position, or a count. For fixture-only inserts use distinct, explicitly marked local ordinals per block in source order when the true index is unavailable. Maintain a manifest of those fields and exclude them from REST equality claims. Preserve a supplied real event index when available. Treat incomplete and empty as different outcomes.

If a required field cannot be represented exactly, keep that record in the comparison manifest and report the gap. Avoid inventing on-chain values. The SQL smoke checks exercise real uniqueness constraints using independently generated positions. No REST cursor is accepted as a GraphQL cursor.

## Optional sample expansion and request budget

The six core reads suffice to exercise a public transaction and deposits. For additional coverage take at most one `activity?limit=5` page and one older page using the returned `nextCursor` as the URL-encoded `before` value. To cross-check a recipient, use a valid address present in the selected deposits, then read `accounts/{address}?limit=3`, `accounts/{address}/assets` and `accounts/{address}/asset-activity?limit=3`. Treat the current account view as a separate observation. Do not require old deposits to appear on a current first page.

When a community asset exists, take one ID from the catalogue, call `assets/{id}?limit=3` and match events to holders through their exact hex IDs. Take at most three additional block details to hydrate references. Include only matched and documented rows. If the catalogue is empty, record the missing positive case and stop asset expansion. During the capture the account-assets route returned `supported: true` and the three-item catalogue returned zero assets. The offline SQL fixture supplies separate synthetic asset metadata, zero holdings, a missing holding and a nullable event amount.

Use one shared queue, one request in flight, at least one second between starts, a rolling limit of 60 attempts per 60 seconds and a hard stop at 24 attempts including any retries. The published ceiling is 180 requests per minute. The implemented core uses six calls and permits at most three attempts per path, including its initial GET. The optional expanded recipe needs at most 15 successful calls. Share the budget with any other clients on the same origin or wait. On 429 the script stops. Honor `Retry-After` before any new run. Back off on transient errors, stop on a repeated cursor or mismatched response, and never follow a host from response data. A partial import must not replace a working fixture.

## What was observed

On 29 December 2026 UTC, the indexed heights before two sets of checks were **289948** and **290110**, a difference of **162 blocks**. The decoded JSON matched between reads of block 100, its transaction by hash, block 289949 and the first three-item asset page. The first observation of height 289948 preceded the publication of 289949. The initial activity response and block 289949 were read after it became available. For a fresh run, wait for both anchors before starting.

The committed checks compare the retained fields across the two REST shapes offline. The comparison of the two live reads is an observation at the recorded times. The [fresh live check](../logs/stage2-rest.txt) compares a local GraphQL process with the public Testnet 2 data. Positive MFC20 coverage uses independent synthetic rows. No public GraphQL endpoint or exhaustive chain comparison is claimed.
