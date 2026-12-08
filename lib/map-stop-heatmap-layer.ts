import type { BusStopsGeoJSON } from './api/bus-stops'
import type { BusStopHeatmapResult, BusStopOccupancyHeatmapResult } from './api/bus-stop-heatmap'

export type StopHeatmapResult =
  | { status: 'safety'; data: BusStopHeatmapResult }
  | { status: 'occupancy'; data: BusStopOccupancyHeatmapResult }
  | { status: 'error' }

/** Join measurements to individual filtered stops, never to cluster centroids. */
export function buildStopHeatmapLayer(stops: BusStopsGeoJSON['features'], result: StopHeatmapResult | null) {
  const values = new Map<number, number>()
  if (result?.status === 'safety') {
    for (const entry of result.data.entries) values.set(entry.busStopId, entry.alertCount)
  } else if (result?.status === 'occupancy') {
    for (const entry of result.data.entries) {
      if (entry.sampleCount > 0 && Number.isFinite(entry.averagePeople) && entry.averagePeople >= 0) {
        values.set(entry.busStopId, entry.averagePeople)
      }
    }
  }

  let hasMeasurement = false
  let total = 0, maximum = 0
  const measured = stops.flatMap(stop => {
    const value = values.get(stop.properties.id)
    if (value !== undefined) hasMeasurement = true
    if (value === undefined || !Number.isFinite(value) || value <= 0) return []
    total += value
    maximum = Math.max(maximum, value)
    return [{ stop, value }]
  })
  const features = measured.map(({ stop, value }) => ({
    type: 'Feature' as const,
    geometry: stop.geometry,
    properties: { busStopId: stop.properties.id, weight: value / maximum },
  }))
  const emptyCaption = !result || result.status === 'error' || features.length ? null
    : result.status === 'safety' ? 'Нет событий' : hasMeasurement ? 'Пассажиров не было' : 'Нет замеров'
  return { features, total, emptyCaption }
}
