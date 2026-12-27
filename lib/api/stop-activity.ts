import { sessionRequest } from '../request-cache'
import {
    indexEquipmentStatus,
    monitoredCameraOnline,
    monitoredOnline,
    STOP_CAMERA_INDEX_OFFSET,
    type EquipmentStatusRow,
} from '../equipment-status'

/**
 * Activity status of a bus stop, derived strictly from real data:
 *
 *   sensors  — the controller behind the stop is polled by the external
 *              `bus_stop_analytics` worker, which upserts `stop_sensor_states`
 *              and stamps `bus_stops.controller_status` / `last_ping_at`.
 *   cameras  — rows in `cameras` linked to the stop via `bus_stop_id`.
 *
 * Online / offline of both comes from `equipment_state` (equipment-monitor) —
 * the same verdict the «Оборудование» tab shows. The legacy signals above are
 * only used for devices the monitor does not track.
 *
 *   active   — sensors AND at least one camera are working
 *   partial  — exactly one of the two is working
 *   inactive — neither is working
 */

export type StopActivityStatus = 'active' | 'partial' | 'inactive' | 'unknown' | 'outside' | 'waiting'

/** How long a controller ping / sensor reading stays "fresh". */
export const STOP_ACTIVITY_FRESHNESS_MS = 15 * 60 * 1000

export interface StopActivityEntry {
    /** Controller readings are present and fresh. */
    sensors_online: boolean
    /** At least one camera bound to the stop reports `online`. */
    cameras_online: boolean
    online_camera_count: number
    total_camera_count: number
    /** Stop has a controller (sensors) attached at all. */
    has_controller: boolean
    /** Stop has a controller and/or cameras attached at all. */
    has_equipment: boolean
    activity_status: StopActivityStatus
    sensors_history_known?: boolean
    cameras_history_known?: boolean
    last_data_at?: string | null
    last_ping_at: string | null
    last_sensor_at: string | null
    /**
     * Что-то на остановке отклонилось от нормы.
     *
     * Один флаг вместо прежних «вандализм» и «отказ обогревателя». Датчик
     * фиксирует только само отклонение, но не причину: мокрый пакет, брошенный
     * в стекло, срабатывает так же, как удар. Поэтому событие не называет
     * причину — оператор смотрит снимок и решает сам.
     *
     * Обогревателя на остановках нет и не планируется, так что прежний
     * оранжевый статус был выведен из того же дискретного входа 1, что и
     * «вандализм», — то есть из одного и того же срабатывания.
     */
    incident: boolean
    /**
     * Статус датчика стекла, который считает поллер (строка `glass_status` в
     * `stop_sensor_states`): `alarm` — свежее срабатывание, `noisy` — датчик
     * срабатывает слишком часто и тревогой не считается, `stuck` — вход замкнут
     * дольше получаса. `null` — поллер статус ещё не прислал, тогда инцидент
     * выводится по сырому входу, как раньше.
     */
    glass_status: GlassSensorStatus | null
    /** Открыт эпизод переполнения урны на одной из камер остановки. */
    bin_full: boolean
    /** Инцидент только по датчику стекла — для режима «только датчики», где камер не видно. */
    glass_incident: boolean
}

export type GlassSensorStatus = 'normal' | 'alarm' | 'noisy' | 'stuck'

/** Категория служебной строки со статусом датчика стекла. */
export const GLASS_STATUS_CATEGORY = 'glass_status'

function toGlassStatus(alarm: string | null | undefined): GlassSensorStatus {
    return alarm === 'alarm' || alarm === 'noisy' || alarm === 'stuck' ? alarm : 'normal'
}

export interface StopActivityResponse {
    freshnessMs: number
    unequipped?: number[]
    outside?: number[]
    stops: Record<string, StopActivityEntry>
}

export function resolveActivityStatus(
    sensorsOnline: boolean,
    camerasOnline: boolean,
): StopActivityStatus {
    if (sensorsOnline && camerasOnline) return 'active'
    if (sensorsOnline || camerasOnline) return 'partial'
    return 'inactive'
}

export function isFresh(
    timestamp: string | null | undefined,
    freshnessMs = STOP_ACTIVITY_FRESHNESS_MS,
    now = Date.now(),
) {
    if (!timestamp) return false
    const parsed = Date.parse(timestamp)
    if (Number.isNaN(parsed)) return false
    return parsed <= now && now - parsed <= freshnessMs
}

/** Любое состояние тревоги, кроме «норма», считается отклонением. */
export function isDeviation(alarm: string | null | undefined): boolean {
    return Boolean(alarm) && alarm !== 'normal'
}

