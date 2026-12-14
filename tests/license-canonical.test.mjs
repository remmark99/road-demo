// Канонизация подписи лицензии — сторона TS.
//
//   node --test tests/license-canonical.test.mjs
//
// Парный тест живёт в bus_stop_analytics/tests/test_license_canonical.py и читает
// ту же фикстуру. Обе реализации обязаны выдавать одни и те же байты: расхождение
// означает, что лицензия проходит на бэкенде и не проходит здесь.
//
// Фикстура tests/fixtures/license_canonical.json — копия файла из
// bus_stop_analytics/tests/fixtures/. Копии обязаны совпадать байт-в-байт.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

// lib/license.ts тянет node-модули (fs, path, crypto), поэтому в транспилированный
// код надо передать не только exports, но и require.
function loadVerifier(testRequire = require) {
    const exports = {}
    const code = ts.transpileModule(
        readFileSync(new URL('../lib/license.ts', import.meta.url), 'utf8'),
        {
            compilerOptions: {
                module: ts.ModuleKind.CommonJS,
                target: ts.ScriptTarget.ES2022,
                // Без него default-импорты fs/path/crypto разворачиваются в undefined,
                // и validateLicense падает на existsSync вместо проверки подписи.
                esModuleInterop: true,
            },
        }
    ).outputText
    new Function('exports', 'require', code)(exports, testRequire)
    return exports
}
const { canonicalJson, PUBLIC_KEY_HEX } = loadVerifier()

const fx = JSON.parse(readFileSync(new URL('./fixtures/license_canonical.json', import.meta.url), 'utf8'))

test('канонические байты совпадают с эталоном', () => {
    const out = Buffer.from(canonicalJson(fx.payload), 'utf-8')
    assert.equal(out.toString('hex'), fx.canonical_utf8_hex)
    assert.equal(out.length, fx.canonical_len)
})

test('подпись из фикстуры проверяется', () => {
    const der = Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(fx.test_public_key_hex, 'hex'),
    ])
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' })
    const valid = crypto.verify(
        null,
        Buffer.from(canonicalJson(fx.payload), 'utf-8'),
        key,
        Buffer.from(fx.signature_hex, 'hex')
    )
    assert.equal(valid, true)
})

test('подмена поля ломает подпись', () => {
    const der = Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(fx.test_public_key_hex, 'hex'),
    ])
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' })
    const tampered = { ...fx.payload, max_active_stops: 999 }
    const valid = crypto.verify(
        null,
        Buffer.from(canonicalJson(tampered), 'utf-8'),
        key,
        Buffer.from(fx.signature_hex, 'hex')
    )
    assert.equal(valid, false)
})

test('порядок ключей не влияет на байты', () => {
    const shuffled = Object.fromEntries(Object.entries(fx.payload).reverse())
    assert.notDeepEqual(Object.keys(shuffled), Object.keys(fx.payload))
    assert.equal(canonicalJson(shuffled), canonicalJson(fx.payload))
})

test('не-ASCII не экранируется', () => {
    // Главная причина, по которой фронт не мог проверить ни одну лицензию.
    const out = canonicalJson(fx.payload)
    assert.ok(out.includes('Администрация'))
    assert.ok(!out.includes('\\u04'))
})

test('после разделителей нет пробелов', () => {
    // Вторая причина: json.dumps в Python по умолчанию ставит пробелы.
    const out = canonicalJson(fx.payload)
    assert.ok(!out.includes('", "'))
    assert.ok(!out.includes('": '))
})

test('вложенные ключи сортируются рекурсивно', () => {
    assert.equal(
        canonicalJson({ b: 1, a: { z: 1, y: { x: 2, w: 3 } } }),
        '{"a":{"y":{"w":3,"x":2},"z":1},"b":1}'
    )
})

test('дробные числа отклоняются', () => {
    assert.throws(() => canonicalJson({ max_active_stops: 30.5 }), /Дробные числа/)
})

test('неподдерживаемый тип отклоняется', () => {
    assert.throws(() => canonicalJson({ f: () => 1 }), /Неподдерживаемый тип/)
})

test('null, bool и пустой массив', () => {
    assert.equal(
        canonicalJson({ a: null, b: true, c: false, d: [] }),
        '{"a":null,"b":true,"c":false,"d":[]}'
    )
})

test('порядок элементов массива сохраняется', () => {
    // modules не сортируется: порядок — часть подписанных данных.
    assert.equal(canonicalJson({ m: ['b', 'a'] }), '{"m":["b","a"]}')
})

