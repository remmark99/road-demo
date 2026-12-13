"use client"

import { useEffect, useState } from "react"
import { type OutdoorTemperature } from "@/lib/sokol-temperature"
import { PavilionTemperatureDelta, PavilionHumidityDelta } from "./sokol-temperature"
import { StopScopeMessage, useStopScope } from "@/components/licenses/stop-scope-notice"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { StopTemperatureChart } from "./stop-temperature-chart"
import { CameraDetails } from "./video-modal"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import type { Camera } from "@/lib/types"
import { Badge } from "@/components/ui/badge"
import { Separator } from "@/components/ui/separator"
import { Wifi, WifiOff, Thermometer, Droplets, AlertTriangle, ShieldAlert, BusFront, Hammer } from "lucide-react"
import {
    CLIMATE_ELEMENT,
    GLASS_BREAK_ELEMENT,
    fetchLatestMeasurements,
    subscribeMeasurements,
    type SensorReading,
} from "@/lib/api/measurements"
import { controllerAlertMessage, fetchControllerAlerts, type ControllerAlert } from "@/lib/api/controller-alerts"
import type { BusStopSensorData } from "@/lib/api/bus-stops"
import { ACTIVITY_STATUS_LABELS, isDeviation, resolveActivityStatus } from "@/lib/api/stop-activity"

export type { BusStopSensorData }

export interface SelectedBusStop {
    id: number
    name: string | null
    description: string | null
    address: string | null
    sensor_data?: BusStopSensorData
    initialTab?: "cameras" | "sensors"
    initialCameraIndex?: number
}

interface BusStopModalProps {
    busStop: SelectedBusStop | null
    cameras: Camera[]
    outdoorTemperature?: OutdoorTemperature | null
    historicalAt?: string
    onClose: () => void
}

const STOP_TIME_ZONE = "Asia/Yekaterinburg"

function dateParts(d: Date) {
    const parts = new Intl.DateTimeFormat("ru-RU", {
        timeZone: STOP_TIME_ZONE,
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
    }).formatToParts(d)
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === type)?.value ?? ""
    return { day: get("day"), month: get("month"), year: get("year"), time: `${get("hour")}:${get("minute")}:${get("second")}` }
}

/** Date and time of a journal event in the stops' local time: "07.11 20:12:24", with the year when it is not the current one. */
function formatEventTime(isoString: string | null | undefined) {
    if (!isoString) return "—"
    const d = new Date(isoString)
    if (Number.isNaN(d.getTime())) return "—"
    const event = dateParts(d)
    const now = dateParts(new Date())
    const date = event.year === now.year ? `${event.day}.${event.month}` : `${event.day}.${event.month}.${event.year}`
    return `${date} ${event.time}`
}

function sameStopCameraIndex(a: number | undefined, b: number | undefined) {
    if (a === undefined || b === undefined) return false
    return a === b || (Math.max(a, b) >= 10000 && Math.abs(a - b) === 10000)
}

