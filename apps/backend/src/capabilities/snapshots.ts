import { defineExtension, defineTool, wrapTool } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import { snapshotLine } from '../snapshots/snapshot-report.js'
import { listSnapshots, restoreSnapshot, takeSnapshot } from '../snapshots/snapshot-store.js'

/** How many snapshots the tool lists; the store keeps every turn, the answer shows the recent ones. */
const LISTED = 10

const snapshotsParameters = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['list', 'restore'],
      description: 'list the snapshots of this conversation, or restore one of them.',
    },
    turn: {
      type: 'integer',
      minimum: 1,
      description: 'The turn to restore, as `list` names it. Required for restore.',
    },
    paths: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
      description: 'Restore only these workspace paths. Omit to restore the whole tree.',
    },
  },
  required: ['mode'],
  additionalProperties: false,
} as const

interface SnapshotsInput {
  readonly mode: 'list' | 'restore'
  readonly turn?: number | undefined
  readonly paths?: readonly string[] | undefined
}

const text = (body: string, isError = false) => ({
  output: [{ type: 'text' as const, text: body }],
  ...(isError ? { isError: true } : {}),
})

const listAnswer = async (env: ExecutionEnv, conversationId: number, context: Parameters<typeof listSnapshots>[2]) => {
  const entries = await listSnapshots(env, conversationId, context)
  if (entries.length === 0) {
    return text(
      'No snapshots yet. Cake stores one after each turn that changed the workspace, so this conversation has not '
        + 'changed anything since it started.',
    )
  }
  const shown = entries.slice(0, LISTED)

  return text([
    'Snapshots of this workspace, newest first:',
    ...shown.map((entry) => `  ${snapshotLine(entry)}`),
    '',
    'Restore one with { "mode": "restore", "turn": <turn> }, and add "paths" to put back only part of the tree.',
    'Cake snapshots the current state first, so a restore can itself be undone.',
  ].join('\n'))
}

/** Restore `turn` into the work tree, after storing what is there now. */
const restoreAnswer = async (
  env: ExecutionEnv,
  conversationId: number,
  input: SnapshotsInput,
  context: Parameters<typeof restoreSnapshot>[2],
) => {
  if (input.turn === undefined) return text('restore needs the turn number that list names.', true)

  // The undo point: without it a restore would be the one irreversible thing Cake does to the work tree.
  const undo = await takeSnapshot(env, { conversationId, at: Date.now() }, context)
  const outcome = await restoreSnapshot(env, { conversationId, turn: input.turn, paths: input.paths }, context)

  if (outcome.status === 'missing') {
    return text(`There is no snapshot for turn ${String(input.turn)}. Ask for { "mode": "list" } first.`, true)
  }
  if (outcome.status === 'failed') return text(`Restoring turn ${String(input.turn)} failed: ${outcome.reason}`, true)

  const undoLine = undo.status === 'committed'
    ? ` The state before the restore is stored as turn ${String(undo.turn)}; restore that turn to undo this.`
    : ''

  return text(
    `Restored ${String(outcome.files)} ${outcome.files === 1 ? 'path' : 'paths'} from turn `
      + `${String(input.turn)} (snapshot ${outcome.sha.slice(0, 12)}).${undoLine}`,
  )
}

/**
 * The agent's own way back. A turn can delete a placement, revert a board or emit a stale directory, and the transcript
 * is no help: it records what the model did, not what the files became. The store keeps one commit per turn, so the
 * agent can see when a change happened and put the tree back exactly as it was.
 */
export const snapshotsTool = defineTool({
  name: 'snapshots',
  description: 'List this workspace\'s per-turn snapshots and restore files from one of them.',
  parameters: snapshotsParameters,
  async execute(args, api, context) {
    const input = args as SnapshotsInput
    const env = api.env
    if (env === undefined) return text('snapshots needs a workspace container, and this conversation has none.', true)
    const conversationId = Number(api.conversationId)

    return input.mode === 'list'
      ? await listAnswer(env, conversationId, context)
      : await restoreAnswer(env, conversationId, input, context)
  },
})

/**
 * The store as a verify delegation may use it: `list` shows a turn's changes, and `restore` — which overwrites the work
 * tree — is refused here rather than left to a prompt. A wrapper rather than a filtered grant, because durable stores a
 * selection as tool *names*: dropping the tool would drop the reading too, and rewriting the registration it resolves
 * from is the only thing a child's selection can change.
 */
export const SNAPSHOTS_VERIFY_EXTENSION = 'snapshots-verify'

const VERIFY_RESTORE_REFUSAL = 'Verify only: snapshots can list what a turn changed, not restore it.'

export const createSnapshotVerifyExtension = () =>
  defineExtension({
    name: SNAPSHOTS_VERIFY_EXTENSION,
    wraps: [
      wrapTool(snapshotsTool, (tool) => ({
        ...tool,
        async execute(args, api, context) {
          const mode = typeof args === 'object' && args !== null && 'mode' in args ? args.mode : undefined
          if (mode === 'restore') {
            return { output: [{ type: 'text' as const, text: VERIFY_RESTORE_REFUSAL }], isError: true }
          }

          return await tool.execute(args, api, context)
        },
      })),
    ],
  })
