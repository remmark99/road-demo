"use client"

import {useEffect, useState} from 'react'
import type {StopScope} from '@/lib/license'

import type {ActivationSnapshot} from '@/lib/live-stop-scope'

type Status = {state:'legacy'|'unavailable'|'mismatch'} | {state:'scoped'; enforced:boolean; outside?:boolean; scope?:StopScope; activation?:ActivationSnapshot}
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
    if (!state || state.state==='legacy') return null
    if (state.state==='mismatch') return <p role="status">В базе действует другая лицензия остановок.</p>
    if (state.state!=='scoped') return <p role="status">Не удалось проверить лицензию остановок.</p>
    const scope=state.scope
    return <div className="text-sm" role="status">
        {state.outside && <p>Остановка вне лицензии. Доступны только инвентарные данные и история.</p>}
        {scope && 'mode' in scope && state.enforced && state.activation && <QuotaEditor activation={state.activation} limit={scope.max_active_stops} />}
        {scope && 'licensed_stop_ids' in scope && <details><summary>Лицензия остановок: {scope.licensed_stop_ids.length} · до {scope.max_cameras_per_stop} камер и {scope.max_controllers_per_stop} контроллера на остановку</summary>
            <p>Лицензированные ID: {scope.licensed_stop_ids.join(', ') || 'нет'}</p>
        </details>}
        {!state.enforced && <p>Применение этой лицензии в базе не подтверждено.</p>}
    </div>
}
