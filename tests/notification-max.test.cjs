const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { X509Certificate } = require('node:crypto')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
function load(file, mocks = {}, cache = {}) {
  file = path.resolve(root, file)
  if (cache[file]) return cache[file].exports
  const module = { exports: {} }; cache[file] = module
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', code)(id => {
    if (id === 'server-only') return {}
    if (id in mocks) return mocks[id]
    if (id.startsWith('@/')) return load(id.slice(2) + '.ts', mocks, cache)
    if (id.startsWith('.')) return load(path.resolve(path.dirname(file), id + '.ts'), mocks, cache)
    return require(id)
  }, module, module.exports)
  return module.exports
}

test('notification buttons serialize Russian domains as ASCII HTTP URLs and preserve tab/kind/stop', () => {
  const previous = process.env.APP_BASE_URL
  const { getEventLink } = load('lib/notifications/render.ts')
  try {
    process.env.APP_BASE_URL = 'https://векторгорода.рф/'
    assert.equal(
      getEventLink({ source: 'controller_alerts', event_id: 'test', event_type: 'temperature', bus_stop_id: 18 }),
      'https://xn--80added4a2abarct.xn--p1ai/notifications?tab=controller&stop=18',
    )
    assert.equal(
      getEventLink({ source: 'controller_alerts', event_id: 'test', event_type: 'controller_offline', bus_stop_id: 18 }),
      'https://xn--80added4a2abarct.xn--p1ai/notifications?tab=controller&kind=all&stop=18',
    )
    assert.equal(
      getEventLink({ source: 'alerts', event_id: 'a&b', event_type: 'open_door', bus_stop_id: 10 }),
      'https://xn--80added4a2abarct.xn--p1ai/notifications?alertId=a%26b&stop=10',
    )
    assert.equal(
      getEventLink({ source: 'alerts', event_id: 'cam-1', event_type: 'camera_offline' }),
      'https://xn--80added4a2abarct.xn--p1ai/notifications?alertId=cam-1&kind=all',
    )
    for (const invalid of ['', 'not a URL', 'javascript:alert(1)']) {
      process.env.APP_BASE_URL = invalid
      assert.equal(getEventLink({ source: 'alerts', event_id: 'test', event_type: 'smoking' }), null)
    }
  } finally {
    if (previous === undefined) delete process.env.APP_BASE_URL
    else process.env.APP_BASE_URL = previous
  }
})

test('renderMaxEvent and renderEmailEvent produce concise Russian notices without jargon or raw scores', () => {
  const { renderMaxEvent, renderEmailEvent } = load('lib/notifications/render.ts')

  const smokingMax = renderMaxEvent({
    source: 'alerts',
    event_id: '1',
    event_key: 'alerts:stops:smoking',
    module_name: 'stops',
    event_type: 'smoking',
    message: 'Smoking detected via pose heuristic (1 instance(s), max confidence 65%, hand held 4.0s) (Verified by Qwen)',
    severity: '0.6494140625',
    timestamp: '2026-12-24T11:47:47Z',
    place_label: 'Филармония (улица Энгельса, д.18)',
    place_kind: 'stop',
  })

  assert.match(smokingMax, /\*\*Курение\*\*/)
  assert.match(smokingMax, /\*\*Остановка:\*\* Филармония \\\(улица Энгельса, д\\\.18\\\)/)
  assert.match(smokingMax, /\*\*Время:\*\* 24 дек\\\. 2026 г\\\., 16:47/)
  assert.doesNotMatch(smokingMax, /Qwen|heuristic|confidence|0\.6494|Важность|Модуль/i)

  const doorMax = renderMaxEvent({
    source: 'alerts',
    event_id: '2',
    event_key: 'alerts:stops:open_door',
    module_name: 'stops',
    event_type: 'open_door',
    message: 'Зафиксирована открытая дверь',
    severity: '0.88',
    timestamp: '2026-12-24T09:29:00Z',
    place_label: 'Филармония (улица Республики, д.67)',
    place_kind: 'stop',
    details: 'В павильоне 4,2 °C (снижение на 3,5 °C)',
  })
  assert.match(doorMax, /\*\*Открытая дверь\*\*/)
  assert.match(doorMax, /Республики, д\\\.67/)
  assert.match(doorMax, /В павильоне 4,2 °C/)
  assert.doesNotMatch(doorMax, /Зафиксирована открытая дверь/)

  const email = renderEmailEvent({
    source: 'alerts',
    event_id: '3',
    event_key: 'alerts:stops:abandoned_object',
    module_name: 'stops',
    event_type: 'abandoned_object',
    message: 'Оставлен предмет',
    severity: '0.8',
    timestamp: '2026-12-24T09:29:00Z',
    place_label: 'Филармония (улица Энгельса, д.18)',
    place_kind: 'stop',
  })
  assert.equal(email.subject, '[Вектор Города] Оставленный предмет — Филармония (улица Энгельса, д.18)')
  assert.match(email.text, /Остановка: Филармония \(улица Энгельса, д\.18\)/)
  assert.doesNotMatch(email.text, /0\.8|Важность|Оставлен предмет\b/)
})

