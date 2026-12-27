import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')
const seed = readFileSync(new URL('../sql/sites/surgut/memorial-cameras.sql', import.meta.url), 'utf8')

test('Surgut cameras: clean install, repeat, collision and rollback', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`CREATE TABLE cameras (
    id serial primary key, camera_index int unique not null, name text not null,
    description text, module text not null, bus_stop_id int, hls_url text,
    lat double precision not null, lng double precision not null);
    INSERT INTO cameras(camera_index,name,module,lat,lng) VALUES(300003,'Existing','stops',1,2)`)
  await assert.rejects(db.exec(seed), /already in use/)
  assert.deepEqual((await db.query('select name from cameras')).rows,[{ name:'Existing' }])
  await db.exec('update cameras set camera_index=1000')
  await db.exec(seed)
  await db.exec(seed)
  const { rows } = await db.query("select * from cameras where module='memorials' order by camera_index")
  assert.deepEqual(rows.map(c => c.name), ['Огонь и стела', 'Площадь', 'Боковой обзор'])
  assert.deepEqual(rows.map(c => c.hls_url), ['4pod_2','4pod','6pod'].map(n =>
    'https://flussonic.tele-plus.ru/Gagarina_30_'+n+'/index.m3u8'))
  assert.ok(rows.every(c => c.bus_stop_id === null && c.lat === rows[0].lat && c.lng === rows[0].lng))
  await db.exec('update cameras set camera_index=300004 where camera_index=300003')
  await assert.rejects(db.exec(seed), /already registered/)
})
