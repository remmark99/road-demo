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

const { memorialSource } = load("lib/memorial-source.ts")
const { memorialCameras } = load("lib/memorials.ts")
const licenseModules = load("lib/license-modules.ts")
test("Три ракурса, основная камера первая", () => {
  assert.deepEqual(memorialCameras.map(c => memorialSource([c.id, "index.m3u8"])),
    ["4pod_2", "4pod", "6pod"].map(n => "https://flussonic.tele-plus.ru/Gagarina_30_" + n + "/index.m3u8"))
})
test("Только разрешённые плейлисты и свежие сегменты", () => {
  const segment = "main/tracks-v1/2026/12/26/18/40/11-06000.ts".split("/")
  const now = Date.parse("2026-12-26T18:40:50Z")
  assert.ok(memorialSource(segment, now))
  assert.equal(memorialSource(segment, now + 600000), null)
  for (const id of ["other", "__proto__", "constructor", ".."]) assert.equal(memorialSource([id, "index.m3u8"]), null)
  assert.equal(memorialSource(["main","tracks-v1/mono.ts.m3u8"]), null)
  assert.equal(memorialSource(["main","..","index.m3u8"]), null)
  assert.ok(memorialSource(["main","tracks-v1","mono.ts.m3u8"]))
})

test("Доступ к видео требует лицензию, профиль и авторизацию одновременно", async t => {
  const old = process.env.LICENSE_DEMO_MODULES
  t.after(() => { if (old === undefined) delete process.env.LICENSE_DEMO_MODULES; else process.env.LICENSE_DEMO_MODULES = old })
  let license = null, user = null, modules = []
  const db = {
    auth: { getUser: async () => ({ data: { user } }) },
    from: () => db, select: () => db, eq: () => db, single: async () => ({ data: { modules } }),
  }
  const { GET } = load("app/api/memorials/[...path]/route.ts", {
    "@/lib/access-scope": load("lib/access-scope.ts"),
    "@/lib/license": { getActiveLicense: () => license },
    "@/lib/license-modules": licenseModules,
    "@/lib/memorial-source": { memorialSource },
    "@/lib/supabase/server": { createClient: async () => db },
  })
  let playlist = "#EXTM3U\ntracks-v1/mono.ts.m3u8"
  const upstream = t.mock.method(global, "fetch", async () => new Response(playlist))
  const get = () => GET(new Request("https://example.test"), { params: Promise.resolve({path: ["main","index.m3u8"]}) })
  process.env.LICENSE_DEMO_MODULES = "memorials"
  assert.equal((await get()).status, 403)
  license = { modules: ["stops"] }
  assert.equal((await get()).status, 401)
  user = { id: "operator" }
  assert.equal((await get()).status, 403)
  modules = ["memorials"]
  user.app_metadata = { access_scope: "stop_sensors" }
  assert.equal((await get()).status, 403)
  user.app_metadata = {}
  delete process.env.LICENSE_DEMO_MODULES
  assert.equal((await get()).status, 403)
  assert.equal(upstream.mock.callCount(), 0)
  process.env.LICENSE_DEMO_MODULES = "memorials"
  assert.equal((await get()).status, 200)
  delete process.env.LICENSE_DEMO_MODULES
  license.modules.push("memorials")
  assert.equal((await get()).status, 200)
  playlist = "#EXTM3U\nhttps://example.test/other"
  assert.equal((await get()).status, 502)
})

test("Пилот назначается только при наличии права на сервере", () => {
  const { licensedCatalog, partitionModules, withDemoModules } = licenseModules
  const pilot = withDemoModules(["stops"], "memorials").modules
  assert.deepEqual(licensedCatalog(pilot).at(-1), { id: "memorials", name: "Мемориалы" })
  assert.deepEqual(partitionModules(["memorials"], ["stops"]).outsideLicense, ["memorials"])
  assert.deepEqual(partitionModules(["memorials"], pilot).allowed, ["memorials"])
})
