import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')

const db = new PGlite()
const from = '2025-01-01T00:00:00Z'
const to = '2025-01-02T00:00:00Z'
const alerts = async (start = from, end = to, types = ['smoking', 'bin_full']) =>
    (await db.query(`SELECT * FROM public.map_stop_alert_heatmap(p_from => $1, p_to => $2, p_types => $3) ORDER BY bus_stop_id`, [start, end, types])).rows
const occupancy = async (start = from, end = to) =>
    (await db.query(`SELECT * FROM public.map_stop_occupancy_heatmap(p_from => $1, p_to => $2) ORDER BY bus_stop_id`, [start, end])).rows

before(async () => {
    await db.exec(`
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon;
        CREATE TABLE cameras(camera_index integer PRIMARY KEY, bus_stop_id integer);
        CREATE TABLE alerts(camera_index integer, timestamp timestamptz, alert_type text, severity float8);
        CREATE TABLE busyness_windows(location_id text, window_start timestamptz, person_count_avg integer, person_count_max integer, sample_count integer);
        GRANT SELECT ON cameras, alerts, busyness_windows TO authenticated, service_role;
        INSERT INTO cameras VALUES (1,10),(2,10),(3,20),(4,NULL);
        INSERT INTO alerts VALUES
            (1,'2024-12-31 23:59:59Z','smoking',10),(1,'${from}','smoking',1.25),
            (2,'${from}','bin_full',NULL),(2,'2025-01-01 23:59:59Z','smoking',2.75),
            (3,'${to}','smoking',20),(3,'${from}','camera_offline',30),(4,'${from}','bin_full',40);
    `)
    await db.exec(readFileSync(new URL('../sql/map_stop_heatmap.sql', import.meta.url), 'utf8'))
})
after(() => db.close())

for (const [name, query] of Object.entries({ alerts, occupancy })) {
    test(`${name} interval is positive, finite and at most 336 hours`, async () => {
        await query(from, '2025-01-15T00:00:00Z')
        for (const [start, end] of [[from, '2025-01-15T00:00:00.000001Z'], [to, from], [from, from], [null, to], [from, null], [from, 'infinity']]) {
            await assert.rejects(query(start, end), { code: '22023' })
        }
    })
}

test('occupancy respects window boundaries, location prefixes and caller visibility', async () => {
    await db.exec(`BEGIN;
        INSERT INTO busyness_windows VALUES ('42-a','${from}',11,18,120),
            ('42-b','${from}',NULL,NULL,1), ('42-a','${to}',80,90,25),
            ('','${from}',99,99,1), ('invalid-stop','${from}',99,99,1),
            ('999999999999999999999999','${from}',99,99,1), ('5','${from}',2,3,1);
        ALTER TABLE busyness_windows ENABLE ROW LEVEL SECURITY;
        CREATE POLICY visible_windows ON busyness_windows TO authenticated USING (location_id <> '5');
        SET LOCAL ROLE anon; SAVEPOINT denied;`)
    try {
        await assert.rejects(occupancy(), /permission denied for function map_stop_occupancy_heatmap/)
        await db.exec('ROLLBACK TO denied; SET LOCAL ROLE authenticated;')
        assert.deepEqual(await occupancy(), [{ bus_stop_id: 42, average_people: 5.5, peak_people: 18, sample_count: 2 }])
        assert.deepEqual(await occupancy('2025-02-01', '2025-02-02'), [])
        await db.exec('SET LOCAL ROLE service_role;')
        assert.deepEqual(await occupancy(), [])
    } finally { await db.exec('ROLLBACK') }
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
