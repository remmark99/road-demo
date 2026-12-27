import type { SupabaseClient } from "@supabase/supabase-js"
import { getDoorEpisode } from "@/lib/notifications/door-episode"
import { isLikelyImageUrl } from "@/lib/notifications/image"
import { getNotificationEventTypeLabel } from "@/lib/notifications/catalog"
import { resolveNotificationDetails } from "@/lib/notifications/render"
import type {
  NotificationDelivery,
  NotificationEventPayload,
  NotificationPlaceKind,
} from "@/lib/notifications/types"
import { getVandalismEpisode, vandalismKindLabel } from "@/lib/notifications/vandalism-episode"
import {
  getStopComplexByCameraIndex,
  getStopComplexByLocationId,
} from "@/lib/stop-analytics-config"

const STOP_CAMERA_OFFSET = 10_000
const MASS_STOP_LIST_LIMIT = 5

/**
 * Фото в MAX прикладываем только для событий, где кадр сразу помогает
 * оценить обстановку (открытая дверь, датчик стекла, бездомные собаки).
 */
export const MAX_IMAGE_EVENT_TYPES = new Set([
  "memorial_intrusion",
  "memorial_vandalism",
  "open_door",
  "dogs_without_people",
  "incident",
  "glass_break",
  "digital input",
])

export function shouldAttachMaxImage(eventType: string): boolean {
  return MAX_IMAGE_EVENT_TYPES.has(eventType)
}

const GENERIC_CAMERA_DESCRIPTIONS = new Set([
  "неизвестное местоположение",
  "радар с камерой",
])

interface AlertRecord {
  id: string
  module_name: string | null
  alert_type: string | null
  severity: number | null
  message: string | null
  metadata: Record<string, unknown> | null
  timestamp: string | null
  clip_path: string | null
  camera_index: number | null
}

interface ControllerAlertRecord {
  id: string
  module_name: string | null
  bus_stop_id: number | null
  element: number | null
  address: number | null
  category: string | null
  value: number | null
  alarm: string | null
  message: string | null
  clip_path: string | null
  metadata: Record<string, unknown> | null
  created_at: string | null
}

interface CameraRecord {
  camera_index: number
  name: string | null
  description: string | null
  module: string | null
  bus_stop_id: number | null
}

interface StopRecord {
  id: number
  name: string | null
  short_name: string | null
  description: string | null
  address: string | null
  stop_code?: string | null
}

interface OutageRecord {
  id: number
  equipment_type: string
  equipment_id: number
  bus_stop_id: number | null
  location_id: string | null
}

interface LyingEpisodeRecord {
  alert_id: string
  first_image_url: string | null
  canonical_subject: Record<string, unknown> | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function readNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function readInt(value: unknown): number | null {
  const num = readNumber(value)
  return num !== null && Number.isInteger(num) ? num : null
}

function readIntArray(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => readInt(item))
    .filter((item): item is number => item !== null)
}

function normalizeForComparison(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"'.,:;()—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function normalizeLocationCode(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  return trimmed.match(/\d+[-–]\d+/)?.[0]?.replace("–", "-") ?? trimmed
}

/**
 * Человеческое название остановки с адресом, чтобы однозначно отличать
 * одноимённые остановки на разных улицах («Филармония (улица Энгельса, д.18)»).
 */
export function formatStopPlace(stop: StopRecord | undefined | null): string | null {
  if (!stop) return null
  const name = readString(stop.name)
  const address = readString(stop.address)
  const direction = readString(stop.description)
  const shortName = readString(stop.short_name)

  if (name && address) {
    const normName = normalizeForComparison(name)
    const normAddress = normalizeForComparison(address)
    if (normName === normAddress || normName.includes(normAddress)) {
      return name
    }
    return address.includes("(") ? `${name} — ${address}` : `${name} (${address})`
  }
  if (name && direction) {
    const normName = normalizeForComparison(name)
    const normDirection = normalizeForComparison(direction)
    if (normName !== normDirection && !normName.includes(normDirection)) {
      return direction.includes("(") ? `${name} — ${direction}` : `${name} (${direction})`
    }
    return name
  }
  if (name) return name
  if (address) return address
  if (shortName) return `Остановка № ${shortName}`
  return null
}

