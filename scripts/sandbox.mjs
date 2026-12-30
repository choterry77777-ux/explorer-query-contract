// For tests and the local demo only. Ignore all caller database settings.
// Run PostgreSQL unprivileged in a new 0700 directory with TCP disabled.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
export function sandbox({ synthetic = false } = {}) {
  if (!process.getuid || !process.getuid()) throw Error('Run as an unprivileged POSIX user')
  process.umask(0o077)
  const directory = mkdtempSync('/tmp/explorer-local-')
  const cluster = join(directory, 'cluster')
  const env = { PATH: process.env.PATH, HOME: directory, TZ: 'UTC', LANG: 'C', LC_ALL: 'C' }
  const PGPORT = '55481',
    PGDATABASE = 'postgres',
    PGHOST = directory
  let started = false,
    closed = false
  function run(bin, args, input = '') {
    try {
      return execFileSync(bin, args, {
        input,
        env,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 8388608,
        stdio: ['pipe', 'pipe', 'pipe'],
      }).trim()
    } catch {
      throw Error('Disposable cluster command failed (' + bin + '). Check PostgreSQL 16 on PATH')
    }
  }
  function owner(sql) {
    return run(
      'psql',
      [
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        PGHOST,
        '-p',
        PGPORT,
        '-d',
        PGDATABASE,
        '-U',
        'fixture_owner',
      ],
      sql,
    )
  }
  function close() {
    if (closed) return
    if (started) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop'])
    if (!/^\/tmp\/explorer-local-[A-Za-z0-9]{6}$/.test(directory)) throw Error('Unexpected directory')
    rmSync(directory, { recursive: true, force: true })
    closed = true
  }
  try {
    for (const bin of ['postgres', 'pg_ctl', 'initdb', 'psql']) {
      if (!/\b16\.\d+/.test(run(bin, ['--version']))) throw Error('PostgreSQL 16 is required')
    }
    run('initdb', [
      '-D',
      cluster,
      '--auth-local=trust',
      '--auth-host=reject',
      '--locale=C',
      '-E',
      'UTF8',
      '-U',
      'fixture_owner',
      '--no-instructions',
    ])
    appendFileSync(
      join(cluster, 'postgresql.conf'),
      [
        '',
        "listen_addresses = ''",
        "unix_socket_directories = '" + directory + "'",
        'unix_socket_permissions = 0700',
        'port = ' + PGPORT,
        'max_connections = 16',
        "shared_buffers = '24MB'",
        "timezone = 'UTC'",
        '',
      ].join('\n'),
    )
    run('pg_ctl', ['-D', cluster, '-l', join(directory, 'private.log'), '-w', 'start'])
    started = true
    owner(
      [
        read('checks/fixtures/explorer.sql'),
        read('sql/indexes.sql'),
        read('scripts/reader.sql'),
        synthetic ? read('checks/fixtures/seed.sql') : '',
      ].join('\n'),
    )
    const config = {
      NETWORK: 'testnet2',
      INDEX_GENERATION: 'demo-' + randomBytes(8).toString('hex'),
      CURSOR_ACTIVE: 'local',
      CURSOR_KEYS: JSON.stringify({ local: randomBytes(32).toString('hex') }),
      PGHOST,
      PGPORT,
      PGDATABASE,
      PGUSER: 'explorer_reader',
      PGSSLMODE: 'disable',
      HTTP_HOST: '127.0.0.1',
    }
    return {
      owner,
      close,
      config,
      fixture: {
        host: directory,
        port: Number(PGPORT),
        database: PGDATABASE,
        user: 'fixture_owner',
        ssl: false,
        options: '-c search_path=pg_catalog -c timezone=UTC',
      },
    }
  } catch (error) {
    close()
    throw error
  }
}
