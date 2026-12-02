"use client"

import { preserveMapOverlays } from "@/lib/map-style-overlays"
import type { OutdoorTemperature } from "@/lib/sokol-temperature"
import { SokolTemperature } from "./sokol-temperature"

import { useCallback, useEffect, useRef, useState, useMemo } from "react"
import { createPortal } from "react-dom"
import { historicalCameras, historicalStops, type StopHistorySnapshot } from "@/lib/stop-history"
import { useMapPreference } from "@/lib/hooks/use-map-preference"
import { useStopConditions } from "@/lib/hooks/use-stop-conditions"
import { CONDITION_COLORS, CONDITION_LABELS, stopConditionAt, type ConditionLevel, type StopCondition } from "@/lib/stop-conditions"
import { MAP_MAX_BOUNDS, MIN_ZOOM, MAX_ZOOM } from "@/lib/map-bounds"
import { loadMapStyle } from "@/lib/map-style"
import maplibregl from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import { fetchCameras } from "@/lib/api/cameras"
import { fetchRoadsGeoJSON, HIGHWAY_CONFIG, type RoadsGeoJSON } from "@/lib/api/roads"
import { fetchBusStopsGeoJSON, STOP_STATUS_REFRESH_MS, toSensorsOnlyStops, type BusStopProperties, type BusStopsGeoJSON } from "@/lib/api/bus-stops"
import { ACTIVITY_STATUS_LABELS, type StopActivityStatus } from "@/lib/api/stop-activity"
import { fetchBusStopHeatmapData, fetchBusStopOccupancyHeatmapData, type BusStopHeatmapResult, type BusStopOccupancyHeatmapResult } from "@/lib/api/bus-stop-heatmap"
import { fetchParksGeoJSON } from "@/lib/api/parks"
import { fetchSmartTransportStops, SMART_TRANSPORT_MATCH_RADIUS_M, type SmartTransportStopsGeoJSON } from "@/lib/api/smart-transport-stops"
import { fetchAnchorsGeoJSON } from "@/lib/api/anchors"
import { fetchTkoSitesGeoJSON } from "@/lib/api/tko-sites"
import { SHORELINE_GEOJSON } from "@/lib/mock/shoreline"
import type { Camera, RoadStatus, AnchorsGeoJSON, TkoSitesGeoJSON, MapFocusTarget, StopEquipmentClass } from "@/lib/types"

import { VideoModal } from "./video-modal"
import { BusStopModal, type SelectedBusStop } from "./bus-stop-modal"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Checkbox } from "@/components/ui/checkbox"
import { useModuleAccess } from "@/components/providers/module-context"
import { useCity } from "@/components/providers/city-context"
import { createClient } from "@/lib/supabase/client"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Layers, Settings2 } from "lucide-react"
import { busStopStatusKey, useBusStopStatusFilters } from "@/lib/map-stop-filters"
import { STOP_SAFETY_ALERT_TYPES, STOP_SAFETY_ALERT_LABELS, type StopSafetyAlertType } from "@/lib/stop-analytics-config"

const statusColors: Record<RoadStatus, string> = {
  clean: "#4ade80",
  dirty: "#ef4444",
  warning: "#f59e0b",
  unknown: "#6b7280"
}

// Generate FOV polygon coordinates using proper geodesic math
function generateFovPolygon(
  lat: number,
  lng: number,
  direction: number,
  angle: number,
  distance: number
): [number, number][] {
  const points: [number, number][] = []
  const numPoints = 20 // segments for arc

  // Earth's radius in meters
  const R = 6371000

  // Convert lat to radians for proper calculation
  const latRad = lat * (Math.PI / 180)

  // Meters per degree at this latitude
  const metersPerDegLat = (Math.PI * R) / 180
  const metersPerDegLng = metersPerDegLat * Math.cos(latRad)

  // Start at camera position
  points.push([lng, lat])

  // Generate arc points
  const startAngle = direction - angle / 2
  const endAngle = direction + angle / 2

  for (let i = 0; i <= numPoints; i++) {
    const currentAngle = startAngle + (endAngle - startAngle) * (i / numPoints)
    // Convert to radians, 0 = North, clockwise positive
    const bearing = currentAngle * (Math.PI / 180)

    // Calculate offset in meters
    const dNorth = distance * Math.cos(bearing)
    const dEast = distance * Math.sin(bearing)

    // Convert to degrees
    const dLat = dNorth / metersPerDegLat
    const dLng = dEast / metersPerDegLng

    points.push([lng + dLng, lat + dLat])
  }

  // Close polygon
  points.push([lng, lat])

  return points
}

// Generate circular polygon for anchor detection radius
function generateCirclePolygon(lat: number, lng: number, radius: number): [number, number][] {
  const points: [number, number][] = []
  const numPoints = 64 // smoother circle
  const R = 6371000
  const latRad = lat * (Math.PI / 180)
  const metersPerDegLat = (Math.PI * R) / 180
  const metersPerDegLng = metersPerDegLat * Math.cos(latRad)

  for (let i = 0; i < numPoints; i++) {
    const bearing = (i / numPoints) * Math.PI * 2
    const dNorth = radius * Math.cos(bearing)
    const dEast = radius * Math.sin(bearing)
    const dLat = dNorth / metersPerDegLat
    const dLng = dEast / metersPerDegLng
    points.push([lng + dLng, lat + dLat])
  }
  // Close polygon
  points.push(points[0])
  return points
}

// Haversine distance in meters between two coordinates
const TKO_COVERAGE_RADIUS = 150 // meters — camera considered "covering" if within this
const TKO_WARN_RADIUS = 300 // meters — yellow zone

function haversineDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

// TKO site descriptions are stored as "Key: value; Key: value; ..." — render them
// as a readable list instead of dumping the raw semicolon-joined string.
function formatTkoDescription(description: string | null | undefined): string {
  if (!description) return ""
  const rows = description.split(";").map(s => s.trim()).filter(Boolean)
  return `<div class="tko-popup-fields">${rows.map(row => {
    const separator = row.indexOf(":")
    if (separator === -1) {
      return `<div class="tko-popup-field-row"><span>${escapeHtml(row)}</span></div>`
    }
    const key = escapeHtml(row.slice(0, separator).trim())
    const value = escapeHtml(row.slice(separator + 1).trim())
    return `<div class="tko-popup-field-row"><span class="tko-popup-field-key">${key}</span><span>${value}</span></div>`
  }).join("")}</div>`
}

function statusPill(label: string, color: string): string {
  return `<span class="map-popup-pill" style="background:${color}1f;color:${color};border-color:${color}40">
    <span class="map-popup-pill-dot" style="background:${color}"></span>${escapeHtml(label)}
  </span>`
}

function tkoStatusPillHtml(status: string | undefined): string {
  const isActive = status === "active"
  const color = isActive ? "#4ade80" : "#9ca3af"
  const label = isActive ? "Активна" : "Неактивна"
  return `<span class="map-popup-pill" style="background:${color}1f;color:${color};border-color:${color}40">
    <span class="map-popup-pill-dot" style="background:${color}"></span>${label}
  </span>`
}

// Шаг, с которым тепловая карта следует за слайдером времени.
const HEATMAP_STEP_MS = 15 * 60_000

interface SurgutMapProps {
  selectedTime?: Date
  /** Окно слайдера времени: за него слой «Состояние остановок» читает историю. */
  timelineRange?: { from: Date; to: Date } | null
  statusOverride?: Record<string, RoadStatus>
  hoveredSegmentId?: string | null
  onHoverSegment?: (segmentId: string | null) => void
  /** Остановка, к которой нужно приблизиться (выбор в боковой панели). */
  historySnapshot?: StopHistorySnapshot | null
  focusTarget?: MapFocusTarget | null
  /** Выбранная строка разбивки в боковой панели — на карте остаётся только этот класс. */
  stopClass?: StopEquipmentClass
}

// Build MapLibre expressions for road styling based on highway type
function buildWidthExpression(): any {
  const cases: any[] = []
  for (const [highway, cfg] of Object.entries(HIGHWAY_CONFIG)) {
    cases.push(["==", ["get", "highway"], highway], cfg.width)
  }
  return ["case", ...cases, 1.5] // default width
}

// Color roads by snow status: clean = green, warning = amber, dirty = red
function buildStatusColorExpression(): any {
  return [
    "case",
    ["==", ["get", "status"], "clean"], "#4ade80",
    ["==", ["get", "status"], "warning"], "#f59e0b",
    ["==", ["get", "status"], "dirty"], "#ef4444",
    "#6b7280" // unknown
  ]
}

function buildStatusOpacityExpression(): any {
  return [
    "case",
    ["==", ["get", "status"], "clean"], 0.7,
    ["==", ["get", "status"], "warning"], 0.8,
    ["==", ["get", "status"], "dirty"], 0.85,
    0.5
  ]
}

// Deterministic status simulation for the timeline
function getSimulatedStatusAtTime(osmId: number, time: Date): RoadStatus {
  // Use a 30-minute bucket for stability
  const timeOffset = Math.floor(time.getTime() / (30 * 60 * 1000));
  // Simple hash combining osmId and time
  const hash = Math.abs(((osmId * 2654435761 + timeOffset * 198491317) >>> 0) % 100);

  if (hash < 60) return "clean";
  if (hash < 85) return "warning";
  return "dirty";
}

// Одно окно за раз: новое заменяет прежнее, иначе карточки копились и накладывались друг на друга.
const MAX_PINNED_STOPS = 1
const SURGUT_TIME = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Yekaterinburg", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })

function formatMeasure(value: number | null | undefined, unit: string) {
  return value === null || value === undefined || !Number.isFinite(value) ? "—" : `${String(Math.round(value * 10) / 10).replace(".", ",")} ${unit}`
}

/** Карточка остановки: состояние на момент слайдера (или сейчас). Без onDetails — подсказка при наведении, без кнопки. */
function pinnedStopContent(properties: BusStopProperties, condition: StopCondition | null, at: number, historical: boolean, onDetails?: () => void): HTMLElement {
  const data = properties.sensor_data
  const sensors = !data?.has_controller ? "не установлены" : data.sensors_history_known === false ? "нет истории" : data.sensors_online ? "в сети" : "не в сети"
  const cameraTotal = data?.total_camera_count ?? 0
  const cameras = cameraTotal === 0 ? "нет" : data?.cameras_history_known === false ? "нет истории" : `${data?.online_camera_count ?? 0} из ${cameraTotal} в сети`
  const level = condition?.level
  const root = document.createElement("div")
  root.className = "map-popup pinned-stop"
  root.innerHTML = `
    <div class="map-popup-title">${escapeHtml(properties.name || "Остановка")}</div>
    ${properties.description || properties.address ? `<div class="map-popup-subtitle">${escapeHtml(properties.description || properties.address || "")}</div>` : ""}
    <div class="pinned-stop-time">${historical ? "На" : "Сейчас,"} ${escapeHtml(SURGUT_TIME.format(new Date(at)))}</div>
    ${condition ? `
      <div class="map-popup-footer">${statusPill(CONDITION_LABELS[condition.level], level === "unknown" ? "#94a3b8" : CONDITION_COLORS[condition.level])}</div>
      ${condition.issues.length ? `<ul class="pinned-stop-issues">${condition.issues.map(issue => `<li>${escapeHtml(issue)}</li>`).join("")}</ul>` : ""}
      <div class="pinned-stop-grid map-popup-divider">
        <span>Температура</span><b>${formatMeasure(condition.temperature, "°C")}</b>
        <span>Влажность</span><b>${formatMeasure(condition.humidity, "%")}</b>
      </div>` : ""}
    <div class="pinned-stop-grid${condition ? "" : " map-popup-divider"}">
      <span>Камеры</span><b>${escapeHtml(cameras)}</b>
      <span>Датчики</span><b>${escapeHtml(sensors)}</b>
    </div>
    ${onDetails ? `<button type="button" class="pinned-stop-details">Подробнее</button>` : ""}`
  if (onDetails) root.querySelector("button")?.addEventListener("click", onDetails)
  return root
}

