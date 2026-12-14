const test=require('node:test'),assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs')
const {createHash}=require('node:crypto')
test('quota summaries hide roster from ordinary users; mutation requires admin, signed quota, and the displayed generation',async()=>{
 const route=load();role='user';license={license_id:'synthetic',modules:['stops'],stop_scope:{mode:'quota',max_active_stops:2,max_cameras_per_stop:4,max_controllers_per_stop:1}}
 digest=createHash('sha256').update(JSON.stringify(license)).digest('hex')
 const url='http://localhost/api/license/stop-scope',change={digest,revision:4,remove_id:12,add_id:13}
 const put=body=>route.PUT(new Request(url,{method:'PUT',body:JSON.stringify(body)}))
 const one=await (await route.GET(new Request(url+'?stop=13'))).json();assert.deepEqual(one,{state:'scoped',enforced:true,outside:true})
 assert.equal((await put(change)).status,403);role='admin'
 const summary=await (await route.GET(new Request(url))).json();assert.equal(summary.activation.revision,4)
 assert.equal((await put({...change,max_active_stops:3})).status,400);assert.equal((await put({...change,digest:'stale'})).status,409)
 assert.equal((await put(change)).status,200);assert.deepEqual(mutations,[{expected_digest:digest,expected_revision:4,remove_id:12,add_id:13}]);role='user';license=payload
})
const scope={licensed_stop_ids:[1000,1001],max_cameras_per_stop:4,max_controllers_per_stop:1}
const payload={modules:['stops'],stop_scope:scope}
let role='user', digest, license=payload
let mutations=[]; const snapshot={active_stop_ids:[12],revision:4,draining:false,pending_stop_id:null}
function load(){const exports={}; const mocks={
 '@/lib/live-stop-scope':{quotaSnapshot:()=>({...snapshot,digest})},
 'next/server':{NextResponse:Response}, '@/lib/supabase/server':{createClient:()=>({auth:{getUser:()=>({data:{user:{id:'1'}}})},from:()=>({select:()=>({eq:()=>({single:()=>({data:{role,modules:['stops']}})})})})})},
 '@/lib/license':{validateLicense:()=>license,canonicalJson:JSON.stringify},
 '@/lib/notifications/admin':{createNotificationAdminClient:()=>({rpc:(name,args)=>{if(name==='change_stop_activation')mutations.push(args);return {data:digest}} })}}
 const code=ts.transpileModule(fs.readFileSync('app/api/license/stop-scope/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(exports,k=>mocks[k]||require(k));return exports}
test('GET: stop warning, admin-only inventory, installed policy mismatch and legacy',async()=>{
 const route=load(), get=path=>route.GET(new Request('http://localhost/api/license/stop-scope'+path))
 digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex');assert.equal((await get('')).status,403)
 const one=await (await get('?stop=20')).json(); assert.equal(one.outside,true);assert.equal(one.enforced,true);assert.equal(one.scope,undefined)
 role='admin';digest=null;const summary=await (await get('')).json();assert.equal(summary.enforced,false);assert.deepEqual(summary.scope,scope)
 license={modules:['stops']};assert.equal((await (await get('')).json()).state,'legacy')
 digest='b'.repeat(64);assert.equal((await (await get('')).json()).state,'mismatch')
})
