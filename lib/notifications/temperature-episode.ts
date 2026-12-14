import { formatEventDuration } from './feed-filters'

/** Boundaries of a confirmed deviation, not two independent alarm edges. */
export interface TemperatureEpisode {
    direction: 'low' | 'high'
    started_at: string
    start_value: number
    ended_at: string | null
    end_value: number | null
}

/** Legacy controller records are point events. Never pair them by stop or time. */
export function getTemperatureEpisode(alert: { category: string; metadata?: { temperature_episode?: unknown } | null }): TemperatureEpisode | null {
    const raw = alert.metadata?.temperature_episode
    if (alert.category !== 'temperature' || !raw || typeof raw !== 'object') return null
    const { direction, started_at, start_value, ended_at, end_value } = raw as Record<string, unknown>
    if ((direction !== 'low' && direction !== 'high') || typeof started_at !== 'string' || !Number.isFinite(Date.parse(started_at))
        || typeof start_value !== 'number' || !Number.isFinite(start_value)) return null
    if (ended_at === null && end_value === null) return { direction, started_at, start_value, ended_at, end_value }
    if (typeof ended_at !== 'string' || !Number.isFinite(Date.parse(ended_at)) || Date.parse(ended_at) < Date.parse(started_at)
        || typeof end_value !== 'number' || !Number.isFinite(end_value)) return null
    return { direction, started_at, start_value, ended_at, end_value }
}

function measured(value: number | null) {
    return value !== null && Number.isFinite(value)
        ? `${value.toLocaleString('ru-RU').replace('-', '−')} °C` : 'нет данных'
}

export function temperatureEpisodeSummary(episode: TemperatureEpisode, now = new Date().toISOString()) {
    return {
        title: episode.direction === 'low' ? 'Температура ниже нормы' : 'Температура выше нормы',
        status: episode.ended_at ? 'Завершено' : 'Продолжается',
        duration: formatEventDuration(episode.started_at, episode.ended_at ?? now),
        startValue: measured(episode.start_value),
        endValue: episode.ended_at ? measured(episode.end_value) : null,
    }
}
