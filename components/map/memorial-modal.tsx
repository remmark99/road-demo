"use client"

import { useState } from "react"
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
            <div>
              <h3 className="font-medium">Состояние объекта</h3>
              <p className="text-sm text-muted-foreground">Автоматический контроль ещё не подключён.</p>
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
