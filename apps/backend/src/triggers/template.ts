/**
 * Turning an event into the message a trigger hands its agent.
 *
 * Not a template language: `{{name}}` is replaced by one whitelisted field of the event object and everything else is
 * literal text. There are no expressions, no conditionals and no loops, because a trigger template has exactly one job —
 * say what happened — and a model is on the other end of it to decide what that means.
 *
 * An unknown path renders as the empty string, and a template that renders to nothing at all is the caller's signal to
 * skip the run: a blank turn costs a model request and says nothing.
 */

import type { TriggerKind } from './repository.ts'

/** A webhook's normalized event. `payload` is the raw JSON as text, capped when it is stored. */
export interface WebhookEvent {
  readonly kind: 'webhook'
  readonly eventType: string
  readonly action: string
  readonly repo: string
  readonly sender: string
  readonly ref: string
  readonly title: string
  readonly url: string
  readonly payload?: string
}

/** A schedule's event: what the clock says, and where the work would happen. */
export interface ScheduleEvent {
  readonly kind: 'schedule'
  readonly scheduledFor: string
  readonly now: string
  readonly project: string
  readonly folder: string
}

/** A poller's event: one upstream thing that appeared since the last check. */
export interface PollEvent {
  readonly kind: 'poll'
  readonly repo: string
  readonly tag: string
  readonly name: string
  readonly url: string
  readonly publishedAt: string
  readonly body: string
}

export type TriggerEvent = WebhookEvent | ScheduleEvent | PollEvent

/** Raw webhook JSON is quoted in messages, so it is cut here rather than anywhere it could grow a turn. */
export const PAYLOAD_CHARACTER_CAP = 8 * 1024

/** Only these paths are substituted. Anything else — including `{{payload}}` unless the kind has one — is left empty. */
const SUBSTITUTION = /\{\{\s*([a-z][a-z0-9]*)\s*\}\}/giu

const isPlainField = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'

/**
 * Substitute every `{{field}}`; an unknown or non-scalar field becomes nothing rather than an error.
 *
 * A field is looked up as written and then case-insensitively, so `{{eventType}}` and `{{eventtype}}` both reach the one
 * field the event has: the editor lists the camelCase names, and nobody should lose a message to a capital letter.
 */
export const renderTemplate = (template: string, event: TriggerEvent): string => {
  const fields = event as unknown as Readonly<Record<string, unknown>>
  const lowered = new Map(Object.entries(fields).map(([key, value]) => [key.toLowerCase(), value]))

  return template.replace(SUBSTITUTION, (_match, field: string) => {
    // SAFETY: the event types are flat objects of scalars, so reading an arbitrary key of the union as a record is
    // exactly what the substitution needs; `isPlainField` decides below whether the value may be printed.
    const value = fields[field] ?? lowered.get(field.toLowerCase())
    if (value === undefined || value === null) return ''
    if (!isPlainField(value)) return ''

    // The raw delivery is quoted in a message, so it is cut here rather than anywhere it could grow a turn.
    const rendered = String(value)

    return field.toLowerCase() === 'payload' ? rendered.slice(0, PAYLOAD_CHARACTER_CAP) : rendered
  })
}

/** The names a template may use for a kind, for the editor's help text and its preview. */
export const templateFields = (kind: TriggerKind): readonly string[] => {
  if (kind === 'webhook') return ['eventType', 'action', 'repo', 'sender', 'ref', 'title', 'url', 'payload']
  if (kind === 'schedule') return ['scheduledFor', 'now', 'project', 'folder']

  return ['repo', 'tag', 'name', 'url', 'publishedAt', 'body']
}

/**
 * A fixed event per kind, so the editor can show what a template renders before anyone saves it. It is deliberately not
 * realistic in its details: the point is the shape, and a fake version number would only be copied into real text.
 */
export const sampleEvent = (kind: TriggerKind): TriggerEvent => {
  if (kind === 'webhook') {
    return {
      kind: 'webhook',
      eventType: 'pull_request',
      action: 'opened',
      repo: 'octo/example',
      sender: 'octocat',
      ref: 'refs/heads/topic',
      title: 'Example pull request',
      url: 'https://github.com/octo/example/pull/1',
      payload: '{}',
    }
  }
  if (kind === 'schedule') {
    return {
      kind: 'schedule',
      scheduledFor: '2026-01-01T06:00:00.000Z',
      now: '2026-01-01T06:00:03.000Z',
      project: 'Example project',
      folder: '/workspace/example',
    }
  }

  return {
    kind: 'poll',
    repo: 'octo/example',
    tag: 'v1.2.3',
    name: 'Example release',
    url: 'https://github.com/octo/example/releases/tag/v1.2.3',
    publishedAt: '2026-01-01T00:00:00.000Z',
    body: 'Release notes.',
  }
}
