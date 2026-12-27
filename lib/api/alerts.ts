import { sessionRequest, rangeRequestKey } from '../request-cache'
import { supabase } from '../supabase'
import type { Alert } from '../types'
import {
    STOP_SAFETY_ALERT_TYPES,
    isStopSafetyAlertType,
    type StopSafetyAlertType,
} from "@/lib/stop-analytics-config"
export {
    RUSSIAN_ALERT_MESSAGES,
    getRussianAlertMessage,
    isTrashOverflowAlertType,
} from "@/lib/notifications/alert-messages"

export interface FetchAlertsOptions {
    moduleName?: string
    throwOnError?: boolean
    countExact?: boolean
    fromInclusive?: string
    toExclusive?: string
    types?: string[]        // filter by alert_type
    cameraIndexes?: number[] // filter by camera_index
    limit?: number          // default 25
    offset?: number         // for pagination
}

export interface FetchStopSafetyAlertsOptions {
    from?: Date
    to?: Date
    types?: readonly StopSafetyAlertType[]
    limit?: number
}

export interface AlertsResult {
    alerts: Alert[]
    total: number
    hasMore: boolean
}

export type LyingPersonEpisodeStatus = 'open' | 'closed'

export interface LyingPersonEpisode {
    id: string
    alert_id: string
    camera_id: string
    camera_index: number
    location_id: string | null
    status: LyingPersonEpisodeStatus
    started_at: string
    last_seen_at: string
    ended_at: string | null
    observation_count: number
    canonical_subject: Record<string, unknown>
    canonical_bbox: Record<string, unknown>
    first_image_url: string | null
    latest_image_url: string | null
    // Кадр камеры в момент закрытия эпизода: человека там уже нет. Пусто у
    // эпизодов, закрытых до появления поля, и если камеры не было в потоке.
    closed_image_url: string | null
    closed_image_at: string | null
    created_at: string
    updated_at: string
}

export interface StopSafetyAlertMetadata {
    image_url?: string
    location_id?: string
    local_path?: string
    person_bbox?: number[]
    lying_duration_seconds?: number
    pose_info?: {
        torso_angle?: number
        leg_angle?: number
        torso_length?: number
        shoulder_width?: number
        [key: string]: unknown
    }
    [key: string]: unknown
}

export interface StopSafetyAlert {
    id: string
    module_name: string
    alert_type: StopSafetyAlertType
    severity: number | null
    message: string
    metadata: StopSafetyAlertMetadata | null
    timestamp: string
    source_video: string | null
    clip_path: string | null
    camera_index: number | null
}

export type LyingPersonAlertMetadata = StopSafetyAlertMetadata
type StopSafetyAlertRow = Omit<StopSafetyAlert, "alert_type"> & { alert_type: string }
export type LyingPersonAlert = StopSafetyAlert

export function fetchAlerts(options: FetchAlertsOptions = {}): Promise<AlertsResult> {
    return sessionRequest(`alerts:${JSON.stringify(options)}`, 15_000, () => loadfetchAlerts(options))
}
async function loadfetchAlerts(options: FetchAlertsOptions): Promise<AlertsResult> {
    const { types, moduleName, cameraIndexes, fromInclusive, toExclusive, limit = 25, offset = 0 } = options

    let query = supabase
        .from('alerts_with_bin_episodes')
        .select('*', options.countExact === false ? {} : { count: 'exact' })
        .order('bin_episode_active', { ascending: false })
        .order('timestamp', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + limit - (options.countExact === false ? 0 : 1))

    if (fromInclusive) query = query.gte('timestamp', fromInclusive)
    if (toExclusive) query = query.lt('timestamp', toExclusive)
    if (moduleName) query = query.eq('module_name', moduleName)
    if (cameraIndexes?.length === 0) return { alerts: [], total: 0, hasMore: false }

    // Apply type filter
    if (types && types.length > 0) {
        query = query.in('alert_type', types)
    }

    // Apply camera filter
    if (cameraIndexes && cameraIndexes.length > 0) {
        const indexes = cameraIndexes.filter(index => Number.isSafeInteger(index) && index >= 0)
        if (!indexes.length) return { alerts: [], total: 0, hasMore: false }
        const stopAliases = indexes.filter(index => index >= 10000).map(index => index - 10000)
        query = stopAliases.length
            ? query.or(`camera_index.in.(${indexes.join(',')}),and(module_name.eq.stops,camera_index.in.(${stopAliases.join(',')}))`)
            : query.in('camera_index', indexes)
    }

    const { data, error, count } = await query

    if (error) {
        if (options.throwOnError) throw error
        console.error('Error fetching alerts:', error)
        return { alerts: [], total: 0, hasMore: false }
    }

    return {
        alerts: (data || []).slice(0, limit),
        total: options.countExact === false ? offset + (data?.length || 0) : count || 0,
        hasMore: options.countExact === false ? (data?.length || 0) > limit : (offset + limit) < (count || 0)
    }
}

