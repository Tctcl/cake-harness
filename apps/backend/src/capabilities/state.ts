import { defineExtension, defineTool } from '@earendil-works/pi-durable'

import { STATE_LIMIT } from '../threads/conversation-state.js'
import type { ConversationStateRepository } from '../threads/conversation-state.js'

const stateParameters = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      maxLength: STATE_LIMIT,
      description: 'The whole block, as Markdown. An empty string forgets it. Replaces what was pinned before.',
    },
  },
  required: ['text'],
  additionalProperties: false,
} as const

export interface StateExtensionOptions {
  readonly states: Pick<ConversationStateRepository, 'write'>
}

/**
 * The conversation's pinned block, written by the agent and re-stated in every reminder. A long session loses its middle
 * to compaction, and the expensive loss is the negative knowledge: which approach already failed, which reading of a
 * footprint was wrong. This is a few hundred tokens the agent controls, so that knowledge survives.
 */
export const createStateExtension = (options: StateExtensionOptions) =>
  defineExtension({
    name: 'state',
    tools: [
      defineTool({
        name: 'state',
        description: 'Pin a short block of decisions, open questions and dead ends for this conversation. It is shown'
          + ' again in every turn, including after a compaction, so it survives a context that gets summarized. Replaces'
          + ' the whole block; an empty string clears it.',
        parameters: stateParameters,
        async execute(args, api) {
          const text = (args as { readonly text: string }).text.trim()
          // The id is already the branded number durable hands this tool; re-parsing it would only turn a bad value into
          // a Postgres error the model reads as a tool failure with no hint.
          await options.states.write(api.conversationId, text)

          return {
            output: [{
              type: 'text' as const,
              text: text === ''
                ? 'The pinned state is cleared.'
                : `The pinned state is now ${String(text.length)} characters; it follows this conversation from the next turn on.`,
            }],
          }
        },
      }),
    ],
  })
