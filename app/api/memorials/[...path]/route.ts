import { isStopSensorsOnly } from "@/lib/access-scope"
import { getActiveLicense } from "@/lib/license"
import { withDemoModules } from "@/lib/license-modules"
import { memorialSource } from "@/lib/memorial-source"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const source = memorialSource((await context.params).path)
  if (!source) return new Response(null, { status: 404 })

  const license = getActiveLicense()
  if (!license || !withDemoModules(license.modules, process.env.LICENSE_DEMO_MODULES).modules.includes("memorials")) {
    return new Response(null, { status: 403 })
  }

  const client = await createClient()
  const { data: { user }, error } = await client.auth.getUser()
  if (error || !user) return new Response(null, { status: 401 })
  if (isStopSensorsOnly(user)) return new Response(null, { status: 403 })
  const { data: profile } = await client.from("profiles").select("modules").eq("id", user.id).single()
  if (!Array.isArray(profile?.modules) || !profile.modules.includes("memorials")) {
    return new Response(null, { status: 403 })
  }

  try {
    const upstream = await fetch(source, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    })
    if (!upstream.ok || !upstream.body) return new Response(null, { status: 502 })
    const playlist = source.endsWith(".m3u8")
    const headers = {
      "Cache-Control": "private, no-store",
      "Content-Type": playlist ? "application/vnd.apple.mpegurl" : "video/mp2t",
    }
    if (!playlist) return new Response(upstream.body, { headers })
    const text = await upstream.text()
    // Never let an upstream playlist redirect the browser outside the authenticated route.
    const allowed = text.split(/\r?\n/).every(line => !line ||
      (line.startsWith("#") ? !/URI\s*=/i.test(line) :
        /^(tracks-v1\/mono\.ts\.m3u8|\d{4}(?:\/\d{2}){5}-\d{5}\.ts)$/.test(line)))
    if (!text.startsWith("#EXTM3U") || !allowed) return new Response(null, { status: 502 })
    return new Response(text, { headers })
  } catch {
    return new Response(null, { status: 502 })
  }
}
