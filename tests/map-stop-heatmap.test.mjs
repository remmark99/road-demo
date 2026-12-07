import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')

const { btree_gist } = await import(process.env.PGLITE_BTREE_GIST_MODULE || '@electric-sql/pglite/contrib/btree_gist')
const db = new PGlite({ extensions: { btree_gist } })
const from = '2025-01-01T00:00:00Z'
const to = '2025-01-02T00:00:00Z'
const alerts = async (start = from, end = to, types = ['smoking', 'bin_full']) =>
    (await db.query(`SELECT * FROM public.map_stop_alert_heatmap(p_from => $1, p_to => $2, p_types => $3) ORDER BY bus_stop_id`, [start, end, types])).rows
const occupancy = async (start = from, end = to) =>
    (await db.query(`SELECT * FROM public.map_stop_occupancy_heatmap(p_from => $1, p_to => $2) ORDER BY bus_stop_id`, [start, end])).rows

const occupancyV2 = async (start = from, end = to) =>
    (await db.query(`SELECT * FROM public.map_stop_occupancy_heatmap_v2($1,$2) ORDER BY bus_stop_id`, [start, end])).rows

// Model auth.uid() and the caller-visible profile used by map_inventory_read.
const profileFixture = `
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text, modules text[]);
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_profile ON public.profiles TO authenticated USING (id = auth.uid());
    GRANT SELECT ON public.profiles TO authenticated;
    INSERT INTO public.profiles VALUES
        ('00000000-0000-0000-0000-000000000001','viewer',ARRAY['stops']),
        ('00000000-0000-0000-0000-000000000002','viewer',ARRAY['roads']),
        ('00000000-0000-0000-0000-000000000003','admin',NULL);
    SET request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001';`

before(async () => {
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        ${profileFixture}
        ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon;
        CREATE TABLE cameras(camera_index integer PRIMARY KEY, bus_stop_id integer, module text DEFAULT 'stops');
        CREATE TABLE alerts(camera_index integer, timestamp timestamptz, alert_type text, severity float8);
        CREATE TABLE busyness_windows(location_id text, window_start timestamptz, person_count_avg integer, person_count_max integer, sample_count integer, window_end timestamptz);
        INSERT INTO busyness_windows VALUES ('before-migration','2020-02-01',11,18,120,'2020-02-02');
        GRANT SELECT ON cameras, alerts, busyness_windows TO authenticated, service_role;
        INSERT INTO cameras VALUES (1,10),(2,10),(3,20),(4,NULL);
        INSERT INTO alerts VALUES
            (1,'2024-12-31 23:59:59Z','smoking',10),(1,'${from}','smoking',1.25),
            (2,'${from}','bin_full',NULL),(2,'2025-01-01 23:59:59Z','smoking',2.75),
            (3,'${to}','smoking',20),(3,'${from}','camera_offline',30),(4,'${from}','bin_full',40);
    `)
    const migration = readFileSync(new URL('../sql/map_stop_heatmap.sql', import.meta.url), 'utf8')
    await db.exec(migration)
    await db.exec(migration) // safe to reapply on existing installations
    const v2 = readFileSync(new URL('../sql/map_stop_occupancy_heatmap_v2.sql', import.meta.url), 'utf8')
    await db.exec(v2)
    await db.exec(v2)
})
after(() => db.close())

for (const [name, query] of Object.entries({ alerts, occupancy, occupancyV2 })) {
    test(`${name} interval is positive, finite and at most 336 hours`, async () => {
        await query(from, '2025-01-15T00:00:00Z')
        for (const [start, end] of [[from, '2025-01-15T00:00:00.000001Z'], [to, from], [from, from], [null, to], [from, null], [from, 'infinity']]) {
            await assert.rejects(query(start, end), { code: '22023' })
        }
    })
}

test('stops entitlement gates both invoker RPCs and direct epoch reads', async () => {
    await db.exec(`BEGIN;
        INSERT INTO heatmap_private.primary_camera_epochs VALUES ('auth-test',1,10,'${from}','${to}');
        INSERT INTO busyness_windows(location_id, window_start, window_end) VALUES ('auth-test','${from}','2025-01-01T00:01:00Z');
        SET LOCAL ROLE authenticated;
        SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002';`)
    const epochs = async () => (await db.query(`SELECT bus_stop_id FROM heatmap_private.primary_camera_epochs
        WHERE location_id = 'auth-test'`)).rows
    try {
        assert.deepEqual(await epochs(), [])
        for (const query of [alerts, occupancy, occupancyV2]) {
            await db.exec('SAVEPOINT denied')
            await assert.rejects(query(), { code: '42501' })
            await db.exec('ROLLBACK TO denied')
        }
        for (const context of [
            "SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001'", // stops
            "SET LOCAL request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003'", // admin
            "SET LOCAL request.jwt.claim.sub = ''; SET LOCAL ROLE service_role",
        ]) {
            await db.exec(context)
            assert.deepEqual(await epochs(), [{ bus_stop_id: 10 }])
            assert.equal((await occupancyV2())[0].sample_count, 1)
            assert.equal((await alerts())[0].alert_count, 3)
            assert.deepEqual(await occupancy(), [{ bus_stop_id: 10, average_people: 0, peak_people: 0, sample_count: 1 }])
        }
    } finally { await db.exec('ROLLBACK') }
})

