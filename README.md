# MFChain Explorer GraphQL

[Issue #10](https://github.com/PavelMuntyan/mfcoin-2/issues/10) · [Stage 2 brief](https://github.com/PavelMuntyan/mfcoin-2/issues/10#issuecomment-8203220568) · Node.js 22 · PostgreSQL 16 · MIT

A standalone, read-only GraphQL service over the seven MFChain Explorer tables. Use it to confirm a transaction, reconcile an account’s activity, follow an MFC20 asset or measure index freshness. Every operation reads one finalized snapshot. The service only queries PostgreSQL. The separate sample loader uses six public Explorer requests.

## Start locally

Run as an unprivileged POSIX user with Node.js 22, npm and the PostgreSQL 16 binaries `postgres`, `pg_ctl`, `psql` and `initdb` on PATH. From a fresh checkout run one command.

```sh
npm run quickstart
```

This installs locked dependencies with lifecycle scripts disabled, makes an **empty disposable database** under a private Unix socket and starts the server on `127.0.0.1:4000` as a separate process. It ignores your database environment. In a second terminal, try the status query.

```sh
curl -sS http://127.0.0.1:4000/graphql -H 'Content-Type: application/json' \
  --data '{"query":"{ indexStatus { genesisHash finalizedNumber updatedAt } }"}'
```

The empty answer is `{"data":{"indexStatus":null}}`. Ctrl-C removes the temporary database. Use `npm run demo` to start another empty one with dependencies already installed.

### Try public finalized data

Run `npm run demo:sample` after stopping the empty demo. For a fresh checkout, `npm run quickstart -- --sample` installs dependencies first. The sample holds only two Testnet 2 heights, **100 and 289949**, two timestamp calls and two deposits. It prints a manifest describing truncated source responses and fixture-only event ordinals. Try a transfer feed one item at a time or check the argument-size flag.

```sh
curl -sS http://127.0.0.1:4000/graphql -H 'Content-Type: application/json' \
  --data '{"query":"{ balanceEvents(first:1,fromBlock:289949,toBlock:289949){nodes{id kind amount toAddress} pageInfo{asOfBlock hasMore nextCursor}} }"}'

curl -sS http://127.0.0.1:4000/graphql -H 'Content-Type: application/json' \
  --data '{"query":"{ transactions(first:1,fromBlock:100,toBlock:100){nodes{hash args argsTooLarge}} }"}'
```

For an existing index, follow the [operator guide](docs/run.md) and run `npm start`. The server never creates tables, grants privileges or loads examples.

## Read the contract

| Question | Guide |
| --- | --- |
| Which queries are available? | [Schema](schema.graphql) · [Field mapping and address validation](docs/contract.md) |
| How can an exchange check a transaction? | [Exchange example](examples/exchange.graphql) · [REST comparison and sample limits](docs/rest.md) |
| How can a project track a token? | [Token activity](examples/token.graphql) · [Account holdings](examples/portfolio.graphql) |
| How do I resume a feed after a new block? | [Keyset order and cursor rules](docs/pagination.md) |
| How expensive is my request? | [Admission and costs](docs/limits.md) · [Exact ceiling of 2,500 units](examples/ceiling.graphql) |
| How do I configure the reader? | [Configuration](docs/run.md) · [SQL and indexes](docs/sql.md) · [Startup checks](sql/preflight.sql) |
| What evidence can I reproduce? | [Build and test output](logs/stage2.txt) · [Live REST comparison](logs/stage2-rest.txt) · [Stage 1 at the accepted commit](https://github.com/choterry77777-ux/explorer-query-contract/tree/89b576b69d214b07ed6bf4e8b1573b9b113c7173) |

### Behavior to test

- **Transaction arguments** use the byte length of the stored JSON text. At 16,384 UTF-8 bytes the full string is present. At 16,385 the same row has `args: null` and `argsTooLarge: true`. The flag works independently. Both lookups keep neighboring rows intact.
- **Finalized history** keeps the first page’s height across advances. Every page requires `first` in 1…100. Send the same filters with `after: nextCursor`. Stop at a null cursor. Seven mixed-filter plans can emit an empty page with a continuation after 256 candidates.
- **Current asset data** is always fetched fresh. A changed state revision expires both catalogue and holding cursors. Restart the affected list on `STALE_CURSOR`. The indexer can fill a missing issuer at startup without a new revision, so the latest issuer annotation may appear between catalogue pages.
- **Units** are decimal strings throughout. MFC has 12 decimals. Big event IDs and JSON integers also retain exact precision.

## Reproduce the checks

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
npm run test:pg
npm run verify:empty
npm run verify:rest
```

The build checks the SDL, examples and ESM modules and compiles the typed query bank. There is no transpilation step. The tests run offline on disposable fixtures after installation. Only the last verification command contacts the public REST API. It starts a fresh server and compares HTTP results against the captured records. Use one sample run at a time. See [request budget](docs/rest.md#optional-sample-expansion-and-request-budget) before sharing an origin with other clients.

Synthetic tests cover positive MFC20 records, all 20 history filter shapes, a state advance between reads, self-transfers, exact byte limits, and a reader with no writes. The [review follow-up](logs/stage2-review.txt) also checks IPv6 /64 accounting, paired argument costs, error-log redaction and recovery after a real 500 ms PostgreSQL statement timeout. See the [account filter distinction](docs/contract.md) when comparing MFC20 activity with REST. The public asset sample was empty. Production deployment and the large-scale Stage 3 measurements remain outside this release.

## Provenance

The table definitions come from [the task’s published DDL](https://github.com/PavelMuntyan/mfcoin-2/issues/10). The public reference vectors are from [MFCoin’s address package at 19625bf](https://github.com/PavelMuntyan/mfcoin-2/blob/19625bfe808f9c93d7e02cc759d0e0211283de07/packages/address/test-vectors.json). The saved projections use the [public Explorer REST API](https://mf.life/developers/#api). See [LICENSE](LICENSE) for this contribution.
