import {createHash} from 'node:crypto'
import {validateLicense, canonicalJson} from '@/lib/license'
import {createNotificationAdminClient} from '@/lib/notifications/admin'

export type ActivationSnapshot = {
    license_id:string; digest:string; revision:number; active_stop_ids:number[]
    draining:boolean; pending_stop_id:number|null
}
const stopId = (id:unknown) => typeof id==='number' && Number.isInteger(id) && id>0 && id<=2147483647
export async function quotaSnapshot(payload:ReturnType<typeof validateLicense>, leaseMs=10_000):Promise<ActivationSnapshot> {
    const limit=payload.max_active_stops
    if (limit === undefined || !payload.modules.includes('stops')) throw Error('No signed quota')
    const start=performance.now()
    const {data,error}=await createNotificationAdminClient().rpc('stop_activation_snapshot')
    if (performance.now()-start>=Math.min(leaseMs,10_000)) throw Error('Snapshot lease expired')
    if (error || !data || data.license_id!==payload.license_id || data.digest!==createHash('sha256').update(canonicalJson(payload)).digest('hex') ||
        !Number.isSafeInteger(data.revision) || data.revision<1 || !Array.isArray(data.active_stop_ids) ||
        data.active_stop_ids.length>limit || !data.active_stop_ids.every(stopId) ||
        new Set(data.active_stop_ids).size!==data.active_stop_ids.length || typeof data.draining!=='boolean' ||
        !(data.pending_stop_id===null || (data.draining && stopId(data.pending_stop_id) && !data.active_stop_ids.includes(data.pending_stop_id)))) {
        throw Error('Invalid stop activation snapshot')
    }
    return data
}

export async function liveStopIds(license = validateLicense()): Promise<Set<number>> {
    return new Set((await quotaSnapshot(license)).active_stop_ids)
}

export function filterLiveStops<T>(stops: Record<string,T>, ids: Set<number>) {
    return Object.fromEntries(Object.entries(stops).filter(([id]) => ids.has(Number(id))))
}
