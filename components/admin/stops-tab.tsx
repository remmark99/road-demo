"use client"

import { useState } from 'react'
import type { StopDirectoryEntry } from '@/lib/api/stop-activation'
import { useStopActivation } from './use-stop-activation'

const filters = { all: 'Все', active: 'Подключены', inactive: 'Отключены' } as const
type Filter = keyof typeof filters

function stopName(stop: StopDirectoryEntry) {
    return stop.name?.trim() || `Остановка №${stop.id}`
}

export function StopsTab() {
    const { directory, state, activeIds, selected, add, remove, dirty, locked, saving, apply, cancel, quotaReached, canToggle, toggle, error, retryLoad } = useStopActivation()
    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState<Filter>('all')
    const query = search.trim().toLocaleLowerCase('ru')
    const rows = directory
        .filter(stop => filter === 'all' || activeIds.has(stop.id) === (filter === 'active'))
        .filter(stop => [stopName(stop), stop.address, String(stop.id)].some(value => value?.toLocaleLowerCase('ru').includes(query)))
        .sort((a, b) => Number(activeIds.has(b.id)) - Number(activeIds.has(a.id))
            || stopName(a).localeCompare(stopName(b), 'ru') || a.id - b.id)
    const counts = { all: directory.length, active: activeIds.size, inactive: directory.filter(stop => !activeIds.has(stop.id)).length }

    const describe = (ids: number[]) => ids.map(id => {
        const stop = directory.find(item => item.id === id)
        return stop ? [`№${id}`, stopName(stop), stop.address].filter(Boolean).join(' · ') : `№${id}`
    }).join('; ')
    const pending = state?.activation.pending_stop_id

    return (
        <section aria-label="Аналитика остановок" className="space-y-4 rounded-xl border p-4 sm:p-6">
            <h2 className="text-xl font-semibold">Аналитика остановок</h2>
            {error && <p role="alert" className="text-destructive">{error}</p>}
            {!state && (error ? (
                <button type="button" onClick={retryLoad}>Повторить загрузку</button>
            ) : (
                <p role="status">Загрузка остановок…</p>
            ))}
            {state && (
                <>
                    <p className="text-sm text-muted-foreground">
                        Подключено остановок: {activeIds.size} из {state.max_active_stops}
                    </p>
                    {dirty && (
                        <div className="space-y-1 rounded-lg border p-3 text-sm" aria-live="polite">
                            {remove.length > 0 && <p><strong>Отключить</strong> — {describe(remove)}</p>}
                            {add.length > 0 && <p><strong>Включить</strong> — {describe(add)}</p>}
                            {remove.length > 0 && add.length > 0 && <p>Подключение начнётся после общей паузы не менее 30 секунд.</p>}
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-3">
                        <p aria-live="polite">После применения: {selected.size} из {state.max_active_stops}. Добавить: {add.length} · Убрать: {remove.length}</p>
                        <button type="button" disabled={!dirty || locked} onClick={apply}>Применить</button>
                        <button type="button" disabled={!dirty || locked} onClick={cancel}>Отменить</button>
                    </div>
                    {saving && <p role="status">Проверяем изменения…</p>}
                    {state.activation.draining ? (
                        <p role="status">Идёт отзыв доступа. Переключатели временно недоступны.{pending != null && ` Ожидают подключения: ${pending}.`}</p>
                    ) : quotaReached && (
                        <p role="status">Квота исчерпана. Чтобы включить другую остановку, сначала отключите активную.</p>
                    )}
                    <input
                        type="search"
                        aria-label="Поиск по названию, адресу или номеру"
                        placeholder="Поиск по названию, адресу или номеру"
                        className="w-full rounded-md border bg-background px-3 py-2 sm:max-w-sm"
                        value={search}
                        onChange={event => setSearch(event.target.value)}
                    />
                    <div className="flex flex-wrap gap-2">
                        {(Object.keys(filters) as Filter[]).map(key => (
                            <button
                                key={key}
                                type="button"
                                aria-pressed={filter === key}
                                onClick={() => setFilter(key)}
                                className="rounded-md border px-3 py-1 text-sm aria-pressed:bg-secondary aria-pressed:font-semibold"
                            >
                                {filters[key]} ({counts[key]})
                            </button>
                        ))}
                    </div>
                    <ul className="divide-y">
                        {rows.map(stop => {
                            const name = stopName(stop)
                            const connected = activeIds.has(stop.id)
                            return (
                                <li key={stop.id} className="flex items-center gap-3 py-3">
                                    <span className="min-w-0 flex-1 break-words font-medium">{name} <small>№{stop.id}</small>
                                        {stop.address && <small className="block">{stop.address}</small>}
                                        {!stop.equipped && <small className="block">Без оборудования · только отключение</small>}
                                    </span>
                                    <a href={`/?stop=${stop.id}&tab=sensors`} aria-label={`${name}: на карте`}>На карте</a>
                                    <span className="text-sm text-muted-foreground">
                                        {pending === stop.id ? 'Ожидает подключения' : selected.has(stop.id) !== connected
                                            ? (connected ? 'К отключению' : 'К подключению') : connected ? 'Подключена' : 'Отключена'}
                                    </span>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-label={name}
                                        aria-checked={selected.has(stop.id)}
                                        disabled={!canToggle(stop)}
                                        onClick={() => toggle(stop)}
                                        className="flex h-6 w-11 shrink-0 items-center rounded-full bg-muted-foreground p-1 aria-checked:justify-end aria-checked:bg-teal-600 disabled:opacity-50"
                                    >
                                        <span className="size-4 rounded-full bg-white" />
                                    </button>
                                </li>
                            )
                        })}
                    </ul>
                    {!rows.length && <p role="status">Остановки не найдены.</p>}
                </>
            )}
        </section>
    )
}
