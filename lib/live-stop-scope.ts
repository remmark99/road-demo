import {createHash} from 'node:crypto'
import {validateLicense, canonicalJson} from '@/lib/license'
import {createNotificationAdminClient} from '@/lib/notifications/admin'

/** null is unrestricted only for a verified pre-scope credential on an unscoped DB. */
export async function liveStopIds(): Promise<Set<number> | null> {
    const payload = validateLicense()
    const {data, error} = await createNotificationAdminClient().rpc('stop_scope_digest')
    if (error) throw new Error('Stop policy unavailable')
    if (!payload.modules.includes('stops')) throw new Error('Stop module not licensed')
    if (!payload.stop_scope && data === null) return null
    if (!payload.stop_scope || data !== createHash('sha256').update(canonicalJson(payload)).digest('hex')) {
        throw new Error('Stop policy mismatch')
    }
    return new Set(payload.stop_scope.licensed_stop_ids)
}

export function filterLiveStops<T>(stops: Record<string,T>, ids: Set<number> | null) {
    return ids === null ? stops : Object.fromEntries(Object.entries(stops).filter(([id]) => ids.has(Number(id))))
}
