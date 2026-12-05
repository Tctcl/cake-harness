/**
 * L3, memory: what the agent pinned for itself in an earlier turn. The text is the agent's, so this layer contributes
 * only the label that says whose it is and why it is repeated — a compaction can summarize away the turn that carried
 * the pin, and the label is what makes the repeat read as the same account rather than as new instructions.
 */
import { defineFragment } from '../fragment.js'
import type { PromptFragment } from '../fragment.js'

export const memoryPinned = defineFragment(
  'memory.pinned',
  'L3',
  `Pinned state (yours, from earlier turns):
{state}`,
)

export const memoryFragments: readonly PromptFragment[] = Object.freeze([memoryPinned])
