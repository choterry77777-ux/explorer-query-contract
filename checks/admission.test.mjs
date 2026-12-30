import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { read } from '../scripts/sandbox.mjs'
import { configure } from '../server/config.mjs'
import { Refusal } from '../server/errors.mjs'
import { envelope } from '../server/input.mjs'
import { prepare, project } from '../server/plan.mjs'
import { networks, account, address } from '../server/network.mjs'
import { RateGate, clientIP } from '../server/rate.mjs'
import { ReadCache } from '../server/cache.mjs'
import { decodeCursor, encodeCursor, verifySnapshot } from '../server/cursor.mjs'

const env = {
  PGUSER: 'reader',
  PGDATABASE: 'postgres',
  PGHOST: '127.0.0.1',
  NETWORK: 'testnet2',
  INDEX_GENERATION: 'g1',
  CURSOR_ACTIVE: 'first',
  CURSOR_KEYS: JSON.stringify({ first: randomBytes(32).toString('hex') }),
}
const config = configure(env)
const vectors = JSON.parse(read('checks/fixtures/address-v0.json')).valid
const parse = (query, variables = {}, operationName) =>
  prepare({ query, variables, operationName }, config)
const error = (fn, code, limit, observed) =>
  assert.throws(
    fn,
    (e) =>
      e instanceof Refusal &&
      e.code === code &&
      (limit === undefined || e.limit === limit) &&
      (observed === undefined || observed === e.observed),
  )
const testDoc = (query, code, limit, observed) => error(() => parse(query), code, limit, observed)

test('Configuration pins two networks, bounded resources, verified remote TLS and explicit key rings', () => {
  assert.equal(config.hrp, 'tmfcx')
  assert.equal(config.genesis, networks.testnet2.genesis)
  assert.equal(config.poolSize, 8)
  assert.equal(config.cacheBytes, 33554432)
  const remote = configure({
    ...env,
    NETWORK: 'mainnet',
    PGHOST: 'database.example',
    POOL_SIZE: '2',
    CACHE_MIB: '0',
  })
  assert.equal(remote.hrp, 'mfcx')
  assert.equal(remote.postgres.ssl.rejectUnauthorized, true)
  assert.equal(remote.cacheBytes, 0)
  for (const opts of [
    { NETWORK: 'dev' },
    { INDEX_GENERATION: '' },
    { CURSOR_ACTIVE: 'missing' },
    { CURSOR_KEYS: '{}' },
    { CURSOR_KEYS: '{"first":"test"}' },
    { PGHOST: undefined },
    { PGHOST: 'remote', PGSSLMODE: 'disable' },
    { POOL_SIZE: '9' },
    { CACHE_MIB: '33' },
    { HTTP_PORT: '1e3' },
    { TRUSTED_PROXY: '*' },
  ])
    assert.throws(() => configure({ ...env, ...opts }))
})

test('Public vectors round-trip, hex and address normalize to the same account, network and case checked', () => {
  for (const v of vectors) {
    assert.equal(address(v.hrp, v.publicKey), v.address)
    assert.equal(account(v.hrp, v.address), v.publicKey)
    assert.equal(account(v.hrp, v.publicKey), v.publicKey)
    const other = v.hrp === 'tmfcx' ? 'mfcx' : 'tmfcx'
    error(() => account(other, v.address), 'INVALID_ARGUMENT')
    for (const bad of [
      v.address.toUpperCase(),
      v.publicKey.toUpperCase(),
      v.address.slice(1),
      v.address + ' ',
    ])
      error(() => account(v.hrp, bad), 'INVALID_ARGUMENT')
  }
})

test('Strict UTF-8 object envelope, escaped duplicate keys, unknown keys and request limits', () => {
  const input = (s) => envelope(Buffer.from(s))
  const query = '{indexStatus{chainName}}'
  assert.deepEqual(input(JSON.stringify({ query, variables: { x: '"{\\[]}' } })).query, query)
  error(() => input('[]'), 'BATCH_DISABLED')
  for (const invalid of [
    'null',
    '{}',
    '[',
    '{"query":""}{}',
    '{"query":"","\\u0071uery":"q"}',
    '{"query":"x","variables":{"key":1,"key":null}}',
    '{"query":"q","extensions":{}}',
    '{"query":"q","variables":[]}',
    '{"query":"\\udc00"}',
    '{"query": "unterminated}',
  ])
    error(() => input(invalid), 'BAD_REQUEST')
  error(() => envelope(Buffer.from([255])), 'BAD_REQUEST')
  error(() => input('['.repeat(13) + ']'.repeat(13)), 'JSON_DEPTH', 12, 13)
  error(() => input(' '.repeat(32769)), 'REQUEST_TOO_LARGE', 32768, 32769)
  error(() => input(JSON.stringify({ query: 'é'.repeat(8193) })), 'REQUEST_TOO_LARGE', 16384, 16386)
  error(() => input('{"query":"q","variables":{"key":[1]}}'), 'INVALID_ARGUMENT')
})

