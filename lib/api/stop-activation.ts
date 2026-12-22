import type { ActivationSnapshot } from '@/lib/live-stop-scope'
import type { BusStopProperties } from './bus-stops'

export type StopDirectoryEntry = Pick<BusStopProperties, 'id' | 'name' | 'address'> & { equipped: boolean }
export type StopActivationState = {
    state: 'scoped'
    enforced: true
    max_active_stops: number
    activation: Omit<ActivationSnapshot, 'pending_stop_id' | 'pending_stop_ids'> & { pending_stop_id?: number | null; pending_stop_ids?: number[] }
}

export function pendingStopIds(activation: StopActivationState['activation']) {
    return activation.pending_stop_ids ?? (activation.pending_stop_id == null ? [] : [activation.pending_stop_id])
}

export const STOP_ACTIVATION_REFRESH_MS = 4000
const scopeUrl = '/api/license/stop-scope'

async function readJson(url: string, signal: AbortSignal, message: string) {
    try {
        const response = await fetch(url, { cache: 'no-store', signal })
        if (response.ok) return await response.json()
    } catch {
        signal.throwIfAborted()
    }
    throw new Error(message)
}

export async function fetchStopDirectoryEntries(signal: AbortSignal): Promise<StopDirectoryEntry[]> {
    const message = 'Не удалось загрузить список остановок.'
    const data = await readJson('/api/admin/stops', signal, message)
    if (!Array.isArray(data?.stops) || !data.stops.every((stop: StopDirectoryEntry | null) =>
        Number.isSafeInteger(stop?.id) && (stop?.name === null || typeof stop?.name === 'string') &&
        (stop?.address === null || typeof stop?.address === 'string') && typeof stop?.equipped === 'boolean')) throw new Error(message)
    return data.stops
}

export async function fetchStopActivationState(signal: AbortSignal): Promise<StopActivationState> {
    const message = 'Не удалось проверить состояние остановок.'
    const data = await readJson(scopeUrl, signal, message)
    const activation = data?.activation
    // Ответ для карты содержит только признак outside и не подходит для переключения остановок.
    if (data?.state !== 'scoped' || data.enforced !== true || !Number.isInteger(data.max_active_stops) ||
        !Array.isArray(activation?.active_stop_ids) || !activation.active_stop_ids.every(Number.isSafeInteger) ||
        typeof activation.draining !== 'boolean' || typeof activation.digest !== 'string' || !activation.digest ||
        !Number.isSafeInteger(activation.revision) || !(activation.pending_stop_ids !== undefined
            ? Array.isArray(activation.pending_stop_ids) && activation.pending_stop_ids.every(Number.isSafeInteger)
            : activation.pending_stop_id === null || Number.isSafeInteger(activation.pending_stop_id))) {
        throw new Error(message)
    }
    return data
}

export async function changeStopActivation(state: StopActivationState, remove_ids: number[], add_ids: number[], signal: AbortSignal): Promise<void> {
    const { digest, revision } = state.activation
    // Отправляем показанную ревизию один раз: после конфликта состав нужно прочитать заново.
    let response: Response
    try {
        response = await fetch(scopeUrl, { method: 'PUT', signal, headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ digest, revision, remove_ids, add_ids }) })
    } catch {
        signal.throwIfAborted()
        throw new Error('Нет подтверждения изменения от сервера.')
    }
    if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(typeof body?.error === 'string' && body.error ? body.error : response.status === 409 ?
            'Состав остановок изменился. Проверьте текущее состояние.' : 'Не удалось изменить состояние остановки.')
    }
}
