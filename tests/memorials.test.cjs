const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
function load(file, mocks = {}) {
  const absolute = path.resolve(__dirname, '..', file)
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', code)(id => {
    if (id in mocks) return mocks[id]
    if (id.startsWith('.')) return load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(absolute), id + '.ts')), mocks)
    return require(id)
  }, module, module.exports)
  return module.exports
}

const licenseModules = load("lib/license-modules.ts")
test("Пилот назначается только при наличии права на сервере", () => {
  const { licensedCatalog, partitionModules } = licenseModules
  const pilot = ["stops", "memorials"]
  assert.deepEqual(licensedCatalog(pilot).at(-1), { id: "memorials", name: "Мемориалы" })
  assert.deepEqual(partitionModules(["memorials"], ["stops"]).outsideLicense, ["memorials"])
  assert.deepEqual(partitionModules(["memorials"], pilot).allowed, ["memorials"])
})

const loadAccess = require('./load-module-access.cjs')
function fixture({ signed, assigned, role = 'user', restricted = false, guest = false }) {
  const db = {
    auth: { getUser: () => ({data:{user: guest ? null : {id: 'operator', app_metadata: restricted ? {access_scope:'stop_sensors'} : {}}}}) },
    from: () => db, select: () => db, eq: () => db,
    single: () => ({data:{role, modules: assigned}}),
  }
  return loadAccess({
    '@/lib/supabase/server': {createClient: () => db},
    '@/lib/license': {getActiveLicense: () => signed ? { modules: signed } : null},
  }).requireModuleAccess
}

test('Профиль, сессия и подписанное право проверяются совместно', async () => {
  const both = { signed: ['memorials'], assigned: ['memorials'] }
  for (const [override, status] of [[{guest:true},401], [{restricted:true},403], [{assigned:[]},403],
    [{signed:['stops']},403], [{signed:null},503], [{role:'admin',assigned:[]},403]]) {
    const access = await fixture({...both,...override})('memorials')
    assert.equal(access.response.status, status)
  }
  assert.equal((await fixture(both)('memorials')).allowed, true)
  assert.equal((await fixture(both)('memorials','admin')).allowed, false)
  const admin = fixture({...both,role:'admin',assigned:[]})
  assert.equal((await admin('memorials','profile-or-admin')).allowed,true)
  assert.equal((await admin('stops','profile-or-admin')).allowed,false)
  assert.deepEqual((await fixture({...both,assigned:['roads','memorials']})()).modules,['memorials'])
})
