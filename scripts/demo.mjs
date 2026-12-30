import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { sandbox } from './sandbox.mjs'
import { capture } from './capture.mjs'
import { compareHttp } from './compare.mjs'
import { load } from './load.mjs'

const flags = process.argv.slice(2)
const verify = flags.includes('--verify')
const sample = flags.includes('--sample')
async function demo() {
  if (flags.some((arg) => arg !== '--sample' && arg !== '--verify')) throw Error('Invalid option')
  let box,
    child,
    finished,
    stopped = false
  function stop() {
    stopped = true
    if (child && child.exitCode == null) child.kill('SIGTERM')
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  try {
    let fixture
    if (sample) {
      console.log('Fetching a sparse public Testnet 2 sample at most once per second.')
      fixture = await capture()
      console.log(JSON.stringify(fixture.manifest, null, 2))
    }
    if (stopped) return
    box = sandbox()
    if (fixture) await load(box, fixture)
    const env = {
      ...box.config,
      HTTP_PORT: verify ? '0' : (process.env.HTTP_PORT ?? '4000'),
      TZ: 'UTC',
    }
    console.log('Disposable PostgreSQL 16 on a private socket. The server uses only the SELECT role.')
    child = spawn(process.execPath, [fileURLToPath(new URL('../server/main.mjs', import.meta.url))], {
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    finished = once(child, 'exit')
    const ready = new Promise((accept, fail) => {
      const timer = setTimeout(() => fail(Error('Server did not start')), 10000)
      child.stdout.setEncoding('utf8')
      let message = ''
      child.stdout.on('data', (chunk) => {
        message += chunk
        const m = /Explorer GraphQL ready on port ([0-9]+) \(tmfcx\)/.exec(message)
        if (m) {
          clearTimeout(timer)
          accept(Number(m[1]))
        }
      })
      finished.then(() => {
        clearTimeout(timer)
        fail(Error('Server exited'))
      }, fail)
    })
    const port = await ready
    const url = 'http://127.0.0.1:' + port + '/graphql'
    const post = async (query, variables = {}) => {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(5000),
      })
      const json = await res.json()
      if (!res.ok || json.errors || !json.data) throw Error('Unexpected response')
      return json.data
    }
    if (verify) {
      if (fixture) await compareHttp(post, fixture)
      else {
        const data = await post('{indexStatus{finalizedNumber}}')
        if (data.indexStatus !== null) throw Error('Expected empty state')
        console.log('PASS Separate process on loopback, empty database gives indexStatus null')
      }
      stop()
    } else {
      console.log('POST ' + url + '  |  Ctrl-C stops the server and removes the temporary cluster.')
      console.log(
        fixture ? 'Sample only. Heights 100 and 289949.' : 'Empty index. indexStatus is null.',
      )
    }
    const [code, signal] = await finished
    if (code !== 0 && !(stopped && signal === 'SIGTERM')) throw Error('Server stopped unexpectedly')
  } finally {
    stop()
    if (finished) await finished.catch(() => {})
    box?.close()
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    if (box) console.log('Temporary cluster stopped and removed.')
  }
}
demo().catch((error) => {
  const msg = String(error?.message)
  if (/^REST rate limit\. Wait at least \d+ seconds and check Retry-After$/.test(msg))
    console.error(msg)
  else
    console.error(
      'Demo failed. Check Node 22, PostgreSQL 16, the loopback port and sample availability.',
    )
  process.exitCode = 1
})
