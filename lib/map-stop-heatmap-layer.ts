import type { BusStopsGeoJSON } from './api/bus-stops'
import type { BusStopHeatmapResult, BusStopOccupancyHeatmapResult } from './api/bus-stop-heatmap'

export type StopHeatmapResult =
  | { status: 'safety'; data: BusStopHeatmapResult }
  | { status: 'occupancy'; data: BusStopOccupancyHeatmapResult }
  | { status: 'error' }

/** Join measurements to individual filtered stops, never to cluster centroids. */
export function buildStopHeatmapLayer(stops: BusStopsGeoJSON['features'], result: StopHeatmapResult | null) {
  const windows = new Map<number, number>()
  const values = new Map<number, number>()
  if (result?.status === 'safety') {
    for (const entry of result.data.entries) values.set(entry.busStopId, entry.alertCount)
  } else if (result?.status === 'occupancy') {
    for (const entry of result.data.entries) {
      if (entry.sampleCount > 0 && Number.isFinite(entry.averagePeople) && entry.averagePeople >= 0) {
        values.set(entry.busStopId, entry.averagePeople)
        windows.set(entry.busStopId, entry.sampleCount)
      }
    }
  }

  let measuredStops = 0, windowCount = 0, weightedPeople = 0
  let total = 0, maximum = 0
  const measured = stops.flatMap(stop => {
    const value = values.get(stop.properties.id)
    const count = windows.get(stop.properties.id)
    if (count !== undefined && value !== undefined) {
      measuredStops++
      windowCount += count
      weightedPeople += value * count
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
    occupancyCaption = windowCount
      ? `Остановок с замерами: ${measuredStops} из ${stops.length}; окон замеров: ${windowCount}; среднее по окнам: ${(weightedPeople / windowCount).toLocaleString('ru-RU', {maximumFractionDigits: 2})} чел.`
      : 'Нет замеров для выбранных остановок за этот период'
  }
  return { features, total, occupancyCaption }
}

export function describeHeatmap(
  shown: {request: {hours: number}; until: number},
  layer: ReturnType<typeof buildStopHeatmapLayer>, requestedHours: number, loading: boolean, error: boolean,
) {
  const until = new Date(shown.until).toLocaleString('ru-RU', {timeZone: 'Asia/Yekaterinburg', dateStyle: 'short', timeStyle: 'short'})
  const status = error ? ` Не удалось загрузить окно ${requestedHours} ч.` : loading ? ` Загружается окно ${requestedHours} ч…` : ''
  const metric = layer.occupancyCaption ?? `Зарегистрировано событий: ${layer.total}; остановок с событиями: ${layer.features.length}.`
  const scale = layer.occupancyCaption
    ? 'Цвет — среднее на остановке относительно максимума. Без дополнительных замеров расширение окна не изменит среднее.'
    : 'Цвет — число событий на остановке относительно максимума; при разных итогах карта может выглядеть похоже.'
  return `Показано: окно ${shown.request.hours} ч до ${until} (Сургут). ${metric} Это окно запроса; полнота наблюдения неизвестна. ${scale}${status}`
}
