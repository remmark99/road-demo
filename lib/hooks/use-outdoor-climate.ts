"use client"

import { useEffect, useState } from "react"
import type { OutdoorTemperature } from "@/lib/sokol-temperature"

/** `at` is the selected ISO instant, or null while the map is live. */
export function useOutdoorClimate(at: string | null) {
    const [result, setResult] = useState<{ at: string | null; reading: OutdoorTemperature | null } | null>(null)

    useEffect(() => {
        const controller = new AbortController()
        const url = at === null ? "/api/sokol-temperature" : `/api/sokol-temperature?${new URLSearchParams({ at })}`
        async function refresh() {
            let reading: OutdoorTemperature | null = null
            try {
                const response = await fetch(url, { signal: controller.signal, cache: "no-store" })
                if (response.ok) reading = await response.json()
            } catch {
                // No live fallback: a missing archive sample must remain missing.
            }
            if (!controller.signal.aborted) setResult({ at, reading })
        }

        if (at === null) {
            void refresh()
            const timer = setInterval(refresh, 5 * 60_000)
            return () => { controller.abort(); clearInterval(timer) }
        }

        const timer = setTimeout(refresh, 200)
        return () => { controller.abort(); clearTimeout(timer) }
    }, [at])

    return { reading: result?.at === at ? result.reading : null, loading: result?.at !== at }
}