test('occupancy never guesses a stop from a legacy location prefix', async () => {
    await db.exec(`BEGIN;
        INSERT INTO busyness_windows VALUES ('42-a','${from}',11,18,120),
            ('42-b','${from}',NULL,NULL,1), ('42-a','${to}',80,90,25),
            ('','${from}',99,99,1), ('invalid-stop','${from}',99,99,1),
            ('999999999999999999999999','${from}',99,99,1), ('5','${from}',2,3,1);
        ALTER TABLE busyness_windows ENABLE ROW LEVEL SECURITY;
        CREATE POLICY visible_windows ON busyness_windows TO authenticated USING (location_id <> '5');
        SET LOCAL ROLE anon; SAVEPOINT denied;`)
    try {
        await assert.rejects(occupancyV2(), /permission denied for function map_stop_occupancy_heatmap_v2/)
        await db.exec('ROLLBACK TO denied')
        await assert.rejects(occupancy(), /permission denied for function map_stop_occupancy_heatmap/)
        await db.exec('ROLLBACK TO denied; SET LOCAL ROLE authenticated;')
        assert.deepEqual(await occupancy(), [])
        assert.deepEqual(await occupancy('2025-02-01', '2025-02-02'), [])
        await db.exec('SET LOCAL ROLE service_role;')
        assert.deepEqual(await occupancy(), [])
    } finally { await db.exec('ROLLBACK') }
})