// ── Пришпиленный боевой ключ ────────────────────────────────────────────────
// Открытая половина ключа подписи зашита в двух репозиториях. Эти тесты — сторожок
// на два случая: значения разъехались, или кто-то вернул скомпрометированный ключ.

test('пришпиленный публичный ключ совпадает с фикстурой', () => {
    // Тот же тест есть в bus_stop_analytics и читает ту же фикстуру.
    assert.equal(PUBLIC_KEY_HEX, fx.production_public_key_hex)
})

test('пришпиленный ключ — не отозванный', () => {
    // У старого ключа приватная половина выводилась из строки в репозитории.
    assert.notEqual(PUBLIC_KEY_HEX, fx._revoked_public_key_hex)
})

test('пришпиленный ключ разбирается как ключ Ed25519', () => {
    const raw = Buffer.from(PUBLIC_KEY_HEX, 'hex')
    assert.equal(raw.length, 32)
    const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw])
    assert.doesNotThrow(() => crypto.createPublicKey({ key: der, format: 'der', type: 'spki' }))
})

// Exercise the file verifier with in-memory files and an ephemeral public key.
test('verification rejects signed malformed envelopes and hybrids before projection', () => {
    const keys = crypto.generateKeyPairSync('ed25519')
    let file
    const api = loadVerifier(id => id === 'fs' ? {existsSync:()=>true,readFileSync:()=>JSON.stringify(file)} :
        id === 'crypto' ? {...crypto, createPublicKey:()=>keys.publicKey} : require(id))
    const payload = {...fx.payload,expires_at:'2099-01-01T00:00:00Z'}
    const sign = p => ({payload:p,signature:crypto.sign(null,Buffer.from(canonicalJson(p)),keys.privateKey).toString('hex')})
    file=sign(payload);assert.deepEqual(api.validateLicense('memory'),payload)
    file.signature+='zz';assert.throws(()=>api.validateLicense('memory'))
    for (const extra of [{stop_scope:{}},{license_id:null},{max_active_stops:0},{modules:['roads']}]) {
        file=sign({...payload,...extra});assert.throws(()=>api.validateLicense('memory'))
    }
    file=sign(payload);file.payload.max_active_stops++;assert.throws(()=>api.validateLicense('memory'),/signature/i)
})

const hostFile = '/run/license-host/hardware-id'
const hostA = 'dmi-v1:' + 'a'.repeat(64)
const hostB = 'dmi-v1:' + 'b'.repeat(64)

function installation(hardware_id, host, fields = {}) {
    const keys = crypto.generateKeyPairSync('ed25519')
    const payload = {...fx.payload, hardware_id, expires_at:'2099-01-01T00:00:00Z', ...fields}
    const envelope = {payload, signature:crypto.sign(null, Buffer.from(canonicalJson(payload)), keys.privateKey).toString('hex')}
    const fs = {
        existsSync: p => p === 'memory' || (p === hostFile && host !== undefined),
        readFileSync(p, encoding) {
            if (p === 'memory') return JSON.stringify(envelope)
            assert.equal(p, hostFile)
            if (host === undefined) throw new Error('not mounted')
            return encoding ? Buffer.from(host).toString(encoding) : Buffer.from(host)
        },
    }
    const recreate = () => loadVerifier(id => id === 'fs' ? fs : id === 'crypto' ? {...crypto, createPublicKey:()=>keys.publicKey} : require(id))
    return {recreate, setHost: value => { host = value }}
}

