import { supabase } from '../supabase'
import { ALERT_CATEGORIES } from './alerts'

export interface BusStopHeatmapEntry {
    busStopId: number
    alertCount: number
    byType: Record<string, number>
    maxSeverity: number
}

export interface BusStopHeatmapResult {
    entries: BusStopHeatmapEntry[]
    maxAlertCount: number
    totalAlerts: number
}

/** The map slider sets the exclusive upper bound for both heatmaps. */
function heatmapWindow(hoursBack: number, until = new Date()) {
    return {
        p_from: new Date(until.getTime() - hoursBack * 3_600_000).toISOString(),
        p_to: until.toISOString(),
    }
}

export async function fetchBusStopHeatmapData(
    hoursBack = 24,
    alertTypes?: string[],
    at?: Date,
    signal?: AbortSignal,
): Promise<BusStopHeatmapResult> {
    if (alertTypes?.length === 0) return { entries: [], totalAlerts: 0, maxAlertCount: 0 }
    const query = supabase.rpc('map_stop_alert_heatmap', {
        ...heatmapWindow(hoursBack, at),
        p_types: alertTypes ?? ALERT_CATEGORIES.bus_stop_monitoring.types,
    })
    const { data, error } = await (signal ? query.abortSignal(signal) : query)
    if (error) throw error

    const entries: BusStopHeatmapEntry[] = []
    let totalAlerts = 0, maxAlertCount = 0
    for (const row of data) {
        const alertCount = Number(row.alert_count)
        entries.push({ busStopId: Number(row.bus_stop_id), alertCount, byType: row.by_type, maxSeverity: Number(row.max_severity) })
        totalAlerts += alertCount
        maxAlertCount = Math.max(maxAlertCount, alertCount)
    }
    return { entries, maxAlertCount, totalAlerts }
}

export interface BusStopOccupancyHeatmapEntry {
    busStopId: number
    averagePeople: number
    peakPeople: number
    sampleCount: number
    firstObservedAt: string | null
    lastObservedAt: string | null
}

export interface BusStopOccupancyHeatmapResult {
    entries: BusStopOccupancyHeatmapEntry[]
    maxAveragePeople: number
    totalPeople: number
}

export async function fetchBusStopOccupancyHeatmapData(
    hoursBack = 24,
    at?: Date,
    signal?: AbortSignal,
): Promise<BusStopOccupancyHeatmapResult> {
    const bounds = heatmapWindow(hoursBack, at)
    const request = (name: string) => {
        const query = supabase.rpc(name, bounds)
        return signal ? query.abortSignal(signal) : query
    }
    let response = await request('map_stop_occupancy_heatmap_v2')
    // PostgREST could not resolve the endpoint in its schema cache. Other errors
    // (including missing SQL dependencies inside v2) must reach the caller.
    if (response.error?.code === 'PGRST202' && !signal?.aborted) {
        response = await request('map_stop_occupancy_heatmap')
    }
    const { data, error } = response
    if (error) throw error

    const entries: BusStopOccupancyHeatmapEntry[] = []
    let totalPeople = 0, maxAveragePeople = 0
    for (const row of data) {
        const averagePeople = Number(row.average_people)
        entries.push({
            busStopId: Number(row.bus_stop_id), averagePeople,
            peakPeople: Number(row.peak_people), sampleCount: Number(row.sample_count),
            firstObservedAt: row.first_observed_at ?? null, lastObservedAt: row.last_observed_at ?? null,
        })
        totalPeople += averagePeople
        maxAveragePeople = Math.max(maxAveragePeople, averagePeople)
    }
    return { entries, maxAveragePeople, totalPeople }
}