test('exact site/primary/epoch resolves replay; invalid explicit sources cannot fall back', async () => {
    await db.exec(`BEGIN;
        INSERT INTO heatmap_private.primary_camera_epochs VALUES
            ('100-25',10001,676,'2024-12-01Z','2025-01-01 12:00Z'),
            ('100-25',10002,88,'2025-01-01 12:00Z','2025-02-01Z');
        INSERT INTO busyness_windows(location_id, window_start, person_count_avg, person_count_max, sample_count,
                                     window_end, source_camera_index, source_bus_stop_id) VALUES
            ('100-25','${from}',2,4,3,'${from}',10001,100),
            ('100-25','2025-01-01 01:00Z',10,12,NULL,NULL,NULL,NULL),
            ('100-25','2025-01-01 12:00Z',0,NULL,2,'2025-01-01 12:01Z',10002,NULL),
            ('100-25','2025-01-01 13:00Z',50,51,9,'2025-01-01 14:00Z',10001,NULL),
            ('100-25','2025-01-01 10:00Z',50,51,9,'2025-01-01 11:00Z',1,NULL),
            ('100-25','2025-01-01 11:59Z',50,51,9,'2025-01-01 12:01Z',10001,NULL),
            ('other','${from}',50,51,9,'${from}',10001,100),
            ('100-25','${to}',50,51,9,'${to}',10002,NULL),
            ('100-25','2025-01-01 02:00Z',-1,51,9,NULL,NULL,NULL),
            ('100-25','2025-01-01 03:00Z',NULL,51,9,NULL,NULL,NULL),
            ('100-25','2025-01-01 04:00Z',50,51,0,NULL,NULL,NULL);
        UPDATE cameras SET bus_stop_id = 999;
        ALTER TABLE busyness_windows ENABLE ROW LEVEL SECURITY;
        CREATE POLICY visible_windows ON busyness_windows TO authenticated USING (true);
        SET LOCAL ROLE authenticated;`)
    try {
        assert.deepEqual(await occupancy(), [
            { bus_stop_id: 88, average_people: 0, peak_people: 0, sample_count: 1 },
            { bus_stop_id: 676, average_people: 2, peak_people: 4, sample_count: 1 },
        ])
        assert.deepEqual((await db.query(`SELECT source_bus_stop_id FROM busyness_windows
            WHERE source_camera_index IS NOT NULL AND source_bus_stop_id IS NOT NULL ORDER BY 1`)).rows,
            [{source_bus_stop_id: 88}, {source_bus_stop_id: 88}, {source_bus_stop_id: 676}])
        await db.exec('SET LOCAL ROLE service_role')
        assert.deepEqual(await occupancyV2(), [])
        assert.deepEqual(await occupancy(), []) // source-table RLS still governs the join
    } finally { await db.exec('ROLLBACK') }
})

test('#84 counts each attributed window once regardless of average or raw frame count', async () => {
    await db.exec(`BEGIN;
        INSERT INTO heatmap_private.primary_camera_epochs VALUES
            ('before-migration',0,42,'2020-02-01','2020-02-02');
        INSERT INTO busyness_windows(location_id, window_start, person_count_avg, person_count_max, sample_count, window_end)
            VALUES ('before-migration','2020-02-01',NULL,NULL,1,'2020-02-02');`)
    try {
        const result = () => occupancy('2020-02-01', '2020-02-02')
        // The original #84 fixture: unequal frame counts (120:1), including a NULL average.
        assert.deepEqual(await result(), [{ bus_stop_id: 42, average_people: 5.5, peak_people: 18, sample_count: 2 }])
        await db.exec(`UPDATE busyness_windows SET sample_count = CASE WHEN person_count_avg IS NULL THEN -3 ELSE 0 END
                       WHERE location_id = 'before-migration'`)
        assert.deepEqual(await result(), [{ bus_stop_id: 42, average_people: 5.5, peak_people: 18, sample_count: 2 }])
        await db.exec(`INSERT INTO busyness_windows VALUES ('before-migration','2020-02-01',-5,20,NULL,'2020-02-02')`)
        assert.deepEqual(await result(), [{ bus_stop_id: 42, average_people: 2, peak_people: 20, sample_count: 3 }])
    } finally { await db.exec('ROLLBACK') }
})

test('v2 adds observed bounds to v1 groups without including unattributed windows', async () => {
    await db.exec(`BEGIN;
        INSERT INTO heatmap_private.primary_camera_epochs VALUES ('site',1,10,'${from}','2025-01-03');
        INSERT INTO busyness_windows(location_id,window_start,window_end,person_count_avg,source_camera_index) VALUES
            ('site','2025-01-01 01:05Z','2025-01-01 01:07Z',0,1),
            ('site','${from}','2025-01-02 06:00Z',99,2),
            ('site','${to}','2025-01-02 08:00Z',99,1);
        INSERT INTO busyness_windows(location_id,window_start,window_end,person_count_avg) VALUES
            ('site','2025-01-01 23:59Z','2025-01-02 00:02Z',8);
        SET LOCAL ROLE authenticated;`)
    try {
        const rows = await occupancyV2()
        assert.deepEqual(rows.map(({first_observed_at,last_observed_at,...metrics}) => metrics), await occupancy())
        assert.deepEqual(rows.map(row => [row.first_observed_at.toISOString(), row.last_observed_at.toISOString()]),
            [['2025-01-01T01:05:00.000Z','2025-01-02T00:02:00.000Z']])
    } finally { await db.exec('ROLLBACK') }
})

