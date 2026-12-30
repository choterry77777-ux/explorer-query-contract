import { isIP } from 'node:net'
import { keyName, generationName } from './cursor.mjs'
import { strictJSON } from './input.mjs'
import { networks } from './network.mjs'

function expect(condition) {
  if (!condition) throw Error('Invalid server configuration')
}
function numeric(value, min, max) {
  expect(typeof value === 'string' && /^(?:[1-9][0-9]*|0)$/.test(value))
  const n = Number(value)
  expect(n >= min && n <= max)
  return n
}

// No ambient default network, cursor secret or database identity. One process
// per genesis. The primary signing key can rotate without invalidating history.
export function configure(env) {
  expect(Object.hasOwn(networks, env.NETWORK))
  const net = networks[env.NETWORK]
  const generation = env.INDEX_GENERATION,
    active = env.CURSOR_ACTIVE
  expect(generationName(generation) && keyName(active))
  expect(typeof env.CURSOR_KEYS === 'string' && env.CURSOR_KEYS.length <= 1024)
  const records = strictJSON(env.CURSOR_KEYS, 1)
  expect(
    records &&
      typeof records === 'object' &&
      !Array.isArray(records) &&
      Object.keys(records).length <= 8,
  )
  const keys = new Map()
  for (const [kid, text] of Object.entries(records)) {
    expect(keyName(kid) && typeof text === 'string' && /^[a-f0-9]{64}$/.test(text))
    keys.set(kid, Buffer.from(text, 'hex'))
  }
  expect(keys.has(active))
  const host = env.HTTP_HOST ?? '127.0.0.1'
  const proxy = env.TRUSTED_PROXY
  expect(isIP(host) && (proxy === undefined || isIP(proxy)))
  const dbHost = env.PGHOST
  expect(
    typeof dbHost === 'string' &&
      dbHost.length > 0 &&
      (dbHost.startsWith('/') || /^[a-zA-Z0-9.:-]+$/.test(dbHost)),
  )
  const local = dbHost.startsWith('/') || ['127.0.0.1', '::1'].includes(dbHost)
  const tls = env.PGSSLMODE ?? (local ? 'disable' : 'verify-full')
  expect(tls === 'verify-full' || (local && tls === 'disable'))
  expect(env.PGDATABASE && env.PGUSER)
  expect(!env.PGOPTIONS)
  return {
    ...net,
    generation,
    active,
    keys,
    host,
    proxy,
    port: numeric(env.HTTP_PORT ?? '4000', 0, 65535),
    cacheBytes: numeric(env.CACHE_MIB ?? '32', 0, 32) * 1024 * 1024,
    poolSize: numeric(env.POOL_SIZE ?? '8', 1, 8),
    postgres: {
      host: dbHost,
      port: numeric(env.PGPORT ?? '5432', 1, 65535),
      database: env.PGDATABASE,
      user: env.PGUSER,
      password: env.PGPASSWORD,
      ssl: tls === 'verify-full' ? { rejectUnauthorized: true } : false,
    },
  }
}
