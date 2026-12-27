const {test} = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript'), fs = require('node:fs')
const rows = [{id:1,module:'stops',bus_stop_id:10}, {id:2,module:'stops',bus_stop_id:20}]
function setup(ids, sensor=false, modules=['stops'], inventory=rows) {
    const queried=[]
    const db={auth:{getUser:()=>({data:{user:{id:'user'}}})},from:table=> table==='profiles' ? {select:()=>({eq:()=>({single:()=>({data:{modules}})})})} : {select:()=>({in:()=>({order:()=>({data:inventory})})})}}
    const mocks={'next/server':{NextResponse:Response}, '@/lib/access-scope':{isStopSensorsOnly:()=>sensor}, '@/lib/supabase/server':{createClient:()=>db}, '@/lib/license':{validateLicense:()=>({modules})}, '@/lib/live-stop-scope':{liveStopIds:async()=>{if(ids instanceof Error) throw ids;return ids}}, '@/lib/notifications/admin':{createNotificationAdminClient:()=>({from:()=>({select:cols=>({in:()=>({in:(_,batch)=>{queried.push({cols,batch});return {data:inventory.filter(row=>batch.includes(row.id)).map(row=>({...row,status:'online',...(cols.includes('hls_url')?{hls_url:'synthetic'}:{})}))}}})})})})}}
    mocks['@/lib/license'].getActiveLicense=mocks['@/lib/license'].validateLicense
    mocks['@/lib/module-access']=require('./load-module-access.cjs')(mocks)
    const code=ts.transpileModule(fs.readFileSync('app/api/camera-inventory/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
    const api={};new Function('exports','require',code)(api,id=>mocks[id]||require(id));return {get:(q='')=>api.GET(new Request('http://localhost/api/camera-inventory'+q)),queried}
}
test('only permitted camera gets stream and live status; excluded inventory remains',async()=>{
    const {get,queried}=setup(new Set([10]));const result=await (await get()).json();assert.deepEqual(queried[0].batch,[1]);assert.equal(result[0].hls_url,'synthetic');assert.equal(result[1].excluded,true);assert.equal(result[1].id,2);assert.equal(result[1].status,null);assert.equal(result[1].hls_url,null)
    await get('?view=analytics');assert.ok(!queried[1].cols.includes('url'))
})
test('digest failure and sensors-only sessions cannot request stream fields',async()=>{
    const closed=setup(Error('unavailable'));assert.ok((await (await closed.get()).json()).every(row=>row.excluded));assert.equal(closed.queried.length,0)
    const restricted=setup(null,true);assert.equal((await restricted.get()).status,403);assert.equal(restricted.queried.length,0)
})

test('memorial cameras use inventory independently of stop quota', async () => {
    const inventory = [1,2,3].map(id => ({id, module:'memorials', bus_stop_id:null}))
    const api = setup(Error('no stops quota'), false, ['memorials'], inventory)
    const result = await (await api.get()).json()
    assert.deepEqual(api.queried[0].batch, [1,2,3])
    assert.equal(result.length, 3)
    assert.ok(result.every(c => !c.excluded && c.hls_url === 'synthetic'))
})