test('parseSupabaseStorageUrl and downloadEventImage validate storage paths and image bytes', async () => {
  const imageMod = load('lib/notifications/image.ts')
  assert.deepEqual(
    imageMod.parseSupabaseStorageUrl('https://192.168.205.125/storage/v1/object/public/alert_images/cam%20131/shot.jpg?t=1'),
    { bucket: 'alert_images', objectPath: 'cam 131/shot.jpg' },
  )
  assert.equal(imageMod.parseSupabaseStorageUrl('https://evil.example/photo.jpg'), null)
  assert.equal(imageMod.parseSupabaseStorageUrl('/storage/v1/object/public/alert_images/../secret.jpg'), null)
  assert.equal(imageMod.isLikelyImageUrl('https://192.168.205.125/storage/v1/object/public/clips/a.mp4'), false)
  assert.equal(imageMod.isLikelyImageUrl('https://192.168.205.125/storage/v1/object/public/alert_images/a.jpg'), true)

  const validJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
  const fakeAdmin = {
    storage: {
      from: (bucket) => ({
        download: async (objectPath) => {
          assert.equal(bucket, 'alert_images')
          if (objectPath === 'bad.jpg') {
            return { data: new Blob([Buffer.from('<html>not an image</html>')]), error: null }
          }
          return { data: new Blob([validJpeg]), error: null }
        },
      }),
    },
  }

  const ok = await imageMod.downloadEventImage(fakeAdmin, 'https://192.168.205.125/storage/v1/object/public/alert_images/frame.jpg')
  assert.equal(ok.contentType, 'image/jpeg')
  assert.equal(ok.fileName, 'frame.jpg')
  assert.deepEqual(ok.content, validJpeg)

  const bad = await imageMod.downloadEventImage(fakeAdmin, 'https://192.168.205.125/storage/v1/object/public/alert_images/bad.jpg')
  assert.equal(bad, null)
})