test('bound 106-stop license still switches membership without changing its signed digest', async () => {
    const verifier = installation(hostA, hostA, {modules:['stops'], max_active_stops:106}).recreate()
    const payload = verifier.validateLicense('memory')
    const ids = Array.from({length:106}, (_, i) => i + 1)
    const snapshot = {license_id:payload.license_id, digest:crypto.createHash('sha256').update(canonicalJson(payload)).digest('hex'),
        revision:1, active_stop_ids:ids, draining:false, pending_stop_id:null}
    const code = ts.transpileModule(readFileSync(new URL('../lib/live-stop-scope.ts', import.meta.url), 'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText
    const scope = {}
    new Function('exports','require',code)(scope, id => id.endsWith('/license') ? {...verifier, validateLicense:()=>verifier.validateLicense('memory')} :
        id.startsWith('@/lib/notifications/') ? {createNotificationAdminClient:()=>({rpc:()=>({data:snapshot})})} : require(id))
    assert.deepEqual([...await scope.liveStopIds()], ids)
    Object.assign(snapshot, {revision:2, active_stop_ids:ids.slice(1), draining:true, pending_stop_id:107})
    assert.deepEqual([...await scope.liveStopIds()], ids.slice(1))
    Object.assign(snapshot, {revision:3, active_stop_ids:[...ids.slice(1),107], draining:false, pending_stop_id:null})
    assert.deepEqual([...await scope.liveStopIds()], [...ids.slice(1),107])
})

test('a matching malformed ID is not a hardware binding', () => {
    for (const invalid of ['', hostA+'\n', hostA.toUpperCase(), hostA.slice(0,-1)]) {
        assert.throws(() => installation(invalid, invalid).recreate().validateLicense('memory'), /hardware/i)
    }
})

test('strict and malformed customer settings reject unbound licenses; normal mode permits them', t => {
    const old = process.env.LICENSE_REQUIRE_HARDWARE_BINDING
    t.after(() => {
        if (old === undefined) delete process.env.LICENSE_REQUIRE_HARDWARE_BINDING
        else process.env.LICENSE_REQUIRE_HARDWARE_BINDING = old
    })
    const verifier = installation(null, undefined).recreate()
    for (const value of ['1', 'typo', '', ' 0']) {
        process.env.LICENSE_REQUIRE_HARDWARE_BINDING = value
        assert.throws(() => verifier.validateLicense('memory'), /hardware/i)
    }
    process.env.LICENSE_REQUIRE_HARDWARE_BINDING = '0'
    assert.equal(verifier.validateLicense('memory').hardware_id, null)
    delete process.env.LICENSE_REQUIRE_HARDWARE_BINDING
    assert.equal(verifier.validateLicense('memory').hardware_id, null)
})

test('license API never caches either a bound grant or a host mismatch', async t => {
    const old = process.env.LICENSE_FILE
    process.env.LICENSE_FILE = 'memory'
    t.after(() => { if (old === undefined) delete process.env.LICENSE_FILE; else process.env.LICENSE_FILE = old })
    t.mock.method(console, 'error', () => {})
    const install = installation(hostA, hostA)
    const api = install.recreate()
    const code = ts.transpileModule(readFileSync(new URL('../app/api/license/route.ts', import.meta.url), 'utf8'),
        {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const route = {}
    new Function('exports','require',code)(route, id => id === '@/lib/license' ? api : id === 'next/server' ? {NextResponse:Response} :
        id === '@/lib/license-modules' ? require('../lib/license-modules.ts') : require(id))
    for (const [host, status] of [[hostA, 200], [hostB, 403]]) {
        install.setHost(host)
        const response = await route.GET()
        assert.equal(response.status, status)
        assert.match(response.headers.get('cache-control') ?? '', /no-store/)
        const body = await response.json()
        assert.equal(body.valid, status === 200)
        if (status === 403) assert.deepEqual(body.modules, [])
    }
})

test('disabled legacy license check cannot grant a synthetic entitlement on the wrong host', t => {
    const previous = process.env.LICENSE_CHECK_ENABLED
    const previousFile = process.env.LICENSE_FILE
    process.env.LICENSE_FILE = 'memory'
    t.after(() => {
        if (previousFile === undefined) delete process.env.LICENSE_FILE
        else process.env.LICENSE_FILE = previousFile
        if (previous === undefined) delete process.env.LICENSE_CHECK_ENABLED
        else process.env.LICENSE_CHECK_ENABLED = previous
    })
    process.env.LICENSE_CHECK_ENABLED = 'false'
    t.mock.method(console, 'error', () => {})
    const install = installation(hostA, hostB)
    assert.equal(install.recreate().getActiveLicense(), null)
})

test('bound license follows the mounted host across recreation, not the process', () => {
    const install = installation(hostA, hostA + '\n')
    const verifier = install.recreate()
    assert.equal(verifier.validateLicense('memory').hardware_id, hostA)
    install.setHost(hostA)
    assert.equal(install.recreate().validateLicense('memory').hardware_id, hostA)
    for (const host of [hostB, undefined, '', hostA+'\r\n', hostA+'\n\n', hostA+' ', hostA.toUpperCase()]) {
        install.setHost(host)
        assert.throws(() => verifier.validateLicense('memory'), /hardware/i)
    }
})