export function SurgutMap({ selectedTime, timelineRange, statusOverride, hoveredSegmentId, onHoverSegment, focusTarget, historySnapshot = null, stopClass = "all" }: SurgutMapProps) {

  const [outdoorTemperature, setOutdoorTemperature] = useState<OutdoorTemperature | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    async function refresh() {
      try {
        const response = await fetch("/api/sokol-temperature", { signal: controller.signal, cache: "no-store" })
        if (!response.ok) throw new Error("Temperature unavailable")
        const reading: OutdoorTemperature = await response.json()
        if (!controller.signal.aborted) setOutdoorTemperature(reading)
      } catch {
        if (!controller.signal.aborted) setOutdoorTemperature(null)
      }
    }
    void refresh()
    const timer = setInterval(refresh, 300000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [])

  const lastFocusRequest = useRef<number | null>(null)
  const mapContainer = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map | null>(null)
  const [selectedCamera, setSelectedCamera] = useState<Camera | null>(null)
  const [selectedBusStop, setSelectedBusStop] = useState<SelectedBusStop | null>(null)
  const { modules, hasModule, sensorsOnly, loading: modulesLoading } = useModuleAccess()
  const { city } = useCity()
  const [isDark, setIsDark] = useState(true)
  const lastThemeRef = useRef(isDark)
  const themeIconsRef = useRef(new Map<string, ReturnType<maplibregl.Map["getImage"]>>())
  const [liveCameras, setCameras] = useState<Camera[]>([])
  const [hoveredCamera, setHoveredCamera] = useState<Camera | null>(null)
  const [showAllFov, setShowAllFov] = useMapPreference("showAllFov", false)
  const [mapLoaded, setMapLoaded] = useState(false)
  const [mapError, setMapError] = useState<string | null>(null)
  const [mapStyle, setMapStyle] = useState<Awaited<ReturnType<typeof loadMapStyle>> | null>(null)
  const [roadsData, setRoadsData] = useState<RoadsGeoJSON | null>(null)
  const [liveBusStopsData, setBusStopsData] = useState<BusStopsGeoJSON | null>(null)
  const cameras = useMemo(() => historicalCameras(liveCameras, historySnapshot), [liveCameras, historySnapshot])
  const busStopsData = useMemo(() => historicalStops(liveBusStopsData, cameras, historySnapshot), [liveBusStopsData, cameras, historySnapshot])
  useEffect(() => { setSelectedBusStop(null); setSelectedCamera(null) }, [historySnapshot])
  const [parksData, setParksData] = useState<any>(null)
  const [anchorsData, setAnchorsData] = useState<AnchorsGeoJSON | null>(null)
  const [tkoSitesData, setTkoSitesData] = useState<TkoSitesGeoJSON | null>(null)
  const [heatmapData, setHeatmapData] = useState<BusStopHeatmapResult | null>(null)
  const [heatmapMode, setHeatmapMode] = useMapPreference<"safety" | "occupancy">("heatmapMode", "safety")
  const [occupancyData, setOccupancyData] = useState<BusStopOccupancyHeatmapResult | null>(null)

  // Filter States
  const [cameraFilters, setCameraFilters] = useMapPreference("cameraFilters", { online: true, offline: false })
  const [busStopFilters, setBusStopFilters] = useBusStopStatusFilters()
  const [showClusters, setShowClusters] = useMapPreference("showClusters", true)
  const [showHeatmapPref, setShowHeatmap] = useMapPreference("showHeatmap", false)
  const [showSmartTransportPref, setShowSmartTransportStops] = useMapPreference("showSmartTransportStops", false)
  // Учётке «только датчики» дополнительные слои остановок недоступны
  const showHeatmap = showHeatmapPref && !sensorsOnly
  const showSmartTransportStops = showSmartTransportPref && !sensorsOnly
  // Слой «Состояние остановок»: цвет точки — сколько критериев нарушено на момент слайдера.
  const [showStopConditionsPref, setShowStopConditions] = useMapPreference("showStopConditions", false)
  const showStopConditions = showStopConditionsPref && !sensorsOnly && hasModule("stops")
  const { data: conditionHistory, error: conditionError } = useStopConditions(showStopConditions, timelineRange)
  // Выбранные категории состояния: пусто — показываются все остановки, как раньше.
  const [conditionLevels, setConditionLevels] = useState<ConditionLevel[]>([])
  useEffect(() => { if (!showStopConditions) setConditionLevels([]) }, [showStopConditions])
  const conditionTime = selectedTime?.getTime() ?? null
  // Уличное показание идёт в сравнение только для текущего момента: на исторических
  // моментах слайдера его нет, и состояние остаётся по нормам.
  const streetConditionReading = historySnapshot === null ? outdoorTemperature : null
  const stopConditions = useMemo(() => {
    if (!conditionHistory || !busStopsData) return null
    const at = conditionTime ?? Date.now()
    const result = new Map<number, StopCondition>()
    for (const feature of busStopsData.features) {
      const hasCameras = (feature.properties.sensor_data?.total_camera_count ?? 0) > 0
      result.set(feature.properties.id, stopConditionAt(conditionHistory.stops[feature.properties.id], conditionHistory.thresholds, at, { hasCameras, street: streetConditionReading }))
    }
    return result
  }, [conditionHistory, busStopsData, conditionTime, streetConditionReading])
  // Закреплённые карточки остановок: не закрываются при движении слайдера и показывают его момент.
  const [pinnedStops, setPinnedStops] = useState<number[]>([])
  const pinnedPopups = useRef(new Map<number, maplibregl.Popup>())
  const pinModeRef = useRef(false)
  useEffect(() => {
    pinModeRef.current = historySnapshot !== null || showStopConditions
    // Режим выключили — закреплённая карточка не должна оставаться на карте.
    if (!pinModeRef.current) setPinnedStops([])
  }, [historySnapshot, showStopConditions])
  // Подсказка при наведении в режиме «Состояние остановок»: обработчики карты вешаются один раз,
  // поэтому свежие данные слоя они читают через ref.
  const conditionHoverRef = useRef<((stopId: number) => HTMLElement | null) | null>(null)
  const conditionCounts = useMemo(() => {
    const counts: Record<ConditionLevel, number> = { ok: 0, warn: 0, bad: 0, unknown: 0 }
    for (const condition of stopConditions?.values() ?? []) counts[condition.level]++
    return counts
  }, [stopConditions])
  const [smartTransportStops, setSmartTransportStops] = useState<SmartTransportStopsGeoJSON | null>(null)
  // Only the stops module is enabled: hide generic display/camera controls
  const stopsOnly = modules.length > 0 && modules.every(m => m === "stops")
  
  // Heatmap advanced filters
  const [heatmapTimeWindow, setHeatmapTimeWindow] = useMapPreference<number>("heatmapTimeWindow", 24)
  const [heatmapAlertTypes, setHeatmapAlertTypes] = useMapPreference<StopSafetyAlertType[]>("heatmapAlertTypes", [...STOP_SAFETY_ALERT_TYPES])

  const [selectedContractor, setSelectedContractor] = useMapPreference<string>("selectedContractor", "all")
  const [showTkoCoverage, setShowTkoCoverage] = useMapPreference("showTkoCoverage", false)

  // Add roads as a single GeoJSON source with styled layers
  const addRoads = useCallback(() => {
    if (!map.current) return

    const sourceId = "roads"
    const glowLayerId = "roads-glow"
    const mainLayerId = "roads-main"
    const labelLayerId = "roads-labels"

    // Skip if already exists
    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    })



    // Glow layer (wider, blurred effect)
    map.current.addLayer({
      id: glowLayerId,
      type: "line",
      source: sourceId,
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": buildStatusColorExpression(),
        "line-width": [
          "interpolate", ["linear"], ["zoom"],
          10, ["*", buildWidthExpression(), 0.5],
          14, ["*", buildWidthExpression(), 2],
          18, ["*", buildWidthExpression(), 3],
        ],
        "line-opacity": ["*", buildStatusOpacityExpression(), 0.3],
      },
    })

    // Main road layer
    map.current.addLayer({
      id: mainLayerId,
      type: "line",
      source: sourceId,
      layout: {
        "line-join": "round",
        "line-cap": "round",
      },
      paint: {
        "line-color": buildStatusColorExpression(),
        "line-width": [
          "interpolate", ["linear"], ["zoom"],
          10, ["*", buildWidthExpression(), 0.3],
          14, buildWidthExpression(),
          18, ["*", buildWidthExpression(), 1.8],
        ],
        "line-opacity": buildStatusOpacityExpression(),
      },
    })

    // Road name labels at higher zoom
    map.current.addLayer({
      id: labelLayerId,
      type: "symbol",
      source: sourceId,
      minzoom: 15,
      layout: {
        "symbol-placement": "line",
        "text-field": ["coalesce", ["get", "name"], ""],
        "text-size": 11,
        "text-font": ["Noto Sans Regular"],
        "text-offset": [0, -0.8],
        "text-anchor": "center",
        "text-max-angle": 30,
      },
      paint: {
        "text-color": isDark ? "#d1d5db" : "#374151",
        "text-halo-color": isDark ? "#1f2937" : "#ffffff",
        "text-halo-width": 1.5,
        "text-opacity": 0.8,
      },
    })

    // Hover popup for road names
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
    })

    map.current.on("mouseenter", mainLayerId, (e) => {
      map.current!.getCanvas().style.cursor = "pointer"
      const feature = e.features?.[0]
      if (feature && feature.properties) {
        const highway = feature.properties.highway
        const status = feature.properties.status
        const cfg = HIGHWAY_CONFIG[highway]
        const statusLabels: Record<string, { label: string; color: string }> = {
          clean: { label: 'Чисто', color: '#4ade80' },
          warning: { label: 'Требует внимания', color: '#f59e0b' },
          dirty: { label: 'Заснежено', color: '#ef4444' },
        }
        const statusInfo = statusLabels[status] || { label: 'Нет данных', color: '#6b7280' }
        popup
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="map-popup">
              <div class="map-popup-title">
                <span>${escapeHtml(feature.properties.name || "Без названия")}</span>
              </div>
              <div class="map-popup-subtitle">${escapeHtml(cfg?.label ?? highway ?? "")}</div>
              <div class="map-popup-field-row map-popup-divider">
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
                <span>${escapeHtml(feature.properties.contractor || "Не назначен")}</span>
              </div>
              <div class="map-popup-footer">
                <span class="map-popup-pill" style="background:${statusInfo.color}1f;color:${statusInfo.color};border-color:${statusInfo.color}40">
                  <span class="map-popup-pill-dot" style="background:${statusInfo.color}"></span>${statusInfo.label}
                </span>
              </div>
            </div>`
          )
          .addTo(map.current!)
      }
    })

    map.current.on("mouseleave", mainLayerId, () => {
      map.current!.getCanvas().style.cursor = ""
      popup.remove()
    })

    map.current.on("mousemove", mainLayerId, (e) => {
      if (e.features?.[0]?.properties) {
        popup.setLngLat(e.lngLat)
      }
    })
  }, [isDark])


  const addBusStops = useCallback(() => {
    if (!map.current) return

    const sourceId = "bus-stops"
    const layerId = "bus-stops-layer"

    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      cluster: true,
      clusterMaxZoom: 18,
      clusterRadius: 50
    })

    map.current.addSource(`${sourceId}-raw`, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Cluster circles
    map.current.addLayer({
      id: `${sourceId}-clusters`,
      type: "circle",
      source: sourceId,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": [
          "step",
          ["get", "point_count"],
          15,    // 15px radius for small clusters
          10, 20, // 20px radius when count >= 10
          50, 25  // 25px radius when count >= 50
        ],
        "circle-color": "#2563eb",
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
      },
      layout: {
        "visibility": showClusters ? "visible" : "none"
      }
    })

    // Cluster counts
    map.current.addLayer({
      id: `${sourceId}-cluster-count`,
      type: "symbol",
      source: sourceId,
      filter: ["has", "point_count"],
      layout: {
        "text-field": "{point_count_abbreviated}",
        "text-font": ["Noto Sans Bold"],
        "text-size": 12,
        "visibility": showClusters ? "visible" : "none"
      },
      paint: {
        "text-color": "#ffffff"
      }
    })

    const paintConfig = {
      "circle-radius": 10,
      "circle-color": [
        "case",
        // Слой «Состояние остановок»: белая точка с цветным кольцом и свечением,
        // чтобы его цвета не путались со статусом связи (тот же зелёный/жёлтый/красный).
        ["has", "condition_color"], "#ffffff",
        ["==", ["has", "has_equipment"], false], "#3b82f6",
        ["==", ["get", "has_equipment"], false], "#3b82f6",
        ["==", ["get", "incident"], true], "#ef4444",
        ["==", ["get", "activity_status"], "unknown"], "#a78bfa",
        ["==", ["get", "activity_status"], "active"], "#22c55e",
        ["==", ["get", "activity_status"], "partial"], "#eab308",
        "#9ca3af"
      ] as any,
      "circle-stroke-width": ["case", ["has", "condition_color"], 4, 2] as any,
      "circle-stroke-color": ["case", ["has", "condition_color"], ["get", "condition_color"], "#ffffff"] as any,
    }
    // Свечение вокруг остановки цветом её состояния; под точкой, только у отдельных остановок.
    const haloPaint = {
      "circle-radius": 22,
      "circle-color": ["get", "condition_color"],
      "circle-opacity": 0.4,
      "circle-blur": 0.7,
    } as any
    const haloFilter = ["all", ["!", ["has", "point_count"]], ["has", "condition_color"], ["!=", ["get", "condition_level"], "unknown"]] as any

    const symbolLayout = {
      "icon-image": "bus-icon",
      "icon-allow-overlap": true,
      "visibility": "visible"
    } as any

    map.current.addLayer({ id: `${sourceId}-condition-halo`, type: "circle", source: sourceId, filter: haloFilter, paint: haloPaint })
    map.current.addLayer({ id: `${sourceId}-condition-halo-raw`, type: "circle", source: `${sourceId}-raw`, filter: haloFilter, paint: haloPaint })

    // Unclustered single points (when clustering is OFF or max zoom)
    map.current.addLayer({
      id: layerId,
      type: "circle",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      paint: paintConfig,
      layout: { "visibility": "visible" }
    })

    // Add Bus Stop icon layer on top of circles
    map.current.addLayer({
      id: `${layerId}-symbol`,
      type: "symbol",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      layout: symbolLayout
    })

    // --- BADGE LAYERS FOR CAMERA COUNT ---
    // Badge Background (small circle offset to top-right)
    map.current.addLayer({
      id: `${layerId}-badge-bg`,
      type: "circle",
      source: sourceId,
      filter: ["all", ["!", ["has", "point_count"]], [">", ["get", "cameraCount"], 0]],
      paint: {
        "circle-radius": 7,
        "circle-color": "#0ea5e9", // beautiful blue
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "#ffffff",
        "circle-translate": [10, -10] // offset top-right
      },
      layout: { "visibility": "visible" }
    })

    // Badge Text (the number)
    map.current.addLayer({
      id: `${layerId}-badge-text`,
      type: "symbol",
      source: sourceId,
      filter: ["all", ["!", ["has", "point_count"]], [">", ["get", "cameraCount"], 0]],
      layout: {
        "text-field": ["to-string", ["get", "cameraCount"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 10,
        "text-allow-overlap": true,
        "visibility": "visible"
      },
      paint: {
        "text-color": "#ffffff",
        "text-translate": [10, -10] // match offset
      }
    })

    // Raw points (for when clustering is disabled)
    map.current.addLayer({
      id: `${layerId}-raw`,
      type: "circle",
      source: `${sourceId}-raw`,
      paint: paintConfig,
      layout: { "visibility": "none" }
    })

    map.current.addLayer({
      id: `${layerId}-raw-symbol`,
      type: "symbol",
      source: `${sourceId}-raw`,
      layout: { ...symbolLayout, "visibility": "none" }
    })

    // Badge layers for RAW source
    map.current.addLayer({
      id: `${layerId}-raw-badge-bg`,
      type: "circle",
      source: `${sourceId}-raw`,
      filter: [">", ["get", "cameraCount"], 0],
      paint: {
        "circle-radius": 7,
        "circle-color": "#0ea5e9",
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "#ffffff",
        "circle-translate": [10, -10]
      },
      layout: { "visibility": "none" }
    })

    map.current.addLayer({
      id: `${layerId}-raw-badge-text`,
      type: "symbol",
      source: `${sourceId}-raw`,
      filter: [">", ["get", "cameraCount"], 0],
      layout: {
        "text-field": ["to-string", ["get", "cameraCount"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": 10,
        "text-allow-overlap": true,
        "visibility": "none"
      },
      paint: {
        "text-color": "#ffffff",
        "text-translate": [10, -10]
      }
    })
    // -------------------------------------

    // Click on a cluster to zoom in
    map.current.on("click", `${sourceId}-clusters`, (e) => {
      const features = map.current?.queryRenderedFeatures(e.point, {
        layers: [`${sourceId}-clusters`]
      })
      if (!features?.length) return

      const clusterId = features[0].properties.cluster_id
      const source = map.current?.getSource(sourceId) as maplibregl.GeoJSONSource

      source.getClusterExpansionZoom(clusterId).then(async zoom => {
        if (zoom > 18 || map.current!.getZoom() >= 18) {
          // Max zoom reached, spiderify bus stops inside popup
          const leaves = await source.getClusterLeaves(clusterId, 100, 0)

          let html = `<div class="p-2 min-w-48"><div class="font-bold mb-2 text-sm border-b pb-1">Остановки (${leaves.length}):</div><div class="space-y-1">`
          leaves.forEach((f: any, index: number) => {
            const props = f.properties
            const colorClass = props.has_equipment === false
              ? 'bg-blue-500'
              : props.incident
                ? 'bg-red-500'
                : props.activity_status === 'active'
                  ? 'bg-green-500'
                  : props.activity_status === 'partial'
                    ? 'bg-yellow-500'
                    : 'bg-gray-400'
            html += `<div class="bus-stop-cluster-row flex items-center gap-2 text-xs p-1.5 hover:bg-muted cursor-pointer rounded" data-index="\${index}">
               <div class="w-2 h-2 rounded-full \${colorClass}"></div>
               <span class="truncate max-w-[150px] font-medium">\${props.name || 'Остановка'}</span>
             </div>`
          })
          html += `</div></div>`

          const popupContent = document.createElement("div")
          popupContent.innerHTML = html

          const rows = popupContent.querySelectorAll('.bus-stop-cluster-row')
          rows.forEach((row, i) => {
            row.addEventListener('click', () => {
              const props = leaves[i].properties as any
              clusterPopup.remove()
              setSelectedCamera(null)
              setSelectedBusStop({
                id: Number(props.id),
                name: props.name,
                description: props.description,
                address: props.address,
                sensor_data: {
                  ...props
                }
              })
            })
          })

          const clusterPopup = new maplibregl.Popup({ closeOnClick: true, maxWidth: '250px' })
            .setDOMContent(popupContent)
            .setLngLat((features[0].geometry as any).coordinates)
            .addTo(map.current!)

        } else {
          map.current?.easeTo({
            center: (features[0].geometry as any).coordinates,
            zoom: Math.min(zoom, 18),
          })
        }
      }).catch((err) => console.error(err))
    })

    map.current.on("mouseenter", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = "pointer"
    })
    map.current.on("mouseleave", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = ""
    })

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: true,
      closeOnMove: true,
      offset: 10,
    })

      ;[layerId, `${layerId}-raw`].forEach((id: string) => {
        map.current!.on("mouseenter", id, (e) => {
          map.current!.getCanvas().style.cursor = "pointer"
          const feature = e.features?.[0]
          if (feature) {
            const props = feature.properties as any
            const conditionCard = conditionHoverRef.current?.(Number(props.id)) ?? null
            if (conditionCard) {
              popup.setMaxWidth("280px").addClassName("stop-condition-hover")
              popup.setLngLat((e as unknown as { lngLat: any }).lngLat).setDOMContent(conditionCard).addTo(map.current!)
              return
            }
            popup.setMaxWidth("240px").removeClassName("stop-condition-hover")
            popup
              .setLngLat((e as unknown as { lngLat: any }).lngLat)
              .setHTML(
                `<div class="p-2 text-sm">
                <div class="font-semibold flex items-center gap-1.5 mb-1 ${props.has_equipment === false ? 'text-[#3b82f6]' : props.incident ? 'text-red-500' : props.activity_status === 'active' ? 'text-green-500' : props.activity_status === 'partial' ? 'text-yellow-500' : 'text-gray-400'}">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>
                  ${props.name || 'Остановка'}
                </div>
                ${props.address ? `<div class="text-muted-foreground text-xs">${props.address}</div>` : ''}
                <div class="text-muted-foreground text-xs mt-1">${props.activity_status === 'unknown' ? 'Нет данных' : props.has_equipment === false ? 'Без оборудования' : props.sensors_only ? (props.sensors_history_known === false ? 'Нет истории датчиков' : props.sensors_online ? 'Датчики в сети' : 'Датчики не в сети') : `${ACTIVITY_STATUS_LABELS[props.activity_status as StopActivityStatus] ?? 'Неактивна'} — ${props.sensors_history_known === false ? 'нет истории датчиков' : props.sensors_online ? 'датчики в сети' : 'датчики не в сети'}, ${props.cameras_history_known === false ? 'нет истории камер' : props.cameras_online ? `камеры в сети (${props.online_camera_count})` : 'камеры не в сети'}`}</div>
                ${props.incident && props.has_equipment !== false ? `<div class="text-red-500 text-xs mt-1">${props.bin_full && props.glass_incident ? 'Урна переполнена, сработал датчик стекла' : props.bin_full ? 'Инцидент: урна переполнена' : 'Инцидент: сработал датчик стекла'}</div>` : ''}
              </div>`
              )
              .addTo(map.current!)
          }
        })

        map.current!.on("mouseleave", id, () => {
          map.current!.getCanvas().style.cursor = ""
          popup.remove()
        })

        map.current!.on("click", id, (e) => {
          const feature = e.features?.[0]
          if (feature) {
            const props = feature.properties as any
            popup.remove()
            if (pinModeRef.current) {
              const stopId = Number(props.id)
              setPinnedStops(prev => prev.includes(stopId) ? prev : [...prev, stopId].slice(-MAX_PINNED_STOPS))
              return
            }
            setSelectedCamera(null)
            setSelectedBusStop({
              id: Number(props.id),
              name: props.name,
              description: props.description,
              address: props.address,
              sensor_data: { ...props }
            })
          }
        })
      })
  }, [isDark])

  const addCameraLayers = useCallback(() => {
    if (!map.current) return

    const sourceId = "cameras"
    const layerId = "cameras-layer"

    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      cluster: true,
      clusterMaxZoom: 18,
      clusterRadius: 50
    })

    map.current.addSource(`${sourceId}-raw`, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Camera Cluster circles
    map.current.addLayer({
      id: `${sourceId}-clusters`,
      type: "circle",
      source: sourceId,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": [
          "step",
          ["get", "point_count"],
          15,
          10, 20,
          50, 25
        ],
        "circle-color": "#9333ea", // Purple
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
      },
      layout: {
        "visibility": showClusters ? "visible" : "none"
      }
    })

    // Camera Cluster counts
    map.current.addLayer({
      id: `${sourceId}-cluster-count`,
      type: "symbol",
      source: sourceId,
      filter: ["has", "point_count"],
      layout: {
        "text-field": "{point_count_abbreviated}",
        "text-font": ["Noto Sans Bold"],
        "text-size": 12,
        "visibility": showClusters ? "visible" : "none"
      },
      paint: {
        "text-color": "#ffffff"
      }
    })

    const paintConfig = {
      "circle-radius": 10,
      "circle-color": [
        "case",
        ["==", ["get", "status"], "online"], "#22c55e",
        "#9ca3af" // offline gray
      ] as any,
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
    }

    const symbolLayout = {
      "icon-image": "cam-icon",
      "icon-allow-overlap": true,
      "visibility": "visible"
    } as const

    map.current.addLayer({
      id: layerId,
      type: "circle",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      paint: paintConfig,
      layout: { "visibility": "visible" }
    })

    // Add Camera icon layer on top of circles
    map.current.addLayer({
      id: `${layerId}-symbol`,
      type: "symbol",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      layout: symbolLayout
    })

    // Raw cameras (Circle)
    map.current.addLayer({
      id: `${layerId}-raw`,
      type: "circle",
      source: `${sourceId}-raw`,
      paint: paintConfig,
      layout: { "visibility": "none" }
    })

    map.current.addLayer({
      id: `${layerId}-raw-symbol`,
      type: "symbol",
      source: `${sourceId}-raw`,
      layout: { ...symbolLayout, "visibility": "none" }
    })

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
    })

      ;[layerId, `${layerId}-raw`].forEach((id: string) => {
        map.current!.on("mouseenter", id, (e) => {
          map.current!.getCanvas().style.cursor = "pointer"
          const feature = e.features?.[0]
          if (feature) {
            const props = feature.properties as any
            setHoveredCamera({ id: props.id } as Camera) // Minimal info for FOV highlighting

            popup
              .setLngLat((e as unknown as { lngLat: any }).lngLat)
              .setHTML(
                `<div class="p-2 text-sm">
                <div class="font-semibold">${props.name}</div>
                <div class="text-muted-foreground">${props.description}</div>
              </div>`
              )
              .addTo(map.current!)
          }
        })

        map.current!.on("mouseleave", id, () => {
          map.current!.getCanvas().style.cursor = ""
          setHoveredCamera(null)
          popup.remove()
        })

        map.current!.on("click", id, (e) => {
          const stopLayers = ["bus-stops-layer", "bus-stops-layer-raw"]
            .filter(layer => map.current!.getLayer(layer))
          if (stopLayers.length && map.current!.queryRenderedFeatures(e.point, { layers: stopLayers }).length) return
          const feature = e.features?.[0]
          if (feature) {
            const props = feature.properties as any
            setSelectedCamera({
              id: props.id,
              name: props.name,
              description: props.description,
              status: props.status,
              hlsUrl: props.hlsUrl,
              rtspUrl: props.rtspUrl,
              cameraIndex: props.cameraIndex,
              lat: (feature.geometry as any).coordinates[1],
              lng: (feature.geometry as any).coordinates[0],
              fovAngle: props.fovAngle,
              fovDirection: props.fovDirection,
              fovDistance: props.fovDistance
            } as Camera)
          }
        })
      })

    // Click on camera cluster -> zoom or spiderify if max zoom
    map.current.on("click", `${sourceId}-clusters`, (e) => {
      const features = map.current?.queryRenderedFeatures(e.point, {
        layers: [`${sourceId}-clusters`]
      })
      if (!features?.length) return

      const clusterId = features[0].properties.cluster_id
      const source = map.current?.getSource(sourceId) as maplibregl.GeoJSONSource

      source.getClusterExpansionZoom(clusterId).then(async zoom => {
        if (zoom > 18 || map.current!.getZoom() >= 18) {
          // Max zoom reached, spiderify cameras inside popup
          const leaves = await source.getClusterLeaves(clusterId, 100, 0)

          let html = `<div class="p-2 min-w-48"><div class="font-bold mb-2 text-sm border-b pb-1">Камеры (${leaves.length}):</div><div class="space-y-1">`
          leaves.forEach((f: any, index: number) => {
            const props = f.properties
            html += `<div class="camera-cluster-row flex items-center gap-2 text-xs p-1.5 hover:bg-muted cursor-pointer rounded" data-index="${index}">
               <div class="w-2 h-2 rounded-full ${props.status === 'online' ? 'bg-[#22c55e]' : 'bg-gray-400'}"></div>
               <span class="truncate max-w-[150px] font-medium">${props.name}</span>
             </div>`
          })
          html += `</div></div>`

          const popupContent = document.createElement("div")
          popupContent.innerHTML = html

          // Safely bind React state clicks without globals
          const rows = popupContent.querySelectorAll('.camera-cluster-row')
          rows.forEach((row, i) => {
            row.addEventListener('click', () => {
              const props = leaves[i].properties as any
              setSelectedCamera({
                id: props.id,
                name: props.name,
                description: props.description,
                status: props.status,
                hlsUrl: props.hlsUrl,
                rtspUrl: props.rtspUrl,
                cameraIndex: props.cameraIndex,
                lat: (leaves[i].geometry as any).coordinates[1],
                lng: (leaves[i].geometry as any).coordinates[0],
                fovAngle: props.fovAngle,
                fovDirection: props.fovDirection,
                fovDistance: props.fovDistance
              } as Camera)
            })
          })

          new maplibregl.Popup({ closeOnClick: true, maxWidth: '250px' })
            .setDOMContent(popupContent)
            .setLngLat((features[0].geometry as any).coordinates)
            .addTo(map.current!)

        } else {
          map.current?.easeTo({
            center: (features[0].geometry as any).coordinates,
            zoom: Math.min(zoom, 18),
          })
        }
      }).catch((err) => console.error(err))
    })

    map.current.on("mouseenter", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = "pointer"
    })
    map.current.on("mouseleave", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = ""
    })

  }, [isDark])

  const addParks = useCallback(() => {
    if (!map.current) return

    const sourceId = "parks"
    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    map.current.addLayer({
      id: "parks-fill",
      type: "fill",
      source: sourceId,
      paint: {
        "fill-color": ["get", "fill"],
        "fill-opacity": ["to-number", ["get", "fill-opacity"]]
      }
    })

    map.current.addLayer({
      id: "parks-line",
      type: "line",
      source: sourceId,
      paint: {
        "line-color": ["get", "stroke"],
        "line-width": 2.5,
        "line-opacity": ["to-number", ["get", "stroke-opacity"]]
      }
    })
  }, [isDark])

  const addAnchors = useCallback(() => {
    if (!map.current) return

    const sourceId = "anchors"
    const radiusSourceId = "anchors-radius"

    if (map.current.getSource(sourceId)) return

    // Source for the anchor points
    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Source for the detection radius polygons
    map.current.addSource(radiusSourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Layer for detection radius (fill)
    map.current.addLayer({
      id: "anchors-radius-layer",
      type: "fill",
      source: radiusSourceId,
      paint: {
        "fill-color": "#0ea5e9",
        "fill-opacity": 0.15,
        "fill-outline-color": "#0ea5e9"
      }
    })

    // Layer for detection radius border (line)
    map.current.addLayer({
      id: "anchors-radius-outline",
      type: "line",
      source: radiusSourceId,
      paint: {
        "line-color": "#0ea5e9",
        "line-width": 1,
        "line-dasharray": [2, 2],
        "line-opacity": 0.5
      }
    })

    // Layer for anchor icons
    map.current.addLayer({
      id: "anchors-points-layer",
      type: "symbol",
      source: sourceId,
      layout: {
        "icon-image": "anchor-icon",
        "icon-allow-overlap": true,
        "icon-size": 1.2
      }
    })

    // Simple tooltip for anchors
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 10,
    })

    map.current.on("mouseenter", "anchors-points-layer", (e) => {
      map.current!.getCanvas().style.cursor = "pointer"
      const feature = e.features?.[0]
      if (feature) {
        const props = feature.properties as any
        console.log('[Map] Hovered Anchor Props:', props)
        popup
          .setLngLat((e as any).lngLat)
          .setHTML(
            `<div class="p-2 text-sm">
                <div class="font-semibold text-sky-500 flex items-center gap-1.5 mb-0.5">
                  <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5V3m0 18v-2M5 12H3m18 0h-2M7.05 7.05 5.64 5.64m12.72 12.72-1.41-1.41M7.05 16.95l-1.41 1.41m12.72-12.72-1.41 1.41M12 12a2 2 0 1 0 0 4 2 2 0 1 0 0-4z"/></svg>
                  Якорь: ${props.name} <span class="text-[10px] text-muted-foreground opacity-50">#${props.id}</span>
                </div>
                <div class="text-xs text-muted-foreground">${props.description || 'Нет описания'}</div>
                <div class="mt-1.5 text-[10px] font-medium bg-sky-500/10 text-sky-500 px-1.5 py-0.5 rounded-full inline-block border border-sky-500/20">
                  Радиус: ${props.detection_radius}м
                </div>
              </div>`
          )
          .addTo(map.current!)
      }
    })

    map.current.on("mouseleave", "anchors-points-layer", () => {
      map.current!.getCanvas().style.cursor = ""
      popup.remove()
    })
  }, [isDark])

  // Add TKO sites layer (with clustering)
  const addTkoSites = useCallback(() => {
    if (!map.current) return

    const sourceId = "tko-sites"
    const layerId = "tko-sites-layer"

    if (map.current.getSource(sourceId)) return

    // Clustered source
    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      cluster: true,
      clusterMaxZoom: 18,
      clusterRadius: 50
    })

    // Raw (non-clustered) source
    map.current.addSource(`${sourceId}-raw`, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Cluster circles
    map.current.addLayer({
      id: `${sourceId}-clusters`,
      type: "circle",
      source: sourceId,
      filter: ["has", "point_count"],
      paint: {
        "circle-radius": [
          "step",
          ["get", "point_count"],
          15,
          10, 20,
          50, 25
        ],
        "circle-color": "#16a34a",
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
      },
      layout: {
        "visibility": showClusters ? "visible" : "none"
      }
    })

    // Cluster counts
    map.current.addLayer({
      id: `${sourceId}-cluster-count`,
      type: "symbol",
      source: sourceId,
      filter: ["has", "point_count"],
      layout: {
        "text-field": "{point_count_abbreviated}",
        "text-font": ["Noto Sans Bold"],
        "text-size": 12,
        "visibility": showClusters ? "visible" : "none"
      },
      paint: {
        "text-color": "#ffffff"
      }
    })

    const paintConfig = {
      "circle-radius": 10,
      "circle-color": [
        "case",
        ["==", ["get", "status"], "active"], "#16a34a",
        "#9ca3af"
      ] as any,
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
    }

    const symbolLayout = {
      "icon-image": "tko-icon",
      "icon-allow-overlap": true,
      "icon-size": 0.65,
      "visibility": "visible"
    } as any

    // Unclustered points (circle)
    map.current.addLayer({
      id: layerId,
      type: "circle",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      paint: paintConfig,
      layout: { "visibility": "visible" }
    })

    // Unclustered icon
    map.current.addLayer({
      id: `${layerId}-symbol`,
      type: "symbol",
      source: sourceId,
      filter: ["!", ["has", "point_count"]],
      layout: symbolLayout
    })

    // Raw points (no clustering)
    map.current.addLayer({
      id: `${layerId}-raw`,
      type: "circle",
      source: `${sourceId}-raw`,
      paint: paintConfig,
      layout: { "visibility": "none" }
    })

    map.current.addLayer({
      id: `${layerId}-raw-symbol`,
      type: "symbol",
      source: `${sourceId}-raw`,
      layout: { ...symbolLayout, "visibility": "none" }
    })

    // Click on cluster to zoom in
    map.current.on("click", `${sourceId}-clusters`, (e) => {
      const features = map.current?.queryRenderedFeatures(e.point, {
        layers: [`${sourceId}-clusters`]
      })
      if (!features?.length) return
      const clusterId = features[0].properties.cluster_id
      const source = map.current!.getSource(sourceId) as maplibregl.GeoJSONSource
      source.getClusterExpansionZoom(clusterId).then(zoom => {
        map.current?.easeTo({
          center: (features[0].geometry as any).coordinates,
          zoom: zoom + 1
        })
      })
    })

    // Tooltip on hover (for both clustered unclustered and raw layers)
    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 10,
    })

    const showTooltip = (e: any) => {
      map.current!.getCanvas().style.cursor = "pointer"
      const feature = e.features?.[0]
      if (!feature) return

      // When TKO coverage analysis is on, a blind-spot marker may be stacked on top of
      // this same site — let its own (richer) popup own the hover instead of stacking two.
      const coverageLayers = ["tko-blind-spots-circle", "tko-blind-spots-circle-raw"].filter(
        l => map.current!.getLayer(l) && map.current!.getLayoutProperty(l, "visibility") === "visible"
      )
      if (coverageLayers.length && map.current!.queryRenderedFeatures(e.point, { layers: coverageLayers }).length) {
        return
      }

      const props = feature.properties as any
      popup
        .setLngLat((e as any).lngLat)
        .setHTML(
          `<div class="map-popup">
              <div class="map-popup-title map-popup-title-emerald">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                <span>${escapeHtml(props.name ?? "")}</span>
              </div>
              ${formatTkoDescription(props.description)}
              <div class="map-popup-footer">
                ${tkoStatusPillHtml(props.status)}
              </div>
            </div>`
        )
        .addTo(map.current!)
    }

    const hideTooltip = () => {
      map.current!.getCanvas().style.cursor = ""
      popup.remove()
    }

    map.current.on("mouseenter", layerId, showTooltip)
    map.current.on("mouseleave", layerId, hideTooltip)
    map.current.on("mouseenter", `${layerId}-raw`, showTooltip)
    map.current.on("mouseleave", `${layerId}-raw`, hideTooltip)

    map.current.on("mouseenter", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = "pointer"
    })
    map.current.on("mouseleave", `${sourceId}-clusters`, () => {
      map.current!.getCanvas().style.cursor = ""
    })
  }, [isDark])

  // Add heatmap layer for bus stop alert density
  const addBusStopHeatmap = useCallback(() => {
    if (!map.current) return

    const sourceId = "bus-stops-heatmap"
    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    // Heatmap layer — rendered below bus stop markers
    map.current.addLayer({
      id: "bus-stops-heatmap-layer",
      type: "heatmap",
      source: sourceId,
      paint: {
        // Weight based on alertWeight property (0–1)
        "heatmap-weight": [
          "interpolate", ["linear"],
          ["get", "alertWeight"],
          0, 0.1,
          0.5, 0.5,
          1, 1
        ],
        // Intensity ramps up with zoom
        "heatmap-intensity": [
          "interpolate", ["linear"], ["zoom"],
          10, 0.8,
          15, 1.5,
          18, 2
        ],
        // Color ramp: transparent → green → yellow → orange → red
        "heatmap-color": [
          "interpolate", ["linear"],
          ["heatmap-density"],
          0, "rgba(0, 0, 0, 0)",
          0.15, "rgba(74, 222, 128, 0.4)",   // green
          0.35, "rgba(250, 204, 21, 0.6)",   // yellow
          0.55, "rgba(251, 146, 60, 0.7)",   // orange
          0.8, "rgba(239, 68, 68, 0.85)",    // red
          1, "rgba(185, 28, 28, 0.95)"       // dark red
        ],
        // Radius grows with zoom for nice blending
        "heatmap-radius": [
          "interpolate", ["linear"], ["zoom"],
          10, 30,
          13, 50,
          15, 80,
          18, 120
        ],
        "heatmap-opacity": 0.85
      },
      layout: {
        "visibility": "none"
      }
    }, "bus-stops-clusters") // Insert below bus stop clusters
  }, [isDark])

  // Остановки «Умного транспорта» для сравнения с нашими: цвет — расстояние до ближайшей нашей
  const addSmartTransportStops = useCallback(() => {
    if (!map.current) return

    const sourceId = "smart-transport-stops"
    const layerId = "smart-transport-stops-layer"
    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] }
    })

    map.current.addLayer({
      id: layerId,
      type: "circle",
      source: sourceId,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 6, 17, 9],
        "circle-color": [
          "case",
          ["!", ["has", "nearest_distance_m"]], "#a855f7",
          ["<=", ["get", "nearest_distance_m"], SMART_TRANSPORT_MATCH_RADIUS_M], "#8b5cf6",
          ["<=", ["get", "nearest_distance_m"], 150], "#f59e0b",
          "#ec4899"
        ],
        "circle-stroke-width": 2,
        "circle-stroke-color": isDark ? "#0f172a" : "#ffffff",
        "circle-opacity": 0.9
      },
      layout: { "visibility": "none" }
    })

    map.current.addLayer({
      id: `${layerId}-labels`,
      type: "symbol",
      source: sourceId,
      minzoom: 15,
      layout: {
        "text-field": ["get", "name"],
        "text-size": 11,
        "text-offset": [0, 1.2],
        "text-anchor": "top",
        "visibility": "none"
      },
      paint: {
        "text-color": isDark ? "#e9d5ff" : "#6b21a8",
        "text-halo-color": isDark ? "#0f172a" : "#ffffff",
        "text-halo-width": 1.5
      }
    })

    const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 })
    const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
    const meters = (value: unknown) => value == null || value === "null" ? "—" : `${Math.round(Number(value))} м`

    map.current.on("mouseenter", layerId, (e) => {
      map.current!.getCanvas().style.cursor = "pointer"
      const props = e.features?.[0]?.properties as Record<string, unknown> | undefined
      if (!props) return
      const sameId = props.same_id_distance_m == null || props.same_id_distance_m === "null"
        ? "нет такого id"
        : `${escape(props.same_id_bus_stop_name)} · ${meters(props.same_id_distance_m)}`
      popup
        .setLngLat(e.lngLat)
        .setHTML(
          `<div class="p-2 text-sm space-y-1">
            <div class="font-semibold text-violet-500">Умный транспорт: ${escape(props.name)} <span class="text-[10px] opacity-60">#${escape(props.id)}</span></div>
            <div class="text-xs text-muted-foreground">${escape(props.description) || "Без направления"}</div>
            <div class="text-xs">Ближайшая наша: ${escape(props.nearest_bus_stop_name) || "—"} <span class="opacity-60">#${escape(props.nearest_bus_stop_id)}</span> · ${meters(props.nearest_distance_m)}</div>
            <div class="text-xs">Наша с тем же id: ${sameId}</div>
          </div>`
        )
        .addTo(map.current!)
    })
    map.current.on("mouseleave", layerId, () => {
      map.current!.getCanvas().style.cursor = ""
      popup.remove()
    })
  }, [isDark])

  const addShoreline = useCallback(() => {
    if (!map.current) return

    const sourceId = "shoreline"
    const layerId = "shoreline-layer"

    if (map.current.getSource(sourceId)) return

    map.current.addSource(sourceId, {
      type: "geojson",
      data: SHORELINE_GEOJSON
    })

    map.current.addLayer({
      id: layerId,
      type: "line",
      source: sourceId,
      paint: {
        "line-color": ["get", "stroke"],
        "line-width": ["to-number", ["get", "stroke-width"]],
        "line-opacity": ["to-number", ["get", "stroke-opacity"]]
      },
      layout: {
        "visibility": hasModule('shore') ? 'visible' : 'none'
      }
    })
  }, [isDark, hasModule])

  // Fetch data based on allowed modules

  useEffect(() => {
    if (modulesLoading) return
    let active = true
    // Учётке «только датчики» камеры не нужны и не показываются
    if (sensorsOnly) setCameras([])
    else fetchCameras(modules).then(data => { if (active) setCameras(data) })

    if (hasModule('roads')) {
      fetchRoadsGeoJSON().then(data => { if (active) setRoadsData(data) })
    } else {
      setRoadsData({ type: "FeatureCollection", features: [] })
    }

    if (hasModule('stops')) {
      fetchBusStopsGeoJSON().then(data => { if (active) setBusStopsData(sensorsOnly ? toSensorsOnlyStops(data) : data) })
      // fetchBusStopHeatmapData is called in a separate effect below
    } else {
      setBusStopsData({ type: "FeatureCollection", features: [] })
      setHeatmapData(null)
    }

    if (hasModule('parks')) {
      fetchParksGeoJSON().then(data => { if (active) setParksData(data) })
    } else {
      setParksData({ type: "FeatureCollection", features: [] })
    }

    if (hasModule('transport')) {
      fetchAnchorsGeoJSON().then(data => { if (active) setAnchorsData(data) })
    } else {
      setAnchorsData({ type: "FeatureCollection", features: [] })
    }

    if (hasModule('asr')) {
      fetchTkoSitesGeoJSON(modules).then(data => { if (active) setTkoSitesData(data) })
    } else {
      setTkoSitesData({ type: "FeatureCollection", features: [] })
    }
    return () => { active = false }
  }, [modules, hasModule, sensorsOnly, modulesLoading])

  // Realtime subscription for anchors
  useEffect(() => {
    if (!hasModule('transport')) return

    const supabase = createClient()
    const channel = supabase
      .channel('anchors-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'anchors' },
        () => {
          fetchAnchorsGeoJSON().then(setAnchorsData)
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [hasModule])

  // Watch for theme changes
  useEffect(() => {
    const checkTheme = () => {
      const dark = document.documentElement.classList.contains("dark")
      setIsDark(dark)
    }

    checkTheme()

    const observer = new MutationObserver(checkTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"]
    })

    return () => observer.disconnect()
  }, [])

  // Retain current application data/filters instead of rebuilding empty layers.
  useEffect(() => {
    const instance = map.current
    if (!instance || !mapLoaded || lastThemeRef.current === isDark) return
    let active = true
    const icons = themeIconsRef.current
    for (const id of ['cam-icon', 'bus-icon', 'anchor-icon', 'tko-icon']) {
      if (instance.hasImage(id)) icons.set(id, instance.getImage(id))
    }
    const restoreIcon = ({ id }: { id: string }) => {
      const image = icons.get(id)
      if (active && image && !instance.hasImage(id)) {
        instance.addImage(id, image.data, { pixelRatio: image.pixelRatio, sdf: image.sdf })
      }
    }
    const restoreIcons = () => icons.forEach((_, id) => restoreIcon({ id }))
    loadMapStyle(isDark).then(style => {
      if (!active || map.current !== instance) return
      instance.on('styleimagemissing', restoreIcon)
      instance.once('style.load', restoreIcons)
      instance.setStyle(style, { transformStyle: preserveMapOverlays })
      lastThemeRef.current = isDark
    }).catch(error => { if (active) console.error(error) })
    return () => {
      active = false
      instance.off('styleimagemissing', restoreIcon)
      instance.off('style.load', restoreIcons)
    }
  }, [isDark, mapLoaded])

  // Локальный стиль надо сначала забрать и дописать в нём origin, поэтому
  // карта создаётся только после его загрузки — см. lib/map-style.ts.
  useEffect(() => {
    const initialDark = document.documentElement.classList.contains("dark")
    // isDark стартует с true независимо от реальной темы, поэтому при светлой
    // теме эффект ниже увидел бы смену true -> false и дёрнул setStyle на тот же
    // самый стиль: карта перестраивалась бы целиком, а все запросы в полёте
    // отменялись (NS_BINDING_ABORTED). Синхронизируем ref с тем, с чем реально
    // создаём карту.
    lastThemeRef.current = initialDark
    loadMapStyle(initialDark)
      .then(setMapStyle)
      .catch(error => console.error(error))
  }, [])

  // Initialize map - this should only run once
  useEffect(() => {
    if (!mapContainer.current || map.current || !mapStyle) return

    // MapLibre кидает синхронно, если браузер не даёт WebGL-контекст
    // (Firefox: FEATURE_FAILURE_EGL_NO_CONFIG / EXHAUSTED_DRIVERS). Без перехвата
    // исключение уходит в глобальный error boundary Next и страница целиком
    // заменяется на "Application error: a client-side exception has occurred".
    try {
      map.current = new maplibregl.Map({
        container: mapContainer.current,
        style: mapStyle,
        center: [city.lng, city.lat],
        zoom: city.zoom,
        // Подложка скачана только на прямоугольник вокруг Сургута — за его
        // границами тайлов нет, поэтому туда и не пускаем.
        maxBounds: MAP_MAX_BOUNDS,
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM
      })
    } catch (error) {
      console.error("MapLibre: не удалось создать карту", error)
      setMapError(error instanceof Error ? error.message : String(error))
      return
    }

    map.current.addControl(new maplibregl.NavigationControl(), "top-right")

    map.current.on("load", () => {
      // Add custom SVG icons
      if (map.current) {
        const camSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>`
        const busSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/></svg>`

        const camImg = new window.Image(14, 14)
        camImg.onload = () => map.current?.addImage('cam-icon', camImg)
        camImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(camSvg)

        const busImg = new window.Image(14, 14)
        busImg.onload = () => map.current?.addImage('bus-icon', busImg)
        busImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(busSvg)

        const anchorSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" fill="#0ea5e9" stroke="#ffffff" stroke-width="2"/><circle cx="12" cy="12" r="2.5" fill="#ffffff"/><path d="M12 8v-2m0 12v-2m4-4h2m-12 0h2m7.4-3.4 1.4-1.4m-10.8 10.8 1.4-1.4m0-8 1.4 1.4m8 8 1.4 1.4" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round"/></svg>`
        const anchorImg = new window.Image(24, 24)
        anchorImg.onload = () => map.current?.addImage('anchor-icon', anchorImg)
        anchorImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(anchorSvg)

        // TKO (waste) icon - green trash bin
        const tkoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28" fill="none"><circle cx="14" cy="14" r="12" fill="#16a34a" stroke="#ffffff" stroke-width="2"/><path d="M9 10h10M18 10v9c0 .6-.4 1-1 1h-6c-.6 0-1-.4-1-1v-9M11 10V9c0-.6.4-1 1-1h4c.6 0 1 .4 1 1v1" stroke="#ffffff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.5 13v4M15.5 13v4" stroke="#ffffff" stroke-width="1.3" stroke-linecap="round"/></svg>`
        const tkoImg = new window.Image(28, 28)
        tkoImg.onload = () => map.current?.addImage('tko-icon', tkoImg)
        tkoImg.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(tkoSvg)
      }
      setMapLoaded(true)
    })

    return () => {
      map.current?.remove()
      map.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapStyle])

  // Fly to city when it changes
  useEffect(() => {
    if (!map.current || !mapLoaded) return
    map.current.flyTo({
      center: [city.lng, city.lat],
      zoom: city.zoom,
      duration: 2000,
      essential: true,
    })
  }, [city, mapLoaded])

  // Fly to a stop picked in the sidebar (списки камер / датчиков)
  useEffect(() => {
    // Без данных остановок запрос не тратим: по ссылке он приходит раньше них.
    if (!map.current || !mapLoaded || !busStopsData || !focusTarget || lastFocusRequest.current === focusTarget.requestId) return
    lastFocusRequest.current = focusTarget.requestId

    // Остановка может быть скрыта фильтром — тогда зумиться было бы не к чему.
    const feature = busStopsData?.features.find(f => f.properties.id === focusTarget.stopId)
    const filterKey = busStopStatusKey(feature?.properties.sensor_data)
    setBusStopFilters(prev => (prev[filterKey] ? prev : { ...prev, [filterKey]: true }))

    map.current.flyTo({
      center: [focusTarget.lng, focusTarget.lat],
      // Выше clusterMaxZoom, чтобы остановка не осталась внутри кластера.
      zoom: Math.max(map.current.getZoom(), 17.5),
      duration: 1200,
      essential: true,
    })

    if (feature) {
      setSelectedCamera(null)
      setSelectedBusStop({ ...feature.properties, initialTab: focusTarget.spiderify ? "cameras" : "sensors", initialCameraIndex: focusTarget.cameraIndex })
    }
  }, [focusTarget, mapLoaded, busStopsData, setBusStopFilters])





  // Add base map layers when map loads

  useEffect(() => {
    if (!mapLoaded) return
    addParks()
    addShoreline()
    addAnchors()
    addTkoSites()
    addRoads()
    addBusStops()
    addBusStopHeatmap()
    addSmartTransportStops()
    addCameraLayers()
    addAnchors()


  }, [mapLoaded, addRoads, addBusStops, addBusStopHeatmap, addSmartTransportStops, addCameraLayers, addParks, addAnchors, addShoreline, addTkoSites])

  // Sync parks data to source
  useEffect(() => {
    if (!map.current || !mapLoaded || !parksData) return
    const source = map.current.getSource("parks") as maplibregl.GeoJSONSource
    if (source) {
      source.setData(parksData)
      map.current.setLayoutProperty("parks-fill", "visibility", hasModule("parks") ? "visible" : "none")
      map.current.setLayoutProperty("parks-line", "visibility", hasModule("parks") ? "visible" : "none")
    }
  }, [mapLoaded, parksData, hasModule, addParks])

  // Sync anchors data to source (including radius polygons)
  useEffect(() => {
    if (!map.current || !mapLoaded || !anchorsData) return
    const source = map.current.getSource("anchors") as maplibregl.GeoJSONSource
    const radiusSource = map.current.getSource("anchors-radius") as maplibregl.GeoJSONSource

    if (source && radiusSource) {
      console.log(`[Map] Syncing ${anchorsData.features.length} anchors. First properties:`, anchorsData.features[0]?.properties)
      // Points are straightforward
      source.setData(anchorsData)

      // Radii need polygons
      const radiusGeoJSON: any = {
        type: "FeatureCollection",
        features: anchorsData.features.map(f => ({
          type: "Feature",
          properties: f.properties,
          geometry: {
            type: "Polygon",
            coordinates: [generateCirclePolygon(
              Number(f.properties.lat),
              Number(f.properties.lng),
              Number(f.properties.detection_radius)
            )]
          }
        }))
      }
      radiusSource.setData(radiusGeoJSON)

      // Visibility based on module
      const visibility = hasModule('transport') ? 'visible' : 'none'
      if (map.current.getLayer('anchors-radius-layer')) map.current.setLayoutProperty('anchors-radius-layer', 'visibility', visibility)
      if (map.current.getLayer('anchors-radius-outline')) map.current.setLayoutProperty('anchors-radius-outline', 'visibility', visibility)
      if (map.current.getLayer('anchors-points-layer')) map.current.setLayoutProperty('anchors-points-layer', 'visibility', visibility)
    }
  }, [mapLoaded, anchorsData, hasModule, addAnchors])

  // Sync shoreline visibility
  useEffect(() => {
    if (!map.current || !mapLoaded) return
    if (map.current.getLayer('shoreline-layer')) {
      map.current.setLayoutProperty('shoreline-layer', 'visibility', hasModule('shore') ? 'visible' : 'none')
    }
  }, [mapLoaded, hasModule, addShoreline])

  // Sync TKO sites data to source
  useEffect(() => {
    if (!map.current || !mapLoaded || !tkoSitesData) return
    const source = map.current.getSource("tko-sites") as maplibregl.GeoJSONSource
    const rawSource = map.current.getSource("tko-sites-raw") as maplibregl.GeoJSONSource
    if (!source || !rawSource) return

    source.setData(tkoSitesData)
    rawSource.setData(tkoSitesData)

    const isVisible = hasModule('asr')

    const clusterLayers = ["tko-sites-clusters", "tko-sites-cluster-count", "tko-sites-layer", "tko-sites-layer-symbol"]
    const rawLayers = ["tko-sites-layer-raw", "tko-sites-layer-raw-symbol"]

    clusterLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", isVisible && showClusters ? "visible" : "none")
      }
    })

    rawLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", isVisible && !showClusters ? "visible" : "none")
      }
    })
  }, [mapLoaded, tkoSitesData, hasModule, addTkoSites, showClusters])

  // Sync camera data to the GeoJSON source

  useEffect(() => {
    if (!map.current || !mapLoaded) return

    const source = map.current.getSource("cameras") as maplibregl.GeoJSONSource
    const rawSource = map.current.getSource("cameras-raw") as maplibregl.GeoJSONSource
    if (!source || !rawSource) return

    const visibleCameras = cameras.filter(camera => {
      if (camera.status === "online" && !cameraFilters.online) return false
      if (camera.status !== "online" && !cameraFilters.offline) return false
      if (camera.busStopId) return false // hide bus stop cameras from the main pool
      return true
    })

    const geojson: any = {
      type: "FeatureCollection",
      features: visibleCameras.map(camera => ({
        type: "Feature",
        properties: {
          id: camera.id,
          cameraIndex: camera.cameraIndex,
          name: camera.name,
          description: camera.description,
          status: camera.status,
          hlsUrl: camera.hlsUrl,
          rtspUrl: camera.rtspUrl,
          fovAngle: camera.fovAngle,
          fovDirection: camera.fovDirection,
          fovDistance: camera.fovDistance
        },
        geometry: {
          type: "Point",
          coordinates: [camera.lng, camera.lat]
        }
      }))
    }
    source.setData(geojson)
    rawSource.setData(geojson)

    const clusterLayers = ["cameras-clusters", "cameras-cluster-count", "cameras-layer", "cameras-layer-symbol"]
    const rawLayers = ["cameras-layer-raw", "cameras-layer-raw-symbol"]

    clusterLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", showClusters ? "visible" : "none")
      }
    })

    rawLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", showClusters ? "none" : "visible")
      }
    })

  }, [cameras, cameraFilters, mapLoaded, addCameraLayers, showClusters])

  // Sync roads data to the GeoJSON source
  useEffect(() => {
    if (!map.current || !mapLoaded || !roadsData) return
    const source = map.current.getSource("roads") as maplibregl.GeoJSONSource
    if (source) {
      let features = roadsData.features;

      // Apply dynamic status simulation or external override
      features = features.map((f: any) => {
        const osmId = f.properties.osm_id;
        const segmentId = osmId.toString();

        // Check for external override (e.g. from specific demo logic)
        if (statusOverride && statusOverride[segmentId]) {
          return {
            ...f,
            properties: { ...f.properties, status: statusOverride[segmentId] }
          };
        }

        // Fallback to time-based simulation if selectedTime is provided
        if (selectedTime) {
          return {
            ...f,
            properties: { ...f.properties, status: getSimulatedStatusAtTime(osmId, selectedTime) }
          };
        }

        return f;
      })

      // Apply contractor filter
      if (selectedContractor !== "all") {
        features = features.filter((f: any) => f.properties.contractor === selectedContractor)
      }

      const dataToSet: any = {
        type: "FeatureCollection",
        features: features
      }
      source.setData(dataToSet)
    }
  }, [roadsData, mapLoaded, addRoads, statusOverride, selectedContractor, selectedTime])


  // Sync bus stops data to the GeoJSON source
  useEffect(() => {
    if (!map.current || !mapLoaded || !busStopsData) return
    const source = map.current.getSource("bus-stops") as maplibregl.GeoJSONSource
    const rawSource = map.current.getSource("bus-stops-raw") as maplibregl.GeoJSONSource
    if (source && rawSource) {
      // Filter bus stops based on state
      const filteredFeatures = busStopsData.features.filter(f => {
        const sd: any = f.properties.sensor_data || {}

        // Клик по строке оснащения показывает весь свой класс и перекрывает
        // статусные фильтры: иначе выбранная строка могла бы дать пустую карту
        // (например, «Не в сети» по умолчанию выключено).
        if (stopClass !== "all") {
          if (stopClass === "cameras") return (sd.total_camera_count ?? 0) > 0
          if (stopClass === "sensors") return sd.has_controller === true
          // Клик по цифре «В сети» / «Не в сети» — те же правила, что у счётчиков.
          if (stopClass === "sensors-online" || stopClass === "sensors-offline") {
            if (sd.has_controller !== true || sd.sensors_history_known === false) return false
            return Boolean(sd.sensors_online) === (stopClass === "sensors-online")
          }
          const wanted = stopClass === "cameras-online" ? "online" : "offline"
          return cameras.some(c =>
            c.busStopId === f.properties.id
            && c.historyStatus !== "unknown"
            && (c.status === "online") === (wanted === "online"))
        }

        // Выбраны категории состояния — на карте ровно те остановки, что в счётчиках этих категорий.
        if (showStopConditions && conditionLevels.length > 0) {
          const level = stopConditions?.get(f.properties.id)?.level
          return level !== undefined && conditionLevels.includes(level)
        }

        return busStopFilters[busStopStatusKey(sd)]
      })

      // Flatten sensor_data for MapLibre expressions, and calculate camera count
      const flatData = {
        ...busStopsData,
        features: filteredFeatures.map(f => {
          const camCount = cameras.filter(c => c.busStopId === f.properties.id).length
          const condition = stopConditions?.get(f.properties.id)
          return {
            ...f,
            properties: {
              ...f.properties,
              ...(f.properties.sensor_data || {}),
              cameraCount: camCount,
              ...(condition ? {
                condition_color: CONDITION_COLORS[condition.level],
                condition_level: condition.level,
                condition_issues: condition.issues.join(", "),
              } : {}),
            }
          }
        })
      }
      source.setData(flatData as any)
      rawSource.setData(flatData as any)
    }
  }, [busStopsData, cameras, mapLoaded, addBusStops, busStopFilters, stopClass, stopConditions, showStopConditions, conditionLevels])

  // Карточки закреплённых остановок пересчитываются под момент слайдера.
  useEffect(() => {
    const instance = map.current
    if (!instance || !mapLoaded) return
    const popups = pinnedPopups.current
    for (const [stopId, popup] of popups) {
      if (pinnedStops.includes(stopId)) continue
      popups.delete(stopId)
      popup.remove()
    }
    const at = conditionTime ?? Date.now()
    for (const stopId of pinnedStops) {
      const feature = busStopsData?.features.find(f => f.properties.id === stopId)
      if (!feature) continue
      const openDetails = () => {
        setSelectedCamera(null)
        setSelectedBusStop({ id: stopId, name: feature.properties.name, description: feature.properties.description, address: feature.properties.address, sensor_data: feature.properties.sensor_data })
      }
      const content = pinnedStopContent(feature.properties, stopConditions?.get(stopId) ?? null, at, historySnapshot !== null, openDetails)
      const existing = popups.get(stopId)
      if (existing) {
        existing.setDOMContent(content)
        continue
      }
      const popup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, closeOnMove: false, offset: 12, maxWidth: "280px", className: "pinned-stop-popup" })
        .setLngLat(feature.geometry.coordinates)
        .setDOMContent(content)
        .addTo(instance)
      popup.on("close", () => {
        if (popups.get(stopId) !== popup) return
        popups.delete(stopId)
        setPinnedStops(prev => prev.filter(value => value !== stopId))
      })
      popups.set(stopId, popup)
    }
  }, [pinnedStops, busStopsData, stopConditions, conditionTime, historySnapshot, mapLoaded])

  useEffect(() => {
    conditionHoverRef.current = showStopConditions ? (stopId: number) => {
      const feature = busStopsData?.features.find(f => f.properties.id === stopId)
      if (!feature) return null
      return pinnedStopContent(feature.properties, stopConditions?.get(stopId) ?? null, conditionTime ?? Date.now(), historySnapshot !== null)
    } : null
  }, [showStopConditions, busStopsData, stopConditions, conditionTime, historySnapshot])

  useEffect(() => {
    const popups = pinnedPopups.current
    return () => {
      for (const popup of popups.values()) popup.remove()
      popups.clear()
    }
  }, [])

  // Остановки «Умного транспорта» грузятся только при включённом слое
  useEffect(() => {
    if (!showSmartTransportStops || !hasModule("stops") || smartTransportStops) return
    let active = true
    fetchSmartTransportStops().then(data => { if (active) setSmartTransportStops(data) })
    return () => { active = false }
  }, [showSmartTransportStops, hasModule, smartTransportStops])

  useEffect(() => {
    if (!map.current || !mapLoaded) return
    const source = map.current.getSource("smart-transport-stops") as maplibregl.GeoJSONSource
    if (!source) return
    if (smartTransportStops) source.setData(smartTransportStops as any)
    const visibility = showSmartTransportStops && hasModule("stops") ? "visible" : "none"
    for (const layer of ["smart-transport-stops-layer", "smart-transport-stops-layer-labels"]) {
      if (map.current.getLayer(layer)) map.current.setLayoutProperty(layer, "visibility", visibility)
    }
  }, [mapLoaded, smartTransportStops, showSmartTransportStops, hasModule, addSmartTransportStops])

  // Sync heatmap data to the GeoJSON source
  useEffect(() => {
    if (!map.current || !mapLoaded || !busStopsData) return
    const source = map.current.getSource("bus-stops-heatmap") as maplibregl.GeoJSONSource
    if (!source) return
    if (map.current.getLayer("bus-stops-heatmap-layer")) {
      map.current.setLayoutProperty("bus-stops-heatmap-layer", "visibility",
        showHeatmap && hasModule("stops") ? "visible" : "none")
    }

    let features: any[] = []

    if (heatmapMode === "safety") {
      if (!heatmapData) return
      const maxCount = heatmapData.maxAlertCount || 1

      // Build GeoJSON features: one point per bus stop with alertWeight
      features = busStopsData.features
        .map(f => {
          const entry = heatmapData.entries.find(e => e.busStopId === f.properties.id)
          if (!entry) return null
          return {
            type: "Feature" as const,
            properties: {
              busStopId: f.properties.id,
              name: f.properties.name,
              alertCount: entry.alertCount,
              alertWeight: entry.alertCount / maxCount, // 0–1 normalized
              maxSeverity: entry.maxSeverity,
            },
            geometry: f.geometry,
          }
        })
        .filter(Boolean)
    } else {
      if (!occupancyData) return
      const maxAverage = occupancyData.maxAveragePeople || 1

      // Build GeoJSON features: one point per bus stop with alertWeight
      features = busStopsData.features
        .map(f => {
          const entry = occupancyData.entries.find(e => e.busStopId === f.properties.id)
          if (!entry) return null
          return {
            type: "Feature" as const,
            properties: {
              busStopId: f.properties.id,
              name: f.properties.name,
              alertCount: Math.round(entry.averagePeople),
              alertWeight: entry.averagePeople / maxAverage, // 0–1 normalized
              maxSeverity: entry.peakPeople > 5 ? 3 : 1,
            },
            geometry: f.geometry,
          }
        })
        .filter(Boolean)
    }

    source.setData({ type: "FeatureCollection", features: features as any })

    // Toggle visibility
    if (map.current.getLayer("bus-stops-heatmap-layer")) {
      map.current.setLayoutProperty(
        "bus-stops-heatmap-layer",
        "visibility",
        showHeatmap && hasModule("stops") ? "visible" : "none"
      )
    }
  }, [heatmapData, occupancyData, heatmapMode, busStopsData, mapLoaded, showHeatmap, addBusStopHeatmap, hasModule])

  // Тепловая карта идёт за слайдером: окно «N часов до выбранного момента».
  // Момент округляется до 15 минут, чтобы протяжка слайдера не слала запрос на каждый шаг.
  const heatmapAt = historySnapshot && selectedTime ? Math.floor(selectedTime.getTime() / HEATMAP_STEP_MS) * HEATMAP_STEP_MS : null
  useEffect(() => {
    if (!hasModule('stops') || !showHeatmap) return
    let cancelled = false
    const at = heatmapAt === null ? undefined : new Date(heatmapAt)
    if (heatmapMode === "safety") {
      fetchBusStopHeatmapData(heatmapTimeWindow, heatmapAlertTypes, at).then(data => { if (!cancelled) setHeatmapData(data) })
    } else {
      fetchBusStopOccupancyHeatmapData(heatmapTimeWindow, at).then(data => { if (!cancelled) setOccupancyData(data) })
    }
    return () => { cancelled = true }
  }, [hasModule, showHeatmap, heatmapMode, heatmapTimeWindow, heatmapAlertTypes, heatmapAt])

  // Статусы датчиков и камер остановок меняются постоянно — перечитываем раз в минуту,
  // пока вкладка на экране. Геометрия при этом берётся из кэша, обновляется только статус.
  useEffect(() => {
    if (modulesLoading || !hasModule('stops')) return
    let active = true
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      fetchBusStopsGeoJSON().then(data => {
        if (active && data.features.length) setBusStopsData(sensorsOnly ? toSensorsOnlyStops(data) : data)
      })
    }
    const interval = setInterval(refresh, STOP_STATUS_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; clearInterval(interval); document.removeEventListener('visibilitychange', refresh) }
  }, [hasModule, sensorsOnly, modulesLoading])

  // Auto-refresh heatmap data every 5 minutes (только в живом режиме: прошлое не меняется)
  useEffect(() => {
    if (!hasModule('stops') || !showHeatmap || heatmapAt !== null) return
    const interval = setInterval(() => {
      if (heatmapMode === "safety") {
        fetchBusStopHeatmapData(heatmapTimeWindow, heatmapAlertTypes).then(setHeatmapData)
      } else {
        fetchBusStopOccupancyHeatmapData(heatmapTimeWindow).then(setOccupancyData)
      }
    }, 5 * 60 * 1000)
    return () => clearInterval(interval)
  }, [hasModule, showHeatmap, heatmapMode, heatmapTimeWindow, heatmapAlertTypes, heatmapAt])

  // Update bus stops visibility independently of full re-add
  useEffect(() => {
    if (!map.current || !mapLoaded) return
    // Состояние остановок смотрят по всему городу: группировка его прятала бы в синие кластеры.
    const clusters = showClusters && !showStopConditions
    const clusterLayers = ["bus-stops-condition-halo", "bus-stops-clusters", "bus-stops-cluster-count", "bus-stops-layer", "bus-stops-layer-symbol", "bus-stops-layer-badge-bg", "bus-stops-layer-badge-text"]
    const rawLayers = ["bus-stops-condition-halo-raw", "bus-stops-layer-raw", "bus-stops-layer-raw-symbol", "bus-stops-layer-raw-badge-bg", "bus-stops-layer-raw-badge-text"]

    clusterLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", hasModule("stops") && clusters ? "visible" : "none")
      }
    })

    rawLayers.forEach(l => {
      if (map.current!.getLayer(l)) {
        map.current!.setLayoutProperty(l, "visibility", hasModule("stops") && !clusters ? "visible" : "none")
      }
    })
  }, [showClusters, showStopConditions, mapLoaded, busStopsData, cameras, hasModule])

  // TKO coverage analysis layers
  useEffect(() => {
    if (!map.current || !mapLoaded) return

    const coverageSourceId = "tko-coverage-circles"
    const coverageLayerFill = "tko-coverage-fill"
    const coverageLayerLine = "tko-coverage-line"
    const blindSpotsSourceId = "tko-blind-spots"
    const blindSpotsLayerCircle = "tko-blind-spots-circle"
    const blindSpotsLayerPulse = "tko-blind-spots-pulse"

    // Create sources/layers if they don't exist
    if (!map.current.getSource(coverageSourceId)) {
      map.current.addSource(coverageSourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      })
      map.current.addLayer({
        id: coverageLayerFill,
        type: "fill",
        source: coverageSourceId,
        paint: {
          "fill-color": "#16a34a",
          "fill-opacity": 0.08
        },
        layout: { "visibility": "none" }
      })
      map.current.addLayer({
        id: coverageLayerLine,
        type: "line",
        source: coverageSourceId,
        paint: {
          "line-color": "#16a34a",
          "line-width": 1,
          "line-dasharray": [3, 2],
          "line-opacity": 0.4
        },
        layout: { "visibility": "none" }
      })
    }

    const blindSpotsClustersLayer = `${blindSpotsSourceId}-clusters`
    const blindSpotsClusterCountLayer = `${blindSpotsSourceId}-cluster-count`
    const blindSpotsRawSourceId = `${blindSpotsSourceId}-raw`
    const blindSpotsLayerCircleRaw = `${blindSpotsLayerCircle}-raw`
    const blindSpotsLayerPulseRaw = `${blindSpotsLayerPulse}-raw`

    if (!map.current.getSource(blindSpotsSourceId)) {
      // Clustered source (respects the "Группировка меток" toggle)
      map.current.addSource(blindSpotsSourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterMaxZoom: 18,
        clusterRadius: 50,
        clusterProperties: {
          hasNone: ["max", ["case", ["==", ["get", "coverage"], "none"], 1, 0]]
        }
      })
      // Raw (unclustered) source
      map.current.addSource(blindSpotsRawSourceId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      })

      // Cluster bubbles — red if the cluster contains any blind ("none") site, else amber
      map.current.addLayer({
        id: blindSpotsClustersLayer,
        type: "circle",
        source: blindSpotsSourceId,
        filter: ["has", "point_count"],
        paint: {
          "circle-radius": [
            "step",
            ["get", "point_count"],
            15,
            10, 20,
            50, 25
          ],
          "circle-color": [
            "case",
            [">", ["get", "hasNone"], 0], "#ef4444",
            "#f59e0b"
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#ffffff"
        },
        layout: { "visibility": "none" }
      })
      map.current.addLayer({
        id: blindSpotsClusterCountLayer,
        type: "symbol",
        source: blindSpotsSourceId,
        filter: ["has", "point_count"],
        layout: {
          "text-field": "{point_count_abbreviated}",
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          "visibility": "none"
        },
        paint: {
          "text-color": "#ffffff"
        }
      })

      const pulsePaint = {
        "circle-radius": 18,
        "circle-color": "transparent",
        "circle-stroke-width": 2,
        "circle-stroke-color": [
          "case",
          ["==", ["get", "coverage"], "none"], "#ef4444",
          "#f59e0b"
        ] as any,
        "circle-stroke-opacity": 0.6
      }
      const dotPaint = {
        "circle-radius": 6,
        "circle-color": [
          "case",
          ["==", ["get", "coverage"], "none"], "#ef4444",
          ["==", ["get", "coverage"], "partial"], "#f59e0b",
          "#16a34a"
        ] as any,
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff"
      }

      // Outer pulsing ring / inner dot for unclustered (singleton) points from the clustered source
      map.current.addLayer({
        id: blindSpotsLayerPulse,
        type: "circle",
        source: blindSpotsSourceId,
        filter: ["!", ["has", "point_count"]],
        paint: pulsePaint,
        layout: { "visibility": "none" }
      })
      map.current.addLayer({
        id: blindSpotsLayerCircle,
        type: "circle",
        source: blindSpotsSourceId,
        filter: ["!", ["has", "point_count"]],
        paint: dotPaint,
        layout: { "visibility": "none" }
      })

      // Raw (always-individual) pulse/dot layers for when clustering is off
      map.current.addLayer({
        id: blindSpotsLayerPulseRaw,
        type: "circle",
        source: blindSpotsRawSourceId,
        paint: pulsePaint,
        layout: { "visibility": "none" }
      })
      map.current.addLayer({
        id: blindSpotsLayerCircleRaw,
        type: "circle",
        source: blindSpotsRawSourceId,
        paint: dotPaint,
        layout: { "visibility": "none" }
      })

      // Click on a blind-spot cluster to zoom in
      map.current.on("click", blindSpotsClustersLayer, (e) => {
        const features = map.current?.queryRenderedFeatures(e.point, {
          layers: [blindSpotsClustersLayer]
        })
        if (!features?.length) return
        const clusterId = features[0].properties.cluster_id
        const source = map.current!.getSource(blindSpotsSourceId) as maplibregl.GeoJSONSource
        source.getClusterExpansionZoom(clusterId).then(zoom => {
          map.current?.easeTo({
            center: (features[0].geometry as any).coordinates,
            zoom: zoom + 1
          })
        })
      })
      map.current.on("mouseenter", blindSpotsClustersLayer, () => {
        map.current!.getCanvas().style.cursor = "pointer"
      })
      map.current.on("mouseleave", blindSpotsClustersLayer, () => {
        map.current!.getCanvas().style.cursor = ""
      })

      // Tooltip for blind spots — registered once here (not on every effect rerun) so
      // toggling "Анализ покрытия" doesn't stack up duplicate listeners/popups over time.
      const blindSpotPopup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 12,
      })

      const onBlindSpotEnter = (e: any) => {
        map.current!.getCanvas().style.cursor = "pointer"
        const feature = e.features?.[0]
        if (!feature) return

        const props = feature.properties as any
        const isNone = props.coverage === "none"
        const titleColor = isNone ? "#ef4444" : "#f59e0b"
        const badgeLabel = isNone ? "Слепая зона" : "Частичное покрытие"
        const distText = props.nearestCameraDistance === 999999 || isNaN(props.nearestCameraDistance)
          ? "Камеры отсутствуют"
          : `${props.nearestCameraDistance} м до ближайшей камеры`

        blindSpotPopup
          .setLngLat((e as any).lngLat)
          .setHTML(
            `<div class="map-popup">
              <div class="map-popup-title" style="color: ${titleColor}">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                <span>${escapeHtml(props.name ?? "")}</span>
              </div>
              ${formatTkoDescription(props.description)}
              <div class="map-popup-field-row"><span class="tko-popup-field-key">До камеры</span><span>${escapeHtml(distText)}</span></div>
              <div class="map-popup-footer">
                ${tkoStatusPillHtml(props.status)}
                <span class="map-popup-pill" style="background:${titleColor}1f;color:${titleColor};border-color:${titleColor}40">${badgeLabel}</span>
              </div>
            </div>`
          )
          .addTo(map.current!)
      }

      const onBlindSpotLeave = () => {
        map.current!.getCanvas().style.cursor = ""
        blindSpotPopup.remove()
      }

      map.current.on("mouseenter", blindSpotsLayerCircle, onBlindSpotEnter)
      map.current.on("mouseleave", blindSpotsLayerCircle, onBlindSpotLeave)
      map.current.on("mouseenter", blindSpotsLayerCircleRaw, onBlindSpotEnter)
      map.current.on("mouseleave", blindSpotsLayerCircleRaw, onBlindSpotLeave)
    }

    if (!showTkoCoverage || !hasModule('asr') || !tkoSitesData) {
      // Hide layers
      const layers = [
        coverageLayerFill, coverageLayerLine,
        blindSpotsLayerCircle, blindSpotsLayerPulse,
        blindSpotsClustersLayer, blindSpotsClusterCountLayer,
        blindSpotsLayerCircleRaw, blindSpotsLayerPulseRaw
      ]
      layers.forEach(l => {
        if (map.current!.getLayer(l)) map.current!.setLayoutProperty(l, "visibility", "none")
      })
      return
    }

    // Filter ONLY cameras belonging to 'asr' module (including offline cameras)
    const asrCameras = cameras.filter(c => c.module === 'asr')

    // Build coverage circles around ASR cameras
    const circlesGeoJSON: any = {
      type: "FeatureCollection",
      features: asrCameras.map(cam => ({
        type: "Feature",
        properties: { name: cam.name },
        geometry: {
          type: "Polygon",
          coordinates: [generateCirclePolygon(cam.lat, cam.lng, TKO_COVERAGE_RADIUS)]
        }
      }))
    }

    const coverageSource = map.current.getSource(coverageSourceId) as maplibregl.GeoJSONSource
    if (coverageSource) coverageSource.setData(circlesGeoJSON)

    // For each TKO site, compute distance to nearest ASR camera
    const blindSpotFeatures = tkoSitesData.features.map(f => {
      const siteLng = f.geometry?.coordinates?.[0] ?? f.properties?.lng
      const siteLat = f.geometry?.coordinates?.[1] ?? f.properties?.lat

      if (!siteLat || !siteLng) return null

      let minDist = Infinity
      for (const cam of asrCameras) {
        const d = haversineDistance(siteLat, siteLng, cam.lat, cam.lng)
        if (d < minDist) minDist = d
      }

      let coverage: string
      if (asrCameras.length === 0 || minDist > TKO_WARN_RADIUS) {
        coverage = "none" // red
      } else if (minDist > TKO_COVERAGE_RADIUS) {
        coverage = "partial" // yellow
      } else {
        coverage = "covered" // green — camera is in coverage range
      }

      // Only show uncovered (none) / partially covered (partial)
      if (coverage === "covered") return null

      return {
        type: "Feature",
        properties: {
          ...f.properties,
          coverage,
          nearestCameraDistance: Math.round(minDist),
        },
        geometry: f.geometry
      }
    }).filter(Boolean)

    const blindSpotsGeoJSON = { type: "FeatureCollection", features: blindSpotFeatures as any }
    const blindSource = map.current.getSource(blindSpotsSourceId) as maplibregl.GeoJSONSource
    if (blindSource) blindSource.setData(blindSpotsGeoJSON as any)
    const blindRawSource = map.current.getSource(blindSpotsRawSourceId) as maplibregl.GeoJSONSource
    if (blindRawSource) blindRawSource.setData(blindSpotsGeoJSON as any)

    // Show layers — clustered set follows the "Группировка меток" toggle, same as TKO sites
    const coverageAreaLayers = [coverageLayerFill, coverageLayerLine]
    coverageAreaLayers.forEach(l => {
      if (map.current!.getLayer(l)) map.current!.setLayoutProperty(l, "visibility", "visible")
    })

    const clusteredLayers = [blindSpotsClustersLayer, blindSpotsClusterCountLayer, blindSpotsLayerCircle, blindSpotsLayerPulse]
    clusteredLayers.forEach(l => {
      if (map.current!.getLayer(l)) map.current!.setLayoutProperty(l, "visibility", showClusters ? "visible" : "none")
    })

    const rawLayers = [blindSpotsLayerCircleRaw, blindSpotsLayerPulseRaw]
    rawLayers.forEach(l => {
      if (map.current!.getLayer(l)) map.current!.setLayoutProperty(l, "visibility", showClusters ? "none" : "visible")
    })

  }, [showTkoCoverage, mapLoaded, cameras, tkoSitesData, hasModule, showClusters])

  // Update/show FOV
  useEffect(() => {
    if (!map.current || !mapLoaded) return

    const sourceId = "camera-fovs"
    const layerId = "camera-fovs-layer"

    const updateFovs = () => {
      // Find cameras that should have FOV visible
      const fovCameras = cameras.filter(camera => {
        const isVisible = (camera.status === "online" && cameraFilters.online) || (camera.status !== "online" && cameraFilters.offline)
        if (!isVisible) return false

        return (showAllFov && !stopsOnly) || (hoveredCamera && camera.id === hoveredCamera.id)
      })

      const features = fovCameras.map(camera => ({
        type: "Feature",
        properties: {
          id: camera.id,
          isHovered: hoveredCamera?.id === camera.id,
          status: camera.status
        },
        geometry: {
          type: "Polygon",
          coordinates: [generateFovPolygon(
            camera.lat,
            camera.lng,
            camera.fovDirection,
            camera.fovAngle,
            camera.fovDistance
          )]
        }
      }))

      const geojson: any = {
        type: "FeatureCollection",
        features: features
      }

      const source = map.current?.getSource(sourceId) as maplibregl.GeoJSONSource
      if (source) {
        source.setData(geojson)
      } else {
        map.current?.addSource(sourceId, {
          type: "geojson",
          data: geojson
        })

        map.current?.addLayer({
          id: layerId,
          type: "fill",
          source: sourceId,
          paint: {
            "fill-color": [
              "case",
              ["==", ["get", "status"], "online"], "#4ade80",
              "#6b7280"
            ],
            "fill-opacity": [
              "case",
              ["boolean", ["get", "isHovered"], false], 0.4,
              0.15
            ]
          }
        })

        map.current?.addLayer({
          id: `${layerId}-outline`,
          type: "line",
          source: sourceId,
          paint: {
            "line-color": [
              "case",
              ["==", ["get", "status"], "online"], "#22c55e",
              "#9ca3af"
            ],
            "line-width": [
              "case",
              ["boolean", ["get", "isHovered"], false], 2,
              0.5
            ],
            "line-opacity": 0.6
          }
        })
      }
    }

    if (map.current.isStyleLoaded()) {
      updateFovs()
    } else {
      map.current.once("idle", updateFovs)
    }

    return () => {
      // No cleanup needed here as we reuse the source/layers
    }
  }, [cameras, cameraFilters, showAllFov, stopsOnly, hoveredCamera, mapLoaded])

  // Блок «Состояние остановок» живёт в правой панели страницы (слот #stop-conditions-slot),
  // а не в «Слоях». Без слота (мобильная раскладка) остаётся в «Слоях».
  const [stopConditionsSlot, setStopConditionsSlot] = useState<HTMLElement | null>(null)
  // Карточка-слот в правой панели появляется после загрузки модулей, иногда позже карты:
  // ждём её появления, иначе галочка терялась (карточка была пустой).
  useEffect(() => {
    const find = () => {
      const slot = document.getElementById("stop-conditions-slot")
      return slot && slot.offsetParent !== null ? slot : null
    }
    const initial = find()
    setStopConditionsSlot(initial)
    if (initial) return
    const observer = new MutationObserver(() => {
      const slot = find()
      if (!slot) return
      setStopConditionsSlot(slot)
      observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  const stopConditionsBlock = !sensorsOnly && hasModule("stops") ? (
    <div className="space-y-2">
      <div className="flex items-center space-x-2">
        <Checkbox id="stop-conditions" checked={showStopConditions} onCheckedChange={(checked) => setShowStopConditions(!!checked)} />
        <Label htmlFor="stop-conditions" className="text-sm cursor-pointer font-medium">Показать на карте</Label>
      </div>
      {showStopConditions && (
        <div className="space-y-1 text-xs text-muted-foreground">
          {conditionError ? <div className="text-destructive">{conditionError}</div> : !conditionHistory ? <div>Загрузка…</div> : (
            <>
            {(["ok", "warn", "bad", "unknown"] as const).map(level => {
              const checked = conditionLevels.includes(level)
              return (
              <label key={level} className={`flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 hover:bg-muted/60 ${conditionLevels.length > 0 && !checked ? "opacity-50" : ""}`}>
                <Checkbox
                  checked={checked}
                  onCheckedChange={(value) => setConditionLevels(prev => value ? [...prev.filter(item => item !== level), level] : prev.filter(item => item !== level))}
                  aria-label={CONDITION_LABELS[level]}
                  className="h-3.5 w-3.5"
                />
                <span className="relative flex h-4 w-4 items-center justify-center">
                  <span className="absolute inset-0 rounded-full opacity-40 blur-[2px]" style={{ backgroundColor: level === "unknown" ? "transparent" : CONDITION_COLORS[level] }} />
                  <span className="relative h-2.5 w-2.5 rounded-full border-[3px] bg-white" style={{ borderColor: CONDITION_COLORS[level] }} />
                </span>
                <span className="flex-1">{CONDITION_LABELS[level]}</span>
                <span className="tabular-nums">{conditionCounts[level]}</span>
              </label>
              )
            })}
            {conditionLevels.length > 0 && (
              <button type="button" className="px-1 pt-1 text-primary hover:underline" onClick={() => setConditionLevels([])}>Показать все</button>
            )}
            </>
          )}
        </div>
      )}
    </div>
  ) : null

  return (
    <>
      <div ref={mapContainer} className="w-full h-full rounded-lg" />

      {mapError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-background/85 p-6 text-center">
          <div className="max-w-md space-y-2">
            <p className="font-medium">Карта недоступна: браузер не может создать WebGL-контекст</p>
            <p className="text-sm text-muted-foreground">
              Включите аппаратное ускорение (Firefox: about:config → webgl.force-enabled = true),
              обновите драйвер видеокарты или откройте страницу в другом браузере.
            </p>
            <p className="text-xs text-muted-foreground break-words opacity-70">{mapError}</p>
          </div>
        </div>
      )}

      {/* Map Controls */}
      <div className="absolute top-4 left-4 z-10 flex flex-col items-start gap-2">
        {hasModule('roads') && (
          <Select value={selectedContractor} onValueChange={setSelectedContractor}>
            <SelectTrigger className="w-72 bg-card text-card-foreground border border-border rounded-lg h-10 shadow-sm font-medium">
              <SelectValue placeholder="Выберите подрядчика" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Все подрядчики</SelectItem>
              <SelectItem value="Подрядчик 1">Подрядчик 1</SelectItem>
              <SelectItem value="Подрядчик 2">Подрядчик 2</SelectItem>
              <SelectItem value="Подрядчик 3">Подрядчик 3</SelectItem>
              <SelectItem value="Подрядчик 4">Подрядчик 4</SelectItem>
              <SelectItem value="Подрядчик 5">Подрядчик 5</SelectItem>
            </SelectContent>
          </Select>
        )}

        <SokolTemperature reading={outdoorTemperature} />
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-2 h-10 px-3 rounded-lg bg-card text-card-foreground border border-border shadow-sm text-sm font-medium hover:bg-accent transition-colors"
            >
              <Layers className="h-4 w-4" />
              Слои
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-4 space-y-4">
            {/* Display Toggles */}
            <div className="space-y-3">
              <div className="font-medium text-sm border-b pb-1 mb-2">Отображение</div>
              <div className="flex items-center space-x-2">
                <Checkbox id="clusters" checked={showClusters} onCheckedChange={(checked) => setShowClusters(!!checked)} />
                <Label htmlFor="clusters" className="text-sm font-medium leading-none cursor-pointer">Группировка меток</Label>
              </div>
              {!stopsOnly && (
                <div className="flex items-center space-x-2">
                  <Checkbox id="fovs" checked={showAllFov} onCheckedChange={(checked) => setShowAllFov(!!checked)} />
                  <Label htmlFor="fovs" className="text-sm font-medium leading-none cursor-pointer">Азимуты камер</Label>
                </div>
              )}
            </div>

            {/* Camera Filters */}
            {!stopsOnly && (
            <div className="space-y-3">
              <div className="font-medium text-sm border-b pb-1 mb-2">Камеры</div>
              <div className="flex items-center space-x-2">
                <Checkbox id="cam-online" checked={cameraFilters.online} onCheckedChange={(checked) => setCameraFilters(prev => ({ ...prev, online: !!checked }))} />
                <Label htmlFor="cam-online" className="text-sm cursor-pointer">Показывать рабочие</Label>
              </div>
              <div className="flex items-center space-x-2">
                <Checkbox id="cam-offline" checked={cameraFilters.offline} onCheckedChange={(checked) => setCameraFilters(prev => ({ ...prev, offline: !!checked }))} />
                <Label htmlFor="cam-offline" className="text-sm cursor-pointer">Показывать не в сети</Label>
              </div>
            </div>
            )}

            {/* Тепловая карта остановок; фильтры статусов живут в боковой панели */}
            {hasModule('stops') && !sensorsOnly && (
              <div className="space-y-3">
                <div className="font-medium text-sm border-b pb-1 mb-2">Остановки</div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <Checkbox id="bus-heatmap" checked={showHeatmap} onCheckedChange={(checked) => setShowHeatmap(!!checked)} />
                    <Label htmlFor="bus-heatmap" className="text-sm cursor-pointer font-medium">Тепловая карта</Label>
                  </div>
                  
                  {/* Heatmap Settings Popover */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <button className="text-muted-foreground hover:text-foreground transition-colors p-1">
                        <Settings2 className="h-4 w-4" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent side="right" className="w-64 p-4 space-y-4">
                      <div className="space-y-2">
                        <h4 className="font-medium text-sm">Показатель</h4>
                        <Select value={heatmapMode} onValueChange={(v: "safety" | "occupancy") => setHeatmapMode(v)}>
                          <SelectTrigger className="h-8 text-sm">
                            <SelectValue placeholder="Выберите показатель" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="safety">События безопасности</SelectItem>
                            <SelectItem value="occupancy">Загруженность остановок</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-2">
                        <h4 className="font-medium text-sm">Период данных</h4>
                        <Select value={heatmapTimeWindow.toString()} onValueChange={(v) => setHeatmapTimeWindow(Number(v))}>
                          <SelectTrigger className="h-8 text-sm">
                            <SelectValue placeholder="Выберите период" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="24">За последние 24 часа</SelectItem>
                            <SelectItem value="48">За последние 48 часов</SelectItem>
                            <SelectItem value="168">За последнюю неделю</SelectItem>
                            <SelectItem value="336">За последние 2 недели</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      {heatmapMode === "safety" && (
                        <div className="space-y-2">
                          <h4 className="font-medium text-sm">Типы событий</h4>
                          <div className="space-y-1.5 max-h-[160px] overflow-y-auto pr-1">
                            {STOP_SAFETY_ALERT_TYPES.map((type) => {
                              const isChecked = heatmapAlertTypes.includes(type)
                              return (
                                <div key={type} className="flex items-center space-x-2">
                                  <Checkbox 
                                    id={`heatmap-type-${type}`}
                                    checked={isChecked}
                                    onCheckedChange={(checked) => {
                                      if (checked) {
                                        setHeatmapAlertTypes(prev => [...prev, type])
                                      } else {
                                        setHeatmapAlertTypes(prev => prev.filter(t => t !== type))
                                      }
                                    }}
                                  />
                                  <Label htmlFor={`heatmap-type-${type}`} className="text-xs font-normal cursor-pointer leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70">
                                    {STOP_SAFETY_ALERT_LABELS[type]}
                                  </Label>
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </PopoverContent>
                  </Popover>
                </div>
                {showHeatmap && (
                  <div className="text-xs text-muted-foreground pl-6 -mt-1">
                    {heatmapMode === "safety" && heatmapData
                      ? `${heatmapData.totalAlerts} событий за ${heatmapTimeWindow} ч${heatmapAt !== null ? ` до ${new Date(heatmapAt).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : ""}`
                      : "Загруженность по датчикам пассажиропотока"}
                  </div>
                )}
                {!stopConditionsSlot && stopConditionsBlock}
                <div className="flex items-center space-x-2">
                  <Checkbox id="smart-transport-stops" checked={showSmartTransportStops} onCheckedChange={(checked) => setShowSmartTransportStops(!!checked)} />
                  <Label htmlFor="smart-transport-stops" className="text-sm cursor-pointer font-medium">Остановки «Умного транспорта»</Label>
                </div>
                {showSmartTransportStops && (
                  <div className="text-xs text-muted-foreground pl-6 -mt-1 space-y-1">
                    <div>
                      {smartTransportStops
                        ? `${smartTransportStops.features.length} остановок${smartTransportStops.features[0] ? `, выгрузка ${new Date(smartTransportStops.features[0].properties.fetched_at).toLocaleDateString("ru-RU")}` : ""}`
                        : "Загрузка…"}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-[#8b5cf6]" />
                      <span>Есть наша в пределах {SMART_TRANSPORT_MATCH_RADIUS_M} м</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-[#f59e0b]" />
                      <span>Ближайшая наша в {SMART_TRANSPORT_MATCH_RADIUS_M}–150 м</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-[#ec4899]" />
                      <span>Нашей рядом нет (&gt;150 м)</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TKO Coverage Analysis */}
            {hasModule('asr') && (
              <div className="space-y-3">
                <div className="font-medium text-sm border-b pb-1 mb-2">Площадки ТКО</div>
                <div className="flex items-center space-x-2">
                  <Checkbox id="tko-coverage" checked={showTkoCoverage} onCheckedChange={(checked) => setShowTkoCoverage(!!checked)} />
                  <Label htmlFor="tko-coverage" className="text-sm cursor-pointer font-medium">Анализ покрытия</Label>
                </div>
                {showTkoCoverage && (
                  <div className="text-xs text-muted-foreground pl-6 -mt-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-[#ef4444]" />
                      <span>Слепая зона (&gt;{TKO_WARN_RADIUS}м до камеры)</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-2.5 h-2.5 rounded-full bg-[#f59e0b]" />
                      <span>Частичное покрытие ({TKO_COVERAGE_RADIUS}–{TKO_WARN_RADIUS}м)</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full border border-dashed border-[#16a34a] bg-[#16a34a]/10" />
                      <span>Зона покрытия камер ({TKO_COVERAGE_RADIUS}м)</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </PopoverContent>
        </Popover>
      </div>

      {stopConditionsSlot && stopConditionsBlock && createPortal(stopConditionsBlock, stopConditionsSlot)}
      <VideoModal
        camera={selectedBusStop ? null : selectedCamera}
        onClose={() => setSelectedCamera(null)}
      />

      <BusStopModal
        outdoorTemperature={outdoorTemperature}
        key={selectedBusStop?.id ?? "closed"}
        historicalAt={historySnapshot?.at}
        busStop={selectedBusStop && {
          ...selectedBusStop,
          sensor_data: busStopsData?.features.find(feature => feature.properties.id === selectedBusStop.id)?.properties.sensor_data ?? selectedBusStop.sensor_data,
        }}
        cameras={cameras.filter(camera => camera.busStopId === selectedBusStop?.id)}
        onClose={() => { setSelectedBusStop(null); setSelectedCamera(null) }}
      />
    </>
  )
}