test('Runtime pricing exactly reproduces every independent worksheet score', () => {
  const cases = {
    exchange: 572,
    token: 1315,
    portfolio: 774,
    block: 377,
    filtered: 1453,
    ceiling: 2500,
  }
  for (const [name, score] of Object.entries(cases))
    assert.equal(parse(read('examples/' + name + '.graphql')).cost, score)
  error(() => parse(read('examples/ceiling.graphql'), { headers: 62 }), 'COST_LIMIT', 2500, 2504)
  assert.equal(parse('{blocks(first:2){x:nodes{hash} y:nodes{number}}}').cost, 31)
  assert.equal(parse('{m:asset(assetId:1){name @include(if:false) name}}').cost, 22)
  assert.equal(parse('{__typename}').cost, 1)
  const plan = parse('{indexStatus{...S} indexStatus{...S}} fragment S on IndexStatus {chainName}')
  assert.equal(plan.cost, 42)
  assert.equal(plan.reads.size, 1)
})

test('Inputs, including defaults and skipped selections, checked before checkout', () => {
  for (const q of [
    'block {number}',
    'block(number:0,hash:"' + vectors[0].publicKey + '"){number}',
    'blocks(first:1,fromBlock:1,toBlock:0){__typename}',
    'asset(assetId:-1){assetId}',
    'transaction(hash:"0x0"){index}',
    'transactions(first:1,signer:"' + vectors[0].address + '"){__typename}',
    'assetEvents(kind:"",first:2){__typename}',
    'balanceEvents(first:1,kind:"\\u0000"){__typename}',
    'transactions(first:3,section:"' + 'é'.repeat(65) + '"){__typename}',
  ])
    testDoc('{' + q + '}', 'INVALID_ARGUMENT')
  for (const args of ['', '(first:0)', '(first:null)', '(first:101)', '(first:-1)'])
    testDoc('{blocks' + args + '{nodes{hash}}}', 'PAGE_LIMIT', 100)
  const paged =
    'query X($n:Int!=1){transactions(first:$n,section:"' +
    'é'.repeat(64) +
    '") @skip(if:true){nodes{hash}}}'
  error(() => parse(paged, { n: 101 }), 'PAGE_LIMIT', 100, 101)
  error(() => parse(paged.replace('!=1', '!')), 'PAGE_LIMIT', 100)
  error(() => parse(paged, { n: 2147483648 }), 'PAGE_LIMIT', 100, 2147483648)
  error(() => parse(paged, { n: null }), 'PAGE_LIMIT', 100)
  error(() => parse(paged, {}, 'Other'), 'INVALID_QUERY')
  assert.equal(parse(paged).reads.size, 0)
  assert.ok(parse(paged).cost > 20)
  testDoc('{block(hash:UNQUOTED){number}}', 'INVALID_QUERY')
  testDoc('{blocks(first:1,after:"fake") @skip(if:true){__typename}}', 'INVALID_CURSOR')
  testDoc('{blocks(first:1,after:"' + 'x'.repeat(1025) + '"){__typename}}', 'INVALID_CURSOR', 1024)
})

test('Operation limits count aliases, expanded fragments, field depth and every repeated field', () => {
  testDoc('{a:__typename b:__typename c:__typename d:__typename e:__typename}', 'ROOT_LIMIT', 4)
  testDoc('{blocks(first:1){nodes{hash{bad}}}}', 'DEPTH_LIMIT', 3)
  testDoc('{indexStatus{' + 'chainName '.repeat(80) + '}}', 'FIELD_LIMIT', 80, 81)
  testDoc(
    '{indexStatus{' + Array.from({ length: 17 }, (_, i) => 'a' + i + ':chainName').join(' ') + '}}',
    'DOCUMENT_LIMIT',
    16,
  )
  testDoc('{indexStatus{...F}} fragment F on IndexStatus{...F}', 'INVALID_QUERY')
  testDoc('{indexStatus{...F}} fragment F on IndexStatus{...Missing}', 'INVALID_QUERY')
  testDoc(
    '{indexStatus{' +
      '...F '.repeat(10) +
      '}} fragment F on IndexStatus {' +
      '... on IndexStatus {'.repeat(15) +
      'chainName' +
      '}'.repeat(16),
    'DOCUMENT_LIMIT',
    160,
  )
  for (const q of ['{__schema{__typename}}', '{x:__type(name:"Query"){name}}'])
    testDoc(q, 'INTROSPECTION_DISABLED')
  testDoc('mutation {x}', 'QUERY_ONLY')
  testDoc('subscription {x}', 'QUERY_ONLY')
  testDoc('{__typename @defer}', 'DIRECTIVE_DISABLED')
  testDoc('query A{__typename}query B{__typename}', 'BATCH_DISABLED')
  testDoc('{'.repeat(25) + '}'.repeat(25), 'DOCUMENT_LIMIT', 24)
  testDoc('{' + 'a '.repeat(1025) + '}', 'DOCUMENT_LIMIT', 1024)
  const allowed = parse(
    '# ' + '{'.repeat(50) + '\n{balanceEvents(kind:"' + '('.repeat(50) + '",first:1){__typename}}',
  )
  assert.ok(allowed.cost > 0)
})

