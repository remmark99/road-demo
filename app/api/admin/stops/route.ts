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

        const profile = await client.from('profiles').select('role').eq('id', user.id).maybeSingle()
        if (profile.error) throw profile.error
        if (profile.data?.role !== 'admin') return reply({ error: 'Нет доступа' }, 403)

        const active = await liveStopIds()
        const inventory = ['has_controller.eq.true', 'ip_address.not.is.null']
        if (active.size) inventory.push(`id.in.(${[...active].join(',')})`)
        const stops: StopDirectoryEntry[] = []
        let after: number | undefined
        for (;;) {
            let query = client.from('bus_stops').select('id,name,address,has_controller,ip_address')
                .or(inventory.join(',')).order('id', { ascending: true }).limit(1000)
            if (after !== undefined) query = query.gt('id', after)
            const { data, error } = await query
            if (error) throw error
            // PostgREST может вернуть меньше строк, чем запрошено. Конец списка — только пустая страница.
            if (data.length === 0) return reply({ stops })
            for (const { id, name, address, has_controller, ip_address } of data) {
                const equipped = has_controller === true || Boolean(ip_address?.trim())
                if (equipped || active.has(id)) stops.push({ id, name, address, equipped })
            }
            after = data[data.length - 1].id
        }
    } catch {
        return reply({ error: 'Не удалось загрузить остановки' }, 503)
    }
}
