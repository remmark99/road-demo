const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
require('tsx/cjs')

const { searchMapStops } = require('../lib/map-stop-search.ts')
const {
  BUS_STOP_STATUS_ORDER,
  BUS_STOP_STATUS_LABELS,
  busStopStatusKey,
} = require('../lib/map-stop-filters.ts')

function stopFeature(id, props = {}) {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [73.4, 61.25] },
    properties: {
      id,
      name: null,
      short_name: null,
      description: null,
      address: null,
      ...props,
    },
  }
}

const sampleStops = [
  stopFeature(12, { name: 'Университет', short_name: '86-12', address: 'пр. Ленина, 1' }),
  stopFeature(120, { name: 'Звёздный', short_name: '86-120', address: 'ул. Мира, 12' }),
  stopFeature(45, { name: 'Агентство воздушных сообщений', short_name: '45', address: 'пр. Ленина, 45' }),
  stopFeature(151, { name: 'Сквер Старожилов', address: 'ул. Энергетиков, 2' }),
  stopFeature(7, { name: 'Автовокзал', short_name: '7А', address: 'ул. Грибоедова, 10' }),
]

test('searchMapStops finds stops by exact ID, short_name and №/# prefixes first', () => {
  assert.equal(searchMapStops(sampleStops, '12')[0].id, 12)
  assert.equal(searchMapStops(sampleStops, '№ 12')[0].id, 12)
  assert.equal(searchMapStops(sampleStops, '#151')[0].id, 151)
  assert.equal(searchMapStops(sampleStops, '86-120')[0].id, 120)
  assert.equal(searchMapStops(sampleStops, '№7а')[0].id, 7)
})

test('searchMapStops matches Russian names case-insensitively with ё/е and falls back to address', () => {
  assert.equal(searchMapStops(sampleStops, 'звездный')[0].id, 120)
  assert.equal(searchMapStops(sampleStops, 'ЗВЁЗД')[0].id, 120)
  assert.equal(searchMapStops(sampleStops, 'воздушных')[0].id, 45)
  assert.deepEqual(
    searchMapStops(sampleStops, 'Ленина').map(m => m.id),
    [45, 12],
  )
  assert.deepEqual(searchMapStops(sampleStops, '   '), [])
})

test('map status filters and legend exclude unknown and waiting while keeping outside', () => {
  assert.deepEqual(BUS_STOP_STATUS_ORDER, ['online', 'offline', 'incidents', 'outside', 'unequipped'])
  assert.equal('unknown' in BUS_STOP_STATUS_LABELS, false)
  assert.equal('waiting' in BUS_STOP_STATUS_LABELS, false)
  assert.equal(BUS_STOP_STATUS_LABELS.outside, 'Вне лицензии')

  assert.equal(busStopStatusKey({ activity_status: 'outside', has_equipment: true }), 'outside')
  assert.equal(busStopStatusKey({ activity_status: 'waiting', has_equipment: true }), 'offline')
  assert.equal(busStopStatusKey({ activity_status: 'unknown', has_equipment: true }), 'offline')
  assert.equal(busStopStatusKey({ activity_status: 'unknown', has_equipment: false }), 'unequipped')

  const legendSource = fs.readFileSync(path.resolve(__dirname, '../components/map/legend.tsx'), 'utf8')
  assert.doesNotMatch(legendSource, /'unknown'|'waiting'|Нет данных|Ожидание первых данных/)
  assert.match(legendSource, /ACTIVITY_STATUS_LABELS\.outside/)
})
