// Disposable PostgreSQL syntax, plan and result checks. No target host option.
// No HTTP server, GraphQL executor, application database or wallet is involved.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, appendFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

if (!process.getuid || process.getuid() === 0)
  throw Error('Run as an unprivileged POSIX user with PostgreSQL 16 in PATH')
process.umask(0o077)
const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const scratch = mkdtempSync('/tmp/query-design-')
const data = join(scratch, 'cluster')
const env = { PATH: process.env.PATH, HOME: scratch, TZ: 'UTC', LANG: 'C', LC_ALL: 'C' }
function run(tool, args = [], input = '') {
  try {
    return execFileSync(tool, args, {
      input,
      encoding: 'utf8',
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 8388608,
      timeout: 60000,
    }).trim()
  } catch (e) {
    throw Error(tool + ' failed: ' + String(e.stderr || e.message).replaceAll(scratch, '<scratch>'))
  }
}
function sql(command, admin = false) {
  return run(
    'psql',
    [
      '-X',
      '-w',
      '-qAt',
      '-F',
      '|',
      '-P',
      'null=NULL',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      scratch,
      '-p',
      '55482',
      '-U',
      admin ? 'design_admin' : 'specimen_reader',
      '-d',
      'postgres',
    ],
    command,
  )
}
const reads = read('sql/reads.sql') + '\n' + read('sql/history.sql')
const inspect = (statement) =>
  sql('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\n' + reads + '\n' + statement + '\nCOMMIT;\n')
const rows = (statement) =>
  inspect(statement)
    .split('\n')
    .filter(Boolean)
    .map((s) => s.split('|'))
const hex = (char) => "'0x" + char.repeat(64) + "'"
const acct = hex('a')
const id = (n, i) => (9007199254740993n + BigInt(3 * n + i)).toString()
const h = (n) => "'0x" + n.toString(16).padStart(64, '0') + "'"

// Independent oracle from the fixed seed. This checks SQL keys and flags,
// including same-block ties and the lookahead, before the index advances.
function historyCases(parameters) {
  const tests = []
  for (const [name, p] of Object.entries(parameters)) {
    if (!name.startsWith('probe_')) continue
    const [, family, ...parts] = name.split('_')
    const tx = family === 'tx'
    const expected = []
    for (let b = 127; b >= 0; b--)
      for (let i = tx ? 1 : 2; i >= 0; i--) {
        if (tx && parts.includes('signer') && i === 0) continue
        const hits = tx
          ? (!parts.includes('section') || i === 1) &&
            (!parts.includes('method') || (i === 1 && b % 5 === 0))
          : (!parts.includes('asset') || b % 7 !== 0) &&
            (!parts.includes('kind') || (i !== 2 && !(b === 1 && i === 1)))
        if (!hits && !parts.includes('account') && !parts.includes('signer')) continue
        expected.push([String(b), tx ? String(i) : id(b, i), hits ? 't' : 'f'].join('|'))
      }
    const args = [0, 128, ...p.slice(2)]
    tests.push({ name, expected: expected.slice(0, args[3]), args })
  }
  assert.equal(tests.length, 20)
  const batch = tests
    .map((t) => "SELECT '" + t.name + "'; EXECUTE " + t.name + '(' + t.args.join(',') + ');')
    .join('\n')
  const actual = inspect(batch).split('\n')
  for (const t of tests) {
    assert.equal(actual.shift(), t.name)
    assert.deepEqual(actual.splice(0, t.expected.length), t.expected, t.name)
  }
  assert.equal(actual.length, 0)
  console.log('PASS All 20 history shapes agree with independent fixture keys and hit flags')
}

