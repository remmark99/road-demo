import type { MemorialCamera } from "./memorials"

const streams: Record<MemorialCamera["id"], string> = {
  main: "Gagarina_30_4pod_2",
  square: "Gagarina_30_4pod",
  side: "Gagarina_30_6pod",
}

// Flussonic uses relative variant and segment URLs. Only allow the observed live layout.
export function memorialSource(path: string[], now = Date.now()): string | null {
  const [camera, ...parts] = path
  if (!Object.hasOwn(streams, camera) || parts.some(p => p.includes("/"))) return null
  const file = parts.join("/")
  if (file !== "index.m3u8" && file !== "tracks-v1/mono.ts.m3u8") {
    const m = /^tracks-v1\/(\d{4})\/(\d{2})\/(\d{2})\/(\d{2})\/(\d{2})\/(\d{2})-\d{5}\.ts$/.exec(file)
    if (!m) return null
    const timestamp = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
    if (Math.abs(now - timestamp) > 5 * 60_000) return null
  }
  return `https://flussonic.tele-plus.ru/${streams[camera as MemorialCamera["id"]]}/${file}`
}
