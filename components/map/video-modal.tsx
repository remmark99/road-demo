"use client"

import { useCallback, useRef, useState, useEffect } from "react"
import Link from "next/link"
import type { Camera, Alert } from "@/lib/types"
import { fetchAlertsByCamera, ALERT_TYPE_CONFIG, getRussianAlertMessage, isTrashOverflowAlertType } from "@/lib/api/alerts"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Video, Wifi, WifiOff, Loader2, Bell, Truck, Snowflake, ChevronRight, Clock, Cigarette, PersonStanding, PackageSearch, Dog, Trash2, Footprints, SprayCan, CameraOff, Camera as CameraIcon } from "lucide-react"
import { connectHls } from "@/lib/video/hls-playback"
import { connectWhep } from "@/lib/video/whep-playback"

const alertIcons: Record<string, typeof Truck> = {
  snowplow: Truck,
  canny: Snowflake,
  memorial_intrusion: Footprints,
  memorial_vandalism: SprayCan,
  smoking: Cigarette,
  lying_person: PersonStanding,
  abandoned_object: PackageSearch,
  dogs_without_people: Dog,
  bin_full: Trash2,
  vandalism: SprayCan,
  camera_offline: CameraOff,
  camera_online: CameraIcon,
}

interface VideoModalProps {
  camera: Camera | null
  onClose: () => void
}

export function VideoModal({ camera, onClose }: VideoModalProps) {
  return (
    <Dialog open={!!camera} onOpenChange={open => { if (!open) onClose() }}>
      {camera && (
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{camera.name}</DialogTitle>
            <DialogDescription>{camera.description || "Видеокамера"}</DialogDescription>
          </DialogHeader>
          <CameraDetails key={camera.id} camera={camera} showHeading={false} />
        </DialogContent>
      )}
    </Dialog>
  )
}

