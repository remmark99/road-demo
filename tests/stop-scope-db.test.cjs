// Opt-in disposable PostgreSQL; never connects to an existing DB.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync,mkdtempSync,rmSync} = require('node:fs')
const path = require('node:path')
const {tmpdir} = require('node:os')
const scope = {licensed_stop_ids:[10], max_cameras_per_stop:4, max_controllers_per_stop:1, legacy_camera_bindings:[{stop_id:20,camera_id:7}]}
test('inventory preflight, real Postgres direct writes, and concurrent final slot', {skip:!process.env.STOP_SCOPE_PG_TEST && 'set STOP_SCOPE_PG_TEST=1 with embedded-postgres installed'}, async () => {
 const {default: EmbeddedPostgres} = require('embedded-postgres')
 const dir=mkdtempSync(path.join(tmpdir(),'scope-pg-'))
 const pg=new EmbeddedPostgres({databaseDir:dir,port:process.env.STOP_TEST_PORT?Number(process.env.STOP_TEST_PORT):55441, persistent:false,autoRehydrateSymlinks:true,onLog:()=>{},onError:()=>{}})
 const clients=[]
 try {
  await pg.initialise(); await pg.start()
  async function client(){const c=pg.getPgClient();await c.connect();clients.push(c);return c}
  const a=await client(), b=await client()
  await a.query(`create role authenticated; create role anon; create role service_role; create table bus_stops(id int primary key, has_controller boolean, ip_address text);
   create table cameras(id int primary key, camera_index int unique, bus_stop_id int, module text, name text);
   insert into bus_stops values (10,true,null),(20,false,null); insert into cameras values(7,11,20,'stops','legacy');`)
  const sql=readFileSync(path.join(__dirname,'../sql/signed_stop_scope.sql'),'utf8')
  await a.query(sql)
  const activate=(s)=>a.query('select stop_license.activate($1,$2,$3)',[s,'2099-01-01','a'.repeat(64)])
  await assert.rejects(activate({...scope,legacy_camera_bindings:[]}),/legacy/i)
  await activate(scope)
  await a.query(sql) // migration rerun never removes enforcement
  await a.query('set role authenticated'); await assert.rejects(a.query('select public.stop_scope_digest()'),/permission denied/)
  await a.query('reset role;set role service_role');assert.equal((await a.query('select public.stop_scope_digest() as hash')).rows[0].hash,'a'.repeat(64))
  await assert.rejects(activate(scope),/permission denied/);await a.query('reset role')
  await a.query("update cameras set name='ok' where id=7; update cameras set bus_stop_id=20 where id=7")
  await assert.rejects(a.query('update cameras set id=70 where id=7'),/outside/i)
  await assert.rejects(a.query("insert into cameras values (8,12,20,'stops')"),/outside/i)
  await a.query("insert into cameras values (8,12,20,'roads');")
  await assert.rejects(a.query("update cameras set module='stops' where id=8"),/outside/i)
  await assert.rejects(a.query("update bus_stops set ip_address='192.0.2.1' where id=20"),/controller/i)
  await a.query("insert into cameras select i,i,10,'stops' from generate_series(1,3) i")
  await a.query('begin'); await a.query("insert into cameras values(4,4,10,'stops')")
  const blocked=assert.rejects(b.query("insert into cameras values(5,5,10,'stops')"),/limit/i)
  await a.query('commit');await blocked
  assert.equal((await a.query('select count(*)::int as n from cameras where bus_stop_id=10')).rows[0].n,4)
  await a.query("update cameras set name='full stop metadata' where bus_stop_id=10")
  await a.query("insert into cameras values(100,100,null,'stops');update cameras set bus_stop_id=null where id=4")
  await a.query('begin isolation level repeatable read');await a.query('select count(*) from cameras')
  await b.query("update cameras set bus_stop_id=10 where id=100")
  await assert.rejects(a.query("update cameras set bus_stop_id=10 where id=4"),/serialize|limit/i);await a.query('rollback')
  await a.query('delete from cameras where id=7');await assert.rejects(a.query("insert into cameras values(7,11,20,'stops')"),/outside/i)
  // Optional local reconciliation: public IDs only, never check the customer's list into git.
  if (process.env.STOP_SCOPE_CANDIDATE) {
   const {stop_scope:s}=JSON.parse(readFileSync(process.env.STOP_SCOPE_CANDIDATE,'utf8'))
   assert.equal(s.licensed_stop_ids.length,106);assert.equal(s.legacy_camera_bindings.length,22)
   assert.equal(new Set(s.legacy_camera_bindings.map(b=>b.stop_id)).size,8)
   await a.query('truncate cameras,bus_stops; update stop_license.policy set scope=null')
   await a.query('insert into bus_stops(id) select unnest($1::int[])',[Array.from(new Set([...s.licensed_stop_ids,...s.legacy_camera_bindings.map(b=>b.stop_id)]))])
   await a.query("insert into cameras(id,camera_index,bus_stop_id,module) select camera_id,camera_id,stop_id,'stops' from jsonb_to_recordset($1::jsonb) x(camera_id int,stop_id int)",[JSON.stringify(s.legacy_camera_bindings)])
   await activate(s);assert.equal((await a.query("update cameras set name='metadata only' returning id")).rowCount,22)
   assert.deepEqual((await a.query('select bus_stop_id as stop_id,id as camera_id from cameras order by bus_stop_id,id')).rows,
     s.legacy_camera_bindings.toSorted((a,b)=>a.stop_id-b.stop_id||a.camera_id-b.camera_id))
  }
 } finally {for(const c of clients) await c.end();await pg.stop();rmSync(dir,{force:true,recursive:true})}
})
