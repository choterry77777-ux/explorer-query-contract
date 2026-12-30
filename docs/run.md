# Operator guide

[Local demo](../README.md#start-locally) · [Schema](../schema.graphql) · [Limits](limits.md) · [Database access](sql.md)

## Use an existing finalized index

Run one Node.js 22 process per configured network. The process starts with `npm start` or `node server/main.mjs`. Install the locked production packages first with `npm ci --ignore-scripts --no-audit --no-fund`. The runtime requires PostgreSQL 16, with the published seven tables in the `explorer` schema. It uses the JavaScript driver. Server and client binaries on PATH are only needed for the demo and database tests.

1. Have the index owner compare the [published DDL](../checks/fixtures/explorer.sql) with the live schema. Check UTF-8, canonical hashes, network genesis, indexed label sizes, equality collation and nonnegative block and asset IDs. Confirm that each finalized block and all corresponding records commit atomically in height order. The [issuer exception](pagination.md#mutable-catalogue-and-balances) is supported.
2. Review the [twelve history indexes](../sql/indexes.sql) and provision those paths through the owner's migration system. Evaluate disk, write cost and concurrent builds on that deployment. The service validates names and readiness at startup. The owner must verify the actual column order, equality semantics and query plans.
3. Use a dedicated login role with direct grants and no other role memberships. It needs CONNECT, USAGE on the schema and SELECT on the seven tables. Deny object ownership, DDL, DML, temporary objects and membership in privileged roles. Review rights inherited through PUBLIC. Give the reader a trusted search path and read-only defaults. [Demo grants](../scripts/reader.sql) apply to the disposable cluster only. That file changes privileges on the default database. Never apply that file as a migration to a shared database.
4. Supply configuration through the process environment. Use a secret manager for passwords and cursor keys. Bind to loopback behind an HTTPS gateway, with external clients unable to reach the process directly. Set a single trusted proxy IP only if the proxy overwrites the forwarding header. Configure a shared IP limit at the edge when using multiple replicas.
5. Check startup, then query `indexStatus` by POST. Compare genesis, height and update time with the operator's published status. An empty table is valid. A request for data before readiness returns `INDEX_NOT_READY`. A wrong genesis fails startup or a later request. Neither login details nor the database error are returned to clients.

The server runs the [preflight](../sql/preflight.sql) inside a read-only snapshot and checks the genesis before listening. It refuses a privileged reader, missing required paths, non-UTF-8 sessions and incompatible server settings. This startup check is a guardrail. Maintain permissions and schema invariants when migrating or restarting the indexer.

## Environment

| Variable | Setting |
| --- | --- |
| `NETWORK` | Required. `mainnet` for mfcx or `testnet2` for tmfcx. A fixed [genesis pair](../server/network.mjs) prevents mixing address networks. |
| `INDEX_GENERATION` | Required. A stable identifier of 1…64 ASCII letters, digits, underscores or hyphens. Share across replicas. Change it after a destructive rebuild or event renumbering. Restart all readers at the boundary. |
| `CURSOR_KEYS` | Required. A JSON object with 1…8 key IDs and independent 32-byte random secrets, each encoded as exactly 64 lowercase hex characters. Key IDs allow the same alphabet as generations, up to 16 characters. |
| `CURSOR_ACTIVE` | Required. ID in that ring to sign new cursors. Every configured key can verify. |
| `PGHOST`, `PGDATABASE`, `PGUSER` | Required. A hostname, a literal IP or an absolute Unix socket directory, plus database and dedicated reader names. |
| `PGPORT`, `PGPASSWORD` | Port defaults to 5432. Provide the reader password through the environment or use server-managed local authentication. Never put it into a repository. |
| `PGSSLMODE` | `verify-full` for remote hosts. Use a DNS name covered by the server certificate. Add a trusted CA with `NODE_EXTRA_CA_CERTS` where required. Only private Unix sockets, 127.0.0.1 and ::1 also permit the local default `disable`. Leave `PGOPTIONS` unset. |
| `HTTP_HOST`, `HTTP_PORT` | Bind IP, default 127.0.0.1. Default port 4000. Use 0 to request an ephemeral port in a test. |
| `TRUSTED_PROXY` | Optional. One literal peer IP. That peer must set exactly one valid `X-Forwarded-For` IP. Headers from any other peer are ignored. |
| `POOL_SIZE` | 1…8 clients. Default 8. At most 16 additional waiters. Count every process when sizing the database. |
| `CACHE_MIB` | 0…32. Default 32. Zero disables the process-local LRU. The cap accounts for serialized bytes plus an allowance per entry. It does not cap process RSS. |

A new installation can generate an initial private key ring in the launching shell without printing it. Save the result securely before restarting a shared service. Replace the example database settings with the operator’s own. The example assumes an authenticated local socket.

```sh
export NETWORK=testnet2 INDEX_GENERATION=initial CURSOR_ACTIVE=k1
export CURSOR_KEYS="$(node -e 'process.stdout.write(JSON.stringify({k1:require("node:crypto").randomBytes(32).toString("hex")}))')"
export PGHOST=/var/run/postgresql PGDATABASE=mfchain PGUSER=explorer_reader
npm start
```

The example generates **new** verification material. Use it once. For rotation, deploy the new verification key to all readers, then promote its ID to active. Retain the previous verification key to keep old history cursors usable. A token signed with a retired key will fail as `INVALID_CURSOR`. An authenticated token for another index generation returns `STALE_CURSOR`.

## Request lifecycle

1. The HTTP handler admits a single JSON POST. The in-flight, burst and rolling limits apply to invalid bodies too. Meter one IPv4 address or IPv6 /64 per client budget. Proxy identity is always checked against a complete address. The lexer and AST walk apply structural budgets. The planner validates the document, coerces variables and arguments, normalizes addresses, authenticates cursors and charges repeated or skipped fields.
2. A single checked-out connection enters `REPEATABLE READ READ ONLY`. The server reads the singleton state once, verifies every active continuation and runs the fixed statements serially. Each query uses bound values. One operation runs at most nine application SELECTs.
3. PostgreSQL limits waits and statement time. The client also shortens each remaining wait to the operation deadline. On a timeout, disconnect or failed transaction it discards that connection. During an active statement this closes its socket. PostgreSQL may keep processing a disconnected query until it notices the disconnect or reaches the 500 ms statement timeout.
4. The server completes the snapshot, projects the requested GraphQL fields and checks the serialized output size. It admits positive immutable results to the cache only after successful projection. Reads involving metadata, holdings and state always hit PostgreSQL. The cache is keyed by genesis, generation, signing-key ID, height, position, normalized arguments and selected row fields.
5. A failure returns one public error with a request ID and, for budget failures, a named limit. A request never returns mixed successes and errors. For each HTTP refusal the server writes a single JSON line to standard error. Match `requestId` with `X-Request-ID` or `errors[0].extensions.requestId`. The log includes the public `code` and a five-character `sqlState` only when PostgreSQL supplied one. A statement timeout, for example, records `TIMEOUT` and `57014`. The SQLSTATE stays out of the response. An HTTP refusal before database access carries just the ID and public code. These logs omit query documents, values, headers, addresses, keys and driver messages. Limit gateway logs the same way.

Use SIGTERM for graceful shutdown. The server stops accepting connections and drains in-flight requests. A six-second deadline closes any remaining HTTP connections.

## Verification on a disposable machine

The [quickstart](../README.md#start-locally) and both verification commands always create their own cluster with a private, owner-only directory, no TCP listener and locally trusted socket access. They ignore existing connection settings. The owner process sets up the schema. The child runs with a new environment containing just the dedicated reader settings, HTTP port, time zone and temporary cursor ring. It receives no loader connection.

If startup fails, check the Node major, PostgreSQL 16 binaries, unprivileged UID, availability of the chosen loopback port and the exact [role and index checks](../sql/preflight.sql). For `verify:rest`, also check the [source availability and anchors](rest.md). A fresh empty test and all synthetic database tests work without the public service.