test('unknown ends cannot establish full coverage for frozen, replay, live or omitted identity', async () => {
    await db.exec(`BEGIN;
        INSERT INTO busyness_windows(location_id,window_start) VALUES ('unended','${from}');
        INSERT INTO busyness_windows(location_id,window_start,source_camera_index) VALUES ('unended','${from}',1);
        INSERT INTO heatmap_private.primary_camera_epochs VALUES ('unended',1,10,'${from}','${to}');
        INSERT INTO busyness_windows(location_id,window_start,source_camera_index) VALUES ('unended','${from}',1);
        SELECT heatmap_private.enroll_primary('unended',1,10);
        INSERT INTO busyness_windows(location_id,window_start,source_camera_index) VALUES ('unended',clock_timestamp(),1);`)
    try {
        assert.deepEqual(await occupancy(), [])
        assert.equal((await db.query(`SELECT count(source_bus_stop_id) AS n FROM busyness_windows WHERE location_id='unended'`)).rows[0].n, 0)
    } finally { await db.exec('ROLLBACK') }
})

test('late archive resolves only omitted legacy or exact explicit site, camera and capture interval', async () => {
    await db.exec(`BEGIN;
        INSERT INTO busyness_windows(location_id,window_start,window_end,source_camera_index,person_count_avg) VALUES
            ('late','${from}','${to}',0,7), ('late','${from}','${to}',NULL,90),
            ('late','${from}','${to}',-1,90), ('late','${from}','${to}',1,90),
            ('wrong-site','${from}','${to}',0,90), ('late','${to}','${to}',0,90),
            ('late','${from}','2025-01-03',0,90);`)
    try {
        assert.deepEqual(await occupancy(from, '2025-01-03'), [])
        await db.exec(`INSERT INTO heatmap_private.primary_camera_epochs VALUES ('late',0,42,'${from}','${to}')`)
        assert.deepEqual(await occupancy(from, '2025-01-03'), [{ bus_stop_id: 42, average_people: 7, peak_people: 0, sample_count: 1 }])
        assert.equal((await db.query(`SELECT count(source_bus_stop_id) AS n FROM busyness_windows WHERE location_id = 'late'`)).rows[0].n, 0)
    } finally { await db.exec('ROLLBACK') }
})