test('enrichNotificationDeliveries resolves same-name stops with addresses, clean details, and incident photo URLs', async () => {
  const { enrichNotificationDeliveries } = load('lib/notifications/enrich.ts')

  const db = {
    alerts: [
      {
        id: 'alert-door',
        module_name: 'stops',
        alert_type: 'open_door',
        severity: 0.88,
        message: 'Зафиксирована открытая дверь',
        metadata: {
          episode_schema: 'door_episode_v1',
          door_episode: {
            status: 'open',
            started_at: '2026-12-24T09:00:00Z',
            last_seen_at: '2026-12-24T09:15:00Z',
            first_image_url: 'https://192.168.205.125/storage/v1/object/public/alert_images/door_1.jpg',
            observation_count: 2,
            current_temp_c: 4.2,
            min_temp_c: 4.2,
            temp_drop_delta_c: -3.5,
          },
        },
        timestamp: '2026-12-24T09:15:00Z',
        clip_path: null,
        camera_index: 31232,
      },
      {
        id: 'alert-cam-off',
        module_name: 'stops',
        alert_type: 'camera_offline',
        severity: 0.8,
        message: 'Камера 21252 (Филармония) не в сети 15 мин',
        metadata: {
          scope: 'device',
          device_ids: [21252],
          outage_ids: [77],
          duration_sec: 900,
          stop_count: 1,
        },
        timestamp: '2026-12-24T03:44:00Z',
        clip_path: null,
        camera_index: 31252,
      },
      {
        id: 'alert-smoking',
        module_name: 'stops',
        alert_type: 'smoking',
        severity: 0.6494140625,
        message: 'Smoking detected via pose heuristic (1 instance(s), max confidence 65%, hand held 4.0s) (Verified by Qwen)',
        metadata: { image_url: 'https://192.168.205.125/storage/v1/object/public/alert_images/smoke.jpg' },
        timestamp: '2026-12-24T11:47:47Z',
        clip_path: 'https://192.168.205.125/storage/v1/object/public/alert_images/smoke.jpg',
        camera_index: 21232,
      },
      {
        id: 'alert-mass-off',
        module_name: 'stops',
        alert_type: 'camera_offline',
        severity: 0.9,
        message: 'Массовое отключение: не в сети 2 камеры на 2 остановках (Филармония)',
        metadata: {
          scope: 'mass',
          device_ids: [21232, 21252],
          outage_ids: [76, 77],
          duration_sec: 1200,
          stop_count: 2,
        },
        timestamp: '2026-12-24T04:00:00Z',
        clip_path: null,
        camera_index: null,
      },
      {
        id: 'alert-dogs',
        module_name: 'stops',
        alert_type: 'dogs_without_people',
        severity: 0.5449,
        message: 'Dogs detected without visible people across five frames (1 dog(s), max confidence 54%) (Verified by Qwen)',
        metadata: { image_url: 'https://192.168.205.125/storage/v1/object/public/alert_images/dog.jpg' },
        timestamp: '2026-12-24T12:13:55Z',
        clip_path: 'https://192.168.205.125/storage/v1/object/public/alert_images/dog.jpg',
        camera_index: 21232,
      },
      {
        id: 'alert-lying',
        module_name: 'stops',
        alert_type: 'lying_person',
        severity: 0.9,
        message: 'Lying person detected (aspect=1.42, lying for 12.0s) (Verified by Qwen)',
        metadata: {},
        timestamp: '2026-12-24T12:00:00Z',
        clip_path: null,
        camera_index: 131,
      },
    ],
    controller_alerts: [
      {
        id: 'ctrl-temp',
        module_name: 'controller',
        bus_stop_id: 11,
        element: 13,
        address: 0,
        category: 'temperature',
        value: -12.4,
        alarm: 'critical',
        message: 'Низкая температура на остановке: -12.4 °C (порог 5 °C)',
        clip_path: null,
        metadata: null,
        created_at: '2026-12-24T03:15:00Z',
      },
      {
        id: 'ctrl-glass',
        module_name: 'stops',
        bus_stop_id: 10,
        element: 1,
        address: 0,
        category: 'incident',
        value: 1,
        alarm: 'alarm',
        message: 'Подтверждено разбитие стекла. Ведётся контроль состояния.',
        clip_path: 'https://192.168.205.125/storage/v1/object/public/alert_images/glass_fallback.jpg',
        metadata: {
          glass_episode: {
            status: 'open',
            first_evidence: [
              { camera_index: 21232, damaged: false, after: { url: 'https://192.168.205.125/storage/v1/object/public/alert_images/glass_ok.jpg' } },
              { camera_index: 21233, damaged: true, after: { url: 'https://192.168.205.125/storage/v1/object/public/alert_images/glass_damaged.jpg' } },
            ],
          },
        },
        created_at: '2026-12-24T17:04:00Z',
      },
    ],
    cameras: [
      { camera_index: 131, name: 'Дорожная камера 131', description: 'Перекрёсток', module: 'roads', bus_stop_id: null },
      { camera_index: 10131, name: 'Остановочная 131', description: '', module: 'stops', bus_stop_id: 10 },
      { camera_index: 31232, name: 'Камера 21232', description: '', module: 'stops', bus_stop_id: 10 },
      { camera_index: 31252, name: 'Камера 21252', description: '', module: 'stops', bus_stop_id: 11 },
    ],
    bus_stops: [
      { id: 10, name: 'Филармония', short_name: '10-1', description: 'в центр', address: 'улица Энгельса, д.18' },
      { id: 11, name: 'Филармония', short_name: '10-2', description: 'из центра', address: 'улица Республики, д.67' },
    ],
    equipment_outages: [
      { id: 76, equipment_type: 'camera', equipment_id: 21232, bus_stop_id: 10, location_id: '10-1' },
      { id: 77, equipment_type: 'camera', equipment_id: 21252, bus_stop_id: 11, location_id: '10-2' },
    ],
    lying_person_episodes: [
      {
        alert_id: 'alert-lying',
        first_image_url: 'https://192.168.205.125/storage/v1/object/public/alert_images/lying.jpg',
        canonical_subject: { surface: 'ground' },
      },
    ],
  }

  const fakeAdmin = {
    from(table) {
      return {
        select() {
          return {
            in(col, values) {
              const set = new Set(values)
              const rows = (db[table] || []).filter(row => set.has(row[col]))
              return Promise.resolve({ data: rows, error: null })
            },
          }
        },
      }
    },
  }

  const deliveries = [
    {
      id: 'd1', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-door', event_key: 'alerts:stops:open_door',
        module_name: 'stops', event_type: 'open_door', message: 'Зафиксирована открытая дверь',
        severity: '0.88', timestamp: '2026-12-24T09:15:00Z',
      },
    },
    {
      id: 'd2', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-cam-off', event_key: 'alerts:stops:camera_offline',
        module_name: 'stops', event_type: 'camera_offline', message: 'Камера 21252 (Филармония) не в сети 15 мин',
        severity: '0.8', timestamp: '2026-12-24T03:44:00Z',
      },
    },
    {
      id: 'd3', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-smoking', event_key: 'alerts:stops:smoking',
        module_name: 'stops', event_type: 'smoking',
        message: 'Smoking detected via pose heuristic (1 instance(s), max confidence 65%, hand held 4.0s) (Verified by Qwen)',
        severity: '0.6494140625', timestamp: '2026-12-24T11:47:47Z',
      },
    },
    {
      id: 'd4', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'controller_alerts', event_id: 'ctrl-temp', event_key: 'controller_alerts:stops:temperature',
        module_name: 'stops', event_type: 'temperature',
        message: 'Низкая температура на остановке: -12.4 °C (порог 5 °C)',
        severity: 'critical', timestamp: '2026-12-24T03:15:00Z',
      },
    },
    {
      id: 'd5', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-mass-off', event_key: 'alerts:stops:camera_offline',
        module_name: 'stops', event_type: 'camera_offline',
        message: 'Массовое отключение: не в сети 2 камеры на 2 остановках (Филармония)',
        severity: '0.9', timestamp: '2026-12-24T04:00:00Z',
      },
    },
    {
      id: 'd6', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-lying', event_key: 'alerts:stops:lying_person',
        module_name: 'stops', event_type: 'lying_person',
        message: 'Lying person detected (aspect=1.42, lying for 12.0s) (Verified by Qwen)',
        severity: '0.9', timestamp: '2026-12-24T12:00:00Z',
      },
    },
    {
      id: 'd7', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'controller_alerts', event_id: 'ctrl-glass', event_key: 'controller_alerts:stops:incident',
        module_name: 'stops', event_type: 'incident',
        message: 'Подтверждено разбитие стекла. Ведётся контроль состояния.',
        severity: 'alarm', timestamp: '2026-12-24T17:04:00Z',
      },
    },
    {
      id: 'd8', user_id: 'u1', channel: 'max', recipient: '100', attempts: 1, lease_token: 'l1',
      payload: {
        source: 'alerts', event_id: 'alert-dogs', event_key: 'alerts:stops:dogs_without_people',
        module_name: 'stops', event_type: 'dogs_without_people',
        message: 'Dogs detected without visible people across five frames (1 dog(s), max confidence 54%) (Verified by Qwen)',
        severity: '0.5449', timestamp: '2026-12-24T12:13:55Z',
      },
    },
  ]

  const enriched = await enrichNotificationDeliveries(fakeAdmin, deliveries)

  assert.equal(enriched[0].payload.place_label, 'Филармония (улица Энгельса, д.18)')
  assert.equal(enriched[0].payload.bus_stop_id, 10)
  assert.equal(enriched[0].payload.details, 'В павильоне 4,2 °C (снижение на 3,5 °C)')
  assert.equal(enriched[0].payload.image_url, 'https://192.168.205.125/storage/v1/object/public/alert_images/door_1.jpg')

  assert.equal(enriched[1].payload.place_label, 'Филармония (улица Республики, д.67)')
  assert.equal(enriched[1].payload.bus_stop_id, 11)
  assert.equal(enriched[1].payload.details, 'Камера не отвечает 15 мин')
  assert.equal(enriched[1].payload.image_url, null)

  // Smoking had un-offset camera_index 21232 -> resolved via +10000 to camera 31232 -> stop 10; no photo in MAX
  assert.equal(enriched[2].payload.place_label, 'Филармония (улица Энгельса, д.18)')
  assert.equal(enriched[2].payload.details, null)
  assert.equal(enriched[2].payload.image_url, null)

  assert.equal(enriched[3].payload.place_label, 'Филармония (улица Республики, д.67)')
  assert.equal(enriched[3].payload.details, 'Низкая температура: -12.4 °C (порог 5 °C)')

  // Mass outage lists both stops with their distinct addresses
  assert.equal(enriched[4].payload.place_kind, 'stops')
  assert.equal(
    enriched[4].payload.place_label,
    'Филармония (улица Энгельса, д.18), Филармония (улица Республики, д.67)',
  )
  assert.equal(enriched[4].payload.details, 'Массовое отключение: не в сети 2 камеры на 2 остановках')

  // Lying person with camera_index 131 picks stop camera 10131 (not road camera 131), gets surface; no photo in MAX
  assert.equal(enriched[5].payload.place_label, 'Филармония (улица Энгельса, д.18)')
  assert.equal(enriched[5].payload.details, 'Человек лежит на земле')
  assert.equal(enriched[5].payload.image_url, null)

  // Glass incident prefers the damaged camera photo
  assert.equal(enriched[6].payload.place_label, 'Филармония (улица Энгельса, д.18)')
  assert.equal(enriched[6].payload.details, 'Подтверждено повреждение стекла')
  assert.equal(enriched[6].payload.image_url, 'https://192.168.205.125/storage/v1/object/public/alert_images/glass_damaged.jpg')

  // Stray dogs attach photo and strip technical English text
  assert.equal(enriched[7].payload.place_label, 'Филармония (улица Энгельса, д.18)')
  assert.equal(enriched[7].payload.details, null)
  assert.equal(enriched[7].payload.image_url, 'https://192.168.205.125/storage/v1/object/public/alert_images/dog.jpg')
})

