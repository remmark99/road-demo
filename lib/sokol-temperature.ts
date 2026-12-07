import type { TemperatureHours } from "./temperature-period"

/**
 * Одно уличное показание Сокола: температура (индикатор 4) и относительная
 * влажность (индикатор 6) приходят из одного ответа метеомониторинга города.
 * У каждого значения своё время выборки — точки могут отдать их с разным `time`,
 * поэтому свежесть проверяется по своему полю, а не по общему.
 */
export interface OutdoorTemperature {
    temperature: number | null
    temperatureTime: string | null
    humidity: number | null
    humidityTime: string | null
}

const TEMPERATURE_INDICATOR = 4
const HUMIDITY_INDICATOR = 6
const SOKOL_POINT = 1
const ARCHIVE_WINDOW_MS = 4 * 60 * 60 * 1000

function numericValue(raw: unknown): number | null {
    if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
}

function readSokolSample(data: unknown, indicatorId: number): { value: number; time: string } | null {
    if (!Array.isArray(data)) return null
    const indicator = data.find(item => item?.id === indicatorId)
    if (!Array.isArray(indicator?.current_values)) return null
    const sample = indicator.current_values.find((item: { pointId?: number } | null) => item?.pointId === SOKOL_POINT)
    const value = numericValue(sample?.value)
    const time = typeof sample?.time === 'string' ? Date.parse(sample.time) : NaN
    if (value === null || !Number.isFinite(time)) return null
    return { value, time: new Date(time).toISOString() }
}

export function parseSokolTemperature(data: unknown): OutdoorTemperature | null {
    const temperature = readSokolSample(data, TEMPERATURE_INDICATOR)
    const humidity = readSokolSample(data, HUMIDITY_INDICATOR)
    // Пусто по обоим значениям — недоступен сам метеомониторинг; одно отсутствующее значение не гасит второе.
    if (!temperature && !humidity) return null
    return {
        temperature: temperature?.value ?? null,
        temperatureTime: temperature?.time ?? null,
        humidity: humidity?.value ?? null,
        humidityTime: humidity?.time ?? null,
    }
}

/** Archive instants must have an explicit zone; Date.parse alone normalizes invalid calendar dates. */
export function parseArchiveInstant(raw: unknown): number | null {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return null
    const day = raw.slice(0, 10)
    const ms = Date.parse(raw)
    if (!Number.isFinite(ms) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) return null
    return ms
}

export function sokolArchiveUrl(at: number, hours?: TemperatureHours): URL {
    const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
    const url = new URL(`https://api-meteor.admsurgut.ru/api/v2/points/${SOKOL_POINT}`)
    url.search = new URLSearchParams({
        start_date: utc(at - (hours ? hours * 3600_000 : ARCHIVE_WINDOW_MS)), end_date: utc(at),
        period_step: hours ? '1h' : '10m', count_per_page: hours ? String(hours + 1) : '30',
    }).toString()
    return url
}

export function sokolTemperatureSamples(payload: unknown, start: number, end: number) {
    if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
        throw new Error('Invalid archive')
    }
    const samples = new Map<number, number>()
    for (const row of payload.data) {
        const time = parseArchiveInstant(row?.time)
        if (time === null || time < start || time > end || !Array.isArray(row.value)) continue
        for (const entry of row.value) {
            if (entry?.pointId !== SOKOL_POINT || entry.indicatorId !== TEMPERATURE_INDICATOR) continue
            const value = numericValue(entry.value)
            if (value !== null) { samples.set(time, value); break }
        }
    }
    return Array.from(samples.entries()).sort(([a], [b]) => a - b)
}

export function parseSokolArchive(payload: unknown, at: number): OutdoorTemperature | null {
    if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) return null
    let temperature = null, humidity = null
    let temperatureMs = -Infinity, humidityMs = -Infinity
    for (const row of payload.data) {
        const time = parseArchiveInstant(row?.time)
        if (time === null || time > at || at - time >= ARCHIVE_WINDOW_MS || !Array.isArray(row.value)) continue
        for (const sample of row.value) {
            if (sample?.pointId !== SOKOL_POINT) continue
            const value = numericValue(sample.value)
            if (value === null) continue
            if (sample.indicatorId === TEMPERATURE_INDICATOR && time > temperatureMs) {
                temperature = value
                temperatureMs = time
            } else if (sample.indicatorId === HUMIDITY_INDICATOR && time > humidityMs) {
                humidity = value
                humidityMs = time
            }
        }
    }
    if (temperature === null && humidity === null) return null
    return {
        temperature, temperatureTime: temperature === null ? null : new Date(temperatureMs).toISOString(),
        humidity, humidityTime: humidity === null ? null : new Date(humidityMs).toISOString(),
    }
}

export function temperatureDelta(indoor: number | null | undefined, outdoor: number | undefined): string | null {
    if (typeof indoor !== 'number' || !Number.isFinite(indoor) || typeof outdoor !== 'number' || !Number.isFinite(outdoor)) return null
    const delta = Number((indoor - outdoor).toFixed(1))
    return `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${Math.abs(delta).toFixed(1)} °C`
}
