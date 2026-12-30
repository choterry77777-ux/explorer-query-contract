import { createServer, STATUS_CODES } from 'node:http'
import { randomUUID } from 'node:crypto'
import { ReadCache } from './cache.mjs'
import { Refusal, reject, checkLimit, requireValue, safeError } from './errors.mjs'
import { bodyMax, envelope } from './input.mjs'
import { clientIP, RateGate } from './rate.mjs'
import { prepare } from './plan.mjs'
import { resolve } from './reads.mjs'

function checkHeaders(req) {
  if (req.url !== '/graphql') reject('NOT_FOUND', undefined, undefined, 404)
  if (req.method !== 'POST') reject('METHOD_NOT_ALLOWED', undefined, undefined, 405)
  const h = req.headersDistinct
  if (
    h['content-type']?.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(h['content-type'][0]) ||
    h['content-encoding'] ||
    h.expect ||
    h.trailer ||
    h.upgrade
  )
    reject('UNSUPPORTED_MEDIA', undefined, undefined, 415)
  if (h['content-length']) {
    const n = Number(h['content-length'][0])
    checkLimit(n, bodyMax, 'REQUEST_TOO_LARGE', 'bodyBytes', 413)
    requireValue(Number.isSafeInteger(n) && n >= 0, 'BAD_REQUEST')
  }
}

function body(req) {
  return new Promise((accept, fail) => {
    const chunks = []
    let size = 0,
      done = false
    const timer = setTimeout(() => stop(new Refusal('TIMEOUT', 5000, undefined, 408, 'bodyMs')), 5000)
    function stop(error) {
      if (done) return
      done = true
      clearTimeout(timer)
      req.pause()
      req.off('data', data)
      if (error) fail(error)
      else accept(Buffer.concat(chunks, size))
    }
    function data(chunk) {
      size += chunk.length
      if (size > bodyMax) stop(new Refusal('REQUEST_TOO_LARGE', bodyMax, size, 413, 'bodyBytes'))
      else chunks.push(chunk)
    }
    req.on('data', data)
    req.once('end', () => stop(req.rawTrailers.length ? new Refusal('BAD_REQUEST') : undefined))
    req.once('close', () => stop(new Refusal('BAD_REQUEST')))
    req.once('error', () => stop(new Refusal('BAD_REQUEST')))
  })
}

function write(res, id, status, payload, extra = {}) {
  if (res.destroyed || res.writableEnded) return
  const timer = setTimeout(() => res.destroy(), 5000)
  res.once('close', () => clearTimeout(timer))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    Connection: 'close',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Request-ID': id,
    ...extra,
  })
  res.end(payload)
}
const stderr = (line) => console.error(line)

export function httpService(config, db, log = stderr) {
  function errorBody(error, requestId) {
    const record = { requestId, code: error.code }
    if (typeof error.sqlState === 'string' && /^[0-9A-Z]{5}$/.test(error.sqlState))
      record.sqlState = error.sqlState
    try {
      log(JSON.stringify(record))
    } catch {
      // A failed logging sink must not change the response or expose its data.
    }
    return Buffer.from(JSON.stringify(error.result(requestId)))
  }
  const gate = new RateGate(),
    cache = new ReadCache(config.cacheBytes)
  async function handle(req, res) {
    const id = randomUUID(),
      disconnect = new AbortController()
    let release,
      complete = false,
      closed = false
    const finish = () => {
      closed = true
      if (!res.writableFinished) disconnect.abort()
      if (complete) release?.()
    }
    res.once('close', finish)
    res.once('error', () => res.destroy())
    try {
      release = gate.enter(clientIP(req, config.proxy))
      checkHeaders(req)
      const input = envelope(await body(req))
      const start = performance.now()
      const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(2000)])
      const plan = prepare(input, config)
      const result = await resolve(config, plan, db, cache, signal)
      if (signal.aborted || performance.now() - start > 2000)
        reject('TIMEOUT', 2000, undefined, 504, 'operationMs')
      write(res, id, 200, result)
    } catch (e) {
      const refusal = safeError(e)
      const headers =
        refusal.status === 405
          ? { Allow: 'POST' }
          : refusal.status === 429
            ? { 'Retry-After': '60' }
            : {}
      write(res, id, refusal.status, errorBody(refusal, id), headers)
    } finally {
      complete = true
      if (closed) release?.()
    }
  }
  const handler = (req, res) => {
    handle(req, res).catch(() => res.destroy())
  }
  const server = createServer(
    {
      maxHeaderSize: 8192,
      headersTimeout: 3000,
      requestTimeout: 8000,
      connectionsCheckingInterval: 200,
      keepAliveTimeout: 1000,
      requireHostHeader: true,
    },
    handler,
  )
  server.maxHeadersCount = 0 // Never silently discard a header. Bound total bytes instead.
  server.maxConnections = 128
  server.maxRequestsPerSocket = 1
  server.on('checkContinue', handler)
  server.on('checkExpectation', handler)
  server.on('clientError', (error, socket) => {
    if (socket.bytesWritten || socket.destroyed || !socket.writable) return socket.destroy()
    const id = randomUUID()
    const refusal =
      error.code === 'HPE_HEADER_OVERFLOW'
        ? new Refusal('REQUEST_TOO_LARGE', 8192, undefined, 431, 'headerBytes')
        : error.code === 'ERR_HTTP_REQUEST_TIMEOUT'
          ? new Refusal('TIMEOUT', 3000, undefined, 408, 'headersMs')
          : new Refusal('BAD_REQUEST')
    const bytes = errorBody(refusal, id)
    const status = refusal.status
    socket.setTimeout(5000, () => socket.destroy())
    socket.end(
      'HTTP/1.1 ' +
        status +
        ' ' +
        STATUS_CODES[status] +
        '\r\nConnection: close\r\nX-Request-ID: ' +
        id +
        '\r\nContent-Type: application/json\r\nContent-Length: ' +
        bytes.length +
        '\r\n\r\n' +
        bytes,
    )
  })
  return server
}
