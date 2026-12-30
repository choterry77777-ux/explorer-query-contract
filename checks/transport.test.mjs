import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { httpService } from '../server/http.mjs'
import { networks } from '../server/network.mjs'
import { read } from '../scripts/sandbox.mjs'

const config = { ...networks.testnet2, cacheBytes: 1024 }
const state = {
  chain_name: 'Sample',
  genesis_hash: config.genesis,
  finalized_number: 1,
  finalized_hash: null,
  updated_at: new Date(0),
  revision: '1970-01-01 00:00:00+00',
}
const q = '{indexStatus{chainName}}'
function check(result, status, code) {
  assert.equal(result.status, status)
  assert.equal(result.json.errors.length, 1)
  assert.equal(result.json.errors[0].extensions.code, code)
  assert.equal(result.json.data, undefined)
  assert.match(result.json.errors[0].extensions.requestId, /^[0-9a-f-]{36}$/)
}

async function withServer(t, db, settings = config, log = () => {}) {
  const server = httpService(settings, db, log)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((done) => server.close(done)))
  const port = server.address().port
  function post(data, options = {}) {
    return new Promise((accept, fail) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          agent: false,
          method: options.method ?? 'POST',
          path: options.path ?? '/graphql',
          headers: { 'content-type': 'application/json; charset=UTF-8', ...options.headers },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.once('end', () => {
            try {
              const bytes = Buffer.concat(chunks)
              assert.equal(bytes.length, Number(res.headers['content-length']))
              const json = JSON.parse(bytes)
              accept({ headers: res.headers, json, status: res.statusCode })
            } catch (e) {
              fail(e)
            }
          })
        },
      )
      req.on('error', fail)
      req.setTimeout(8000, () => req.destroy(Error('Unexpected request timeout')))
      if (options.chunked) {
        for (const part of data) req.write(part)
        req.end()
      } else req.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
    })
  }
  return { post, port }
}
const noDb = {
  snapshot: () => {
    throw Error('No checkout allowed')
  },
}

test('HTTP method, envelope, media type, byte limits and chunked input', async (t) => {
  const { post } = await withServer(t, noDb)
  check(await post('', { path: '/' }), 404, 'NOT_FOUND')
  check(await post('', { method: 'GET' }), 405, 'METHOD_NOT_ALLOWED')
  check(await post({ query: q }, { headers: { 'content-encoding': 'gzip' } }), 415, 'UNSUPPORTED_MEDIA')
  check(
    await post({ query: q }, { headers: { 'content-type': 'text/plain' } }),
    415,
    'UNSUPPORTED_MEDIA',
  )
  check(await post('[{}]'), 400, 'BATCH_DISABLED')
  check(await post(Buffer.from([0xff, 0])), 400, 'BAD_REQUEST')
  check(await post(' '.repeat(32769)), 413, 'REQUEST_TOO_LARGE')
  check(await post([' '.repeat(32000), ' '.repeat(769)], { chunked: true }), 413, 'REQUEST_TOO_LARGE')
  check(
    await post({ query: q }, { headers: { 'x-extra': 'x'.repeat(8290) } }),
    431,
    'REQUEST_TOO_LARGE',
  )
})

test('Rejected requests never check out a client, including invalid page limits on skipped roots', async (t) => {
  let n = 0
  const { post } = await withServer(t, {
    snapshot() {
      n++
      return noDb.snapshot()
    },
  })
  for (const [query, code] of [
    ['{blocks(first:200) @skip(if:true){__typename}}', 'PAGE_LIMIT'],
    ['{blocks(first:1,after:"wrong"){__typename}}', 'INVALID_CURSOR'],
    ['{__schema{types{name}}}', 'INTROSPECTION_DISABLED'],
    ['{block(number:1){hash{a{b}}}}', 'DEPTH_LIMIT'],
    ['{block{hash}}', 'INVALID_ARGUMENT'],
    ['{indexStatus{...F}} fragment F on IndexStatus{...F}', 'INVALID_QUERY'],
  ]) {
    check(await post({ query }), 400, code)
  }
  const over = await post({ query: read('examples/ceiling.graphql'), variables: { headers: 62 } })
  check(over, 400, 'COST_LIMIT')
  assert.equal(over.json.errors[0].extensions.observed, 2504)
  assert.equal(n, 0)
})

test('Failure log contains only the generated request ID and public code for non-SQL errors', async (t) => {
  const lines = []
  const { post } = await withServer(
    t,
    {
      async snapshot() {
        throw Object.assign(Error('internal sample'), { code: 'VALUE', sqlState: 'LEAK1' })
      },
    },
    config,
    (line) => lines.push(JSON.parse(line)),
  )
  for (const [query, status, code] of [
    ['{ secretLabel:indexStatus{chainName} }', 503, 'UNAVAILABLE'],
    ['{ secretLabel:unknown }', 400, 'INVALID_QUERY'],
  ]) {
    const result = await post({ query }, { headers: { 'x-request-id': 'private-header' } })
    check(result, status, code)
    const requestId = result.json.errors[0].extensions.requestId
    assert.equal(result.headers['x-request-id'], requestId)
    assert.deepEqual(lines.splice(0), [{ requestId, code }])
  }
})

test('Public errors discard database text and partial results, and a later request still works', async (t) => {
  let calls = 0
  const { post } = await withServer(t, {
    async snapshot(signal, work) {
      calls++
      return work(async (name) => {
        if (name === 'read_state') return [state]
        throw Error('private fixture details')
      })
    },
  })
  const failed = await post({ query: '{indexStatus{chainName} asset(assetId:1){name}}' })
  check(failed, 503, 'UNAVAILABLE')
  assert.doesNotMatch(JSON.stringify(failed.json), /private|fixture|SELECT|assetId|\.mjs|stack|Sample/)
  const passed = await post(['{"query":', '"{indexStatus{chainName}}"}'], { chunked: true })
  assert.deepEqual(passed.json, { data: { indexStatus: { chainName: 'Sample' } } })
  assert.equal(passed.headers['cache-control'], 'no-store')
  assert.equal(passed.headers['x-content-type-options'], 'nosniff')
  assert.equal(calls, 2)
})

test('Four concurrent requests from one peer. Untrusted forwarded headers have no effect', async (t) => {
  const started = Promise.withResolvers(),
    wait = Promise.withResolvers()
  let count = 0
  const { post } = await withServer(t, {
    async snapshot(signal, work) {
      if (++count === 4) started.resolve()
      await wait.promise
      return work(async () => [state])
    },
  })
  const jobs = Array.from({ length: 4 }, () => post({ query: q }))
  await started.promise
  try {
    const result = await post({ query: q }, { headers: { 'x-forwarded-for': '203.0.113.2' } })
    check(result, 429, 'RATE_LIMIT')
    assert.equal(count, 4)
  } finally {
    wait.resolve()
  }
  assert.ok((await Promise.all(jobs)).every((result) => result.status === 200))
  assert.equal((await post({ query: q })).status, 200)
})

test('Disconnects abort the in-flight snapshot', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers(),
    canceled = Promise.withResolvers()
  const { port } = await withServer(t, {
    async snapshot(signal) {
      signal.addEventListener('abort', () => canceled.resolve(), { once: true })
      started.resolve()
      await canceled.promise
      signal.throwIfAborted()
    },
  })
  const req = request({
    host: '127.0.0.1',
    port,
    path: '/graphql',
    method: 'POST',
    agent: false,
    headers: { 'content-type': 'application/json' },
  })
  req.on('error', () => {})
  req.end(JSON.stringify({ query: q }))
  await started.promise
  req.destroy()
  await canceled.promise
})
