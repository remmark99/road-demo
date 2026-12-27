"use client"

import { GlassEvidencePanel } from '@/components/notifications/glass-evidence'
import { EventsExport } from '@/components/notifications/events-export'
import { getAbandonedEpisode } from '@/lib/notifications/abandoned-episode'
import { getVandalismEpisode } from '@/lib/notifications/vandalism-episode'
import { VandalismEvidencePanel } from '@/components/notifications/vandalism-evidence'
import { getDoorEpisode } from '@/lib/notifications/door-episode'
import { DoorEvidencePanel } from '@/components/notifications/door-evidence'
import { PeriodFilter } from '@/components/notifications/period-filter'
import { CameraPlaceFilter } from '@/components/notifications/camera-place-filter'
import { buildCameraPlaces, buildStopPlaces, camerasOfStops, findStopPlace, filteredCameraIndexes, stopsOfCameras, notificationPeriodBounds, formatEventDuration, type NotificationPeriod, type CameraPlace } from '@/lib/notifications/feed-filters'
import { fetchStopDirectory, type BusStopProperties } from '@/lib/api/bus-stops'
import { formatCameraConfidence, binEpisodeConfidences, formatConfidencePercent, closedLyingEpisodeImage } from '@/lib/notifications/camera-evidence'
import { getTemperatureEpisode, temperatureEpisodeSummary } from '@/lib/notifications/temperature-episode'
import { getBinEpisode } from "@/lib/bin-episodes"
import { fetchEquipmentOutagesByIds, type EquipmentOutage } from "@/lib/api/equipment"
import { CAMERA_OFFLINE, CAMERA_ONLINE, getCameraOutageEpisode, getCameraOutageIds, mergeCameraLinkTypes, withoutOutageDuration } from "@/lib/notifications/camera-outage"
import { MediaLightbox, useMediaLightbox, type LightboxImage } from "@/components/notifications/media-lightbox"
import { cn } from "@/lib/utils"

import { Suspense, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { Navigation } from "@/components/navigation"
import { alertStopMapHref, controllerAlertStopMapHref } from "@/lib/equipment-map-link"
import {
  fetchAlerts,
  fetchLyingPersonEpisodes,
  ALERT_TYPE_CONFIG,
  ALERT_CATEGORIES,
  getRussianAlertMessage,
  type LyingPersonEpisode,
} from "@/lib/api/alerts"
import { fetchCameraDirectory } from "@/lib/api/cameras"
import { STOP_TRASH_OVERFLOW_ALERT_TYPES } from "@/lib/api/stop-condition-windows"
import {
  fetchControllerAlerts,
  getControllerAlertSourceLabel,
  isControllerLinkAlert,
  isRecoveryAlert,
  isGlassAlert,
  getCategoryColor,
  RECOVERY_COLOR,
  controllerAlertMessage,
  CATEGORY_LABELS,
  CATEGORY_BADGE_LABELS,
  FILTERABLE_CATEGORIES,
  CONTROLLER_LINK_CATEGORIES,
  INCIDENT_CATEGORY_ALIASES,
  type ControllerAlert,
} from "@/lib/api/controller-alerts"
import { controllerKindFilter, feedKindShows, feedKindTypes, pruneForFeedKind, type FeedKind } from "@/lib/notifications/feed-kind"
import { FeedKindToggle } from "@/components/notifications/feed-kind-toggle"
import type { Alert, Camera } from "@/lib/types"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs"
import { useModuleAccess } from "@/components/providers/module-context"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import {
  Bell,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Truck,
  Snowflake,
  X,
  Filter,
  Camera as CameraIcon,
  Droplets,
  Hammer,
  TriangleAlert,
  Mountain,
  MountainSnow,
  CameraOff,
  Cloud,
  CircleDot,
  Signpost,
  LightbulbOff,
  Minus,
  Wrench,
  Sparkles,
  Thermometer,
  Activity,
  Footprints,
  User,
  Car,
  ShieldAlert,
  Baby,
  LifeBuoy,
  Flame,
  Landmark,
  BusFront,
  DoorClosed,
  DoorOpen,
  PackageSearch,
  PersonStanding,
  Route,
  Trash2,
  Cigarette,
  Dog,
  SprayCan,
  Cctv,
  MapPin,
  Wifi,
  WifiOff,
  type LucideIcon,
} from "lucide-react"
import {
  getStopComplexByCameraIndex,
  getStopComplexByLocationId,
} from "@/lib/stop-analytics-config"

const PAGE_SIZE_OPTIONS = [10, 25, 50]
const LYING_EPISODE_REFRESH_INTERVAL_MS = 30_000
const TRASH_OVERFLOW_FILTER_TYPES = [...STOP_TRASH_OVERFLOW_ALERT_TYPES]
const TRASH_OVERFLOW_FILTER_KEY = "trash-overflow"

const alertIcons: Record<string, LucideIcon> = {
  snowplow: Truck,
  camera_obstruction: CameraOff,
  snow_slush: Snowflake,
  canny: Snowflake,
  snow_windrow: Mountain,
  snow_pile: MountainSnow,
  puddle: Droplets,
  dirt: Cloud,
  open_manhole: CircleDot,
  tilted_sign: Signpost,
  dirty_sign: Signpost,
  broken_light: LightbulbOff,
  worn_marking: Minus,
  pothole: TriangleAlert,
  line_cross: Footprints,
  person_detect: User,
  vehicle_detect: Car,
  restricted_zone: ShieldAlert,
  unaccompanied_child: Baby,
  water_fall: LifeBuoy,
  fire_detect: Flame,
  park_left_item: PackageSearch,
  park_person_down: PersonStanding,
  park_fight: ShieldAlert,
  park_fire: Flame,
  park_trash_overflow: Trash2,
  trash_overflow: Trash2,
  trash_bin_overflow: Trash2,
  bin_overflow: Trash2,
  bin_full: Trash2,
  garbage_overflow: Trash2,
  stop_trash_overflow: Trash2,
  stop_bin_overflow: Trash2,
  overflowing_trash: Trash2,
  overflowing_bin: Trash2,
  trash_full: Trash2,
  park_camera_obstruction: CameraOff,
  park_light_off: LightbulbOff,
  park_vehicle_detect: Car,
  park_dirty_road: Cloud,
  transport_route_deviation: Route,
  transport_wait_overrun: Clock,
  transport_doors_not_opened: DoorClosed,
  "door-open": DoorOpen,
  open_door: DoorOpen,
  memorial_intrusion: Footprints,
  memorial_vandalism: SprayCan,
  smoking: Cigarette,
  lying_person: PersonStanding,
  abandoned_object: PackageSearch,
  dogs_without_people: Dog,
  vandalism: SprayCan,
  camera_offline: CameraOff,
  camera_online: CameraIcon,
}

type AlertTypeFilterButton = {
  key: string
  types: string[]
  label: string
  Icon: LucideIcon
}

function isTrashOverflowType(type: string) {
  return TRASH_OVERFLOW_FILTER_TYPES.includes(type as typeof STOP_TRASH_OVERFLOW_ALERT_TYPES[number])
}

function buildAlertTypeFilterButtons(types: string[], fallbackIcon: LucideIcon): AlertTypeFilterButton[] {
  const buttons: AlertTypeFilterButton[] = []
  let trashOverflowAdded = false

  for (const type of types) {
    if (isTrashOverflowType(type)) {
      if (trashOverflowAdded) continue

      const groupedTypes = TRASH_OVERFLOW_FILTER_TYPES.filter((candidate) =>
        types.includes(candidate)
      )
      const primaryType = groupedTypes[0] ?? type
      const config = ALERT_TYPE_CONFIG[primaryType]

      buttons.push({
        key: TRASH_OVERFLOW_FILTER_KEY,
        types: groupedTypes.length > 0 ? groupedTypes : [type],
        label: config?.label ?? "Переполненная урна",
        Icon: alertIcons[primaryType] || fallbackIcon,
      })
      trashOverflowAdded = true
      continue
    }

    const config = ALERT_TYPE_CONFIG[type]
    if (!config) continue

    buttons.push({
      key: type,
      types: [type],
      label: config.label,
      Icon: alertIcons[type] || fallbackIcon,
    })
  }

  return buttons
}

type DemoAlertSeed = {
  id: string
  module: "parks" | "transport"
  moduleName: string
  alertType: string
  message: string
  severity: number
  minutesAgo: number
}

const DEMO_ALERT_SEEDS: DemoAlertSeed[] = [
  {
    id: "park-left-item",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_left_item",
    message: "У детской площадки обнаружен оставленный предмет",
    severity: 0.72,
    minutesAgo: 11,
  },
  {
    id: "park-person-down",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_person_down",
    message: "На центральной аллее зафиксирован лежачий человек",
    severity: 0.91,
    minutesAgo: 17,
  },
  {
    id: "park-fight",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_fight",
    message: "У входной группы зафиксирована драка",
    severity: 0.94,
    minutesAgo: 24,
  },
  {
    id: "park-fire",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_fire",
    message: "В зоне отдыха обнаружено возгорание",
    severity: 0.98,
    minutesAgo: 31,
  },
  {
    id: "park-trash-overflow",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_trash_overflow",
    message: "Переполненная урна у павильона №2 требует уборки",
    severity: 0.53,
    minutesAgo: 42,
  },
  {
    id: "park-camera-obstruction",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_camera_obstruction",
    message: "Обзор камеры перекрыт посторонним объектом",
    severity: 0.81,
    minutesAgo: 49,
  },
  {
    id: "park-light-off",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_light_off",
    message: "На северной аллее не работает освещение",
    severity: 0.63,
    minutesAgo: 56,
  },
  {
    id: "park-vehicle-detect",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_vehicle_detect",
    message: "На пешеходной дорожке зафиксирован проезд автомобиля",
    severity: 0.76,
    minutesAgo: 68,
  },
  {
    id: "park-dirty-road",
    module: "parks",
    moduleName: "park_monitoring",
    alertType: "park_dirty_road",
    message: "На сервисной дороге парка требуется уборка покрытия",
    severity: 0.47,
    minutesAgo: 74,
  },
  {
    id: "transport-route-deviation",
    module: "transport",
    moduleName: "transport_monitoring",
    alertType: "transport_route_deviation",
    message: "Автобус маршрута №24 отклонился от согласованной трассы",
    severity: 0.79,
    minutesAgo: 14,
  },
  {
    id: "transport-wait-overrun",
    module: "transport",
    moduleName: "transport_monitoring",
    alertType: "transport_wait_overrun",
    message: "Автобус маршрута №12 превысил допустимое ожидание на остановке",
    severity: 0.58,
    minutesAgo: 27,
  },
  {
    id: "transport-doors-not-opened",
    module: "transport",
    moduleName: "transport_monitoring",
    alertType: "transport_doors_not_opened",
    message: "Автобус маршрута №8 не открыл двери на остановочном пункте",
    severity: 0.58,
    minutesAgo: 36,
  },
]
const DEMO_ALERT_BASE_TIME = Date.now()

// ── Shared helpers ──────────────────────────────────────────────────────
  const formatBinTime = (value: string) => new Date(value).toLocaleString("ru-RU", {
    timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
  })

function formatTime(dateStr: string) {
  const date = new Date(dateStr)
  return date.toLocaleString("ru-RU", {
    timeZone: "Asia/Yekaterinburg",
    year: "numeric",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function formatTimeAgo(dateStr: string) {
  const date = new Date(dateStr)
  const now = new Date()
  const diff = now.getTime() - date.getTime()
  const minutes = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)

  if (minutes < 60) return `${minutes} мин. назад`
  if (hours < 24) return `${hours} ч. назад`
  if (days < 7) return `${days} дн. назад`
  return formatTime(dateStr)
}



function isDemoAlert(alert: Alert) {
  return alert.id.startsWith("demo-")
}

function getMetadataString(
  metadata: Alert["metadata"],
  keys: readonly string[]
) {
  if (!metadata) return null

  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === "string" && value.trim()) {
      return value.trim()
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value)
    }
  }

  return null
}

