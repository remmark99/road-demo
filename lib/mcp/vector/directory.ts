import type { SupabaseClient } from '@supabase/supabase-js'
import { ToolInputError } from './args'

/** Справочник остановок, камер и их статусов — общий для всех инструментов одного вызова. */

export interface DirectoryStop {
    id: number
    name: string | null
    short_name: string | null
    description: string | null
    address: string | null
    district_id: number | null
    ip_address: string | null
    has_controller: boolean | null
}

export interface DirectoryCamera { camera_index: number; bus_stop_id: number | null; name: string | null }

export interface EquipmentStateRow {
    equipment_type: 'camera' | 'controller'
    equipment_id: number
    bus_stop_id: number | null
    location_id: string | null
    status: 'online' | 'offline' | 'unknown'
    status_since: string | null
}

export interface Directory {
    stops: DirectoryStop[]
    stopById: Map<number, DirectoryStop>
    districtById: Map<number, string>
    cameras: DirectoryCamera[]
    states: EquipmentStateRow[]
    /** Камеры остановки (индекс для O(1) доступа без повторного filter по всему списку). */
    camerasByStop: Map<number, DirectoryCamera[]>
    /** Состояния камер и контроллера остановки (индекс для O(1) доступа). */
    statesByStop: Map<number, EquipmentStateRow[]>
    /** camera_index из событий → остановка */
    stopByCamera: Map<number, number>
    /** location_id пайплайна (направление) → остановка */
    stopByLocation: Map<string, number>
}

const DIRECTORY_TTL_MS = 20_000
const directoryCache = new Map<string, { expiresAt: number; promise: Promise<Directory> }>()

const PAGE = 1000

export async function readAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>, limit = 50_000): Promise<T[]> {
    const rows: T[] = []
    for (let offset = 0; offset < limit; offset += PAGE) {
        const result = await page(offset, offset + PAGE - 1)
        if (result.error) throw new Error('Не удалось прочитать данные')
        const batch = (result.data ?? []) as T[]
        rows.push(...batch)
        if (batch.length < PAGE) return rows
    }
    throw new ToolInputError('Слишком много данных: сузьте период или фильтр')
}

export async function loadDirectory(db: SupabaseClient): Promise<Directory> {
    const [rawStops, hiddenRows, districts, cameras, states] = await Promise.all([
        readAll<DirectoryStop>((a, b) => db.from('bus_stops')
            .select('id,name,short_name,description,address,district_id,ip_address,has_controller').order('id').range(a, b)),
        db.from('bus_stop_merge').select('bus_stop_id').not('map_hidden_reason', 'is', null).limit(10000)
            .then(r => r.error ? [] : (r.data ?? []) as { bus_stop_id: number }[]),
        readAll<{ id: number; name: string }>((a, b) => db.from('districts').select('id,name').order('id').range(a, b)),
        readAll<DirectoryCamera>((a, b) => db.from('cameras').select('camera_index,bus_stop_id,name').eq('module', 'stops').order('camera_index').range(a, b)),
        readAll<EquipmentStateRow>((a, b) => db.from('equipment_state')
            .select('equipment_type,equipment_id,bus_stop_id,location_id,status,status_since').order('equipment_type').order('equipment_id').range(a, b)),
    ])
    const hiddenIds = new Set(hiddenRows.map(r => r.bus_stop_id))
    const stops = hiddenIds.size > 0 ? rawStops.filter(s => !hiddenIds.has(s.id)) : rawStops
    const stopByCamera = new Map<number, number>()
    const camerasByStop = new Map<number, DirectoryCamera[]>()
    for (const camera of cameras) {
        if (camera.bus_stop_id === null) continue
        stopByCamera.set(camera.camera_index, camera.bus_stop_id)
        const list = camerasByStop.get(camera.bus_stop_id) ?? []
        list.push(camera)
        camerasByStop.set(camera.bus_stop_id, list)
    }
    const stopByLocation = new Map<string, number>()
    const statesByStop = new Map<number, EquipmentStateRow[]>()
    for (const state of states) {
        if (state.location_id && state.bus_stop_id !== null) stopByLocation.set(state.location_id, state.bus_stop_id)
        const stopId = state.bus_stop_id ?? (state.equipment_type === 'controller' ? state.equipment_id : null)
        if (stopId !== null) {
            const list = statesByStop.get(stopId) ?? []
            list.push(state)
            statesByStop.set(stopId, list)
        }
    }
    return {
        stops,
        stopById: new Map(stops.map(stop => [stop.id, stop])),
        districtById: new Map(districts.map(d => [d.id, d.name])),
        cameras,
        states,
        camerasByStop,
        statesByStop,
        stopByCamera,
        stopByLocation,
    }
}

