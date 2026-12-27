import "server-only"

import { NotificationDeliveryError } from "@/lib/notifications/errors"
import { requestMax, uploadToMax } from "@/lib/notifications/max-http"
import { getEventLink, renderMaxEvent } from "@/lib/notifications/render"
import type { NotificationEventPayload } from "@/lib/notifications/types"

export interface MaxUploadFile {
  fileName: string
  content: Buffer
  contentType: string
}

export type MaxImageAttachmentPayload =
  | { token: string }
  | { photos: Record<string, { token: string }> }

export interface MaxUploadedImage {
  payload: MaxImageAttachmentPayload
  /** Запасной плоский токен из `photos`, если MAX отклонит словарь `photos`. */
  fallbackToken?: string
}

export interface SendEventToMaxOptions {
  /** Загруженное изображение (может быть закэшировано на уровне батча). */
  resolveImage?: () => Promise<MaxUploadedImage | null>
  /** Повторная свежая загрузка, если кэшированный токен не подошёл. */
  resolveFreshImage?: () => Promise<MaxUploadedImage | null>
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** MAX обрабатывает загруженный файл не сразу: паузы перед попытками отправки сообщения. */
const FILE_READY_DELAYS_MS = [1_000, 2_000, 3_000, 5_000, 8_000]
/** Для небольших кадров с камер держим короткие паузы, чтобы не тормозить очередь. */
const IMAGE_READY_DELAYS_MS = [0, 500, 1_500]

function getMaxToken() {
  const token = process.env.MAX_BOT_TOKEN
  if (!token) {
    throw new NotificationDeliveryError("MAX bot is not configured", { transient: false })
  }
  return token
}

export function getMaxBotUsername() {
  const username = process.env.MAX_BOT_USERNAME?.trim().replace(/^@/, "")
  if (!username || !/^[A-Za-z0-9_.-]+$/.test(username)) {
    throw new NotificationDeliveryError("MAX bot username is not configured", { transient: false })
  }
  return username
}

function parseRetryAfter(value: string | null) {
  if (!value) return undefined
  const seconds = Number.parseInt(value, 10)
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

function buildMaxAttachments(
  link?: string | null,
  imagePayload?: MaxImageAttachmentPayload | null,
) {
  const attachments: Array<Record<string, unknown>> = []
  if (imagePayload) {
    attachments.push({ type: "image", payload: imagePayload })
  }
  if (link) {
    attachments.push({
      type: "inline_keyboard",
      payload: {
        buttons: [[{ type: "link", text: "Открыть событие", url: link }]],
      },
    })
  }
  return attachments.length > 0 ? attachments : undefined
}

function classifyMaxResponseError(status: number, responseText: string, retryAfter: string | null) {
  const snippet = responseText.slice(0, 300)
  const message = `MAX API ${status}${snippet ? `: ${snippet}` : ""}`
  if (status === 429) {
    return new NotificationDeliveryError(message, {
      transient: true,
      retryAfterSeconds: parseRetryAfter(retryAfter),
    })
  }
  if (status >= 500) {
    return new NotificationDeliveryError(message, { transient: true })
  }
  if (status === 403 || status === 404) {
    return new NotificationDeliveryError(message, {
      transient: false,
      disableRecipient: true,
    })
  }
  return new NotificationDeliveryError(message, { transient: false })
}

function extractUploadedImage(
  uploadedBody: unknown,
  slotToken: unknown,
): MaxUploadedImage | null {
  if (uploadedBody && typeof uploadedBody === "object" && !Array.isArray(uploadedBody)) {
    const body = uploadedBody as Record<string, unknown>

    if (typeof body.token === "string" && body.token.trim()) {
      return { payload: { token: body.token.trim() } }
    }

    if (body.photos && typeof body.photos === "object" && !Array.isArray(body.photos)) {
      const photos: Record<string, { token: string }> = {}
      let firstToken: string | undefined
      for (const [key, entry] of Object.entries(body.photos as Record<string, unknown>)) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const token = (entry as Record<string, unknown>).token
          if (typeof token === "string" && token.trim()) {
            const clean = token.trim()
            photos[key] = { token: clean }
            if (!firstToken) firstToken = clean
          }
        }
      }
      if (firstToken) {
        return { payload: { photos }, fallbackToken: firstToken }
      }
    }
  }

