// Opt in with PG_BIN pointing to local PostgreSQL binaries and pg on NODE_PATH.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const sql = file => fs.readFileSync(path.join(__dirname, '../sql',file),'utf8').replaceAll('\r\n','\n')

test('atomic batch on a disposable primary', {skip: !process.env.PG_BIN}, async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'bpg-'))
  const data = path.join(dir,'data')
  const bin = (name,...args) => execFileSync(path.join(process.env.PG_BIN,name),args,{stdio:name==='pg_ctl'?'ignore':'pipe',windowsHide:true})
  const clients = []
  let started = false
  try {
    const windows = process.platform === 'win32'
    const password = require('node:crypto').randomBytes(24).toString('hex')
    const pwfile = path.join(dir,'pw')
    fs.writeFileSync(pwfile,password+'\n',{mode:0o600})
    const port = windows ? 49152 + require('node:crypto').randomInt(16000) : 5432
    bin('initdb','-D',data,'-U','fixture_owner','-A','scram-sha-256','--pwfile',pwfile,'--no-locale','--encoding=UTF8')
    bin('pg_ctl','-D',data,'-l',path.join(dir,'pg.log'),'-o',windows ? `-p ${port} -h 127.0.0.1` : `-k ${dir} -c listen_addresses=''`,'-w','start'); started = true
    async function connect() {
      const c = new (require('pg').Client)({host:windows?'127.0.0.1':dir,port,password,database:'postgres',user:'fixture_owner',ssl:false})
      await c.connect(); clients.push(c); return c
    }
    const a = await connect(), b = await connect(), owner = await connect()
    await owner.query(`create role anon; create role authenticated; create role service_role; create role postgres;
      create table public.bus_stops(id integer primary key, name text,address text, has_controller boolean, ip_address text);
      create table public.cameras(id integer primary key,bus_stop_id integer,module text,rtsp_url text,hls_url text,status text);
      create table public.stop_sensor_states(bus_stop_id integer); create table public.stop_controller_credentials(bus_stop_id integer);
      create table public.equipment_state(equipment_type text,equipment_id integer,bus_stop_id integer);
      insert into bus_stops(id,has_controller,ip_address) select i,i between 21 and 39,case when i=40 then '192.0.2.1' when i=41 then chr(160) || chr(9) else ' ' end from generate_series(1,42)i;
      insert into cameras select i,42,'stops' from generate_series(1,5)i; update bus_stops set has_controller=true where id=42;`)
    await owner.query("insert into cameras values(7,1,'stops')")
    await owner.query(sql('signed_stop_scope.sql'))
    const range = start => Array.from({length:20},(_,i)=>start+i)
    const old = range(1), next = range(21), digest = 'a'.repeat(64)
    await owner.query(`select stop_license.install_quota(20,'2099-01-01',$1,'fixture',$2)`,[digest,old])
    const state = async () => (await owner.query('select to_jsonb(p) s from stop_license.policy p')).rows[0].s
    const originalFunctions = async () => (await owner.query(`select oid,pg_get_functiondef(oid) def,proacl::text acl from pg_proc
      where oid in ('public.stop_activation_snapshot()'::regprocedure,'public.change_stop_activation(text,bigint,int,int)'::regprocedure) order by oid`)).rows
    const functionsBefore=await originalFunctions()
    const before = await state()
    await owner.query('alter default privileges in schema public grant execute on functions to anon,authenticated,postgres')
    await owner.query(sql('batch_stop_scope.up.sql'))
    await owner.query(sql('admin_audit_log.sql'))
    await owner.query(sql('stop_activation_audit.sql'))
    const snap = async c => (await c.query('select public.stop_activation_snapshot() s')).rows[0].s
    const batch = (c,r,rm,add,d=digest) => c.query('select public.change_stop_activation_batch(expected_digest=>$1,expected_revision=>$2,remove_ids=>$3,add_ids=>$4)',[d,r,rm,add])
    const single = (c,r,rm,add) => c.query('select public.change_stop_activation($1,$2,$3,$4)',[digest,r,rm,add])
    for (const role of ['anon','authenticated','postgres']) {
      await a.query(`set role ${role}`); await assert.rejects(batch(a,1,old,next),{code:'42501'})
    }
    await a.query('set role service_role'); await b.query('set role service_role')
    assert.deepEqual(await state(),before)
    await owner.query("insert into cameras values(6,41,'stops')").then(
      ()=>assert.fail('cannot assign a camera to an inactive stop'), error=>assert.match(error.message,/outside/))
    const initial = await snap(a), r = initial.revision
    assert.deepEqual(initial.active_stop_ids,old)
    for(const [rm,add] of [[null,[]],[[],[]],[[1,1],[]],[[null],[]],[[1],[1]],[[21],[]],[[],[20]],[[1],[0]],[[1],[99]],[[1],[41]],[[1],[42]],[[],[21]],[[[1,2]],[]]]) {
      await assert.rejects(batch(a,r,rm,add),{code:'P0001'})
    }
    await assert.rejects(batch(a,r,old,next,'stale'),{code:'P0001'})
    await assert.rejects(single(a,r,1,41),{code:'P0001'})
    assert.deepEqual((await snap(a)),initial)
    await a.query('begin'); await batch(a,r,old,next); await a.query('rollback'); assert.deepEqual(await snap(a),initial)
    assert.equal((await owner.query('select * from admin_audit_log')).rowCount,0)
    await a.query('begin')
    await a.query("select public.change_stop_activation_audited($1,$2,$3,$4,'11111111-1111-1111-1111-111111111111','test@example.org')",[digest,r,old,next])
    const racing = assert.rejects(single(b,r,1,21),/stale/i)
    let blocked = false
    for(let i=0; i<100 && !blocked; i++) {
      blocked=(await owner.query('select $1::int=any(pg_blocking_pids($2)) ok',[a.processID,b.processID])).rows[0].ok
      if(!blocked) await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.ok(blocked); assert.deepEqual(await snap(owner),initial)
    assert.equal((await snap(a)).draining,true); assert.equal((await state()).admit_after,null)
    await a.query('commit'); await racing
    const drain=await snap(b)
    assert.deepEqual(drain,{...initial,draining:true,pending_stop_id:null,active_stop_ids:[],revision:r+1})
    const remaining=(await owner.query("select extract(epoch from admit_after-clock_timestamp())::float8 sec from stop_license.policy")).rows[0].sec
    assert.ok(remaining>28 && remaining<=30)
    await assert.rejects(batch(a,r+1,[],next),/drain/i)
    await assert.rejects(owner.query(sql('batch_stop_scope.down.sql')),/drain/i); await owner.query('rollback')
    assert.deepEqual(await snap(b),drain)
    await owner.query('select pg_sleep(30.1)')
    const final={...initial,active_stop_ids:next,revision:r+2}
    assert.deepEqual(await snap(a),final)
    const log=(await owner.query('select * from admin_audit_log order by id')).rows
    assert.equal(log.length,2)
    assert.deepEqual(log[0].details.disabled,old)
    assert.deepEqual(log[0].details.pending_ids,next)
    assert.deepEqual(log[1].details.enabled,next)
    assert.equal(log[1].actor_email,'test@example.org')
    assert.equal(log[1].details.operation_revision,log[0].details.operation_revision)
    assert.deepEqual(log[1].details.after.active_stop_ids,next)
    await owner.query(sql('stop_activation_audit.down.sql'))
    await a.query('begin')
    await batch(a,r+2,[21],[1])
    assert.equal((await snap(a)).pending_stop_id,1)
    await a.query('rollback')
    // A late DROP dependency makes the inverse fail after the replacements. DDL must roll back too.
    await owner.query('create view public.fixture_block_inverse as select ids from stop_license.pending_batch')
    const guarded=await originalFunctions()
    await assert.rejects(owner.query(sql('batch_stop_scope.down.sql')),{code:'2BP01'}); await owner.query('rollback')
    assert.deepEqual(await originalFunctions(),guarded); assert.deepEqual(await snap(a),final)
    await owner.query('drop view public.fixture_block_inverse')
    // Removal-only drains even without a reservation; additions into free slots do not drain.
    await a.query('begin'); await batch(a,r+2,[21,22],[]); assert.deepEqual((await snap(a)).active_stop_ids,next.slice(2)); await a.query('rollback')
    await owner.query('begin'); await owner.query('update stop_license.policy set active_ids=active_ids[3:20]');
    await batch(owner,r+2,[],[21,22]); assert.deepEqual(await snap(owner),{...final,revision:r+3,active_stop_ids:[...next.slice(2),21,22]}); await owner.query('rollback')
    const saved=await state(); await owner.query(sql('batch_stop_scope.down.sql'))
    assert.deepEqual(await originalFunctions(),functionsBefore)
    assert.deepEqual(await state(),{...before,active_ids:next,membership_version:saved.membership_version})
    assert.deepEqual(await snap(a),final); await assert.rejects(batch(b,r+2,next,old),{code:'42883'})
    await single(b,r+2,21,1); assert.equal((await snap(a)).pending_stop_id,1)
  } catch (error) {
    if (!started && fs.existsSync(path.join(dir,'pg.log'))) console.error(fs.readFileSync(path.join(dir,'pg.log'),'utf8'))
    throw error
  } finally {
    await Promise.all(clients.map(c=>c.end())); if(started) bin('pg_ctl','-D',data,'-m','immediate','-w','stop'); fs.rmSync(dir,{recursive:true,force:true})
  }
})
