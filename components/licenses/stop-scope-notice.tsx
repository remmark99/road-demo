"use client"

import {useEffect, useState} from 'react'
import type {StopScope} from '@/lib/license'

type Status = {state:'legacy'|'unavailable'|'mismatch'} | {state:'scoped'; enforced:boolean; outside?:boolean; scope?:StopScope}
export function useStopScope({stopId}: {stopId?:number}) {
    const [answer,setAnswer] = useState<{url:string;status:Status} | null>(null)
    const url = '/api/license/stop-scope' + (stopId === undefined ? '' : `?stop=${stopId}`)
    useEffect(()=>{
        const abort = new AbortController()
        fetch(url,{signal:abort.signal,cache:'no-store'}).then(async r=>{
            if (r.status===403 || r.status===401) return // no inventory access
            if (!r.ok) throw Error()
            setAnswer({url,status:await r.json()})
        }).catch(()=>{if (!abort.signal.aborted) setAnswer({url,status:{state:'unavailable'}})})
        return ()=>abort.abort()
    },[url])
    const state = answer?.url===url ? answer.status : null
    return state
}

export function StopScopeNotice(props: {stopId?:number}) {
    return <StopScopeMessage state={useStopScope(props)} />
}

export function StopScopeMessage({state}: {state:Status | null}) {
    if (!state || state.state==='legacy') return null
    if (state.state==='mismatch') return <p role="status">В базе действует другая лицензия остановок.</p>
    if (state.state!=='scoped') return <p role="status">Не удалось проверить лицензию остановок.</p>
    const scope=state.scope
    return <div className="text-sm" role="status">
        {state.outside && <p>Остановка вне лицензии. Доступны только инвентарные данные и история.</p>}
        {scope && <details><summary>Лицензия остановок: {scope.licensed_stop_ids.length} · до {scope.max_cameras_per_stop} камер и {scope.max_controllers_per_stop} контроллера на остановку</summary>
            <p>Лицензированные ID: {scope.licensed_stop_ids.join(', ') || 'нет'}</p>
        </details>}
        {!state.enforced && <p>Применение этой лицензии в базе не подтверждено.</p>}
    </div>
}
