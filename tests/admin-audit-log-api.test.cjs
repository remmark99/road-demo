const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')
const { unzipSync, strFromU8 } = require('fflate')

const root = path.resolve(__dirname, '..')
const SELF_ID = 'a1b2c3d4-1111-4111-8111-111111111111'

const SAMPLE_ROWS = [
  {
    id: 12,
    created_at: '2026-12-05T14:30:00.000Z',
    actor_id: SELF_ID,
    actor_email: 'admin@admsurgut.ru',
    action: 'setting.update',
    object_type: 'setting',
    object_id: 'sensor_temp_min',
    object_label: 'Минимальная температура',
    details: { before: { value: null, source: 'env-default' }, after: { value: -5 } },
    result: 'success',
    error: null,
    source: 'admin-api',
    ip: '192.168.204.10',
    user_agent: 'Mozilla/5.0',
  },
  {
    id: 11,
    created_at: '2026-12-05T12:00:00.000Z',
    actor_id: SELF_ID,
    actor_email: 'victor@admsurgut.ru',
    action: 'user.update',
    object_type: 'user',
    object_id: 'b1c2d3e4-2222-4222-8222-222222222222',
    object_label: 'operator@admsurgut.ru',
    details: {
      before: { role: 'user', modules: [] },
      after: { role: 'user', modules: ['stops'] },
    },
    result: 'success',
    error: null,
    source: 'admin-api',
    ip: null,
    user_agent: null,
  },
  {
    id: 10,
    created_at: '2026-12-04T09:15:00.000Z',
    actor_id: SELF_ID,
    actor_email: 'admin@admsurgut.ru',
    action: 'setting.reset',
    object_type: 'setting',
    object_id: 'sensor_temp_min',
    object_label: 'Минимальная температура',
    details: { before: { value: -5, source: 'override' }, after: null },
    result: 'success',
    error: null,
    source: 'admin-api',
    ip: null,
    user_agent: null,
  },
  {
    id: 9,
    created_at: '2026-12-03T08:00:00.000Z',
    actor_id: SELF_ID,
    actor_email: 'admin@admsurgut.ru',
    action: 'user.delete',
    object_type: 'user',
    object_id: SELF_ID,
    object_label: 'admin@admsurgut.ru',
    details: {},
    result: 'error',
    error: 'Нельзя удалить собственную учётную запись',
    source: 'admin-api',
    ip: null,
    user_agent: null,
  },
]

