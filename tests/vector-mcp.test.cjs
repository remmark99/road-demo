const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')
const root = path.resolve(__dirname, '..')
function load(file, mocks = {}, cache = {}) {
  file = path.resolve(root, file)
  if (cache[file]) return cache[file].exports
  const module = { exports: {} }; cache[file] = module
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', code)(id => {
    if (id in mocks) return mocks[id]
    if (id.startsWith('@/')) return load(id.slice(2) + '.ts', mocks, cache)
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id + '.ts'), mocks, cache)
    return require(id)
  }, module, module.exports)
  return module.exports
}

const NOW = Date.parse('2026-11-13T13:40:00Z') // 18:40 по Сургуту
const iso = minutesAgo => new Date(NOW - minutesAgo * 60_000).toISOString()
const tables = {
  bus_stops: [
    { id: 179, name: 'Никольский', short_name: '36-23', description: 'в центр', address: 'пр. Мира, 31', district_id: 1, ip_address: '192.168.1.1', has_controller: true },
    { id: 180, name: 'Никольский', short_name: '36-24', description: 'из центра', address: 'пр. Мира, 30', district_id: 1, ip_address: '192.168.1.2', has_controller: true },
    { id: 601, name: 'ул. Юности', short_name: '50-1', description: null, address: null, district_id: 2, ip_address: null, has_controller: false },
  ],
  districts: [{ id: 1, name: '14-й микрорайон' }, { id: 2, name: 'Центральный' }],
  cameras: [{ camera_index: 10131, bus_stop_id: 179, name: null, module: 'stops' }, { camera_index: 10132, bus_stop_id: 180, name: null, module: 'stops' }, { camera_index: 130, bus_stop_id: 601, name: 'дорожная', module: 'roads' }],
  equipment_state: [
    { equipment_type: 'camera', equipment_id: 131, bus_stop_id: 179, location_id: '73-24', status: 'offline', status_since: iso(90) },
    { equipment_type: 'camera', equipment_id: 132, bus_stop_id: 180, location_id: '73-25', status: 'online', status_since: iso(3000) },
    { equipment_type: 'controller', equipment_id: 179, bus_stop_id: 179, location_id: null, status: 'online', status_since: iso(5000) },
    { equipment_type: 'controller', equipment_id: 180, bus_stop_id: 180, location_id: null, status: 'offline', status_since: iso(30) },
  ],
  alerts: [
    { id: 'a1', alert_type: 'lying_person', camera_index: 10131, timestamp: iso(20), location_id: '73-24', metadata: {} },
    { id: 'a2', alert_type: 'lying_person', camera_index: 10131, timestamp: iso(600), location_id: '73-24', metadata: {} },
    { id: 'a3', alert_type: 'smoking', camera_index: 10132, timestamp: iso(100), location_id: '73-25', metadata: {} },
    { id: 'a4', alert_type: 'smoking', camera_index: 99999, timestamp: iso(5), location_id: '73-25', metadata: {} },
    { id: 'b1', alert_type: 'bin_full', camera_index: 10132, timestamp: iso(200), metadata: { episode_schema: 'bin_episode_v1', bin_episode: { status: 'open', started_at: iso(200), last_seen_at: iso(10), ended_at: null, observation_count: 4 } } },
  ],
  equipment_outages: [
    { equipment_type: 'camera', equipment_id: 131, bus_stop_id: 179, started_at: iso(90), ended_at: null },
    { equipment_type: 'controller', equipment_id: 180, bus_stop_id: 180, started_at: iso(2 * 1440), ended_at: iso(2 * 1440 - 120) },
    { equipment_type: 'controller', equipment_id: 180, bus_stop_id: 180, started_at: iso(500), ended_at: iso(497) },
  ],
  stop_sensor_states: [
    { bus_stop_id: 179, element: 13, category: 'temperature', name: 't', value: -11.2, alarm: 'normal', updated_at: iso(1) },
    { bus_stop_id: 179, element: 13, category: 'humidity', name: 'h', value: 91, alarm: 'normal', updated_at: iso(1) },
    { bus_stop_id: 180, element: 13, category: 'temperature', name: 't', value: 4, alarm: 'normal', updated_at: iso(1) },
  ],
  stop_sensor_history: [
    { bus_stop_id: 179, category: 'temperature', value: -11.2, recorded_at: iso(2) },
    { bus_stop_id: 179, category: 'humidity', value: 91, recorded_at: iso(2) },
    { bus_stop_id: 180, category: 'temperature', value: 4, recorded_at: iso(2) },
    { bus_stop_id: 180, category: 'humidity', value: 50, recorded_at: iso(2) },
  ],
  temperature_episodes: [
    { id: 1, bus_stop_id: 179, direction: 'low', confirmed_at: iso(24 * 60), ended_at: null },
    { id: 2, bus_stop_id: 180, direction: 'high', confirmed_at: iso(60), ended_at: iso(5) },
    { id: 3, bus_stop_id: 180, direction: 'low', confirmed_at: null, ended_at: null },
    { id: 4, bus_stop_id: 180, direction: 'high', confirmed_at: iso(120), ended_at: iso(30) },
    { id: 5, bus_stop_id: 180, direction: 'high', confirmed_at: iso(-1), ended_at: null },
    { id: 6, bus_stop_id: 999, direction: 'high', confirmed_at: iso(5), ended_at: null },
  ],
  controller_alerts: [],
  busyness_windows: [{ location_id: '73-24', window_start: iso(3), person_count_avg: 4, person_count_max: 6 }],
  profiles: [],
}
function fakeDb(rpc = {}, serviceRole = false) {
  return {
    from(table) {
      if (table === 'temperature_episodes' && serviceRole) throw new Error('episode reads must respect caller RLS')
      let rows = [...(tables[table] ?? [])], one = false
      const q = {
        select() { return q }, order() { return q },
        or(expr) {
          const m = expr.match(/^ended_at\.is\.null,ended_at\.(gt|gte)\.(.+)$/)
          if (m) rows = rows.filter(r => r.ended_at === null || (m[1] === 'gt' ? r.ended_at > m[2] : r.ended_at >= m[2]))
          return q
        },
        not(k, op, v) { assert.deepEqual([table, k, op, v], ['bus_stop_merge', 'map_hidden_reason', 'is', null]); rows = rows.filter(r => r[k] != null); return q },
        eq(k, v) { rows = rows.filter(r => r[k] === v); return q },
        in(k, v) { rows = rows.filter(r => v.includes(r[k])); return q },
        gte(k, v) { rows = rows.filter(r => r[k] >= v); return q },
        lte(k, v) { rows = rows.filter(r => r[k] != null && r[k] <= v); return q },
        lt(k, v) { rows = rows.filter(r => r[k] < v); return q },
        range(a, b) { rows = rows.slice(a, b + 1); return q },
        limit(n) { rows = rows.slice(0, n); return q },
        maybeSingle() { one = true; return q }, single() { one = true; return q },
        then(resolve, reject) { return Promise.resolve({ data: one ? rows[0] ?? null : rows, error: null }).then(resolve, reject) },
      }
      return q
    },
    rpc(name, args) { return Promise.resolve(rpc[name] ? { data: rpc[name](args), error: null } : { data: null, error: { message: 'no rpc' } }) },
  }
}
const admin = { createNotificationAdminClient: () => fakeDb({}, true) }
const server = load('lib/mcp/vector/server.ts', { '@/lib/notifications/admin': admin })
const ctx = (rpc) => ({ db: fakeDb(rpc), now: NOW })
const call = async (name, args, rpc) => {
  const result = await server.callVectorTool(ctx(rpc), name, args)
  return { error: result.isError ? result.content[0].text : null, data: result.isError ? null : JSON.parse(result.content[0].text) }
}

