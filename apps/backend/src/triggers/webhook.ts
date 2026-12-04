import { createHmac, timingSafeEqual } from 'node:crypto'

import { PAYLOAD_CHARACTER_CAP } from './template.js'
import type { WebhookEvent } from './template.js'

/** The header GitHub signs a delivery with. A trigger's webhook accepts nothing that does not carry it. */
export const SIGNATURE_HEADER = 'x-hub-signature-256'

/** GitHub's own per-delivery id, which is what makes a redelivery a no-op rather than a second run. */
export const DELIVERY_HEADER = 'x-github-delivery'

/** The event name GitHub sends beside the body: `push`, `pull_request`, `release`. */
export const EVENT_HEADER = 'x-github-event'

/** `sha256=` and the hex digest, which is what `createHmac` answers in base64 terms below. */
export const signatureOf = (secret: string, body: string): string =>
  `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`

/**
 * Whether a delivery was signed with this trigger's secret.
 *
 * The comparison is constant-time over equal-length buffers, because a fast rejection on the first wrong byte is the
 * one thing an HMAC signature check must not leak. A missing or shapeless header is a plain `false`: it is what an
 * unauthenticated caller sends first.
 */
export const verifySignature = (secret: string, body: string, header: string | undefined): boolean => {
  if (header === undefined) return false
  const expected = signatureOf(secret, body)
  const given = Buffer.from(header.trim().toLowerCase(), 'utf8')
  const wanted = Buffer.from(expected, 'utf8')
  if (given.length !== wanted.length) return false

  return timingSafeEqual(given, wanted)
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The string at `path` inside a JSON shape a caller sent, or the empty string when the shape is not what we hoped. */
const nested = (value: unknown, ...path: readonly string[]): string => {
  let current: unknown = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return ''
    current = (current as Readonly<Record<string, unknown>>)[key]
  }

  return text(current)
}

/** The first of the shapes a GitHub payload puts a human-readable value in, whichever kind of event it is. */
const firstText = (value: unknown, paths: readonly (readonly string[])[]): string => {
  for (const path of paths) {
    const candidate = nested(value, ...path)
    if (candidate !== '') return candidate
  }

  return ''
}

/**
 * A GitHub delivery, reduced to the fields a template may name.
 *
 * Nothing here is trusted: the body is JSON a caller sent, so every field is read defensively and a shape that is not
 * what the event type promises leaves the field empty rather than failing the delivery. The raw body is kept only
 * because a template may ask for it, and only up to the cap.
 */
export const normaliseWebhook = (
  eventType: string,
  body: string,
  payload: unknown,
): WebhookEvent => ({
  kind: 'webhook',
  eventType: eventType === '' ? 'unknown' : eventType,
  action: nested(payload, 'action'),
  repo: nested(payload, 'repository', 'full_name'),
  sender: nested(payload, 'sender', 'login'),
  ref: firstText(payload, [
    ['ref'],
    ['pull_request', 'head', 'ref'],
    ['issue', 'title'],
  ]),
  title: firstText(payload, [
    ['pull_request', 'title'],
    ['release', 'name'],
    ['release', 'tag_name'],
    ['issue', 'title'],
    ['head_commit', 'message'],
    ['commits', '0', 'message'],
  ]),
  url: firstText(payload, [
    ['pull_request', 'html_url'],
    ['release', 'html_url'],
    ['issue', 'html_url'],
    ['compare', 'html_url'],
    ['repository', 'html_url'],
  ]),
  payload: body.length > PAYLOAD_CHARACTER_CAP ? body.slice(0, PAYLOAD_CHARACTER_CAP) : body,
})

/**
 * The key that makes one delivery one run. GitHub's delivery id is exactly that; a caller that omits it (a script of
 * one's own) still gets deduplication, because the body's own digest names the delivery as well as anything can.
 */
export const deliveryKey = (delivery: string | undefined, body: string): string =>
  delivery === undefined || delivery === ''
    ? `body:${createHmac('sha256', 'delivery').update(body, 'utf8').digest('hex')}`
    : `github:${delivery}`