  if (typeof slotToken === "string" && slotToken.trim()) {
    return { payload: { token: slotToken.trim() } }
  }

  return null
}

/** Загружает изображение в MAX (`POST /uploads?type=image` → multipart upload). */
export async function uploadMaxImage(file: MaxUploadFile): Promise<MaxUploadedImage> {
  const token = getMaxToken()
  const network = (error: unknown) => {
    throw new NotificationDeliveryError(
      error instanceof Error ? error.message : "MAX network error",
      { transient: true },
    )
  }

  const slot = await requestMax("/uploads?type=image", token, {}).catch(network) as Response
  if (!slot.ok) {
    throw new NotificationDeliveryError(`MAX image upload slot ${slot.status}`, {
      transient: slot.status >= 500 || slot.status === 429,
    })
  }
  const slotBody = await slot.json().catch(() => null) as { url?: unknown; token?: unknown } | null
  if (typeof slotBody?.url !== "string") {
    throw new NotificationDeliveryError("MAX did not return an image upload URL", { transient: true })
  }

  const uploaded = await uploadToMax(slotBody.url, file).catch(network) as Response
  const uploadedText = await uploaded.text()
  if (!uploaded.ok) {
    throw new NotificationDeliveryError(
      `MAX image upload ${uploaded.status}: ${uploadedText.slice(0, 200)}`,
      { transient: uploaded.status >= 500 || uploaded.status === 429 },
    )
  }

  let uploadedBody: unknown = null
  try {
    uploadedBody = JSON.parse(uploadedText)
  } catch {
    // У части типов ответ может быть не JSON — тогда берём токен из первого шага.
  }

  const parsed = extractUploadedImage(uploadedBody, slotBody.token)
  if (!parsed) {
    throw new NotificationDeliveryError("MAX did not return an image token", { transient: false })
  }
  return parsed
}

async function postMaxMessage(
  userId: string,
  text: string,
  link?: string | null,
  imagePayload?: MaxImageAttachmentPayload | null,
) {
  const token = getMaxToken()
  const delays = imagePayload ? IMAGE_READY_DELAYS_MS : [0]

  for (let i = 0; i < delays.length; i += 1) {
    if (delays[i] > 0) await wait(delays[i])
    const response = await requestMax(`/messages?user_id=${encodeURIComponent(userId)}`, token, {
      text,
      format: "markdown",
      notify: true,
      attachments: buildMaxAttachments(link, imagePayload),
    }).catch((error) => {
      throw new NotificationDeliveryError(
        error instanceof Error ? error.message : "MAX network error",
        { transient: true },
      )
    })

    if (response.ok) return

    const responseText = await response.text()
    const isNotReady = Boolean(imagePayload) && responseText.includes("attachment.not.ready")
    if (isNotReady && i < delays.length - 1) continue

    throw classifyMaxResponseError(response.status, responseText, response.headers.get("retry-after"))
  }
}

export async function sendMaxMessage(
  userId: string,
  text: string,
  link?: string | null,
  options?: { image?: MaxImageAttachmentPayload | null },
) {
  await postMaxMessage(userId, text, link, options?.image ?? null)
}

function isFatalDeliveryError(error: unknown): boolean {
  return error instanceof NotificationDeliveryError && (error.disableRecipient || error.transient)
}

async function trySendWithUploadedImage(
  userId: string,
  text: string,
  link: string | null,
  image: MaxUploadedImage,
) {
  try {
    await postMaxMessage(userId, text, link, image.payload)
    return true
  } catch (error) {
    if (isFatalDeliveryError(error)) throw error
    if (image.fallbackToken && !("token" in image.payload)) {
      try {
        await postMaxMessage(userId, text, link, { token: image.fallbackToken })
        return true
      } catch (fallbackError) {
        if (isFatalDeliveryError(fallbackError)) throw fallbackError
      }
    }
    return false
  }
}

