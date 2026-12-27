import type { Alert } from "@/lib/types"

export const RUSSIAN_ALERT_MESSAGES: Record<string, string> = {
  snowplow: "Зафиксирована спецтехника",
  camera_obstruction: "Обзор камеры перекрыт или загрязнён",
  snow_slush: "Обнаружена снежная каша на дороге",
  canny: "Обнаружена заснеженность",
  snow_windrow: "Обнаружен снежный вал",
  snow_pile: "Обнаружена снежная куча",
  snow_covered: "Обнаружен снег на дороге",
  snow_clear: "Дорога очищена от снега",
  puddle: "Обнаружено подтопление дороги",
  dirt: "Обнаружена грязь на дороге",
  open_manhole: "Обнаружен открытый люк",
  tilted_sign: "Обнаружен покосившийся знак",
  dirty_sign: "Обнаружен загрязнённый знак",
  broken_light: "Зафиксировано неработающее освещение",
  worn_marking: "Обнаружена стёртая разметка",
  pothole: "Обнаружены ямы на дороге",
  line_cross: "Зафиксировано пересечение контрольной линии",
  person_detect: "Зафиксирован проход человека",
  vehicle_detect: "Зафиксирован проезд автомобиля",
  restricted_zone: "Обнаружен человек в запретной зоне",
  unaccompanied_child: "Обнаружен ребёнок без сопровождения",
  water_fall: "Зафиксировано падение в воду",
  fire_detect: "Обнаружено возгорание",
  park_left_item: "Обнаружен оставленный предмет",
  park_person_down: "Зафиксирован лежачий человек",
  park_fight: "Зафиксирована драка",
  park_fire: "Обнаружено возгорание",
  park_trash_overflow: "Зафиксирована переполненная урна",
  park_camera_obstruction: "Обзор камеры перекрыт",
  park_light_off: "Зафиксировано неработающее освещение",
  park_vehicle_detect: "Зафиксирован проезд автомобиля",
  park_dirty_road: "Требуется уборка покрытия",
  transport_route_deviation: "Автобус отклонился от маршрута",
  transport_wait_overrun: "Автобус превысил допустимое ожидание",
  transport_doors_not_opened: "Автобус не открыл двери на остановке",
  memorial_intrusion: "Человек в пределах периметра Вечного огня",
  memorial_vandalism: "На поверхности стелы появилось устойчивое изменение. Проверьте снимок",
  smoking: "Зафиксировано курение",
  lying_person: "Зафиксирован лежачий человек",
  abandoned_object: "Обнаружен оставленный предмет",
  dogs_without_people: "Обнаружены собаки без людей",
  bin_full: "Зафиксирована переполненная урна",
  vandalism: "Обнаружен вандализм",
  open_door: "Зафиксирована открытая дверь",
  trash_overflow: "Зафиксирована переполненная урна",
  trash_bin_overflow: "Зафиксирована переполненная урна",
  bin_overflow: "Зафиксирована переполненная урна",
  garbage_overflow: "Зафиксирована переполненная урна",
  stop_trash_overflow: "Зафиксирована переполненная урна",
  stop_bin_overflow: "Зафиксирована переполненная урна",
  overflowing_trash: "Зафиксирована переполненная урна",
  overflowing_bin: "Зафиксирована переполненная урна",
  trash_full: "Зафиксирована переполненная урна",
  camera_offline: "Камера не в сети",
  camera_online: "Камера снова в сети",
}

const TRASH_OVERFLOW_ALIASES = new Set([
  "bin_full",
  "trash_overflow",
  "trash_bin_overflow",
  "bin_overflow",
  "garbage_overflow",
  "stop_trash_overflow",
  "stop_bin_overflow",
  "overflowing_trash",
  "overflowing_bin",
  "trash_full",
])

export function isTrashOverflowAlertType(alertType: string): boolean {
  return TRASH_OVERFLOW_ALIASES.has(alertType)
}

function hasCyrillic(value: string) {
  return /[А-Яа-яЁё]/.test(value)
}

function hasLatin(value: string) {
  return /[A-Za-z]/.test(value.replace(/°\s?C/g, "°"))
}

export function getRussianAlertMessage(
  alert: Pick<Alert, "alert_type"> & { message?: string | null },
  fallbackLabel = "Неизвестное событие",
): string {
  const rawMessage = alert.message?.trim()
  if (rawMessage && hasCyrillic(rawMessage) && !hasLatin(rawMessage)) {
    return rawMessage
  }

  return (
    RUSSIAN_ALERT_MESSAGES[alert.alert_type] ??
    (fallbackLabel === "Неизвестное событие" || fallbackLabel === "Событие"
      ? "Зафиксировано событие мониторинга"
      : `Зафиксировано событие: ${fallbackLabel}`)
  )
}
