/**
 * Слой «Состояние остановок» на карте: зелёный — всё в норме, оранжевый — одно
 * нарушение, красный — два и больше, серый — данных нет.
 *
 * Критерии — только датчики остановки: температура и влажность в пределах норм
 * из настроек анализа и целостность стекла (за последний час не было
 * срабатывания датчика стекла). Переполненная урна и события видеоаналитики —
 * инциденты, в состояние не входят. Всё считается на выбранный момент
 * слайдера, поэтому модуль чистый и работает в браузере на заранее
 * загруженной истории.
 */

import type { OutdoorTemperature } from '@/lib/sokol-temperature'

export type ConditionLevel = 'ok' | 'warn' | 'bad' | 'unknown'

export interface ConditionThresholds {
    tempEnabled: boolean
    tempMin: number
    tempMax: number
    humidityEnabled: boolean
    humidityMin: number
    humidityMax: number
    /**
     * Режим отклонения от улицы вместо строгих норм: у температуры независимые
     * нижняя и верхняя границы «павильон − улица» (0 отключает соответствующую
     * границу), у влажности одна симметричная дельта.
     */
    tempDeltaEnabled: boolean
    tempDelta: number
    tempDeltaMax: number
    humidityDeltaEnabled: boolean
    humidityDelta: number
}

/** Значения по умолчанию из бэкенда (src/shared/config.py) — на случай пустого каталога. */
export const DEFAULT_CONDITION_THRESHOLDS: ConditionThresholds = {
    tempEnabled: true, tempMin: -5, tempMax: 30,
    humidityEnabled: true, humidityMin: 0, humidityMax: 85,
    // Режим отклонения выключен, пока его не включат в параметрах анализа.
    // Дельты совпадают с умолчаниями бэкенда (src/shared/config.py).
    tempDeltaEnabled: false, tempDelta: 5, tempDeltaMax: 30,
    humidityDeltaEnabled: false, humidityDelta: 20,
}

export const THRESHOLD_SETTING_KEYS: Record<keyof ConditionThresholds, string> = {
    tempEnabled: 'sensor_temp_alerts_enabled',
    tempMin: 'sensor_temp_min',
    tempMax: 'sensor_temp_max',
    humidityEnabled: 'sensor_humidity_alerts_enabled',
    humidityMin: 'sensor_humidity_min',
    humidityMax: 'sensor_humidity_max',
    tempDeltaEnabled: 'sensor_temp_delta_enabled',
    tempDelta: 'sensor_temp_delta',
    tempDeltaMax: 'sensor_temp_delta_max',
    humidityDeltaEnabled: 'sensor_humidity_delta_enabled',
    humidityDelta: 'sensor_humidity_delta',
}

export const CONDITION_GLASS_CATEGORIES = ['incident', 'glass_break'] as const

/** Сколько после срабатывания датчика стекла остановка считается со стеклом в тревоге. */
export const INCIDENT_WINDOW_MS = 60 * 60_000
/** Насколько старое показание климата ещё описывает момент. */
export const CLIMATE_MAX_AGE_MS = 2 * 60 * 60_000
/** Насколько старое уличное показание ещё описывает текущий момент. */
export const OUTDOOR_MAX_AGE_MS = 60 * 60_000

/** [время показания, температура, влажность]; null — этого показания в срезе не было. */
export type ClimatePoint = [number, number | null, number | null]

export interface StopConditionSeries {
    /** Почасовые срезы показаний, по возрастанию времени. */
    climate: ClimatePoint[]
    /** Время срабатываний датчика стекла. */
    incidents: number[]
}

export interface StopConditionsResponse {
    from: string
    to: string
    generatedAt: string
    thresholds: ConditionThresholds
    stops: Record<string, StopConditionSeries>
}

export interface StopCondition {
    level: ConditionLevel
    issues: string[]
    temperature: number | null
    humidity: number | null
}

export const CONDITION_COLORS: Record<ConditionLevel, string> = {
    ok: '#22c55e',
    warn: '#f97316',
    bad: '#ef4444',
    unknown: '#9ca3af',
}

export const CONDITION_LABELS: Record<ConditionLevel, string> = {
    ok: 'Всё в норме',
    warn: 'Одно нарушение',
    bad: 'Два и больше',
    unknown: 'Нет данных',
}

function climateAt(points: ClimatePoint[], at: number): ClimatePoint | null {
    let best: ClimatePoint | null = null
    for (const point of points) {
        if (point[0] > at) break
        best = point
    }
    return best && at - best[0] <= CLIMATE_MAX_AGE_MS ? best : null
}

function outside(value: number, min: number, max: number) {
    return value < min || value > max
}

/** Уличное значение годится, только если свежо по своему времени; иначе порог остаётся нормой. */
function freshOutdoor(value: number | null | undefined, time: string | null | undefined, at: number): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || typeof time !== 'string') return null
    const measured = Date.parse(time)
    return Number.isFinite(measured) && at - measured <= OUTDOOR_MAX_AGE_MS ? value : null
}

