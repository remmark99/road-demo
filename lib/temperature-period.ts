export const TEMPERATURE_PERIODS = [24, 48, 168, 336] as const
export type TemperatureHours = typeof TEMPERATURE_PERIODS[number]
export function isTemperatureHours(hours: number): hours is TemperatureHours {
    return TEMPERATURE_PERIODS.some(period => period === hours)
}