test('migration over a nullable-source draft does not relabel ambiguous old NULLs as omitted', async () => {
    // Isolate this alternative starting schema from the #84 upgrade fixture.
    const draft = new PGlite({ extensions: { btree_gist } })
    try {
        await draft.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
            ${profileFixture}
            CREATE TABLE cameras(camera_index integer, module text, bus_stop_id integer);
            CREATE TABLE busyness_windows(location_id text, window_start timestamptz, window_end timestamptz,
                person_count_avg integer, person_count_max integer, source_camera_index integer, source_bus_stop_id integer);
            INSERT INTO busyness_windows VALUES ('site','${from}','${to}',90,90,NULL,NULL), ('site','${from}','${to}',2,2,0,NULL),
                ('site','${from}',NULL,90,90,0,42);`)
        const migration = readFileSync(new URL('../sql/map_stop_heatmap.sql', import.meta.url), 'utf8')
        await draft.exec(migration)
        await draft.exec(`INSERT INTO heatmap_private.primary_camera_epochs VALUES ('site',0,42,'${from}','${to}');
            INSERT INTO busyness_windows(location_id,window_start,window_end,person_count_avg) VALUES ('site','${from}','${to}',4);
            INSERT INTO busyness_windows(location_id,window_start,window_end,person_count_avg,source_camera_index,source_camera_omitted)
                VALUES ('site','${from}','${to}',90,NULL,true);`)
        await draft.exec(migration)
        assert.deepEqual((await draft.query(`SELECT * FROM map_stop_occupancy_heatmap($1,$2)`, [from,to])).rows,
            [{ bus_stop_id: 42, average_people: 3, peak_people: 2, sample_count: 2 }])
    } finally { await draft.close() }
})

test('live enrollment starts now and is invalidated on move, including move-away-and-back', async () => {
    await db.exec(`BEGIN;
        SELECT heatmap_private.enroll_primary('fixture-live', 1, 10);
        INSERT INTO busyness_windows(location_id, window_start, window_end, source_camera_index)
            VALUES ('fixture-live', '${from}', '${to}', 1),
                   ('fixture-live', clock_timestamp(), clock_timestamp(), 1);
        UPDATE cameras SET bus_stop_id = 77 WHERE camera_index = 1;
        UPDATE cameras SET bus_stop_id = 10 WHERE camera_index = 1;
        INSERT INTO busyness_windows(location_id, window_start, window_end, source_camera_index)
            VALUES ('fixture-live', clock_timestamp(), clock_timestamp(), 1);`)
    try {
        const { rows } = await db.query("SELECT source_bus_stop_id FROM busyness_windows WHERE location_id = 'fixture-live' ORDER BY window_start")
        assert.deepEqual(rows.map(r => r.source_bus_stop_id), [null, 10, null])
    } finally { await db.exec('ROLLBACK') }
})

test('epoch conflicts fail closed and frozen attribution cannot be rewritten', async () => {
    await db.exec(`BEGIN;
        INSERT INTO heatmap_private.primary_camera_epochs VALUES ('site',10,8,'${from}','${to}');
        INSERT INTO busyness_windows(location_id,window_start,window_end,source_camera_index) VALUES ('site','${from}','${to}',10);`)
    try {
        for (const [sql, code] of [
            [`INSERT INTO heatmap_private.primary_camera_epochs VALUES ('site',11,9,'2025-01-01 01:00Z','${to}')`, '23P01'],
            [`INSERT INTO heatmap_private.primary_camera_epochs VALUES ('other',10,9,'${from}','${to}')`, '23P01'],
            ['UPDATE heatmap_private.primary_camera_epochs SET bus_stop_id = 9', 'P0001'],
            ['DELETE FROM heatmap_private.primary_camera_epochs', 'P0001'],
            ['TRUNCATE heatmap_private.primary_camera_epochs', 'P0001'],
            ['UPDATE busyness_windows SET source_bus_stop_id = NULL', 'P0001'],
            ['UPDATE busyness_windows SET source_camera_omitted = NOT source_camera_omitted', 'P0001'],
            ["UPDATE busyness_windows SET location_id = 'different'", 'P0001'],
            ["SET LOCAL ROLE service_role; INSERT INTO heatmap_private.primary_camera_epochs VALUES ('other',11,9,'2020-01-01','2021-01-01')", '42501'],
        ]) {
            await db.exec('SAVEPOINT invalid')
            await assert.rejects(db.exec(sql), { code })
            await db.exec('ROLLBACK TO invalid')
        }
    } finally { await db.exec('ROLLBACK') }
})

for (const evidence of ['snapshot', 'live']) {
    test(`epoch insert rejects intersecting ${evidence} contradictions on either identity`, async () => {
        await db.exec('BEGIN')
        try {
            // Fixed historical fixture for an interval that was verified while capturing.
            await db.exec(`INSERT INTO heatmap_private.live_primary VALUES (1,'capture',10,'2025-01-01 01:00Z')`)
            if (evidence === 'snapshot') {
                await db.exec(`INSERT INTO busyness_windows(location_id,window_start,window_end,source_camera_index)
                    VALUES ('capture','2025-01-01 01:00Z','2025-01-01 03:00Z',1);
                    DELETE FROM heatmap_private.live_primary;`)
            }
            const insert = (site, camera, stop, start, end) => db.query(`INSERT INTO heatmap_private.primary_camera_epochs
                VALUES ($1,$2,$3,$4,$5)`, [site,camera,stop,start,end])
            for (const tuple of [['capture',1,20], ['capture',2,10], ['other',1,10]]) {
                await db.exec('SAVEPOINT conflict')
                await assert.rejects(insert(...tuple, '2025-01-01 02:00Z', to), { code: '23514' })
                await db.exec('ROLLBACK TO conflict')
            }
            // Touching endpoints, a different identity pair sharing a stop, and corroboration are OK.
            await insert('capture',2,20, from,'2025-01-01 01:00Z')
            await insert('other',3,10,'2025-01-01 01:00Z', to)
            await insert('capture',1,10,'2025-01-01 01:00Z','2025-01-01 03:00Z')
            if (evidence === 'snapshot') await insert('capture',2,20,'2025-01-01 03:00Z',to)
        } finally { await db.exec('ROLLBACK') }
    })
}

test('both CSV imports reject swapped headers, including header-only files', async () => {
    const script = readFileSync(new URL('../sql/map_stop_heatmap_provision.sql', import.meta.url), 'utf8')
    await db.exec(script.slice(script.indexOf('BEGIN'), script.indexOf('\\copy')))
    try {
        const copies = script.split('\n').filter(line => line.startsWith('\\copy'))
        assert.equal(copies.length, 2)
        for (const [i,line] of copies.entries()) {
            const sql = line.slice(1).replace(/'[^']+\.csv'/, "'/dev/blob'")
            const header = ['location_id','source_camera_index','bus_stop_id']
            if (i === 0) header.push('valid_from','valid_to')
            await db.exec(sql, { blob: new Blob([header.join(',')+'\n']) })
            header.splice(1, 2, 'bus_stop_id', 'source_camera_index')
            await db.exec('SAVEPOINT bad_header')
            await assert.rejects(db.exec(sql, { blob: new Blob([header.join(',')+'\n']) }), /header/i)
            await db.exec('ROLLBACK TO bad_header')
        }
    } finally { await db.exec('ROLLBACK') }
})

test('operator provisioning SQL can be reapplied without changing verified epochs', async () => {
    // Execute the runbook's SQL; stand in for the two psql client-side CSV uploads only.
    const script = readFileSync(new URL('../sql/map_stop_heatmap_provision.sql', import.meta.url), 'utf8')
        .replace(/^\\set .*$/m, '')
        .replace(/^\\copy epochs.*$/m, `INSERT INTO epochs VALUES ('import-site',1,10,'2020-01-01','2020-01-02');`)
        .replace(/^\\copy enrollment.*$/m, `INSERT INTO enrollment VALUES ('import-site',1,10);`)
    await db.exec(script)
    const first = (await db.query('SELECT * FROM heatmap_private.live_primary')).rows
    assert.equal(first.length, 1)
    await db.exec(script)
    assert.deepEqual((await db.query('SELECT * FROM heatmap_private.live_primary')).rows, first)
    assert.equal((await db.query('SELECT count(*) AS n FROM heatmap_private.primary_camera_epochs')).rows[0].n, 1)
})

// PGlite has one session. Opt in to a disposable native PG15+ cluster for lock visibility.
test('native import sees a concurrent capture committed while waiting', { skip: !process.env.HEATMAP_PG_BIN }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-pg-'))
    const bin = name => join(process.env.HEATMAP_PG_BIN, name)
    const run = (name,args) => execFileSync(bin(name), args, { cwd: dir, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] })
    const args = ['-X','-h',dir,'-U','postgres','-d','postgres','-qAt','-v','ON_ERROR_STOP=1']
    const query = sql => run('psql',[...args,'-c',sql]).trim()
    const file = name => fileURLToPath(new URL(`../sql/${name}.sql`, import.meta.url))
    let started = false, writer, importer
    try {
        run('initdb',['-D','data','-U','postgres','-A','trust','--no-locale'])
        run('pg_ctl',['-D','data','-l','server.log','-o',`-h '' -k '${dir}'`,'-w','start'])
        started = true
        query(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
            CREATE TABLE cameras(camera_index int, module text, bus_stop_id int);
            CREATE TABLE busyness_windows(location_id text, window_start timestamptz, window_end timestamptz,
                person_count_avg int, person_count_max int); INSERT INTO cameras VALUES (1,'stops',10)`)
        run('psql',[...args,'-f',file('map_stop_heatmap')])
        writeFileSync(join(dir,'epochs.csv'),'location_id,source_camera_index,bus_stop_id,valid_from,valid_to\nrace,1,20,2025-01-01,2025-01-02\n')
        writeFileSync(join(dir,'enrollment.csv'),'location_id,source_camera_index,bus_stop_id\n')
        writer = spawn(bin('psql'),args,{cwd:dir})
        const ready = once(writer.stdout,'data')
        writer.stdin.write(`BEGIN; INSERT INTO heatmap_private.live_primary VALUES (1,'race',10,'2025-01-01');
            INSERT INTO busyness_windows(location_id,window_start,window_end,source_camera_index)
              VALUES ('race','2025-01-01','2025-01-02',1); DELETE FROM heatmap_private.live_primary; SELECT 'ready';\n`)
        assert.match(String((await ready)[0]), /ready/)
        importer = spawn(bin('psql'),[...args,'-f',file('map_stop_heatmap_provision')],{cwd:dir})
        const finished = once(importer,'close')
        let error = ''
        importer.stderr.on('data',chunk => { error += chunk })
        const waiting = () => query(`SELECT EXISTS (SELECT FROM pg_locks WHERE relation='busyness_windows'::regclass AND NOT granted)`)
        const deadline = Date.now()+2500
        while (waiting() !== 't') {
            assert.ok(Date.now() < deadline, 'import must wait for the in-flight window')
            await new Promise(resolve => setTimeout(resolve,20))
        }
        writer.stdin.end('COMMIT;\n')
        assert.notEqual((await finished)[0], 0)
        assert.match(error, /contradicts captured stop snapshot/)
        assert.equal(query('SELECT count(*) FROM heatmap_private.primary_camera_epochs'), '0')
    } finally {
        writer?.kill(); importer?.kill()
        if (started) run('pg_ctl',['-D','data','-m','immediate','-w','stop'])
        rmSync(dir,{recursive:true,force:true})
    }
})