test('protocol: initialize, read-only tool list, unknown method and tool', async () => {
  const init = await server.handleVectorRpc(ctx(), 'initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.protocolVersion, '2025-06-18'); assert.equal(init.serverInfo.name, 'vector-city'); assert.match(init.instructions, /Сургут/)
  assert.equal((await server.handleVectorRpc(ctx(), 'initialize', { protocolVersion: '1999-01-01' })).protocolVersion, '2025-11-25')
  const { tools } = await server.handleVectorRpc(ctx(), 'tools/list', {})
  assert.equal(tools.length, 14)
  assert.ok(['create_report', 'create_chart'].every(name => tools.some(t => t.name === name)))
  assert.ok(tools.every(t => t.annotations.readOnlyHint && !t.annotations.destructiveHint && t.inputSchema.additionalProperties === false))
  await assert.rejects(server.handleVectorRpc(ctx(), 'resources/list', {}), e => e.code === -32601)
  await assert.rejects(server.handleVectorRpc(ctx(), 'tools/call', { name: 'drop_table' }), e => e.code === -32602)
})

test('bad arguments come back as a readable tool error, not an exception', async () => {
  assert.match((await call('find_stops', { limit: 'много' })).error, /limit/)
  assert.match((await call('security_events', { from: 'вчера' })).error, /YYYY-MM-DD/)
  assert.match((await call('security_events', { from: '2026-01-01', to: '2026-11-13' })).error, /92/)
  assert.match((await server.callVectorTool(ctx(), 'find_stops', [1])).content[0].text, /объектом/)
})

test('stops are found by words, an ambiguous name lists candidates with ids', async () => {
  const found = (await call('find_stops', { query: 'никольский' })).data
  assert.equal(found.total, 2)
  assert.deepEqual(found.stops.map(s => [s.id, s.name, s.district, s.cameras, s.cameras_online]), [[179, 'Никольский (в центр)', '14-й микрорайон', 1, 0], [180, 'Никольский (из центра)', '14-й микрорайон', 1, 1]])
  assert.equal((await call('find_stops', { offline_only: true })).data.total, 2)
  const ambiguous = await call('get_stop', { stop: 'Никольский' })
  assert.match(ambiguous.error, /179 — Никольский \(в центр\)/)
  assert.match((await call('get_stop', { stop: 'Сатурн' })).error, /не найдена/)
})

test('condition history loads overlapping confirmed intervals for visible stops only', async () => {
  const data = load('lib/stop-conditions-data.ts', { '@/lib/notifications/admin': admin })
  const from = NOW - 30 * 60_000
  const response = await data.buildStopConditions(fakeDb(), from, NOW, NOW)
  assert.deepEqual(response.stops[179].temperatureEpisodes, [
    { direction: 'low', confirmedAt: Date.parse(iso(24 * 60)), endedAt: null },
  ])
  assert.deepEqual(response.stops[180].temperatureEpisodes, [
    { direction: 'high', confirmedAt: Date.parse(iso(60)), endedAt: Date.parse(iso(5)) },
  ])
  assert.equal(response.stops[999], undefined)
})

test('a stop card joins equipment, sensors, events, outages and people', async () => {
  const card = (await call('get_stop', { stop: '179' })).data
  assert.equal(card.stop.name, 'Никольский (в центр)')
  assert.deepEqual(card.equipment.map(e => [e.kind, e.status]), [['камера', 'offline'], ['контроллер датчиков', 'online']])
  assert.equal(card.security_events_24h.total, 2)
  assert.deepEqual(card.condition.issues.slice(0, 2), ['Температура ниже нормы', 'Влажность вне нормы'])
  assert.equal(card.people_now, 4)
  assert.equal(card.outages_7d.count, 1)
})

test('security events map cameras to stops and group them', async () => {
  const events = (await call('security_events', { group_by: 'stop' })).data
  assert.equal(events.total, 4)
  assert.deepEqual(events.by_type, { 'Лежачий человек': 2, 'Курение': 2 })
  // Камера 99999 не из справочника: остановка находится по направлению 73-25.
  assert.deepEqual(events.groups.map(({ key, count }) => ({ key, count })), [{ key: 'Никольский (в центр)', count: 2 }, { key: 'Никольский (из центра)', count: 2 }])
  // Разбивка группы по типам (для графиков с накоплением) сходится с числом событий.
  assert.ok(events.groups.every(g => Object.values(g.by_type).reduce((a, b) => a + b, 0) === g.count))
  const lying = (await call('security_events', { types: ['lying_person'], stop: 179, group_by: 'hour_of_day' })).data
  assert.equal(lying.total, 2)
})

test('equipment status and outages: offline first by duration, short blips skipped, downtime clipped to the period', async () => {
  const status = (await call('equipment_status', {})).data
  assert.deepEqual(status.items.map(i => [i.id, i.minutes]), [[131, 90], [180, 30]])
  assert.deepEqual(status.items.map(i => i.duration), ['1 ч 30 мин', '30 мин'])
  const outages = (await call('equipment_outages', { from: '2026-11-13' })).data
  assert.equal(outages.devices_with_outages, 1)
  assert.equal(outages.worst[0].offline_now, true)
  // Простой за период обрезан периодом, а «не в сети подряд» — полный срок с начала отключения.
  assert.equal(outages.worst[0].offline_for, '1 ч 30 мин')
  const lastHour = (await call('equipment_outages', { from: new Date(NOW - 60 * 60_000).toISOString() })).data
  assert.deepEqual([lastHour.worst[0].downtime, lastHour.worst[0].offline_for], ['1 ч', '1 ч 30 мин'])
  const week = (await call('equipment_outages', { min_minutes: 0 })).data
  assert.equal(week.outages, 3); assert.equal(week.downtime_minutes, 90 + 120 + 3)
  assert.equal(week.downtime, '3 ч 33 мин')
  const args = load('lib/mcp/vector/args.ts')
  assert.deepEqual([101049, 1440, 2862, 60, 0, null].map(args.durationText), ['70 сут 4 ч', '1 сут', '1 сут 23 ч', '1 ч', '0 мин', null])
  const report = load('lib/mcp/vector/report-tool.ts', { '@/lib/notifications/admin': admin })
  assert.ok(!report.outputTable('equipment_status', status).columns.some(c => /duration/i.test(c)))
})

test('overview, conditions, climate, bins and passenger load run end to end', async () => {
  const overview = (await call('system_overview', {})).data
  assert.equal(overview.stops.total, 3); assert.equal(overview.bins_full_now, 1)
  assert.equal(overview.security_events_24h['Лежачий человек'], 2)
  const bad = (await call('stop_conditions', {})).data
  assert.equal(bad.stops[0].stop_id, 179)
  const cold = (await call('stop_climate', { sort: 'coldest' })).data
  assert.deepEqual([cold.stops[0].stop_id, cold.out_of_norm.temperature, cold.out_of_norm.humidity], [179, 1, 1])
  const bins = (await call('bin_episodes', { status: 'open' })).data
  assert.equal(bins.open_now, 1)
  assert.deepEqual([bins.episodes[0].minutes, bins.episodes[0].duration], [200, '3 ч 20 мин'])
  const load = (await call('passenger_load', {}, { get_stop_load_hourly: () => ({ hours: [['73-24', iso(60), 40, 10, 7, 60], ['73-24', iso(120), 20, 10, 3, 60]], latest: [] }) })).data
  assert.deepEqual(load.rows[0], { key: 'Никольский (в центр)', average_people: 3, peak_people: 7 })
})

test('карточка сводки строится из вывода system_overview, подсказки — по использованным инструментам', async () => {
  const cards = load('lib/assistant/overview.ts')
  const card = cards.overviewSummary((await call('system_overview', {})).data)
  assert.ok(cards.isOverviewSummary(card))
  assert.deepEqual([card.asOf, card.cameras, card.controllers, card.binsFull], ['2026-11-13 18:40', { online: 1, total: 2 }, { online: 1, total: 2 }, 1])
  assert.deepEqual(card.events[0], { label: 'Лежачий человек', count: 2 })
  assert.equal(card.conditions.ok + card.conditions.warn + card.conditions.bad + card.conditions.unknown, 3)
  assert.equal(cards.overviewSummary({ text: 'Ошибка' }), null)
  assert.equal(cards.isOverviewSummary({ asOf: 'x' }), false)
  assert.deepEqual(cards.followUps(['system_overview', 'stop_climate'], 'где температура вне нормы?'), ['Где самая высокая влажность?', 'Нарисуй график самых холодных павильонов', 'Сделай отчёт о состоянии павильонов за неделю'])
  assert.deepEqual(cards.followUps(['create_report'], ''), [])
})

test('stop_climate: дубли показаний, устаревшие показания и фильтр «вне нормы»', async () => {
  const saved = tables.stop_sensor_states
  const extra = [
    // Две строки температуры с одним временем: берётся основной элемент 13, а не последняя попавшаяся.
    { bus_stop_id: 180, element: 14, category: 'temperature', name: 't', value: 35, alarm: 'normal', updated_at: iso(1) },
    // Показания многомесячной давности: по числу выше нормы, но нарушением не считаются.
    { bus_stop_id: 601, element: 13, category: 'temperature', name: 't', value: 33.9, alarm: 'warning', updated_at: iso(100000) },
    { bus_stop_id: 601, element: 14, category: 'temperature', name: 't', value: 29.6, alarm: 'warning', updated_at: iso(100000) },
    // Пустое показание свежее настоящего: значение не затирает.
    { bus_stop_id: 179, element: 15, category: 'humidity', name: 'h', value: null, alarm: 'alarm', updated_at: iso(0) },
  ]
  try {
    for (const rows of [[...saved, ...extra], [...extra, ...saved].reverse()]) {
      tables.stop_sensor_states = rows
      const all = (await call('stop_climate', { sort: 'name' })).data
      const byId = Object.fromEntries(all.stops.map(s => [s.stop_id, s]))
      assert.deepEqual([all.stops_with_readings, all.stale_readings, all.out_of_norm.temperature, all.out_of_norm.humidity], [3, 1, 1, 1])
      assert.deepEqual([byId[180].temperature, byId[179].humidity, byId[601].temperature], [4, 91, 33.9])
      assert.deepEqual([byId[601].stale, byId[601].temperature_out_of_norm, byId[179].stale], [true, false, false])
      const hot = (await call('stop_climate', { out_of_norm: 'temperature' })).data
      assert.deepEqual([hot.total, hot.stops.map(s => s.stop_id)], [1, [179]])
    }
    assert.match((await call('stop_climate', { out_of_norm: 'все' })).error, /out_of_norm/)
  } finally {
    tables.stop_sensor_states = saved
  }
})

test('create_report: таблица раздела берётся из базы, а не из текста модели', async () => {
  const result = await call('create_report', {
    title: 'Связь оборудования', subtitle: 'на 13.11.2026', summary: ['Камера 131 не в сети полтора часа.'],
    metrics: [{ label: 'Не в сети', value: '1' }],
    from: '2026-11-13', to: '2026-11-13',
    sections: [{ heading: 'Что не в сети', paragraphs: ['Список из мониторинга.'], table: 'equipment_offline_now' }, { heading: 'Отключения за день', table: 'equipment_outages' }],
  })
  assert.equal(result.error, null)
  const table = result.data.report.sections[0].table
  assert.equal(table.columns[0], 'Оборудование')
  assert.ok(table.rows.some(row => row.includes(131) && row.includes('не в сети')))
  assert.equal(result.data.report.generatedAt, '2026-11-13 18:40')
  assert.ok(Array.isArray(result.data.report.sections[1].table.rows))
  const loose = await call('create_report', { title: 'Отчёт', summary: ['x'], sections: [{ heading: 'Погода', table: 'weather', chart: 'weather' }, { heading: 'Состояние', table: 'stop_conditions_now' }] })
  assert.equal(loose.data.report.sections[0].table, undefined)
  assert.equal(loose.data.report.sections[0].chart, undefined)
  assert.equal(loose.data.report.sections[1].table.title, 'Остановки с нарушениями сейчас')
  assert.match((await call('create_report', { summary: ['x'] })).error, /title/)
})

test('вежливые фразы — готовым ответом без модели, вопросы — модели', () => {
  const assistant = load('lib/assistant/vector-assistant.ts', { '@/lib/notifications/admin': admin })
  const ask = text => assistant.cannedReply([{ id: '1', role: 'user', parts: [{ type: 'text', text }] }])
  assert.match(ask('Привет!'), /^Здравствуйте!/)
  assert.equal(ask('Что ты умеешь?'), assistant.ABILITIES_REPLY)
  assert.match(ask('Спасибо большое'), /^Пожалуйста/)
  assert.equal(ask('Привет, что с урнами?'), null)
  assert.equal(ask('Дай рецепт печенья'), null)
  assert.match(assistant.OFF_TOPIC_REPLY, /только по остановочным павильонам/)
})

test('письмо, поручение и сообщение — текстом: отчёт и графики для такого ответа закрыты', () => {
  const assistant = load('lib/assistant/vector-assistant.ts', { '@/lib/notifications/admin': admin })
  const ask = text => assistant.isTextRequest([{ id: '1', role: 'user', parts: [{ type: 'text', text }] }])
  for (const text of ['Напиши поручение подрядчику по уборке', 'Напиши письмо в департамент о состоянии остановок за неделю',
    'Составь сообщение бригаде связи', 'Житель жалуется, что холодно. Напиши ему ответ', 'Подготовь служебную записку про камеры']) assert.equal(ask(text), true, text)
  for (const text of ['Сделай отчёт за неделю', 'Напиши отчёт для руководства', 'Напиши письмо и приложи график событий',
    'Какие урны переполнены?', 'Сводка по остановкам на сейчас']) assert.equal(ask(text), false, text)
  // Данные для текста берутся кодом по теме просьбы; для остальных тем модель запрашивает их сама.
  const data = text => assistant.textRequestData([{ id: '1', role: 'user', parts: [{ type: 'text', text }] }], NOW)
  assert.deepEqual(data('Напиши поручение подрядчику по уборке'), [['bin_episodes', { status: 'open', limit: 30 }]])
  assert.deepEqual(data('Напиши сообщение бригаде связи: какие контроллеры не в сети дольше недели'), [['equipment_status', { status: 'offline', limit: 30, kind: 'controller' }]])
  assert.deepEqual(data('Подготовь служебную записку: какие камеры не в сети дольше недели')[0][1].kind, 'camera')
  assert.deepEqual(data('Напиши письмо в департамент о состоянии остановок за неделю').map(call => call[0]),
    ['system_overview', 'stop_conditions', 'equipment_status', 'bin_episodes', 'security_events'])
  assert.equal(data('Житель жалуется, что на остановке Горсвет холодно. Напиши ему ответ'), null)
  assert.equal(data('Напиши сообщение коллеге, что я опоздаю на совещание'), null)
  assert.equal(data('Сделай отчёт про урны'), null)
  // В данные для письма не попадают минуты, подтверждения и id; даты — в привычном виде.
  assert.equal(assistant.textData(JSON.stringify({ open_now: 1, episodes: [{ stop_id: 7, stop: 'Горсвет', started: '2026-11-24 10:23', cleaned: null, minutes: 2310, duration: '1 сут 14 ч', confirmations: 23 }] })),
    '{"open_now":1,"episodes":[{"stop":"Горсвет","started":"24.11.2026 10:23","cleaned":null,"duration":"1 сут 14 ч"}]}')
})

test('create_chart: графики из базы разных форм, ошибки — понятным текстом', async () => {
  const byDay = await call('create_chart', { chart: 'security_by_day', from: '2026-11-07', to: '2026-11-13' })
  assert.equal(byDay.error, null)
  assert.equal(byDay.data.chart.type, 'stacked')
  assert.equal(byDay.data.chart.labels.length, 7)
  assert.equal(byDay.data.chart.labels[6], '13.11')
  const total = byDay.data.chart.series.reduce((sum, s) => sum + s.values.reduce((a, b) => a + (b ?? 0), 0), 0)
  const events = (await call('security_events', { from: '2026-11-07', to: '2026-11-13' })).data.total
  assert.equal(total, events)
  const equipment = await call('create_chart', { chart: 'equipment_status_now', type: 'pie' })
  assert.equal(equipment.data.chart.type, 'pie')
  assert.equal(equipment.data.chart.series.length, 1)
  const conditions = await call('create_chart', { chart: 'stop_conditions_now' })
  assert.equal(conditions.data.chart.type, 'donut')
  assert.ok(conditions.data.chart.labelColors.every(Boolean))
  assert.match((await call('create_chart', { chart: 'climate_temperature' })).error, /stop/)
  assert.match((await call('create_chart', { chart: 'weather' })).error, /График должен быть/)
  const report = await call('create_report', { title: 'С графиком', from: '2026-11-07', to: '2026-11-13', summary: ['x'],
    sections: [{ heading: 'События', chart: 'security_by_day', chart_type: 'line' }] })
  assert.equal(report.data.report.sections[0].chart.type, 'line')
  // Модель не указала ни таблицу, ни график — раздел получает их по теме заголовка.
  const bare = await call('create_report', { title: 'Без указаний', from: '2026-11-07', to: '2026-11-13', summary: ['x'], sections: [{ heading: 'События безопасности' }] })
  assert.equal(bare.data.report.sections[0].chart.title, 'События безопасности по дням')
  assert.ok(Array.isArray(bare.data.report.sections[0].table.rows))

  // Списки строкой с JSON внутри и отчёт вовсе без разделов: документ всё равно выходит с разделами, таблицами и графиками.
  const asText = await call('create_report', { title: 'Строкой', from: '2026-11-07', to: '2026-11-13', summary: JSON.stringify(['x', 'y']), sections: JSON.stringify([{ heading: 'События безопасности' }]) })
  assert.deepEqual(asText.data.report.summary, ['x', 'y'])
  assert.equal(asText.data.report.sections[0].chart.title, 'События безопасности по дням')
  const noSections = await call('create_report', { title: 'Без разделов', from: '2026-11-07', to: '2026-11-13', summary: ['x'] })
  assert.deepEqual(noSections.data.report.sections.map(section => section.heading), ['Оборудование и связь', 'События безопасности', 'Загруженность остановок', 'Переполнение урн'])
  assert.ok(noSections.data.report.sections.every(section => Array.isArray(section.table.rows)))
  assert.ok(noSections.data.report.sections.some(section => section.chart))
})

test('вызов инструмента, написанный текстом (разметка GigaChat), выполняется и не попадает в ответ', async () => {
  const { MockLanguageModelV3 } = require('ai/test')
  const { simulateReadableStream } = require('ai')
  const open = (name, attrs = '') => `<｜GCML｜${name}${attrs}>`, close = name => `</｜GCML｜${name}>`
  const reportArgs = {
    title: 'Остановочные павильоны Сургута — отчёт за неделю', from: '2026-11-07', to: '2026-11-13',
    summary: ['Камер не в сети 1 из 2, контроллеров 1 из 2.'], metrics: [{ label: 'Камер не в сети', value: '1 из 2' }],
    sections: [{ heading: 'Связность и простои', paragraphs: ['Камера 131 не в сети полтора часа.'], table: 'equipment_status_now' }],
  }
  const markup = `${open('tool_calls')}\n${open('invoke', ' name="create_report"')}\n`
    + Object.entries(reportArgs).map(([name, value]) => `${open('parameter', ` name="${name}" string="${typeof value === 'string'}"`)}${typeof value === 'string' ? value : JSON.stringify(value)}${close('parameter')}\n`).join('')
    + `${close('invoke')}\n${close('tool_calls')}`

  const { parseTextToolCall } = load('lib/assistant/text-tool-calls.ts')
  const parsed = parseTextToolCall(markup)
  assert.equal(parsed.toolName, 'create_report')
  assert.deepEqual(JSON.parse(parsed.input), reportArgs)
  assert.equal(parseTextToolCall(markup.slice(0, markup.indexOf('"paragraphs"'))), null) // ответ оборван посреди параметра — вызова нет
  // Неряшливая разметка, как её пишет модель на деле: у последнего параметра нет закрывающего тега, после массива
  // разделов дописан соседний ключ, вызов закрыт сразу тегом блока.
  const { sections, ...headArgs } = reportArgs
  const sloppy = `${open('tool_calls')}\n${open('invoke', ' name="create_report"')}\n`
    + Object.entries(headArgs).map(([name, value]) => `${open('parameter', ` name="${name}" string="${typeof value === 'string'}"`)}${typeof value === 'string' ? value : JSON.stringify(value)}${close('parameter')}\n`).join('')
    + `${open('parameter', ' name="sections" string="false"')}${JSON.stringify(sections)},"subtitle":"7–13 ноября 2026"}${close('tool_calls')}`
  assert.deepEqual(JSON.parse(parseTextToolCall(sloppy).input), { ...reportArgs, subtitle: '7–13 ноября 2026' })
  assert.deepEqual(JSON.parse(parseTextToolCall(markup.slice(0, markup.indexOf(close('invoke')))).input), reportArgs) // нет закрытия вызова
  assert.equal(parseTextToolCall(markup.replace('[{"label"', '[{label')), null) // битый JSON в параметре

  const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } }
  const finishReason = { unified: 'stop', raw: 'stop' }
  const streamed = pieces => ({ stream: simulateReadableStream({ chunks: [
    { type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' },
    ...pieces.map(delta => ({ type: 'text-delta', id: 't', delta })),
    { type: 'text-end', id: 't' }, { type: 'finish', finishReason, usage },
  ] }) })
  const generated = text => ({ content: [{ type: 'text', text }], finishReason, usage, warnings: [] })
  const inTurn = answers => { let step = 0; return async () => answers[step++] }
  const assistantWith = model => load('lib/assistant/vector-assistant.ts', { '@/lib/notifications/admin': admin, '@ai-sdk/openai': { createOpenAI: () => ({ chat: () => model }) } })
  const question = [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'Сделай отчёт о состоянии павильонов за неделю' }] }]

  // Окно чата: разметка приходит кусками, начало тега разорвано между ними.
  const chatModel = new MockLanguageModelV3({ doStream: inTurn([
    streamed(['\n', '<', '｜GCML｜tool_', ...markup.slice('<｜GCML｜tool_'.length).match(/[\s\S]{1,40}/g)]),
    streamed(['Связь в целом ', 'стабильна: 1 <', ' 2.']),
  ]) })
  const parts = []
  for await (const part of assistantWith(chatModel).streamVectorAssistant(question, ctx()).fullStream) parts.push(part)
  assert.equal(parts.filter(part => part.type === 'text-delta').map(part => part.text).join(''), 'Связь в целом стабильна: 1 < 2.')
  const report = parts.find(part => part.type === 'tool-result' && part.toolName === 'create_report').output.report
  assert.equal(report.title, reportArgs.title)
  assert.equal(report.sections[0].table.title, 'Оборудование не в сети сейчас') // вид таблицы equipment_status_now
  assert.equal(chatModel.doStreamCalls.length, 2)
  assert.equal(chatModel.doStreamCalls[1].toolChoice.type, 'none')

  // Ответ без потока: слова до разметки остаются; повторный create_report после готового отчёта не выполняется и не показывается.
  const plainModel = new MockLanguageModelV3({ doGenerate: inTurn([generated(`Собираю отчёт.\n${markup}`), generated(markup)]) })
  assert.equal(await assistantWith(plainModel).answerWithVectorAssistant(question, ctx()), 'Собираю отчёт.')
  assert.equal(plainModel.doGenerateCalls.length, 2)

  // Неряшливая разметка в окне чата выполняется так же, как аккуратная.
  const sloppyModel = new MockLanguageModelV3({ doStream: inTurn([streamed(sloppy.match(/[\s\S]{1,40}/g)), streamed(['Отчёт готов.'])]) })
  const sloppyParts = []
  for await (const part of assistantWith(sloppyModel).streamVectorAssistant(question, ctx()).fullStream) sloppyParts.push(part)
  assert.equal(sloppyParts.find(part => part.type === 'tool-result' && part.toolName === 'create_report').output.report.subtitle, '7–13 ноября 2026')
  assert.equal(sloppyParts.filter(part => part.type === 'text-delta').map(part => part.text).join(''), 'Отчёт готов.')

  // Разметку разобрать нельзя (ответ оборван): пользователь получает просьбу повторить, а не пустой ответ и не разметку.
  const { FAILED_CALL_REPLY } = load('lib/assistant/text-tool-calls.ts')
  const cut = markup.slice(0, markup.indexOf('"paragraphs"'))
  const cutChat = new MockLanguageModelV3({ doStream: inTurn([streamed(cut.match(/[\s\S]{1,40}/g))]) })
  const cutParts = []
  for await (const part of assistantWith(cutChat).streamVectorAssistant(question, ctx()).fullStream) cutParts.push(part)
  assert.equal(cutParts.filter(part => part.type === 'text-delta').map(part => part.text).join(''), FAILED_CALL_REPLY)
  assert.equal(cutParts.some(part => part.type === 'tool-call'), false)
  const cutPlain = new MockLanguageModelV3({ doGenerate: inTurn([generated(`Собираю отчёт.\n${cut}`)]) })
  assert.equal(await assistantWith(cutPlain).answerWithVectorAssistant(question, ctx()), `Собираю отчёт.\n\n${FAILED_CALL_REPLY}`)
})

