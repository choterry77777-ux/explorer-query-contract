import { checkLimit, reject, requireValue } from './errors.mjs'

const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const length = (x) => Buffer.byteLength(x, 'utf8')
export const bodyMax = 32 * 1024

// JSON.parse owns the grammar. Check structural limits and distinct decoded
// keys before parsing, since JSON.parse alone would keep the last duplicate.
export function strictJSON(source, maxDepth = 12) {
  const stack = []
  const token = /"(?:[^"\\]|\\.)*"|[{}\[\]"]/gu
  for (let m; (m = token.exec(source)); ) {
    const item = m[0]
    if (item === '{' || item === '[') {
      stack.push(item === '{' ? new Set() : null)
      checkLimit(stack.length, maxDepth, 'JSON_DEPTH', 'jsonDepth')
    } else if (item === '}' || item === ']') {
      requireValue(stack.length && (stack.pop() === null) === (item === ']'), 'BAD_REQUEST')
    } else {
      requireValue(item.length > 1, 'BAD_REQUEST')
      const keys = stack.at(-1)
      if (!keys) continue
      let i = token.lastIndex
      while (i < source.length && /\s/u.test(source[i])) ++i
      if (source[i] !== ':') continue
      let key
      try {
        key = JSON.parse(item)
      } catch {
        reject('BAD_REQUEST')
      }
      requireValue(!keys.has(key), 'BAD_REQUEST')
      keys.add(key)
    }
  }
  requireValue(!stack.length, 'BAD_REQUEST')
  try {
    return JSON.parse(source)
  } catch {
    reject('BAD_REQUEST')
  }
}

export function envelope(bytes) {
  checkLimit(bytes.length, bodyMax, 'REQUEST_TOO_LARGE', 'bodyBytes', 413)
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    reject('BAD_REQUEST')
  }
  const body = strictJSON(text)
  if (Array.isArray(body)) reject('BATCH_DISABLED', 1, body.length)
  requireValue(
    object(body) && Object.keys(body).every((k) => ['query', 'operationName', 'variables'].includes(k)),
    'BAD_REQUEST',
  )
  const { query, operationName, variables = {} } = body
  requireValue(typeof query === 'string' && query.isWellFormed() && object(variables), 'BAD_REQUEST')
  requireValue(operationName == null || typeof operationName === 'string', 'BAD_REQUEST')
  checkLimit(length(query), 16384, 'REQUEST_TOO_LARGE', 'queryBytes', 413)
  checkLimit(Object.keys(variables).length, 32, 'DOCUMENT_LIMIT', 'inputVariables')
  for (const value of Object.values(variables)) {
    requireValue(
      value === null ||
        typeof value === 'boolean' ||
        (typeof value === 'string' && value.isWellFormed()) ||
        Number.isSafeInteger(value),
    )
  }
  return { query, operationName: operationName ?? undefined, variables }
}
