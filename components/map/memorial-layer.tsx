"use client"

import { useEffect, useState, type RefObject } from "react"
import type { Map as MapLibreMap } from "maplibre-gl"
import { Landmark } from "lucide-react"
import type { Camera } from "@/lib/types"
import { MemorialModal } from "./memorial-modal"

const source = "memorials"
const layer = "memorials-layer"

export function MemorialLayer({ mapRef, cameras }: {
  mapRef: RefObject<MapLibreMap | null>
  cameras: Camera[]
}) {
  const [open, setOpen] = useState(false)
  // One site, ordered by camera_index with the primary view first.
  const { lat, lng } = cameras[0] ?? {}

  useEffect(() => {
    const map = mapRef.current
    if (!map || lat == null || lng == null) return
    map.addSource(source, {
      type: "geojson",
      data: {
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: { name: "Вечный огонь" },
      },
    })
    map.addLayer({
      id: layer, source, type: "circle",
      paint: { "circle-radius": 11, "circle-color": "#4338ca", "circle-stroke-width": 2, "circle-stroke-color": "#ffffff" },
    })
    const show = () => setOpen(true)
    const enter = () => { map.getCanvas().style.cursor = "pointer" }
    const leave = () => { map.getCanvas().style.cursor = "" }
    map.on("click", layer, show)
    map.on("mouseenter", layer, enter)
    map.on("mouseleave", layer, leave)
    return () => {
      map.off("click", layer, show)
      map.off("mouseenter", layer, enter)
      map.off("mouseleave", layer, leave)
      if (mapRef.current !== map) return
      leave()
      if (map.getLayer(layer)) map.removeLayer(layer)
      if (map.getSource(source)) map.removeSource(source)
    }
  }, [mapRef, lat, lng])

  if (lat == null || lng == null) return null
  return <>
    <button type="button" className="flex items-center gap-2 h-10 px-3 rounded-lg bg-card text-card-foreground border border-border shadow-sm text-sm font-medium hover:bg-accent"
      onClick={() => {
        mapRef.current?.flyTo({ center: [lng, lat], zoom: 17 })
        setOpen(true)
      }}>
      <Landmark className="size-4" />Вечный огонь
    </button>
    {open && <MemorialModal cameras={cameras} onClose={() => setOpen(false)} />}
  </>
}
