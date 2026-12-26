"use client"

import { useEffect, useRef, useState } from "react"
import { Landmark, Loader2, RefreshCw, VideoOff } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { memorialCameras, type MemorialCamera } from "@/lib/memorials"
import { connectHls } from "@/lib/video/hls-playback"

function LiveCamera({ camera }: { camera: MemorialCamera }) {
  const video = useRef<HTMLVideoElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<"connecting" | "playing" | "error">("connecting")

  useEffect(() => {
    if (!video.current) return
    return connectHls(video.current, `/api/memorials/${camera.id}/index.m3u8`, {
      onPlaying: () => setStatus("playing"),
      onError: () => setStatus("error"),
    })
  }, [camera.id, attempt])

  return <div className="relative aspect-video overflow-hidden rounded-lg bg-black text-white">
    <video ref={video} className="size-full object-contain" controls muted playsInline aria-label={camera.name} />
    <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm">
      {status === "connecting" && <><Loader2 className="size-5 animate-spin" />Подключение к камере…</>}
      {status === "error" && <>
        <VideoOff className="size-5" />Трансляция недоступна
        <Button className="pointer-events-auto" size="sm" variant="secondary"
          onClick={() => { setStatus("connecting"); setAttempt(n => n + 1) }}>
          <RefreshCw className="size-4" />Повторить
        </Button>
      </>}
    </div>
  </div>
}

export function MemorialModal({ onClose }: { onClose: () => void }) {
  const [camera, select] = useState<MemorialCamera>(memorialCameras[0])
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Landmark className="size-5 text-primary" />Вечный огонь
          </DialogTitle>
          <DialogDescription className="flex items-center gap-2 text-left">
            Сургут, сквер «Мемориал Славы»
            <Badge variant="secondary" className="ml-auto">3 камеры</Badge>
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="cameras">
          <TabsList className="w-full" aria-label="Карточка мемориала">
            <TabsTrigger value="cameras">Камеры</TabsTrigger>
            <TabsTrigger value="overview">Сводка</TabsTrigger>
          </TabsList>
          <TabsContent value="cameras" className="space-y-4 pt-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Выбор камеры">
              {memorialCameras.map(item => (
                <Button key={item.id} size="sm" variant={camera.id === item.id ? "default" : "outline"}
                  aria-pressed={camera.id === item.id} onClick={() => select(item)}>
                  {item.name}
                </Button>
              ))}
            </div>
            <LiveCamera key={camera.id} camera={camera} />
          </TabsContent>
          <TabsContent value="overview" className="space-y-4 pt-2">
            <div>
              <h3 className="font-medium">Состояние объекта</h3>
              <p className="text-sm text-muted-foreground">Доступен ручной просмотр камер. Автоматический контроль ещё не подключён.</p>
            </div>
            <dl className="divide-y rounded-lg border px-4 text-sm">
              {["Состояние огня", "Периметр постамента", "Поверхность стелы"].map(label =>
                <div key={label} className="flex justify-between gap-2 py-3">
                  <dt>{label}</dt><dd className="text-muted-foreground">Нет данных</dd>
                </div>)}
            </dl>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
