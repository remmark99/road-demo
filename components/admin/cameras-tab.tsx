"use client"

import { useEffect, useRef, useState } from 'react'
import type { ActivationSnapshot } from '@/lib/live-stop-scope'

type Stop = { id: number; name: string | null }
type Scope = { state: 'scoped'; enforced: true; max_active_stops: number; activation: ActivationSnapshot }
const scopeUrl = '/api/license/stop-scope'
const filters = { all: 'Все', active: 'Подключены', inactive: 'Отключены' } as const
type Filter = keyof typeof filters
const stopName = (stop: Stop) => stop.name?.trim() || `Остановка №${stop.id}`

async function getJson(url: string, signal: AbortSignal) {
    const response = await fetch(url, { cache: 'no-store', signal })
    if (!response.ok) throw new Error()
    return response.json()
}

async function getScope(signal: AbortSignal): Promise<Scope> {
    const data = await getJson(scopeUrl, signal)
    if (data?.state !== 'scoped' || data.enforced !== true || !Number.isInteger(data.max_active_stops) ||
        !Array.isArray(data.activation?.active_stop_ids) || typeof data.activation.draining !== 'boolean' ||
        !data.activation.digest || !Number.isSafeInteger(data.activation.revision)) throw new Error()
    return data
}

export function StopsTab() {
    const [catalog, setCatalog] = useState<Stop[]>([])
    const [scope, setScope] = useState<Scope | null>(null)
    const [error, setError] = useState('')
    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState<Filter>('all')
    const session = useRef<AbortController | null>(null)
    const writing = useRef(false)
    const [busy, setBusy] = useState(false)
    const [attempt, setAttempt] = useState(0)

    useEffect(() => {
        const controller = new AbortController()
        session.current = controller
        const {signal} = controller
        Promise.all([getJson('/api/admin/stops', signal), getScope(signal)]).then(([inventory, data]) => {
            if (!Array.isArray(inventory?.stops)) throw new Error()
            if (!signal.aborted) { setCatalog(inventory.stops); setScope(data) }
        }).catch(() => { if (!signal.aborted) setError('Не удалось загрузить остановки и их состояние.') })
        return () => controller.abort()
    }, [attempt])

    // A draining revision is temporary. Poll only while writes are locked.
    useEffect(() => {
        if (!scope?.activation.draining) return
        const controller = new AbortController()
        const { signal } = controller
        const timer = setTimeout(async () => {
            try {
                const next = await getScope(signal)
                if (!signal.aborted) setScope(next)
            } catch {
                if (!signal.aborted) { setScope(null); setError('Не удалось проверить состояние остановок.') }
            }
        }, 4000)
        return () => { clearTimeout(timer); controller.abort() }
    }, [scope])

    async function toggle(id: number) {
        const signal = session.current?.signal
        if (!scope || !signal || signal.aborted || writing.current || scope.activation.draining) return
        const { digest, revision, active_stop_ids } = scope.activation
        const remove = active_stop_ids.includes(id)
        if (!remove && active_stop_ids.length >= scope.max_active_stops) return
        writing.current = true
        setBusy(true)
        setError('')
        let message = ''
        try {
            const response = await fetch(scopeUrl, { method: 'PUT', signal, headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ digest, revision, remove_id: remove ? id : null, add_id: remove ? null : id }) })
            if (!response.ok) {
                const body = await response.json().catch(() => null)
                message = typeof body?.error === 'string' ? body.error : response.status === 409 ?
                    'Состав остановок изменился. Проверьте текущее состояние.' : 'Не удалось изменить состояние остановки.'
            }
        } catch { message = 'Нет подтверждения изменения от сервера.' }
        if (signal.aborted) return
        try {
            const next = await getScope(signal)
            if (!signal.aborted) setScope(next)
        } catch {
            message = [message, 'Не удалось проверить состояние остановок.'].filter(Boolean).join(' ')
            if (!signal.aborted) setScope(null)
        } finally {
            if (!signal.aborted) { setError(message); writing.current = false; setBusy(false) }
        }
    }

    const active = new Set(scope?.activation.active_stop_ids)
    const rows = catalog.filter(stop => (filter === 'all' || active.has(stop.id) === (filter === 'active')) &&
        stopName(stop).toLocaleLowerCase('ru').includes(search.trim().toLocaleLowerCase('ru')))
        .sort((a, b) => Number(active.has(b.id)) - Number(active.has(a.id)) || stopName(a).localeCompare(stopName(b), 'ru') || a.id - b.id)
    const counts = { all: catalog.length, active: active.size, inactive: catalog.length - active.size }

    return <section aria-label="Аналитика остановок" className="space-y-4 rounded-xl border p-4 sm:p-6">
        <h2 className="text-xl font-semibold">Аналитика остановок</h2>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {!scope ? error ? <button type="button" onClick={() => { setError(''); setAttempt(n => n + 1) }}>Повторить загрузку</button> :
            <p role="status">Загрузка остановок…</p> : <>
            <p className="text-sm text-muted-foreground">Подключено остановок: {active.size} из {scope.max_active_stops}</p>
            {scope.activation.draining ? <p role="status">Идёт отзыв доступа. Переключатели временно недоступны.</p> :
                active.size >= scope.max_active_stops && <p role="status">Квота исчерпана. Чтобы включить другую остановку, сначала отключите активную.</p>}
            <input type="search" aria-label="Поиск по названию остановки" placeholder="Поиск по названию остановки"
                className="w-full rounded-md border bg-background px-3 py-2 sm:max-w-sm" value={search} onChange={e => setSearch(e.target.value)} />
            <div className="flex flex-wrap gap-2">{(Object.keys(filters) as Filter[]).map(key =>
                <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}
                    className="rounded-md border px-3 py-1 text-sm aria-pressed:bg-secondary aria-pressed:font-semibold">{filters[key]} ({counts[key]})</button>)}</div>
            <ul className="divide-y">{rows.map(stop => {
                const on = active.has(stop.id)
                return <li key={stop.id} className="flex items-center gap-3 py-3">
                    <span className="min-w-0 flex-1 break-words font-medium">{stopName(stop)}</span>
                    <span className="text-sm text-muted-foreground">{on ? 'Подключена' : 'Отключена'}</span>
                    <button type="button" role="switch" aria-label={stopName(stop)} aria-checked={on} onClick={() => void toggle(stop.id)}
                        disabled={busy || scope.activation.draining || (!on && active.size >= scope.max_active_stops)}
                        className="flex h-6 w-11 shrink-0 items-center rounded-full bg-muted-foreground p-1 aria-checked:justify-end aria-checked:bg-teal-600 disabled:opacity-50">
                        <span className="size-4 rounded-full bg-white" />
                    </button>
                </li>
            })}</ul>
            {!rows.length && <p role="status">Остановки не найдены.</p>}
        </>}
    </section>
}
