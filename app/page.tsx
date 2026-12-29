"use client"

import { Suspense, useEffect, useState, useCallback } from "react"
import { useSearchParams } from "next/navigation"
import { SurgutMap } from "@/components/map/surgut-map"
import { MomentPicker } from "@/components/map/moment-picker"
import { useStopHistory } from "@/lib/hooks/use-stop-history"
import { Legend } from "@/components/map/legend"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Thermometer } from "lucide-react"
import { BusStopsStats } from "@/components/map/bus-stops-stats"
import { Navigation } from "@/components/navigation"
import { useModuleAccess } from "@/components/providers/module-context"
import { fetchStopDirectory } from "@/lib/api/bus-stops"
import { parseStopMapLink } from "@/lib/equipment-map-link"
import type { MapFocusTarget, RoadStatus, StopEquipmentClass } from "@/lib/types"

function MapPageContent() {
  const searchParams = useSearchParams()
  const { hasModule, sensorsOnly, loading: modulesLoading } = useModuleAccess()
  const [historyTime, setHistoryTime] = useState<Date | null>(null)
  // Окно слайдера: за него читаются история связи и состояние остановок.
  const [timelineRange, setTimelineRange] = useState<{ from: Date; to: Date } | null>(null)
  const { snapshot, loading: historyLoading, error: historyError } = useStopHistory(historyTime, !modulesLoading && hasModule("stops"), timelineRange?.from)
  const [selectedTime, setSelectedTime] = useState<Date>(new Date())
  const [statusOverride, setStatusOverride] = useState<Record<string, RoadStatus>>({})
  const [hoveredSegmentId, setHoveredSegmentId] = useState<string | null>(null)
  const [focusTarget, setFocusTarget] = useState<MapFocusTarget | null>(null)
  // Выбранная строка разбивки в правой панели («Всего» / «С камерами» / «С датчиками» / «Без оборудования»).
  const [stopClass, setStopClass] = useState<StopEquipmentClass>("all")

  // Переход с других страниц: /?stop=12&tab=cameras&camera=151 открывает карточку остановки.
  useEffect(() => {
    const link = parseStopMapLink(searchParams)
    if (!link) return
    let cancelled = false
    fetchStopDirectory().then(directory => {
      const stop = directory.features.find(feature => feature.properties.id === link.stopId)
      if (cancelled || !stop) return
      const [lng, lat] = stop.geometry.coordinates
      setFocusTarget({
        stopId: link.stopId,
        lng,
        lat,
        spiderify: link.tab === "cameras",
        cameraIndex: link.cameraIndex,
        requestId: Date.now(),
      })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [searchParams])

  const handleTimeChange = useCallback((time: Date, statuses: Record<string, RoadStatus>, live: boolean, from: Date, to: Date) => {
    setSelectedTime(time)
    setHistoryTime(live ? null : time)
    setStatusOverride(statuses)
    setTimelineRange(prev => prev && prev.from.getTime() === from.getTime() && prev.to.getTime() === to.getTime() ? prev : { from, to })
  }, [])

  return (
    <main className="min-h-screen bg-background">
      <Navigation />

      <div className="pt-14 h-screen flex flex-col overflow-hidden">
        <div className="flex-1 flex min-h-0">
          {/* Map area */}
          <div className="flex-1 min-w-0 relative p-2">
            <SurgutMap
              selectedTime={selectedTime}
              historicalAt={historyTime?.toISOString()}
              historyLoading={historyLoading}
              timelineRange={timelineRange}
              historySnapshot={snapshot}
              statusOverride={statusOverride}
              hoveredSegmentId={hoveredSegmentId}
              onHoverSegment={setHoveredSegmentId}
              focusTarget={focusTarget}
              stopClass={stopClass}
              onResetStopClass={() => setStopClass("all")}
            />
            <details className="absolute top-4 right-14 z-20 md:hidden">
              <summary className="cursor-pointer rounded border bg-card px-3 py-2 text-sm shadow">Информация</summary>
              <div className="absolute right-0 mt-2 max-h-[65vh] w-72 overflow-y-auto rounded-lg border bg-background p-3 shadow-lg">
                {hasModule('stops') && <BusStopsStats onFocusStop={setFocusTarget} historySnapshot={snapshot} stopClass={stopClass} onStopClassChange={setStopClass} />}
                <Legend />
              </div>
            </details>
            {/* Учётка «только датчики» видит текущий статус, без истории */}
            {!sensorsOnly && <div className="absolute bottom-8 left-4 right-4 z-10 max-w-xl">
              {historyTime && historyError && <p className="mb-1 rounded border bg-background px-2 py-1 text-xs" role="status">{historyError}</p>}
              <MomentPicker onTimeChange={handleTimeChange} />
            </div>}
          </div>

          {/* Sidebar */}
          <div className="hidden md:block w-72 p-3 border-l border-border overflow-y-auto flex-shrink-0">
            {hasModule('stops') && <BusStopsStats onFocusStop={setFocusTarget} historySnapshot={snapshot} stopClass={stopClass} onStopClassChange={setStopClass} />}
            <Legend />
            {hasModule('stops') && !sensorsOnly && (
              <Card className="mt-3 gap-3">
                <CardHeader className="pb-0">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Thermometer className="h-4 w-4" />
                    Состояние остановок
                  </CardTitle>
                </CardHeader>
                {/* Сюда карта выводит блок «Состояние остановок» (components/map/surgut-map.tsx). */}
                <CardContent id="stop-conditions-slot" />
              </Card>
            )}
          </div>
        </div>


      </div>
    </main>
  )
}

export default function MapPage() {
  return (
    <Suspense fallback={<main className="min-h-screen bg-background" />}>
      <MapPageContent />
    </Suspense>
  )
}
