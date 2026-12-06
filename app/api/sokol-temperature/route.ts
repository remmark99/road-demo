import { NextResponse } from "next/server"
import { parseArchiveInstant, parseSokolArchive, parseSokolTemperature, sokolArchiveUrl } from "@/lib/sokol-temperature"

export async function GET(request: Request) {
    const raw = new URL(request.url).searchParams.get('at')
    const at = parseArchiveInstant(raw)
    if (raw !== null && at === null) {
        return NextResponse.json({ error: "Некорректное время запроса" }, { status: 400 })
    }
    try {
        const url = at === null ? "https://api-meteor.admsurgut.ru/api/v2/indicators" : sokolArchiveUrl(at)
        const response = await fetch(url, {
            next: { revalidate: 300 },
            signal: AbortSignal.timeout(5000),
        })
        if (!response.ok) throw new Error("Meteorology unavailable")
        const data = await response.json()
        const reading = at === null ? parseSokolTemperature(data) : parseSokolArchive(data, at)
        if (!reading) throw new Error("Invalid Sokol reading")
        return NextResponse.json(reading)
    } catch {
        return NextResponse.json({ error: "Метеоданные Сокола недоступны" }, { status: 503 })
    }
}
