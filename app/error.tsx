"use client"

import { Button } from "@/components/ui/button"

// ponytail: boundary для маршрутов. Без него любое исключение при монтировании
// виджета (например, MapLibre без WebGL) заменяло всю страницу на
// "Application error: a client-side exception has occurred".
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="max-w-md space-y-4 text-center">
        <h1 className="text-lg font-medium">Не удалось загрузить страницу</h1>
        <p className="text-sm text-muted-foreground break-words">{error.message}</p>
        <Button onClick={reset}>Повторить</Button>
      </div>
    </main>
  )
}
