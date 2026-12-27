import type { NotificationEventPayload } from "./types"
import { getNotificationEventTypeLabel } from "./catalog"

const SURGUT_TIME_ZONE = "Asia/Yekaterinburg"

const MODULE_LABELS: Record<string, string> = {
  roads: "Состояние дорог",
  shore: "Безопасный берег",
  memorials: "Мемориалы",
  stops: "Остановки",
  parks: "Безопасный парк",
  transport: "Контроль транспорта",
  asr: "Площадки ТКО",
}

const EQUIPMENT_EVENT_TYPES = new Set([
  "camera_offline",
  "camera_online",
  "controller_offline",
  "controller_online",
])

/**
 * Шаблонные фразы, которые дословно повторяют заголовок события и не несут
 * дополнительной пользы оператору.
 */
const REDUNDANT_MESSAGES = new Set([
  "новое событие",
  "зафиксировано событие мониторинга",
  "зафиксировано курение",
  "зафиксирован лежачий человек",
  "обнаружен оставленный предмет",
  "оставлен предмет",
  "обнаружены собаки без людей",
  "зафиксирована переполненная урна",
  "обнаружен вандализм",
  "зафиксирована открытая дверь",
  "камера не в сети",
  "камера снова в сети",
  "контроллер не на связи",
  "контроллер снова на связи",
])

const TECHNICAL_JARGON_PATTERN =
  /verified by|heuristic|confidence|conf\s*=|aspect\s*=|instance\(s\)|across\s+\w+\s+frames|hand\s+held|yolo|qwen|florence|\bdio\d*\b|элемент\s+\d+,\s*адрес\s+\d+/i

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;")
}

