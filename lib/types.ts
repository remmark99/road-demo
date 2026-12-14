export type RoadStatus = "clean" | "dirty" | "warning" | "unknown"

export interface Camera {
  id: string
  historyStatus?: "online" | "offline" | "unknown"
  cameraIndex: number
  name: string
  description: string
  lat: number
  lng: number
  rtspUrl: string | null
  hlsUrl: string | null
  status: "online" | "offline"
  fovAngle: number      // degrees (e.g., 60)
  fovDirection: number  // degrees 0-360 (0 = North)
  fovDistance: number   // meters
  module?: string
  excluded?: boolean
  busStopId?: number | null
}

export interface RoadSegment {
  id: string
  name: string
  startCameraId?: string | null
  endCameraId?: string | null
  coordinates: [number, number][]
  currentStatus: RoadStatus
}

export interface RoadStatusHistory {
  timestamp: Date
  status: RoadStatus
  segmentId: string
}

export interface Notification {
  id: string
  timestamp: Date
  type: "status_change" | "maintenance" | "alert"
  title: string
  description: string
  segmentId: string
  previousStatus?: RoadStatus
  newStatus?: RoadStatus
  videoClipUrl?: string
}

export interface DashboardStats {
  totalSegments: number
  cleanSegments: number
  dirtySegments: number
  avgCleanTime: number
  lastUpdated: Date
}

export interface Alert {
  id: string
  module_name: string
  alert_type: string
  severity: number
  message: string
  metadata: Record<string, unknown> | null
  timestamp: string
  video_timestamp: number
  source_video: string
  clip_path: string | null
  created_at: string | null
  camera_index: number | null
}

export interface Anchor {
  id: number
  name: string
  description: string | null
  lat: number
  lng: number
  detection_radius: number // in meters
  status: 'active' | 'inactive'
}

export interface AnchorsGeoJSON {
  type: 'FeatureCollection'
  features: {
    type: 'Feature'
    properties: Anchor
    geometry: {
      type: 'Point'
      coordinates: [number, number]
    }
  }[]
}

export interface TkoSite {
  id: number
  siteIndex: number
  name: string
  description: string | null
  lat: number
  lng: number
  status: 'active' | 'inactive'
  module: string
}

export interface TkoSitesGeoJSON {
  type: 'FeatureCollection'
  features: {
    type: 'Feature'
    properties: TkoSite
    geometry: {
      type: 'Point'
      coordinates: [number, number]
    }
  }[]
}

/**
 * Запрос «показать на карте» из боковой панели: карта улетает к остановке,
 * при необходимости включает нужный фильтр и раскрывает её камеры.
 */
export interface MapFocusTarget {
  stopId: number
  lng: number
  lat: number
  /** Фокус пришёл из списка камер — раскрыть камеры остановки. */
  spiderify?: boolean
  /** Камера, которую показать в карточке остановки. */
  cameraIndex?: number
  /** Растёт с каждым кликом, чтобы повторный выбор той же цели тоже сработал. */
  requestId: number
}

/**
 * Разбивка остановок по оснащению в боковой панели. Клик по строке оставляет
 * на карте только остановки этого класса; "all" — фильтр снят.
 *
 * Класс считается по оборудованию, а не по списку: "sensors" — смонтирован
 * контроллер, "cameras" — есть привязанные камеры. Остановки без оборудования
 * отбираются статусным фильтром в BUS_STOP_STATUS_ORDER.
 *
 * Группы "<оборудование>-online/offline" — клик по цифре «В сети» / «Не в сети»:
 * остановки, чей контроллер (или хотя бы одна камера) сейчас в этом статусе.
 */
export type StopEquipmentClass =
    | "all"
    | "cameras"
    | "sensors"
    | "cameras-online"
    | "cameras-offline"
    | "sensors-online"
    | "sensors-offline"
