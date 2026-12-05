import type { ChatMessage, ToolCallView } from '../agent.js'
import type { ArtifactSummary } from '../artifacts/api.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import { sharedMessages } from './shared-message.js'
import type { SharedMessage } from './shared-message.js'
import { sharedToolCalls } from './shared-transcript.js'
import type { SharedArtifact, SharedSubagent, SharedToolCall } from './shared-transcript.js'

/**
 * Everything one conversation could show a link, already reduced to what a share may carry.
 *
 * The scope decides what of it leaves (`sharing/api.ts` does the filtering), so this is the whole picture read once: the
 * words, the tool traffic, the sub agents and the files.
 */
export interface ConversationShareSource {
  readonly messages: readonly SharedMessage[]
  readonly tools: readonly SharedToolCall[]
  readonly subagents: readonly SharedSubagent[]
  readonly artifacts: readonly SharedArtifact[]
  /** True when the conversation outgrew the transcript ceiling and its oldest lines were not read. */
  readonly truncated: boolean
}

export interface ConversationShareInputs {
  /** The transcript as the chat draws it, oldest line first. */
  readonly messages: readonly ChatMessage[]
  /** The tool traffic of the same window, in order of appearance. */
  readonly tools: readonly ToolCallView[]
  readonly truncated: boolean
  /** The sub agents this conversation started, oldest first. */
  readonly delegations: readonly DelegationRecord[]
  /** The files this conversation sent, oldest first. */
  readonly artifacts: readonly ArtifactSummary[]
  /**
   * One child's transcript, reduced the same way as the parent's. A child whose conversation is gone answers with nothing
   * instead of failing the page: the sub agent is still part of what the conversation did.
   */
  readonly childMessages: (delegation: DelegationRecord) => Promise<readonly SharedMessage[]>
}

const sharedArtifact = (artifact: ArtifactSummary): SharedArtifact => ({
  id: artifact.id,
  name: artifact.name,
  mimeType: artifact.mimeType,
  size: artifact.size,
  kind: artifact.kind,
})

/**
 * A conversation as one share source. The reduction happens here, before anything is serialised: thinking blocks stay
 * (the model's private reasoning), a child's tool traffic stays, and the bookkeeping lines drop out — the same rule for the
 * parent and for every sub agent.
 */
export const conversationShareSource = async (
  inputs: ConversationShareInputs,
): Promise<ConversationShareSource> => {
  const subagents: SharedSubagent[] = []
  for (const delegation of inputs.delegations) {
    subagents.push({
      name: delegation.subagentName,
      status: delegation.status,
      messages: await inputs.childMessages(delegation),
    })
  }

  return {
    messages: sharedMessages(inputs.messages),
    tools: sharedToolCalls(inputs.tools),
    subagents,
    artifacts: inputs.artifacts.map(sharedArtifact),
    truncated: inputs.truncated,
  }
}
