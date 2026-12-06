import type { EquipmentType } from "@/lib/api/equipment"

interface MapLinkDevice {
    equipment_type: EquipmentType
    equipment_id: number
    bus_stop_id: number | null
    location_id: string | null
}

interface MapLinkStop {
    id: number
    short_name: string | null
}

function normalizeLocationCode(value: string | null | undefined): string | null {
    const trimmed = value?.trim()
    if (!trimmed) return null
    return trimmed.match(/\d+[-–]\d+/)?.[0]?.replace("–", "-") ?? trimmed
}

export function findStopIdByLocation(locationId: string | null | undefined, stops: MapLinkStop[]): number | undefined {
    const target = normalizeLocationCode(locationId)
    if (!target) return undefined
    return stops.find(stop => stop.short_name === locationId || normalizeLocationCode(stop.short_name) === target)?.id
}

/**
 * Ссылка на карту с открытой карточкой остановки. У устройства без известной
 * остановки ссылки нет: открывать на карте нечего.
 */
export function equipmentMapHref(
    item: MapLinkDevice,
    state: { bus_stop_id: number | null; location_id: string | null } | undefined,
    stops: MapLinkStop[],
) {
    const locationId = item.location_id ?? state?.location_id
    const stopId = item.bus_stop_id
        ?? state?.bus_stop_id
        ?? (item.equipment_type === "controller" ? item.equipment_id : null)
        ?? findStopIdByLocation(locationId, stops)
    if (stopId === null || stopId === undefined) return null

    return item.equipment_type === "camera"
        ? `/?stop=${stopId}&tab=cameras&camera=${item.equipment_id}`
        : `/?stop=${stopId}&tab=sensors`
}

export function alertStopMapHref(
    options: {
        cameraIndex: number | null | undefined
        placeKey?: string | null
        locationId?: string | null
        explicitStopId?: number | null
    },
    stops: MapLinkStop[],
): string | null {
    const fromPlace = options.placeKey?.startsWith("stop:")
        ? positiveInteger(options.placeKey.slice(5))
        : undefined
    const fromExplicit = options.explicitStopId != null && Number.isInteger(options.explicitStopId) && options.explicitStopId > 0
        ? options.explicitStopId
        : undefined
    const stopId = fromPlace ?? findStopIdByLocation(options.locationId, stops) ?? fromExplicit
    if (stopId === undefined) return null

    const cam = options.cameraIndex
    return cam != null && Number.isInteger(cam) && cam > 0
        ? `/?stop=${stopId}&tab=cameras&camera=${cam}`
        : `/?stop=${stopId}&tab=cameras`
}

export function controllerAlertStopMapHref(busStopId: number | null | undefined): string | null {
    return busStopId != null && Number.isInteger(busStopId) && busStopId > 0
        ? `/?stop=${busStopId}&tab=sensors`
        : null
}

export interface StopMapLink {
    stopId: number
    tab: "cameras" | "sensors"
    cameraIndex?: number
}

function positiveInteger(value: string | null) {
    const parsed = Number(value)
    return value && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}

export function parseStopMapLink(params: { get(name: string): string | null }): StopMapLink | null {
    const stopId = positiveInteger(params.get("stop"))
    if (stopId === undefined) return null
    return {
        stopId,
        tab: params.get("tab") === "sensors" ? "sensors" : "cameras",
        cameraIndex: positiveInteger(params.get("camera")),
    }
}
