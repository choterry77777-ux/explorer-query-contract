import { readFileSync } from 'node:fs'
import {
  assertValidSchema,
  buildSchema,
  getNamedType,
  validate,
  getVariableValues,
  getArgumentValues,
  getDirectiveValues,
  GraphQLSkipDirective,
  GraphQLIncludeDirective,
  executeSync,
} from 'graphql'
import { inspectDocument } from './document.mjs'
import { checkLimit, requireValue, reject, ensure, Refusal } from './errors.mjs'
import { account, int, hex, label } from './network.mjs'
import { decodeCursor } from './cursor.mjs'

export const schema = buildSchema(readFileSync(new URL('../schema.graphql', import.meta.url), 'utf8'))
for (const name of ['Hash', 'AccountInput', 'Cursor']) {
  const scalar = schema.getType(name)
  // A custom string input must not also accept an unquoted enum literal,
  // number, object or list. Check the deployment-specific domain separately.
  scalar.coerceInputValue = (value) => (typeof value === 'string' ? value : undefined)
  scalar.coerceInputLiteral = (node) => (node.kind === 'StringValue' ? node.value : undefined)
}
assertValidSchema(schema)
const weights = { Address: 3, Cursor: 3, IntegerString: 2, JSONText: 24 }
const here = (node, vars) =>
  !getDirectiveValues(GraphQLSkipDirective, node, vars)?.if &&
  getDirectiveValues(GraphQLIncludeDirective, node, vars)?.if !== false

function normalize(config, root, args, list) {
  const a = Object.create(null)
  for (const [k, v] of Object.entries(args)) {
    if (v == null) continue
    switch (k) {
      case 'account':
      case 'signer':
        a[k] = account(config.hrp, v)
        continue
      case 'hash':
        requireValue(hex(v))
        break
      case 'kind':
      case 'section':
      case 'method':
        requireValue(label(v))
        break
      case 'assetId':
      case 'number':
      case 'fromBlock':
      case 'toBlock':
        requireValue(int(v))
        break
      case 'after':
      case 'first':
        break
      default:
        reject('INVALID_ARGUMENT')
    }
    a[k] = v
  }
  if (list && (!int(a.first) || a.first < 1 || a.first > 100))
    reject('PAGE_LIMIT', 100, a.first, 400, 'first')
  if (root === 'block') requireValue((a.number != null) !== (a.hash != null))
  if (a.fromBlock != null && a.toBlock != null) requireValue(a.fromBlock <= a.toBlock)
  return a
}

// One plan describes both the charged candidate window and the actual scan.
function lookup(config, entry, args) {
  const root = entry.key,
    list = entry.type.name.endsWith('Page')
  const a = normalize(config, root, args, list)
  const dual = a.account != null && (root === 'balanceEvents' || root === 'assetEvents')
  const residual =
    (dual && (a.kind != null || a.assetId != null)) ||
    (root === 'transactions' && a.signer != null && (a.section != null || a.method != null))
  const window = residual ? 256 : a.first
  const item = { root, args: a, list, window, fields: new Set(), type: entry.type }
  if (a.after !== undefined) item.cursor = decodeCursor(config, item, a.after)
  item.price = 20 + (list ? (dual ? 2 : 1) * (window + 1) + a.first : 0)
  return item
}