test('1-182: запросы видеоархива получают честный отказ без выдуманных вкладок, а запросы событий работают', async () => {
  const va = load('lib/assistant/vector-assistant.ts', { 'server-only': {} })
  const msg = text => [{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }]

  // Все варианты видеоархива (включая опечатку из реального диалога и варианты с датой/временем)
  for (const q of [
    'Покажи архив с остановки Никольский',
    'посмотреть аррхив видео с остановки Никольский за 17.12.2026 по 19.12.2026',
    'открой архив видео',
    'как задать дату и время архива видео?',
    'скачать видео с камеры за вчера',
  ]) {
    assert.equal(va.isVideoArchiveQuery(msg(q)), true, `должно распознаваться как видеоархив: ${q}`)
    const reply = await va.buildVideoArchiveReply(msg(q), ctx())
    assert.ok(reply && /не хранит видеоархив/i.test(reply), `должно прямо сообщать об отсутствии архива: ${q}`)
    assert.ok(!/переключитесь на вкладку/i.test(reply), 'не должно быть выдуманных инструкций')
  }

  // Если названа остановка — даёт реальные ссылки на карту и события
  const withStop = await va.buildVideoArchiveReply(msg('Покажи архив с остановки Никольский за 17-19.12'), ctx())
  assert.ok(withStop.includes('/?stop=179') && withStop.includes('/notifications?stop=179'))

  // Обычные запросы о событиях не перехватываются
  for (const q of [
    'Какие события были на остановке Никольский за 17-19.12?',
    'Сколько раз курили на остановках за неделю?',
    'Покажи нарушения безопасности за вчера',
  ]) {
    assert.equal(va.isVideoArchiveQuery(msg(q)), false, `не должно перехватываться как архив: ${q}`)
  }
})

