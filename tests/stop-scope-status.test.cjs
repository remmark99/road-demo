const test=require('node:test'),assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs')
const {createHash}=require('node:crypto')
const scope={licensed_stop_ids:[10],legacy_camera_bindings:[{stop_id:20,camera_id:7}],max_cameras_per_stop:4,max_controllers_per_stop:1}
const payload={modules:['stops'],stop_scope:scope}
let role='user', digest, license=payload
function load(){const exports={}; const mocks={
 'next/server':{NextResponse:Response}, '@/lib/supabase/server':{createClient:()=>({auth:{getUser:()=>({data:{user:{id:'1'}}})},from:()=>({select:()=>({eq:()=>({single:()=>({data:{role,modules:['stops']}})})})})})},
 '@/lib/license':{validateLicense:()=>license,canonicalJson:JSON.stringify},
 '@/lib/notifications/admin':{createNotificationAdminClient:()=>({rpc:()=>({data:digest})})}}
 const code=ts.transpileModule(fs.readFileSync('app/api/license/stop-scope/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(exports,k=>mocks[k]||require(k));return exports}
test('GET only: stop warning, admin-only inventory, installed policy mismatch and legacy',async()=>{
 const route=load(), get=path=>route.GET(new Request('http://localhost/api/license/stop-scope'+path));assert.equal(route.POST,undefined)
 digest=createHash('sha256').update(JSON.stringify(payload)).digest('hex');assert.equal((await get('')).status,403)
 const one=await (await get('?stop=20')).json(); assert.equal(one.outside,true);assert.equal(one.enforced,true);assert.equal(one.legacyCount,1);assert.equal(one.scope,undefined)
 role='admin';digest=null;const summary=await (await get('')).json();assert.equal(summary.enforced,false);assert.deepEqual(summary.scope,scope)
 license={modules:['stops']};assert.equal((await (await get('')).json()).state,'legacy')
 digest='b'.repeat(64);assert.equal((await (await get('')).json()).state,'mismatch')
})