export const ACTIVITY_STATUS_LABELS: Record<StopActivityStatus, string> = {
    outside: 'Вне лицензии',
    waiting: 'Ожидание первых данных',
    unknown: 'Нет данных',
    active: 'Активна',
    partial: 'Частично активна',
    inactive: 'Не в сети',
}

export const ACTIVITY_STATUS_COLORS: Record<StopActivityStatus, string> = {
    outside: '#475569',
    waiting: '#06b6d4',
    unknown: '#a78bfa',
    active: '#22c55e',
    partial: '#eab308',
    inactive: '#9ca3af',
}

/** Colour used for stops with no controller and no cameras at all. */
export const NO_EQUIPMENT_COLOR = '#3b82f6'

export function describeActivity(entry: Pick<StopActivityEntry, 'sensors_online' | 'cameras_online' | 'online_camera_count'>) {
    const parts: string[] = []
    parts.push(entry.sensors_online ? 'датчики в сети' : 'датчики не в сети')
    parts.push(
        entry.cameras_online
            ? `камеры в сети (${entry.online_camera_count})`
            : 'камеры не в сети',
    )
    return parts.join(', ')
}

export interface BusStopStatusRow {
    id: number
    controller_status?: string | null
    last_ping_at?: string | null
    last_ok_at?: string | null
    ip_address?: string | null
    /** Контроллер смонтирован; собственный адрес может быть ещё не выдан. */
    has_controller?: boolean | null
}

export interface SensorStateRow {
    bus_stop_id: number
    element: number | null
    category: string | null
    alarm: string | null
    updated_at: string | null
}

export interface CameraStatusRow {
    last_seen_at?: string | null
    camera_index?: number | null
    bus_stop_id: number | null
    status: string | null
}

export interface BuildStopActivityInput {
    busStops: BusStopStatusRow[]
    sensorRows: SensorStateRow[]
    cameraRows: CameraStatusRow[]
    /** Rows of `equipment_state`; empty when the monitor is not deployed. */
    equipmentRows?: EquipmentStatusRow[]
    /** Камеры с открытым эпизодом переполнения урны: такая остановка — с инцидентом. */
    binFullCameraIndexes?: number[]
    controllerOutageIds?: number[]
    windowMs?: number
    now?: number
}

/**
 * Fold controller status, sensor readings and camera status into one activity
 * entry per stop. Pure — the route supplies the rows.
 */