function getLyingPersonEpisodeId(alert: Alert) {
  if (alert.alert_type !== "lying_person") return null
  return getMetadataString(alert.metadata, ["episode_id"])
}

function versionEpisodeImage(imageUrl: string, updatedAt: string) {
  const separator = imageUrl.includes("?") ? "&" : "?"
  return `${imageUrl}${separator}v=${encodeURIComponent(updatedAt)}`
}

/**
 * Рамка для медиа с неизвестными пропорциями: кадр вписывается целиком
 * (object-contain), свободное место заполняет размытая копия кадра.
 */
function MediaFrame({
  className = "h-[240px] sm:h-[300px]",
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-lg bg-muted ${className}`}
    >
      {children}
    </div>
  )
}

function MediaPhoto({ src, alt, onExpand }: { src: string; alt: string; onExpand?: () => void }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        loading="lazy"
        decoding="async"
        alt=""
        aria-hidden
        className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-40 blur-xl"
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        loading="lazy"
        decoding="async"
        alt={alt}
        className={cn(
          "relative h-full w-full object-contain",
          onExpand && "cursor-zoom-in"
        )}
        onClick={(event) => {
          event.stopPropagation()
          onExpand?.()
        }}
      />
    </>
  )
}

function getStopCameraIndexCandidates(cameraIndex: number | null) {
  if (cameraIndex === null) return []

  const candidates = [cameraIndex]
  if (cameraIndex >= 10000) {
    candidates.push(cameraIndex - 10000)
  }

  return candidates
}

function getCameraDetail(cameraIndex: number | null) {
  if (cameraIndex === null) return "камера не указана"
  const normalizedIndex = cameraIndex >= 10000 ? cameraIndex - 10000 : cameraIndex
  return `камера ${normalizedIndex}`
}

function getAlertLocationId(alert: Alert) {
  const metadataLocation = getMetadataString(alert.metadata, [
    "location_id",
    "locationId",
    "stop_location_id",
  ])
  if (metadataLocation) return metadataLocation

  for (const cameraIndex of getStopCameraIndexCandidates(alert.camera_index)) {
    const complex = getStopComplexByCameraIndex(cameraIndex)
    if (complex) {
      return complex.locationId
    }
  }

  return null
}

function getAlertStopDisplay(alert: Alert) {
  if (alert.module_name === "memorials") {
    return { label: "Вечный огонь", detail: alert.source_video || "" }
  }
  // Массовое отключение оборудования: одно уведомление на много остановок.
  if (getMetadataString(alert.metadata, ["scope"]) === "mass") {
    const stopCount = getMetadataString(alert.metadata, ["stop_count"])
    return {
      label: "Несколько остановок",
      detail: stopCount ? `остановок: ${stopCount}` : "массовое отключение",
    }
  }

  const locationId = getAlertLocationId(alert)
  const locationComplex = getStopComplexByLocationId(locationId)
  const cameraComplex = getStopCameraIndexCandidates(alert.camera_index)
    .map((cameraIndex) => getStopComplexByCameraIndex(cameraIndex))
    .find(Boolean)
  const complex = locationComplex ?? cameraComplex ?? null
  const cameraDetail = getCameraDetail(alert.camera_index)

  if (complex) {
    return {
      label: complex.stopName,
      detail: `${complex.locationId} · ${cameraDetail}`,
    }
  }

  if (locationId) {
    return {
      label: `Остановка ${locationId}`,
      detail: cameraDetail,
    }
  }

  return {
    label: alert.camera_index === null ? "Остановка не указана" : "Остановка не определена",
    detail: cameraDetail,
  }
}

type QueryReader = {
  get(name: string): string | null
  getAll(name: string): string[]
}

function getQueryValues(searchParams: QueryReader, names: string[]) {
  return names
    .flatMap((name) => {
      const repeatedValues = searchParams.getAll(name)
      const fallbackValue = searchParams.get(name)

      return repeatedValues.length > 0 ? repeatedValues : fallbackValue ? [fallbackValue] : []
    })
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean)
}

function getQueryNumberValues(searchParams: QueryReader, names: string[]) {
  return Array.from(
    new Set(
      getQueryValues(searchParams, names)
        .map((value) => Number.parseInt(value, 10))
        .filter((value) => Number.isFinite(value))
    )
  )
}

// ── Pagination component ────────────────────────────────────────────────
function Pagination({
  page,
  totalPages,
  onPageChange,
}: {
  page: number
  totalPages: number
  onPageChange: (p: number) => void
}) {
  if (totalPages <= 1) return null
  return (
    <div className="flex items-center justify-between mt-6">
      <div className="text-sm text-muted-foreground">
        Страница {page + 1}
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={page === 0}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft className="h-4 w-4 mr-1" />
          Назад
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= totalPages - 1}
          onClick={() => onPageChange(page + 1)}
        >
          Вперёд
          <ChevronRight className="h-4 w-4 ml-1" />
        </Button>
      </div>
    </div>
  )
}

// ── Results header with count + page size ───────────────────────────────
function ResultsHeader({
  total,
  loading,
  pageSize,
  setPageSize,
}: {
  total: number
  loading: boolean
  pageSize: number
  setPageSize: (v: number) => void
}) {
  return (
    <div className="flex items-center justify-between mb-4">
      <div className="text-sm text-muted-foreground">
        {loading ? (
          "Загрузка..."
        ) : (
          <>
            Показано:{" "}
            <span className="font-medium text-foreground">{countLabel(total, ["уведомление", "уведомления", "уведомлений"])}</span>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">На странице:</span>
        <Select
          value={pageSize.toString()}
          onValueChange={(v) => setPageSize(parseInt(v))}
        >
          <SelectTrigger className="w-20 h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZE_OPTIONS.map((size) => (
              <SelectItem key={size} value={size.toString()}>
                {size}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

interface OutageCamera {
  cameraIndex: number
  label: string
  detail: string
  startedAt: string | null
  endedAt: string | null
  open: boolean | null
}

function findCameraPlace(places: CameraPlace[], cameraIndex: number | null, stopsModule: boolean) {
  if (cameraIndex === null) return undefined
  return places.find((place) => place.cameraIndexes.includes(cameraIndex)
    || (stopsModule && place.cameraIndexes.some((index) => index >= 10000 && index - 10000 === cameraIndex)))
}

/** Камеры одного уведомления об отключении: какие, где и вернулись ли. */
function describeOutageCameras(alert: Alert, outages: Map<number, EquipmentOutage>, places: CameraPlace[]): OutageCamera[] {
  const rows = getCameraOutageIds(alert).map((id) => outages.get(id)).filter((row): row is EquipmentOutage => !!row)
  const listed = Array.isArray(alert.metadata?.device_ids)
    ? (alert.metadata.device_ids as unknown[]).filter((id): id is number => typeof id === "number")
    : []
  const ids = Array.from(new Set([...listed, ...rows.map((row) => row.equipment_id)]))
  return ids.map((cameraIndex) => {
    const row = rows.find((item) => item.equipment_id === cameraIndex)
    const place = findCameraPlace(places, cameraIndex, alert.module_name === "stops")
    return {
      cameraIndex,
      label: place?.label ?? `Камера ${cameraIndex}`,
      detail: place?.detail ?? "",
      startedAt: row?.started_at ?? null,
      endedAt: row?.ended_at ?? null,
      open: row ? !row.ended_at : null,
    }
  }).sort((a, b) => Number(b.open === true) - Number(a.open === true)
    || a.label.localeCompare(b.label, "ru", { numeric: true }) || a.cameraIndex - b.cameraIndex)
}

function countLabel(n: number, forms: [string, string, string]) {
  const form = n % 10 === 1 && n % 100 !== 11 ? forms[0]
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? forms[1] : forms[2]
  return `${n} ${form}`
}

/** Вместо «Несколько остановок» — сами остановки. */
function outageStopDisplay(cameras: OutageCamera[]) {
  const names = Array.from(new Set(cameras.map((camera) => camera.label)))
  const label = names.length <= 2 ? names.join(", ") : `${names[0]}, ${names[1]} и ещё ${names.length - 2}`
  return { label, detail: `${countLabel(cameras.length, ["камера", "камеры", "камер"])} · ${countLabel(names.length, ["остановка", "остановки", "остановок"])}` }
}

function OutageCamerasPanel({ message, cameras }: { message: string; cameras: OutageCamera[] }) {
  return (
    <div className="mt-4 border-t pt-4 text-sm">
      <p className="mb-3 text-muted-foreground">{message}</p>
      <div className="divide-y rounded-lg border">
        {cameras.map((camera) => (
          <div key={camera.cameraIndex} className="grid grid-cols-1 gap-1 p-3 md:grid-cols-12 md:items-center md:gap-4">
            <div className="min-w-0 md:col-span-5">
              <div className="truncate font-medium">{camera.label}</div>
              <div className="truncate text-xs text-muted-foreground">
                {[camera.detail, `камера ${camera.cameraIndex}`].filter(Boolean).join(" · ")}
              </div>
            </div>
            <div className="md:col-span-2">
              {camera.open === null ? (
                <Badge variant="outline" className="text-muted-foreground">Нет данных</Badge>
              ) : (
                <Badge
                  variant="outline"
                  className={camera.open
                    ? "border-red-500/40 bg-red-500/10 text-red-500 dark:text-red-400"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"}
                >
                  {camera.open ? "Не в сети" : "Снова в сети"}
                </Badge>
              )}
            </div>
            <div className="text-muted-foreground md:col-span-5">
              {camera.startedAt && (
                <>
                  {formatTime(camera.startedAt)} — {camera.open ? "продолжается" : formatTime(camera.endedAt as string)}
                  {" · "}
                  {formatEventDuration(camera.startedAt, camera.endedAt ?? new Date().toISOString())}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════════════
// Camera Alerts Tab
// ═══════════════════════════════════════════════════════════════════════
function CameraAlertsTab({ cameras, stops, places, period, onPeriodChange, selectedCameras, onSelectedCamerasChange: setSelectedCameras }: { cameras: Camera[]; stops: BusStopProperties[]; places: CameraPlace[]; period: NotificationPeriod; onPeriodChange: (value: NotificationPeriod) => void; selectedCameras: number[]; onSelectedCamerasChange: (value: number[]) => void }) {
  const searchParams = useSearchParams()
  const querySelectedTypes = useMemo(
    () => getQueryValues(searchParams, ["type", "types"]),
    [searchParams]
  )
  const initialAlertId = searchParams.get("alertId")
  const queryStopId = useMemo(() => {
    const raw = Number(searchParams.get("stop"))
    return Number.isInteger(raw) && raw > 0 ? raw : null
  }, [searchParams])
  const { hasModule, modules } = useModuleAccess()
  const sourceModule = modules.length === 1 && modules[0] === "memorials"
    ? "memorials"
    : searchParams.get("module") || undefined
  const hasRoads = hasModule("roads")
  const hasShore = hasModule("shore")
  const hasParks = hasModule("parks")
  const hasTransport = hasModule("transport")
  const hasStops = hasModule("stops")
  const hasMemorials = hasModule("memorials")

  const [selectedTypes, setSelectedTypes] = useState<string[]>(querySelectedTypes)
  const [repairShortcutSelected, setRepairShortcutSelected] = useState(false)
  const [selectedKind, setFeedKind] = useState<FeedKind>(() => {
    const kind = searchParams.get("kind")
    return kind === "all" || kind === "events" || kind === "equipment" ? kind : "events"
  })
  const feedKind = hasStops ? selectedKind : 'events'
  const [cameraSearch, setCameraSearch] = useState('')
  const effectiveCameras = useMemo(() => filteredCameraIndexes(places, cameraSearch, selectedCameras), [places, cameraSearch, selectedCameras])
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [lyingPersonEpisodes, setLyingPersonEpisodes] = useState<
    LyingPersonEpisode[]
  >([])
  const [cameraOutages, setCameraOutages] = useState<Map<number, EquipmentOutage>>(() => new Map())
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(25)
  const [expandedId, setExpandedId] = useState<string | null>(initialAlertId)
  const [episodeRefreshTick, setEpisodeRefreshTick] = useState(0)
  // Фоновое обновление раз в 30 с не должно менять список на спиннер:
  // страница схлопывается и прокрутка улетает наверх.
  const lastRefreshTick = useRef(episodeRefreshTick)
  const scrolledToAlert = useRef(false)
  const { lightboxProps, openLightbox } = useMediaLightbox()
  useEffect(() => {
    // Refresh even an empty feed so the first incident appears without a reload.
    if (!hasStops && !hasMemorials) return
    const timer = window.setInterval(
      () => setEpisodeRefreshTick((current) => current + 1),
      LYING_EPISODE_REFRESH_INTERVAL_MS
    )
    return () => window.clearInterval(timer)
  }, [hasStops, hasMemorials])

  useEffect(() => {
    if (initialAlertId && !loading && !scrolledToAlert.current) {
      scrolledToAlert.current = true
      const timer = setTimeout(() => {
        const element = document.getElementById(`alert-${initialAlertId}`)
        if (element) {
          element.scrollIntoView({ behavior: "smooth", block: "center" })
        }
      }, 150)
      return () => clearTimeout(timer)
    }
  }, [initialAlertId, loading])

  const allowedTypes = useMemo(() => {
    const types: string[] = []
    if (hasRoads) {
      types.push(
        ...ALERT_CATEGORIES.equipment.types,
        ...ALERT_CATEGORIES.cleaning.types,
        ...ALERT_CATEGORIES.repair.types
      )
    }
    if (hasShore) {
      types.push(
        ...ALERT_CATEGORIES.shore_security.types,
        ...ALERT_CATEGORIES.shore_safety.types
      )
    }
    if (hasParks) {
      types.push(...ALERT_CATEGORIES.park_monitoring.types)
    }
    if (hasTransport) {
      types.push(...ALERT_CATEGORIES.transport_monitoring.types)
    }
    if (hasMemorials) types.push(...ALERT_CATEGORIES.memorials.types)
    if (hasStops) {
      types.push(
        ...ALERT_CATEGORIES.bus_stop_monitoring.types,
        ...ALERT_CATEGORIES.bus_stop_equipment.types
      )
    }
    return types
  }, [hasMemorials, hasParks, hasRoads, hasShore, hasStops, hasTransport])

  const repairTypes = ALERT_CATEGORIES.repair.types
  const effectiveSelectedTypes = useMemo(
    () =>
      repairShortcutSelected && hasRoads
        ? Array.from(new Set([...selectedTypes, ...repairTypes])).filter(type => allowedTypes.includes(type))
        : selectedTypes.filter(type => allowedTypes.includes(type)),
    [repairShortcutSelected, repairTypes, selectedTypes, allowedTypes, hasRoads]
  )
  const feedTypes = useMemo(
    () =>
      feedKindTypes(
        effectiveSelectedTypes.length > 0 ? effectiveSelectedTypes : allowedTypes,
        feedKind,
        ALERT_CATEGORIES.bus_stop_equipment.types
      ),
    [allowedTypes, effectiveSelectedTypes, feedKind]
  )
  // «Снова в сети» не выводится отдельной строкой: оно закрывает событие «не в сети».
  const requestTypes = useMemo(() => mergeCameraLinkTypes(feedTypes), [feedTypes])

  useEffect(() => { setPage(0) }, [period.from, period.to, period.start, period.end])

  useEffect(() => {
    const background = lastRefreshTick.current !== episodeRefreshTick
    lastRefreshTick.current = episodeRefreshTick
    if (!background) setLoading(true)
    let bounds
    try { bounds = notificationPeriodBounds(period) } catch {
      setAlerts([]); setLyingPersonEpisodes([]); setTotal(0); setLoading(false); return
    }
    const request =
      requestTypes.length === 0
        ? Promise.resolve({ alerts: [], total: 0, hasMore: false })
        : fetchAlerts({
            types: requestTypes,
            ...bounds,
            cameraIndexes: effectiveCameras,
            moduleName: sourceModule,
            limit: pageSize,
            countExact: false,
            offset: page * pageSize,
          })

    let cancelled = false

    request.then(async (result) => {
      const episodeIds = Array.from(
        new Set(
          result.alerts
            .map(getLyingPersonEpisodeId)
            .filter((id): id is string => id !== null)
        )
      )
      const [episodes, outages] = await Promise.all([
        fetchLyingPersonEpisodes(episodeIds),
        fetchEquipmentOutagesByIds(result.alerts.flatMap(getCameraOutageIds)),
      ])

      if (cancelled) return

      setAlerts(result.alerts)
      setLyingPersonEpisodes(episodes)
      setCameraOutages(new Map(outages.map((outage) => [outage.id, outage])))
      setTotal(result.total)
      setLoading(false)
    })

    return () => {
      cancelled = true
    }
  }, [
    requestTypes,
    effectiveCameras,
    period.from,
    period.to,
    period.start,
    period.end,
    sourceModule,
    page,
    pageSize,
    episodeRefreshTick,
  ])

  const totalPages = Math.ceil(total / pageSize)

  const toggleTypes = (types: readonly string[]) => {
    setLoading(true)
    setPage(0)
    if (types.some((type) => repairTypes.includes(type))) {
      setRepairShortcutSelected(false)
    }
    const typeSet = new Set(types)
    setSelectedTypes((prev) =>
      types.some((type) => prev.includes(type))
        ? prev.filter((type) => !typeSet.has(type))
        : Array.from(new Set([...prev, ...types]))
    )
  }

  const toggleType = (type: string) => {
    toggleTypes([type])
  }

  const toggleRepairShortcut = () => {
    setLoading(true)
    setPage(0)
    setRepairShortcutSelected((prev) => !prev)
  }

  const changeFeedKind = (kind: FeedKind) => {
    setLoading(true)
    setPage(0)
    setFeedKind(kind)
    setSelectedTypes((prev) => pruneForFeedKind(prev, kind, ALERT_CATEGORIES.bus_stop_equipment.types))
    if (kind === 'equipment') setRepairShortcutSelected(false)
  }
  const showEvents = feedKindShows(feedKind, false)
  const showEquipment = feedKindShows(feedKind, true)

  const clearFilters = () => {
    setLoading(true)
    setPage(0)
    setSelectedTypes([])
    setRepairShortcutSelected(false)
    setFeedKind('events')
    setSelectedCameras([])
    setCameraSearch('')
  }

  const hasFilters =
    selectedTypes.length > 0 || repairShortcutSelected || feedKind !== 'events' || selectedCameras.length > 0 || !!cameraSearch
  const onlineCameras = cameras.filter((c) => c.status === "online")
  const demoAlerts = useMemo<Alert[]>(() => {
    const resolveCameraIndex = (module: DemoAlertSeed["module"]) => {
      return (
        onlineCameras.find((camera) => camera.module === module)?.cameraIndex ??
        cameras.find((camera) => camera.module === module)?.cameraIndex ??
        onlineCameras[0]?.cameraIndex ??
        cameras[0]?.cameraIndex ??
        null
      )
    }

    return DEMO_ALERT_SEEDS
      .filter((seed) => (seed.module === "parks" ? hasParks : hasTransport))
      .map((seed) => {
        const timestamp = new Date(
          DEMO_ALERT_BASE_TIME - seed.minutesAgo * 60 * 1000
        ).toISOString()

        return {
          id: `demo-${seed.id}`,
          module_name: seed.moduleName,
          alert_type: seed.alertType,
          severity: seed.severity,
          message: seed.message,
          metadata: { demo: true },
          timestamp,
          video_timestamp: 0,
          source_video: `demo://${seed.id}`,
          clip_path: null,
          created_at: timestamp,
          camera_index: resolveCameraIndex(seed.module),
        }
      })
  }, [cameras, hasParks, hasTransport, onlineCameras])
  const filteredDemoAlerts = useMemo(
    () =>
      demoAlerts.filter((alert) => {
        const typeMatches = requestTypes.includes(alert.alert_type)
        const cameraMatches =
          effectiveCameras === undefined ||
          (alert.camera_index !== null && effectiveCameras.includes(alert.camera_index))
        let periodMatches = false
        try {
          const { fromInclusive, toExclusive } = notificationPeriodBounds(period)
          periodMatches = (!fromInclusive || alert.timestamp >= fromInclusive) && (!toExclusive || alert.timestamp < toExclusive)
        } catch { /* Invalid period has no results. */ }
        return typeMatches && cameraMatches && periodMatches && (!sourceModule || alert.module_name === sourceModule)
      }),
    [demoAlerts, sourceModule, requestTypes, effectiveCameras, period.from, period.to, period.start, period.end]
  )
  const visibleAlerts = useMemo(
    () => [...alerts, ...(page === 0 ? filteredDemoAlerts : [])],
    [alerts, filteredDemoAlerts, page]
  )
  const lyingPersonEpisodesById = useMemo(
    () => new Map(lyingPersonEpisodes.map((episode) => [episode.id, episode])),
    [lyingPersonEpisodes]
  )

  return (
    <>
      {/* Filters */}
      <Card className="mb-6">
        <div className="p-4 pb-3">
          <div className="text-base font-semibold flex items-center gap-2">
            <Filter className="h-4 w-4" />
            Фильтры
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={clearFilters}
              >
                <X className="h-3 w-3 mr-1" />
                Сбросить
              </Button>
            )}
          </div>
        </div>
        <CardContent className="space-y-4 pt-0">
          {hasStops && (
            <>
              <FeedKindToggle value={feedKind} onChange={changeFeedKind} />
              <Separator />
            </>
          )}

          {hasRoads && showEvents && (
            <>
              {/* Спецтехника */}
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Truck className="h-4 w-4 text-blue-400" />
                  Спецтехника
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.equipment.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || Snowflake
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                  <Button
                    variant={repairShortcutSelected ? "default" : "outline"}
                    size="sm"
                    className="gap-2"
                    onClick={toggleRepairShortcut}
                  >
                    <Wrench className="h-3.5 w-3.5" />
                    Ремонтная техника
                  </Button>
                </div>
              </div>

              <Separator />

              {/* Ремонт */}
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Wrench className="h-4 w-4 text-orange-400" />
                  Ремонт
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.repair.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || Snowflake
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />

              {/* Уборка */}
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-cyan-400" />
                  Уборка
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.cleaning.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || Snowflake
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {hasShore && showEvents && (
            <>
              {/* Охрана периметра */}
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-amber-500" />
                  Охрана периметра
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.shore_security.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || Snowflake
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />

              {/* Безопасность людей */}
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <LifeBuoy className="h-4 w-4 text-red-500" />
                  Безопасность людей
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.shore_safety.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || Snowflake
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {hasParks && showEvents && (
            <>
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-emerald-400" />
                  Безопасный парк
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.park_monitoring.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || ShieldAlert
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {hasTransport && showEvents && (
            <>
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <BusFront className="h-4 w-4 text-sky-400" />
                  Контроль транспорта
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.transport_monitoring.types.map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || BusFront
                    const isSelected = selectedTypes.includes(type)
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleType(type)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {showEvents && [
            { visible: hasMemorials, category: ALERT_CATEGORIES.memorials, GroupIcon: Landmark },
            { visible: hasStops, category: ALERT_CATEGORIES.bus_stop_monitoring, GroupIcon: BusFront },
          ].map(({ visible, category, GroupIcon }) => visible && (
            <div key={category.label} className="space-y-4">
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <GroupIcon className="h-4 w-4 text-amber-400" />
                  {category.label}
                </div>
                <div className="flex flex-wrap gap-2">
                  {buildAlertTypeFilterButtons(category.types, GroupIcon).map((filter) => {
                    const isSelected = filter.types.some((type) => selectedTypes.includes(type))
                    const Icon = filter.Icon

                    return (
                      <Button
                        key={filter.key}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleTypes(filter.types)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {filter.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </div>
          ))}

          {hasStops && showEquipment && (
            <>
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Cctv className="h-4 w-4 text-red-400" />
                  Оборудование остановок
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALERT_CATEGORIES.bus_stop_equipment.types.filter((type) => type !== CAMERA_ONLINE).map((type) => {
                    const config = ALERT_TYPE_CONFIG[type]
                    if (!config) return null
                    const Icon = alertIcons[type] || CameraIcon
                    // Одна кнопка на отключение: «снова в сети» входит в него.
                    const types = type === CAMERA_OFFLINE ? [CAMERA_OFFLINE, CAMERA_ONLINE] : [type]
                    const isSelected = types.some((item) => selectedTypes.includes(item))
                    return (
                      <Button
                        key={type}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleTypes(types)}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {config.label}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          <CameraPlaceFilter places={places}
            directoryTitle={hasMemorials ? "Места установки камер" : undefined}
            searchPlaceholder={hasMemorials ? "Название места, адрес или ракурс" : undefined}
            query={cameraSearch} selected={selectedCameras}
            onQueryChange={value => { setPage(0); setCameraSearch(value) }}
            onSelectionChange={value => { setPage(0); setSelectedCameras(value) }} />
        </CardContent>
      </Card>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter value={period} onChange={onPeriodChange} />
        <EventsExport channel="cameras" period={period} filters={{module:sourceModule,types:feedTypes.join(','),cameras:selectedCameras.join(','),search:cameraSearch}} />
      </div>

      <ResultsHeader
        total={alerts.length}
        loading={loading}
        pageSize={pageSize}
        setPageSize={(value) => {
          setLoading(true)
          setPage(0)
          setPageSize(value)
        }}
      />

      {/* Alert rows */}
      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : visibleAlerts.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Bell className="h-12 w-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground">
              {sourceModule === "memorials" ? "За выбранный период нет событий по мемориалу" : "Нет уведомлений"}
            </p>
            {hasFilters && (
              <Button variant="link" size="sm" onClick={clearFilters}>
                Сбросить фильтры
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {/* Table header */}
          <div className="hidden md:grid md:grid-cols-12 gap-4 px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wider">
            <div className="col-span-2">Время</div>
            <div className="col-span-2">Тип</div>
            <div className="col-span-2">{hasMemorials ? "Место" : "Остановка"}</div>
            <div className="col-span-4">Сообщение</div>
            <div className="col-span-1">Точность</div>
            <div className="col-span-1"></div>
          </div>

          {visibleAlerts.map((alert) => {
            const config = ALERT_TYPE_CONFIG[alert.alert_type] || {
              label: "Неизвестное событие",
              color: "text-muted-foreground bg-muted",
            }
            const Icon = alertIcons[alert.alert_type] || Snowflake
            const demoAlert = isDemoAlert(alert)
            const isExpanded = expandedId === alert.id
            const isHighlighted = alert.id === initialAlertId
            const place = findCameraPlace(places, alert.camera_index, alert.module_name === 'stops')
            const outageCameras = alert.alert_type === CAMERA_OFFLINE ? describeOutageCameras(alert, cameraOutages, places) : []
            const outageList = outageCameras.length > 1 ? outageCameras : null
            const stopDisplay = outageList ? outageStopDisplay(outageList)
              : place ? { label: place.label, detail: place.detail } : getAlertStopDisplay(alert)
            const matchesFilteredCamera = selectedCameras.length === 1 && alert.camera_index !== null && (
              alert.camera_index === selectedCameras[0] ||
              (Math.max(alert.camera_index, selectedCameras[0]) >= 10000 && Math.abs(alert.camera_index - selectedCameras[0]) === 10000)
            )
            const stopMapHref = alert.module_name !== "memorials" && !demoAlert && !outageList
              ? alertStopMapHref(
                  {
                    cameraIndex: alert.camera_index,
                    placeKey: place?.key,
                    locationId: getAlertLocationId(alert),
                    explicitStopId: alert.id === initialAlertId || matchesFilteredCamera ? queryStopId : null,
                  },
                  stops,
                )
              : null
            const message = getRussianAlertMessage(alert, config.label)
            const episodeId = getLyingPersonEpisodeId(alert)
            const episode = episodeId
              ? lyingPersonEpisodesById.get(episodeId)
              : undefined
            const episodeIsOpen = episode?.status === "open"
            const abandonedEpisode = getAbandonedEpisode(alert)
            const vandalismEpisode = getVandalismEpisode(alert)
            const doorEpisode = getDoorEpisode(alert)
            // Прогон сохранённой записи — разовая проверка: у неё нет «продолжается» и длительности.
            const binEpisode = getBinEpisode(alert) || abandonedEpisode || doorEpisode
              || (vandalismEpisode && !vandalismEpisode.replay ? vandalismEpisode : null)
            // Boundary scores exist for bin episodes only (abandoned reuses the
            // same shape); they come from our trained classifier, not the VLM.
            const binConfidence = binEpisode ? binEpisodeConfidences(alert) : null
            const outageEpisode = getCameraOutageEpisode(alert, cameraOutages)
            const outageIsOpen = outageEpisode?.status === "open"
            const shownMessage = outageEpisode ? withoutOutageDuration(message) : message
            const timedEvent = binEpisode || episode || outageEpisode
            const shownStart = binEpisode ? binEpisode.object_first_seen_at || binEpisode.started_at
              : outageEpisode ? outageEpisode.started_at : alert.timestamp
            // Раскрывать есть смысл, только когда есть что показать: фото или видео.
            // Массовое отключение раскрывается в список камер и остановок.
            const expandable = !demoAlert && !!(binEpisode || vandalismEpisode || doorEpisode || episode || alert.clip_path || outageList)
            const duration = timedEvent && (binEpisode?.object_first_seen_at || timedEvent.started_at) ? formatEventDuration(binEpisode?.object_first_seen_at || timedEvent.started_at,
              timedEvent.status === 'open' ? new Date().toISOString() : timedEvent.ended_at || timedEvent.last_seen_at) : ['bin_full', 'lying_person', 'abandoned_object'].includes(alert.alert_type) ? 'не определена' : null

            return (
              <Card
                id={`alert-${alert.id}`}
                key={alert.id}
                className={`transition-all duration-300 hover:border-primary/50 ${
                  expandable ? "cursor-pointer" : "cursor-default"
                } ${isExpanded ? "border-primary" : ""} ${
                  isHighlighted
                    ? "ring-2 ring-primary ring-offset-2 ring-offset-background shadow-[0_0_15px_rgba(59,130,246,0.35)] dark:shadow-[0_0_15px_rgba(255,255,255,0.15)] border-primary"
                    : ""
                }`}
                onClick={() =>
                  expandable ? setExpandedId(isExpanded ? null : alert.id) : undefined
                }
              >
                <CardContent className="p-4">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                    <div className="md:col-span-2 flex items-center gap-2 text-sm">
                      <Clock className="h-4 w-4 text-muted-foreground md:hidden" />
                      <div className="min-w-0">
                        {/* Эпизод показываем так же, как обычное событие: «N назад» и под ним дата — только от начала эпизода. */}
                        <div className="text-muted-foreground md:text-foreground">{formatTimeAgo(shownStart)}</div>
                        <div className="text-xs text-muted-foreground">
                          {binEpisode || outageEpisode ? `Начало: ${formatTime(shownStart)}` : formatTime(shownStart)}
                        </div>
                      </div>
                    </div>

                    <div className="md:col-span-2 min-w-0">
                      <Badge
                        className={`max-w-full gap-1.5 overflow-hidden ${config.color}`}
                      >
                        <Icon className="h-3 w-3" />
                        <span className={alert.module_name === "memorials" ? "whitespace-normal" : "truncate"}>{config.label}</span>
                      </Badge>
                    </div>

                    <div className="md:col-span-2 min-w-0 text-sm">
                      <div className="flex items-center gap-1.5 text-muted-foreground md:hidden">
                        {alert.module_name === "memorials" ? <Landmark className="h-4 w-4" /> : <BusFront className="h-4 w-4" />}
                        <span>{alert.module_name === "memorials" ? "Место" : "Остановка"}</span>
                      </div>
                      <div className={alert.module_name === "memorials" ? "font-medium" : "font-medium truncate"}>
                        {stopDisplay.label}
                      </div>
                      <div className="text-xs text-muted-foreground truncate">
                        {stopDisplay.detail}
                      </div>
                      {stopMapHref && (
                        <Link
                          href={stopMapHref}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                        >
                          <MapPin className="h-3 w-3 shrink-0" />
                          На карте
                        </Link>
                      )}
                    </div>

                    <div className="md:col-span-4 min-w-0 text-sm">
                      <div className="truncate">{shownMessage}</div>
                      {vandalismEpisode?.replay && (
                        <div className="mt-1"><Badge variant="outline" className="text-xs">Проверка по записи</Badge></div>
                      )}
                      {binEpisode && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Badge variant="outline">
                            {binEpisode.status === "open" ? "Продолжается" : "Завершено"}
                          </Badge>
                          <span title={binConfidence?.end != null && binConfidence.samples
                            ? `Среднее по ${binConfidence.samples} наблюдениям` : undefined}>
                            {binEpisode.ended_at
                              ? `Завершено: ${formatBinTime(binEpisode.ended_at)}${binConfidence?.end != null ? ` · уверенность ${formatConfidencePercent(binConfidence.end)}` : ''}`
                              : `Последнее обнаружение: ${formatBinTime(binEpisode.last_seen_at)}`}
                          </span>
                        </div>
                      )}
                      {episode && (
                        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Badge
                            variant="outline"
                            className={
                              episodeIsOpen
                                ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                : "text-muted-foreground"
                            }
                          >
                            {episodeIsOpen ? "Продолжается" : "Завершено"}
                          </Badge>
                          <span className="truncate">
                            {formatTime(episode.started_at)} — {episodeIsOpen ? "продолжается" : formatTime(episode.ended_at || episode.last_seen_at)}
                          </span>

                        </div>
                      )}
                      {outageEpisode && (
                        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Badge
                            variant="outline"
                            className={
                              outageIsOpen
                                ? "border-red-500/40 bg-red-500/10 text-red-500 dark:text-red-400"
                                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                            }
                          >
                            {outageIsOpen ? "Продолжается" : "Снова в сети"}
                          </Badge>
                          <span className="truncate">
                            {formatTime(outageEpisode.started_at)} — {outageIsOpen ? "продолжается" : formatTime(outageEpisode.last_seen_at)}
                          </span>
                        </div>
                      )}
                      {duration && <p className="mt-2 font-medium">Длительность: {duration}{timedEvent?.status === 'open' ? ' · продолжается' : ''}</p>}
                    </div>

                    <div className="md:col-span-1">
                      <Badge variant="secondary" className="text-xs">
                        <span className="md:hidden">Точность: </span>
                        {formatCameraConfidence(alert)}
                      </Badge>
                    </div>

                    <div className="md:col-span-1 flex justify-end">
                      {!expandable ? (
                        <div className="h-4 w-4" />
                      ) : (
                        <ChevronRight
                          className={`h-4 w-4 text-muted-foreground transition-transform ${
                            isExpanded ? "rotate-90" : ""
                          }`}
                        />
                      )}
                    </div>
                  </div>

                  {isExpanded && outageList && <OutageCamerasPanel message={shownMessage} cameras={outageList} />}

                  {isExpanded && vandalismEpisode && (
                    <>
                      <VandalismEvidencePanel episode={vandalismEpisode} onExpand={openLightbox} />
                      {stopMapHref && (
                        <div className="mt-3 flex justify-end" onClick={(e) => e.stopPropagation()}>
                          <Button variant="outline" size="sm" asChild>
                            <Link href={stopMapHref}>
                              <MapPin className="h-3.5 w-3.5 mr-1.5" />
                              Открыть остановку на карте
                            </Link>
                          </Button>
                        </div>
                      )}
                    </>
                  )}

                  {isExpanded && doorEpisode && (
                    <>
                      <DoorEvidencePanel episode={doorEpisode} onExpand={openLightbox} />
                      {stopMapHref && (
                        <div className="mt-3 flex justify-end" onClick={(e) => e.stopPropagation()}>
                          <Button variant="outline" size="sm" asChild>
                            <Link href={stopMapHref}>
                              <MapPin className="h-3.5 w-3.5 mr-1.5" />
                              Открыть остановку на карте
                            </Link>
                          </Button>
                        </div>
                      )}
                    </>
                  )}

                  {isExpanded && expandable && !outageList && !vandalismEpisode && !doorEpisode && (
                    <div className="mt-4 pt-4 border-t">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {binEpisode ? (
                          (() => {
                            const binEpisodeItems = [
                              { label: abandonedEpisode ? "До — предмет оставлен" : "До — переполненная урна",
                                url: binEpisode.first_image_url || alert.clip_path,
                                time: binEpisode.first_image_at, empty: "Фото недоступно" },
                              { label: abandonedEpisode ? "После — предмет убран" : "После — очищенная урна", url: binEpisode.closed_image_url,
                                time: binEpisode.closed_image_at || binEpisode.ended_at, empty: binEpisode.status === "open" ? "Событие продолжается" : "Фото завершения недоступно" },
                            ]
                            const binEpisodeImages: LightboxImage[] = binEpisodeItems
                              .filter((item) => !!item.url)
                              .map((item) => ({ src: item.url as string, alt: item.label, label: item.label }))
                            return (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                                {binEpisodeItems.map(({ label, url, time, empty }) => <div key={label} className="space-y-1.5">
                                  <div className="text-xs font-medium text-muted-foreground">{label}</div>
                                  <MediaFrame className="h-[180px] lg:h-[200px]">
                                    {url ? (
                                      <MediaPhoto
                                        src={url}
                                        alt={label}
                                        onExpand={() => openLightbox(binEpisodeImages, url)}
                                      />
                                    ) : <div className="flex h-full items-center justify-center p-3 text-center text-xs text-muted-foreground">{empty}</div>}
                                  </MediaFrame>
                                  {time && <div className="text-xs text-muted-foreground">{formatBinTime(time)}</div>}
                                </div>)}
                              </div>
                            )
                          })()
                        ) : episode ? (
                          (() => {
                            const episodeItems = [
                              {
                                label: "До — начало события",
                                imageUrl: episode.first_image_url,
                              },
                              {
                                label: "После — событие завершено",
                                imageUrl: closedLyingEpisodeImage(episode, alert.metadata),
                              },
                            ]
                            const episodeImages: LightboxImage[] = episodeItems
                              .filter((item) => !!item.imageUrl)
                              .map((item) => ({
                                src: versionEpisodeImage(item.imageUrl as string, episode.updated_at),
                                alt: `${config.label}: ${item.label.toLowerCase()}`,
                                label: item.label,
                              }))
                            return (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
                                {episodeItems.map(({ label, imageUrl }) => {
                                  const src = imageUrl ? versionEpisodeImage(imageUrl, episode.updated_at) : null
                                  return (
                                    <div key={label} className="space-y-1.5">
                                      <div className="text-xs font-medium text-muted-foreground">
                                        {label}
                                      </div>
                                      <MediaFrame className="h-[180px] lg:h-[200px]">
                                        {src ? (
                                          <MediaPhoto
                                            src={src}
                                            alt={`${config.label}: ${label.toLowerCase()}`}
                                            onExpand={() => openLightbox(episodeImages, src)}
                                          />
                                        ) : (
                                          <div className="flex h-full w-full items-center justify-center px-3 text-center text-xs text-muted-foreground">
                                            {label.startsWith("После") ? episodeIsOpen ? "Событие продолжается" : "Фото завершения недоступно" : "Фото недоступно"}
                                          </div>
                                        )}
                                      </MediaFrame>
                                    </div>
                                  )
                                })}
                              </div>
                            )
                          })()
                        ) : (
                          <MediaFrame>
                            {alert.clip_path ? (
                              (() => {
                                const isImage =
                                  alert.clip_path &&
                                  alert.clip_path
                                    .toLowerCase()
                                    .match(/\.(jpg|jpeg|png)$/)
                                return isImage ? (
                                  <MediaPhoto
                                    src={alert.clip_path}
                                    alt={config.label}
                                    onExpand={() => openLightbox([{ src: alert.clip_path as string, alt: config.label, label: config.label }])}
                                  />
                                ) : (
                                  <video
                                    className="w-full h-full object-contain"
                                    controls
                                    preload="metadata"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <source
                                      src={alert.clip_path}
                                      type="video/mp4"
                                    />
                                  </video>
                                )
                              })()
                            ) : null}
                          </MediaFrame>
                        )}

                        <div className="space-y-3 text-sm">
                      {episode && (
                            <div className="grid grid-cols-2 gap-3 rounded-lg border p-3">
                              <div>
                                <div className="text-muted-foreground">Статус</div>
                                <div className="font-medium">
                                  {episodeIsOpen ? "Продолжается" : "Завершено"}
                                </div>
                              </div>
                              <div>
                                <div className="text-muted-foreground">Длительность</div>
                                <div className="font-medium">
                                  {duration}
                                </div>
                              </div>
                              <div className="col-span-2">
                                <div className="text-muted-foreground">Начало и завершение</div>
                                <div className="font-medium">
                                  {formatTime(episode.started_at)} — {episodeIsOpen ? "продолжается" : formatTime(episode.ended_at || episode.last_seen_at)}
                                </div>
                              </div>

                            </div>
                          )}
                          <div>
                            <div className="text-muted-foreground">
                              Остановка
                            </div>
                            <div className="font-medium">
                              {stopDisplay.label}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {stopDisplay.detail}
                            </div>
                            {stopMapHref && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="mt-2"
                                asChild
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Link href={stopMapHref}>
                                  <MapPin className="h-3.5 w-3.5 mr-1.5" />
                                  Открыть остановку на карте
                                </Link>
                              </Button>
                            )}
                          </div>
                          <div>
                            <div className="text-muted-foreground">
                              Время события
                            </div>
                            <div className="font-medium">
                              {formatTime(alert.timestamp)}
                            </div>
                          </div>
                          {alert.clip_path &&
                            !binEpisode &&
                            !episode &&
                            !alert.clip_path.toLowerCase().match(/\.(jpg|jpeg|png)$/) && (
                              <Button
                                variant="outline"
                                size="sm"
                                asChild
                                onClick={(e) => e.stopPropagation()}
                              >
                                <a
                                  href={alert.clip_path}
                                  download
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  Скачать видео
                                </a>
                              </Button>
                            )}
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <Pagination
        page={page}
        totalPages={totalPages}
        onPageChange={(nextPage) => {
          setLoading(true)
          setPage(nextPage)
        }}
      />

      {lightboxProps && <MediaLightbox {...lightboxProps} />}
    </>
  )
}

// ═══════════════════════════════════════════════════════════════════════
// Controller Alerts Tab
// ═══════════════════════════════════════════════════════════════════════
function ControllerCategoryIcon({
  category,
  className,
}: {
  category: string
  className: string
}) {
  if (category === "temperature") return <Thermometer className={className} />
  if (category === "humidity") return <Droplets className={className} />
  if ((INCIDENT_CATEGORY_ALIASES as readonly string[]).includes(category)) return <Hammer className={className} />
  if (category === "controller_offline") return <WifiOff className={className} />
  if (category === "controller_online") return <Wifi className={className} />
  return <Activity className={className} />
}

/** Категории датчиков остановки — кнопки «Что случилось» в режиме «События». */
const SENSOR_EVENT_CATEGORIES = FILTERABLE_CATEGORIES.filter(
  (key) => !(CONTROLLER_LINK_CATEGORIES as readonly string[]).includes(key)
)

/** Где произошло: остановка по bus_stop_id, иначе — что известно из самой записи. */
function getControllerAlertStopDisplay(alert: ControllerAlert, places: CameraPlace[]) {
  const place = findStopPlace(places, alert.bus_stop_id)
  if (place) return { label: place.label, detail: place.detail }
  if (alert.bus_stop_id != null) return { label: `Остановка № ${alert.bus_stop_id}`, detail: "" }
  // Массовое отключение контроллеров не принадлежит одной остановке:
  // перечень остановок — в тексте сообщения.
  if (isControllerLinkAlert(alert)) return { label: "Несколько остановок", detail: "" }
  return { label: "Остановка не указана", detail: "" }
}

function ControllerAlertsTab({ stopPlaces, period, onPeriodChange, selectedStops, onSelectedStopsChange: setSelectedStops }: { stopPlaces: CameraPlace[]; period: NotificationPeriod; onPeriodChange: (value: NotificationPeriod) => void; selectedStops: number[]; onSelectedStopsChange: (value: number[]) => void }) {
  const searchParams = useSearchParams()
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])
  const [feedKind, setFeedKind] = useState<FeedKind>(() => {
    const kind = searchParams.get("kind")
    return kind === "all" || kind === "events" || kind === "equipment" ? kind : "events"
  })
  const [stopSearch, setStopSearch] = useState('')
  const effectiveStops = useMemo(() => filteredCameraIndexes(stopPlaces, stopSearch, selectedStops), [stopPlaces, stopSearch, selectedStops])
  const kindFilter = useMemo(
    () => controllerKindFilter(selectedCategories, feedKind, CONTROLLER_LINK_CATEGORIES),
    [selectedCategories, feedKind]
  )
  const [alerts, setAlerts] = useState<ControllerAlert[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(25)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const { lightboxProps, openLightbox } = useMediaLightbox()

  useEffect(() => { setPage(0) }, [period.from, period.to, period.start, period.end])
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    let bounds
    try { bounds = notificationPeriodBounds(period) } catch {
      setAlerts([]); setTotal(0); setLoading(false); return
    }
    // Поиск остановки без совпадений или режим без категорий — показывать нечего.
    if (kindFilter.empty || (effectiveStops !== undefined && effectiveStops.length === 0)) {
      setAlerts([]); setTotal(0); setLoading(false); return
    }
    fetchControllerAlerts({
      ...bounds,
      busStopIds: effectiveStops,
      categories: kindFilter.categories,
      excludeCategories: kindFilter.excludeCategories,
      limit: pageSize,
      countExact: false,
      offset: page * pageSize,
    }).then((result) => {
      if (cancelled) return
      setAlerts(result.alerts)
      setTotal(result.total)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [effectiveStops, kindFilter, page, pageSize, period.from, period.to, period.start, period.end])

  const totalPages = Math.ceil(total / pageSize)

  const toggleCategories = (categories: readonly string[]) => {
    setLoading(true)
    setPage(0)
    setSelectedCategories((prev) =>
      categories.some((c) => prev.includes(c))
        ? prev.filter((c) => !categories.includes(c))
        : [...prev, ...categories.filter((c) => !prev.includes(c))]
    )
  }

  const changeFeedKind = (kind: FeedKind) => {
    setLoading(true)
    setPage(0)
    setFeedKind(kind)
    setSelectedCategories((prev) => pruneForFeedKind(prev, kind, CONTROLLER_LINK_CATEGORIES))
  }
  const showEvents = feedKindShows(feedKind, false)
  const showEquipment = feedKindShows(feedKind, true)

  const clearFilters = () => {
    setLoading(true)
    setPage(0)
    setSelectedCategories([])
    setFeedKind('events')
    setSelectedStops([])
    setStopSearch('')
  }

  const hasFilters =
    selectedCategories.length > 0 ||
    feedKind !== 'events' ||
    selectedStops.length > 0 ||
    !!stopSearch

  return (
    <>
      {/* Filters */}
      <Card className="mb-6">
        <div className="p-4 pb-3">
          <div className="text-base font-semibold flex items-center gap-2">
            <Filter className="h-4 w-4" />
            Фильтры
            {hasFilters && (
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs"
                onClick={clearFilters}
              >
                <X className="h-3 w-3 mr-1" />
                Сбросить
              </Button>
            )}
          </div>
        </div>
        <CardContent className="space-y-4 pt-0">
          <FeedKindToggle value={feedKind} onChange={changeFeedKind} />

          <Separator />

          {showEvents && (
            <>
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Activity className="h-4 w-4 text-amber-400" />
                  Датчики остановки
                </div>
                <div className="flex flex-wrap gap-2">
                  {SENSOR_EVENT_CATEGORIES.map((key) => {
                    const isSelected = selectedCategories.includes(key)
                    return (
                      <Button
                        key={key}
                        variant={isSelected ? "default" : "outline"}
                        size="sm"
                        className="gap-2"
                        onClick={() => toggleCategories([key])}
                      >
                        <ControllerCategoryIcon category={key} className="h-3.5 w-3.5" />
                        {CATEGORY_LABELS[key]}
                      </Button>
                    )
                  })}
                </div>
              </div>

              <Separator />
            </>
          )}

          {showEquipment && (
            <>
              <div>
                <div className="text-sm font-medium text-foreground mb-2 flex items-center gap-2">
                  <Cctv className="h-4 w-4 text-red-400" />
                  Оборудование остановок
                </div>
                <div className="flex flex-wrap gap-2">
                  {/* Одна кнопка на отключение: «снова на связи» входит в него, как у камер. */}
                  <Button
                    variant={CONTROLLER_LINK_CATEGORIES.some((c) => selectedCategories.includes(c)) ? "default" : "outline"}
                    size="sm"
                    className="gap-2"
                    onClick={() => toggleCategories(CONTROLLER_LINK_CATEGORIES)}
                  >
                    <WifiOff className="h-3.5 w-3.5" />
                    {CATEGORY_LABELS.controller_offline}
                  </Button>
                </div>
              </div>

              <Separator />
            </>
          )}

          <CameraPlaceFilter places={stopPlaces} query={stopSearch} selected={selectedStops}
            directoryTitle="Остановки" directoryDescription="Отметьте нужные остановки — в списке останутся события только их датчиков."
            onQueryChange={value => { setPage(0); setStopSearch(value) }}
            onSelectionChange={value => { setPage(0); setSelectedStops(value) }} />
        </CardContent>
      </Card>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter value={period} onChange={onPeriodChange} />
        <EventsExport channel="sensors" period={period} filters={{categories:selectedCategories.join(','),stops:(effectiveStops ?? []).join(',')}} />
      </div>

      <ResultsHeader
        total={alerts.length}
        loading={loading}
        pageSize={pageSize}
        setPageSize={(value) => {
          setLoading(true)
          setPage(0)
          setPageSize(value)
        }}
      />

      {/* Controller alert rows */}
      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : alerts.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Activity className="h-12 w-12 text-muted-foreground mb-4" />
            <p className="text-muted-foreground">Нет уведомлений от датчиков</p>
            {hasFilters && (
              <Button variant="link" size="sm" onClick={clearFilters}>
                Сбросить фильтры
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {/* Table header */}
          <div className="hidden md:grid md:grid-cols-12 gap-4 px-4 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wider">
            <div className="col-span-2">Время</div>
            <div className="col-span-2">Тип</div>
            <div className="col-span-3">Остановка</div>
            <div className="col-span-4">Что произошло</div>
            <div className="col-span-1"></div>
          </div>

          {alerts.map((alert) => {
            const categoryLabel = CATEGORY_LABELS[alert.category] || "Событие датчика"
            const temperature = getTemperatureEpisode(alert)
            const summary = temperature && temperatureEpisodeSummary(temperature)
            const recovered = isRecoveryAlert(alert)
            const message = summary?.title ?? controllerAlertMessage(alert)
            const stopDisplay = getControllerAlertStopDisplay(alert, stopPlaces)
            const stopMapHref = controllerAlertStopMapHref(alert.bus_stop_id)
            const isPhoto = !!alert.clip_path && /\.(jpg|jpeg|png|webp)$/i.test(alert.clip_path)
            const glassEpisode = alert.metadata?.glass_episode
            // У подтверждённого эпизода clip_path — первый кадр «после», он уже есть
            // среди пар «до / после»; отдельно его не показываем.
            const showClip = Boolean(alert.clip_path) && !glassEpisode
            const hasMedia = showClip || Boolean(glassEpisode)
            // Голое срабатывание контакта: кадры не сохранялись, проверки по камерам не было.
            const unverifiedGlass = isGlassAlert(alert) && !glassEpisode && !isRecoveryAlert(alert)
            const isExpanded = expandedId === alert.id
            const exactTime = formatTime(alert.created_at)
            const relativeTime = formatTimeAgo(alert.created_at)

            return (
              <Card
                key={alert.id}
                className={`transition-all duration-300 hover:border-primary/50 ${
                  hasMedia ? "cursor-pointer" : "cursor-default"
                } ${isExpanded ? "border-primary" : ""}`}
                onClick={() =>
                  hasMedia ? setExpandedId(isExpanded ? null : alert.id) : undefined
                }
              >
                <CardContent className="p-4">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
                    {/* Time */}
                    <div className="md:col-span-2 flex items-center gap-2 text-sm">
                      <Clock className="h-4 w-4 text-muted-foreground md:hidden" />
                      <div className="min-w-0">
                        <div className="text-muted-foreground md:text-foreground">
                          {relativeTime}
                        </div>
                        {relativeTime !== exactTime && (
                          <div className="text-xs text-muted-foreground">{exactTime}</div>
                        )}
                      </div>
                    </div>

                    {/* Type */}
                    <div className="md:col-span-2 min-w-0">
                      <Badge className={`max-w-full gap-1.5 overflow-hidden ${temperature?.ended_at ? RECOVERY_COLOR : getCategoryColor(alert)}`}>
                        <ControllerCategoryIcon category={alert.category} className="h-3 w-3" />
                        <span className="truncate">{CATEGORY_BADGE_LABELS[alert.category] || categoryLabel}</span>
                      </Badge>
                      {summary && <div className="mt-1 text-xs">{summary.status}</div>}
                      {!summary && recovered && !isControllerLinkAlert(alert) && (
                        <div className="mt-1 text-xs text-muted-foreground">Вернулось в норму</div>
                      )}
                    </div>

                    {/* Stop */}
                    <div className="md:col-span-3 min-w-0 text-sm">
                      <div className="flex items-center gap-1.5 text-muted-foreground md:hidden">
                        <BusFront className="h-4 w-4" />
                        <span>Остановка</span>
                      </div>
                      <div className="font-medium break-words">{stopDisplay.label}</div>
                      {stopDisplay.detail && (
                        <div className="text-xs text-muted-foreground break-words">{stopDisplay.detail}</div>
                      )}
                      {stopMapHref && (
                        <Link
                          href={stopMapHref}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                        >
                          <MapPin className="h-3 w-3 shrink-0" />
                          На карте
                        </Link>
                      )}
                    </div>

                    {/* What happened */}
                    <div className="md:col-span-4 min-w-0 text-sm">
                      <p className="break-words">{message}</p>
                      {temperature && summary && (
                        <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                          <p>Начало: {formatTime(temperature.started_at)} · {summary.startValue}</p>
                          {temperature.ended_at && <p>Завершено: {formatTime(temperature.ended_at)} · {summary.endValue}</p>}
                          <p>Длительность: {summary.duration}</p>
                        </div>
                      )}
                      {unverifiedGlass && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Кадров «до / после» нет: срабатывание не проверялось по камерам
                        </p>
                      )}
                      {glassEpisode && !isExpanded && (
                        <p className="mt-1 text-xs text-muted-foreground">
                          Есть кадры «до / после» с {glassEpisode.first_evidence?.length ?? 0} {(glassEpisode.first_evidence?.length ?? 0) === 1 ? 'камеры' : 'камер'} — раскройте строку
                        </p>
                      )}
                    </div>

                    {/* Chevron icon indicator for media */}
                    <div className="hidden md:flex md:col-span-1 justify-end items-center">
                      {hasMedia ? (
                        <ChevronRight
                          className={`h-4 w-4 text-muted-foreground transition-transform ${
                            isExpanded ? "rotate-90" : ""
                          }`}
                        />
                      ) : (
                        <div className="h-4 w-4" />
                      )}
                    </div>
                  </div>

                  {/* Expanded view when alert has image / clip */}
                  {isExpanded && <GlassEvidencePanel alert={alert} />}
                  {isExpanded && showClip && alert.clip_path && (
                    <div className="mt-4 pt-4 border-t">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <MediaFrame>
                          {isPhoto ? (
                            <MediaPhoto
                              src={alert.clip_path}
                              alt={categoryLabel}
                              onExpand={() => openLightbox([{ src: alert.clip_path as string, alt: categoryLabel, label: categoryLabel }])}
                            />
                          ) : (
                            <video
                              className="w-full h-full object-contain"
                              controls
                              preload="metadata"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <source src={alert.clip_path} type="video/mp4" />
                            </video>
                          )}
                        </MediaFrame>

                        <div className="space-y-3 text-sm">
                          <div>
                            <div className="text-muted-foreground">Остановка</div>
                            <div className="font-medium">{stopDisplay.label}</div>
                            {stopDisplay.detail && (
                              <div className="text-xs text-muted-foreground">{stopDisplay.detail}</div>
                            )}
                            {stopMapHref && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="mt-2"
                                asChild
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Link href={stopMapHref}>
                                  <MapPin className="h-3.5 w-3.5 mr-1.5" />
                                  Открыть остановку на карте
                                </Link>
                              </Button>
                            )}
                          </div>
                          <div>
                            <div className="text-muted-foreground">Источник</div>
                            <div className="font-medium">
                              {getControllerAlertSourceLabel(alert)}
                            </div>
                          </div>
                          <div>
                            <div className="text-muted-foreground">
                              Время фиксации
                            </div>
                            <div className="font-medium">
                              {formatTime(alert.created_at)}
                            </div>
                          </div>
                          <div>
                            <div className="text-muted-foreground">Что произошло</div>
                            <div className="font-medium">{message}</div>
                          </div>
                          {!isPhoto && (
                            <Button
                              variant="outline"
                              size="sm"
                              asChild
                              onClick={(e) => e.stopPropagation()}
                            >
                              <a
                                href={alert.clip_path}
                                download
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                Скачать видео
                              </a>
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <Pagination
        page={page}
        totalPages={totalPages}
        onPageChange={(nextPage) => {
          setLoading(true)
          setPage(nextPage)
        }}
      />

      {lightboxProps && <MediaLightbox {...lightboxProps} />}
    </>
  )
}

// ═══════════════════════════════════════════════════════════════════════
// Main page
// ═══════════════════════════════════════════════════════════════════════
function NotificationsContent() {
  const searchParams = useSearchParams()
  const { modules, hasModule, loading: modulesLoading } = useModuleAccess()
  const [cameras, setCameras] = useState<Camera[]>([])
  const [stops, setStops] = useState<BusStopProperties[]>([])
  const [period, setPeriod] = useState<NotificationPeriod>(() => ({ from: searchParams.get('from') || '', to: searchParams.get('to') || '', ...(searchParams.get('start') ? {start: searchParams.get('start')!, end: searchParams.get('end') || ''} : {}) }))
  const [tab, setTab] = useState(() => (searchParams.get('tab') === 'controller' ? 'controller' : 'camera'))
  const places = useMemo(() => buildCameraPlaces(cameras, stops), [cameras, stops])
  // Выбор остановки общий для «Камер» и «Датчиков»: вкладки пересоздаются при переключении и свой выбор не хранят.
  const [selectedCameras, setSelectedCameras] = useState<number[]>(() => getQueryNumberValues(searchParams, ["camera", "cameras"]))
  // null — остановки следуют за выбранными камерами; иначе их выбрали на вкладке датчиков.
  const [stopSelection, setStopSelection] = useState<number[] | null>(() => {
    if (searchParams.get('tab') !== 'controller') return null
    const stopsFromQuery = getQueryNumberValues(searchParams, ["stop", "stops"])
    return stopsFromQuery.length > 0 ? stopsFromQuery : null
  })
  const selectedStops = useMemo(() => stopSelection ?? stopsOfCameras(places, selectedCameras), [stopSelection, places, selectedCameras])
  const selectCameras = (value: number[]) => { setSelectedCameras(value); setStopSelection(null) }
  const selectStops = (value: number[]) => { setStopSelection(value); setSelectedCameras(camerasOfStops(places, value)) }
  const stopPlaces = useMemo(() => buildStopPlaces(stops), [stops])

  useEffect(() => {
    if (modulesLoading) return
    let cancelled = false
    fetchCameraDirectory(modules).then(value => { if (!cancelled) setCameras(value) }).catch(() => { if (!cancelled) setCameras([]) })
    if (modules.includes('stops')) fetchStopDirectory().then(value => { if (!cancelled) setStops(value.features.map(feature => feature.properties)) }).catch(() => { if (!cancelled) setStops([]) })
    else setStops([])
    return () => { cancelled = true }
  }, [modules, modulesLoading])

  const showStops = hasModule('stops')

  return (
    <main className="min-h-screen bg-background">
      <Navigation />

      <div className="pt-14">
        <div className="max-w-6xl mx-auto p-6">
          {/* Header */}
          <div className="mb-6">
            <h1 className="text-2xl font-semibold flex items-center gap-2">
              <Bell className="h-6 w-6 text-primary" />
              Уведомления
            </h1>
            <p className="text-muted-foreground mt-1">
              События с камер города и датчиков
            </p>
          </div>

          {/* Tabs */}
          <Tabs value={showStops ? tab : "camera"} onValueChange={setTab} className="space-y-6">
            <TabsList>
              <TabsTrigger value="camera" className="gap-2">
                <CameraIcon className="h-4 w-4" />
                Камеры
              </TabsTrigger>
              {showStops && (
                <TabsTrigger value="controller" className="gap-2">
                  <Activity className="h-4 w-4" />
                  Датчики
                </TabsTrigger>
              )}
            </TabsList>

            <TabsContent value="camera">
              <CameraAlertsTab cameras={cameras} stops={stops} places={places} period={period} onPeriodChange={setPeriod} selectedCameras={selectedCameras} onSelectedCamerasChange={selectCameras} />
            </TabsContent>

            {showStops && (
              <TabsContent value="controller">
                <ControllerAlertsTab stopPlaces={stopPlaces} period={period} onPeriodChange={setPeriod} selectedStops={selectedStops} onSelectedStopsChange={selectStops} />
              </TabsContent>
            )}
          </Tabs>
        </div>
      </div>
    </main>
  )
}

export default function NotificationsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center min-h-screen">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <NotificationsContent />
    </Suspense>
  )
}