function formatCameraFallback(camera: CameraRecord | undefined | null, cameraIndex: number | null): string | null {
  const description = readString(camera?.description)
  if (
    description
    && !GENERIC_CAMERA_DESCRIPTIONS.has(description.toLowerCase())
    && !/^\d+\s*шт\.?$/i.test(description)
  ) {
    return description
  }
  const name = readString(camera?.name)
  if (name) return name
  if (cameraIndex !== null) {
    const normalized = cameraIndex >= STOP_CAMERA_OFFSET ? cameraIndex - STOP_CAMERA_OFFSET : cameraIndex
    return `Камера № ${normalized}`
  }
  return null
}

function plural(n: number, forms: readonly [string, string, string]): string {
  const abs = Math.abs(n) % 100
  const mod10 = abs % 10
  if (abs >= 11 && abs <= 14) return forms[2]
  if (mod10 === 1) return forms[0]
  if (mod10 >= 2 && mod10 <= 4) return forms[1]
  return forms[2]
}

function formatDurationRu(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return "менее минуты"
  const hours = Math.floor(minutes / 60)
  if (hours < 1) return `${minutes} мин`
  const days = Math.floor(hours / 24)
  if (days < 1) {
    const remMin = minutes % 60
    return remMin > 0 ? `${hours} ч ${remMin} мин` : `${hours} ч`
  }
  const remHours = hours % 24
  return remHours > 0 ? `${days} дн ${remHours} ч` : `${days} дн`
}

function formatTempRu(value: number): string {
  const formatted = value.toLocaleString("ru-RU", { maximumFractionDigits: 1 }).replace("-", "−")
  return `${formatted} °C`
}

function formatStopList(labels: readonly string[]): string {
  const unique: string[] = []
  for (const label of labels) {
    if (label && !unique.includes(label)) unique.push(label)
  }
  const shown = unique.slice(0, MASS_STOP_LIST_LIMIT).join(", ")
  const rest = unique.length - MASS_STOP_LIST_LIMIT
  return rest > 0 ? `${shown} и ещё ${rest}` : shown
}

function extractLocationId(metadata: Record<string, unknown> | null): string | null {
  if (!metadata) return null
  return (
    readString(metadata.location_id)
    ?? readString(metadata.locationId)
    ?? readString(metadata.stop_location_id)
  )
}

