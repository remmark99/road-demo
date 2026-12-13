// Opt-in disposable PostgreSQL; never connects to an existing DB.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync,mkdtempSync,rmSync} = require('node:fs')
const path = require('node:path')
const {tmpdir} = require('node:os')
const scope = {licensed_stop_ids:[10,1000], max_cameras_per_stop:4, max_controllers_per_stop:1}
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
  const activate=(s)=>a.query('select stop_license.activate($1,$2,$3)',[s,'2099-01-01','a'.repeat(64)])
  await assert.rejects(activate({...scope,legacy_camera_bindings:[{stop_id:20,camera_id:7}]}),/policy/i)
  await assert.rejects(activate({...scope,licensed_stop_ids:[10,999]}),/inventory/i)
  await assert.rejects(activate({...scope,licensed_stop_ids:[10,10]}),/inventory/i)
  await activate({...scope,licensed_stop_ids:[]})
  await activate({...scope,licensed_stop_ids:[10]})
  await activate({...scope,legacy_camera_bindings:[]})
  await activate(scope)
  await a.query(sql) // migration rerun never removes enforcement
  await a.query('set role authenticated'); await assert.rejects(a.query('select public.stop_scope_digest()'),/permission denied/)
  assert.deepEqual((await a.query('select id from equipment_outages')).rows,[{id:1}]);await assert.rejects(a.query('select status from cameras'),/permission denied/);
  assert.deepEqual((await a.query('select * from stop_sensor_states')).rows,[{bus_stop_id:10}]);assert.deepEqual((await a.query('select equipment_id from equipment_state')).rows,[{equipment_id:1}]);
  assert.equal((await a.query('select id,name from cameras where id=7')).rowCount,1);await assert.rejects(a.query('select rtsp_url from cameras'),/permission denied/)
  await a.query('reset role;set role service_role');assert.equal((await a.query('select public.stop_scope_digest() as hash')).rows[0].hash,'a'.repeat(64))
  await assert.rejects(activate(scope),/permission denied/);await a.query('reset role')
  await assert.rejects(a.query("update cameras set name='edit' where id=7"),/outside/i)
  await assert.rejects(a.query("update stop_controller_credentials set bus_stop_id=10 where bus_stop_id=20"),/outside/i)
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
  await assert.rejects(a.query("insert into cameras values(100,100,null,'stops')"),/outside/i)
  await a.query("insert into cameras values(100,100,null,'roads');update cameras set module='roads',bus_stop_id=null where id=4")
  await a.query('begin isolation level repeatable read');await a.query('select count(*) from cameras')
  await b.query("update cameras set module='stops',bus_stop_id=10 where id=100")
  await assert.rejects(a.query("update cameras set module='stops',bus_stop_id=10 where id=4"),/serialize|limit/i);await a.query('rollback')
  assert.equal((await a.query('select name from cameras where id=7')).rows[0].name,'legacy')
  assert.equal((await a.query('select ip_address from bus_stops where id=20')).rows[0].ip_address,'192.0.2.2')
 } finally {for(const c of clients) await c.end();await pg.stop();rmSync(dir,{force:true,recursive:true})}
})
