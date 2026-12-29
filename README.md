# MFChain Explorer query contract

Stage 1 of [PavelMuntyan/mfcoin-2 #10](https://github.com/PavelMuntyan/mfcoin-2/issues/10) · Independent contribution · MIT

An exchange needs to look up a transaction and reconcile an account’s events while new blocks arrive. A token project needs a bounded event stream for one asset. Both need to know how far the index has progressed. The [SDL](schema.graphql) defines ten query roots over the seven supplied PostgreSQL tables. This milestone contains the design, SQL specimens and offline verification. Server implementation follows separate approval.

## Review in five minutes

| Review question | Evidence |
| --- | --- |
| What would an exchange request? | [Transaction, account feed and tip](examples/exchange.graphql) · 572 cost units |
| How can a project follow a token? | [Asset and event feed](examples/token.graphql) · 1,315 units |
| How are accounts and amounts represented? | [Data contract and library choices](docs/contract.md) · [Official address vectors](checks/fixtures/address-v0.json) |
| What if a block lands between pages? | [Cursor rules and proof](docs/pagination.md) · [Live comparison recipe](docs/rest.md) |
| How expensive can one operation be? | [Limits and arithmetic](docs/limits.md) · [An operation costing exactly 2,500](examples/ceiling.graphql) |
| Which indexes does each query need? | [31-statement map](docs/sql.md) · [Direct reads](sql/reads.sql) · [History probes](sql/history.sql) · [Proposed indexes](sql/indexes.sql) |
| What ran during handoff? | [Full verification log](logs/verification.txt) · [Checks](checks/) |

### Three decisions for review

1. **Finalized pages keep their starting height.** A keyset cursor stays usable when the index advances. Within a block the second key breaks ties. The database check inserts a new head between page reads and verifies the exact sequence, including a transfer to self.
2. **Mutable pages require the same published revision.** A changed version yields `STALE_CURSOR`. Restart the affected traversal. This relies on atomic publication of a distinct state revision for every balance or metadata update. The DDL alone leaves this invariant to the publisher.
3. **A selective query may return a short page.** Seven mixed filters test a bounded window of 256 candidates. This avoids scanning an entire account to find rare matches. Follow `pageInfo.nextCursor` until null even on an empty page. Direct seeks, including the usual transaction, account and asset lookups, need no such fallback.

## Reproduce

From the repository root, use Node.js 22 and npm. For the database check, put the PostgreSQL 16 server and client binaries (`initdb`, `pg_ctl`, `postgres` and `psql`) on PATH. Run as an unprivileged POSIX user. The recorded environment used Node 22.24.0, npm 10.9.9 and PostgreSQL 16.16.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
npm run test:pg
```

The build parses and validates the schema and all examples. It leaves the checked-in SDL as the deliverable. The tests calculate costs from the example documents, exercise both address networks, and compare saved REST observations. The final command creates a temporary database cluster with a private Unix socket, loads a synthetic dataset as its local owner, and checks the submitted statements under a SELECT-only role. It shuts down and removes that cluster. There is no target database argument. No environment file, wallet, service account or existing database is required. Only package installation needs network access.

The PostgreSQL check distinguishes default planner decisions from explicit index eligibility tests. The exact plan choices may vary with statistics. The live Testnet 2 sample includes two native deposits and an empty asset page. Positive MFC20 cases come from the synthetic database. No endpoint has been deployed or benchmarked at this stage.

## Provenance

The table definitions come from [the task’s published DDL](https://github.com/PavelMuntyan/mfcoin-2/issues/10). The public reference vectors are from [MFCoin’s address package at 19625bf](https://github.com/PavelMuntyan/mfcoin-2/blob/19625bfe808f9c93d7e02cc759d0e0211283de07/packages/address/test-vectors.json). The saved projections use the [public Explorer REST API](https://mf.life/developers/#api). See [LICENSE](LICENSE) for this contribution.