function planFields(config, fields, vars) {
  const reads = new Map()
  // Each syntactic root gets its own cost account, even if execution merges
  // it with another root. Each args occurrence covers at most one flag.
  let unmatched = 0
  let cost = 0
  function add(weight, count = 1) {
    ensure(
      Number.isSafeInteger(weight) &&
        weight > 0 &&
        int(count) &&
        count <= 100 &&
        weight <= Math.floor((Number.MAX_SAFE_INTEGER - cost) / count),
    )
    cost += weight * count
  }
  for (const f of fields) {
    const { node, parent, depth, conditions } = f
    const key = (f.key = node.name.value)
    const response = node.alias?.value ?? key
    const active = (f.active =
      (parent?.active ?? true) && conditions.every((c) => here(c, vars)) && here(node, vars))
    const typename = key === '__typename'
    const def = typename ? null : (parent?.type ?? schema.getQueryType()).getFields()[key]
    f.type = typename ? null : getNamedType(def.type)

    if (depth === 1) {
      // Charge one complete root at a time. Stop before charging another root.
      checkLimit(cost, 2500, 'COST_LIMIT', 'cost')
      if (typename) {
        add(1)
        continue
      }
      unmatched = 0
      const item = lookup(config, f, getArgumentValues(def, node, vars))
      add(item.price)
      f.plan = item
      if (active) {
        // Standard GraphQL field merging has established identical arguments.
        if (!reads.has(response)) reads.set(response, item)
        f.plan = reads.get(response)
      }
      continue
    }

    const item = (f.plan = parent.plan)
    const rowLeaf = parent.key === 'nodes'
    let w = typename ? 1 : key === 'error' ? 8 : (weights[f.type.name] ?? 1)
    if (key === 'args' || key === 'argsTooLarge') {
      // Match the two projections in either order. The first pays for
      // the document read and the second pays one unit for the extra leaf.
      const delta = key === 'args' ? 1 : -1
      w = unmatched * delta < 0 ? 1 : weights.JSONText
      unmatched += delta
    }
    add(w, rowLeaf ? item.args.first : 1)
    if (active && !typename && (!item.list || rowLeaf)) item.fields.add(key)
    if (active && depth === 2 && key === 'nodes') item.wantNodes = true
  }
  checkLimit(cost, 2500, 'COST_LIMIT', 'cost')
  return { reads, cost }
}

// Complete validation and pricing before the caller may acquire a client.
// Skipped fields and repeats still consume the full admission budget.
export function prepare(request, config) {
  const { operationName, variables } = request
  const { document, query, fields } = inspectDocument(request.query, operationName)
  const opts = { maxErrors: 10, hideSuggestions: true }
  if (validate(schema, document, undefined, opts).length) reject('INVALID_QUERY')
  const defs = query.variableDefinitions ?? []
  const names = new Set(defs.map((v) => v.variable.name.value))
  requireValue(Object.keys(variables).every((k) => names.has(k)))
  // Give a missing or oversized page variable the same public reason as
  // a bad literal, even if Int coercion itself would fail.
  const declarations = new Map(defs.map((d) => [d.variable.name.value, d.defaultValue]))
  for (const { node, parent } of fields) {
    if (parent) continue
    const first = node.arguments?.find((a) => a.name.value === 'first')?.value
    if (first?.kind !== 'Variable') continue
    const name = first.name.value
    const size = Object.hasOwn(variables, name)
      ? variables[name]
      : Number(declarations.get(name)?.value)
    if (!int(size) || size < 1 || size > 100) reject('PAGE_LIMIT', 100, size, 400, 'first')
  }
  const result = getVariableValues(schema, defs, variables, opts)
  if (result.errors) reject('INVALID_ARGUMENT')
  let plan
  try {
    plan = planFields(config, fields, result.variableValues)
  } catch (e) {
    if (e instanceof Refusal) throw e
    reject('INVALID_ARGUMENT')
  }
  return { ...plan, document, operationName, variableValues: variables }
}

export function project(plan, values) {
  const { document, operationName, variableValues } = plan
  const result = executeSync({
    schema,
    document,
    operationName,
    variableValues,
    fieldResolver(source, _args, _context, info) {
      if (info.parentType === schema.getQueryType()) {
        ensure(values.has(info.path.key))
        return values.get(info.path.key)
      }
      return source[info.fieldName]
    },
  })
  ensure(!result.errors && result.data)
  const body = Buffer.from(JSON.stringify({ data: result.data }))
  checkLimit(body.length, 1048576, 'RESULT_LIMIT', 'responseBytes', 422)
  return body
}
