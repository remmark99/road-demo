const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')

const root = path.resolve(__dirname, '..')
const SELF_ID = 'a1b2c3d4-1111-4111-8111-111111111111'
const TARGET_ID = 'b1c2d3e4-2222-4222-8222-222222222222'

function buildLoader(mocks, env) {
  const cache = new Map()
  function resolveLocal(fromDir, spec) {
    const base = spec.startsWith('@/') ? path.join(root, spec.slice(2)) : path.resolve(fromDir, spec)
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
    const { outputText } = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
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
  return { loadTs, runWithEnv }
}

function harness({
  authenticated = true,
  role = 'admin',
  currentPassword = 'OldPassword123',
  targetExists = true,
} = {}) {
  const env = {
    SUPABASE_INTERNAL_URL: 'http://vector125-supabase:8000',
    NEXT_PUBLIC_SUPABASE_COOKIE_NAME: 'sb-vector125-auth-token',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  }
  const cookies = authenticated ? [{ name: env.NEXT_PUBLIC_SUPABASE_COOKIE_NAME, value: 'test-session' }] : []
  const updatedSelfPasswords = []
  const adminResetCalls = []
  const auditRows = []

  const mocks = {
    '@/lib/license': { getActiveLicense: () => ({ modules: ['stops'] }) },
    'next/server': {
      NextResponse: {
        json: (body, options = {}) => ({
          status: options.status ?? 200,
          body,
          clone: () => ({ json: async () => body }),
        }),
      },
    },
    'next/headers': { cookies: async () => ({ getAll: () => cookies, set() {} }) },
    '@supabase/ssr': {
      createServerClient(_url, _key, options) {
        return {
          auth: {
            async getUser() {
              const name = options.cookieOptions?.name || 'sb-vector125-supabase-auth-token'
              const hasSession = options.cookies.getAll().some((c) => c.name === name)
              return {
                data: { user: hasSession ? { id: SELF_ID, email: 'user@admsurgut.ru' } : null },
                error: null,
              }
            },
            async updateUser({ password }) {
              updatedSelfPasswords.push(password)
              return { data: { user: { id: SELF_ID } }, error: null }
            },
          },
        }
      },
    },
    '@supabase/supabase-js': {
      createClient(_url, key) {
        if (key === env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
          return {
            auth: {
              async signInWithPassword({ email, password }) {
                if (email === 'user@admsurgut.ru' && password === currentPassword) {
                  return { data: { user: { id: SELF_ID } }, error: null }
                }
                return { data: { user: null }, error: { message: 'Invalid login credentials', status: 400 } }
              },
            },
          }
        }
        return {
          from(table) {
            if (table === 'admin_audit_log') {
              return {
                insert(row) {
                  auditRows.push(row)
                  return { then(resolve) { resolve({ data: null, error: null }) } }
                },
              }
            }
            let lookupId = null
            const q = {
              select() { return q },
              eq(_col, val) { lookupId = val; return q },
              async maybeSingle() {
                if (String(lookupId).toLowerCase() === SELF_ID) {
                  return { data: { id: SELF_ID, role, email: 'admin@admsurgut.ru' }, error: null }
                }
                if (targetExists && String(lookupId).toLowerCase() === TARGET_ID) {
                  return { data: { id: TARGET_ID, role: 'user', email: 'operator@admsurgut.ru' }, error: null }
                }
                return { data: null, error: null }
              },
            }
            return q
          },
          auth: {
            admin: {
              async updateUserById(id, payload) {
                adminResetCalls.push({ id, payload })
                return { data: { user: { id } }, error: null }
              },
            },
          },
        }
      },
    },
  }

  const { loadTs, runWithEnv } = buildLoader(mocks, env)
  const selfRoute = loadTs('app/api/settings/password/route.ts')
  const adminRoute = loadTs('app/api/admin/users/route.ts')
  const rules = loadTs('lib/profile/password.ts')
  const present = loadTs('lib/audit/present.ts')

  const makeReq = (body) => ({
    url: 'http://localhost/api/test',
    headers: { get: () => null },
    json: async () => body,
  })

  return {
    rules,
    present,
    updatedSelfPasswords,
    adminResetCalls,
    auditRows,
    changeSelf: (body) => runWithEnv(() => selfRoute.POST(makeReq(body))),
    adminPatch: (body) => runWithEnv(() => adminRoute.PATCH(makeReq(body))),
  }
}

test('self-service password change enforces authentication, current password check, and confirmation match', async () => {
  const anon = harness({ authenticated: false })
  assert.equal((await anon.changeSelf({ currentPassword: 'a', newPassword: 'NewPassword1', confirmPassword: 'NewPassword1' })).status, 401)

  const h = harness({ currentPassword: 'TempPassword2026' })

  // Несовпадение повтора
  const mismatch = await h.changeSelf({
    currentPassword: 'TempPassword2026',
    newPassword: 'MyNewPassword1',
    confirmPassword: 'MyNewPassword2',
  })
  assert.equal(mismatch.status, 400)
  assert.match(mismatch.body.error, /не совпадают/)
  assert.equal(h.updatedSelfPasswords.length, 0)

  // Совпадение со старым паролем
  const same = await h.changeSelf({
    currentPassword: 'TempPassword2026',
    newPassword: 'TempPassword2026',
    confirmPassword: 'TempPassword2026',
  })
  assert.equal(same.status, 400)
  assert.match(same.body.error, /отличаться/)

  // Неверный текущий пароль
  const wrongCurrent = await h.changeSelf({
    currentPassword: 'WrongPassword!',
    newPassword: 'MyNewPassword1',
    confirmPassword: 'MyNewPassword1',
  })
  assert.equal(wrongCurrent.status, 400)
  assert.equal(wrongCurrent.body.error, 'Неверный текущий пароль')
  assert.equal(h.updatedSelfPasswords.length, 0)

  // Успешная смена пароля
  const ok = await h.changeSelf({
    currentPassword: 'TempPassword2026',
    newPassword: 'MyNewPassword1',
    confirmPassword: 'MyNewPassword1',
  })
  assert.equal(ok.status, 200)
  assert.deepEqual(h.updatedSelfPasswords, ['MyNewPassword1'])
})

test('administrator password reset checks admin rights, updates Auth user, and journals without exposing password', async () => {
  const nonAdmin = harness({ role: 'user' })
  assert.equal((await nonAdmin.adminPatch({ id: TARGET_ID, password: 'ResetPassword1' })).status, 403)

  const missingTarget = harness({ targetExists: false })
  const r404 = await missingTarget.adminPatch({ id: TARGET_ID, password: 'ResetPassword1' })
  assert.equal(r404.status, 404)
  assert.equal(missingTarget.auditRows[0].action, 'user.password_reset')
  assert.equal(missingTarget.auditRows[0].result, 'error')

  const h = harness()
  const badShort = await h.adminPatch({ id: TARGET_ID, password: '123' })
  assert.equal(badShort.status, 400)
  assert.equal(h.adminResetCalls.length, 0)

  const ok = await h.adminPatch({ id: TARGET_ID.toUpperCase(), password: 'NewSecretPassword99' })
  assert.equal(ok.status, 200)
  assert.deepEqual(h.adminResetCalls, [{ id: TARGET_ID, payload: { password: 'NewSecretPassword99' } }])

  const lastAudit = h.auditRows.at(-1)
  assert.equal(lastAudit.action, 'user.password_reset')
  assert.equal(lastAudit.result, 'success')
  assert.equal(lastAudit.object_label, 'operator@admsurgut.ru')
  // Пароль никогда не попадает в JSON журнала действий
  assert.equal(JSON.stringify(lastAudit).includes('NewSecretPassword99'), false)

  const formatted = h.present.formatAuditChange(lastAudit)
  assert.equal(formatted.after, 'Задан новый пароль')
})
