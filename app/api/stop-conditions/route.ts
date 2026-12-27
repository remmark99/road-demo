import {filterLiveStops, liveStopIds} from '@/lib/live-stop-scope'
import { NextRequest, NextResponse } from 'next/server'
import { requireModuleAccess } from '@/lib/module-access'
import { getStopConditionsCached, parseConditionWindow } from '@/lib/stop-conditions-data'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
    const access = await requireModuleAccess('stops', 'profile-or-admin')
    if (!access.allowed) return access.response
    const db = access.db
    const now = Date.now()
    let window: ReturnType<typeof parseConditionWindow>
    try { window = parseConditionWindow(request.nextUrl.searchParams, now) }
    catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 400 }) }

    try {
        const payload = await getStopConditionsCached(db, window.start, window.end, window.liveEnd)
        const stops = window.liveEnd >= now ? filterLiveStops(payload.stops, await liveStopIds(access.license)) : payload.stops
        return NextResponse.json({...payload, stops}, { headers: { 'Cache-Control': 'private, no-store' } })
    } catch (e) {
        console.error('Stop conditions failed:', e instanceof Error ? e.message : 'unknown error')
        return NextResponse.json({ error: 'Состояние остановок временно недоступно' }, { status: 503 })
    }
}
