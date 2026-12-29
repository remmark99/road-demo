"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { Search, X } from "lucide-react"
import { Input } from "@/components/ui/input"
import { mapStopPresentation } from "@/lib/map-stop-presentation"
import { searchMapStops, type BusStopFeature, type MapStopSearchMatch } from "@/lib/map-stop-search"

interface StopSearchProps {
  features: BusStopFeature[]
  onSelect: (feature: BusStopFeature) => void
}

export function StopSearch({ features, onSelect }: StopSearchProps) {
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const matches = useMemo(() => searchMapStops(features, query, 30), [features, query])
  const trimmed = query.trim()
  const showDropdown = open && trimmed.length > 0

  useEffect(() => {
    setActiveIndex(0)
  }, [query])

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", handleOutside)
    return () => document.removeEventListener("mousedown", handleOutside)
  }, [])

  function pick(match: MapStopSearchMatch) {
    setQuery(match.name)
    setOpen(false)
    onSelect(match.feature)
  }

  function clear() {
    setQuery("")
    setOpen(false)
    setActiveIndex(0)
    inputRef.current?.focus()
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault()
        setOpen(false)
      } else if (query) {
        event.preventDefault()
        setQuery("")
      }
      return
    }
    if (!showDropdown || matches.length === 0) return

    if (event.key === "ArrowDown") {
      event.preventDefault()
      setActiveIndex(prev => (prev + 1) % matches.length)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setActiveIndex(prev => (prev - 1 + matches.length) % matches.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      const chosen = matches[activeIndex] ?? matches[0]
      if (chosen) pick(chosen)
    }
  }

  return (
    <div ref={containerRef} className="relative w-72 max-w-[calc(100vw-10rem)]">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          type="text"
          value={query}
          onChange={event => {
            setQuery(event.target.value)
            setOpen(true)
          }}
          onFocus={() => {
            if (trimmed.length > 0) setOpen(true)
          }}
          onKeyDown={handleKeyDown}
          placeholder="Поиск остановки: название или №"
          aria-label="Поиск остановки по названию или номеру"
          aria-expanded={showDropdown}
          aria-autocomplete="list"
          role="combobox"
          className="h-10 bg-card text-card-foreground border-border pl-9 pr-8 shadow-sm text-sm"
        />
        {query && (
          <button
            type="button"
            onClick={clear}
            aria-label="Очистить поиск"
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {showDropdown && (
        <div
          role="listbox"
          aria-label="Найденные остановки"
          className="mt-1 max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          {matches.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-muted-foreground">Остановки не найдены</div>
          ) : (
            matches.map((match, index) => {
              const { color, label } = mapStopPresentation(match.feature.properties.sensor_data)
              const active = index === activeIndex
              const showExtraId = match.shortName !== null && match.shortName !== String(match.id) && match.matchedById
              return (
                <button
                  key={match.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={event => {
                    // Не даём blur закрыть список раньше click.
                    event.preventDefault()
                  }}
                  onClick={() => pick(match)}
                  className={`flex w-full cursor-pointer items-start gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors ${
                    active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
                  }`}
                >
                  <span
                    className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                    title={label}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-medium">{match.name}</span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                        {match.numberLabel}
                        {showExtraId ? ` · #${match.id}` : ""}
                      </span>
                    </span>
                    {match.address && match.address !== match.name && (
                      <span className="block truncate text-xs text-muted-foreground">{match.address}</span>
                    )}
                  </span>
                </button>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
