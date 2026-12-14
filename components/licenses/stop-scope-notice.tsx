"use client"

import {useEffect, useState} from 'react'

import type {ActivationSnapshot} from '@/lib/live-stop-scope'

type Status = {state:'unavailable'} | {state:'scoped'; enforced:boolean; outside?:boolean; max_active_stops?:number; activation?:ActivationSnapshot}
export function useStopScope({stopId}: {stopId?:number}) {
    const [answer,setAnswer] = useState<{url:string;status:Status} | null>(null)
    const url = '/api/license/stop-scope' + (stopId === undefined ? '' : `?stop=${stopId}`)
    useEffect(()=>{
        const abort = new AbortController()
        let timer:ReturnType<typeof setTimeout>
        // One in-flight poll. Expire on slow/error responses, including auth loss.
        async function poll() {
            try {
                const response=await fetch(url,{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(4000)]),cache:'no-store'})
                if (!response.ok) throw Error()
                const status=await response.json()
                if (!abort.signal.aborted) setAnswer({url,status})
            } catch {if (!abort.signal.aborted) setAnswer({url,status:{state:'unavailable'}})}
            if (!abort.signal.aborted) timer=setTimeout(poll,4000)
        }
        void poll()
        return ()=>{abort.abort();clearTimeout(timer)}
    },[url])
    const state = answer?.url===url ? answer.status : null
    return state
}

export function StopScopeNotice(props: {stopId?:number}) {
    return <StopScopeMessage state={useStopScope(props)} />
}

function QuotaEditor({activation,limit}:{activation:ActivationSnapshot;limit:number}) {
    const [busy,setBusy]=useState(false), [message,setMessage]=useState('')
    return <section>
        <p>Активные остановки: {activation.active_stop_ids.length} из {limit}</p>
        <details><summary>Активные ID</summary>{activation.active_stop_ids.join(', ') || 'нет'}</details>
        {activation.draining ? <p>Идёт отзыв доступа. {activation.pending_stop_id!==null && `Ожидает активации: ${activation.pending_stop_id}`}</p> :
            <form onSubmit={async event=>{
                event.preventDefault()
                const form=event.currentTarget, values=new FormData(form)
                const id=(key:string)=>values.get(key) ? Number(values.get(key)) : null
                const remove_id=id('remove'), add_id=id('add')
                if (remove_id===add_id) {setMessage('Выберите изменение состава.');return}
                setBusy(true)
                try {
                    const r=await fetch('/api/license/stop-scope',{method:'PUT',headers:{'Content-Type':'application/json'},
                        body:JSON.stringify({remove_id,add_id,digest:activation.digest,revision:activation.revision})})
                    if (!r.ok) throw Error()
                    form.reset();setMessage('Изменение принято.')
                } catch {setMessage('Не удалось применить изменение. Проверьте ID, квоту и текущий состав.')}
                finally {setBusy(false)}
            }}>
                <label>Отозвать <select name="remove"><option value="">Не отзывать</option>{activation.active_stop_ids.map(id=><option key={id}>{id}</option>)}</select></label>
                <label>Активировать ID <input type="number" min="1" max="2147483647" name="add" /></label>
                <button disabled={busy}>Применить</button>
            </form>}
        <p role="status">{message}</p>
    </section>
}

export function StopScopeMessage({state}: {state:Status | null}) {
    if (!state) return null
    if (state.state!=='scoped') return <p role="status">Не удалось проверить лицензию остановок.</p>
    return <div className="text-sm" role="status">
        {state.outside && <p>Остановка вне лицензии. Доступны только инвентарные данные и история.</p>}
        {state.max_active_stops !== undefined && state.enforced && state.activation && <QuotaEditor activation={state.activation} limit={state.max_active_stops} />}
        {!state.enforced && <p>Применение этой лицензии в базе не подтверждено.</p>}
    </div>
}
