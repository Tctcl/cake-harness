/**
 * Triggers: work that arrives without a person. A webhook delivery, a cron line, a release poll — each one puts a
 * message into a conversation as the agent the trigger names.
 *
 * A trigger belongs to a project or, with no project, to the owner's default workspace, which is why nothing here names
 * a workspace: the backend resolves where the conversation runs when the trigger fires.
 */

import { request } from './http.ts'

export const TRIGGER_KINDS = ['webhook', 'schedule', 'poll'] as const
export type TriggerKind = (typeof TRIGGER_KINDS)[number]

export const TRIGGER_KIND_LABEL: Readonly<Record<TriggerKind, string>> = {
  webhook: 'Webhook',
  schedule: 'Schedule',
  poll: 'Release poll',
}

export type TriggerTarget = 'new' | 'append'

/** A trigger as the panel reads it. `secret` is only ever present on the answer that generated one. */
export interface Trigger {
  readonly id: string
  readonly projectId: string | null
  readonly environmentId: string | null
  readonly agentId: string
  readonly agentName: string | null
  readonly name: string
  readonly description: string
  readonly kind: TriggerKind
  readonly config: Readonly<Record<string, string>>
  readonly messageTemplate: string
  readonly target: TriggerTarget
  readonly threadId: string | null
  readonly enabled: boolean
  readonly createdByAgentId: string | null
  readonly hasSecret: boolean
  readonly nextDueAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
  readonly secret?: string
}

export interface TriggerRun {
  readonly id: string
  readonly triggerId: string
  readonly status: 'queued' | 'running' | 'ok' | 'failed' | 'skipped'
  readonly startedAt: string
  readonly finishedAt: string | null
  readonly threadId: string | null
  readonly message: string
  readonly error: string | null
  /** What fired it, in one line: `webhook opened`, `schedule 0 3 * * *`, `release v1.2.3`. */
  readonly summary: string
}

export interface TriggerDraft {
  readonly name: string
  readonly description?: string
  readonly kind: TriggerKind
  readonly config?: Readonly<Record<string, string>>
  readonly messageTemplate: string
  readonly target?: TriggerTarget
  readonly threadId?: string | null
  readonly projectId?: string | null
  readonly environmentId?: string | null
  readonly agentId: string
  readonly enabled?: boolean
  /** Ask for a fresh webhook secret; without it an edit keeps the stored one. */
  readonly rotateSecret?: boolean
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

export const listTriggers = async (): Promise<Trigger[]> =>
  (await request<{ triggers: Trigger[] }>('/triggers')).triggers

export const createTrigger = async (draft: TriggerDraft): Promise<Trigger> =>
  await request<Trigger>('/triggers', json('POST', draft))

export const updateTrigger = async (id: string, draft: TriggerDraft): Promise<Trigger> =>
  await request<Trigger>(`/triggers/${id}`, json('PATCH', draft))

export const deleteTrigger = async (id: string): Promise<void> => {
  await request<void>(`/triggers/${id}`, { method: 'DELETE' })
}

export const listTriggerRuns = async (id: string): Promise<TriggerRun[]> =>
  (await request<{ runs: TriggerRun[] }>(`/triggers/${id}/runs`)).runs

/** Where GitHub is told to deliver. The secret that signs the delivery is the trigger's own. */
export const webhookUrl = (id: string): string => `${window.location.origin}/webhooks/triggers/${id}`