function extractExplicitStopId(metadata: Record<string, unknown> | null): number | null {
  if (!metadata) return null
  const raw = readInt(metadata.bus_stop_id) ?? readInt(metadata.stop_id)
  if (raw !== null && raw > 0) return raw
  const locationId = extractLocationId(metadata)
  const stopMatch = locationId?.match(/^stop-(\d+)$/i)
  if (stopMatch) {
    const parsed = Number.parseInt(stopMatch[1], 10)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return null
}

function expandCameraCandidates(cameraIndex: number, isStopsModule: boolean): number[] {
  const list = [cameraIndex]
  if (isStopsModule && cameraIndex >= 0) {
    // В public.cameras остановочные камеры хранятся со смещением +10000
    // (131 → 10131, 21232 → 31232), а в alerts.camera_index встречается как
    // VMS-индекс, так и индекс со смещением — проверяем оба направления.
    list.push(cameraIndex + STOP_CAMERA_OFFSET)
    if (cameraIndex >= STOP_CAMERA_OFFSET) {
      list.push(cameraIndex - STOP_CAMERA_OFFSET)
    }
  }
  return list
}

function pickCameraRow(
  camerasByIndex: ReadonlyMap<number, CameraRecord>,
  cameraIndex: number | null,
  moduleName: string,
): CameraRecord | null {
  if (cameraIndex === null) return null
  const isStops = moduleName === "stops"
  const candidates = expandCameraCandidates(cameraIndex, isStops)
    .map((idx) => camerasByIndex.get(idx))
    .filter((row): row is CameraRecord => Boolean(row))

  if (candidates.length === 0) return null
  if (isStops) {
    const stopCandidates = candidates.filter((row) => !row.module || row.module === "stops")
    return (
      stopCandidates.find((row) => row.module === "stops" && row.bus_stop_id != null)
      ?? stopCandidates.find((row) => row.bus_stop_id != null)
      ?? stopCandidates.find((row) => row.module === "stops")
      ?? stopCandidates[0]
      ?? null
    )
  }
  return candidates.find((row) => row.module === moduleName) ?? candidates[0]
}

function extractAlertImageUrl(
  alert: AlertRecord | undefined,
  lyingEpisode: LyingEpisodeRecord | undefined,
  fallbackClipPath: string | null | undefined,
): string | null {
  const metadata = asRecord(alert?.metadata)
  const candidates: Array<string | null | undefined> = []

  const doorEp = asRecord(metadata?.door_episode)
  if (doorEp) candidates.push(readString(doorEp.first_image_url))

  const binEp = asRecord(metadata?.bin_episode)
  if (binEp) candidates.push(readString(binEp.first_image_url))

  const abandonedEp = asRecord(metadata?.abandoned_episode)
  if (abandonedEp) candidates.push(readString(abandonedEp.first_image_url))

  const vandalismEp = asRecord(metadata?.vandalism_episode)
  if (vandalismEp) {
    candidates.push(readString(vandalismEp.first_image_url))
    if (Array.isArray(vandalismEp.stages)) {
      for (const stage of vandalismEp.stages) {
        const stageRec = asRecord(stage)
        const images = asRecord(stageRec?.images)
        if (images) {
          candidates.push(readString(images.after), readString(images.frame), readString(images.comparison))
        }
      }
    }
  }

  if (lyingEpisode) candidates.push(readString(lyingEpisode.first_image_url))

  candidates.push(readString(metadata?.image_url))
  candidates.push(readString(alert?.clip_path))
  candidates.push(readString(fallbackClipPath))

  for (const url of candidates) {
    if (url && isLikelyImageUrl(url)) return url
  }
  return null
}

function extractControllerImageUrl(
  alert: ControllerAlertRecord | undefined,
  fallbackClipPath: string | null | undefined,
): string | null {
  const metadata = asRecord(alert?.metadata)
  const glassEp = asRecord(metadata?.glass_episode)
  const candidates: Array<string | null | undefined> = []

  if (glassEp && Array.isArray(glassEp.first_evidence)) {
    const evidence = glassEp.first_evidence
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => Boolean(item))
    const prioritized = [
      ...evidence.filter((item) => item.damaged === true),
      ...evidence.filter((item) => item.damaged !== true),
    ]
    for (const item of prioritized) {
      const after = asRecord(item.after)
      candidates.push(readString(after?.url))
    }
  }

  candidates.push(readString(alert?.clip_path))
  candidates.push(readString(fallbackClipPath))

  for (const url of candidates) {
    if (url && isLikelyImageUrl(url)) return url
  }
  return null
}

function buildAlertDetails(
  payload: NotificationEventPayload,
  alert: AlertRecord | undefined,
  lyingEpisode: LyingEpisodeRecord | undefined,
): string | null {
  const metadata = asRecord(alert?.metadata)
  const eventType = payload.event_type

  if (eventType === "open_door") {
    const doorEpisode = alert
      ? getDoorEpisode({ alert_type: "open_door", metadata })
      : null
    if (doorEpisode && doorEpisode.current_temp_c !== null) {
      const tempText = `В павильоне ${formatTempRu(doorEpisode.current_temp_c)}`
      if (doorEpisode.temp_drop_delta_c !== null && doorEpisode.temp_drop_delta_c <= -0.5) {
        return `${tempText} (снижение на ${formatTempRu(Math.abs(doorEpisode.temp_drop_delta_c))})`
      }
      return tempText
    }
    return null
  }

  if (eventType === "lying_person") {
    const subject = asRecord(metadata?.lying_subject) ?? asRecord(lyingEpisode?.canonical_subject)
    const surface = readString(subject?.surface)?.toLowerCase()
    if (surface === "ground") return "Человек лежит на земле"
    if (surface === "bench" || surface === "seat") return "Человек лежит на скамейке"
    return null
  }

  if (eventType === "dogs_without_people") {
    const dogCount = Array.isArray(metadata?.dogs)
      ? metadata.dogs.length
      : readInt(metadata?.dog_count) ?? readInt(metadata?.dogs_count)
    if (dogCount !== null && dogCount >= 2) {
      return `Замечено собак: ${dogCount}`
    }
    return null
  }

  if (eventType === "smoking" || eventType === "abandoned_object" || eventType === "bin_full") {
    return null
  }

  if (eventType === "vandalism") {
    const ep = alert ? getVandalismEpisode({ alert_type: "vandalism", metadata }) : null
    if (ep?.kind) {
      const kind = vandalismKindLabel(ep.kind)
      const asset = ep.asset_label && ep.asset_label !== "Поверхность"
        ? `: ${ep.asset_label.toLowerCase()}`
        : ""
      return `${kind}${asset}`
    }
    return null
  }

  if (eventType === "camera_offline" || eventType === "camera_online") {
    const offline = eventType === "camera_offline"
    const scope = readString(metadata?.scope)
    const deviceIds = readIntArray(metadata?.device_ids)
    const deviceCount = deviceIds.length || 1
    const stopCount = readInt(metadata?.stop_count)
    const durationSec = readNumber(metadata?.duration_sec)
    const duration = durationSec !== null ? formatDurationRu(durationSec) : null

    if (scope === "mass") {
      const camWord = plural(deviceCount, ["камера", "камеры", "камер"])
      const stopsPart = stopCount && stopCount > 1
        ? ` на ${stopCount} ${plural(stopCount, ["остановке", "остановках", "остановках"])}`
        : ""
      if (offline) {
        return `Массовое отключение: не в сети ${deviceCount} ${camWord}${stopsPart}`
      }
      return `Связь восстановлена: снова в сети ${deviceCount} ${camWord}${stopsPart}${duration ? ` (перерыв до ${duration})` : ""}`
    }

    if (deviceCount > 1) {
      const camWord = plural(deviceCount, ["камера", "камеры", "камер"])
      if (offline) {
        return `Не в сети ${deviceCount} ${camWord}${duration ? ` (${duration})` : ""}`
      }
      return `Снова в сети ${deviceCount} ${camWord}${duration ? ` (не работали ${duration})` : ""}`
    }

    if (offline) {
      return duration ? `Камера не отвечает ${duration}` : null
    }
    return duration ? `Не работала ${duration}` : null
  }

  const eventTypeLabel = getNotificationEventTypeLabel(
    payload.source,
    payload.module_name,
    payload.event_type,
  )
  return resolveNotificationDetails(
    { ...payload, message: alert?.message ?? payload.message, details: undefined },
    eventTypeLabel,
  )
}