export async function sendEventToMax(
  userId: string,
  payload: NotificationEventPayload,
  options?: SendEventToMaxOptions,
) {
  const text = renderMaxEvent(payload)
  const link = getEventLink(payload)

  if (options?.resolveImage) {
    let image: MaxUploadedImage | null = null
    try {
      image = await options.resolveImage()
    } catch (error) {
      console.warn("Unable to prepare MAX event image, falling back to text", {
        eventId: payload.event_id,
        error: error instanceof Error ? error.message : String(error),
      })
    }

    if (image) {
      const sent = await trySendWithUploadedImage(userId, text, link, image)
      if (sent) return

      if (options.resolveFreshImage) {
        try {
          const freshImage = await options.resolveFreshImage()
          if (freshImage && await trySendWithUploadedImage(userId, text, link, freshImage)) {
            return
          }
        } catch (error) {
          if (isFatalDeliveryError(error)) throw error
          console.warn("Fresh MAX image upload failed, falling back to text", {
            eventId: payload.event_id,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }

      console.warn("MAX rejected image attachment, sending text notification without image", {
        eventId: payload.event_id,
      })
    }
  }

  await sendMaxMessage(userId, text, link)
}

/** Файл пользователю в MAX: адрес загрузки → загрузка → сообщение с вложением. */
export async function sendMaxFile(userId: string, text: string, file: MaxUploadFile) {
  const token = getMaxToken()
  const network = (error: unknown) => {
    throw new NotificationDeliveryError(error instanceof Error ? error.message : "MAX network error", { transient: true })
  }

  const slot = await requestMax("/uploads?type=file", token, {}).catch(network) as Response
  if (!slot.ok) throw new NotificationDeliveryError(`MAX upload slot ${slot.status}`, { transient: slot.status >= 500 })
  const slotBody = await slot.json().catch(() => null) as { url?: unknown; token?: unknown } | null
  if (typeof slotBody?.url !== "string") throw new NotificationDeliveryError("MAX did not return an upload URL", { transient: true })

  const uploaded = await uploadToMax(slotBody.url, file).catch(network) as Response
  const uploadedText = await uploaded.text()
  if (!uploaded.ok) throw new NotificationDeliveryError(`MAX upload ${uploaded.status}: ${uploadedText.slice(0, 200)}`, { transient: uploaded.status >= 500 })
  let uploadedBody: { token?: unknown } | null = null
  try { uploadedBody = JSON.parse(uploadedText) as { token?: unknown } } catch { /* у части типов ответ не JSON — токен тогда из первого шага */ }
  const fileToken = typeof uploadedBody?.token === "string" ? uploadedBody.token : typeof slotBody.token === "string" ? slotBody.token : null
  if (!fileToken) throw new NotificationDeliveryError("MAX did not return a file token", { transient: false })

  let last = ""
  for (const delay of FILE_READY_DELAYS_MS) {
    await wait(delay)
    const response = await requestMax(`/messages?user_id=${encodeURIComponent(userId)}`, token, {
      text,
      notify: true,
      attachments: [{ type: "file", payload: { token: fileToken } }],
    }).catch(network) as Response
    if (response.ok) return
    last = `MAX API ${response.status}: ${(await response.text()).slice(0, 300)}`
    if (response.status === 403 || response.status === 404) throw new NotificationDeliveryError(last, { transient: false, disableRecipient: true })
    // Файл ещё обрабатывается — пробуем снова с большей паузой; остальное повтором не лечится.
    if (!last.includes("attachment.not.ready") && response.status !== 429 && response.status < 500) break
  }
  throw new NotificationDeliveryError(last || "MAX file was not sent", { transient: true })
}
