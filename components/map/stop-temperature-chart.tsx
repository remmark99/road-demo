"use client"

import { useEffect, useState } from "react"
import { TEMPERATURE_PERIODS, type TemperatureHours } from "@/lib/temperature-period"
import type { StopSensorSeriesPoint } from "@/lib/api/stop-sensor-history"

type Point = [time: number, value: number]
type Series = { label: string; color: string; step: number; points: Point[] }
const HOUR = 3600_000
const formatTime = new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
})
const labels = { 24: "24 ч", 48: "48 ч", 168: "7 д", 336: "14 д" }

async function archive(url: string, signal: AbortSignal) {
    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error("Архив недоступен")
    return response.json()
}

function Plot({ series, start, end, historical }: { series: Series[]; start: number; end: number; historical: boolean }) {
    const values = series.flatMap(s => s.points.map(p => p[1]))
    const bottom = Math.floor(Math.min(...values)) - 1, top = Math.ceil(Math.max(...values)) + 1
    const x = (time: number) => 38 + 426 * (time - start) / (end - start)
    const y = (value: number) => 130 - 110 * (value - bottom) / (top - bottom)
    return <figure>
        <svg viewBox="0 0 480 155" className="w-full" role="img" aria-label="Изменение температуры, °C">
            {[bottom, (bottom + top) / 2, top].map(v => <g key={v}>
                <line x1="38" x2="464" y1={y(v)} y2={y(v)} stroke="currentColor" opacity="0.2" />
                <text x="32" y={y(v) + 4} textAnchor="end" fontSize="12" fill="currentColor">{v}°</text>
            </g>)}
            {historical && <line data-endpoint="true" x1={x(end)} x2={x(end)} y1="10" y2="132" stroke="currentColor" strokeDasharray="3 3" />}
            {series.map(({ label, color, step, points }) => <g key={label}>
                <path aria-label={label} d={points.map(([t, v], i) =>
                    `${!i || t - points[i-1][0] > step ? "M" : "L"}${x(t)},${y(v)}`).join(" ")}
                    fill="none" stroke={color} strokeWidth="2" />
                {points.map(([t,v]) => <circle key={t} cx={x(t)} cy={y(v)} r="2" fill={color}>
                    <title>{label}: {v.toFixed(1)} °C · {formatTime.format(t)}</title>
                </circle>)}
            </g>)}
            <text x="38" y="151" fontSize="12" fill="currentColor">{formatTime.format(start)}</text>
            <text x="464" y="151" textAnchor="end" fontSize="12" fill="currentColor">{formatTime.format(end)}</text>
        </svg>
        <figcaption className="text-xs text-muted-foreground">Время Сургута (UTC+5). {historical && "Выбранный момент отмечен пунктиром. "}Разрывы — нет измерений.</figcaption>
    </figure>
}

function PeriodChart({ stopId, hours, end, historical }: { stopId: number; hours: TemperatureHours; end: number; historical: boolean }) {
    const [result, setResult] = useState<{ series: Series[]; errors: string[] } | null>(null)
    const start = end - hours * HOUR
    useEffect(() => {
        const controller = new AbortController()
        const query = new URLSearchParams({ hours: String(hours), at: new Date(end).toISOString() })
        const fetchArchive = (url: string) => archive(url, controller.signal)
        const indoor = fetchArchive(`/api/stop-sensor-history?${query}&busStopIds=${stopId}`).then(body => {
            const step = body.bucketMinutes * 60_000
            const points: Point[] = []
            for (const row of body.series as StopSensorSeriesPoint[]) {
                const t = Date.parse(row.bucket)
                if (t + step > start && t < end && row.average !== null && Number.isFinite(row.average)) {
                    points.push([Math.max(start, t), row.average])
                }
            }
            return { label: "Павильон", color: "#d97706", step, points }
        })
        const outdoor = fetchArchive(`/api/sokol-temperature?${query}`).then(body => ({
            label: "Улица (Сокол)", color: "#0284c7", step: HOUR,
            points: (body.samples as Point[]).filter(([t,v]) => t >= start && t <= end && Number.isFinite(v)),
        }))
        void Promise.allSettled([indoor, outdoor]).then(results => {
            if (controller.signal.aborted) return
            const series: Series[] = [], errors: string[] = []
            results.forEach((r,i) => { if (r.status === "fulfilled") series.push(r.value); else errors.push(i ? "Улица" : "Павильон") })
            setResult({ series, errors })
        })
        return () => controller.abort()
    }, [end, hours, start, stopId])
    if (!result) return <p role="status">Загрузка архива…</p>
    return <>
        {result.errors.map(label => <p role="status" key={label}>{label}: архив недоступен</p>)}
        {result.series.some(s => s.points.length) ? <>
            <div className="flex flex-wrap gap-4 text-xs">{result.series.map(s => <span key={s.label}>
                <span style={{ color: s.color }}>●</span> {s.label}{s.label === "Павильон" && ` (среднее за ${s.step / 60_000} мин)`}{!s.points.length && ": нет измерений"}
            </span>)}</div>
            <Plot series={result.series} start={start} end={end} historical={historical} />
        </> : result.series.length > 0 && <p>Нет измерений за выбранный период</p>}
    </>
}

export function StopTemperatureChart({ stopId, historicalAt }: { stopId: number; historicalAt?: string }) {
    const [hours, setHours] = useState<TemperatureHours>(24)
    const [openedAt] = useState(() => Date.now())
    const end = historicalAt ? Date.parse(historicalAt) : openedAt
    return <section className="space-y-2 rounded-lg border p-3 text-sm">
        <h3 className="font-medium">Температура в павильоне и на улице, °C</h3>
        <div role="group" aria-label="Период графика" className="flex flex-wrap gap-1">
            {TEMPERATURE_PERIODS.map(period => <button type="button" key={period} aria-pressed={hours === period}
                className="rounded border px-2 py-1 aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                onClick={() => setHours(period)}>{labels[period]}</button>)}
        </div>
        <PeriodChart key={`${stopId}:${hours}:${end}`} stopId={stopId} hours={hours} end={end} historical={!!historicalAt} />
    </section>
}
