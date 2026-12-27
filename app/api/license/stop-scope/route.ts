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
        const invalid=()=>reply({error:'Неверный запрос'},400)
        if (!body || typeof body!=='object' || Array.isArray(body) ||
            !Number.isSafeInteger(body.revision) || body.revision<1) return invalid()
        const batch='remove_ids' in body || 'add_ids' in body
        const keys=batch?['digest','revision','remove_ids','add_ids']:['digest','revision','remove_id','add_id']
        if (Object.keys(body).some(k=>!keys.includes(k))) return invalid()
        const id=(v:unknown)=>typeof v==='number' && Number.isInteger(v) && v>0 && v<=2147483647
        if (batch) {
            const {remove_ids,add_ids}=body
            if (!Array.isArray(remove_ids) || !Array.isArray(add_ids) || remove_ids.length>payload.max_active_stops || add_ids.length>payload.max_active_stops || !remove_ids.every(id) || !add_ids.every(id)) return invalid()
            const size=remove_ids.length+add_ids.length
            if (!size || new Set([...remove_ids,...add_ids]).size!==size) return invalid()
        } else if ((body.add_id!==null && !id(body.add_id)) || (body.remove_id!==null && !id(body.remove_id)) || body.add_id===body.remove_id) {
            return invalid()
        }
        const digest=createHash('sha256').update(canonicalJson(payload)).digest('hex')
        if (body.digest!==digest) return reply({error:'Лицензия изменилась'},409)
        const result = await createNotificationAdminClient().rpc('change_stop_activation_audited', {
            expected_digest: digest, expected_revision: body.revision,
            remove_ids: batch ? body.remove_ids : body.remove_id === null ? [] : [body.remove_id],
            add_ids: batch ? body.add_ids : body.add_id === null ? [] : [body.add_id],
            actor_id: access.user.id, actor_email: access.user.email ?? null,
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