test('Active projections merge fields, execute directives and bound the escaped JSON result', () => {
  const q =
    'query Q($yes:Boolean!){a:indexStatus{chainName} a:indexStatus{updatedAt @include(if:$yes)} b:indexStatus @skip(if:true){finalizedHash}}'
  const p = parse(q, { yes: false })
  assert.deepEqual([...p.reads.get('a').fields], ['chainName'])
  assert.deepEqual(JSON.parse(project(p, new Map([['a', { chainName: 'test' }]]))), {
    data: { a: { chainName: 'test' } },
  })
  error(() => project(p, new Map([['a', { chainName: '\n'.repeat(530000) }]])), 'RESULT_LIMIT', 1048576)
})

test('Continuation binding normalizes accounts and supports changes in first and signing-key rotation', () => {
  const id = vectors[0].publicKey
  const plan = parse(
    '{transactions(first:1,signer:"' + id + '",fromBlock:3,toBlock:12){nodes{index}}}',
  ).reads.get('transactions')
  const token = encodeCursor(config, plan, {}, 10, [10, 2])
  assert.ok(token.length <= 1024)
  const rotated = {
    ...config,
    active: 'next',
    keys: new Map([...config.keys, ['next', randomBytes(32)]]),
  }
  const q =
    'query Page($c:Cursor!){different:transactions(signer:"' +
    vectors[1].address +
    '",first:8,toBlock:12,fromBlock:3,after:$c){nodes{hash}}}'
  const p = prepare({ query: q, variables: { c: token } }, rotated).reads.get('different')
  assert.deepEqual(p.cursor.position, [10, 2])
  assert.equal(p.cursor.height, 10)
  assert.ok(encodeCursor(rotated, p, {}, 10, [9, 0]).startsWith('v1.next.'))
  verifySnapshot(rotated, p.cursor, { finalized_number: 99 })
  error(() => verifySnapshot(rotated, p.cursor, { finalized_number: 9 }), 'INDEX_BEHIND')
  error(
    () => verifySnapshot({ ...rotated, generation: 'g2' }, p.cursor, { finalized_number: 12 }),
    'STALE_CURSOR',
  )
  for (const wrong of [
    token.slice(0, -2),
    token + '=',
    token + '.',
    token.replace('v1.', 'v2.'),
    token.replace('first.', 'next.'),
  ])
    error(() => decodeCursor(rotated, plan, wrong), 'INVALID_CURSOR')
  error(
    () => decodeCursor({ ...rotated, genesis: networks.mainnet.genesis }, plan, token),
    'INVALID_CURSOR',
  )
  error(() => parse(q.replace('toBlock:12', 'toBlock:11'), { c: token }), 'INVALID_CURSOR')
  error(() => parse(q.replace('fromBlock:3', 'fromBlock:0'), { c: token }), 'INVALID_CURSOR')
  error(() => parse(q.replace(vectors[1].address, vectors[3].address), { c: token }), 'INVALID_CURSOR')
})

test('Mutable cursors preserve microseconds. The largest event key never becomes a Number', () => {
  const state = { finalized_number: 0, finalized_hash: null, revision: '2026-12-01 00:00:00.123456+00' }
  const asset = parse('{assets(first:1){__typename}}').reads.get('assets')
  const token = encodeCursor(config, asset, state, 0, 0)
  const cursor = decodeCursor(config, asset, token)
  verifySnapshot(config, cursor, state)
  error(
    () => verifySnapshot(config, cursor, { ...state, revision: '2026-12-01 00:00:00.123457+00' }),
    'STALE_CURSOR',
  )
  const native = parse('{balanceEvents(first:1){__typename}}').reads.get('balanceEvents')
  const key = [0, '9223372036854775807']
  assert.deepEqual(
    decodeCursor(config, native, encodeCursor(config, native, state, 0, key)).position,
    key,
  )
  error(() => decodeCursor(config, native, token), 'INVALID_CURSOR')
})

