import { NextResponse } from "next/server"
import { isTemperatureHours } from "@/lib/temperature-period"
import { sokolTemperatureSamples, parseArchiveInstant, parseSokolArchive, parseSokolTemperature, sokolArchiveUrl } from "@/lib/sokol-temperature"

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams
    const raw = params.get('at')
    const hours = Number(params.get('hours'))
    const at = parseArchiveInstant(raw)
    if ((params.has('hours') && (!isTemperatureHours(hours) || at === null)) || (raw !== null && at === null)) {
        return NextResponse.json({ error: "Некорректное время запроса" }, { status: 400 })
    }
    try {
        const url = at === null ? "https://api-meteor.admsurgut.ru/api/v2/indicators" : sokolArchiveUrl(at, isTemperatureHours(hours) ? hours : undefined)
        const response = await fetch(url, {
            next: { revalidate: 300 },
            signal: AbortSignal.timeout(5000),
        })
        if (!response.ok) throw new Error("Meteorology unavailable")
        const data = await response.json()
        if (at !== null && isTemperatureHours(hours)) {
            return NextResponse.json({ samples: sokolTemperatureSamples(data, at - hours * 3600_000, at) })
        }
        const reading = at === null ? parseSokolTemperature(data) : parseSokolArchive(data, at)
        if (!reading) throw new Error("Invalid Sokol reading")
        return NextResponse.json(reading)
    } catch {
        return NextResponse.json({ error: "Метеоданные Сокола недоступны" }, { status: 503 })
    }
}