test('MAX transport keeps CA and hostname validation scoped, sends JSON, preserves retry headers', async () => {
  let options, payload, agentOptions
  const transport = load('lib/notifications/max-http.ts', {
    'node:https': {
      Agent: class { constructor(value) { agentOptions = value } },
      request(value, callback) {
        options = value
        const req = new EventEmitter()
        req.end = body => {
          payload = JSON.parse(body)
          const res = new EventEmitter()
          res.statusCode = 429; res.headers = { 'retry-after': '120' }
          callback(res)
          res.emit('data', Buffer.from('{"error":"rate limited"}'))
          res.emit('end')
        }
        return req
      },
    },
  })
  const response = await transport.requestMax('/messages?user_id=123', 'test-token', { text: 'Событие' })
  assert.equal(options.hostname, 'platform-api2.max.ru')
  assert.equal(options.method, 'POST')
  assert.equal(options.headers.Authorization, 'test-token')
  assert.equal(options.rejectUnauthorized, undefined)
  assert.equal(agentOptions.rejectUnauthorized, undefined)
  assert.ok(options.signal instanceof AbortSignal)
  assert.deepEqual(payload, { text: 'Событие' })
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), '120')
  assert.equal((await response.json()).error, 'rate limited')
  const cert = new X509Certificate(agentOptions.ca.at(-1))
  assert.equal(cert.fingerprint256, 'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31')
})