test('alert caller must have execute and can see only its own visible source rows', async () => {
    await db.exec(`BEGIN; ALTER TABLE alerts ENABLE ROW LEVEL SECURITY;
        CREATE POLICY visible_alerts ON alerts TO authenticated USING (camera_index = 1);
        SET LOCAL ROLE anon;`)
    try {
        await db.exec('SAVEPOINT denied')
        await assert.rejects(alerts(), /permission denied for function map_stop_alert_heatmap/)
        await db.exec('ROLLBACK TO denied; SET LOCAL ROLE authenticated;')
        assert.equal((await alerts())[0].alert_count, 1)
        await db.exec('SET LOCAL ROLE service_role;')
        assert.equal((await alerts())[0].alert_count, 0)
    } finally { await db.exec('ROLLBACK') }
})

test('alerts group cameras by stop, preserve fractional severity and retain zero-count stops', async () => {
    const expected = [
        { bus_stop_id: 10, alert_count: 3, by_type: { smoking: 2, bin_full: 1 }, max_severity: 2.75 },
        { bus_stop_id: 20, alert_count: 0, by_type: {}, max_severity: 0 },
    ]
    assert.deepEqual(await alerts(), expected)
    assert.deepEqual(await alerts(from, to, []), expected)
    assert.deepEqual(await alerts(from, to, null), expected)
    assert.deepEqual(await alerts(from, to, ['camera_offline']), [
        { bus_stop_id: 10, alert_count: 0, by_type: {}, max_severity: 0 },
        { bus_stop_id: 20, alert_count: 1, by_type: { camera_offline: 1 }, max_severity: 30 },
    ])
})
