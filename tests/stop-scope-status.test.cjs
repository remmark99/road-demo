const test=require('node:test'),assert=require('node:assert/strict'),ts=require('typescript'),fs=require('node:fs')
const {createHash}=require('node:crypto')
test('quota summaries hide roster from ordinary users; mutation requires admin, signed quota, and the displayed generation',async()=>{
 const route=load();role='user';license={license_id:'synthetic',modules:['stops'],max_active_stops:2}
 digest=createHash('sha256').update(JSON.stringify(license)).digest('hex')
 const url='http://localhost/api/license/stop-scope',change={digest,revision:4,remove_id:12,add_id:13}
 const put=body=>route.PUT(new Request(url,{method:'PUT',body:JSON.stringify(body)}))
 const one=await (await route.GET(new Request(url+'?stop=13'))).json();assert.deepEqual(one,{state:'scoped',enforced:true,outside:true})
 assert.equal((await put(change)).status,403);role='admin'
 const summary=await (await route.GET(new Request(url))).json();assert.equal(summary.max_active_stops,2);assert.equal(summary.activation.revision,4)
 assert.equal((await put({...change,max_active_stops:3})).status,400);assert.equal((await put({...change,digest:'stale'})).status,409)
 assert.equal((await put(change)).status,200);assert.deepEqual(mutations,[{name:'change_stop_activation_audited',args:{actor_id:'1',actor_email:null,expected_digest:digest,expected_revision:4,remove_ids:[12],add_ids:[13]}}]);role='user';license=payload
})
const payload={modules:['roads']}
let role='user', digest, license=payload
let rpcError=null, mutations=[]; const snapshot={active_stop_ids:[12],revision:4,draining:false,pending_stop_id:null}
function load(){const exports={}; const mocks={
 '@/lib/live-stop-scope':{quotaSnapshot:()=>({...snapshot,digest})},
 'next/server':{NextResponse:Response}, '@/lib/supabase/server':{createClient:()=>({auth:{getUser:()=>({data:{user:{id:'1'}}})},from:()=>({select:()=>({eq:()=>({single:()=>({data:{role,modules:['stops']}})})})})})},
 '@/lib/license':{validateLicense:()=>license,canonicalJson:JSON.stringify},
 '@/lib/notifications/admin':{createNotificationAdminClient:()=>({rpc:(name,args)=>{mutations.push({name,args});return {data:digest,error:rpcError}} })}}
 mocks['@/lib/license'].getActiveLicense=mocks['@/lib/license'].validateLicense
 mocks['@/lib/module-access']=require('./load-module-access.cjs')(mocks)
 const code=ts.transpileModule(fs.readFileSync('app/api/license/stop-scope/route.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(exports,k=>mocks[k]||require(k));return exports}
test('batch PUT validates both sets and sends one named service RPC',async()=>{
 const route=load(); license={license_id:'fixture',modules:['stops'],max_active_stops:20}
 digest=createHash('sha256').update(JSON.stringify(license)).digest('hex')
 const request={digest,revision:3,remove_ids:[1,2],add_ids:[21,22]}
 const put=body=>route.PUT(new Request('http://localhost/api/license/stop-scope',{method:'PUT',body:JSON.stringify(body)}))
 mutations=[]; role='user'; assert.equal((await put(request)).status,403); role='admin'
 for(const patch of [{add_ids:null},{remove_ids:[] ,add_ids:[]},{remove_ids:[1,1]}, {add_ids:[2]}, {add_id:22}, {remove_ids:[null]}, {add_ids:[2147483648]}, {revision:0}])
   assert.equal((await put({...request,...patch})).status,400)
 assert.equal((await put({...request,digest:'old'})).status,409); assert.deepEqual(mutations,[])
 assert.equal((await put(request)).status,200)
 assert.deepEqual(mutations,[{name:'change_stop_activation_audited',args:{actor_id:'1',actor_email:null,expected_digest:digest,expected_revision:3,remove_ids:[1,2],add_ids:[21,22]}}])
 rpcError={code:'P0001'}; assert.equal((await put(request)).status,409)
 rpcError={code:'42883'}; assert.equal((await put(request)).status,503); rpcError=null
})
test('no stops module denies summary',async()=>{
 role='admin';license=payload
 assert.equal((await load().GET(new Request('http://localhost/api/license/stop-scope'))).status,403)
})
