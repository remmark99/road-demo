const test = require('node:test')
const assert = require('node:assert/strict')
const { buildStopHeatmapLayer, describeHeatmap } = require('../lib/map-stop-heatmap-layer.ts')

test('caption attributes totals to the displayed query, not the pending or failed one', () => {
  const shown = { request: {hours:24}, until:Date.UTC(2026,11,7), result:{status:'safety'} }
  for (const error of [false,true]) {
    const text = describeHeatmap(shown, {total:21, features:[{}], occupancyCaption:null}, 48, true, error)
    assert.match(text, /Показано: окно 24 ч/); assert.match(text, /Зарегистрировано событий: 21/)
    assert.match(text, error ? /Не удалось загрузить окно 48 ч/ : /Загружается окно 48 ч/)
    assert.match(text, /полнота наблюдения неизвестна/)
  }
})

const stop = id => ({ properties: { id, name: `Stop ${id}` }, geometry: { type: 'Point', coordinates: [73 + id / 1000, 61] } })
const stops = [1, 2, 3, 4, 5, 6, 7].map(stop)
for (const mode of ['safety', 'occupancy']) {
  test(`${mode}: only visible stops with positive measurements contribute heat or totals`, () => {
    const valueKey = mode === 'safety' ? 'alertCount' : 'averagePeople'
    const result = { status: mode, data: { entries: [
      [99, 100], [2, 4], [3, 0], [1, mode === 'safety' ? 1 : 0.25],
      [5, -1], [6, NaN], [7, Infinity],
    ].map(([busStopId, value]) => ({ busStopId, [valueKey]: value, sampleCount: 1 })) } }
    const layer = buildStopHeatmapLayer(stops, result)
    const first = result.data.entries[3][valueKey]
    assert.deepEqual(layer.features.map(f => [f.properties.busStopId, f.properties.weight, f.geometry]), [
      [1, first / 4, stops[0].geometry], [2, 1, stops[1].geometry],
    ])
    assert.equal(layer.total, first + 4)
    if (mode === 'occupancy') {
      assert.match(layer.occupancyCaption, /Остановок с замерами: 3 из 7/)
      assert.match(layer.occupancyCaption, /окон замеров: 3/)
      assert.match(layer.occupancyCaption, /среднее по окнам: 1,42 чел/)
    } else assert.equal(layer.occupancyCaption, null)
    assert.deepEqual(buildStopHeatmapLayer(stops.slice(2), result), {
      features: [], total: 0, occupancyCaption: mode === 'occupancy' ? 'Остановок с замерами: 1 из 5; окон замеров: 1; среднее по окнам: 0 чел.' : null,
    })
    assert.deepEqual(buildStopHeatmapLayer([], result), {
      features: [], total: 0, occupancyCaption: mode === 'occupancy' ? 'Нет замеров для выбранных остановок за этот период' : null,
    })
  })
}

test('no current result, failed request or unsampled occupancy produces no heat', () => {
  for (const result of [null, { status: 'error' }, {
    status: 'occupancy', data: { entries: [{ busStopId: 1, averagePeople: 4, sampleCount: 0 }] },
  }]) assert.deepEqual(buildStopHeatmapLayer(stops, result), {
    features: [], total: 0, occupancyCaption: result?.status === 'occupancy' ? 'Нет замеров для выбранных остановок за этот период' : null,
  })
})
