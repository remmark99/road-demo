import type { StopActivationState } from '@/lib/api/stop-activation'
import {quotaSnapshot} from '@/lib/live-stop-scope'
import {createHash} from 'node:crypto'
import {NextResponse} from 'next/server'
import { requireModuleAccess } from '@/lib/module-access'
import {createNotificationAdminClient} from '@/lib/notifications/admin'
import {canonicalJson} from '@/lib/license'

export const dynamic = 'force-dynamic'
const reply = (data: unknown, status = 200) => NextResponse.json(data, {status, headers:{'Cache-Control':'private, no-store'}})

export async function PUT(request:Request) {
    try {
        const access = await requireModuleAccess('stops', 'admin')
        if (!access.allowed) return access.response
        const payload = access.license
        if (payload.max_active_stops === undefined) return reply({error:'Нет квоты'},403)
        const body=await request.json().catch(()=>null)
        const id=(v:unknown)=>v===null || (typeof v==='number' && Number.isInteger(v) && v>0 && v<=2147483647)
        if (!body || Object.keys(body).some(k=>!['digest','revision','remove_id','add_id'].includes(k)) ||
            !id(body.add_id) || !id(body.remove_id) || body.add_id===body.remove_id ||
            !Number.isSafeInteger(body.revision) || body.revision<1) return reply({error:'Неверный запрос'},400)
        const digest=createHash('sha256').update(canonicalJson(payload)).digest('hex')
        if (body.digest!==digest) return reply({error:'Лицензия изменилась'},409)
        const result=await createNotificationAdminClient().rpc('change_stop_activation_audited',{
            actor_id:access.user.id,actor_email:access.user.email ?? null,
            expected_digest:digest,expected_revision:body.revision,remove_id:body.remove_id,add_id:body.add_id,
        })
        if (result.error) return reply({error:'Изменение не применено. Проверьте квоту, ID и текущий состав.'},result.error.code==='P0001'?409:503)
        return reply({ok:true})
    } catch {return reply({error:'Квота недоступна'},503)}
}

export async function GET(request: Request) {
    try {
        const stop = new URL(request.url).searchParams.get('stop')
        const access = await requireModuleAccess('stops', stop === null ? 'admin' : 'profile-or-admin')
        if (!access.allowed) return access.response
        if (stop !== null && (!/^[1-9]\d*$/.test(stop) || !Number.isSafeInteger(Number(stop)))) return reply({error:'Неверный ID остановки'},400)
        const payload = access.license
        if (payload.max_active_stops === undefined) return reply({state:'unavailable'},503)
        const activation=await quotaSnapshot(payload)
        return stop===null ? reply({state:'scoped',enforced:true,max_active_stops:payload.max_active_stops,activation} satisfies StopActivationState) :
            reply({state:'scoped',enforced:true,outside:!activation.active_stop_ids.includes(Number(stop))})
    } catch { return reply({state:'unavailable'},503) }
}
