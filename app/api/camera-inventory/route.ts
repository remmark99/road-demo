import {NextResponse} from 'next/server'
import {createClient} from '@/lib/supabase/server'
import {createNotificationAdminClient} from '@/lib/notifications/admin'
import {isStopSensorsOnly} from '@/lib/access-scope'
import {validateLicense} from '@/lib/license'
import {withDemoModules} from '@/lib/license-modules'
import {liveStopIds} from '@/lib/live-stop-scope'

export const dynamic = 'force-dynamic'
const reply = (body: unknown, status = 200) => NextResponse.json(body, {status,headers:{'Cache-Control':'private, no-store'}})

export async function GET(request: Request) {
    const db = await createClient()
    const {data:{user},error} = await db.auth.getUser()
    if (error || !user) return reply({error:'Требуется вход'},401)
    if (isStopSensorsOnly(user)) return reply({error:'Нет доступа к камерам'},403)
    const profile = await db.from('profiles').select('modules').eq('id',user.id).single()
    if (profile.error || !Array.isArray(profile.data?.modules)) return reply({error:'Нет доступа'},403)
    let licensed: string[]
    try { licensed = withDemoModules(validateLicense().modules, process.env.LICENSE_DEMO_MODULES).modules }
    catch { return reply({error:'Лицензия недоступна'},503) }
    const modules: string[] = profile.data.modules.filter((m:string) => licensed.includes(m))
    if (!modules.length) return reply([])
    const inventory = await db.from('cameras').select('id,camera_index,bus_stop_id,module,name,description,lat,lng,updated_at,fov_angle,fov_direction,fov_distance').in('module',modules).order('camera_index')
    if (inventory.error) return reply({error:'Инвентарь недоступен'},503)
    let ids: Set<number> | null
    try { ids = await liveStopIds() } catch { ids = new Set() } // no stop stream on errors/mismatch
    const allowed = (row: {module:string;bus_stop_id:number|null}) => row.module !== 'stops' || ids === null || (row.bus_stop_id !== null && ids.has(row.bus_stop_id))
    const analytics = new URL(request.url).searchParams.get('view') === 'analytics'
    const permitted = inventory.data.filter(allowed)
    const urls = new Map<number,{status:string|null;rtsp_url?:string|null;hls_url?:string|null}>()
    if (permitted.length) {
        const service = createNotificationAdminClient()
        for (let i=0; i<permitted.length; i+=100) {
            const batch = permitted.slice(i,i+100).map(row => row.id)
            const table = service.from('cameras')
            const lookup = analytics ? table.select('id,module,bus_stop_id,status') : table.select('id,module,bus_stop_id,status,rtsp_url,hls_url')
            const result = await lookup.in('module',modules).in('id',batch)
            if (result.error) return reply({error:'Потоки недоступны'},503)
            for (const row of result.data) if (allowed(row)) urls.set(row.id,row)
        }
    }
    return reply(inventory.data.map(row => {
        const stream = urls.get(row.id)
        return {...row, excluded:!stream, status:stream?.status ?? null, rtsp_url:stream?.rtsp_url ?? null,hls_url:stream?.hls_url ?? null}
    }))
}
