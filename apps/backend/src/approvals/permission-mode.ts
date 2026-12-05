import { defineEntry } from '@earendil-works/pi-durable'
import type { JsonValue } from '@earendil-works/chord/json'

import { isJsonRecord } from './policy.js'

/**
 * How much a conversation asks before a tool call runs. Two modes, one switch:
 *
 * - `ask` is the default and today's behaviour: the layers of the approval policy decide, and a call that needs an
 *   answer parks until a person gives one.
 * - `yolo` runs every call that would need an approval without asking. It is a permission *shortcut*, not a grant: a
 *   tool the agent was never given is still absent from its schema, a project exclusion still hides it, and a policy
 *   `deny` still refuses. Only the prompts are skipped, and each call it let through is recorded as auto-approved.
 */
export const PERMISSION_MODES = ['ask', 'yolo'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]

/** What a conversation asks until somebody switches it. */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'ask'

/** How each mode is named to a person, in the composer and in the transcript. */
export const PERMISSION_MODE_LABELS: Readonly<Record<PermissionMode, string>> = {
  ask: 'Ask',
  yolo: 'YOLO',
}

export const isPermissionMode = (value: unknown): value is PermissionMode =>
  typeof value === 'string' && PERMISSION_MODES.some((mode) => mode === value)

/**
 * The line a change leaves in the transcript: display-only, like the agent-switch divider, so the model never reads a
 * mode as something typed to it, and the transcript always says which calls ran unasked.
 */
export const PermissionModeEntry = defineEntry<{ mode: PermissionMode }>('cake.permission-mode')

/** The mode a transcript line records, or `undefined` for an entry this version did not write. */
export const permissionModeOf = (data: JsonValue | undefined): PermissionMode | undefined => {
  if (!isJsonRecord(data)) return undefined
  const { mode } = data

  return isPermissionMode(mode) ? mode : undefined
}

/** What the transcript line says, and what a client shows for it. */
export const permissionModeSummary = (mode: PermissionMode): string =>
  mode === 'yolo'
    ? 'Auto-approve on — every tool call that needs approval now runs without asking'
    : 'Auto-approve off — a tool call that needs approval asks again'
