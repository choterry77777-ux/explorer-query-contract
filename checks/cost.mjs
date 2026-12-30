// Proof worksheet for the small, versioned examples in this repository.
// No execution, I/O handler, user input or database. See docs/limits.md for admission order.
import { strict as assert } from 'node:assert'
import { getNamedType, parse, validate, valueFromASTUntyped } from 'graphql'
import { schema, file } from './schema.mjs'

const root = schema.getQueryType()
const weights = { Address: 3, Cursor: 3, IntegerString: 2, JSONText: 24 }
const leaf = (field) => (field.name === 'error' ? 8 : (weights[getNamedType(field.type).name] ?? 1))

function price(source, bindings = {}) {
  const doc = parse(source)
  assert.deepEqual(
    validate(schema, doc).map((e) => e.message),
    [],
  )
  const ops = doc.definitions.filter((n) => n.kind === 'OperationDefinition')
  assert.equal(ops.length, 1)
  const [op] = ops
  const vars = Object.fromEntries(
    (op.variableDefinitions ?? [])
      .filter((n) => n.defaultValue)
      .map((n) => [n.variable.name.value, valueFromASTUntyped(n.defaultValue)]),
  )
  Object.assign(vars, bindings)
  const fragments = Object.fromEntries(
    doc.definitions
      .filter((n) => n.kind === 'FragmentDefinition')
      .map((n) => [n.name.value, n.selectionSet]),
  )
  let count = 0,
    depth = 0,
    expanded = 0
  function fields(set) {
    return set.selections.flatMap((n) => {
      assert.ok(++expanded <= 160)
      if (n.kind === 'Field') return [n]
      return fields(n.kind === 'InlineFragment' ? n.selectionSet : fragments[n.name.value])
    })
  }
  let argsCount, flagCount
  function visit(type, n, d) {
    count++
    depth = Math.max(depth, d)
    const key = n.name.value
    if (key === '__typename') return 1
    const f = type.getFields()[key]
    if (key === 'args') argsCount++
    if (key === 'argsTooLarge') {
      flagCount++
      return 24
    }
    if (!n.selectionSet) return leaf(f)
    const target = getNamedType(f.type)
    const children = fields(n.selectionSet)
    if (d === 1 && target.name.endsWith('Page')) {
      const a = Object.fromEntries(
        n.arguments.map((t) => [t.name.value, valueFromASTUntyped(t.value, vars)]),
      )
      const first = a.first
      assert.ok(Number.isInteger(first) && first >= 1 && first <= 100)
      const dual = a.account != null && (key === 'balanceEvents' || key === 'assetEvents')
      const filtered =
        (dual && (a.kind != null || a.assetId != null)) ||
        (key === 'transactions' && a.signer != null && (a.section != null || a.method != null))
      let score = 20 + (dual ? 2 : 1) * ((filtered ? 256 : first) + 1) + first
      for (const c of children) {
        const subtotal = visit(target, c, 2)
        score += c.name.value === 'nodes' ? 1 + first * (subtotal - 1) : subtotal
      }
      return score
    }
    return (d === 1 ? 20 : 1) + children.reduce((s, q) => s + visit(target, q, d + 1), 0)
  }
  const roots = fields(op.selectionSet)
  assert.ok(roots.length <= 4)
  let sum = 0
  for (const c of roots) {
    argsCount = flagCount = 0
    const subtotal = visit(root, c, 1)
    const first = c.arguments?.find((arg) => arg.name.value === 'first')
    const rows = first ? valueFromASTUntyped(first.value, vars) : 1
    sum += subtotal - 23 * Math.min(argsCount, flagCount) * rows
  }
  assert.ok(count <= 80 && depth <= 3)
  return sum
}

const examples = {
  exchange: 572,
  token: 1315,
  portfolio: 774,
  block: 377,
  filtered: 1453,
  ceiling: 2500,
}
const source = (k) => file('examples/' + k + '.graphql')
for (const [k, want] of Object.entries(examples)) {
  const cost = price(source(k))
  console.log('  ' + k + ': ' + cost + ' / 2500')
  assert.equal(cost, want)
}
assert.equal(price(source('ceiling'), { headers: 62 }), 2504)

// Each sample selects every scalar in a row and every PageInfo field.
const all = (type) => Object.keys(schema.getType(type).getFields()).join(' ')
const who = JSON.parse(file('checks/fixtures/address-v0.json')).valid[0].publicKey
const acct = 'account:"' + who + '"'
function page(k, n, filters = '') {
  const type = getNamedType(root.getFields()[k].type).name.replace(/Page$/, '')
  return (
    '{' +
    k +
    '(first:' +
    n +
    ' ' +
    filters +
    '){nodes{' +
    all(type) +
    '}pageInfo{' +
    all('PageInfo') +
    '}}}'
  )
}
const certificates = [
  ['blocks', '', 100, 1129],
  ['transactions', '', 46, 2467],
  ['balanceEvents', acct, 100, 2230],
  ['assetEvents', acct, 53, 2468],
  ['assetEvents', acct + ' assetId:7 kind:"transfer"', 44, 2478],
  ['assets', '', 88, 2493],
  ['assetBalances', acct, 100, 929],
]
for (const [k, filters, n, want] of certificates) {
  const got = price(page(k, n, filters))
  assert.equal(got, want, k)
  if (n < 100) assert.ok(price(page(k, n + 1, filters)) > 2500)
}
assert.equal(
  price('{ a:indexStatus { ...S } b:indexStatus { ...S } } fragment S on IndexStatus {chainName}'),
  42,
)
assert.equal(price('{transactions(first:95){nodes{argsTooLarge}}}'), 2492)
assert.equal(price('{transactions(first:2){nodes{argsTooLarge args}}}'), 76)
assert.equal(price('{ blocks(first:2){ x:nodes{hash} y:nodes{number} } }'), 31)
assert.equal(price('{m:asset(assetId:1){name @include(if:false) name}}'), 22)
console.log(
  'PASS Cost | 7 full-row certificates, exact boundary, aliases, repeated fragments and directives',
)
