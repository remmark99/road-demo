const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')

function route({ ttl = 123, error = null, ids=new Set(), rows={}, authenticated = true, modules = ['stops'], sensorsOnly = false } = {}) {
    const queries = []
    const admin = { from(table) {
        queries.push(table)
        const q = { select() { return q }, eq() { return q }, not(col,op,val) { assert.deepEqual([table,col,op,val],['bus_stop_merge','map_hidden_reason','is',null]); return q }, is() { return q }, order() { return q }, limit() { return q },
            async single() { return { data: { modules } } },
            async maybeSingle() { return { data: ttl === null ? null : { applied: { equipment_stale_sec: ttl } }, error } },
            then(resolve) { return Promise.resolve({ data: rows[table] || [], error: null }).then(resolve) } }
        return q
    } }
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../app/api/stop-activity/route.ts'), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText
    const module = { exports: {} }
    new Function('require', 'module', 'exports', code)((id) => {
        if (id === '@/lib/live-stop-scope') return { liveStopIds: async () => ids, filterLiveStops: (stops,scope) => Object.fromEntries(Object.entries(stops).filter(([k])=>scope.has(+k))) }
        if (id === '@/lib/access-scope') return { isStopSensorsOnly: () => sensorsOnly }
        if (id === 'next/server') return { NextResponse: { json: (body, options = {}) => ({ status: 200, body, ...options }) } }
        if (id === '@/lib/notifications/http') return { getAuthenticatedUser: async () => authenticated ? { id: 'test' } : null, jsonError: (message, status) => ({ status, message }) }
        if (id === '@/lib/notifications/admin') return { createNotificationAdminClient: () => admin }
        if (id === '@/lib/supabase/server') return { createClient: async () => admin }
        if (id === '@/lib/api/stop-activity') return { buildStopActivity: ({busStops}) => Object.fromEntries(busStops.map(r=>[r.id,r])) }
        throw new Error(`Unexpected import: ${id}`)
    }, module, module.exports)
    return { GET: module.exports.GET, queries }
}

test('API uses monitor effective TTL with empty settings catalog and no overrides', async () => {
    const { GET, queries } = route()
    const response = await GET()
    assert.equal(response.status, 200)
    assert.equal(response.body.freshnessMs, 123000)
    assert.equal(response.headers['Cache-Control'], 'no-store')
    assert.ok(queries.includes('pipeline_settings_agents'))
    assert.ok(!queries.includes('pipeline_settings_catalog'))
    assert.ok(!queries.includes('pipeline_settings'))
})

test('API never invents TTL when effective monitor config unavailable or invalid', async () => {
    for (const ttl of [null, 0, -1, '90', NaN, Infinity]) {
        assert.equal((await route({ ttl }).GET()).status, 503)
    }
    assert.equal((await route({ error: { message: 'DB unavailable' } }).GET()).status, 503)
})

test('API rejects unauthenticated request before querying configuration', async () => {
    const { GET, queries } = route({ authenticated: false })
    assert.equal((await GET()).status, 401)
    assert.deepEqual(queries, [])
})

test('denies missing stops module; contractor sees only controller status', async () => {
 assert.equal((await route({modules:[]}).GET()).status,403)
 const rows={bus_stops:[{id:1,has_controller:true,sensors_online:true,glass_incident:false,bin_full:true,total_camera_count:4},{id:2}]}
 const {body}=await route({rows,ids:new Set([1,2]),sensorsOnly:true}).GET()
 assert.deepEqual(Object.keys(body.stops),['1'])
 assert.equal(body.stops['1'].total_camera_count,0)
 assert.equal(body.stops['1'].bin_full,false)
})
test('merged stops hidden before entitlement; cached body rechecks signed scope', async () => {
 const ids=new Set([1,2,3]); const {GET}=route({ids, rows:{bus_stops:[{id:1},{id:2},{id:3}],bus_stop_merge:[{bus_stop_id:2}]}});
 assert.deepEqual(Object.keys((await GET()).body.stops),['1','3']);ids.delete(1);assert.deepEqual(Object.keys((await GET()).body.stops),['3']);
});

test('unlicensed equipment is distinct from empty inventory and leaks no readings', async () => {
 const rows={bus_stops:[{id:1,has_equipment:true,last_ok_at:'private'},{id:2,has_equipment:false}]}
 const {body}=await route({rows}).GET()
 assert.deepEqual(body.outside,[1])
 assert.deepEqual(body.unequipped,[2])
 assert.deepEqual(body.stops,{})
 assert.ok(!JSON.stringify(body).includes('private'))
})
