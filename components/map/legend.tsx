"use client"

import { ACTIVITY_STATUS_COLORS, ACTIVITY_STATUS_LABELS } from "@/lib/api/stop-activity"

import { HIGHWAY_CONFIG } from "@/lib/api/roads"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Route, MapPin, Snowflake } from "lucide-react"
import { useModuleAccess } from "@/components/providers/module-context"
import { Skeleton } from "@/components/ui/skeleton"

const snowStatusItems = [
  { label: "Чисто", color: "#4ade80" },
  { label: "Требует внимания", color: "#f59e0b" },
  { label: "Заснежено", color: "#ef4444" },
]

// Show the road types we display on the map
const LEGEND_HIGHWAYS = [
  "trunk",
  "primary",
  "secondary",
  "tertiary",
]

export function Legend() {
  const { hasModule, sensorsOnly, loading: modulesLoading } = useModuleAccess()

  if (modulesLoading) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <MapPin className="h-4 w-4" />
            Информация
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Skeleton className="h-5 w-32 mb-2" />
            <div className="space-y-2">
              <div className="flex items-center gap-2"><Skeleton className="h-2 w-6 rounded-full" /><Skeleton className="h-4 w-16" /></div>
              <div className="flex items-center gap-2"><Skeleton className="h-2 w-6 rounded-full" /><Skeleton className="h-4 w-24" /></div>
              <div className="flex items-center gap-2"><Skeleton className="h-2 w-6 rounded-full" /><Skeleton className="h-4 w-20" /></div>
            </div>
          </div>
          <Separator />
          <div>
            <Skeleton className="h-5 w-28 mb-2" />
            <div className="space-y-2">
              <div className="flex items-center gap-2"><Skeleton className="h-2 w-8 rounded-full" /><Skeleton className="h-4 w-24" /></div>
              <div className="flex items-center gap-2"><Skeleton className="h-2 w-8 rounded-full" /><Skeleton className="h-4 w-20" /></div>
            </div>
          </div>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <MapPin className="h-4 w-4" />
          Информация
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Snow status legend */}
        {hasModule('roads') && (
          <>
            <div>
              <div className="text-sm font-medium mb-2 flex items-center gap-2">
                <Snowflake className="h-4 w-4 text-muted-foreground" />
                Состояние дорог
              </div>
              <div className="space-y-1.5">
                {snowStatusItems.map(({ label, color }) => (
                  <div key={label} className="flex items-center gap-2 text-sm">
                    <div
                      className="w-6 h-1.5 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="text-muted-foreground">{label}</span>
                  </div>
                ))}
              </div>
            </div>
            {hasModule('stops') && <Separator />}
          </>
        )}

        {/* Bus Stops legend */}
        {hasModule('stops') && (
          <>
            <div>
              <div className="flex items-center gap-2 text-sm font-medium mb-2">
                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground"><path d="M8 6v6" /><path d="M15 6v6" /><path d="M2 12h19.6" /><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3" /><circle cx="7" cy="18" r="2" /><circle cx="17" cy="18" r="2" /></svg>
                Остановки
              </div>
              {sensorsOnly ? (
              <div className="space-y-1.5 p-1">
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#22c55e]" />
                  <span className="text-muted-foreground">Датчики в сети</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#9ca3af]" />
                  <span className="text-muted-foreground">Датчики не в сети</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#ef4444]" />
                  <span className="text-muted-foreground">Инцидент</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: ACTIVITY_STATUS_COLORS.outside }} />
                  <span className="text-muted-foreground">{ACTIVITY_STATUS_LABELS.outside}</span>
                </div>
              </div>
              ) : (<>
              <div className="space-y-1.5 p-1">
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#22c55e]" />
                  <span className="text-muted-foreground">Активна (датчики + камеры)</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#eab308]" />
                  <span className="text-muted-foreground">Частично активна</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#9ca3af]" />
                  <span className="text-muted-foreground">Не в сети</span>
                </div>
                {/* Единый статус вместо «вандализма» и «отказа обогревателя»:
                    датчик фиксирует отклонение, а не его причину. */}
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#ef4444]" />
                  <span className="text-muted-foreground">Инцидент</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full bg-[#3b82f6]" />
                  <span className="text-muted-foreground">Без оборудования</span>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: ACTIVITY_STATUS_COLORS.outside }} />
                  <span className="text-muted-foreground">{ACTIVITY_STATUS_LABELS.outside}</span>
                </div>
              </div>
              {/* Heatmap gradient legend */}
              <div className="mt-3 pt-2 border-t border-border/50">
                <div className="text-xs font-medium mb-1.5 flex items-center gap-1.5">
                  Тепловая карта
                </div>
                <div
                  className="h-2 rounded-full w-full"
                  style={{
                    background: "linear-gradient(to right, #4ade80, #facc15, #fb923c, #ef4444, #b91c1c)"
                  }}
                />
                <div className="flex justify-between text-[10px] text-muted-foreground mt-0.5">
                  <span>Мало</span>
                  <span>Много инцидентов</span>
                </div>
              </div>
              </>)}
            </div>
            {hasModule('roads') && <Separator />}
          </>
        )}

        {/* Road types by width */}
        {hasModule('roads') && (
          <div>
            <div className="text-sm font-medium mb-2 flex items-center gap-2">
              <Route className="h-4 w-4 text-muted-foreground" />
              Типы дорог
            </div>
            <div className="space-y-1.5">
              {LEGEND_HIGHWAYS.map(highway => {
                const cfg = HIGHWAY_CONFIG[highway]
                if (!cfg) return null
                return (
                  <div key={highway} className="flex items-center gap-2 text-sm">
                    <div
                      className="rounded-full bg-muted-foreground"
                      style={{
                        width: `${Math.max(cfg.width * 4, 8)}px`,
                        height: `${Math.max(cfg.width, 2)}px`,
                        opacity: 0.5,
                      }}
                    />
                    <span className="text-muted-foreground">{cfg.label}</span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
