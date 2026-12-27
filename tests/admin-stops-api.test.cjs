const test = require('node:test')
const assert = require('node:assert/strict')
const { createClient } = require('@supabase/supabase-js')
require('tsx/cjs')

const fixture = [
    { id: 17, name: null, address: 'ул. Ленина', ip_address: 'legacy', has_controller: false },
    { id: 2, name: 'Hidden', address: null, ip_address: null, has_controller: true },
    { id: 9, name: 'Visible', address: 'Парк', ip_address: ' ', has_controller: false },
]

fixture.push({id: 18, name: 'Not equipped', address: null, ip_address: ' ', has_controller: false})

function setup(t, { signedIn = true, role = 'admin', failAt, rows = fixture } = {}) {
    const requests = []
    const client = createClient('https://test.invalid', 'test-key', {
        global: { fetch: async (input, init) => {
            const url = new URL(input), params = url.searchParams
            requests.push({ table: url.pathname.split('/').pop(), params, method: init.method })
            if (requests.length === failAt) return Response.json({ message: 'read failed' }, { status: 400 })
            if (url.pathname.endsWith('/profiles')) return Response.json(role ? [{ role }] : [])
            if (url.pathname.endsWith('/cameras')) {
                assert.equal(params.get('module'),'eq.stops')
                assert.equal(params.get('select'),'camera_index,bus_stop_id')
                return Response.json(params.has('camera_index') ? [] : [{camera_index:3,bus_stop_id:18}])
            }
            const after = params.get('id')?.replace(/^gt\./, '')
            const page = rows.filter(row => after == null || row.id > Number(after))
                .sort((a, b) => a.id - b.id).slice(0, 2) // PostgREST cap below the requested limit
            if (requests.length > rows.length + 4) throw Error('cursor did not advance')
            return Response.json(page)
        } },
    })
    t.mock.method(client.auth, 'getUser', async () => ({ data: { user: signedIn ? { id: 'self' } : null }, error: null }))
    // Substitute only the session factory; exercise the route and real PostgREST query builder.
    const server = require.resolve('../lib/supabase/server.ts')
    const service = require.resolve('../lib/notifications/admin.ts')
    const previousService = require.cache[service]
    require.cache[service] = { loaded:true, exports:{ createNotificationAdminClient:()=>client } }
    t.after(()=>{ if(previousService) require.cache[service]=previousService; else delete require.cache[service] })
    const live = require.resolve('../lib/live-stop-scope.ts')
    const prevLive = require.cache[live]
    require.cache[live] = { loaded: true, exports: { liveStopIds: async () => new Set([9]) } }
    t.after(() => { if (prevLive) require.cache[live] = prevLive; else delete require.cache[live] })
    const previous = require.cache[server]
    require.cache[server] = { loaded: true, exports: { createClient: async () => client } }
    t.after(() => {
        if (previous) require.cache[server] = previous
        else delete require.cache[server]
    })
    const file = require.resolve('../app/api/admin/stops/route.ts')
    delete require.cache[file]
    return { requests, route: require(file) }
}

for (const [label, options, status, tables] of [
    ['no session', { signedIn: false }, 401, []],
    ['non-admin', { role: 'viewer' }, 403, ['profiles']],
    ['missing profile', { role: null }, 403, ['profiles']],
    ['profile read failure', { failAt: 1 }, 503, ['profiles']],
    ['later inventory page failure', { failAt: 5 }, 503, ['profiles', 'cameras', 'cameras', 'bus_stops', 'bus_stops']],
]) {
    test(`${label}: ${status} without inventory disclosure`, async t => {
        const { route, requests } = setup(t, options)
        const res = await route.GET()
        assert.equal(res.status, status)
        const body = await res.json()
        assert.equal(typeof body.error, 'string')
        assert.ok(!('stops' in body))
        assert.deepEqual(requests.map(r => r.table), tables)
    })
}

test('GET returns equipped and removable active stops across capped pages, without IP disclosure', async t => {
    const { route, requests } = setup(t)
    const res = await route.GET()
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { stops: [
        { id: 2, name: 'Hidden', address: null, equipped: true },
        { id: 9, name: 'Visible', address: 'Парк', equipped: false },
        { id: 17, name: null, address: 'ул. Ленина', equipped: true },
        { id: 18, name: 'Not equipped', address: null, equipped: true },
    ] })
    const [profile, , , ...pages] = requests
    assert.equal(profile.table, 'profiles')
    assert.equal(profile.params.get('id'), 'eq.self')
    assert.equal(profile.params.get('select'), 'role')
    assert.deepEqual(pages.map(r => r.params.get('id')), [null, 'gt.9', 'gt.18'])
    for (const { table, method, params } of pages) {
        assert.equal(table, 'bus_stops')
        assert.equal(method, 'GET')
        assert.equal(params.get('select'), 'id,name,address,has_controller,ip_address')
        assert.equal(params.get('order'), 'id.asc')
        assert.ok(Number(params.get('limit')) > 2)
        assert.equal(params.get('or'), null)
    }
})

test('route is GET-only and returns a private uncached empty stops array', async t => {
    const { route } = setup(t, { rows: [] })
    assert.deepEqual(Object.keys(route).filter(k => /^[A-Z]+$/.test(k)), ['GET'])
    const res = await route.GET()
    assert.equal(res.status, 200)
    assert.match(res.headers.get('cache-control'), /private, no-store/)
    assert.deepEqual(await res.json(), { stops: [] })
})
