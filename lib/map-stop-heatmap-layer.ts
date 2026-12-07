import type { BusStopsGeoJSON } from './api/bus-stops'
import type { BusStopHeatmapResult, BusStopOccupancyHeatmapEntry, BusStopOccupancyHeatmapResult } from './api/bus-stop-heatmap'

export type StopHeatmapResult =
  | { status: 'safety'; data: BusStopHeatmapResult }
  | { status: 'occupancy'; data: BusStopOccupancyHeatmapResult }
  | { status: 'error' }

const surgutTime = new Intl.DateTimeFormat('ru-RU', {timeZone: 'Asia/Yekaterinburg', dateStyle: 'short', timeStyle: 'short'})

/** Join measurements to individual filtered stops, never to cluster centroids. */
export function buildStopHeatmapLayer(stops: BusStopsGeoJSON['features'], result: StopHeatmapResult | null) {
  const windows = new Map<number, BusStopOccupancyHeatmapEntry>()
  const values = new Map<number, number>()
  if (result?.status === 'safety') {
    for (const entry of result.data.entries) values.set(entry.busStopId, entry.alertCount)
  } else if (result?.status === 'occupancy') {
    for (const entry of result.data.entries) {
      if (entry.sampleCount > 0 && Number.isFinite(entry.averagePeople) && entry.averagePeople >= 0) {
        values.set(entry.busStopId, entry.averagePeople)
        windows.set(entry.busStopId, entry)
      }
    }
  }

  let measuredStops = 0, windowCount = 0, weightedPeople = 0
  let first = Infinity, last = -Infinity, missingBounds = false
  let total = 0, maximum = 0
  const measured = stops.flatMap(stop => {
    const value = values.get(stop.properties.id)
    const entry = windows.get(stop.properties.id)
    if (entry) {
      measuredStops++
      windowCount += entry.sampleCount
      weightedPeople += entry.averagePeople * entry.sampleCount
      const start = Date.parse(entry.firstObservedAt ?? ''), end = Date.parse(entry.lastObservedAt ?? '')
      if (start <= end) {
        first = Math.min(first, start)
        last = Math.max(last, end)
      } else missingBounds = true
    }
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
  let occupancyCaption = null
  if (result?.status === 'occupancy') {
    const observed = windowCount && !missingBounds
      ? `Замеры: ${surgutTime.format(first)} – ${surgutTime.format(last)}` : 'Время замеров неизвестно'
    occupancyCaption = windowCount
      ? `${observed} · Остановки: ${measuredStops}/${stops.length} · окон: ${windowCount} · среднее: ${(weightedPeople / windowCount).toLocaleString('ru-RU', {maximumFractionDigits: 2})} чел.`
      : 'Нет замеров для выбранных остановок за этот период'
  }
  return { features, total, occupancyCaption }
}

export function describeHeatmap(
  shown: {request: {hours: number}; until: number},
  layer: ReturnType<typeof buildStopHeatmapLayer>, requestedHours: number, loading: boolean, error: boolean,
) {
  const until = surgutTime.format(shown.until)
  const status = error ? ` Не удалось загрузить окно ${requestedHours} ч.` : loading ? ` Загружается окно ${requestedHours} ч…` : ''
  const metric = layer.occupancyCaption ?? `Зарегистрировано событий: ${layer.total}; остановок с событиями: ${layer.features.length}.`
  return `Показано: окно ${shown.request.hours} ч до ${until} (Сургут). ${metric} Цвет относительно максимума; полнота наблюдения неизвестна.${status}`
}
