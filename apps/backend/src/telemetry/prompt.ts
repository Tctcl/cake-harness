import type { TurnReminderInput } from '../agents/turn-reminder.js'
import { renderUnchangedReminder } from '../agents/turn-reminder.js'
import { harnessEvent } from './events.js'
import type { HarnessEvent } from './events.js'

/** How a turn's reminder was composed: the whole account, the shortened "unchanged since your last turn" one, or none. */
export type ReminderMode = 'full' | 'digest' | 'none'

/**
 * Token counts are an estimate, not a provider's own number: four bytes a token is the usual English ratio and it is
 * consistent across turns, which is what a layer-by-layer comparison needs. `usage_calls` keeps the real counts.
 */
const BYTES_PER_TOKEN = 4

const layerOf = (text: string | null | undefined): { readonly bytes: number; readonly tokens: number } => {
  const bytes = text === undefined || text === null ? 0 : Buffer.byteLength(text, 'utf8')

  return { bytes, tokens: Math.ceil(bytes / BYTES_PER_TOKEN) }
}

/**
 * Which reminder this turn carried. The shortened form is what `renderUnchangedReminder` produces, so the mode is
 * answered by asking it rather than by re-deciding the rule the reminder already decided.
 */
export const reminderModeOf = (input: TurnReminderInput, reminder: string | undefined): ReminderMode => {
  if (reminder === undefined) return 'none'
  const digest = renderUnchangedReminder(input)

  return digest !== undefined && digest === reminder ? 'digest' : 'full'
}

export interface PromptRenderInput {
  readonly conversationId: number | null
  readonly projectId: string | null
  readonly agentId: string | null
  readonly model: string | null
  readonly input: TurnReminderInput
  /** The reminder text actually placed after the user's message; `undefined` when the turn carried none. */
  readonly reminder: string | undefined
}

/**
 * What one turn's prompt was made of, by layer: sizes, counts and the reminder's mode. No prompt text is stored — the
 * layer sizes are enough to see where the context went, and a hash of the whole thing says when it moved.
 *
 * The layers are the ones this call site composes. The frozen system append is written before this runs, so its size is
 * reported by `turn.started` (`appendBytes`) rather than invented here as zero.
 */
export const promptRenderEvent = (render: PromptRenderInput): HarnessEvent => {
  const { input } = render
  const mode = reminderModeOf(input, render.reminder)
  const layers = {
    instructions: layerOf(input.instructions),
    reminder: layerOf(render.reminder),
    repositoryInstructions: layerOf(input.repositoryInstructions),
  }

  return harnessEvent({
    kind: 'prompt.render',
    projectId: render.projectId,
    conversationId: render.conversationId,
    agentId: render.agentId,
    model: render.model,
    outcome: mode,
    bytesIn: layers.instructions.bytes + layers.reminder.bytes + layers.repositoryInstructions.bytes,
    payload: {
      reminderMode: mode,
      layerBytes: {
        instructions: layers.instructions.bytes,
        reminder: layers.reminder.bytes,
        repositoryInstructions: layers.repositoryInstructions.bytes,
      },
      layerTokens: {
        instructions: layers.instructions.tokens,
        reminder: layers.reminder.tokens,
        repositoryInstructions: layers.repositoryInstructions.tokens,
      },
      tools: input.tools.length,
      skills: input.skills.length,
      subagents: input.subagents.length,
      todos: input.todos === undefined ? 0 : input.todos.length,
      hasState: input.state !== undefined && input.state !== '',
      hasSnapshot: input.snapshot !== undefined && input.snapshot !== '',
    },
  })
}