test('Cache expiration, LRU promotion, byte limits and isolation from caller mutations', () => {
  let t = 0
  const cache = new ReadCache(1100, () => t)
  cache.put('a', { n: 1 })
  cache.put('b', { n: 2 })
  cache.get('a').n = 100
  cache.put('c', { n: 3 })
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a').n, 1)
  assert.ok(cache.bytes <= 1100)
  t += 60000
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.get('c'), undefined)
  assert.equal(cache.bytes, 0)
  const large = new ReadCache()
  large.put('huge', 'a'.repeat(262144))
  large.put('negative', null)
  assert.equal(large.size, 0)
})

test('Argument work is charged once per pair in a root, including aliases and fragments', () => {
  const hash = '0x' + 'a'.repeat(64)
  const row = (fields) => parse('{transaction(hash:"' + hash + '"){' + fields + '}}').cost
  for (const field of ['args', 'argsTooLarge']) {
    assert.equal(row(field), 44)
    assert.equal(row('x:' + field + ' y:' + field), 68)
  }
  assert.equal(row('args argsTooLarge'), 45)
  assert.equal(row('a:argsTooLarge b:args'), 45)
  assert.equal(row('argsTooLarge args argsTooLarge'), 69)
  assert.equal(row('args @skip(if:true) argsTooLarge'), 45)
  assert.equal(row('args argsTooLarge args argsTooLarge'), 70)
  const page = (n) => '{ transactions(first:' + n + '){ nodes{argsTooLarge} } }'
  assert.equal(parse(page(95)).cost, 2492)
  testDoc(page(96), 'COST_LIMIT', 2500, 2518)
  assert.equal(
    parse(`{transactions(first:2){x:nodes{...A} y:nodes{args}}}
    fragment A on Transaction{flag:argsTooLarge}`).cost,
    77,
  )
  const field = 'transaction(hash:"' + hash + '")'
  for (const alias of ['', 'b:']) {
    assert.equal(parse('{' + field + '{args} ' + alias + field + '{argsTooLarge}}').cost, 88)
  }
})

test('IPv6 buckets share a /64 without widening the trusted-proxy boundary', () => {
  const client = (remoteAddress, forwarded, proxy) =>
    clientIP(
      {
        socket: { remoteAddress },
        headersDistinct: { 'x-forwarded-for': [forwarded] },
      },
      proxy,
    )
  const proxy = '2001:db8:1:2::1'
  const neighbor = '2001:db8:1:2::2'
  const peer = '2001:db8:76::9'
  assert.equal(client(neighbor, peer, proxy), neighbor)
  assert.equal(client('2001:0db8:1:2:0:0:0:1', peer, proxy), peer)
  const gate = new RateGate(() => 0)
  const active = ['2001:db8:76::1', '2001:db8:76:0:aaaa::', '2001:db8:76::ffff:1234', peer].map((ip) =>
    gate.enter(client(proxy, ip, proxy)),
  )
  error(() => gate.enter(client('2001:0db8:0076:0000:0:0:0:5')), 'RATE_LIMIT', 4)
  gate.enter(client('2001:db8:76:1::1'))()
  active.forEach((done) => done())
  for (let i = 0; i < 10; i++) {
    gate.enter(client('::' + i))()
    gate.enter(client('::ffff:192.0.2.1'))()
  }
  error(() => gate.enter(client('::abcd:1234')), 'RATE_LIMIT', 10)
  error(() => gate.enter(client('192.0.2.1')), 'RATE_LIMIT', 10)
  gate.enter(client('192.0.2.2'))()
  gate.enter(client('0:0:0:1::'))()
})

test('Rolling IP budgets include burst, concurrent, normalized peer and trusted proxy boundaries', () => {
  const req = {
    socket: { remoteAddress: '::ffff:127.0.0.1' },
    headersDistinct: { 'x-forwarded-for': ['192.0.2.1'] },
  }
  assert.equal(clientIP(req), '127.0.0.1')
  assert.equal(clientIP(req, '127.0.0.1'), '192.0.2.1')
  req.headersDistinct['x-forwarded-for'] = ['192.0.2.1, 192.0.2.2']
  error(() => clientIP(req, '127.0.0.1'), 'BAD_REQUEST')
  let clock = 0
  const gate = new RateGate(() => clock)
  const pending = Array.from({ length: 4 }, () => gate.enter('one'))
  error(() => gate.enter('one'), 'RATE_LIMIT', 4)
  for (const release of pending) {
    release()
    release()
  }
  for (let i = 0; i < 6; i++) gate.enter('one')()
  error(() => gate.enter('one'), 'RATE_LIMIT', 10)
  for (let i = 0; i < 50; i++) {
    clock += 1000
    gate.enter('one')()
  }
  clock += 1000
  error(() => gate.enter('one'), 'RATE_LIMIT', 60)
  clock = 60000
  gate.enter('one')()
  const others = Array.from({ length: 24 }, (_, i) => gate.enter('other-' + i))
  error(() => gate.enter('one'), 'RATE_LIMIT', 24)
  others.forEach((done) => done())
})