function escapeMarkdown(value: string) {
  return value.replace(/([\\`*_{}\[\]()#+\-.!|>])/g, "\\$1")
}

function normalizePhrase(value: string) {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[«»"'.,:;!?()—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function stripUnitsForLatinCheck(value: string) {
  return value.replace(/°\s?C/gi, "°")
}

function hasCyrillic(value: string) {
  return /[А-Яа-яЁё]/.test(value)
}

function hasLatin(value: string) {
  return /[A-Za-z]/.test(stripUnitsForLatinCheck(value))
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null
}

export function getEventLink(payload: NotificationEventPayload) {
  const baseUrl = process.env.APP_BASE_URL?.replace(/\/$/, "")
  if (!baseUrl) return null

  const search = new URLSearchParams()
  const isEquipment = EQUIPMENT_EVENT_TYPES.has(payload.event_type)
  const stopId = positiveInt(payload.bus_stop_id)

  if (payload.source === "alerts") {
    search.set("alertId", payload.event_id)
    if (payload.module_name === "memorials") {
      search.set("module", "memorials")
      search.set("type", payload.event_type)
      const camera = positiveInt(payload.camera_index)
      if (camera) search.set("camera", String(camera))
    }
    if (isEquipment) search.set("kind", "all")
    if (stopId !== null) search.set("stop", String(stopId))
  } else if (payload.source === "controller_alerts") {
    search.set("tab", "controller")
    if (isEquipment) search.set("kind", "all")
    if (stopId !== null) search.set("stop", String(stopId))
  }

  const query = search.toString()
  const suffix = query ? `?${query}` : ""

  try {
    // MAX requires an ASCII URL in link buttons, including IDN hostnames.
    const url = new URL(`${baseUrl}/notifications${suffix}`)
    return ["https:", "http:"].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

export function getModuleLabel(moduleName: string) {
  return MODULE_LABELS[moduleName] ?? moduleName
}

export function formatEventTime(timestamp: string) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return timestamp

  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: SURGUT_TIME_ZONE,
  }).format(date)
}

/**
 * Возвращает короткое русское пояснение к событию, если оно добавляет
 * реальный смысл сверх заголовка и места. Английские строки, следы нейросетей
 * и шаблонные повторы отбрасываются.
 */
export function resolveNotificationDetails(
  payload: NotificationEventPayload,
  eventTypeLabel: string,
): string | null {
  if (payload.details !== undefined) {
    const clean = payload.details?.trim()
    return clean ? clean : null
  }

  const raw = payload.message?.trim()
  if (!raw) return null
  if (TECHNICAL_JARGON_PATTERN.test(raw)) return null
  if (!hasCyrillic(raw) || hasLatin(raw)) return null

  const normalized = normalizePhrase(raw)
  if (!normalized || REDUNDANT_MESSAGES.has(normalized)) return null
  if (normalized === normalizePhrase(eventTypeLabel)) return null

  return raw
}

function getPlaceLabelTitle(payload: NotificationEventPayload): string {
  if (payload.place_kind === "stops") return "Остановки"
  if (payload.place_kind === "stop") return "Остановка"
  if (payload.place_kind === "place") return "Место"
  return payload.module_name === "stops" ? "Остановка" : "Место"
}

function getHeadline(payload: NotificationEventPayload, moduleLabel: string, eventTypeLabel: string) {
  if (payload.module_name === "stops") return eventTypeLabel
  return `${moduleLabel} — ${eventTypeLabel}`
}

export function renderEmailEvent(payload: NotificationEventPayload) {
  const moduleLabel = getModuleLabel(payload.module_name)
  const eventTypeLabel = getNotificationEventTypeLabel(
    payload.source,
    payload.module_name,
    payload.event_type,
  )
  const eventTime = formatEventTime(payload.timestamp)
  const link = getEventLink(payload)
  const placeLabel = payload.place_label?.trim() || null
  const placeTitle = getPlaceLabelTitle(payload)
  const details = resolveNotificationDetails(payload, eventTypeLabel)
  const headline = getHeadline(payload, moduleLabel, eventTypeLabel)

  const subject = (placeLabel
    ? `[Вектор Города] ${headline} — ${placeLabel}`
    : `[Вектор Города] ${headline}`)
    .replace(/[\r\n]+/g, " ")
    .slice(0, 200)

  const text = [
    headline,
    placeLabel ? `${placeTitle}: ${placeLabel}` : null,
    `Время: ${eventTime}`,
    details,
    link ? `Открыть: ${link}` : null,
  ].filter(Boolean).join("\n")

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#172033">
      <h1 style="font-size:20px;color:#0f766e;margin-bottom:4px">Вектор Города</h1>
      <h2 style="font-size:18px;margin-top:0">${escapeHtml(headline)}</h2>
      <table style="border-collapse:collapse;width:100%">
        ${placeLabel ? `<tr><td style="padding:6px 12px 6px 0;color:#64748b;vertical-align:top">${escapeHtml(placeTitle)}</td><td style="padding:6px 0">${escapeHtml(placeLabel)}</td></tr>` : ""}
        <tr><td style="padding:6px 12px 6px 0;color:#64748b;vertical-align:top">Время</td><td style="padding:6px 0">${escapeHtml(eventTime)}</td></tr>
      </table>
      ${details ? `<p style="padding:12px 14px;background:#f1f5f9;border-radius:8px;margin:14px 0">${escapeHtml(details)}</p>` : ""}
      ${link ? `<p><a href="${escapeHtml(link)}" style="color:#0f766e">Открыть событие на сайте</a></p>` : ""}
      <p style="margin-top:24px;color:#64748b;font-size:12px">Автоматическое уведомление системы мониторинга.</p>
    </div>
  `

  return { subject, text, html }
}

export function renderMaxEvent(payload: NotificationEventPayload) {
  const moduleLabel = getModuleLabel(payload.module_name)
  const eventTypeLabel = getNotificationEventTypeLabel(
    payload.source,
    payload.module_name,
    payload.event_type,
  )
  const placeLabel = payload.place_label?.trim() || null
  const placeTitle = getPlaceLabelTitle(payload)
  const details = resolveNotificationDetails(payload, eventTypeLabel)
  const headline = getHeadline(payload, moduleLabel, eventTypeLabel)

  const lines = [
    `**${escapeMarkdown(headline)}**`,
    placeLabel ? `**${placeTitle}:** ${escapeMarkdown(placeLabel)}` : null,
    `**Время:** ${escapeMarkdown(formatEventTime(payload.timestamp))}`,
    details ? escapeMarkdown(details) : null,
  ].filter((line): line is string => Boolean(line))

  const message = lines.join("\n")
  return message.length <= 3800 ? message : `${message.slice(0, 3797)}...`
}
