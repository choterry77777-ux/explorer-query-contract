import { readFileSync } from 'node:fs'

// The same checked-in PREPARE definitions drive psql and the wire protocol.
// Add the declaration's fixed casts once at startup. In particular, PostgreSQL
// needs explicit array types for unnest and types for nullable CASE guards.
function compile() {
  const bank = new Map()
  for (const file of ['reads', 'history']) {
    const source = readFileSync(new URL('../sql/' + file + '.sql', import.meta.url), 'utf8')
    const parts = source
      .replace(/^--.*$/gm, '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    for (const part of parts) {
      const m = /^PREPARE ([a-z_]+)\(([a-z, \[\]]+)\) AS\s+([\s\S]+)$/.exec(part)
      if (!m || bank.has(m[1]) || !/^\(?SELECT\s/i.test(m[3])) throw Error('Invalid statement')
      const [, name, decl, body] = m
      const types = decl.split(',').map((s) => s.trim())
      if (!types.every((s) => /^(?:text|smallint|integer|bigint)(?:\[\])?$/.test(s)))
        throw Error('Invalid parameter type')
      const used = new Set()
      const text = body.replace(/\$(\d+)/g, (full, n) => {
        if (!types[Number(n) - 1]) throw Error('Invalid placeholder')
        used.add(n)
        return full + '::' + types[Number(n) - 1]
      })
      if (used.size !== types.length) throw Error('Missing placeholder')
      bank.set(name, { name, text, arity: types.length })
    }
  }
  if (bank.size !== 31) throw Error('Incomplete SQL bank')
  return bank
}
const bank = compile()
export function statement(id, values) {
  const sql = bank.get(id)
  if (!sql || values.length !== sql.arity || values.includes(undefined))
    throw Error('Invalid statement arguments')
  return { name: sql.name, text: sql.text, values }
}
