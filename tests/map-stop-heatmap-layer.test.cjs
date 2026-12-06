const test = require('node:test')
const assert = require('node:assert/strict')
const { buildStopHeatmapLayer } = require('../lib/map-stop-heatmap-layer.ts')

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
    if (mode === 'occupancy') assert.equal(layer.occupancyCaption, 'Загруженность по датчикам пассажиропотока')
    assert.deepEqual(buildStopHeatmapLayer(stops.slice(2), result), {
      features: [], total: 0, occupancyCaption: mode === 'occupancy' ? 'По замерам на выбранных остановках за этот период пассажиров не было' : null,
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
