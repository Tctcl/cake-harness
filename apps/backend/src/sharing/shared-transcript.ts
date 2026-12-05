import type { ToolCallView } from '../agent.js'
import type { ArtifactKind } from '../artifacts/artifact-kind.js'
import type { SharedMessage } from './shared-message.js'

/**
 * One tool call a shared conversation may carry: the call's name, what it was given and what it answered.
 *
 * The call id, the duration and the full byte length stay where they are: a reader of a public page has no use for them,
 * and the entry id is what places the call under the message that made it.
 */
export interface SharedToolCall {
  /** The transcript entry whose message made the call, so a page can draw it under the answer that asked for it. */
  readonly entryId: number
  readonly name: string
  /** The arguments as JSON text, or `null` when only the result was logged. */
  readonly arguments: string | null
  readonly result: string | null
  readonly status: 'running' | 'ok' | 'error'
  /** True when the text above was cut at the transcript's own limit. */
  readonly truncated: boolean
}

/** One sub agent a shared conversation started, and the words of the transcript it left behind. */
export interface SharedSubagent {
  readonly name: string
  readonly status: 'running' | 'done' | 'failed'
  readonly messages: readonly SharedMessage[]
}

/** One file the conversation sent. Its bytes are fetched under the share token, and only when the scope includes it. */
export interface SharedArtifact {
  readonly id: string
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly kind: ArtifactKind
}

/**
 * The tool traffic, reduced to what a link may show. The text is whatever the transcript already held — a call and its
 * result are clipped at `TOOL_TEXT_LIMIT` before this point — and the fields a page cannot use are dropped rather than
 * published as nulls.
 */
export const sharedToolCalls = (calls: readonly ToolCallView[]): SharedToolCall[] =>
  calls.map((call) => ({
    entryId: call.entryId,
    name: call.name,
    arguments: call.arguments,
    result: call.result,
    status: call.status,
    truncated: call.truncated,
  }))
