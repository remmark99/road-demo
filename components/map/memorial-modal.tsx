"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ALERT_CATEGORIES, ALERT_TYPE_CONFIG, fetchAlerts } from "@/lib/api/alerts"
import { Landmark } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { Camera } from "@/lib/types"
import { CameraDetails } from "./video-modal"

export function MemorialModal({ cameras, onClose }: { cameras: Camera[]; onClose: () => void }) {
  const [selectedId, select] = useState<string>()
  const camera = cameras.find(item => item.id === selectedId) ?? cameras[0]
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Landmark className="size-5 text-primary" />Вечный огонь
          </DialogTitle>
          <DialogDescription className="flex items-center gap-2 text-left">
            Сургут, сквер «Мемориал Славы»
            <Badge variant="secondary" className="ml-auto">Камеры · {cameras.length}</Badge>
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="cameras">
          <TabsList className="w-full" aria-label="Карточка мемориала">
            <TabsTrigger value="cameras">Камеры</TabsTrigger>
            <TabsTrigger value="overview">Сводка</TabsTrigger>
          </TabsList>
          <TabsContent value="cameras" className="space-y-4 pt-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Выбор камеры">
              {cameras.map(item => (
                <Button key={item.id} size="sm" variant={camera.id === item.id ? "default" : "outline"}
                  aria-pressed={camera.id === item.id} onClick={() => select(item.id)}>
                  {item.name}
                </Button>
              ))}
            </div>
            {camera ? <CameraDetails key={camera.id} camera={camera} /> : (
              <p className="text-sm text-muted-foreground">Камеры недоступны</p>
            )}
          </TabsContent>
          <TabsContent value="overview" className="space-y-4 pt-2">
            {cameras[0] && <MemorialEvents cameraIndex={cameras[0].cameraIndex} />}
            <p className="text-sm text-muted-foreground">Контроль состояния огня пока не подключён.</p>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

const eventTypes = ALERT_CATEGORIES.memorials.types
const eventTime = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Yekaterinburg",
  dateStyle: "short",
  timeStyle: "short",
})

async function latestEventTime(cameraIndex: number, type: string) {
  try {
    const { alerts } = await fetchAlerts({
      moduleName: "memorials",
      types: [type],
      cameraIndexes: [cameraIndex],
      limit: 1,
      throwOnError: true,
    })
    const timestamp = alerts[0]?.timestamp
    return timestamp ? eventTime.format(new Date(timestamp)) : "Нет событий"
  } catch {
    return "Недоступно"
  }
}

function useLatestEventTimes(cameraIndex: number) {
  const [last, setLast] = useState<Record<string, string>>({})

  useEffect(() => {
    let active = true
    let timer: number

    async function refresh() {
      const times = await Promise.all(eventTypes.map(type => latestEventTime(cameraIndex, type)))
      if (!active) return
      setLast(Object.fromEntries(eventTypes.map((type, index) => [type, times[index]])))
      timer = window.setTimeout(refresh, 30_000)
    }

    refresh()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [cameraIndex])

  return last
}

function MemorialEvents({ cameraIndex }: { cameraIndex: number }) {
  const last = useLatestEventTimes(cameraIndex)

  return (
    <div className="space-y-2">
      <h3 className="font-medium">Последние события по времени Сургута</h3>
      <dl className="divide-y rounded-lg border px-4 text-sm">
        {eventTypes.map(type => (
          <div key={type} className="flex justify-between gap-3 py-3">
            <dt>
              <Link className="hover:underline" href={`/notifications?module=memorials&camera=${cameraIndex}&type=${type}`}>
                {ALERT_TYPE_CONFIG[type].label}
              </Link>
            </dt>
            <dd className="text-muted-foreground">{last[type] ?? "Загрузка…"}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