test('MAX retries network/429/503 failures, disables blocked recipients, and accepts successful sends', async () => {
  const previous = process.env.MAX_BOT_TOKEN
  process.env.MAX_BOT_TOKEN = 'test-token'
  try {
    let result = new Response('{}', { status: 200 })
    const api = load('lib/notifications/max.ts', {
      '@/lib/notifications/render': {},
      '@/lib/notifications/max-http': {
        requestMax: async () => {
          if (result instanceof Error) throw result
          return result
        },
        uploadToMax: async () => new Response('{}', { status: 200 }),
      },
    })
    await api.sendMaxMessage('123', 'Новое событие')
    for (const status of [429, 503, 403, 400]) {
      result = new Response('failed', { status, headers: { 'retry-after': '120' } })
      await assert.rejects(api.sendMaxMessage('123', 'Событие'), error => {
        assert.equal(error.transient, status === 429 || status === 503)
        if (status === 429) assert.equal(error.retryAfterSeconds, 120)
        if (status === 403) assert.equal(error.disableRecipient, true)
        return true
      })
    }
    result = new Error('TLS connection failed')
    await assert.rejects(api.sendMaxMessage('123', 'Событие'), error => error.transient === true)
  } finally {
    if (previous === undefined) delete process.env.MAX_BOT_TOKEN
    else process.env.MAX_BOT_TOKEN = previous
  }
})

