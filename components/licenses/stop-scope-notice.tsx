"use client"

import {useEffect, useState} from 'react'

import { pendingStopIds, fetchStopActivationState, STOP_ACTIVATION_REFRESH_MS, type StopActivationState } from '@/lib/api/stop-activation'

type Status = {state:'unavailable'} | (StopActivationState & {outside?:never}) |
    {state:'scoped'; enforced:boolean; outside:boolean}
export function useStopScope({stopId}: {stopId?:number}) {
    const [answer,setAnswer] = useState<{url:string;status:Status} | null>(null)
    const url = '/api/license/stop-scope' + (stopId === undefined ? '' : `?stop=${stopId}`)
    useEffect(()=>{
        const abort = new AbortController()
        let timer:ReturnType<typeof setTimeout>
        // Запросы не перекрываются; при тайм-ауте или потере доступа не показываем старое состояние.
        async function poll() {
            try {
                const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(STOP_ACTIVATION_REFRESH_MS)])
                let status: Status
                if (stopId === undefined) {
                    status = await fetchStopActivationState(signal)
                } else {
                    const response = await fetch(url, {signal, cache:'no-store'})
                    if (!response.ok) throw Error()
                    status = await response.json()
                }
                if (!abort.signal.aborted) setAnswer({url,status})
            } catch {if (!abort.signal.aborted) setAnswer({url,status:{state:'unavailable'}})}
            if (!abort.signal.aborted) timer=setTimeout(poll,STOP_ACTIVATION_REFRESH_MS)
        }
        void poll()
        return ()=>{abort.abort();clearTimeout(timer)}
    },[url,stopId])
    const state = answer?.url===url ? answer.status : null
    return state
}

export function StopScopeNotice(props: {stopId?:number}) {
    return <StopScopeMessage state={useStopScope(props)} />
}

function QuotaSummary({activation,limit}:{activation:StopActivationState['activation'];limit:number}) {
    const pending = pendingStopIds(activation)
    return <section>
        <p>Активные остановки: {activation.active_stop_ids.length} из {limit}</p>
        <details><summary>Активные ID</summary>{activation.active_stop_ids.join(', ') || 'нет'}</details>
        {activation.draining && <p>Идёт отзыв доступа. {pending.length > 0 && `Ожидают активации: ${pending.join(', ')}`}</p>}
    </section>
}

export function StopScopeMessage({state}: {state:Status | null}) {
    if (!state) return null
    if (state.state!=='scoped') return <p role="status">Не удалось проверить лицензию остановок.</p>
    return <div className="text-sm" role="status">
        {state.outside && <p>Остановка вне лицензии. Доступны только инвентарные данные и история.</p>}
        {'activation' in state && state.enforced && <QuotaSummary activation={state.activation} limit={state.max_active_stops} />}
        {!state.enforced && <p>Применение этой лицензии в базе не подтверждено.</p>}
    </div>
}