export async function fetchLyingPersonEpisodes(
    ids: readonly string[]
): Promise<LyingPersonEpisode[]> {
    const uniqueIds = Array.from(
        new Set(ids.map((id) => id.trim()).filter(Boolean))
    )

    if (uniqueIds.length === 0) {
        return []
    }

    const { data, error } = await supabase
        .from('lying_person_episodes')
        .select('id,alert_id,camera_id,camera_index,location_id,status,started_at,last_seen_at,ended_at,observation_count,canonical_subject,canonical_bbox,first_image_url,latest_image_url,closed_image_url,closed_image_at,created_at,updated_at')
        .in('id', uniqueIds)

    if (error) {
        console.error('Error fetching lying person episodes:', error)
        return []
    }

    return (data || []) as LyingPersonEpisode[]
}

export async function fetchAlertsByCamera(
    cameraIndex: number,
    limit: number = 5
): Promise<Alert[]> {
    const { alerts } = await fetchAlerts({ cameraIndexes: [cameraIndex], limit })
    return alerts
}

export async function fetchAlertTypes(): Promise<string[]> {
    const { data, error } = await supabase
        .from('alerts')
        .select('alert_type')
        .limit(100)

    if (error) {
        console.error('Error fetching alert types:', error)
        return []
    }

    // Get unique types
    const types = new Set(data?.map(a => a.alert_type) || [])
    return Array.from(types)
}

export function fetchStopSafetyAlerts(options: FetchStopSafetyAlertsOptions | number = {}): Promise<StopSafetyAlert[]> {
    const o = typeof options === 'number' ? { limit: options } : options
    return sessionRequest(`safety:${rangeRequestKey(o.from, o.to)}:${JSON.stringify([o.types, o.limit])}`, 15_000, () => loadStopSafetyAlerts(options))
}
async function loadStopSafetyAlerts(options: FetchStopSafetyAlertsOptions | number = {}): Promise<StopSafetyAlert[]> {
    const resolvedOptions: FetchStopSafetyAlertsOptions = typeof options === "number"
        ? { limit: options }
        : options
    const { from, to, types = STOP_SAFETY_ALERT_TYPES, limit } = resolvedOptions
    if (types.length === 0) return []
    const maxRows = limit ?? 50_000
    const rows: StopSafetyAlertRow[] = []
    // PostgREST caps individual responses. Read all pages before drawing empty periods.
    while (rows.length < maxRows) {
        const pageSize = Math.min(1000, maxRows - rows.length)
        let query = supabase.from('alerts')
            .select('id,module_name,alert_type,severity,message,metadata,timestamp,source_video,clip_path,camera_index')
            .eq('module_name', 'stops').in('alert_type', [...types])
            .order('timestamp', { ascending: false }).order('id', { ascending: false })
            .range(rows.length, rows.length + pageSize - 1)
        if (from) query = query.gte('timestamp', from.toISOString())
        if (to) query = query.lte('timestamp', to.toISOString())
        const { data, error } = await query
        if (error) throw new Error('Не удалось загрузить события. Попробуйте ещё раз.')
        const page = (data || []) as StopSafetyAlertRow[]
        rows.push(...page)
        if (page.length === 0) break
        if (limit === undefined && rows.length >= maxRows) throw new Error('Слишком много событий. Выберите более короткий период.')
    }
    return rows.filter((alert): alert is StopSafetyAlert => isStopSafetyAlertType(alert.alert_type))
}

