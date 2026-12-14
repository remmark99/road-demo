import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { PGlite } = await import('@electric-sql/pglite')

for (const idType of ['uuid DEFAULT gen_random_uuid()', 'bigint GENERATED ALWAYS AS IDENTITY'])
test(`durable temperature lifecycle, continuity and permissions (${idType})`, async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE TABLE bus_stops(id integer PRIMARY KEY); INSERT INTO bus_stops VALUES(7),(8);
      CREATE TABLE profiles(id uuid, role text, modules text[]); CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL AS $$ SELECT current_setting('test.uid', true)::uuid $$;
      INSERT INTO profiles VALUES ('00000000-0000-0000-0000-000000000001','user',ARRAY['stops']),
        ('00000000-0000-0000-0000-000000000002','user',ARRAY['roads']);
      GRANT SELECT ON profiles TO authenticated; GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE controller_alerts(id ${idType} PRIMARY KEY,
        module_name text, bus_stop_id integer, element integer, address integer, category text,
        alarm text, prev_alarm text, value float8, message text NOT NULL);
      GRANT SELECT,INSERT,UPDATE ON controller_alerts TO service_role;
      GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO service_role;`)
    const migration = readFileSync(new URL('../sql/temperature_episodes_migration.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    const rows = async sql => (await db.query(sql)).rows
    const ts = sec => new Date(Date.UTC(2020,0,1) + 1000 * sec).toISOString()
    const send = async (sec, level, value, delay=1, id=7) => {
      const obs = {id, value, normal:level, low:level, high:level, address:0,
        low_message:'low!', high_message:'high!'}
      return (await db.query('select record_temperature_observations($1,$2,$3,$4) as verdict',
        [ts(sec),delay,45,JSON.stringify([obs])])).rows[0].verdict
    }
    await db.exec('set role service_role');
    await send(0,'low',-6); await send(45,null,null); await send(60,'low',-7)
    await send(200,'low',-8); await send(240,'low',-9)
    assert.deepEqual(await rows('select id from temperature_episodes'),[])
    await db.exec('reset role'); await db.exec(migration); await db.exec('set role service_role') // pending state remains usable by a fresh caller
    assert.equal((await send(260,'low',-10))['7'],'low')
    await send(260,'low',-10); await send(225,'normal',10); await send(300,null,null)
    await send(600,'low',-15); await send(630,'high',40); await send(660,'normal',10)
    await send(680,'high',39,0); await send(690,'normal',10)
    await send(690,'low',-20,0,8)
    const e = await rows('select * from temperature_episodes order by confirmed_at,bus_stop_id')
    assert.equal(e.length,3); assert.equal(e[0].direction,'low'); assert.equal(e[0].start_value,-8)
    for (const [k,t] of [['started_at',200],['confirmed_at',260],['ended_at',630]])
      assert.equal(+e[0][k],Date.parse(ts(t)))
    const notifications = await rows('select id,metadata from controller_alerts')
    for (const episode of e) {
      const detail = notifications.find(n => String(n.id) === String(episode.alert_id))?.metadata.temperature_episode
      assert.equal(detail?.id,episode.id)
      assert.equal(detail?.end_value,episode.end_value)
    }
    assert.equal(e[0].end_value,40); assert.equal(e[1].direction,'high'); assert.equal(e[2].ended_at,null)
    assert.deepEqual((await rows('select message from controller_alerts order by bus_stop_id,message')).map(r=>r.message),['high!','low!','low!'])
    await db.exec('set role authenticated'); await assert.rejects(send(700,'high',90));
    await assert.rejects(rows('select * from temperature_episode_state'))
    await db.exec("set test.uid='00000000-0000-0000-0000-000000000001'")
    assert.equal((await rows('select * from temperature_episodes')).length,3)
    await db.exec("set test.uid='00000000-0000-0000-0000-000000000002'")
    assert.deepEqual(await rows('select * from temperature_episodes'),[])
    await db.exec('reset role; set role anon'); await assert.rejects(rows('select * from temperature_episodes'))
  } finally { await db.close() }
})
