import { useEffect, useRef, useState } from 'react'
import {
    changeStopActivation, fetchStopActivationState, fetchStopDirectoryEntries,
    STOP_ACTIVATION_REFRESH_MS, type StopActivationState, type StopDirectoryEntry,
} from '@/lib/api/stop-activation'

const changed = 'stop-activation-changed'
function notifyChange() {
    window.dispatchEvent(new window.Event(changed))
    try { window.localStorage.setItem(changed, `${Date.now()}:${Math.random()}`) } catch { /* Storage is optional. */ }
}

export function useStopActivation() {
    const [directory, setDirectory] = useState<StopDirectoryEntry[]>([])
    const [state, setState] = useState<StopActivationState | null>(null)
    const [draft, setDraft] = useState<Set<number> | null>(null)
    const [error, setError] = useState('')
    const [attempt, setAttempt] = useState(0)
    const [saving, setSaving] = useState(false)
    const signalRef = useRef<AbortSignal | null>(null)
    const writing = useRef(false)
    const wasDraining = useRef(false)

    function accept(next: StopActivationState) {
        const completed = wasDraining.current && !next.activation.draining
        wasDraining.current = next.activation.draining
        setState(next)
        setDraft(null)
        if (completed) notifyChange()
    }

    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        signalRef.current = signal
        async function load() {
            try {
                const [entries, next] = await Promise.all([fetchStopDirectoryEntries(signal), fetchStopActivationState(signal)])
                if (signal.aborted) return
                setDirectory(entries)
                accept(next)
            } catch {
                if (!signal.aborted) {
                    setState(null)
                    setError(msg => [msg, 'Не удалось загрузить остановки и их состояние.'].filter(Boolean).join(' '))
                }
            } finally {
                if (!signal.aborted) setSaving(false)
            }
        }
        void load()
        function external(event: StorageEvent) {
            if (event.key !== changed || writing.current) return
            setError('Состав остановок изменился в другой вкладке. Проверьте выбор заново.')
            setSaving(true)
            setAttempt(n => n + 1)
        }
        window.addEventListener('storage', external)
        return () => {
            window.removeEventListener('storage', external)
            controller.abort()
            signalRef.current = null
        }
    }, [attempt])

    useEffect(() => {
        if (!state?.activation.draining || saving) return
        const controller = new AbortController()
        const timer = setTimeout(async () => {
            try {
                const next = await fetchStopActivationState(controller.signal)
                if (!controller.signal.aborted) accept(next)
            } catch {
                if (!controller.signal.aborted) {
                    setState(null)
                    setError('Не удалось проверить состояние остановок.')
                }
            }
        }, STOP_ACTIVATION_REFRESH_MS)
        return () => { clearTimeout(timer); controller.abort() }
    }, [state, saving])

    const activeIds = new Set(state?.activation.active_stop_ids)
    const selected = draft ?? activeIds
    const remove = [...activeIds].filter(id => !selected.has(id))
    const add = [...selected].filter(id => !activeIds.has(id))
    const dirty = Boolean(remove.length || add.length)
    const locked = !state || saving || state.activation.draining
    const quotaReached = Boolean(state && selected.size >= state.max_active_stops)
    function canToggle(stop: StopDirectoryEntry) {
        return !locked && (selected.has(stop.id) || (!quotaReached && (stop.equipped || activeIds.has(stop.id))))
    }
    function toggle(stop: StopDirectoryEntry) {
        if (!canToggle(stop)) return
        setDraft(prev => {
            const next = new Set(prev ?? activeIds)
            if (!next.delete(stop.id) && state && next.size < state.max_active_stops) next.add(stop.id)
            return next
        })
    }
    async function apply() {
        const signal = signalRef.current
        if (!signal || !state || locked || !dirty || writing.current) return
        writing.current = true
        setSaving(true)
        setError('')
        try {
            await changeStopActivation(state, remove, add, signal)
            notifyChange()
        } catch (cause) {
            if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Не удалось применить изменения.')
        } finally {
            writing.current = false
            // Even an unconfirmed write may have committed. Reload; never replay.
            if (!signal.aborted) setAttempt(n => n + 1)
        }
    }
    function retryLoad() { setError(''); setAttempt(n => n + 1) }
    return { directory: directory.filter(s => s.equipped || activeIds.has(s.id)), state, activeIds, selected,
        remove, add, dirty, locked, saving, quotaReached, canToggle, toggle, apply, cancel: () => setDraft(null), error, retryLoad }
}
