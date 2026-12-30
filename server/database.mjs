import { readFileSync } from 'node:fs'
import pg from 'pg'
import { statement } from './statements.mjs'
import { reject, ensure, Refusal } from './errors.mjs'

const preflight = readFileSync(new URL('../sql/preflight.sql', import.meta.url), 'utf8')
const tables = [
  'chain_state',
  'blocks',
  'extrinsics',
  'balance_events',
  'assets',
  'asset_accounts',
  'asset_events',
]
const indexSource = readFileSync(new URL('../sql/indexes.sql', import.meta.url), 'utf8')
const indexes = Array.from(indexSource.matchAll(/^CREATE INDEX (gql_[a-z_]+) ON /gm), (m) => m[1])
ensure(indexes.length === 12)
const timeout = () => reject('TIMEOUT', 2000, undefined, 504, 'operationMs')

// Preserve only a genuine PostgreSQL SQLSTATE. Never pass the driver error
// (which may carry a query or a value) across the database boundary.
function fail(error, ...args) {
  const refusal = new Refusal(...args)
  if (
    error instanceof pg.DatabaseError &&
    typeof error.code === 'string' &&
    /^[0-9A-Z]{5}$/.test(error.code)
  ) {
    refusal.sqlState = error.code
  }
  throw refusal
}

export function database(config) {
  const pool = new pg.Pool({
    ...config.postgres,
    max: config.poolSize,
    connectionTimeoutMillis: 200,
    idleTimeoutMillis: 10000,
    statement_timeout: 500,
    lock_timeout: 100,
    idle_in_transaction_session_timeout: 2000,
    application_name: 'explorer-graphql',
    options:
      '-c search_path=pg_catalog -c timezone=UTC -c datestyle=ISO,YMD -c default_transaction_read_only=on -c client_encoding=UTF8',
  })
  // Never log errors carrying connection strings, SQL or values.
  pool.on('error', () => {})
  async function acquire() {
    if (pool.waitingCount >= 16) reject('UNAVAILABLE', 16, undefined, 503, 'poolWaiters')
    try {
      return await pool.connect()
    } catch (e) {
      if (
        e?.message === 'timeout exceeded when trying to connect' ||
        e?.message === 'Connection terminated due to connection timeout'
      ) {
        reject('TIMEOUT', 200, undefined, 504, 'checkoutMs')
      }
      fail(e, 'UNAVAILABLE', undefined, undefined, 503)
    }
  }

  async function transaction(signal, work) {
    const deadline = performance.now() + 2000
    if (signal.aborted) timeout()
    const client = await acquire()
    let released = false
    function release(destroy) {
      if (released) return
      released = true
      signal.removeEventListener('abort', discard)
      client.off('error', discard)
      client.release(destroy)
    }
    // pg's non-pipelined client ends an active query by closing its socket on
    // release(true). Never race a late cancellation with another borrower.
    function discard() {
      release(true)
    }
    signal.addEventListener('abort', discard, { once: true })
    client.on('error', discard)
    function remaining() {
      const ms = Math.floor(deadline - performance.now())
      if (signal.aborted || ms <= 0) timeout()
      ensure(!released)
      return ms
    }
    async function query(q) {
      const response = await client.query({ ...q, query_timeout: Math.min(550, remaining()) })
      remaining()
      return response.rows
    }
    try {
      await query({ text: 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' })
      const result = await work(query)
      await query({ text: 'COMMIT' })
      ensure(client.getTransactionStatus() === 'I')
      release(false)
      return result
    } catch (e) {
      discard()
      if (e instanceof Refusal) throw e
      if (signal.aborted || performance.now() >= deadline)
        fail(e, 'TIMEOUT', 2000, undefined, 504, 'operationMs')
      if (e?.code === '55P03') fail(e, 'TIMEOUT', 100, undefined, 504, 'lockMs')
      if (e?.code === '57014' || e?.message === 'Query read timeout')
        fail(e, 'TIMEOUT', 500, undefined, 504, 'statementMs')
      fail(e, 'UNAVAILABLE', undefined, undefined, 503)
    }
  }

  return {
    async ready() {
      await transaction(AbortSignal.timeout(2000), async (query) => {
        const result = await query({ text: preflight, values: [tables, indexes] })
        ensure(result.length === 1 && result[0].ready === true)
        const state = await query(statement('read_state', [1]))
        ensure(!state.length || state[0].genesis_hash === config.genesis)
      })
    },
    snapshot(signal, work) {
      return transaction(signal, (query) => {
        let count = 0
        return work((name, values) => {
          ensure(++count <= 9)
          return query(statement(name, values))
        })
      })
    },
    close() {
      return pool.end()
    },
  }
}
