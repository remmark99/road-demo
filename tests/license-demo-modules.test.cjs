const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')

test('license API only returns signed modules even with legacy demo settings', async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../app/api/license/route.ts'), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  let license = { modules: ['stops'], max_active_stops: 30 }
  const api = {}
  new Function('require', 'exports', 'process', code)(id => {
    if (id === '@/lib/license') return { getActiveLicense: () => license }
    if (id === 'next/server') return { NextResponse: Response }
    throw Error(id)
  }, api, { env: { LICENSE_DEMO_MODULES: 'roads,memorials' } })
  const signed = await (await api.GET()).json()
  assert.deepEqual(signed.modules, ['stops'])
  assert.equal(signed.max_active_stops, 30)
  assert.equal(signed.demo_modules, undefined)
  license = null
  assert.equal((await api.GET()).status, 403)
})
