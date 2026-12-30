import { readFileSync, readdirSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import {
  buildSchema,
  assertValidSchema,
  isObjectType,
  isListType,
  getNullableType,
  parse,
  validate,
  getNamedType,
  version,
} from 'graphql'

export const file = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
export const schema = buildSchema(file('schema.graphql'))
assertValidSchema(schema)
assert.equal(version, '17.2.0')
assert.equal(process.versions.node.split('.')[0], '22', 'Use Node 22')
assert.equal(schema.getMutationType() ?? null, null)
assert.equal(schema.getSubscriptionType() ?? null, null)
const txFields = schema.getType('Transaction').getFields()
assert.equal(String(txFields.args.type), 'JSONText')
assert.equal(String(txFields.argsTooLarge.type), 'Boolean!')
const roots = schema.getQueryType().getFields()
const pages = {
  blocks: 'Block',
  transactions: 'Transaction',
  balanceEvents: 'BalanceEvent',
  assetEvents: 'AssetEvent',
  assets: 'Asset',
  assetBalances: 'AssetBalance',
}
const single = {
  indexStatus: 'IndexStatus',
  block: 'Block',
  asset: 'Asset',
  transaction: 'Transaction',
}
assert.deepEqual(Object.keys(roots).sort(), Object.keys({ ...pages, ...single }).sort())
for (const [k, v] of Object.entries(single)) assert.equal(String(roots[k].type), v)
for (const [k, v] of Object.entries(pages)) {
  const f = roots[k]
  assert.equal(String(f.type), v + 'Page!')
  const first = f.args.find((a) => a.name === 'first')
  assert.equal(String(first.type), 'Int!')
  assert.equal(first.astNode.defaultValue, undefined)
  assert.equal(String(f.args.find((a) => a.name === 'after').type), 'Cursor')
  const fields = getNamedType(f.type).getFields()
  assert.equal(String(fields.nodes.type), '[' + v + '!]!')
  assert.equal(String(fields.pageInfo.type), 'PageInfo!')
}
let lists = 0
for (const type of Object.values(schema.getTypeMap())) {
  if (type.name.startsWith('__') || !isObjectType(type)) continue
  for (const f of Object.values(type.getFields())) {
    if (isListType(getNullableType(f.type))) {
      assert.equal(f.name, 'nodes')
      assert.ok(Object.values(pages).includes(type.name.replace(/Page$/, '')))
      lists++
    }
    assert.notEqual(getNamedType(f.type).name, 'Float')
    if (['amount', 'balance', 'fee', 'tip', 'supply', 'minBalance', 'nonce'].includes(f.name))
      assert.equal(getNamedType(f.type).name, 'IntegerString')
  }
}
assert.equal(lists, 6)
const examples = readdirSync(new URL('../examples/', import.meta.url))
  .filter((x) => x.endsWith('.graphql'))
  .sort()
assert.equal(examples.length, 6)
for (const p of examples) {
  const doc = parse(file('examples/' + p))
  assert.deepEqual(
    validate(schema, doc).map((e) => e.message),
    [],
    p,
  )
  assert.equal(doc.definitions.filter((d) => d.kind === 'OperationDefinition').length, 1)
}
console.log(
  'PASS GraphQL.js ' + version + ' | valid SDL, 10 query roots, 6 bounded lists, 6 valid documents',
)
