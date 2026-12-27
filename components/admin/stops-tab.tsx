"use client"

import { useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronDown, Loader2, MapPin, Minus, Plus, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { StopDirectoryEntry } from '@/lib/api/stop-activation'
import { useStopActivation } from './use-stop-activation'

const filters = { all: 'Все', active: 'Подключены', inactive: 'Отключены' } as const
type Filter = keyof typeof filters
type Column = 'id' | 'name' | 'address' | 'status'
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
const stopName = (s: StopDirectoryEntry) => s.name?.trim() || 'Без названия'
const checkStyle = 'size-[18px] cursor-pointer border-muted-foreground/50 data-[state=checked]:border-teal-700 data-[state=checked]:bg-teal-700 data-[state=checked]:text-white dark:data-[state=checked]:bg-teal-600 data-[state=indeterminate]:bg-teal-700 data-[state=indeterminate]:border-teal-700 data-[state=indeterminate]:text-white data-[state=indeterminate]:[&_svg]:hidden data-[state=indeterminate]:before:block data-[state=indeterminate]:before:mx-auto data-[state=indeterminate]:before:h-0.5 data-[state=indeterminate]:before:w-2.5 data-[state=indeterminate]:before:bg-current'

export function StopsTab() {
    const model = useStopActivation()
    const { state, error, retryLoad } = model
    return (
        <section aria-label="Аналитика остановок" className="min-w-0 overflow-clip rounded-xl border bg-card text-card-foreground shadow-sm">
            {error && <p role="alert" className="border-b bg-destructive/5 px-5 py-3 text-sm text-destructive">{error}</p>}
            {state ? (
                <StopTable key={state.activation.digest + ':' + state.activation.revision} model={model} limit={state.max_active_stops} />
            ) : error ? (
                <Button variant="outline" className="m-4" onClick={retryLoad}>Повторить загрузку</Button>
            ) : (
                <p role="status" className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />Загрузка остановок…</p>
            )}
        </section>
    )
}

function StopTable({ model, limit }: { model: ReturnType<typeof useStopActivation>; limit: number }) {
    const { directory, state, activeIds, selected, add, remove, dirty, locked, saving, apply, cancel, stage } = model
    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState<Filter>('all')
    const [sort, setSort] = useState<{ key: Column; asc: boolean }>({ key: 'status', asc: true })
    const [marked, setMarked] = useState<Set<number>>(new Set())
    const anchor = useRef<number | null>(null)
    const query = search.trim().toLocaleLowerCase('ru').replace(/^№\s*/, '')
    const rows = directory
        .filter(s => filter === 'all' || activeIds.has(s.id) === (filter === 'active'))
        .filter(s => [stopName(s), s.address, String(s.id)].some(v => v?.toLocaleLowerCase('ru').includes(query)))
        .sort((a, b) => {
            const diff = sort.key === 'id' ? a.id - b.id :
                sort.key === 'status' ? Number(activeIds.has(b.id)) - Number(activeIds.has(a.id)) :
                collator.compare(a[sort.key] || '', b[sort.key] || '')
            return diff * (sort.asc ? 1 : -1) || collator.compare(stopName(a), stopName(b)) || a.id - b.id
        })
    const counts = { all: directory.length, active: activeIds.size, inactive: directory.filter(s => !activeIds.has(s.id)).length }
    const picked = rows.filter(s => marked.has(s.id))
    const all = rows.length > 0 && picked.length === rows.length
    const toAdd = picked.filter(s => !selected.has(s.id)).length
    const free = limit - selected.size
    const pending = state?.activation.pending_stop_id

    function clear() { setMarked(new Set()); anchor.current = null }
    function mark(index: number, shift: boolean) {
        if (locked) return
        const start = shift ? rows.findIndex(s => s.id === anchor.current) : -1
        const first = start < 0 ? index : start
        const id = rows[index].id
        if (start < 0) anchor.current = id
        setMarked(prev => {
            const next = new Set(prev)
            const on = !prev.has(id)
            for (let i = Math.min(first, index); i <= Math.max(first, index); i++) {
                if (on) next.add(rows[i].id)
                else next.delete(rows[i].id)
            }
            return next
        })
    }
    function prepare(enabled: boolean) { stage(picked, enabled); clear() }
    function heading(key: Column, label: string, style = '') {
        const active = sort.key === key
        const Icon = active ? (sort.asc ? ArrowUp : ArrowDown) : ArrowUpDown
        return (
            <TableHead className={style} aria-sort={active ? sort.asc ? 'ascending' : 'descending' : 'none'}>
                <button type="button" className="inline-flex cursor-pointer items-center gap-1.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                    onClick={() => { anchor.current = null; setSort({ key, asc: !active || !sort.asc }) }}>
                    {label}<Icon aria-hidden className={active ? 'size-3.5 text-foreground' : 'size-3.5 opacity-60'} />
                </button>
            </TableHead>
        )
    }

    return (
        <>
            <div className="space-y-3 p-4 sm:px-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-lg font-semibold tracking-tight">Аналитика остановок</h2>
                    <div className="flex items-center gap-3 text-sm tabular-nums">
                        <span className="text-muted-foreground">Подключено</span>
                        <strong>{activeIds.size} <span className="font-normal text-muted-foreground">из {limit}</span></strong>
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-teal-600" style={{ width: (100 * activeIds.size / limit) + '%' }} />
                        </div>
                    </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex max-w-full gap-0.5 overflow-x-auto rounded-lg bg-muted p-1">
                        {(Object.keys(filters) as Filter[]).map(key => (
                            <button type="button" key={key} aria-pressed={filter === key}
                                onClick={() => { if (filter !== key) { clear(); setFilter(key) } }}
                                className="flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm sm:text-sm">
                                {filters[key]} <span className="text-xs tabular-nums text-muted-foreground">{counts[key]}</span>
                            </button>
                        ))}
                    </div>
                    <div className="relative w-full sm:w-80">
                        <Search aria-hidden className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
                        <Input type="search" className="pl-9" aria-label="Поиск по названию, адресу или номеру" placeholder="Название, адрес или номер"
                            value={search} onChange={event => { clear(); setSearch(event.target.value) }} />
                    </div>
                </div>
            </div>

            <div role="group" aria-label="Действия с остановками" className="sticky top-14 z-20 border-t bg-card shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm sm:px-5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span aria-live="polite" className="inline-flex items-center gap-1 font-medium tabular-nums">
                            {picked.length ? (
                                <>
                                    Выбрано {picked.length} из {rows.length}
                                    <Button size="icon-xs" variant="ghost" aria-label="Снять выделение" disabled={locked} onClick={clear}><X /></Button>
                                </>
                            ) : `Выбрано 0 из ${rows.length}`}
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <Button size="sm" variant="outline" disabled={locked || picked.length === toAdd} onClick={() => prepare(false)}><Minus />Отключить</Button>
                        <Button size="sm" variant="outline" disabled={locked || !toAdd || toAdd > free} onClick={() => prepare(true)}><Plus />Подключить</Button>
                    </div>
                </div>
                {locked && (
                    <p role="status" className="flex items-center gap-2 px-4 pb-3 text-sm sm:px-5"><Loader2 className="size-4 animate-spin" />
                        {saving ? 'Проверяем изменения…' : 'Идёт отзыв доступа. Дождитесь завершения.'}
                        {pending != null && ` Ожидают подключения: ${pending}`}
                    </p>
                )}
                {!locked && toAdd > free && <p role="status" className="px-4 pb-2 text-sm text-amber-800 sm:px-5 dark:text-amber-300">Не хватает мест · {toAdd - free}</p>}
                {dirty && !locked && (
                    <div className="border-t bg-teal-500/5 px-4 py-2.5 sm:px-5">
                        <div className="flex flex-wrap items-center justify-between gap-3 has-[details[open]]:items-start">
                            <details className="group min-w-0 flex-1 basis-64">
                                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 text-sm">
                                    <strong>Будет подключено {selected.size} из {limit}</strong>
                                    {add.length > 0 && <span className="font-medium text-emerald-700 dark:text-emerald-400">+{add.length}</span>}
                                    {remove.length > 0 && <span className="font-medium text-rose-700 dark:text-rose-400">−{remove.length}</span>}
                                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">Список изменений<ChevronDown className="size-4 group-open:rotate-180" /></span>
                                </summary>
                                <ul className="mt-3 max-h-[min(22dvh,12rem)] divide-y overflow-auto text-sm">
                                    {directory.filter(s => selected.has(s.id) !== activeIds.has(s.id)).map(s => (
                                        <li key={s.id} className="py-2">
                                            <strong>{selected.has(s.id) ? 'Подключить' : 'Отключить'}</strong> — №{s.id} · {stopName(s)}{s.address && ' · ' + s.address}
                                        </li>
                                    ))}
                                </ul>
                            </details>
                            <div className="flex items-center gap-2">
                                <Button variant="ghost" onClick={() => { clear(); cancel() }}>Отменить</Button>
                                <Button disabled={picked.length > 0} onClick={apply} className="bg-teal-700 text-white hover:bg-teal-800"><Check />Применить</Button>
                            </div>
                        </div>
                        {picked.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Выберите действие для отмеченных строк или снимите выделение.</p>}
                        {!!add.length && !!remove.length && <p className="mt-2 text-xs text-muted-foreground">Новые остановки подключатся после общей паузы не менее 30 секунд.</p>}
                    </div>
                )}
            </div>
            <div className="border-t [&_[data-slot=table-container]]:max-h-[clamp(20rem,100dvh-29rem,44rem)] [&_[data-slot=table-container]]:overflow-auto">
                <Table aria-label="Остановки" className="select-none">
                    <TableHeader className="sticky top-0 z-10 bg-muted">
                        <TableRow>
                            <TableHead className="w-12 pl-4 sm:pl-5">
                                <Checkbox aria-label="Выбрать все видимые строки" disabled={locked || !rows.length}
                                    className={checkStyle} checked={all ? true : picked.length ? 'indeterminate' : false}
                                    onCheckedChange={() => { anchor.current = null; setMarked(all ? new Set() : new Set(rows.map(s => s.id))) }} />
                            </TableHead>
                            {heading('id', '№', 'hidden w-20 sm:table-cell')}
                            {heading('name', 'Остановка', 'md:w-[30%]')}
                            {heading('address', 'Адрес', 'hidden md:table-cell')}
                            {heading('status', 'Статус', 'hidden sm:table-cell sm:w-44')}
                            <TableHead className="w-12"><span className="sr-only">Карта</span></TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map((stop, index) => {
                            const connected = activeIds.has(stop.id)
                            const checked = marked.has(stop.id)
                            const changed = selected.has(stop.id) !== connected
                            const waiting = pending === stop.id
                            const label = waiting ? 'В очереди' : changed ? (connected ? 'К отключению' : 'К подключению') : connected ? 'Подключена' : 'Отключена'
                            const tone = waiting || changed ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300' :
                                connected ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300' : 'bg-muted text-muted-foreground'
                            const badge = (
                                <span className={'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ' + tone}>
                                    <span className="size-1.5 rounded-full bg-current" />{label}
                                </span>
                            )
                            return (
                                <TableRow key={stop.id} aria-selected={checked}
                                    className="cursor-pointer aria-selected:bg-teal-500/10 aria-selected:hover:bg-teal-500/15"
                                    onClick={event => { if (!(event.target as Element).closest('a,button')) mark(index, event.shiftKey) }}>
                                    <TableCell className="pl-4 sm:pl-5">
                                        <Checkbox aria-label={stopName(stop)} aria-describedby={'stop-' + stop.id} disabled={locked} checked={checked}
                                            className={checkStyle} onClick={event => mark(index, event.shiftKey)} />
                                    </TableCell>
                                    <TableCell className="hidden text-xs tabular-nums text-muted-foreground sm:table-cell">{stop.id}</TableCell>
                                    <TableCell className="py-3 whitespace-normal">
                                        <span className="font-medium">{stopName(stop)}</span>
                                        <span id={'stop-' + stop.id} className="block text-xs text-muted-foreground md:sr-only">
                                            <span className="sm:sr-only">№{stop.id} </span>{stop.address}
                                        </span>
                                        <span className="mt-1 block sm:hidden">{badge}</span>
                                        {!stop.equipped && <span className="block text-xs text-muted-foreground">Без оборудования</span>}
                                    </TableCell>
                                    <TableCell className="hidden whitespace-normal text-muted-foreground md:table-cell">{stop.address || '—'}</TableCell>
                                    <TableCell className="hidden sm:table-cell">{badge}</TableCell>
                                    <TableCell className="pr-3">
                                        <Button asChild size="icon-sm" variant="ghost" className="text-muted-foreground">
                                            <a href={`/?stop=${stop.id}&tab=sensors`} aria-label={stopName(stop) + ' на карте'} title="На карте"><MapPin /></a>
                                        </Button>
                                    </TableCell>
                                </TableRow>
                            )
                        })}
                    </TableBody>
                </Table>
                {!rows.length && <p role="status" className="p-8 text-center text-sm text-muted-foreground">Остановки не найдены</p>}
            </div>
        </>
    )
}
