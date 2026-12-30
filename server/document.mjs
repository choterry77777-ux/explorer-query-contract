import { Lexer, Source, TokenKind, parse, visit } from 'graphql'
import { checkLimit, reject, requireValue, Refusal } from './errors.mjs'

const shape = (n, max, bound) => checkLimit(n, max, 'DOCUMENT_LIMIT', bound)
const valid = (ok) => requireValue(ok, 'INVALID_QUERY')

function parseBounded(source) {
  try {
    const input = new Source(source)
    const lexer = new Lexer(input)
    let count = 0,
      nesting = 0
    const delimiters = []
    for (let token; (token = lexer.advance()).kind !== TokenKind.EOF; ) {
      shape(++count, 1024, 'tokens')
      switch (token.kind) {
        case '(':
        case '[':
        case '{':
          delimiters.push(token.kind)
          shape(++nesting, 24, 'delimiters')
          break
        case ')':
        case ']':
        case '}':
          valid(delimiters.pop() === { ')': '(', ']': '[', '}': '{' }[token.kind])
          --nesting
      }
    }
    valid(!nesting)
    return parse(input, { maxTokens: 1024, noLocation: true })
  } catch (e) {
    if (e instanceof Refusal) throw e
    reject('INVALID_QUERY')
  }
}

// Count the syntax once, independently of whether any occurrence will run.
function definitions(doc, name) {
  const fragments = new Map(),
    refs = new Map()
  let query,
    aliases = 0,
    syntax = 0
  for (const def of doc.definitions) {
    if (def.kind === 'OperationDefinition') {
      if (query) reject('BATCH_DISABLED', 1, 2)
      if (def.operation !== 'query') reject('QUERY_ONLY')
      shape(def.variableDefinitions?.length ?? 0, 32, 'variables')
      query = def
    } else if (def.kind === 'FragmentDefinition') {
      const key = def.name.value
      valid(!fragments.has(key))
      fragments.set(key, def)
      shape(fragments.size, 16, 'fragmentDefinitions')
    } else reject('QUERY_ONLY')

    const adjacent = []
    refs.set(def, adjacent)
    visit(def, {
      Directive(n) {
        if (!['skip', 'include'].includes(n.name.value)) reject('DIRECTIVE_DISABLED')
      },
      SelectionSet(n) {
        shape((syntax += n.selections.length), 160, 'syntaxSelections')
      },
      Field(n) {
        if (n.alias) shape(++aliases, 16, 'aliases')
        if (['__schema', '__type'].includes(n.name.value)) reject('INTROSPECTION_DISABLED')
        if (
          [
            'blocks',
            'transactions',
            'balanceEvents',
            'assetEvents',
            'assets',
            'assetBalances',
          ].includes(n.name.value)
        ) {
          const first = n.arguments?.find((a) => a.name.value === 'first')?.value
          if (!first || first.kind === 'NullValue') reject('PAGE_LIMIT', 100, undefined, 400, 'first')
          if (first.kind === 'IntValue') {
            const size = Number(first.value)
            if (size < 1 || size > 100) reject('PAGE_LIMIT', 100, size, 400, 'first')
          }
        }
      },
      FragmentSpread(n) {
        adjacent.push(n.name.value)
      },
    })
  }
  valid(query && (name === undefined || name === query.name?.value))
  // Check every definition, including unused ones. Memoize the longest chain
  // so repeated spreads cannot cause an exponential graph walk.
  const visiting = new Set(),
    depth = new Map()
  function longest(def) {
    valid(def && !visiting.has(def))
    if (depth.has(def)) return depth.get(def)
    visiting.add(def)
    let d = 0
    for (const next of refs.get(def)) d = Math.max(d, 1 + longest(fragments.get(next)))
    visiting.delete(def)
    shape(d, 12, 'spreadDepth')
    depth.set(def, d)
    return d
  }
  for (const def of doc.definitions) longest(def)
  return { query, fragments }
}

export function inspectDocument(source, name) {
  const document = parseBounded(source)
  const { query, fragments } = definitions(document, name)
  const fields = [],
    stack = []
  let expanded = 0,
    roots = 0
  function push(set, parent, conditions) {
    for (let i = set.selections.length - 1; i >= 0; i--)
      stack.push({ node: set.selections[i], parent, conditions })
  }
  push(query.selectionSet, null, [])
  while (stack.length) {
    const { node, parent, conditions } = stack.pop()
    shape(++expanded, 160, 'expandedSelections')
    if (node.kind !== 'Field') {
      const target = node.kind === 'InlineFragment' ? node : fragments.get(node.name.value)
      push(target.selectionSet, parent, node.directives?.length ? [...conditions, node] : conditions)
      continue
    }
    const depth = parent ? parent.depth + 1 : 1
    checkLimit(depth, 3, 'DEPTH_LIMIT', 'depth')
    if (!parent) checkLimit(++roots, 4, 'ROOT_LIMIT', 'roots')
    checkLimit(fields.length + 1, 80, 'FIELD_LIMIT', 'fields')
    const field = { node, parent, depth, conditions }
    fields.push(field)
    if (node.selectionSet) push(node.selectionSet, field, [])
  }
  return { document, query, fields }
}
