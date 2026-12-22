import type { StopActivationState } from '@/lib/api/stop-activation'
import {quotaSnapshot} from '@/lib/live-stop-scope'
import {createHash} from 'node:crypto'
import {NextResponse} from 'next/server'
import {createClient} from '@/lib/supabase/server'
import {createNotificationAdminClient} from '@/lib/notifications/admin'
import {validateLicense, canonicalJson} from '@/lib/license'

export const dynamic = 'force-dynamic'
const reply = (data: unknown, status = 200) => NextResponse.json(data, {status, headers:{'Cache-Control':'private, no-store'}})

export async function PUT(request:Request) {
    try {
        const client=await createClient()
        const {data:{user},error}=await client.auth.getUser()
        if (error || !user) return reply({error:'Требуется вход'},401)
        const profile=await client.from('profiles').select('role').eq('id',user.id).single()
        if (profile.error || profile.data?.role!=='admin') return reply({error:'Нет доступа'},403)
        const payload=validateLicense()
        if (payload.max_active_stops === undefined || !payload.modules.includes('stops')) return reply({error:'Нет квоты'},403)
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
            if (!Array.isArray(remove_ids) || !Array.isArray(add_ids) || !remove_ids.every(id) || !add_ids.every(id)) return invalid()
            const size=remove_ids.length+add_ids.length
            if (!size || new Set([...remove_ids,...add_ids]).size!==size) return invalid()
        } else if ((body.add_id!==null && !id(body.add_id)) || (body.remove_id!==null && !id(body.remove_id)) || body.add_id===body.remove_id) {
            return invalid()
        }
        const digest=createHash('sha256').update(canonicalJson(payload)).digest('hex')
        if (body.digest!==digest) return reply({error:'Лицензия изменилась'},409)
        const expected={expected_digest:digest,expected_revision:body.revision}
        const service=createNotificationAdminClient()
        const result=batch
            ? await service.rpc('change_stop_activation_batch',{...expected,remove_ids:body.remove_ids,add_ids:body.add_ids})
            : await service.rpc('change_stop_activation',{...expected,remove_id:body.remove_id,add_id:body.add_id})
        if (result.error) return reply({error:'Изменение не применено. Проверьте квоту, ID и текущий состав.'},result.error.code==='P0001'?409:503)
        return reply({ok:true})
    } catch {return reply({error:'Квота недоступна'},503)}
}

export async function GET(request: Request) {
    try {
        const client = await createClient()
        const {data:{user}, error} = await client.auth.getUser()
        if (error || !user) return reply({error:'Требуется вход'},401)
        const stop = new URL(request.url).searchParams.get('stop')
        const {data:profile} = await client.from('profiles').select('role,modules').eq('id',user.id).single()
        if (profile?.role !== 'admin' && (stop === null || !profile?.modules?.includes('stops'))) return reply({error:'Нет доступа'},403)
        if (stop !== null && (!/^[1-9]\d*$/.test(stop) || !Number.isSafeInteger(Number(stop)))) return reply({error:'Неверный ID остановки'},400)
        const payload = validateLicense()
        if (!payload.modules.includes('stops')) return reply({state:'unavailable'},403)
        if (payload.max_active_stops === undefined) return reply({state:'unavailable'},503)
        const activation=await quotaSnapshot(payload)
        return stop===null ? reply({state:'scoped',enforced:true,max_active_stops:payload.max_active_stops,activation} satisfies StopActivationState) :
            reply({state:'scoped',enforced:true,outside:!activation.active_stop_ids.includes(Number(stop))})
    } catch { return reply({state:'unavailable'},503) }
}