test('MAX image upload handles PhotoTokens and flat tokens, sends image + link, and falls back to text on attachment error', async () => {
  const previousToken = process.env.MAX_BOT_TOKEN
  const previousBase = process.env.APP_BASE_URL
  process.env.MAX_BOT_TOKEN = 'test-token'
  process.env.APP_BASE_URL = 'https://векторгорода.рф'
  try {
    const sentBodies = []
    let uploadResponseBody = JSON.stringify({ photos: { orig: { token: 'photo-tok-1' } } })
    let messageHandler = async (body) => {
      sentBodies.push(body)
      return new Response('{}', { status: 200 })
    }

    const api = load('lib/notifications/max.ts', {
      '@/lib/notifications/max-http': {
        requestMax: async (endpoint, _token, body) => {
          if (endpoint === '/uploads?type=image') {
            return new Response(JSON.stringify({ url: 'https://upload.max.ru/slot-1' }), { status: 200 })
          }
          return messageHandler(body)
        },
        uploadToMax: async () => new Response(uploadResponseBody, { status: 200 }),
      },
    })

    const uploaded = await api.uploadMaxImage({
      fileName: 'shot.jpg',
      content: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      contentType: 'image/jpeg',
    })
    assert.deepEqual(uploaded, {
      payload: { photos: { orig: { token: 'photo-tok-1' } } },
      fallbackToken: 'photo-tok-1',
    })

    const eventPayload = {
      source: 'alerts',
      event_id: 'ev-1',
      event_key: 'alerts:stops:open_door',
      module_name: 'stops',
      event_type: 'open_door',
      message: 'Зафиксирована открытая дверь',
      severity: '0.88',
      timestamp: '2026-12-24T09:15:00Z',
      place_label: 'Филармония (улица Энгельса, д.18)',
      place_kind: 'stop',
      bus_stop_id: 10,
      details: null,
    }

    // 1. Happy path: image + inline_keyboard link button
    await api.sendEventToMax('555', eventPayload, { resolveImage: async () => uploaded })
    assert.equal(sentBodies.length, 1)
    assert.equal(sentBodies[0].attachments.length, 2)
    assert.deepEqual(sentBodies[0].attachments[0], {
      type: 'image',
      payload: { photos: { orig: { token: 'photo-tok-1' } } },
    })
    assert.equal(sentBodies[0].attachments[1].type, 'inline_keyboard')

    // 2. MAX rejects image payload with 400 -> retries flat token -> then falls back to text-only
    sentBodies.length = 0
    messageHandler = async (body) => {
      sentBodies.push(body)
      const hasImage = Array.isArray(body.attachments) && body.attachments.some(a => a.type === 'image')
      return hasImage
        ? new Response('invalid image payload', { status: 400 })
        : new Response('{}', { status: 200 })
    }
    await api.sendEventToMax('555', eventPayload, { resolveImage: async () => uploaded })
    assert.equal(sentBodies.length, 3)
    assert.deepEqual(sentBodies[0].attachments[0].payload, { photos: { orig: { token: 'photo-tok-1' } } })
    assert.deepEqual(sentBodies[1].attachments[0].payload, { token: 'photo-tok-1' })
    assert.equal(sentBodies[2].attachments.some(a => a.type === 'image'), false)

    // 3. Recipient blocked (403) must NOT fall back and must propagate disableRecipient
    sentBodies.length = 0
    messageHandler = async (body) => {
      sentBodies.push(body)
      return new Response('forbidden', { status: 403 })
    }
    await assert.rejects(
      api.sendEventToMax('555', eventPayload, { resolveImage: async () => uploaded }),
      error => error.disableRecipient === true && error.transient === false,
    )
    assert.equal(sentBodies.length, 1)

    // 4. Flat token upload response also works
    uploadResponseBody = JSON.stringify({ token: 'flat-tok-2' })
    const flat = await api.uploadMaxImage({
      fileName: 'shot.jpg',
      content: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      contentType: 'image/jpeg',
    })
    assert.deepEqual(flat, { payload: { token: 'flat-tok-2' } })
  } finally {
    if (previousToken === undefined) delete process.env.MAX_BOT_TOKEN
    else process.env.MAX_BOT_TOKEN = previousToken
    if (previousBase === undefined) delete process.env.APP_BASE_URL
    else process.env.APP_BASE_URL = previousBase
  }
})

test('both memorial notifications use the incident name, direct link and MAX evidence', () => {
  const { renderEmailEvent, renderMaxEvent, getEventLink } = load('lib/notifications/render.ts')
  const { shouldAttachMaxImage } = load('lib/notifications/enrich.ts')
  const previous = process.env.APP_BASE_URL
  try {
    process.env.APP_BASE_URL = 'https://test.example'
    for (const [type,label] of [['memorial_intrusion','Вход за периметр'], ['memorial_vandalism','Возможный вандализм на стеле']]) {
      const row = {source:'alerts',event_id:'abc',module_name:'memorials',event_type:type,camera_index:300001,timestamp:'2026-12-27T09:05:00Z'}
      assert.equal(shouldAttachMaxImage(type), true)
      assert.ok(renderEmailEvent(row).subject.includes('Мемориалы — ' + label))
      assert.ok(renderMaxEvent(row).includes('Мемориалы — ' + label))
      assert.equal(getEventLink(row), 'https://test.example/notifications?alertId=abc&module=memorials&type='+type+'&camera=300001')
    }
  } finally {
    if (previous === undefined) delete process.env.APP_BASE_URL
    else process.env.APP_BASE_URL = previous
  }
})
