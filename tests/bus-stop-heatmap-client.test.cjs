const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../lib/api/bus-stop-heatmap.ts'), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } })
const at = new Date('2026-06-01T04:15:00Z')
const bounds = { p_from: '2026-06-01T02:15:00.000Z', p_to: at.toISOString() }
const defaults = ['crowd', 'smoking']
function client(data, error = null) {
  const calls = []
  const supabase = {
    from() { assert.fail('heatmaps must not read raw tables') },
    rpc(name, args) {
      const call = { name, args }
      calls.push(call)
      return Object.assign(Promise.resolve(typeof data === 'function' ? data(name) : { data, error }), {
        abortSignal(signal) { call.signal = signal; return this },
      })
    },
  }
  const exports = {}
  new Function('require', 'exports', outputText)(id => {
    if (id === '../supabase') return { supabase }
    if (id === './alerts') return { ALERT_CATEGORIES: { bus_stop_monitoring: { types: defaults } } }
    throw new Error(`Unexpected import ${id}`)
  }, exports)
  return { ...exports, calls }
}

test('alert RPC preserves filters and historical bounds; totals use compact stop counts', async () => {
  const api = client([
    { bus_stop_id: 12, alert_count: 1400, by_type: { crowd: 1400 }, max_severity: 3 },
    { bus_stop_id: 14, alert_count: 4, by_type: { crowd: 4 }, max_severity: 1 },
  ])
  const { signal } = new AbortController()
  assert.deepEqual(await api.fetchBusStopHeatmapData(2, ['crowd'], at, signal), {
    entries: [{ busStopId: 12, alertCount: 1400, byType: { crowd: 1400 }, maxSeverity: 3 }, { busStopId: 14, alertCount: 4, byType: { crowd: 4 }, maxSeverity: 1 }],
    totalAlerts: 1404, maxAlertCount: 1400,
  })
  assert.deepEqual(api.calls, [{ name: 'map_stop_alert_heatmap', args: { ...bounds, p_types: ['crowd'] }, signal }])
})

test('occupancy RPC uses historical bounds and totals stop averages, not samples', async () => {
  const api = client([
    { bus_stop_id: 12, average_people: 2.5, peak_people: 6, sample_count: 1400, first_observed_at: '2026-06-01T03:00Z', last_observed_at: '2026-06-01T04:00Z' },
    { bus_stop_id: 14, average_people: 4, peak_people: 7, sample_count: 10 },
  ])
  const { signal } = new AbortController()
  assert.deepEqual(await api.fetchBusStopOccupancyHeatmapData(2, at, signal), {
    entries: [{ busStopId: 12, averagePeople: 2.5, peakPeople: 6, sampleCount: 1400, firstObservedAt: '2026-06-01T03:00Z', lastObservedAt: '2026-06-01T04:00Z' }, { busStopId: 14, averagePeople: 4, peakPeople: 7, sampleCount: 10, firstObservedAt: null, lastObservedAt: null }],
    totalPeople: 6.5, maxAveragePeople: 4,
  })
  assert.deepEqual(api.calls, [{ name: 'map_stop_occupancy_heatmap_v2', args: bounds, signal }])
})

test('successful empty windows have zero totals without a fallback lookup', async () => {
  const api = client([])
  assert.deepEqual(await api.fetchBusStopHeatmapData(2, [], at), { entries: [], totalAlerts: 0, maxAlertCount: 0 })
  assert.deepEqual(await api.fetchBusStopOccupancyHeatmapData(2, at), { entries: [], totalPeople: 0, maxAveragePeople: 0 })
  assert.deepEqual(api.calls, [
    // Explicitly deselecting every event type must not query the default set.
    { name: 'map_stop_occupancy_heatmap_v2', args: bounds },
  ])
})

test('only a missing v2 endpoint retries v1 with identical bounds and cancellation', async () => {
  const v2 = 'map_stop_occupancy_heatmap_v2', v1 = 'map_stop_occupancy_heatmap'
  const api = client(name => name === v2 ? { error: { code: 'PGRST202' } }
    : { data: [{ bus_stop_id: 1, average_people: 0, peak_people: 0, sample_count: 1 }] })
  const { signal } = new AbortController()
  const { entries } = await api.fetchBusStopOccupancyHeatmapData(2, at, signal)
  assert.deepEqual(api.calls, [v2,v1].map(name => ({ name, args: bounds, signal })))
  assert.equal(entries[0].firstObservedAt, null)
  assert.equal(entries[0].lastObservedAt, null)
  for (const code of ['42501','22023','42883','57014','PGRST000']) {
    const failed = client(null, { code })
    await assert.rejects(failed.fetchBusStopOccupancyHeatmapData(2, at), { code })
    assert.deepEqual(failed.calls, [{ name: v2, args: bounds }])
  }
})

test('both heatmaps reject failed RPCs rather than returning empty data', async () => {
  const api = client(null, { message: 'unavailable' })
  await assert.rejects(api.fetchBusStopHeatmapData(), { message: 'unavailable' })
  await assert.rejects(api.fetchBusStopOccupancyHeatmapData(), { message: 'unavailable' })
})
