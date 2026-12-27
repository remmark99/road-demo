import { isStopSensorsOnly } from '@/lib/access-scope'
import { createNotificationAdminClient } from '@/lib/notifications/admin'
import { liveStopIds } from '@/lib/live-stop-scope'
import type { StopDirectoryEntry } from '@/lib/api/stop-activation'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export const dynamic = 'force-dynamic'

const reply = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

export async function GET() {
    try {
        const client = await createClient()
        const { data: { user }, error } = await client.auth.getUser()
        if (error || !user) return reply({ error: 'Требуется вход' }, 401)

        if (isStopSensorsOnly(user)) return reply({ error: 'Нет доступа' }, 403)
        const profile = await client.from('profiles').select('role').eq('id', user.id).maybeSingle()
        if (profile.error) throw profile.error
        if (profile.data?.role !== 'admin') return reply({ error: 'Нет доступа' }, 403)

        const active = await liveStopIds()
        // Inactive cameras can be hidden by live-scope RLS. Read only their stop IDs.
        const cameraStops = new Set<number>()
        const admin = createNotificationAdminClient()
        let cursor: number | undefined
        for (;;) {
            let query = admin.from('cameras').select('camera_index,bus_stop_id')
                .eq('module', 'stops').order('camera_index').limit(1000)
            if (cursor !== undefined) query = query.gt('camera_index', cursor)
            const { data, error } = await query
            if (error || !data) throw error
            if (!data.length) break
            for (const row of data) if (row.bus_stop_id != null) cameraStops.add(row.bus_stop_id)
            const next = data[data.length - 1].camera_index
            if (!Number.isSafeInteger(next) || (cursor !== undefined && next <= cursor)) throw Error('Invalid inventory cursor')
            cursor = next
        }
        const stops: StopDirectoryEntry[] = []
        let after: number | undefined
        for (;;) {
            let query = client.from('bus_stops').select('id,name,address,has_controller,ip_address')
                .order('id', { ascending: true }).limit(1000)
            if (after !== undefined) query = query.gt('id', after)
            const { data, error } = await query
            if (error) throw error
            // PostgREST может вернуть меньше строк, чем запрошено. Конец списка — только пустая страница.
            if (data.length === 0) return reply({ stops })
            for (const { id, name, address, has_controller, ip_address } of data) {
                const equipped = cameraStops.has(id) || has_controller === true || Boolean(ip_address?.trim())
                if (equipped || active.has(id)) stops.push({ id, name, address, equipped })
            }
            const last = data[data.length - 1].id
            if (!Number.isSafeInteger(last) || (after !== undefined && last <= after)) throw Error('Invalid stop cursor')
            after = last
        }
    } catch {
        return reply({ error: 'Не удалось загрузить остановки' }, 503)
    }
}
