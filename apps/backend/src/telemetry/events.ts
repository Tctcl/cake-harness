/**
 * One row of `harness_events`, as `docs/harness-telemetry.md` specifies it: the promoted columns the reads filter on, plus
 * a `payload` holding what only that event's shape needs.
 *
 * The vocabulary is closed and the payload is narrow on purpose. Never message content, file content, tool arguments, tool
 * output or prompt text: hashes, sizes, counts and names from a closed vocabulary only. `at` is epoch milliseconds and is
 * written by the caller, not by the database, so a row kept in the buffer for two seconds still says when it happened.
 */
export type HarnessEventKind =
  | 'turn.started'
  | 'turn.finished'
  | 'prompt.render'
  | 'tool.call'
  | 'check.run'

export interface HarnessEvent {
  /** When it happened, epoch milliseconds. */
  readonly at: number
  readonly projectId: string | null
  readonly conversationId: number | null
  readonly agentId: string | null
  readonly kind: HarnessEventKind
  /** The conversation's turn this belongs to; null when the emitter cannot know it. */
  readonly turn: number | null
  readonly step: number | null
  readonly model: string | null
  readonly tool: string | null
  /** A short closed-vocabulary answer: `ok`, `passed`, `completed`, a tool error class, or a run failure reason. */
  readonly outcome: string | null
  readonly durationMs: number | null
  readonly bytesIn: number | null
  readonly bytesOut: number | null
  readonly payload: Readonly<Record<string, unknown>>
}

/** Every field but the kind has a neutral value, so a call site names only what its own event knows. */
export const harnessEvent = (
  event: Pick<HarnessEvent, 'kind'> & Partial<Omit<HarnessEvent, 'kind'>>,
): HarnessEvent => ({
  at: Date.now(),
  projectId: null,
  conversationId: null,
  agentId: null,
  turn: null,
  step: null,
  model: null,
  tool: null,
  outcome: null,
  durationMs: null,
  bytesIn: null,
  bytesOut: null,
  payload: {},
  ...event,
})