function plans() {
  const parameters = {
    read_state: [1],
    block_hash: [h(12)],
    block_number: [12],
    transaction_hash: [h(100025), 16384, 1025],
    asset_one: [7, 1025],
    list_blocks: [0, 2048, 6],
    list_assets: [-2147483649, 6, 1025],
    list_holdings: [acct, -2147483649, 6],
    load_tx: ['ARRAY[12,11]', 'ARRAY[1,0]', 16384, 1025],
    load_mfc: ['ARRAY[' + id(99, 1) + ']'],
    load_asset: ['ARRAY[' + id(99, 0) + ']', 16385],
  }
  const choices = {
    account: acct,
    signer: acct,
    section: "'balances'",
    method: "'transfer'",
    kind: "'transfer'",
    asset_id: 7,
  }
  const families = [
    ['tx', ['signer', 'section', 'method']],
    ['mfc', ['account', 'kind']],
    ['asset', ['account', 'asset_id', 'kind']],
  ]
  for (const [prefix, filters] of families) {
    for (let mask = 0; mask < 2 ** filters.length; mask++) {
      const names = filters.filter((_, i) => mask & (1 << i))
      const key = 'probe_' + prefix + '_' + (names.join('_') || 'all')
      const bounded = names.length > 1 && ['account', 'signer'].includes(names[0])
      parameters[key] = [0, 2048, 0, bounded ? 257 : 6, ...names.map((k) => choices[k])]
    }
  }
  const prepared = [...reads.matchAll(/^PREPARE (\w+)\(/gm)].map((m) => m[1])
  assert.equal(prepared.length, 31)
  assert.deepEqual(prepared.sort(), Object.keys(parameters).sort())
  const batch = Object.entries(parameters)
    .map(([name, params]) => 'EXPLAIN (COSTS OFF) EXECUTE ' + name + '(' + params.join(',') + ');')
    .join('\n')
  historyCases(parameters)
  const plan = inspect(batch)
  // Also examine an account with no history. A seek for this absent
  // account should not have to visit every row of the popular account.
  const misses = inspect(batch.replaceAll(acct, hex('d')))
  const indexes = [...read('sql/indexes.sql').matchAll(/^CREATE INDEX (\w+)/gm)].map((m) => m[1])
  assert.equal(indexes.length, 12)
  console.log('PASS Planned 31 parameterized reads on an isolated SELECT-only role')
  const observed = indexes.filter((ix) => new RegExp('\\b' + ix + '\\b').test(plan))
  console.log(
    '  Proposed indexes chosen under default costing: ' + observed.length + ' / ' + indexes.length,
  )
  console.log(
    '  Others on this fixture: ' +
      (indexes.filter((ix) => !observed.includes(ix)).join(', ') || 'none'),
  )
  const chosen = indexes.filter((ix) => new RegExp('\\b' + ix + '\\b').test(plan + '\\n' + misses))
  console.log(
    '  Distinct proposed paths with absent-account plans included: ' +
      chosen.length +
      ' / ' +
      indexes.length,
  )
  // These tiny data do not select every physical path. Check each proposed
  // order is indexable in isolation without assuming a specific cost decision.
  const orderTests = [
    ...read('sql/indexes.sql').matchAll(/^CREATE INDEX (\w+) ON explorer\.(\w+) \(([^)]+)\);/gm),
  ]
  for (const [, index, relation, columns] of orderTests) {
    const attrs = columns.split(', ').map((k) => k.split(' ')[0])
    const conditions = attrs.slice(0, -2).map((k) => k + ' = ' + (k === 'asset_id' ? 7 : "'test'"))
    const order = columns.split(', ').slice(-2).join(', ')
    const explain = inspect(
      'SET LOCAL enable_seqscan=off; SET LOCAL enable_bitmapscan=off; SET LOCAL enable_sort=off; ' +
        'EXPLAIN (COSTS OFF) SELECT ' +
        attrs.slice(-2).join(', ') +
        ' FROM explorer.' +
        relation +
        ' WHERE ' +
        conditions.join(' AND ') +
        ' ORDER BY ' +
        order +
        ' LIMIT 3;',
    )
    assert.ok(explain.includes(index + ' '), index + '\n' + explain)
    assert.doesNotMatch(explain, /Sort Key/)
  }
  console.log(
    'PASS 12 ordered access paths independently checked (planner preferences changed for these 12 checks only)',
  )
}