/**
 * Температура: нарушение, когда павильон теплее улицы меньше чем на дельту —
 * обогреватель не справляется. Холоднее улицы павильон не бывает, поэтому
 * «холоднее» здесь ничего не значит: смотрим на недостаток тепла, а не на холод.
 * Ровно на дельте ещё считается, что греет.
 */
function notWarmEnough(indoor: number, outdoor: number | null, delta: number) {
    return outdoor !== null && delta > 0 && indoor - outdoor < delta
}

function tooHotForStreet(indoor: number, outdoor: number | null, deltaMax: number) {
    return outdoor !== null && deltaMax > 0 && indoor - outdoor > deltaMax
}

/** Влажность: одна дельта на обе стороны — и влажнее улицы, и суше. */
function differsFromStreet(indoor: number, outdoor: number | null, delta: number) {
    return outdoor !== null && delta > 0 && Math.abs(indoor - outdoor) >= delta
}

export interface StopConditionOptions {
    hasCameras: boolean
    /**
     * Уличное показание Сокола — только для текущего момента. На исторических
     * моментах слайдера его не передают, и состояние считается по нормам.
     */
    street?: OutdoorTemperature | null
}

export function stopConditionAt(
    series: StopConditionSeries | undefined,
    thresholds: ConditionThresholds,
    at: number,
    options?: StopConditionOptions,
): StopCondition {
    const issues: string[] = []
    let known = 0
    const climate = series ? climateAt(series.climate, at) : null
    const temperature = climate?.[1] ?? null
    const humidity = climate?.[2] ?? null
    // Каждая метрика сверяется со своим уличным временем: пропавшая влажность не гасит температуру.
    const street = options?.street ?? null
    const streetTemperature = freshOutdoor(street?.temperature, street?.temperatureTime, at)
    const streetHumidity = freshOutdoor(street?.humidity, street?.humidityTime, at)

    if (thresholds.tempEnabled && temperature !== null) {
        known++
        if (thresholds.tempDeltaEnabled) {
            // При отсутствии свежего уличного значения дельту температуры не оцениваем
            // (как и в src/controller/sensor_thresholds.py).
            const crossed =
                thresholds.tempDelta > 0 &&
                thresholds.tempDeltaMax > 0 &&
                thresholds.tempDelta >= thresholds.tempDeltaMax
            if (streetTemperature !== null && !crossed) {
                if (notWarmEnough(temperature, streetTemperature, thresholds.tempDelta)) {
                    issues.push(`Температура: теплее улицы меньше чем на ${thresholds.tempDelta} °C`)
                } else if (tooHotForStreet(temperature, streetTemperature, thresholds.tempDeltaMax)) {
                    issues.push(`Температура: теплее улицы больше чем на ${thresholds.tempDeltaMax} °C`)
                }
            }
        } else if (outside(temperature, thresholds.tempMin, thresholds.tempMax)) {
            issues.push('Температура вне нормы')
        }
    }
    if (thresholds.humidityEnabled && humidity !== null) {
        known++
        if (thresholds.humidityDeltaEnabled && streetHumidity !== null) {
            if (differsFromStreet(humidity, streetHumidity, thresholds.humidityDelta)) issues.push(`Влажность: разница с улицей ${thresholds.humidityDelta} %`)
        } else if (outside(humidity, thresholds.humidityMin, thresholds.humidityMax)) issues.push('Влажность вне нормы')
    }
    // Стекло оцениваем там, где есть контроллер: его выдают свежие показания или само срабатывание.
    const glassAlarm = series?.incidents.some(time => time <= at && at - time < INCIDENT_WINDOW_MS) ?? false
    if (climate || glassAlarm) {
        known++
        if (glassAlarm) issues.push('Стекло: сработал датчик')
    }

    const level: ConditionLevel = known === 0 ? 'unknown' : issues.length === 0 ? 'ok' : issues.length === 1 ? 'warn' : 'bad'
    return { level, issues, temperature, humidity }
}

/** Значение порога: правка в настройках, иначе значение бэкенда из каталога, иначе встроенное. */
export function resolveThresholds(
    overrides: Record<string, unknown>,
    catalogDefaults: Record<string, unknown>,
): ConditionThresholds {
    const result = { ...DEFAULT_CONDITION_THRESHOLDS }
    for (const [field, key] of Object.entries(THRESHOLD_SETTING_KEYS) as [keyof ConditionThresholds, string][]) {
        const raw = key in overrides ? overrides[key] : catalogDefaults[key]
        const fallback = DEFAULT_CONDITION_THRESHOLDS[field]
        if (typeof fallback === 'boolean') {
            if (typeof raw === 'boolean') (result[field] as boolean) = raw
        } else {
            const value = typeof raw === 'string' ? Number(raw) : raw
            if (typeof value === 'number' && Number.isFinite(value)) (result[field] as number) = value
        }
    }
    return result
}

/** Шаг срезов климата: почасово для недели, реже для длинных периодов, не больше 192 срезов. */
export function climateSampleHours(spanMs: number) {
    return Math.max(1, Math.ceil(spanMs / 3_600_000 / 192))
}
