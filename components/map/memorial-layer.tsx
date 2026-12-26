"use client"

import { useEffect, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"
import maplibregl from "maplibre-gl"
import { Landmark } from "lucide-react"
import { MemorialModal } from "./memorial-modal"

const location: [number, number] = [73.395287, 61.237757]

export function MemorialLayer({ mapRef }: { mapRef: RefObject<maplibregl.Map | null> }) {
  const [host] = useState(() => document.createElement("div"))
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const marker = new maplibregl.Marker({ element: host })
      .setLngLat(location)
      .addTo(map)
    return () => { marker.remove() }
  }, [host, mapRef])

  return <>
    <button type="button" className="flex items-center gap-2 h-10 px-3 rounded-lg bg-card text-card-foreground border border-border shadow-sm text-sm font-medium hover:bg-accent"
      onClick={() => {
        mapRef.current?.flyTo({ center: location, zoom: 17 })
        setOpen(true)
      }}>
      <Landmark className="size-4" />Вечный огонь
    </button>
    {createPortal(
      <button ref={trigger} type="button" aria-label="Вечный огонь, открыть карточку мемориала"
        title="Мемориал Славы · Вечный огонь" aria-haspopup="dialog"
        className="flex size-9 cursor-pointer items-center justify-center rounded-full border-2 border-white bg-indigo-700 text-white shadow-md hover:bg-indigo-600 focus-visible:ring-2 focus-visible:ring-primary"
        onClick={event => { event.stopPropagation(); setOpen(true) }}>
        <Landmark className="size-5" aria-hidden />
      </button>, host)}
    {open && <MemorialModal onClose={() => { setOpen(false); trigger.current?.focus() }} />}
  </>
}
