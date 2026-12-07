import { useEffect, useMemo, useState } from 'react'
import type { StopHeatmapResult } from '../map-stop-heatmap-layer'

export type HeatmapRequest = { mode: 'safety' | 'occupancy'; hours: number; types: string[]; at: number | null }
type Result = Exclude<StopHeatmapResult, {status: 'error'}>
type Load = (request: HeatmapRequest, until: Date, signal: AbortSignal) => Promise<Result>
type Entry = {request: HeatmapRequest; scope: string; until: number; result: Result}
const LIVE_TTL = 5 * 60_000
const MAX_ENTRIES = 16

export function useStopHeatmap(input: HeatmapRequest | null, load: Load) {
  const mode = input?.mode, hours = input?.hours, at = input?.at
  const filters = JSON.stringify(mode === 'safety' ? [...new Set(input?.types)].sort() : [])
  const request = useMemo(() => mode && hours !== undefined && at !== undefined
    ? {mode, hours, at, types: JSON.parse(filters) as string[]} : null, [mode, hours, at, filters])
  // Only a period change may borrow the previous display. Never borrow across
  // metrics, event filters, snapshot cutoffs, or a disabled layer.
  const scope = JSON.stringify([mode, filters, at])
  const key = JSON.stringify([scope, hours])
  const [cache, setCache] = useState(() => new Map<string, Entry>())
  const [previous, setPrevious] = useState<Entry | null>(null)
  const [activity, setActivity] = useState<{key: string; error: boolean} | null>(null)
  const hit = cache.get(key)
  const shown = request ? hit ?? (previous?.scope === scope ? previous : null) : null

  useEffect(() => {
    if (!request) {
      setPrevious(null)
      setCache(old => old.size ? new Map() : old)
      setActivity(null)
      return
    }
    if (hit) setPrevious(hit)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh(query: HeatmapRequest) {
      setActivity({key, error: false})
      const until = new Date(query.at ?? Date.now())
      try {
        const result = await load(query, until, controller.signal)
        if (controller.signal.aborted) return
        const entry = {request: query, scope, until: +until, result}
        setCache(old => {
          const next = new Map(old)
          next.delete(key)
          next.set(key, entry)
          if (next.size > MAX_ENTRIES) next.delete(next.keys().next().value!)
          return next
        })
        setActivity(null)
      } catch {
        if (controller.signal.aborted) return
        setActivity({key, error: true})
        if (query.at === null) timer = setTimeout(() => void refresh(query), LIVE_TTL)
      }
    }
    setActivity(null)
    // A hit is selected during render, not after this effect. Schedule from
    // the actual live query cutoff so revisiting a key never extends its TTL.
    const remaining = hit ? hit.until + LIVE_TTL - Date.now() : 0
    if (!hit || (request.at === null && remaining <= 0)) void refresh(request)
    else if (request.at === null) timer = setTimeout(() => void refresh(request), remaining)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [request, key, scope, hit, load])

  const active = activity?.key === key ? activity : null
  const error = !!active?.error
  return {shown, error, loading: !!request && !error && (!hit || !!active)}
}