export function BusStopModal({ busStop, cameras, onClose, historicalAt, outdoorTemperature = null }: BusStopModalProps) {
    const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null)
    useEffect(() => {
        setSelectedCameraId(null)
    }, [busStop?.id, busStop?.initialCameraIndex])
    const activeCamera = cameras.find(camera => camera.id === selectedCameraId)
        ?? cameras.find(camera => sameStopCameraIndex(camera.cameraIndex, busStop?.initialCameraIndex))
        ?? cameras[0]
    const [realReadings, setRealReadings] = useState<SensorReading[]>([])
    const [realAlerts, setRealAlerts] = useState<ControllerAlert[]>([])
    const [loading, setLoading] = useState(false)

    const scope = useStopScope({stopId:busStop?.id})
    const live = scope?.state === "legacy" || (scope?.state === "scoped" && scope.enforced && scope.outside === false)
    const busStopId = busStop?.id
    useEffect(() => {
        if (!live || busStopId == null || historicalAt) {
            setRealReadings([])
            setRealAlerts([])
            return
        }

        let isMounted = true
        setRealReadings([])
        setRealAlerts([])
        setLoading(true)

        async function loadData() {
            try {
                const [readings, alertsResult] = await Promise.all([
                    fetchLatestMeasurements(busStopId),
                    fetchControllerAlerts({ busStopId, limit: 10 }),
                ])
                if (isMounted) {
                    setRealReadings(readings)
                    setRealAlerts(alertsResult.alerts || [])
                    setLoading(false)
                }
            } catch (e) {
                console.error("Error loading bus stop telemetry:", e)
                if (isMounted) setLoading(false)
            }
        }

        loadData()

        const unsubscribe = subscribeMeasurements(() => {
            loadData()
        }, busStopId)

        return () => {
            isMounted = false
            unsubscribe()
        }
    }, [busStopId, historicalAt, live])

    if (!busStop) return null

    if (historicalAt) return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto"><DialogHeader><DialogTitle>{busStop.name || "Остановка"}</DialogTitle>
            <DialogDescription>Состояние связи на {new Date(historicalAt).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg" })} (UTC+5)</DialogDescription></DialogHeader>
            <p>{busStop.sensor_data?.has_controller ? busStop.sensor_data.sensors_history_known === false ? "Датчики: нет истории" : busStop.sensor_data.sensors_online ? "Датчики в сети" : "Датчики не в сети" : "Датчики не установлены"}</p>
            <StopTemperatureChart stopId={busStop.id} historicalAt={historicalAt} />
            {cameras.map(camera => <p key={camera.id}>{camera.name}: {camera.historyStatus === "unknown" ? "нет истории" : camera.status === "online" ? "в сети" : "не в сети"}</p>)}
        </DialogContent>
    </Dialog>

    if (!live) return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
        <DialogContent><DialogHeader><DialogTitle>{busStop.name || "Остановка"}</DialogTitle>
            <DialogDescription>Оперативные данные недоступны.</DialogDescription></DialogHeader>
            <StopScopeMessage state={scope} />
        </DialogContent>
    </Dialog>

    // Показания определяют наличие оборудования, сервер — состояние связи.
    // На остановке два датчика: разбитие стекла и температура + влажность.
    const climate = realReadings.find((r) => r.element === CLIMATE_ELEMENT)
    const glass = realReadings.find((r) => r.element === GLASS_BREAK_ELEMENT)

    const hasRealReadings = realReadings.some(
        (r) =>
            r.temperature !== null ||
            r.humidity !== null ||
            r.glassBreak !== null ||
            r.temperatureAlarm !== null ||
            r.humidityAlarm !== null ||
            r.glassBreakAlarm !== null
    )

    // Связь определяет сервер; сохранённые показания не отменяют offline.
    const sensorsOnline = Boolean(busStop.sensor_data?.sensors_online)
    const camerasOnline = Boolean(busStop.sensor_data?.cameras_online)
    const onlineCameraCount = busStop.sensor_data?.online_camera_count ?? 0
    // Учётка «только датчики»: без камер, статус — только по контроллеру
    const sensorsOnlyView = busStop.sensor_data?.sensors_only === true
    const activityStatus = !busStop.sensor_data || busStop.sensor_data.activity_status === 'unknown' ? 'unknown' : sensorsOnlyView
        ? (sensorsOnline ? "active" : "inactive")
        : resolveActivityStatus(sensorsOnline, camerasOnline)
    const hasEquipment = hasRealReadings || cameras.length > 0 || camerasOnline || Boolean(busStop.sensor_data?.has_equipment)

    // Real metric values (no fallbacks to fake random values)
    const temperature = climate?.temperature ?? undefined
    const humidity = climate?.humidity ?? undefined

    // Real alarm conditions (derived strictly from active real alarms or non-normal statuses).
    // Любое отклонение от нормы — инцидент; причину датчик не знает, поэтому
    // событие её и не называет. "glass_break" — категория старых записей,
    // новые приходят как "incident".
    // Если поллер прислал отфильтрованный статус стекла, верим ему: фоновые
    // импульсы, «шумный» и залипший датчик тревогой не считаются. Иначе — как
    // раньше, по сырому входу и последним событиям.
    const glassStatus = busStop.sensor_data?.glass_status ?? null
    const glassSensorIssue = glassStatus === "noisy" || glassStatus === "stuck" ? glassStatus : null
    const incidentAlarm = glassStatus
        ? glassStatus === "alarm"
        : glass?.glassBreak === true
            || realReadings.some((r) => isDeviation(r.glassBreakAlarm))
            || realAlerts.some((a) => (a.category === "incident" || a.category === "glass_break") && isDeviation(a.alarm))

    // Показание вне порогов, заданных в настройках анализа: тот же статус, по
    // которому оператору ушло уведомление о температуре или влажности.
    const temperatureAlarm = realReadings.some((r) => isDeviation(r.temperatureAlarm))
    const humidityAlarm = realReadings.some((r) => isDeviation(r.humidityAlarm))

    const hasAnyRealProblems = incidentAlarm || temperatureAlarm || humidityAlarm

    return (
        <Dialog open={!!busStop} onOpenChange={open => { if (!open) onClose() }}>
            <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <BusFront className="h-5 w-5 text-primary" />
                        {busStop.name || "Остановка общественного транспорта"}
                    </DialogTitle>
                    <DialogDescription className="flex items-center gap-2">
                        {busStop.address || busStop.description || "Нет адреса"}
                        {!hasEquipment && activityStatus !== "unknown" ? (
                            <Badge variant="secondary" className="ml-auto text-blue-500 bg-blue-500/10 border-blue-500/20">
                                Без оборудования
                            </Badge>
                        ) : activityStatus === "active" ? (
                            <Badge variant="default" className="ml-auto bg-green-500 hover:bg-green-600">
                                <Wifi className="h-3 w-3 mr-1" /> {ACTIVITY_STATUS_LABELS.active}
                            </Badge>
                        ) : activityStatus === "partial" ? (
                            <Badge variant="default" className="ml-auto bg-yellow-500 hover:bg-yellow-600 text-black">
                                <Wifi className="h-3 w-3 mr-1" /> {ACTIVITY_STATUS_LABELS.partial}
                            </Badge>
                        ) : (
                            <Badge variant="secondary" className="ml-auto">
                                <WifiOff className="h-3 w-3 mr-1" /> {ACTIVITY_STATUS_LABELS[activityStatus]}
                            </Badge>
                        )}
                    </DialogDescription>
                    <StopScopeMessage state={scope} />
                </DialogHeader>

                <Tabs key={`${busStop.id}-${busStop.initialTab ?? "cameras"}`} defaultValue={sensorsOnlyView ? "sensors" : busStop.initialTab ?? "cameras"}>
                    <TabsList className="w-full" aria-label="Информация об остановке">
                        {!sensorsOnlyView && <TabsTrigger value="cameras">Камеры ({cameras.length})</TabsTrigger>}
                        <TabsTrigger value="sensors">Датчики</TabsTrigger>
                    </TabsList>
                    <TabsContent value="cameras" className="space-y-4 pt-2">
                        {cameras.length > 1 && (
                            <div className="flex flex-wrap gap-2" aria-label="Выбор камеры">
                                {cameras.map(camera => (
                                    <Button key={camera.id} size="sm"
                                        variant={activeCamera?.id === camera.id ? "default" : "outline"}
                                        aria-pressed={activeCamera?.id === camera.id}
                                        onClick={() => setSelectedCameraId(camera.id)}>
                                        {camera.name}
                                    </Button>
                                ))}
                            </div>
                        )}
                        {activeCamera ? <CameraDetails key={activeCamera.id} camera={activeCamera} stopId={busStop.id} /> : (
                            <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
                                К этой остановке пока не подключены камеры.
                            </div>
                        )}
                    </TabsContent>
                    <TabsContent value="sensors">
                    {!sensorsOnlyView && <StopTemperatureChart stopId={busStop.id} />}
                <div className="py-4">
                    {!hasEquipment && activityStatus !== "unknown" ? (
                        <div className="flex flex-col items-center justify-center p-8 text-center bg-muted/50 rounded-lg border border-dashed">
                            <BusFront className="h-10 w-10 text-muted-foreground mb-3 opacity-50" />
                            <p className="text-muted-foreground font-medium">Оборудование не установлено</p>
                            <p className="text-xs text-muted-foreground mt-1">
                                На данной остановке пока нет подключенных датчиков телеметрии.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-6">
                            {/* Какие именно источники дают остановке её статус */}
                            <div className="flex flex-wrap gap-2 text-xs">
                                <span className={`px-2 py-1 rounded-md border ${sensorsOnline ? "text-green-500 border-green-500/30 bg-green-500/10" : "text-muted-foreground border-border bg-muted/50"}`}>
                                    Датчики: {activityStatus === "unknown" ? "нет данных" : sensorsOnline ? "в сети" : "не в сети"}
                                </span>
                                {!sensorsOnlyView && <span className={`px-2 py-1 rounded-md border ${camerasOnline ? "text-green-500 border-green-500/30 bg-green-500/10" : "text-muted-foreground border-border bg-muted/50"}`}>
                                    Камеры: {activityStatus === "unknown" ? "нет данных" : camerasOnline ? `в сети (${onlineCameraCount})` : "не в сети"}
                                </span>}
                            </div>

                            {/* Critical Alerts Banner: ONLY rendered if there are real active problems */}
                            {sensorsOnline && hasAnyRealProblems && (
                                <div className="p-4 rounded-lg bg-red-500/10 border border-red-500/20 text-red-500 space-y-2">
                                    <div className="font-semibold flex items-center gap-2">
                                        <AlertTriangle className="h-4 w-4" />
                                        Внимание: Обнаружены проблемы
                                    </div>
                                    <ul className="text-sm list-disc pl-5 space-y-1">
                                        {incidentAlarm && <li>Зафиксирован инцидент: сработал датчик стекла.</li>}
                                        {temperatureAlarm && <li>Температура вышла за заданные пороги.</li>}
                                        {humidityAlarm && <li>Влажность вышла за заданные пороги.</li>}
                                    </ul>
                                </div>
                            )}

                            {sensorsOnline && glassSensorIssue && (
                                <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-sm flex gap-2">
                                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                    <span>
                                        {glassSensorIssue === "stuck"
                                            ? "Вход датчика стекла замкнут дольше 30 минут: возможна неисправность или повреждение. Нужна проверка на месте."
                                            : "Датчик стекла срабатывает слишком часто (больше 10 раз за сутки). Такие сигналы не считаются тревогой — нужна проверка датчика."}
                                    </span>
                                </div>
                            )}

                            {!sensorsOnline && (temperature !== undefined || humidity !== undefined) && (
                                <p className="text-xs text-muted-foreground">
                                    Последние известные показания, не текущая телеметрия.
                                    {busStop.sensor_data?.last_sensor_at && ` Обновлено: ${new Date(busStop.sensor_data.last_sensor_at).toLocaleString("ru-RU")}`}
                                </p>
                            )}
                            {/* Sensor Grid */}
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                <div className="p-3 bg-secondary/80 rounded-lg flex flex-col items-center justify-center text-center">
                                    <Thermometer className="h-5 w-5 text-sky-500 mb-2" />
                                    <div className="text-xs text-muted-foreground">Температура</div>
                                    <div className="font-medium mt-0.5">
                                        {temperature !== undefined ? `${temperature.toFixed(1)}°C` : '—'}
                                    </div>
                                    <div className="text-xs text-muted-foreground mt-1">
                                        <PavilionTemperatureDelta indoor={sensorsOnline && !historicalAt ? temperature : undefined} measuredAt={climate?.temperatureUpdatedAt} outdoor={outdoorTemperature} />
                                    </div>
                                </div>
                                <div className="p-3 bg-secondary/80 rounded-lg flex flex-col items-center justify-center text-center">
                                    <Droplets className="h-5 w-5 text-blue-400 mb-2" />
                                    <div className="text-xs text-muted-foreground">Влажность</div>
                                    <div className="font-medium mt-0.5">
                                        {humidity !== undefined ? `${humidity.toFixed(1)}%` : '—'}
                                    </div>
                                    <div className="text-xs text-muted-foreground mt-1">
                                        <PavilionHumidityDelta indoor={sensorsOnline && !historicalAt ? humidity : undefined} measuredAt={climate?.humidityUpdatedAt} outdoor={outdoorTemperature} />
                                    </div>
                                </div>
                                <div className="p-3 bg-secondary/80 rounded-lg flex flex-col items-center justify-center text-center">
                                    <Hammer className={`h-5 w-5 mb-2 ${sensorsOnline ? (incidentAlarm ? 'text-red-500' : glassSensorIssue ? 'text-amber-500' : 'text-emerald-500') : 'text-muted-foreground'}`} />
                                    <div className="text-xs text-muted-foreground">Датчик стекла</div>
                                    <div className="font-medium mt-0.5">
                                        {sensorsOnline ? (incidentAlarm ? 'Тревога' : glassSensorIssue ? 'Проверить' : 'Норма') : '—'}
                                    </div>
                                </div>
                            </div>

                            <Separator />

                            {/* Real Event Log */}
                            <div>
                                <h3 className="text-sm font-medium mb-3 flex items-center gap-2">
                                    <ShieldAlert className="h-4 w-4 text-muted-foreground" />
                                    Журнал событий
                                </h3>
                                <div className="space-y-2">
                                    {!sensorsOnline ? (
                                        <div className="text-sm text-muted-foreground text-center py-4 bg-muted/50 rounded-lg">
                                            История недоступна (устройство оффлайн)
                                        </div>
                                    ) : loading ? (
                                        <div className="text-xs text-muted-foreground text-center py-3 bg-secondary/30 rounded-lg animate-pulse">
                                            Загрузка событий...
                                        </div>
                                    ) : realAlerts.length === 0 ? (
                                        <div className="text-xs text-muted-foreground text-center py-4 bg-secondary/30 rounded-lg">
                                            Событий не зафиксировано
                                        </div>
                                    ) : (
                                        realAlerts.map((alert) => (
                                            <div
                                                key={alert.id}
                                                className="flex justify-between items-center gap-3 text-sm p-2 rounded bg-secondary/50 border border-secondary"
                                            >
                                                <span
                                                    className={
                                                        alert.alarm === "alarm" || alert.alarm === "critical"
                                                            ? "text-red-500 font-medium"
                                                            : alert.alarm === "warning"
                                                            ? "text-amber-500 font-medium"
                                                            : "text-foreground"
                                                    }
                                                >
                                                    {controllerAlertMessage(alert)}
                                                </span>
                                                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                                                    {formatEventTime(alert.created_at)}
                                                </span>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
                    </TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    )
}
