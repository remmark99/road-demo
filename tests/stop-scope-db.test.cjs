// Opt-in disposable PostgreSQL; never connects to an existing DB.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync,mkdtempSync,rmSync} = require('node:fs')
const path = require('node:path')
const {tmpdir} = require('node:os')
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
   create table cameras(id int primary key, camera_index int unique, bus_stop_id int, module text, name text, rtsp_url text, hls_url text, description text, lat float, lng float, status text, fov_angle int, fov_direction int, fov_distance int, created_at timestamptz, updated_at timestamptz); grant select on cameras to authenticated;
   create table stop_sensor_states(bus_stop_id int); create table equipment_state(equipment_type text,equipment_id int,bus_stop_id int);
   grant select on stop_sensor_states,equipment_state to authenticated; create policy existing on stop_sensor_states for select using(true); create policy existing on equipment_state for select using(true);
   insert into equipment_state values ('controller',20,null),('camera',1,10); insert into stop_sensor_states values(10),(20);
   create table equipment_outages(id int primary key,bus_stop_id int); grant select on equipment_outages to authenticated; insert into equipment_outages values (1,20); create table stop_controller_credentials(bus_stop_id int primary key); insert into stop_controller_credentials values(20); insert into bus_stops values (10,true,null),(20,true,'192.0.2.2'); insert into bus_stops(id) values(1000); insert into cameras values(7,11,20,'stops','legacy');`)
  const sql=readFileSync(path.join(__dirname,'../sql/signed_stop_scope.sql'),'utf8')
  await a.query(sql)
  const activate=(ids,capacity=2)=>a.query('select stop_license.install_quota($1,$2,$3,$4,$5)',[capacity,'2099-01-01','a'.repeat(64),'test',ids])
  assert.equal((await a.query('select public.stop_live_allowed(10) ok')).rows[0].ok,false)
  await assert.rejects(a.query("insert into cameras values (9,9,10,'stops')"),/outside|license/i)
  for(const n of [null,0,-1,2147483648]) await assert.rejects(activate([],n))
  await assert.rejects(activate([10,999]),/inventory/i)
  await assert.rejects(activate([10,10]),/inventory/i)
  await activate([10,1000]);await assert.rejects(activate([]),/existing/i)
  await a.query(sql) // migration rerun never removes enforcement
  await a.query('set role authenticated'); await assert.rejects(a.query('select public.stop_activation_snapshot()'),/permission denied/)
  assert.deepEqual((await a.query('select id from equipment_outages')).rows,[{id:1}]);await assert.rejects(a.query('select status from cameras'),/permission denied/);
  assert.deepEqual((await a.query('select * from stop_sensor_states')).rows,[{bus_stop_id:10}]);assert.deepEqual((await a.query('select equipment_id from equipment_state')).rows,[{equipment_id:1}]);
  assert.equal((await a.query('select id,name from cameras where id=7')).rowCount,1);await assert.rejects(a.query('select rtsp_url from cameras'),/permission denied/)
  await a.query('reset role;set role service_role');assert.equal((await a.query('select public.stop_activation_snapshot() as s')).rows[0].s.digest,'a'.repeat(64))
  await assert.rejects(activate([]),/permission denied/);await a.query('reset role')
  await assert.rejects(a.query("update cameras set name='edit' where id=7"),/outside/i)
  await assert.rejects(a.query("update stop_controller_credentials set bus_stop_id=10 where bus_stop_id=20"),/outside/i)
  await assert.rejects(a.query('update cameras set id=70 where id=7'),/outside/i)
  await assert.rejects(a.query("insert into cameras values (8,12,20,'stops')"),/outside/i)
  await a.query("insert into cameras values (8,12,20,'roads');")
  await assert.rejects(a.query("update cameras set module='stops' where id=8"),/outside/i)
  await assert.rejects(a.query("update bus_stops set ip_address='192.0.2.1' where id=20"),/controller/i)
  await a.query("insert into cameras select i,i,10,'stops' from generate_series(1,3) i")
  await a.query('begin'); await a.query("insert into cameras values(4,4,10,'stops')")
  const cameraRace=assert.rejects(b.query("insert into cameras values(5,5,10,'stops')"),/limit/i)
  await a.query('commit');await cameraRace
  assert.equal((await a.query('select count(*)::int as n from cameras where bus_stop_id=10')).rows[0].n,4)
  await a.query("update cameras set name='full stop metadata' where bus_stop_id=10")
  await assert.rejects(a.query("insert into cameras values(100,100,null,'stops')"),/outside/i)
  await a.query("insert into cameras values(100,100,null,'roads');update cameras set module='roads',bus_stop_id=null where id=4")
  await a.query('begin isolation level repeatable read');await a.query('select count(*) from cameras')
  await b.query("update cameras set module='stops',bus_stop_id=10 where id=100")
  await assert.rejects(a.query("update cameras set module='stops',bus_stop_id=10 where id=4"),/serialize|limit/i);await a.query('rollback')
  assert.equal((await a.query('select name from cameras where id=7')).rows[0].name,'legacy')
  assert.equal((await a.query('select ip_address from bus_stops where id=20')).rows[0].ip_address,'192.0.2.2')
  // Run the quota scenario on a new (unscoped) installation with synthetic stock.
  await a.query("truncate stop_license.policy; insert into stop_license.policy(singleton) values(true); insert into bus_stops(id) select i from generate_series(2000,2110) i")
  const seed=Array.from({length:106},(_,i)=>2000+i), hash='b'.repeat(64)
  const grant=106
  const install=(ids)=>a.query('select stop_license.install_quota($1,$2,$3,$4,$5)',[grant,'2099-01-01',hash,'synthetic',ids])
  await assert.rejects(install([...seed,2106]),/limit/i);await install(seed.slice(0,-1))
  const snapshot=async(c)=>(await c.query('select public.stop_activation_snapshot() s')).rows[0].s
  const change=(c,v,old,next)=>c.query('select public.change_stop_activation($1,$2,$3,$4)',[hash,v,old,next])
  await a.query('set role authenticated');await assert.rejects(snapshot(a),/permission denied/);await assert.rejects(change(a,1,2000,2106),/permission denied/)
  await a.query('reset role; set role service_role');await b.query('set role service_role')
  const before=await snapshot(a);assert.deepEqual(Object.keys(before).sort(),['active_stop_ids','digest','draining','license_id','pending_stop_id','revision']);assert.equal(before.active_stop_ids.length,105)
  await a.query('begin');await change(a,before.revision,null,seed.at(-1));const lastSlot=assert.rejects(change(b,before.revision,null,2107),/stale/i)
  await a.query('commit');await lastSlot
  const start=await snapshot(a);assert.equal(start.license_id,'synthetic');assert.deepEqual(start.active_stop_ids,seed)
  await assert.rejects(change(a,start.revision,null,2106),/limit/i)
  await a.query('begin');await change(a,start.revision,2000,2106)
  const competing=assert.rejects(change(b,start.revision,2001,2107),/stale|pending/i)
  const observer=await client();let blocked=false
  for(let i=0;i<100&&!blocked;i++) {blocked=(await observer.query('select cardinality(pg_blocking_pids($1))>0 blocked',[b.processID])).rows[0].blocked;if(!blocked)await new Promise(r=>setTimeout(r,10))}
  assert.equal(blocked,true);assert.deepEqual((await snapshot(observer)).active_stop_ids,seed);await a.query('commit');await competing
  const drain=await snapshot(b);assert.equal(drain.active_stop_ids.length,105);assert.ok(!drain.active_stop_ids.includes(2000)&&!drain.active_stop_ids.includes(2106));assert.ok(drain.revision>start.revision)
  await assert.rejects(change(a,drain.revision,null,2000),/pending/i)
  assert.equal((await observer.query('select public.stop_live_allowed(2106) ok')).rows[0].ok,false)
  await assert.rejects(observer.query("insert into cameras values(66,66,2106,'stops')"),/outside/i)
  await observer.query('select pg_sleep(30.1)');const admitted=await snapshot(a)
  assert.ok(admitted.revision>drain.revision);assert.equal(admitted.active_stop_ids.length,106);assert.ok(admitted.active_stop_ids.includes(2106));assert.ok(!admitted.active_stop_ids.includes(2000));await observer.query("insert into cameras values(66,66,2106,'stops')")
  await change(b,admitted.revision,2106,null);const removed=await snapshot(b);await assert.rejects(change(a,removed.revision,null,2107),/pending/i)
  console.log(`PostgreSQL: competing session lock observed; active ${start.active_stop_ids.length}→${drain.active_stop_ids.length}→${admitted.active_stop_ids.length}; revisions ${start.revision}→${drain.revision}→${admitted.revision}`)
 } finally {for(const c of clients) await c.end();await pg.stop();rmSync(dir,{force:true,recursive:true})}
})