export function buildStopActivity({
    busStops,
    sensorRows,
    cameraRows,
    equipmentRows,
    binFullCameraIndexes = [],
    controllerOutageIds = [],
    windowMs = STOP_ACTIVITY_FRESHNESS_MS,
    now = Date.now(),
}: BuildStopActivityInput): Record<string, StopActivityEntry> {
    const monitored = indexEquipmentStatus(equipmentRows)
    const latestSensorAt = new Map<number, string>()
    const incidents = new Set<number>()
    const glassStatus = new Map<number, GlassSensorStatus>()

    for (const row of sensorRows) {
        const stopId = row.bus_stop_id
        if (stopId === null || stopId === undefined) continue

        const previous = latestSensorAt.get(stopId)
        if (row.updated_at && isFresh(row.updated_at, Number.MAX_SAFE_INTEGER, now) && (!previous || Date.parse(row.updated_at) > Date.parse(previous))) {
            latestSensorAt.set(stopId, row.updated_at)
        }

        // Отфильтрованный поллером статус стекла важнее сырого входа: фоновые
        // импульсы, «шумные» и залипшие датчики инцидентом не считаются.
        if (row.category === GLASS_STATUS_CATEGORY) {
            const status = toGlassStatus(row.alarm)
            // Свежая тревога — только пока поллер видит остановку; «шумный» и
            // «залип» держатся до проверки на месте.
            glassStatus.set(stopId, status === 'alarm' && !isFresh(row.updated_at, windowMs, now) ? 'normal' : status)
            continue
        }

        // Mirrors the alarm derivation in components/map/bus-stop-modal.tsx.
        // Любое ненормальное состояние дискретного входа — инцидент: и
        // warning, и alarm, и critical. Степень уверенности датчика не даёт
        // повода раскладывать срабатывание на разные типы событий.
        const isDigital = row.element === 1 || row.category === 'glass_break'
        if (isDigital && isDeviation(row.alarm)) incidents.add(stopId)
    }

    function latest(...timestamps: (string | null | undefined)[]) {
        return timestamps.reduce<string | null>((best, value) => value && isFresh(value, Number.MAX_SAFE_INTEGER, now)
            && (!best || Date.parse(value) > Date.parse(best)) ? value : best, null)
    }
    const lastCameraAt = new Map<number, string | null>()
    const offlineCamera = new Set<number>()
    const onlineCameras = new Map<number, number>()
    const totalCameras = new Map<number, number>()

    for (const row of cameraRows) {
        const stopId = row.bus_stop_id
        if (stopId === null || stopId === undefined) continue
        totalCameras.set(stopId, (totalCameras.get(stopId) ?? 0) + 1)
        lastCameraAt.set(stopId, latest(lastCameraAt.get(stopId), row.last_seen_at))
        if (row.camera_index != null && row.camera_index >= STOP_CAMERA_INDEX_OFFSET && monitored.cameras.get(row.camera_index - STOP_CAMERA_INDEX_OFFSET) === 'offline') offlineCamera.add(stopId)
        const cameraOnline = monitoredCameraOnline(monitored.cameras, row.camera_index) ?? row.status === 'online'
        if (cameraOnline) {
            onlineCameras.set(stopId, (onlineCameras.get(stopId) ?? 0) + 1)
        }
    }

    // Переполненная урна — инцидент остановки, как и тревога стекла.
    const binFull = new Set<number>()
    const binCameras = new Set(binFullCameraIndexes)
    for (const row of cameraRows) {
        if (row.bus_stop_id !== null && row.bus_stop_id !== undefined && row.camera_index != null && binCameras.has(row.camera_index)) binFull.add(row.bus_stop_id)
    }

    const stops: Record<string, StopActivityEntry> = {}

    for (const stop of busStops) {
        const lastPingAt = stop.last_ping_at ?? null
        const lastSensorAt = latestSensorAt.get(stop.id) ?? null

        const sensorsOnline = !controllerOutageIds.includes(stop.id)
            && isFresh(stop.last_ok_at, windowMs, now)
            && (monitoredOnline(monitored.controllers, stop.id) ?? true)

        const onlineCameraCount = onlineCameras.get(stop.id) ?? 0
        const totalCameraCount = totalCameras.get(stop.id) ?? 0
        const camerasOnline = onlineCameraCount > 0

        // Контроллер есть, если он числится смонтированным, отвечает или
        // опрашивается. На один ip_address опираться нельзя: у группы остановок
        // адрес пока общий и поэтому не записан (sql/stop_equipment_flag_migration.sql),
        // а на controller_status — тем более: в схеме у него DEFAULT 'offline',
        // поэтому он непустой у всех строк, включая остановки без контроллера.
        const hasController = stop.has_controller === true
            || isFresh(stop.last_ok_at, Number.MAX_SAFE_INTEGER, now)
            || Boolean(stop.ip_address?.trim())
            || lastSensorAt !== null
            || monitored.controllers.has(stop.id)

        const glassIncident = glassStatus.has(stop.id)
            ? glassStatus.get(stop.id) === 'alarm'
            : incidents.has(stop.id)

        const lastDataAt = latest(stop.last_ok_at, lastSensorAt, lastCameraAt.get(stop.id))
        const waiting = (hasController || totalCameraCount > 0) && !sensorsOnline && !camerasOnline && !lastDataAt
            && !controllerOutageIds.includes(stop.id) && monitored.controllers.get(stop.id) !== 'offline' && !offlineCamera.has(stop.id)
        stops[String(stop.id)] = {
            sensors_online: sensorsOnline,
            cameras_online: camerasOnline,
            online_camera_count: onlineCameraCount,
            total_camera_count: totalCameraCount,
            has_controller: hasController,
            has_equipment: hasController || totalCameraCount > 0,
            activity_status: waiting ? 'waiting' : resolveActivityStatus(sensorsOnline, camerasOnline),
            last_data_at: lastDataAt,
            last_ping_at: lastPingAt,
            last_sensor_at: lastSensorAt,
            incident: binFull.has(stop.id) || glassIncident,
            glass_incident: glassIncident,
            bin_full: binFull.has(stop.id),
            glass_status: glassStatus.get(stop.id) ?? null,
        }
    }

    return stops
}

export async function fetchStopActivity(force = false): Promise<StopActivityResponse> {
    try {
        const read = async () => {
            const res = await fetch('/api/stop-activity', { cache: 'no-store' })
            if (!res.ok) throw new Error(`Failed to fetch stop activity: ${res.status}`)
            return await res.json() as StopActivityResponse
        }
        return await sessionRequest('stop-activity',10_000,read,force)
    } catch (error) {
        console.error('Error fetching stop activity:', error)
        return { freshnessMs: STOP_ACTIVITY_FRESHNESS_MS, stops: {} }
    }
}
