import { sessionRequest } from '../request-cache'
import {
    resolveActivityStatus,
    type GlassSensorStatus,
    type StopActivityEntry,
    type StopActivityStatus,
    fetchStopActivity,
} from './stop-activity'

export interface BusStopSensorData {
    /** active = датчики и камеры, partial = одно из двух, inactive = ничего. */
    activity_status: StopActivityStatus
    sensors_history_known?: boolean
    cameras_history_known?: boolean
    sensors_online: boolean
    cameras_online: boolean
    online_camera_count: number
    total_camera_count: number
    /** У остановки есть контроллер (датчики). */
    has_controller: boolean
    /** Остановка вообще оснащена (есть контроллер и/или камеры). */
    has_equipment: boolean
    /** Совместимость: активна хотя бы частично. */
    is_online: boolean
    /** Совместимость: работает ровно один из двух источников. */
    is_partly_equipped: boolean
    last_data_at?: string | null
    last_ping_at?: string | null
    last_sensor_at?: string | null
    temperature_in?: number
    temperature_out?: number
    humidity?: number
    /** Инцидент: тревога стекла или переполненная урна. */
    incident?: boolean
    /** Инцидент только по датчику стекла. */
    glass_incident?: boolean
    /** Открыт эпизод переполнения урны. */
    bin_full?: boolean
    /** Отфильтрованный статус датчика стекла (см. StopActivityEntry.glass_status). */
    glass_status?: GlassSensorStatus | null
    /** Статус посчитан только по датчикам (учётка подрядчика, см. toSensorsOnlyStops). */
    sensors_only?: boolean
}

export interface BusStopProperties {
    id: number
    name: string | null
    short_name: string | null
    description: string | null
    address: string | null
    sensor_data?: BusStopSensorData
}

export interface BusStopsGeoJSON {
    type: 'FeatureCollection'
    features: {
        type: 'Feature'
        properties: BusStopProperties
        geometry: {
            type: 'Point'
            coordinates: [number, number]
        }
    }[]
}

const UNKNOWN_SENSOR_DATA: BusStopSensorData = {
    activity_status: 'unknown',
    sensors_online: false,
    cameras_online: false,
    online_camera_count: 0,
    total_camera_count: 0,
    has_controller: false,
    has_equipment: false,
    is_online: false,
    is_partly_equipped: false,
    last_ping_at: null,
    last_sensor_at: null,
}



export function toSensorData(entry: StopActivityEntry | undefined, fallback?: BusStopSensorData, outside = false): BusStopSensorData {
    if (outside || !entry) return {
        ...UNKNOWN_SENSOR_DATA,
        activity_status: outside ? 'outside' : 'unknown',
        has_controller: fallback?.has_controller ?? false,
        has_equipment: fallback?.has_equipment ?? false,
        total_camera_count: fallback?.total_camera_count ?? 0,
    }

    const status = entry.activity_status
        ?? resolveActivityStatus(entry.sensors_online, entry.cameras_online)

    return {
        activity_status: status,
        sensors_history_known: entry.sensors_history_known,
        cameras_history_known: entry.cameras_history_known,
        sensors_online: entry.sensors_online,
        cameras_online: entry.cameras_online,
        online_camera_count: entry.online_camera_count,
        total_camera_count: entry.total_camera_count,
        has_controller: entry.has_controller,
        has_equipment: entry.has_equipment,
        is_online: status === 'active' || status === 'partial',
        is_partly_equipped: status === 'partial',
        last_data_at: entry.last_data_at,
        last_ping_at: entry.last_ping_at,
        last_sensor_at: entry.last_sensor_at,
        incident: entry.incident,
        glass_incident: entry.glass_incident,
        bin_full: entry.bin_full,
        glass_status: entry.glass_status ?? null,
    }
}

/**
 * Режим «только датчики»: оставляет остановки с контроллером и считает их
 * статус только по датчикам, без камер. `sensors_only` попадает в свойства
 * точек на карте, чтобы попап не писал о камерах.
 */
export function toSensorsOnlyStops(geoJSON: BusStopsGeoJSON): BusStopsGeoJSON {
    return {
        ...geoJSON,
        features: geoJSON.features
            .filter(feature => feature.properties.sensor_data?.has_controller === true)
            .map(feature => {
                const sd = feature.properties.sensor_data!
                const status = sd.activity_status === 'outside' || sd.activity_status === 'waiting' ? sd.activity_status : sd.activity_status === 'unknown' || sd.sensors_history_known === false ? 'unknown' : sd.sensors_online ? 'active' : 'inactive'
                return {
                    ...feature,
                    properties: {
                        ...feature.properties,
                        sensor_data: {
                            ...sd,
                            activity_status: status,
                            cameras_online: false,
                            cameras_history_known: undefined,
                            online_camera_count: 0,
                            total_camera_count: 0,
                            is_online: status === 'active',
                            is_partly_equipped: false,
                            // Урну видят камеры: в режиме «только датчики» инцидент — только стекло.
                            incident: sd.glass_incident ?? false,
                            bin_full: false,
                            sensors_only: true,
                        },
                    },
                }
            }),
    }
}

/** Как часто карта и панель «Остановки и камеры» перечитывают статусы оборудования. */
export const STOP_STATUS_REFRESH_MS = 60_000

/**
 * Fetch bus stops GeoJSON from the cached API route and merge in the live
 * activity status computed from `stop_sensor_states` / `bus_stops.controller_status`
 * and the cameras bound to each stop. No mock data is injected.
 */
export async function fetchBusStopsGeoJSON(force = false): Promise<BusStopsGeoJSON> {
    try {
        const [geoJSON, activity] = await Promise.all([
            sessionRequest('stop-geometry',60_000,async () => {
                const res=await fetch('/api/bus-stops')
                if(!res.ok)throw new Error(`Failed to fetch bus stops: ${res.status}`)
                return res.json() as Promise<BusStopsGeoJSON>
            }),
            fetchStopActivity(force),
        ])

        const outside = new Set(activity.outside)
        const unequipped = new Set(activity.unequipped)
        return {
            ...geoJSON,
            features: geoJSON.features.map((feature) => ({
                ...feature,
                properties: {
                    ...feature.properties,
                    sensor_data: unequipped.has(feature.properties.id) ? { ...UNKNOWN_SENSOR_DATA, activity_status: 'inactive' as const } : toSensorData(activity.stops[String(feature.properties.id)], feature.properties.sensor_data, outside.has(feature.properties.id)),
                },
            })),
        }
    } catch (error) {
        console.error('Error fetching bus stops GeoJSON:', error)
        return { type: 'FeatureCollection', features: [] }
    }
}

export function fetchStopDirectory(): Promise<BusStopsGeoJSON> {
    return sessionRequest('stop-geometry', 60_000, async () => {
        const response = await fetch('/api/bus-stops')
        if (!response.ok) throw new Error('Не удалось загрузить остановки')
        return response.json() as Promise<BusStopsGeoJSON>
    })
}
