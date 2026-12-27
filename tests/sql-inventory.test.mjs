import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

test('Each SQL file has a deployment context in sql/README.md', () => {
  const root = new URL('../sql/', import.meta.url)
  const files = readdirSync(root, {recursive:true}).map(f => f.replaceAll('\\','/')).filter(f => /\.p?sql$/.test(f))
  const documented = Array.from(readFileSync(new URL('README.md', root),'utf8').matchAll(/`([\w./-]+\.p?sql)`/g), m => m[1])
  assert.deepEqual(files.sort(), [...new Set(documented)].sort())
})
