const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), ts = require('typescript'), {createHash} = require('node:crypto')
const source = ts.transpileModule(fs.readFileSync('lib/live-stop-scope.ts', 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText
function policy(payload, rpc) {
    const api = {}
    new Function('exports','require',source)(api, id => {
        if (id.endsWith('/license')) return {validateLicense:()=>payload, canonicalJson:JSON.stringify}
        if (id.startsWith('@/lib/notifications/')) return {createNotificationAdminClient:()=>({rpc:()=>rpc})}
        return require(id)
    })
    return api
}
test('unscoped requires confirmed empty DB; errors and rotation mismatch fail closed', async () => {
    const legacy = {modules:['stops']}
    assert.equal(await policy(legacy,{data:null}).liveStopIds(),null)
    for (const rpc of [{data:'old'}, {data:null,error:'unavailable'}, {}]) {
        await assert.rejects(policy(legacy,rpc).liveStopIds())
    }
    await assert.rejects(policy({modules:[]},{data:null}).liveStopIds())
})
test('verified empty or varying membership filters live stop keys by signed ID', async () => {
    for (const ids of [[], [11], [11,42]]) {
        const payload = {modules:['stops'], stop_scope:{licensed_stop_ids:ids}}
        const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
        const api = policy(payload,{data:digest})
        const stops = {11:'one',42:'two',70:'off-list'}
        assert.deepEqual(Object.keys(api.filterLiveStops(stops,await api.liveStopIds())).map(Number),ids)
        await assert.rejects(policy(payload,{data:null}).liveStopIds())
    }
})