/** Быстрое чтение справочника с коротким TTL-кэшем по ключу вызывающего (RLS не смешивается). */
export function loadDirectoryCached(db: SupabaseClient, cacheKey?: string): Promise<Directory> {
    if (!cacheKey) return loadDirectory(db)
    const now = Date.now()
    const hit = directoryCache.get(cacheKey)
    if (hit && hit.expiresAt > now) return hit.promise
    const promise = loadDirectory(db)
    promise.catch(() => {
        if (directoryCache.get(cacheKey)?.promise === promise) directoryCache.delete(cacheKey)
    })
    // Ограничиваем размер кэша, чтобы не росла память при большом числе пользователей.
    if (directoryCache.size > 64) {
        for (const [key, entry] of directoryCache) if (entry.expiresAt <= now) directoryCache.delete(key)
        if (directoryCache.size > 64) directoryCache.clear()
    }
    directoryCache.set(cacheKey, { expiresAt: now + DIRECTORY_TTL_MS, promise })
    return promise
}

/** «Никольский (в центр) · пр. Мира, 31» — так остановку узнают люди. */
export function stopLabel(stop: DirectoryStop | undefined, fallbackId?: number | null): string {
    if (!stop) return fallbackId ? `Остановка №${fallbackId}` : 'Остановка не определена'
    const name = stop.name?.trim() || stop.address?.trim() || `Остановка №${stop.id}`
    const direction = stop.description?.trim()
    return direction && direction !== name ? `${name} (${direction})` : name
}

export function stopSummary(directory: Directory, stop: DirectoryStop) {
    const cameras = directory.camerasByStop.get(stop.id) ?? []
    const states = directory.statesByStop.get(stop.id) ?? []
    // Монитор ведёт камеры по индексу VMS: в справочнике камера 10131 — это 131.
    const cameraStates = states.filter(s => s.equipment_type === 'camera')
    const controller = states.find(s => s.equipment_type === 'controller')
    return {
        id: stop.id,
        name: stopLabel(stop),
        number: stop.short_name,
        address: stop.address,
        district: stop.district_id !== null ? directory.districtById.get(stop.district_id) ?? null : null,
        cameras: cameras.length,
        cameras_online: cameraStates.filter(s => s.status === 'online').length,
        sensors: Boolean(stop.has_controller || stop.ip_address),
        sensors_status: controller ? controller.status : null,
    }
}

function normalize(text: string) {
    return text.toLowerCase().replace(/ё/g, 'е').replace(/[«»"']/g, '').replace(/\s+/g, ' ').trim()
}

export function searchStops(directory: Directory, query: string): DirectoryStop[] {
    const words = normalize(query).split(' ').filter(Boolean)
    return directory.stops.filter(stop => {
        const haystack = normalize([stop.name, stop.description, stop.address, stop.short_name, stop.id,
            stop.district_id !== null ? directory.districtById.get(stop.district_id) : ''].filter(Boolean).join(' '))
        return words.every(word => haystack.includes(word))
    })
}

/**
 * Остановка по id, номеру или названию. Если название подходит к нескольким —
 * ошибка со списком кандидатов: модель выберет id и спросит ещё раз.
 */
export function resolveStop(directory: Directory, value: unknown): DirectoryStop {
    if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value.trim()))) {
        const stop = directory.stopById.get(Number(value))
        if (stop) return stop
    }
    if (typeof value !== 'string' || !value.trim()) throw new ToolInputError('Нужен параметр stop: id или название остановки')
    const byNumber = directory.stops.filter(s => s.short_name?.trim() === value.trim())
    const found = byNumber.length ? byNumber : searchStops(directory, value)
    if (found.length === 1) return found[0]
    if (!found.length) throw new ToolInputError(`Остановка «${value}» не найдена. Используйте find_stops.`)
    const options = found.slice(0, 10).map(s => `${s.id} — ${stopLabel(s)}${s.address ? `, ${s.address}` : ''}`).join('; ')
    throw new ToolInputError(`Под «${value}» подходит ${found.length} остановок, укажите id: ${options}`)
}
