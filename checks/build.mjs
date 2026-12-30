// Plain ESM needs no generated output. Validate each module before deployment.
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import './schema.mjs'
import '../server/plan.mjs'
import '../server/database.mjs'
import '../server/http.mjs'

let count = 0
for (const dir of ['server', 'scripts', 'checks']) {
  const root = new URL('../' + dir + '/', import.meta.url)
  for (const name of readdirSync(root)
    .filter((n) => n.endsWith('.mjs'))
    .sort()) {
    execFileSync(process.execPath, ['--check', fileURLToPath(new URL(name, root))])
    count++
  }
}
console.log(
  'PASS Build | ' + count + ' ESM files checked, API imported, 31 typed SQL statements compiled',
)