test('1-183: чтение Excel/CSV/текста, понятные ошибки на битые/неподдерживаемые форматы и построчная сверка', async () => {
  const spreadsheet = load('lib/assistant/spreadsheet.ts')
  const { createXlsx } = load('lib/exports/xlsx.ts')
  const { strToU8 } = require('fflate')

  // 1. Round-trip реального .xlsx (как у заказчика: №, Наименование, Привязка к адресу)
  const xlsxBytes = createXlsx([{
    name: 'Остановки',
    rows: [
      ['№', 'Наименование остановки', 'Привязка к адресу'],
      [1, 'Остановка Никольский', 'пр. Мира, д. 31'],
      [2, 'Остановка Никольский', ''],
      [3, 'Остановка Несуществующая 999', 'ул. Выдуманная, д. 1'],
      [4, 'Никольский (73-24)', ''],
    ],
  }])
  const parsedXlsx = spreadsheet.parseUploadedStopFile('stops.xlsx', xlsxBytes)
  assert.equal(parsedXlsx.sheetName, 'Остановки')
  assert.equal(parsedXlsx.rows.length, 4)

  // 2. Разбор CSV и текста с рваными переносами строк
  const csvParsed = spreadsheet.parseUploadedStopFile('stops.csv', strToU8('№;Наименование;Адрес\n1;Никольский;пр. Мира, 31\n2;Юности;\n'))
  assert.equal(csvParsed.rows.length, 2)
  const inline = spreadsheet.detectInlineStopList([
    '№ Наименование остановки Привязка к адресу',
    '1. Остановка Никольский (не',
    'четная) пр. Мира, д. 31',
    '2. Остановка Никольский пр. Мира, д. 30',
    '3. Остановка ул. Юности',
    '4. Остановка Неизвестная ул. Лесная, д. 99',
  ].join('\n'))
  assert.equal(inline.length, 4)
  assert.ok(inline[0].raw.includes('не четная'))

  // 3. Понятные ошибки на неподдерживаемые / повреждённые файлы
  assert.throws(() => spreadsheet.parseUploadedStopFile('old.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), /старый бинарный формат|\.xlsx/i)
  assert.throws(() => spreadsheet.parseUploadedStopFile('list.pdf', strToU8('%PDF-1.7 test')), /PDF-файлы не поддерживаются/i)
  assert.throws(() => spreadsheet.parseUploadedStopFile('broken.xlsx', strToU8('not a zip')), /повреждён/i)
  assert.throws(() => spreadsheet.parseUploadedStopFile('empty.xlsx', new Uint8Array(0)), /пустой/i)

  // 4. MCP-инструмент reconcile_stops: ни одна строка не теряется, найдена / неоднозначна / не найдена
  const res = await server.callVectorTool(ctx(), 'reconcile_stops', {
    items: parsedXlsx.rows.map(r => r.raw),
    source: 'stops.xlsx',
  })
  assert.equal(res.isError, undefined)
  const out = JSON.parse(res.content[0].text)
  assert.equal(out.total, 4)
  assert.equal(out.summary.found + out.summary.ambiguous + out.summary.not_found, 4)
  assert.equal(out.items[0].match_label, 'Найдена')
  assert.equal(out.items[0].stop_id, 179)
  assert.equal(out.items[0].connectivity, 'Частично')
  assert.ok(out.items[0].offline_for) // реальный простой, а не «23 часа»
  assert.equal(out.items[1].match_label, 'Неоднозначна')
  assert.equal(out.items[2].match_label, 'Не найдена')
  assert.equal(out.items[3].match_label, 'Найдена')
  assert.equal(out.items[3].stop_id, 179) // код 73-24 из equipment_state.location_id
})

test('bin_episodes: устаревший открытый эпизод без свежего last_seen_at не считается переполненным сейчас', async () => {
  const staleAlert = {
    id: 'b_stale', alert_type: 'bin_full', camera_index: 10131, timestamp: iso(17 * 1440),
    metadata: { episode_schema: 'bin_episode_v1', bin_episode: { status: 'open', started_at: iso(17 * 1440), last_seen_at: iso(17 * 1440), ended_at: null, observation_count: 2 } },
  }
  tables.alerts.push(staleAlert)
  try {
    const res = await server.callVectorTool(ctx(), 'bin_episodes', { status: 'open', from: '2026-11-01', to: '2026-11-13' })
    const out = JSON.parse(res.content[0].text)
    assert.equal(out.open_now, 1) // только свежая b1, но не b_stale 17-дневной давности
    assert.equal(out.stale_open_skipped, 1)
    assert.equal(out.episodes.some(e => e.stop_id === 179), false)
  } finally {
    tables.alerts.pop()
  }
})

test('MCP ускорение: справочник кэшируется на время ответа, а get_stop отдаёт городской контекст климата и ссылки', async () => {
  let busStopsReads = 0
  const baseDb = fakeDb()
  const countingDb = {
    from(table) {
      if (table === 'bus_stops') busStopsReads++
      return baseDb.from(table)
    },
    rpc: baseDb.rpc,
  }
  const sharedCtx = { db: countingDb, now: NOW, cache: new Map() }
  await server.callVectorTool(sharedCtx, 'find_stops', { query: 'Никольский' })
  await server.callVectorTool(sharedCtx, 'equipment_status', { status: 'offline' })
  await server.callVectorTool(sharedCtx, 'districts_summary', {})
  // Три инструмента, использующих справочник, прочитали bus_stops ровно 1 раз
  assert.equal(busStopsReads, 1)
  const stopCardRes = await server.callVectorTool(sharedCtx, 'get_stop', { stop: '179' })
  await server.callVectorTool(sharedCtx, 'system_overview', {})
  // get_stop и system_overview переиспользовали и справочник, и conditionsAt (buildStopConditions прочитал bus_stops 1 раз)
  assert.equal(busStopsReads, 2)
  const card = JSON.parse(stopCardRes.content[0].text)
  assert.equal(card.map_url, '/?stop=179')
  assert.equal(card.events_url, '/notifications?stop=179')
  assert.equal(typeof card.city_climate_context.stops_with_temperature, 'number')
  assert.equal(typeof card.city_climate_context.below_temp_min, 'number')
})