function sample() {
  const state = rows('EXECUTE read_state(1);')[0]
  assert.equal(state[2], '2047')
  assert.match(state[5], /\.123456/)
  const block = rows('EXECUTE block_number(12);')
  assert.equal(block.length, 1)
  assert.deepEqual(rows('EXECUTE block_hash(' + h(12) + ');'), block)
  assert.equal(rows('EXECUTE block_hash(' + h(33000) + ');').length, 0)
  const tx = rows('EXECUTE transaction_hash(' + h(100025) + ',16384,1025);')[0]
  assert.equal(tx[1], h(12).slice(1, -1))
  assert.equal(tx[8], '{"exact": 123456789012345678901234567890}')
  assert.equal(tx[11], '9'.repeat(78))
  const batch = rows('EXECUTE load_tx(ARRAY[12,11],ARRAY[1,0],16384,1025);')
  assert.deepEqual(batch[0], tx)
  assert.equal(batch[1][4], 'NULL')
  assert.equal(batch[1][11], 'NULL')
  assert.equal(rows('EXECUTE transaction_hash(' + h(100025) + ',NULL,1025);')[0][8], 'NULL')
  const ids = [id(10, 0), id(11, 2), id(10, 1)]
  const native = rows('EXECUTE load_mfc(ARRAY[' + ids.join(',') + ']);')
  assert.deepEqual(
    native.map((r) => r[0]),
    ids,
  )
  assert.equal(native[0][9], '9'.repeat(78))
  const asset = rows('EXECUTE load_asset(ARRAY[' + ids.join(',') + '],16385);')
  assert.deepEqual(
    asset.map((r) => r[0]),
    ids,
  )
  assert.equal(asset[2][9], 'NULL')
  assert.equal(asset[0][11], 'NULL')
  assert.equal(asset[1][11], '{"units": "999"}')
  assert.deepEqual(
    rows('EXECUTE list_assets(-2147483649,4,1025);').map((r) => r[0]),
    ['7', '9', '11'],
  )
  assert.deepEqual(
    rows('EXECUTE list_assets(7,4,1025);').map((r) => r[0]),
    ['9', '11'],
  )
  assert.equal(rows('EXECUTE asset_one(11,1025);')[0][10], 't')
  const balances = rows('EXECUTE list_holdings(' + acct + ',-2147483649,3);')
  assert.deepEqual(
    balances.map((r) => r[2]),
    ['9'.repeat(78), '0'],
  )
  assert.deepEqual(rows('EXECUTE list_holdings(' + acct + ',7,3);'), balances.slice(1))
  assert.equal(rows('EXECUTE list_holdings(' + hex('b') + ',-2147483649,3);').length, 0)
  console.log(
    'PASS Point lookups, ordered key hydration, nulls, 78 digits, exact JSON text, zero vs absent holdings',
  )
  return state
}

function pagination(state) {
  assert.deepEqual(
    rows('EXECUTE list_blocks(2045,2048,5);').map((r) => r[0]),
    ['2047', '2046', '2045'],
  )
  const first = rows('EXECUTE probe_mfc_account(2046,2048,0,3,' + acct + ');')
  assert.deepEqual(
    first.map((r) => r[1]),
    [id(2047, 2), id(2047, 1), id(2047, 0)],
  )
  // Only two rows were delivered. The third was the sentinel. The middle
  // account row is a self transfer present in both ordered source streams.
  const oldKey = first[1][1]
  sql(read('checks/fixtures/advance.sql'), true)
  const latest = rows('EXECUTE read_state(1);')[0]
  assert.equal(latest[2], '2048')
  assert.notEqual(state[5], latest[5])
  assert.notDeepEqual(state, latest)
  assert.equal(rows('EXECUTE list_holdings(' + acct + ',7,3);')[0][2], '4')
  assert.equal(rows('EXECUTE asset_one(9,1025);')[0][1], 'Updated')
  const rest = rows('EXECUTE probe_mfc_account(2046,2047,' + oldKey + ',5,' + acct + ');')
  const seen = first
    .slice(0, 2)
    .concat(rest)
    .map((r) => r[1])
  assert.deepEqual(
    seen,
    [2047, 2046].flatMap((n) => [2, 1, 0].map((i) => id(n, i))),
  )
  assert.equal(rows('EXECUTE probe_mfc_account(2046,2049,0,3,' + acct + ');')[0][0], '2048')
  assert.deepEqual(
    rows('EXECUTE probe_tx_all(2046,2047,1,3);').map((r) => r.slice(0, 2)),
    [
      ['2047', '0'],
      ['2046', '1'],
      ['2046', '0'],
    ],
  )
  assert.equal(
    rows('EXECUTE probe_tx_signer_section_method(0,2048,0,257,' + acct + ",'balances','transfer');")
      .length,
    257,
  )
  assert.equal(rows("EXECUTE probe_tx_section_method(0,2048,0,3,'balances','transfer');")[0][0], '2045')
  assert.equal(rows("EXECUTE probe_asset_asset_id_kind(0,2048,0,7,9,'deposit');")[0][0], '2044')
  console.log(
    'PASS Advance 2047 -> 2048 | self transfer once, no skipped lookahead, history stable, mutable revision changed',
  )

  // A one-hit search with a full empty first window. Reuse the 256th
  // inspected key, never the 257th lookahead. Test the exact source order.
  const query = (h, p) =>
    'EXECUTE probe_asset_account_asset_id_kind(0,' + h + ',' + p + ',257,' + acct + ",7,'rare');"
  const w1 = rows(query(100, 0))
  assert.equal(w1.length, 257)
  assert.ok(w1.every((v) => v[2] === 'f'))
  const w2 = rows(query(w1[255][0], w1[255][1]))
  assert.deepEqual(w2[0], w1[256])
  const all = w1.slice(0, 256).concat(w2)
  assert.equal(all.length, 300)
  assert.equal(new Set(all.map((v) => v[1])).size, 300)
  assert.deepEqual(
    all.filter((v) => v[2] === 't').map((v) => v[1]),
    [id(1, 1)],
  )
  console.log(
    'PASS Sparse account + asset + kind | 256 + 44 distinct candidates, one match in the second window',
  )
}