function formatClimateMessage(
  category: "temperature" | "humidity",
  alarm: string,
  value: number | null,
  rawMessage: string | null | undefined,
): string {
  const raw = (rawMessage ?? "").trim()
  const withoutUnits = raw.replace(/°\s?C/gi, "°")
  const hasValue = /\d+[.,]\d|\d+\s?(°|%)/.test(raw)
  if (raw && hasValue && /[А-Яа-яЁё]/.test(raw) && !/[A-Za-z]/.test(withoutUnits)) {
    return raw.replace(/ на остановке(?=:|$)/i, "")
  }

  const recovered = alarm === "normal"
  const unit = category === "temperature" ? "°C" : "%"
  const formattedValue = value !== null && Number.isFinite(value)
    ? `${value.toLocaleString("ru-RU", { maximumFractionDigits: 1 }).replace("-", "−")} ${unit}`
    : null
  if (category === "temperature") {
    return recovered
      ? `Температура вернулась в норму${formattedValue ? `: ${formattedValue}` : ""}`
      : `Температура вне допустимых пределов${formattedValue ? `: ${formattedValue}` : ""}`
  }
  return recovered
    ? `Влажность вернулась в норму${formattedValue ? `: ${formattedValue}` : ""}`
    : `Влажность вне допустимых пределов${formattedValue ? `: ${formattedValue}` : ""}`
}

function buildControllerDetails(
  payload: NotificationEventPayload,
  row: ControllerAlertRecord | undefined,
): string | null {
  const category = row?.category ?? payload.event_type
  const alarm = row?.alarm ?? payload.severity
  const value = row?.value ?? null
  const metadata = asRecord(row?.metadata)
  const rawMessage = row?.message ?? payload.message

  if (category === "controller_offline" || category === "controller_online") {
    const offline = category === "controller_offline"
    if (row?.bus_stop_id == null && rawMessage?.trim()) {
      // Массовое отключение контроллеров: в сообщении перечислены остановки и количество.
      const massText = rawMessage.trim()
      if (/^(Массовое отключение|Связь восстановлена|Не на связи|Снова на связи)/i.test(massText)) {
        return massText
      }
    }
    const duration = value !== null && Number.isFinite(value) && value >= 0
      ? formatDurationRu(value * 60)
      : null
    if (offline) return duration ? `Нет связи ${duration}` : null
    return duration ? `Не отвечал ${duration}` : null
  }

  if (category === "temperature" || category === "humidity") {
    return formatClimateMessage(category, alarm, value, rawMessage)
  }

  if (category === "incident" || category === "glass_break" || category === "digital input") {
    const glassEp = asRecord(metadata?.glass_episode)
    const recovered = alarm === "normal" || glassEp?.status === "closed"
    if (glassEp) {
      return recovered ? "Стекло восстановлено" : "Подтверждено повреждение стекла"
    }
    return recovered ? "Датчик вернулся в норму" : "Сработал датчик разбития стекла"
  }

  const eventTypeLabel = getNotificationEventTypeLabel(
    payload.source,
    payload.module_name,
    payload.event_type,
  )
  return resolveNotificationDetails(
    { ...payload, message: rawMessage, details: undefined },
    eventTypeLabel,
  )
}

