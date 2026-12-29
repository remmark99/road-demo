import type {BusStopSensorData} from './api/bus-stops'
import {ACTIVITY_STATUS_COLORS, ACTIVITY_STATUS_LABELS, NO_EQUIPMENT_COLOR} from './api/stop-activity'

const measurementTime = new Intl.DateTimeFormat('ru-RU', {dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Yekaterinburg'})

export function mapStopPresentation(data?: BusStopSensorData) {
    const status = data?.activity_status ?? 'inactive'
    const outside = status === 'outside'
    const unavailable = outside || status === 'unknown' || status === 'waiting'
    const displayStatus = status === 'unknown' || status === 'waiting' ? 'inactive' : status
    let label = ACTIVITY_STATUS_LABELS[displayStatus], color = ACTIVITY_STATUS_COLORS[displayStatus]
    if (!outside && !data?.has_equipment) { label = 'Без оборудования'; color = NO_EQUIPMENT_COLOR }
    else if (!outside && data?.incident) { label = 'Инцидент'; color = '#ef4444' }
    const at = !unavailable && data?.last_sensor_at ? Date.parse(data.last_sensor_at) : NaN
    const timestamp = Number.isFinite(at) ? measurementTime.format(at) + ' (UTC+5)' : 'Нет данных'
    return {label, color, unavailable, timestamp}
}
