import { useEffect, useRef, useState } from 'react'
import {
    changeStopActivation,
    fetchStopActivationState,
    fetchStopDirectoryEntries,
    STOP_ACTIVATION_REFRESH_MS,
    type StopActivationState,
    type StopDirectoryEntry,
} from '@/lib/api/stop-activation'

const refreshError = 'Не удалось проверить состояние остановок.'

async function rereadActivation(signal: AbortSignal, writeError = '') {
    try {
        return { state: await fetchStopActivationState(signal), error: writeError }
    } catch {
        return { state: null, error: [writeError, refreshError].filter(Boolean).join(' ') }
    }
}

export function useStopActivation() {
    const [directory, setDirectory] = useState<StopDirectoryEntry[]>([])
    const [state, setState] = useState<StopActivationState | null>(null)
    const [error, setError] = useState('')
    const [loadAttempt, setLoadAttempt] = useState(0)
    const [saving, setSaving] = useState(false)
    const tabSignal = useRef<AbortSignal | null>(null)
    const writeInFlight = useRef(false)

    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        tabSignal.current = signal

        async function load() {
            try {
                const [entries, activation] = await Promise.all([
                    fetchStopDirectoryEntries(signal),
                    fetchStopActivationState(signal),
                ])
                signal.throwIfAborted()
                setDirectory(entries)
                setState(activation)
            } catch {
                if (signal.aborted) return
                setError('Не удалось загрузить остановки и их состояние.')
            }
        }

        void load()
        return () => {
            tabSignal.current = null
            controller.abort()
        }
    }, [loadAttempt])

    useEffect(() => {
        if (!state?.activation.draining) return
        const controller = new AbortController()
        // Окно отзыва доступа на сервере — 30 с. Пока запись заблокирована,
        // проверяем состояние раз в 4 с, чтобы вовремя вернуть переключатели.
        const timer = setTimeout(async () => {
            const next = await rereadActivation(controller.signal)
            if (controller.signal.aborted) return
            setState(next.state)
            if (next.error) setError(next.error)
        }, STOP_ACTIVATION_REFRESH_MS)
        return () => {
            clearTimeout(timer)
            controller.abort()
        }
    }, [state])

    const activeIds = new Set(state?.activation.active_stop_ids)
    const quotaReached = state !== null && activeIds.size >= state.max_active_stops

    function canToggle(id: number) {
        return state !== null && !saving && !state.activation.draining && (!quotaReached || activeIds.has(id))
    }

    async function toggle(id: number) {
        const signal = tabSignal.current
        if (!signal || !state || !canToggle(id) || writeInFlight.current) return
        // Второй клик возможен до того, как React отключит кнопки.
        writeInFlight.current = true
        setSaving(true)
        setError('')
        try {
            let writeError = ''
            try {
                await changeStopActivation(state, id, signal)
            } catch (cause) {
                writeError = cause instanceof Error ? cause.message : 'Не удалось изменить состояние остановки.'
            }
            if (signal.aborted) return
            // Даже без подтверждения сервер мог применить изменение. Не повторяем запись.
            const next = await rereadActivation(signal, writeError)
            if (signal.aborted) return
            setState(next.state)
            setError(next.error)
            setSaving(false)
        } finally {
            writeInFlight.current = false
        }
    }

    function retryLoad() {
        setError('')
        setLoadAttempt(attempt => attempt + 1)
    }

    return { directory, state, activeIds, quotaReached, canToggle, toggle, error, retryLoad }
}