function resolveStopByLocation(
  locationId: string | null,
  stopsById: ReadonlyMap<number, StopRecord>,
  stopsByCode: ReadonlyMap<string, StopRecord>,
): StopRecord | null {
  if (!locationId) return null
  const direct = stopsByCode.get(locationId)
  if (direct) return direct
  const norm = normalizeLocationCode(locationId)
  if (norm) {
    const byNorm = stopsByCode.get(norm)
    if (byNorm) return byNorm
  }
  const stopMatch = locationId.match(/^stop-(\d+)$/i)
  if (stopMatch) {
    const id = Number.parseInt(stopMatch[1], 10)
    const byId = stopsById.get(id)
    if (byId) return byId
  }
  return null
}

/**
 * Подгружает для батча уведомлений реальные остановки с адресами, чистые
 * русские описания (без техжаргона) и ссылки на фото инцидентов.
 * Любой сбой вспомогательного запроса не ломает отправку уведомлений.
 */
export async function enrichNotificationDeliveries(
  admin: SupabaseClient,
  deliveries: readonly NotificationDelivery[],
): Promise<NotificationDelivery[]> {
  if (deliveries.length === 0) return []

  const alertIds = Array.from(new Set(
    deliveries
      .filter((d) => d.payload.source === "alerts")
      .map((d) => d.payload.event_id),
  ))
  const controllerAlertIds = Array.from(new Set(
    deliveries
      .filter((d) => d.payload.source === "controller_alerts")
      .map((d) => d.payload.event_id),
  ))

  const alertsById = new Map<string, AlertRecord>()
  const controllerAlertsById = new Map<string, ControllerAlertRecord>()

  const [alertsRes, controllerRes] = await Promise.all([
    alertIds.length > 0
      ? admin
          .from("alerts")
          .select("id, module_name, alert_type, severity, message, metadata, timestamp, clip_path, camera_index")
          .in("id", alertIds)
      : Promise.resolve({ data: [], error: null }),
    controllerAlertIds.length > 0
      ? admin
          .from("controller_alerts")
          .select("id, module_name, bus_stop_id, element, address, category, value, alarm, message, clip_path, metadata, created_at")
          .in("id", controllerAlertIds)
      : Promise.resolve({ data: [], error: null }),
  ])

  if (!alertsRes.error && Array.isArray(alertsRes.data)) {
    for (const row of alertsRes.data as AlertRecord[]) {
      alertsById.set(String(row.id), row)
    }
  } else if (alertsRes.error) {
    console.warn("Unable to load alerts for notification enrichment", alertsRes.error.message)
  }

  if (!controllerRes.error && Array.isArray(controllerRes.data)) {
    for (const row of controllerRes.data as ControllerAlertRecord[]) {
      controllerAlertsById.set(String(row.id), row)
    }
  } else if (controllerRes.error && controllerAlertIds.length > 0) {
    // Fallback для инсталляций без metadata (но с bus_stop_id), а затем и без bus_stop_id.
    const withoutMetadata = await admin
      .from("controller_alerts")
      .select("id, module_name, bus_stop_id, element, address, category, value, alarm, message, clip_path, created_at")
      .in("id", controllerAlertIds)
    if (!withoutMetadata.error && Array.isArray(withoutMetadata.data)) {
      for (const row of withoutMetadata.data as Array<Omit<ControllerAlertRecord, "metadata">>) {
        controllerAlertsById.set(String(row.id), { ...row, metadata: null })
      }
    } else {
      const minimal = await admin
        .from("controller_alerts")
        .select("id, module_name, element, address, category, value, alarm, message, clip_path, created_at")
        .in("id", controllerAlertIds)
      if (!minimal.error && Array.isArray(minimal.data)) {
        for (const row of minimal.data as Array<Omit<ControllerAlertRecord, "bus_stop_id" | "metadata">>) {
          controllerAlertsById.set(String(row.id), { ...row, bus_stop_id: null, metadata: null })
        }
      }
    }
  }

  // Собираем идентификаторы камер, отключений, остановок и эпизодов лежачих.
  const cameraQuerySet = new Set<number>()
  const outageIdsSet = new Set<number>()
  const stopIdsSet = new Set<number>()
  const locationIdsSet = new Set<string>()
  const lyingAlertIds: string[] = []

  for (const delivery of deliveries) {
    const p = delivery.payload
    if (p.source === "alerts") {
      const alert = alertsById.get(p.event_id)
      const isStops = p.module_name === "stops"
      const metadata = asRecord(alert?.metadata)

      const camIndex = alert?.camera_index ?? p.camera_index ?? null
      if (camIndex !== null) {
        for (const candidate of expandCameraCandidates(camIndex, isStops)) {
          cameraQuerySet.add(candidate)
        }
      }

      for (const deviceId of readIntArray(metadata?.device_ids)) {
        for (const candidate of expandCameraCandidates(deviceId, isStops)) {
          cameraQuerySet.add(candidate)
        }
      }

      for (const outageId of readIntArray(metadata?.outage_ids)) {
        outageIdsSet.add(outageId)
      }

      const explicitStopId = extractExplicitStopId(metadata) ?? readInt(p.bus_stop_id)
      if (explicitStopId !== null && explicitStopId > 0) stopIdsSet.add(explicitStopId)

      const locId = extractLocationId(metadata)
      if (locId) locationIdsSet.add(locId)

      if (p.event_type === "lying_person") {
        lyingAlertIds.push(p.event_id)
      }
    } else {
      const row = controllerAlertsById.get(p.event_id)
      const stopId = row?.bus_stop_id ?? readInt(p.bus_stop_id)
      if (stopId !== null && stopId > 0) stopIdsSet.add(stopId)
    }
  }

  const outagesById = new Map<number, OutageRecord>()
  const lyingByAlertId = new Map<string, LyingEpisodeRecord>()
  const camerasByIndex = new Map<number, CameraRecord>()

  const [outagesRes, lyingRes, camerasRes] = await Promise.all([
    outageIdsSet.size > 0
      ? admin
          .from("equipment_outages")
          .select("id, equipment_type, equipment_id, bus_stop_id, location_id")
          .in("id", Array.from(outageIdsSet))
      : Promise.resolve({ data: [], error: null }),
    lyingAlertIds.length > 0
      ? admin
          .from("lying_person_episodes")
          .select("alert_id, first_image_url, canonical_subject")
          .in("alert_id", Array.from(new Set(lyingAlertIds)))
      : Promise.resolve({ data: [], error: null }),
    cameraQuerySet.size > 0
      ? admin
          .from("cameras")
          .select("camera_index, name, description, module, bus_stop_id")
          .in("camera_index", Array.from(cameraQuerySet))
      : Promise.resolve({ data: [], error: null }),
  ])

  if (!outagesRes.error && Array.isArray(outagesRes.data)) {
    for (const row of outagesRes.data as OutageRecord[]) {
      outagesById.set(row.id, row)
      if (row.bus_stop_id !== null && row.bus_stop_id > 0) stopIdsSet.add(row.bus_stop_id)
      if (row.location_id) locationIdsSet.add(row.location_id)
      if (row.equipment_type === "camera") {
        for (const candidate of expandCameraCandidates(row.equipment_id, true)) {
          if (!cameraQuerySet.has(candidate)) {
            cameraQuerySet.add(candidate)
          }
        }
      }
    }
  }

  if (!lyingRes.error && Array.isArray(lyingRes.data)) {
    for (const row of lyingRes.data as LyingEpisodeRecord[]) {
      lyingByAlertId.set(String(row.alert_id), row)
    }
  }

  if (!camerasRes.error && Array.isArray(camerasRes.data)) {
    for (const row of camerasRes.data as CameraRecord[]) {
      camerasByIndex.set(row.camera_index, row)
      if (row.bus_stop_id !== null && row.bus_stop_id > 0) stopIdsSet.add(row.bus_stop_id)
    }
  }

  // Если outage_ids добавили новые camera_index, которых не было в первом запросе, дочитываем их.
  const extraCameraIndexes = Array.from(cameraQuerySet).filter((idx) => !camerasByIndex.has(idx))
  if (extraCameraIndexes.length > 0 && outagesById.size > 0) {
    const extraCamRes = await admin
      .from("cameras")
      .select("camera_index, name, description, module, bus_stop_id")
      .in("camera_index", extraCameraIndexes)
    if (!extraCamRes.error && Array.isArray(extraCamRes.data)) {
      for (const row of extraCamRes.data as CameraRecord[]) {
        camerasByIndex.set(row.camera_index, row)
        if (row.bus_stop_id !== null && row.bus_stop_id > 0) stopIdsSet.add(row.bus_stop_id)
      }
    }
  }

  // Загружаем нужные остановки по id, и если есть неразрешённые location_id — также по short_name / stop_code.
  const stopsById = new Map<number, StopRecord>()
  const stopsByCode = new Map<string, StopRecord>()

  const registerStop = (stop: StopRecord) => {
    stopsById.set(stop.id, stop)
    for (const code of [stop.short_name, stop.stop_code]) {
      const trimmed = readString(code)
      if (!trimmed) continue
      stopsByCode.set(trimmed, stop)
      const norm = normalizeLocationCode(trimmed)
      if (norm) stopsByCode.set(norm, stop)
    }
  }

  if (stopIdsSet.size > 0) {
    const stopRes = await admin
      .from("bus_stops")
      .select("id, name, short_name, description, address")
      .in("id", Array.from(stopIdsSet))
    if (!stopRes.error && Array.isArray(stopRes.data)) {
      for (const stop of stopRes.data as StopRecord[]) {
        registerStop(stop)
      }
    }
  }

  const unresolvedLocations = Array.from(locationIdsSet).filter(
    (loc) => !resolveStopByLocation(loc, stopsById, stopsByCode),
  )
  if (unresolvedLocations.length > 0) {
    const codeCandidates = Array.from(new Set(
      unresolvedLocations.flatMap((loc) => {
        const norm = normalizeLocationCode(loc)
        return norm && norm !== loc ? [loc, norm] : [loc]
      }),
    ))
    const byShortName = await admin
      .from("bus_stops")
      .select("id, name, short_name, description, address")
      .in("short_name", codeCandidates)
    if (!byShortName.error && Array.isArray(byShortName.data)) {
      for (const stop of byShortName.data as StopRecord[]) {
        registerStop(stop)
      }
    }

    const stillUnresolved = unresolvedLocations.filter(
      (loc) => !resolveStopByLocation(loc, stopsById, stopsByCode),
    )
    if (stillUnresolved.length > 0) {
      const byStopCode = await admin
        .from("bus_stops")
        .select("id, name, short_name, description, address, stop_code")
        .in("stop_code", codeCandidates)
      if (!byStopCode.error && Array.isArray(byStopCode.data)) {
        for (const stop of byStopCode.data as StopRecord[]) {
          registerStop(stop)
        }
      }
    }
  }

  const resolveCameraStopLabel = (
    cameraIndex: number | null,
    locationId: string | null,
    explicitStopId: number | null,
    moduleName: string,
  ): { label: string | null; kind: NotificationPlaceKind; stopId: number | null } => {
    const isStops = moduleName === "stops"
    const camera = pickCameraRow(camerasByIndex, cameraIndex, moduleName)
    const stop =
      (explicitStopId !== null ? stopsById.get(explicitStopId) : undefined)
      ?? (camera?.bus_stop_id != null ? stopsById.get(camera.bus_stop_id) : undefined)
      ?? resolveStopByLocation(locationId, stopsById, stopsByCode)

    if (stop) {
      const label = formatStopPlace(stop)
      if (label) {
        return { label, kind: "stop", stopId: stop.id }
      }
    }

    if (isStops) {
      const normalizedCam = cameraIndex !== null && cameraIndex >= STOP_CAMERA_OFFSET
        ? cameraIndex - STOP_CAMERA_OFFSET
        : cameraIndex
      const complex =
        getStopComplexByLocationId(locationId)
        ?? getStopComplexByCameraIndex(normalizedCam)
      if (complex) {
        return { label: complex.stopName, kind: "stop", stopId: null }
      }
    }

    const fallback = formatCameraFallback(camera, cameraIndex)
    return {
      label: fallback,
      kind: isStops ? "place" : "place",
      stopId: stop?.id ?? explicitStopId ?? camera?.bus_stop_id ?? null,
    }
  }

  return deliveries.map((delivery) => {
    const base = delivery.payload

    if (base.source === "controller_alerts") {
      const row = controllerAlertsById.get(base.event_id)
      const stopId = row?.bus_stop_id ?? readInt(base.bus_stop_id)
      const stop = stopId !== null ? stopsById.get(stopId) : undefined
      const placeLabel = formatStopPlace(stop)
      const details = buildControllerDetails(base, row)
      const imageUrl = shouldAttachMaxImage(base.event_type)
        ? extractControllerImageUrl(row, base.clip_path)
        : null

      const enriched: NotificationEventPayload = {
        ...base,
        bus_stop_id: stop?.id ?? stopId ?? null,
        place_label: placeLabel,
        place_kind: placeLabel ? "stop" : null,
        details,
        image_url: imageUrl,
      }
      return { ...delivery, payload: enriched }
    }

    const alert = alertsById.get(base.event_id)
    const metadata = asRecord(alert?.metadata)
    const lyingEpisode = base.event_type === "lying_person"
      ? lyingByAlertId.get(base.event_id)
      : undefined
    const cameraIndex = alert?.camera_index ?? base.camera_index ?? null
    const locationId = extractLocationId(metadata)
    const scope = readString(metadata?.scope)
    const outageIds = readIntArray(metadata?.outage_ids)
    const deviceIds = readIntArray(metadata?.device_ids)

    let placeLabel: string | null = null
    let placeKind: NotificationPlaceKind | null = null
    let resolvedStopId: number | null = extractExplicitStopId(metadata) ?? readInt(base.bus_stop_id)

    if (scope === "mass" || outageIds.length > 1 || deviceIds.length > 1) {
      const labels: string[] = []
      const stopIdsFound = new Set<number>()

      for (const outageId of outageIds) {
        const outage = outagesById.get(outageId)
        if (!outage) continue
        const res = resolveCameraStopLabel(
          outage.equipment_type === "camera" ? outage.equipment_id : null,
          outage.location_id,
          outage.bus_stop_id,
          base.module_name,
        )
        if (res.label) labels.push(res.label)
        if (res.stopId !== null) stopIdsFound.add(res.stopId)
      }

      if (labels.length === 0) {
        for (const deviceId of deviceIds) {
          const res = resolveCameraStopLabel(deviceId, locationId, resolvedStopId, base.module_name)
          if (res.label) labels.push(res.label)
          if (res.stopId !== null) stopIdsFound.add(res.stopId)
        }
      }

      const uniqueLabels = Array.from(new Set(labels))
      if (uniqueLabels.length > 1) {
        placeLabel = formatStopList(uniqueLabels)
        placeKind = "stops"
        resolvedStopId = null
      } else if (uniqueLabels.length === 1) {
        placeLabel = uniqueLabels[0]
        placeKind = "stop"
        if (stopIdsFound.size === 1) {
          resolvedStopId = Array.from(stopIdsFound)[0]
        }
      }
    }

    if (!placeLabel) {
      const firstOutage = outageIds.length > 0 ? outagesById.get(outageIds[0]) : undefined
      const resolved = resolveCameraStopLabel(
        cameraIndex
          ?? (firstOutage?.equipment_type === "camera" ? firstOutage.equipment_id : null)
          ?? (deviceIds.length > 0 ? deviceIds[0] : null),
        locationId ?? firstOutage?.location_id ?? null,
        resolvedStopId ?? firstOutage?.bus_stop_id ?? null,
        base.module_name,
      )
      placeLabel = resolved.label
      placeKind = resolved.label ? resolved.kind : null
      resolvedStopId = resolved.stopId
    }

    const details = buildAlertDetails(base, alert, lyingEpisode)
    const imageUrl = shouldAttachMaxImage(base.event_type)
      ? extractAlertImageUrl(alert, lyingEpisode, base.clip_path)
      : null

    const enriched: NotificationEventPayload = {
      ...base,
      camera_index: cameraIndex,
      bus_stop_id: resolvedStopId,
      place_label: placeLabel,
      place_kind: placeKind,
      details,
      image_url: imageUrl,
    }
    return { ...delivery, payload: enriched }
  })
}