export async function fetchLyingPersonAlerts(limit: number = 2000): Promise<LyingPersonAlert[]> {
    return fetchStopSafetyAlerts({
        limit,
        types: ["lying_person"],
    })
}

// Категории типов инцидентов
export type AlertCategory =
    | 'equipment'
    | 'cleaning'
    | 'repair'
    | 'shore_security'
    | 'shore_safety'
    | 'park_monitoring'
    | 'transport_monitoring'
    | 'memorials'
    | 'bus_stop_monitoring'
    | 'bus_stop_equipment'

export const ALERT_CATEGORIES: Record<AlertCategory, {
    label: string
    types: string[]
    equipment?: boolean
    shortcut?: { category: AlertCategory; label: string }
}> = {
    equipment: {
        label: 'Спецтехника',
        shortcut: { category: 'repair', label: 'Ремонтная техника' },
        types: ['snowplow']
    },
    repair: {
        label: 'Ремонт',
        types: ['open_manhole', 'tilted_sign', 'dirty_sign', 'broken_light', 'worn_marking', 'pothole']
    },
    cleaning: {
        label: 'Уборка',
        types: ['snow_slush', 'snow_windrow', 'snow_pile', 'puddle', 'dirt']
    },
    shore_security: {
        label: 'Охрана периметра',
        types: ['line_cross', 'person_detect', 'vehicle_detect']
    },
    shore_safety: {
        label: 'Безопасность людей',
        types: ['restricted_zone', 'unaccompanied_child', 'water_fall', 'fire_detect']
    },
    park_monitoring: {
        label: 'Безопасный парк',
        types: [
            'park_left_item',
            'park_person_down',
            'park_fight',
            'park_fire',
            'park_trash_overflow',
            'park_camera_obstruction',
            'park_light_off',
            'park_vehicle_detect',
            'park_dirty_road'
        ]
    },
    transport_monitoring: {
        label: 'Контроль транспорта',
        types: [
            'transport_route_deviation',
            'transport_wait_overrun',
            'transport_doors_not_opened'
        ]
    },
    memorials: {
        label: 'Мемориалы',
        types: ['memorial_intrusion', 'memorial_vandalism']
    },
    bus_stop_monitoring: {
        label: 'Остановочные пункты',
        types: [
            'smoking',
            'lying_person',
            'abandoned_object',
            'dogs_without_people',
            'bin_full',
            'vandalism',
            'open_door'
        ]
    },
    // Отключения камер (backend equipment-monitor). Отдельно от
    // bus_stop_monitoring: это не инциденты на остановке, и тепловая карта
    // остановок не должна их считать.
    bus_stop_equipment: {
        label: 'Оборудование остановок',
        equipment: true,
        types: ['camera_offline', 'camera_online']
    }
}