// Exactly 16 KiB survives. The next byte turns only args into null.
// Quotes count. The strings have far fewer characters than bytes.
function argumentBoundary() {
  sql(
    `
    UPDATE explorer.extrinsics SET args =
      CASE block_number
       WHEN 14 THEN to_jsonb(repeat('é',8191))
       WHEN 13 THEN to_jsonb(repeat('é',8191) || 'x')
       ELSE 'null'::jsonb
      END
    WHERE block_number BETWEEN 12 AND 14 AND extrinsic_index = 0;
  `,
    true,
  )
  const [at, over, literal] = rows('EXECUTE load_tx(ARRAY[14,13,12],ARRAY[0,0,0],16384,1025);')
  assert.equal(Buffer.byteLength(at[8]), 16384)
  assert.equal(at[8], JSON.stringify('é'.repeat(8191)))
  assert.equal(at[14], 'f')
  assert.equal(over[8], 'NULL')
  assert.equal(over[14], 't')
  assert.equal(literal[8], 'null')
  assert.equal(literal[14], 'f')
  for (const [i, row] of [
    [14, at],
    [13, over],
    [12, literal],
  ]) {
    assert.deepEqual(rows('EXECUTE transaction_hash(' + h(100000 + 2 * i) + ',16384,1025);'), [row])
  }
  console.log(
    'PASS Transaction args at 16384 bytes, oversized at 16385, sibling rows and JSON null preserved',
  )
}

let started = false
try {
  for (const bin of ['initdb', 'postgres', 'pg_ctl', 'psql'])
    assert.match(run(bin, ['--version']), /PostgreSQL\) 16\./)
  console.log(run('postgres', ['--version']) + ' | disposable private Unix socket, no TCP')
  run('initdb', [
    '-D',
    data,
    '-A',
    'trust',
    '--locale=C',
    '-E',
    'UTF8',
    '-U',
    'design_admin',
    '--no-instructions',
  ])
  appendFileSync(
    join(data, 'postgresql.conf'),
    [
      '',
      "listen_addresses = ''",
      "unix_socket_directories = '" + scratch + "'",
      'unix_socket_permissions = 0700',
      'port = 55482',
      'max_connections = 8',
      "shared_buffers = '24MB'",
      "timezone = 'UTC'",
      '',
    ].join('\n'),
  )
  run('pg_ctl', ['-D', data, '-l', join(scratch, 'pg.log'), '-w', 'start'])
  started = true
  sql(
    ['checks/fixtures/explorer.sql', 'sql/indexes.sql', 'checks/fixtures/seed.sql']
      .map(read)
      .join('\n'),
    true,
  )
  const safety = sql(
    "SELECT current_user,current_setting('default_transaction_read_only')," +
      "has_table_privilege('explorer.blocks','SELECT'),has_table_privilege('explorer.blocks','INSERT')," +
      "has_database_privilege(current_database(),'TEMP'),current_setting('statement_timeout');",
  )
  assert.equal(safety, 'specimen_reader|on|t|f|f|500ms')
  plans()
  pagination(sample())
  argumentBoundary()
} finally {
  if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'])
  if (!/^\/tmp\/query-design-[a-zA-Z0-9]{6}$/.test(scratch)) throw Error('unexpected temp path')
  rmSync(scratch, { recursive: true, force: true })
}
console.log('PASS Temporary cluster stopped and removed')
