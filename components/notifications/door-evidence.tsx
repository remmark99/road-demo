"use client"

import type { DoorEpisode } from '@/lib/notifications/door-episode'
import type { LightboxImage } from '@/components/notifications/media-lightbox'
import { Thermometer, TrendingDown } from 'lucide-react'

const ZONE = 'Asia/Yekaterinburg'
const when = (iso: string) =>
  new Date(iso).toLocaleString('ru-RU', {
    timeZone: ZONE,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })

function fmtTemp(value: number | null): string | null {
  if (value === null) return null
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} °C`
}

interface Shot {
  label: string
  url: string | null | undefined
  time?: string | null
  empty: string
}

function DoorPhoto({ shot, onOpen }: { shot: Shot; onOpen: (src: string) => void }) {
  return (
    <figure className="min-w-0 rounded-lg border p-2.5">
      {shot.url ? (
        <button
          type="button"
          onClick={() => onOpen(shot.url as string)}
          className="block w-full cursor-zoom-in overflow-hidden rounded border bg-black/40"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={shot.url}
            alt={shot.label}
            loading="lazy"
            decoding="async"
            className="aspect-video w-full object-contain"
          />
        </button>
      ) : (
        <div className="flex aspect-video items-center justify-center rounded border border-dashed px-3 text-center text-xs text-muted-foreground">
          {shot.empty}
        </div>
      )}
      <figcaption className="mt-1.5 flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{shot.label}</span>
        {shot.time && <span>{when(shot.time)}</span>}
      </figcaption>
    </figure>
  )
}

export function DoorEvidencePanel({
  episode,
  onExpand,
}: {
  episode: DoorEpisode
  onExpand: (images: LightboxImage[], startSrc?: string) => void
}) {
  const open = episode.status === 'open'

  const shots: Shot[] = [
    {
      label: 'До — дверь открыта',
      url: episode.first_image_url,
      time: episode.first_image_at || episode.started_at,
      empty: 'Фото недоступно',
    },
    {
      label: 'После — дверь закрыта',
      url: open ? null : episode.closed_image_url,
      time: open ? null : episode.closed_image_at || episode.ended_at,
      empty: open ? 'Событие продолжается' : 'Фото завершения недоступно',
    },
  ]

  const gallery: LightboxImage[] = shots
    .filter((s) => Boolean(s.url))
    .map((s) => ({ src: s.url as string, alt: s.label, label: s.label }))

  const openAt = (src: string) => onExpand(gallery, src)

  return (
    <section className="mt-4 space-y-3 border-t pt-4" onClick={(e) => e.stopPropagation()}>
      {(episode.current_temp_c !== null || episode.min_temp_c !== null || episode.temp_drop_delta_c !== null) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm">
          {episode.min_temp_c !== null && (
            <div className="flex items-center gap-1.5">
              <Thermometer className="h-4 w-4 text-sky-400" />
              <span className="text-muted-foreground">Опускалась до:</span>
              <span className="font-mono font-semibold text-sky-400">{fmtTemp(episode.min_temp_c)}</span>
            </div>
          )}
          {episode.current_temp_c !== null && (
            <div className="flex items-center gap-1.5">
              <Thermometer className="h-4 w-4 text-muted-foreground" />
              <span className="text-muted-foreground">Сейчас в павильоне:</span>
              <span className="font-mono font-semibold">{fmtTemp(episode.current_temp_c)}</span>
            </div>
          )}
          {episode.temp_drop_delta_c !== null && (
            <div className="flex items-center gap-1.5">
              <TrendingDown className="h-4 w-4 text-orange-400" />
              <span className="text-muted-foreground">Падение за 15 мин:</span>
              <span className="font-mono font-semibold text-orange-400">{fmtTemp(episode.temp_drop_delta_c)}</span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {shots.map((shot) => (
          <DoorPhoto key={shot.label} shot={shot} onOpen={openAt} />
        ))}
      </div>
    </section>
  )
}
