import type { SupabaseClient } from "@supabase/supabase-js"

const MAX_EVENT_IMAGE_BYTES = 10 * 1024 * 1024

const VIDEO_EXTENSIONS = /\.(mp4|mov|webm|mkv|avi|m3u8)$/i
const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp)$/i

export interface StorageObjectRef {
  bucket: string
  objectPath: string
}

export interface DownloadedEventImage {
  fileName: string
  content: Buffer
  contentType: string
}

/**
 * Извлекает bucket и путь объекта из URL Supabase Storage.
 * Принимает только пути `/storage/v1/object/(public|authenticated|sign)/<bucket>/<path>`,
 * поэтому диспетчер никогда не ходит по произвольным внешним URL из БД.
 */
export function parseSupabaseStorageUrl(rawUrl: string | null | undefined): StorageObjectRef | null {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return null

  let pathname = trimmed
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      pathname = new URL(trimmed).pathname
    } catch {
      return null
    }
  } else {
    pathname = trimmed.split(/[?#]/, 1)[0]
  }

  const match = pathname.match(/^\/storage\/v1\/object\/(?:public|authenticated|sign)\/([^/]+)\/(.+)$/)
  if (!match) return null

  try {
    const bucket = decodeURIComponent(match[1]).trim()
    const objectPath = decodeURIComponent(match[2]).replace(/^\/+/, "").trim()
    if (!bucket || !objectPath || objectPath.includes("..")) return null
    return { bucket, objectPath }
  } catch {
    return null
  }
}

export function isLikelyImageUrl(rawUrl: string | null | undefined): boolean {
  const trimmed = rawUrl?.trim()
  if (!trimmed) return false
  const cleanPath = trimmed.split(/[?#]/, 1)[0]
  if (VIDEO_EXTENSIONS.test(cleanPath)) return false
  if (IMAGE_EXTENSIONS.test(cleanPath)) return true
  return parseSupabaseStorageUrl(trimmed) !== null
}

/** Проверяет реальный формат изображения по первым байтам файла. */
export function detectImageContentType(buffer: Buffer): { contentType: string; ext: string } | null {
  if (buffer.length < 12) return null
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { contentType: "image/jpeg", ext: "jpg" }
  }
  if (
    buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return { contentType: "image/png", ext: "png" }
  }
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF"
    && buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { contentType: "image/webp", ext: "webp" }
  }
  return null
}

/**
 * Скачивает кадр события из Supabase Storage через сервисный клиент
 * (использует SUPABASE_INTERNAL_URL / NEXT_PUBLIC_SUPABASE_URL, без обхода через внешний HTTPS).
 */
export async function downloadEventImage(
  admin: Pick<SupabaseClient, "storage">,
  imageUrl: string | null | undefined,
): Promise<DownloadedEventImage | null> {
  if (!isLikelyImageUrl(imageUrl)) return null
  const ref = parseSupabaseStorageUrl(imageUrl)
  if (!ref) return null

  try {
    const { data, error } = await admin.storage.from(ref.bucket).download(ref.objectPath)
    if (error || !data) return null
    const arrayBuffer = await data.arrayBuffer()
    const content = Buffer.from(arrayBuffer)
    if (content.length === 0 || content.length > MAX_EVENT_IMAGE_BYTES) return null

    const detected = detectImageContentType(content)
    if (!detected) return null

    const baseName = ref.objectPath.split("/").pop()?.replace(/[^A-Za-z0-9._-]/g, "_")
    const fileName = baseName && IMAGE_EXTENSIONS.test(baseName)
      ? baseName
      : `event.${detected.ext}`

    return {
      fileName,
      content,
      contentType: detected.contentType,
    }
  } catch (error) {
    console.warn("Unable to download event image for MAX notification", {
      bucket: ref.bucket,
      objectPath: ref.objectPath,
      error: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}
