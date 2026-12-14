import type { Alert } from '@/lib/types'
import type { BinEpisode } from '@/lib/bin-episodes'

export const OPEN_DOOR_ALERT_TYPE = 'open_door'
export const DOOR_EPISODE_SCHEMA = 'door_episode_v1'

export interface DoorEpisode extends BinEpisode {
  current_temp_c: number | null
  min_temp_c: number | null
  temp_drop_delta_c: number | null
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function getDoorEpisode(alert: Pick<Alert, 'alert_type' | 'metadata'>): DoorEpisode | null {
  if (alert.alert_type !== OPEN_DOOR_ALERT_TYPE || alert.metadata?.episode_schema !== DOOR_EPISODE_SCHEMA) {
    return null
  }
  const ep = record(alert.metadata.door_episode)
  if (!ep || !validDate(ep.started_at) || !validDate(ep.last_seen_at)) return null

  const closed = ep.status === 'closed'
  if (!closed && ep.status !== 'open') return null
  if (closed && !validDate(ep.ended_at)) return null

  const count =
    typeof ep.observation_count === 'number' && Number.isInteger(ep.observation_count) && ep.observation_count > 0
      ? ep.observation_count
      : 1

  return {
    status: closed ? 'closed' : 'open',
    started_at: ep.started_at,
    last_seen_at: ep.last_seen_at,
    ended_at: closed ? (ep.ended_at as string) : null,
    first_image_url: text(ep.first_image_url),
    first_image_at: validDate(ep.first_image_at) ? ep.first_image_at : ep.started_at,
    closed_image_url: closed ? text(ep.closed_image_url) : null,
    closed_image_at: closed && validDate(ep.closed_image_at) ? ep.closed_image_at : null,
    observation_count: count,
    current_temp_c: num(ep.current_temp_c),
    min_temp_c: num(ep.min_temp_c),
    temp_drop_delta_c: num(ep.temp_drop_delta_c),
  }
}