// Alert type metadata for UI
export const ALERT_TYPE_CONFIG: Record<string, { label: string; icon: string; color: string; category: AlertCategory }> = {
    // Спецтехника
    snowplow: {
        label: 'Спецтехника',
        icon: 'truck',
        color: 'text-blue-400 bg-blue-500/20 border-blue-500/30',
        category: 'equipment'
    },
    // Уборка
    snow_slush: {
        label: 'Снежная каша',
        icon: 'snowflake',
        color: 'text-cyan-400 bg-cyan-500/20 border-cyan-500/30',
        category: 'cleaning'
    },
    canny: {
        label: 'Заснеженность',
        icon: 'snowflake',
        color: 'text-cyan-400 bg-cyan-500/20 border-cyan-500/30',
        category: 'cleaning'
    },
    snow_windrow: {
        label: 'Снежный вал',
        icon: 'mountain',
        color: 'text-slate-400 bg-slate-500/20 border-slate-500/30',
        category: 'cleaning'
    },
    snow_pile: {
        label: 'Снежная гора',
        icon: 'mountain-snow',
        color: 'text-white bg-white/10 border-white/20',
        category: 'cleaning'
    },
    puddle: {
        label: 'Подтопление дороги',
        icon: 'droplets',
        color: 'text-indigo-400 bg-indigo-500/20 border-indigo-500/30',
        category: 'cleaning'
    },
    dirt: {
        label: 'Грязь на дороге',
        icon: 'cloud',
        color: 'text-amber-600 bg-amber-600/20 border-amber-600/30',
        category: 'cleaning'
    },
    // Ремонт
    open_manhole: {
        label: 'Открытый люк',
        icon: 'circle-dot',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'repair'
    },
    tilted_sign: {
        label: 'Покосившийся знак',
        icon: 'signpost',
        color: 'text-orange-400 bg-orange-500/20 border-orange-500/30',
        category: 'repair'
    },
    dirty_sign: {
        label: 'Загрязнённый знак',
        icon: 'signpost',
        color: 'text-yellow-400 bg-yellow-500/20 border-yellow-500/30',
        category: 'repair'
    },
    broken_light: {
        label: 'Неработающее освещение',
        icon: 'lightbulb-off',
        color: 'text-gray-400 bg-gray-500/20 border-gray-500/30',
        category: 'repair'
    },
    worn_marking: {
        label: 'Стёртая разметка',
        icon: 'minus',
        color: 'text-zinc-400 bg-zinc-500/20 border-zinc-500/30',
        category: 'repair'
    },
    pothole: {
        label: 'Ямы',
        icon: 'triangle-alert',
        color: 'text-amber-400 bg-amber-500/20 border-amber-500/30',
        category: 'repair'
    },
    camera_obstruction: {
        label: 'Загрязнение камеры',
        icon: 'camera-off',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'equipment'
    },
    // Охрана периметра (Безопасный берег)
    line_cross: {
        label: 'Пересечение линии',
        icon: 'footprints',
        color: 'text-amber-500 bg-amber-500/20 border-amber-500/30',
        category: 'shore_security'
    },
    person_detect: {
        label: 'Проход человека',
        icon: 'user',
        color: 'text-orange-500 bg-orange-500/20 border-orange-500/30',
        category: 'shore_security'
    },
    vehicle_detect: {
        label: 'Проезд автомобиля',
        icon: 'car',
        color: 'text-rose-500 bg-rose-500/20 border-rose-500/30',
        category: 'shore_security'
    },
    // Безопасность людей (Безопасный берег)
    restricted_zone: {
        label: 'Запретная зона (Вода/Лед)',
        icon: 'shield-alert',
        color: 'text-red-500 bg-red-500/20 border-red-500/30',
        category: 'shore_safety'
    },
    unaccompanied_child: {
        label: 'Дети без сопровождения',
        icon: 'baby',
        color: 'text-purple-400 bg-purple-500/20 border-purple-500/30',
        category: 'shore_safety'
    },
    water_fall: {
        label: 'Падение в воду',
        icon: 'life-buoy',
        color: 'text-red-600 bg-red-600/20 border-red-600/30 font-bold',
        category: 'shore_safety'
    },
    fire_detect: {
        label: 'Детекция огня',
        icon: 'flame',
        color: 'text-orange-600 bg-orange-600/20 border-orange-600/30 font-bold',
        category: 'shore_safety'
    },
    // Безопасный парк
    park_left_item: {
        label: 'Оставленный предмет',
        icon: 'package-search',
        color: 'text-violet-400 bg-violet-500/20 border-violet-500/30',
        category: 'park_monitoring'
    },
    park_person_down: {
        label: 'Лежачий человек',
        icon: 'person-standing',
        color: 'text-orange-400 bg-orange-500/20 border-orange-500/30',
        category: 'park_monitoring'
    },
    park_fight: {
        label: 'Драка',
        icon: 'shield-alert',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'park_monitoring'
    },
    park_fire: {
        label: 'Возгорание',
        icon: 'flame',
        color: 'text-red-500 bg-red-500/20 border-red-500/30 font-bold',
        category: 'park_monitoring'
    },
    park_trash_overflow: {
        label: 'Переполненная урна',
        icon: 'trash-2',
        color: 'text-amber-400 bg-amber-500/20 border-amber-500/30',
        category: 'park_monitoring'
    },
    park_camera_obstruction: {
        label: 'Камера перекрыта',
        icon: 'camera-off',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'park_monitoring'
    },
    park_light_off: {
        label: 'Неработающее освещение',
        icon: 'lightbulb-off',
        color: 'text-zinc-400 bg-zinc-500/20 border-zinc-500/30',
        category: 'park_monitoring'
    },
    park_vehicle_detect: {
        label: 'Проезд автомобиля',
        icon: 'car',
        color: 'text-sky-400 bg-sky-500/20 border-sky-500/30',
        category: 'park_monitoring'
    },
    park_dirty_road: {
        label: 'Неубранная дорога',
        icon: 'cloud',
        color: 'text-amber-500 bg-amber-500/20 border-amber-500/30',
        category: 'park_monitoring'
    },
    // Контроль транспорта
    transport_route_deviation: {
        label: 'Отклонение от маршрута',
        icon: 'route',
        color: 'text-amber-400 bg-amber-500/20 border-amber-500/30',
        category: 'transport_monitoring'
    },
    transport_wait_overrun: {
        label: 'Превышение ожидания',
        icon: 'clock',
        color: 'text-blue-400 bg-blue-500/20 border-blue-500/30',
        category: 'transport_monitoring'
    },
    transport_doors_not_opened: {
        label: 'Неоткрытые двери',
        icon: 'door-closed',
        color: 'text-rose-400 bg-rose-500/20 border-rose-500/30',
        category: 'transport_monitoring'
    },
    memorial_intrusion: {
        label: 'Вход за периметр',
        icon: 'footprints',
        color: 'text-amber-400 bg-amber-500/20 border-amber-500/30',
        category: 'memorials'
    },
    memorial_vandalism: {
        label: 'Возможный вандализм на стеле',
        icon: 'spray-can',
        color: 'text-fuchsia-400 bg-fuchsia-500/20 border-fuchsia-500/30',
        category: 'memorials'
    },
    smoking: {
        label: 'Курение',
        icon: 'cigarette',
        color: 'text-orange-400 bg-orange-500/20 border-orange-500/30',
        category: 'bus_stop_monitoring'
    },
    lying_person: {
        label: 'Лежачий человек',
        icon: 'person-standing',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'bus_stop_monitoring'
    },
    abandoned_object: {
        label: 'Оставленные предметы',
        icon: 'package-search',
        color: 'text-violet-400 bg-violet-500/20 border-violet-500/30',
        category: 'bus_stop_monitoring'
    },
    dogs_without_people: {
        label: 'Бездомные собаки',
        icon: 'dog',
        color: 'text-amber-500 bg-amber-500/20 border-amber-500/30',
        category: 'bus_stop_monitoring'
    },
    bin_full: {
        label: 'Переполненная урна',
        icon: 'trash-2',
        color: 'text-lime-500 bg-lime-500/20 border-lime-500/30',
        category: 'bus_stop_monitoring'
    },
    // Изменение поверхности остановки по камере (сервис vandalism-alerts):
    // наклейка, надпись. Срабатывание датчика стекла — отдельный тип «incident».
    vandalism: {
        label: 'Вандализм',
        icon: 'spray-can',
        color: 'text-fuchsia-400 bg-fuchsia-500/20 border-fuchsia-500/30',
        category: 'bus_stop_monitoring'
    },
    open_door: {
        label: 'Открытая дверь',
        icon: 'door-open',
        color: 'text-rose-400 bg-rose-500/20 border-rose-500/30',
        category: 'bus_stop_monitoring'
    },
    camera_offline: {
        label: 'Камера не в сети',
        icon: 'camera-off',
        color: 'text-red-400 bg-red-500/20 border-red-500/30',
        category: 'bus_stop_equipment'
    },
    camera_online: {
        label: 'Камера снова в сети',
        icon: 'camera',
        color: 'text-emerald-400 bg-emerald-500/20 border-emerald-500/30',
        category: 'bus_stop_equipment'
    }
}

export const MODULE_MAP: Record<string, string> = {
    snowplow_detection: 'Состояние дорог',
    snow_detection: 'Состояние дорог',
    puddle_detection: 'Состояние дорог',
    pothole_detection: 'Состояние дорог',
    snow_pile_detection: 'Состояние дорог',
    camera_check: 'Состояние дорог',
    shore_security: 'Охрана периметра',
    shore_safety: 'Безопасность людей',
    park_monitoring: 'Безопасный парк',
    safe_park: 'Безопасный парк',
    transport_monitoring: 'Контроль транспорта',
    transport_control: 'Контроль транспорта',
    bus_stop_monitoring: 'Остановочные пункты',
    memorials: 'Мемориалы',
    stops: 'Остановочные пункты'
}