function loadHarness({
  authenticated = true,
  role = 'admin',
  authError = null,
  profileError = null,
  auditError = null,
  rows = SAMPLE_ROWS,
} = {}) {
  const env = {
    SUPABASE_INTERNAL_URL: 'http://vector125-supabase:8000',
    NEXT_PUBLIC_SUPABASE_COOKIE_NAME: 'sb-vector125-auth-token',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  }
  const cookies = authenticated ? [{ name: env.NEXT_PUBLIC_SUPABASE_COOKIE_NAME, value: 'test-session' }] : []

  const service = {
    from(table) {
      if (table === 'profiles') {
        const q = {
          select() { return q },
          eq() { return q },
          async maybeSingle() {
            return { data: role === null ? null : { id: SELF_ID, role }, error: profileError }
          },
        }
        return q
      }
      assert.equal(table, 'admin_audit_log')
      let filtered = [...rows]
      let rangeBounds = null
      const q = {
        select() { return q },
        order() { return q },
        limit(n) {
          filtered = filtered.slice(0, n)
          return q
        },
        range(start, end) {
          rangeBounds = [start, end]
          return q
        },
        gte(col, val) {
          assert.equal(col, 'created_at')
          filtered = filtered.filter(r => Date.parse(r.created_at) >= Date.parse(val))
          return q
        },
        lt(col, val) {
          assert.equal(col, 'created_at')
          filtered = filtered.filter(r => Date.parse(r.created_at) < Date.parse(val))
          return q
        },
        eq(col, val) {
          filtered = filtered.filter(r => r[col] === val)
          return q
        },
        ilike(col, pattern) {
          const needle = pattern.replace(/%/g, '').toLowerCase()
          filtered = filtered.filter(r => String(r[col] ?? '').toLowerCase().includes(needle))
          return q
        },
        or(expr) {
          const m = expr.match(/%([^%]+)%/)
          const needle = (m ? m[1] : '').toLowerCase()
          filtered = filtered.filter(
            r =>
              String(r.object_id ?? '').toLowerCase().includes(needle) ||
              String(r.object_label ?? '').toLowerCase().includes(needle),
          )
          return q
        },
        then(resolve) {
          if (auditError) return resolve({ data: null, count: null, error: auditError })
          const total = filtered.length
          const pageData = rangeBounds ? filtered.slice(rangeBounds[0], rangeBounds[1] + 1) : filtered
          resolve({ data: pageData, count: total, error: null })
        },
      }
      return q
    },
  }

  class MockNextResponse {
    constructor(body, init = {}) {
      this.rawBody = body
      this.status = init.status ?? 200
      this.headers = new Headers(init.headers || {})
    }
    static json(body, init = {}) {
      const res = new MockNextResponse(JSON.stringify(body), init)
      res.body = body
      return res
    }
  }

  const cache = new Map()
  const mocks = {
    'next/server': { NextResponse: MockNextResponse },
    'next/headers': { cookies: async () => ({ getAll: () => cookies, set() {} }) },
    '@supabase/ssr': {
      createServerClient(url, key, options) {
        assert.equal(url, env.SUPABASE_INTERNAL_URL)
        assert.equal(key, env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
        return {
          auth: {
            async getUser() {
              const name = options.cookieOptions?.name || 'sb-vector125-supabase-auth-token'
              const hasSession = options.cookies.getAll().some(c => c.name === name)
              return { data: { user: hasSession ? { id: SELF_ID, email: 'admin@admsurgut.ru' } : null }, error: authError }
            },
          },
        }
      },
    },
    '@supabase/supabase-js': {
      createClient(url, key) {
        assert.equal(url, env.SUPABASE_INTERNAL_URL)
        assert.equal(key, env.SUPABASE_SERVICE_ROLE_KEY)
        return service
      },
    },
  }

  function resolveLocal(fromDir, spec) {
    const base = spec.startsWith('@/')
      ? path.join(root, spec.slice(2))
      : path.resolve(fromDir, spec)
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    }
    throw new Error(`Cannot resolve ${spec} from ${fromDir}`)
  }

  function loadTs(relPath) {
    const full = path.resolve(root, relPath)
    if (cache.has(full)) return cache.get(full).exports
    const mod = { exports: {} }
    cache.set(full, mod)
    const source = fs.readFileSync(full, 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    const localRequire = (spec) => {
      if (spec in mocks) return mocks[spec]
      if (spec.startsWith('@/') || spec.startsWith('.')) {
        return loadTs(path.relative(root, resolveLocal(path.dirname(full), spec)))
      }
      return require(spec)
    }
    const prev = {}
    for (const [k, v] of Object.entries(env)) { prev[k] = process.env[k]; process.env[k] = v }
    try {
      new Function('require', 'module', 'exports', outputText)(localRequire, mod, mod.exports)
    } finally {
      for (const k of Object.keys(env)) {
        if (prev[k] === undefined) delete process.env[k]
        else process.env[k] = prev[k]
      }
    }
    return mod.exports
  }

  const runWithEnv = async (fn) => {
    const prev = {}
    for (const [k, v] of Object.entries(env)) { prev[k] = process.env[k]; process.env[k] = v }
    try { return await fn() } finally {
      for (const k of Object.keys(env)) {
        if (prev[k] === undefined) delete process.env[k]
        else process.env[k] = prev[k]
      }
    }
  }

  const listRoute = loadTs('app/api/admin/audit-log/route.ts')
  const exportRoute = loadTs('app/api/admin/audit-log/export/route.ts')
  const present = loadTs('lib/audit/present.ts')

  const makeReq = (query = '') => ({
    url: `http://localhost/api/admin/audit-log${query}`,
    nextUrl: new URL(`http://localhost/api/admin/audit-log${query}`),
  })

  return {
    present,
    getList: (query = '') => runWithEnv(() => listRoute.GET(makeReq(query))),
    getExport: (query = '') => runWithEnv(() => exportRoute.GET(makeReq(query))),
  }
}

test('audit-log API rejects unauthenticated callers with 401 and non-admins with 403', async () => {
  const anon = loadHarness({ authenticated: false })
  assert.equal((await anon.getList()).status, 401)
  assert.equal((await anon.getExport()).status, 401)

  const regularUser = loadHarness({ role: 'user' })
  assert.equal((await regularUser.getList()).status, 403)
  assert.equal((await regularUser.getExport()).status, 403)
})

test('audit-log API returns 503 with migration hint when admin_audit_log table is missing', async () => {
  const missing = loadHarness({ auditError: { code: '42P01', message: 'relation "admin_audit_log" does not exist' } })
  const res = await missing.getList()
  assert.equal(res.status, 503)
  assert.match(res.body.error, /sql\/admin_audit_log\.sql/)
})

test('audit-log API paginates and filters by period, email search, action, and object', async () => {
  const h = loadHarness()

  const page1 = await h.getList('?page=0&pageSize=2')
  assert.equal(page1.status, 200)
  assert.equal(page1.body.total, 4)
  assert.equal(page1.body.rows.length, 2)
  assert.deepEqual(page1.body.actors, ['admin@admsurgut.ru', 'victor@admsurgut.ru'])
  assert.deepEqual(page1.body.settingObjects, [{ id: 'sensor_temp_min', label: 'Минимальная температура' }])

  const byEmail = await h.getList('?email=victor')
  assert.equal(byEmail.body.total, 1)
  assert.equal(byEmail.body.rows[0].actor_email, 'victor@admsurgut.ru')

  const byActionAndObject = await h.getList('?action=setting.reset&object=sensor_temp_min')
  assert.equal(byActionAndObject.body.total, 1)
  assert.equal(byActionAndObject.body.rows[0].id, 10)

  const byPeriod = await h.getList('?from=2026-12-05&to=2026-12-05')
  assert.equal(byPeriod.body.total, 2)

  const badFilter = await h.getList('?action=drop_database')
  assert.equal(badFilter.status, 400)
})

test('audit-log Excel export produces a valid .xlsx workbook containing formatted before/after changes', async () => {
  const h = loadHarness()
  const res = await h.getExport('?from=2026-12-04&to=2026-12-05')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /spreadsheetml\.sheet/)
  assert.match(decodeURIComponent(res.headers.get('content-disposition') || ''), /Журнал действий с 04\.12\.2026 по 05\.12\.2026\.xlsx/)

  const archive = unzipSync(new Uint8Array(res.rawBody))
  const sheetXml = strFromU8(archive['xl/worksheets/sheet1.xml'])
  assert.match(sheetXml, /Минимальная температура/)
  assert.match(sheetXml, /По умолчанию \(\.env\)/)
  assert.match(sheetXml, /Сброс к \.env/)
  assert.match(sheetXml, /Остановочные павильоны/)
})

test('stop audit shows actual changes, both rosters and pending admissions', async () => {
  const h = loadHarness()
  assert.equal((await h.getList('?objectType=stop&action=stop.activation')).status, 200)
  const change = h.present.formatAuditChange({
    action: 'stop.activation', object_type: 'stop', result: 'success',
    details: { enabled: [], disabled: [162],
      before: { revision: 1, active_stop_ids: [1, 162] },
      after: { revision: 2, active_stop_ids: [1], pending_stop_id: 3 } },
  })
  assert.match(change.summary, /Отключены — 162. Включены — нет/)
  assert.match(change.before, /1, 162/)
  assert.match(change.after, /Ожидает включения №3/)
})
