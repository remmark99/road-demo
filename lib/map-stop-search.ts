import type { BusStopsGeoJSON } from "./api/bus-stops"

export type BusStopFeature = BusStopsGeoJSON["features"][number]

export interface MapStopSearchMatch {
  feature: BusStopFeature
  id: number
  name: string
  shortName: string | null
  address: string | null
  numberLabel: string
  matchedById: boolean
  rank: number
}

const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" })

export function normalizeStopSearch(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ")
}

export function stripStopNumberPrefix(normalizedQuery: string): string {
  return normalizedQuery.replace(/^(?:№|#|n|no\.?)\s*/i, "").trim()
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function searchMapStops(
  features: BusStopFeature[],
  rawQuery: string,
  limit = 30,
): MapStopSearchMatch[] {
  const query = normalizeStopSearch(rawQuery)
  if (!query) return []

  const numberQuery = stripStopNumberPrefix(query)
  const wordStartRe = new RegExp(`(?:^|[\\s«»"'.,()\\/-])${escapeRegExp(query)}`)

  const matches: MapStopSearchMatch[] = []

  for (const feature of features) {
    const props = feature.properties
    const name = props.name?.trim() || "Остановка"
    const shortName = props.short_name?.trim() || null
    const address = props.address?.trim() || null
    const description = props.description?.trim() || null

    const idText = String(props.id)
    const shortNorm = shortName ? normalizeStopSearch(shortName) : ""
    const nameNorm = normalizeStopSearch(name)
    const addressNorm = address ? normalizeStopSearch(address) : ""
    const descNorm = description ? normalizeStopSearch(description) : ""

    let rank = Number.POSITIVE_INFINITY
    let matchedById = false

    if (numberQuery && (idText === numberQuery || (shortNorm !== "" && shortNorm === numberQuery))) {
      rank = 0
      matchedById = idText === numberQuery
    } else if (numberQuery && (idText.startsWith(numberQuery) || (shortNorm !== "" && shortNorm.startsWith(numberQuery)))) {
      rank = 1
      matchedById = idText.startsWith(numberQuery)
    } else if (nameNorm.startsWith(query)) {
      rank = 2
    } else if (wordStartRe.test(nameNorm)) {
      rank = 3
    } else if (nameNorm.includes(query)) {
      rank = 4
    } else if (numberQuery && (idText.includes(numberQuery) || (shortNorm !== "" && shortNorm.includes(numberQuery)))) {
      rank = 5
      matchedById = idText.includes(numberQuery)
    } else if (addressNorm.includes(query) || descNorm.includes(query)) {
      rank = 6
    }

    if (!Number.isFinite(rank)) continue

    matches.push({
      feature,
      id: props.id,
      name,
      shortName,
      address,
      numberLabel: shortName ? `№ ${shortName}` : `№ ${props.id}`,
      matchedById,
      rank,
    })
  }

  matches.sort((a, b) => a.rank - b.rank || collator.compare(a.name, b.name) || a.id - b.id)
  return limit > 0 ? matches.slice(0, limit) : matches
}
