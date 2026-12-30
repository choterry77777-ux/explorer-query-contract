// Errors returned to clients never include application data or driver messages.
const messages = {
  BAD_REQUEST: 'Expected a single UTF-8 GraphQL JSON request',
  REQUEST_TOO_LARGE: 'Request exceeds the byte limit',
  JSON_DEPTH: 'JSON nesting exceeds the limit',
  BATCH_DISABLED: 'Send exactly one operation per request',
  METHOD_NOT_ALLOWED: 'Use POST /graphql',
  NOT_FOUND: 'Unknown endpoint',
  UNSUPPORTED_MEDIA: 'Use uncompressed application/json with UTF-8',
  DOCUMENT_LIMIT: 'GraphQL document exceeds a structural limit',
  QUERY_ONLY: 'Only queries are supported',
  DIRECTIVE_DISABLED: 'Only skip and include directives are allowed',
  INVALID_QUERY: 'Invalid GraphQL query',
  INVALID_ARGUMENT: 'Invalid argument or variable',
  INTROSPECTION_DISABLED: 'Public schema introspection is disabled',
  PAGE_LIMIT: 'Every page needs an integer first between 1 and 100',
  DEPTH_LIMIT: 'Query exceeds the field depth limit',
  ROOT_LIMIT: 'Query exceeds the root field limit',
  FIELD_LIMIT: 'Query exceeds the field count limit',
  COST_LIMIT: 'Query cost exceeds 2500 units',
  INVALID_CURSOR: 'Cursor is invalid for this traversal',
  STALE_CURSOR: 'Index revision changed. Discard old pages and restart without after',
  INDEX_BEHIND: 'Index is behind this cursor. Retry the same page later',
  INDEX_NOT_READY: 'Index has no finalized tip yet',
  RESULT_LIMIT: 'Select fewer fields or reduce the page size',
  RATE_LIMIT: 'Request rate or concurrency limit reached',
  TIMEOUT: 'Request timed out',
  UNAVAILABLE: 'Service temporarily unavailable',
}

export class Refusal extends Error {
  constructor(code, limit, observed, status = 400, bound) {
    if (!Object.hasOwn(messages, code)) throw Error('Unknown public error')
    super(messages[code])
    this.status = status
    this.code = code
    this.limit = limit
    this.observed = Number.isSafeInteger(observed) && observed >= 0 ? observed : undefined
    this.bound = bound
  }
  result(requestId) {
    const { code, message, limit, observed, bound } = this
    return { errors: [{ message, extensions: { code, limit, observed, bound, requestId } }] }
  }
}

export function reject(...args) {
  throw new Refusal(...args)
}
export function requireValue(ok, code = 'INVALID_ARGUMENT') {
  if (!ok) reject(code)
}
export function checkLimit(value, limit, code, bound, status) {
  if (value > limit) reject(code, limit, value, status, bound)
}
export function safeError(error) {
  if (error instanceof Refusal) return error
  return new Refusal('UNAVAILABLE', undefined, undefined, 503)
}
export function ensure(ok) {
  if (!ok) reject('UNAVAILABLE', undefined, undefined, 503)
}
