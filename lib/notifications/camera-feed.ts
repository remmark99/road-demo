import { ALERT_CATEGORIES, type AlertCategory } from "@/lib/api/alerts"
import { getAvailableNotificationEventTypes } from "./catalog"
import { feedKindShows, type FeedKind } from "./feed-kind"

const categories = Object.keys(ALERT_CATEGORIES) as AlertCategory[]

export function cameraFeed(modules: string[], kind: FeedKind, selected: string[], moduleFilter?: string | null) {
  const sourceModule = moduleFilter && modules.includes(moduleFilter) ? moduleFilter : undefined
  const available = new Set(getAvailableNotificationEventTypes(sourceModule ? [sourceModule] : modules)
    .filter(option => option.source === "alerts")
    .map(option => option.type))
  const allowedTypes = (key: AlertCategory) =>
    ALERT_CATEGORIES[key].types.filter(type => available.has(type))

  const active = categories.map(key => {
    const { label, equipment, shortcut } = ALERT_CATEGORIES[key]
    return {
      key, label, equipment, types: allowedTypes(key),
      shortcut: shortcut && {
        key: shortcut.category, label: shortcut.label, types: allowedTypes(shortcut.category),
      },
    }
  }).filter(group => group.types.length > 0)

  const equipmentTypes = active.filter(group => group.equipment).flatMap(group => group.types)
  const groups = active.filter(group => !equipmentTypes.length || feedKindShows(kind, !!group.equipment))
  const types = groups.flatMap(group => group.types)
  const filtered = types.filter(type => selected.includes(type))
  return { sourceModule, groups, equipmentTypes, feedTypes: filtered.length ? filtered : types }
}
