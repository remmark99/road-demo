const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

// Журнал действий администратора: строка журнала, разбор адреса и устойчивость
// записи. Паттерн загрузки тот же, что в «redacted-vault-secret»-users-api.test.cjs.
function load(file) {
    const module = { exports: {} }
    const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    new Function('require', 'module', 'exports', code)((id) => {
        throw new Error(`Unexpected import: ${id}`)
    }, module, module.exports)
    return module.exports
}

const { auditRow, clientIp, denialMessage, writeAudit } = load('lib/audit/log.ts')

const ACTOR = { id: 'a1b2c3d4-1111-4111-8111-111111111111', email: 'admin@example.test' }
const forwarded = (value) => new Request('http://localhost/api/admin/users', { headers: { 'x-forwarded-for': value } })

test('auditRow fills the defaults the table expects', () => {
    assert.deepEqual(auditRow({ actor: ACTOR, action: 'setting.reset', objectType: 'setting' }), {
        actor_id: ACTOR.id,
        actor_email: ACTOR.email,
        action: 'setting.reset',
        object_type: 'setting',
        object_id: null,
        object_label: null,
        details: {},
        result: 'success',
        error: null,
        ip: null,
        user_agent: null,
    })
})

test('clientIp takes the first x-forwarded-for hop and drops values inet would reject', () => {
    assert.equal(clientIp(forwarded('203.0.113.7, 10.0.0.1')), '203.0.113.7')
    assert.equal(clientIp(forwarded('2a00:1370::1')), '2a00:1370::1')
    assert.equal(clientIp(forwarded('not-an-ip')), null)
    assert.equal(clientIp(forwarded('999.0.0.1')), null)
    assert.equal(clientIp(), null)
})

test('denialMessage reuses the refusal text the administrator saw', async () => {
    assert.equal(await denialMessage(new Response(JSON.stringify({ error: 'Нет доступа' }), { status: 403 })), 'Нет доступа')
    assert.equal(await denialMessage(new Response('not json', { status: 500 })), null)
})

test('writeAudit inserts the entry into admin_audit_log with request context', async () => {
    const inserts = []
    const client = {
        from(table) {
            return {
                insert(row) {
                    inserts.push({ table, row })
                    return Promise.resolve({ error: null })
                },
            }
        },
    }

    await writeAudit(client, {
        actor: ACTOR,
        action: 'user.update',
        objectType: 'user',
        objectId: 'b2c3d4e5-2222-4222-8222-222222222222',
        objectLabel: 'target@example.test',
        details: { before: { role: 'user' }, after: { role: 'admin' } },
        request: new Request('http://localhost/api/admin/users', {
            headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'curl/8.0' },
        }),
    })

    assert.equal(inserts.length, 1)
    assert.equal(inserts[0].table, 'admin_audit_log')
    assert.equal(inserts[0].row.action, 'user.update')
    assert.equal(inserts[0].row.object_id, 'b2c3d4e5-2222-4222-8222-222222222222')
    assert.equal(inserts[0].row.object_label, 'target@example.test')
    assert.equal(inserts[0].row.ip, '203.0.113.7')
    assert.equal(inserts[0].row.user_agent, 'curl/8.0')
    assert.deepEqual(inserts[0].row.details.before, { role: 'user' })
    assert.deepEqual(inserts[0].row.details.after, { role: 'admin' })
})

test('a journal that cannot be written must not break the action it records', async () => {
    const client = {
        from() {
            return {
                insert() {
                    return { then(resolve) { resolve({ error: { message: 'relation "admin_audit_log" does not exist' } }) } }
                },
            }
        },
    }
    const logged = []
    const original = console.error
    console.error = (...args) => logged.push(args)
    try {
        await writeAudit(client, { actor: ACTOR, action: 'user.delete', objectType: 'user' })
    } finally {
        console.error = original
    }

    assert.equal(logged.length, 1)
    assert.match(String(logged[0][1].message), /does not exist/)
})