export function CameraDetails({
  camera,
  showHeading = true,
  stopId,
}: {
  camera: Camera
  showHeading?: boolean
  stopId?: number | null
}) {
  const streamCleanupRef = useRef<(() => void) | null>(null)
  const [startupMs, setStartupMs] = useState<number | null>(null)
  const [streamStatus, setStreamStatus] = useState<"loading" | "online" | "offline">("loading")
  const [recentAlerts, setRecentAlerts] = useState<Alert[]>([])
  const [alertsLoading, setAlertsLoading] = useState(true)

  // Fetch recent alerts for this camera
  useEffect(() => {
    let active = true
    fetchAlertsByCamera(camera.cameraIndex, 5)
      .then(alerts => { if (active) setRecentAlerts(alerts) })
      .catch(() => { if (active) setRecentAlerts([]) })
      .finally(() => { if (active) setAlertsLoading(false) })
    return () => { active = false }
  }, [camera.cameraIndex])

  // Cleanup effect
  useEffect(() => {
    return () => {
      streamCleanupRef.current?.()
      streamCleanupRef.current = null
    }
  }, [])

  // Callback ref that initializes HLS or WebRTC when the video element is mounted
  const videoRef = useCallback((videoElement: HTMLVideoElement | null) => {
    // Cleanup previous instances
    streamCleanupRef.current?.()
    streamCleanupRef.current = null

    if (!videoElement) {
      return
    }

    setStartupMs(null)
    if (camera?.hlsUrl) {
      setStreamStatus("loading")
      streamCleanupRef.current = connectHls(videoElement, camera.hlsUrl, {
        onPlaying: elapsed => { setStreamStatus("online"); setStartupMs(elapsed) },
        onError: () => setStreamStatus("offline"),
      })
    } else if (camera?.rtspUrl) {
      setStreamStatus("loading")

      const getWhepUrl = (rtspUrl: string) => {
        if (rtspUrl.startsWith("http")) return rtspUrl;
        try {
          const url = new URL(rtspUrl);
          // Convert rtsp://host:port/path to http://host:8889/path/whep
          return `http://${url.hostname}:8889${url.pathname}/whep`;
        } catch (e) {
          return rtspUrl; // Fallback
        }
      }

      const whepUrl = getWhepUrl(camera.rtspUrl)

      streamCleanupRef.current = connectWhep(videoElement, whepUrl, {
        onPlaying: elapsed => { setStreamStatus("online"); setStartupMs(elapsed) },
        onError: () => setStreamStatus("offline"),
      })
    } else {
      setStreamStatus("offline")
    }
  }, [camera.hlsUrl, camera.rtspUrl])

  if (!camera) return null

  const hasHlsStream = !!camera.hlsUrl
  const hasRtspStream = !!camera.rtspUrl
  const hasVideo = hasHlsStream || hasRtspStream

  const isOnline = hasVideo ? streamStatus === "online" : camera.status === "online"
  const isLoading = hasVideo && streamStatus === "loading"

  const formatTimeAgo = (dateStr: string) => {
    const date = new Date(dateStr)
    const now = new Date()
    const diff = now.getTime() - date.getTime()
    const minutes = Math.floor(diff / 60000)
    const hours = Math.floor(diff / 3600000)

    if (minutes < 60) return `${minutes} мин.`
    if (hours < 24) return `${hours} ч.`
    return date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })
  }

  return (
    <div className="space-y-4">
        <div className="space-y-2">
          {showHeading && <h3 className="flex items-center gap-2 font-medium">
            <Video className="h-5 w-5" />
            {camera.name}
          </h3>}
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            {showHeading && camera.description}
            <Badge variant={isOnline ? "default" : "secondary"}>
              {isLoading ? (
                <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Подключение...</>
              ) : isOnline ? (
                <><Wifi className="h-3 w-3 mr-1" /> Онлайн</>
              ) : (
                <><WifiOff className="h-3 w-3 mr-1" /> Поток недоступен</>
              )}
            </Badge>
            {startupMs !== null && isOnline && <span className="text-xs">Первый кадр: {(startupMs / 1000).toFixed(1)} с</span>}
          </div>
        </div>

        <div className="relative aspect-video bg-muted rounded-lg overflow-hidden">
          {hasVideo ? (
            <>
              <video
                ref={videoRef}
                className="w-full h-full object-cover"
                controls
                muted
                playsInline
                autoPlay
              />
              {streamStatus === "loading" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80">
                  <Loader2 className="h-12 w-12 text-primary animate-spin mb-4" />
                  <p className="text-muted-foreground">Подключение к потоку...</p>
                </div>
              )}
              {streamStatus === "offline" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80">
                  <WifiOff className="h-12 w-12 text-muted-foreground mb-4" />
                  <p className="text-muted-foreground">Поток недоступен</p>
                  <p className="text-xs text-muted-foreground mt-1 text-center max-w-[80%] break-all">
                    {hasHlsStream ? camera.hlsUrl : camera.rtspUrl}
                  </p>
                </div>
              )}
            </>
          ) : camera.status === "online" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
              <div className="relative w-full h-full bg-black">
                <div className="absolute inset-0 flex flex-col items-center justify-center text-white">
                  <Video className="h-12 w-12 mb-4 text-primary" />
                  <p className="text-lg font-medium">Нет видеопотока</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    У камеры не настроен HLS или RTSP URL
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
              <WifiOff className="h-12 w-12 text-muted-foreground" />
              <p className="text-muted-foreground">Камера недоступна</p>
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-4 text-sm">
          <div className="p-3 bg-secondary rounded-lg">
            <div className="text-muted-foreground">Протокол</div>
            <div className="font-medium">{hasHlsStream ? "HLS" : "RTSP"}</div>
          </div>
          <div className="p-3 bg-secondary rounded-lg">
            <div className="text-muted-foreground">Разрешение</div>
            <div className="font-medium">1920x1080</div>
          </div>
          <div className="p-3 bg-secondary rounded-lg">
            <div className="text-muted-foreground">FPS</div>
            <div className="font-medium">25</div>
          </div>
        </div>

        <Separator />

        {/* Recent Alerts Section */}
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-medium flex items-center gap-2">
              <Bell className="h-4 w-4 text-muted-foreground" />
              Недавние события
            </h3>
            <Link href={`/notifications?camera=${camera.cameraIndex}${(stopId ?? camera.busStopId) != null ? `&stop=${stopId ?? camera.busStopId}` : ""}`}>
              <Button variant="ghost" size="sm" className="text-xs">
                Все уведомления
                <ChevronRight className="h-3 w-3 ml-1" />
              </Button>
            </Link>
          </div>

          {alertsLoading ? (
            <div className="flex justify-center py-4">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : recentAlerts.length === 0 ? (
            <div className="text-center py-4 text-sm text-muted-foreground">
              Нет событий с этой камеры
            </div>
          ) : (
            <div className="space-y-2 overflow-hidden">
              {recentAlerts.map(alert => {
                const trashOverflow = isTrashOverflowAlertType(alert.alert_type)
                const config = ALERT_TYPE_CONFIG[alert.alert_type]
                  || (trashOverflow ? ALERT_TYPE_CONFIG.bin_full : { label: "Неизвестное событие", color: "text-muted-foreground bg-muted" })
                const Icon = alertIcons[alert.alert_type] || (trashOverflow ? Trash2 : Bell)
                const effectiveStopId = stopId ?? camera.busStopId
                const isEquipmentAlert = alert.alert_type === "camera_offline" || alert.alert_type === "camera_online"
                const eventHref = `/notifications?camera=${camera.cameraIndex}&alertId=${alert.id}${effectiveStopId != null ? `&stop=${effectiveStopId}` : ""}${isEquipmentAlert ? "&kind=all" : ""}`
                return (
                  <Link
                    key={alert.id}
                    href={eventHref}
                    className="flex items-center gap-3 p-2 rounded-lg bg-secondary/50 hover:bg-secondary transition-colors overflow-hidden cursor-pointer"
                  >
                    <div className={`p-1.5 rounded shrink-0 ${config.color}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="flex-1 min-w-0 overflow-hidden">
                      <div className="text-sm font-medium truncate">{config.label}</div>
                      <div className="text-xs text-muted-foreground truncate">{getRussianAlertMessage(alert, config.label)}</div>
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-1 shrink-0">
                      <Clock className="h-3 w-3" />
                      {formatTimeAgo(alert.timestamp)}
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </div>
    </div>
  )
}
