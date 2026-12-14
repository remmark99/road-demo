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
test('quota reads effective membership only from a matching authoritative snapshot',async()=>{
    const payload={license_id:'synthetic',modules:['stops'],max_active_stops:2}
    const digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    const data={license_id:'synthetic',digest,revision:1,active_stop_ids:[23],draining:false,pending_stop_id:null}
    assert.deepEqual([...await policy(payload,{data}).liveStopIds()],[23])
    for(const bad of [{digest:'stale'},{license_id:'other'},{revision:0},{active_stop_ids:[1,1]},{active_stop_ids:[1,2,3]},{active_stop_ids:['23']}])
        await assert.rejects(policy(payload,{data:{...data,...bad}}).liveStopIds())
})
test('a snapshot response cannot outlive the consumer lease',async()=>{
    const payload={license_id:'synthetic',modules:['stops'],max_active_stops:1}
    const data={license_id:'synthetic',digest:createHash('sha256').update(JSON.stringify(payload)).digest('hex'),revision:1,active_stop_ids:[1],draining:false,pending_stop_id:null}
    const rpc={then(resolve){setTimeout(()=>resolve({data}),100)}}
    await assert.rejects(policy(payload,rpc).quotaSnapshot(payload,1),/lease|timeout/i)
})
test('missing membership never authorizes current data',async()=>{
    await assert.rejects(policy({modules:['stops']},{data:null}).liveStopIds())
    const {filterLiveStops}=policy({}, {})
    assert.deepEqual(filterLiveStops({11:'yes',12:'no'},new Set([11])),{11:'yes'})
})
