/**
 * Every prompt string Cake composes at runtime, keyed by id. The registry is the one place to look for text and the one
 * place to add it: a module that renders a prompt asks for a fragment instead of holding a sentence of its own, so the
 * length of the prompt is a query rather than an anecdote (`docs/prompts.md`).
 *
 * What is deliberately not here: agent instructions, which are rows the owner edits (`agents/defaults.ts`,
 * `agents/global-defaults.ts`), tool descriptions (a tool's schema is its description), and the frozen per-conversation
 * text (`agents/prompt-snapshot.ts`), which stores whatever this registry produced.
 */
import { appContractFragments, contractFragments, subagentContractFragments } from './fragments/contract.js'
import { memoryFragments } from './fragments/memory.js'
import { offerFragments } from './fragments/offer.js'
import type { PromptFragment } from './fragment.js'

/** Every shipped fragment, in layer order. Frozen: a renderer must never be able to edit the text it renders. */
export const REGISTRY: readonly PromptFragment[] = Object.freeze([
  ...contractFragments,
  ...memoryFragments,
  ...offerFragments,
])

const byId = new Map(REGISTRY.map((fragment) => [fragment.id, fragment]))
// Two fragments with one id would make the second unreachable and a measurement wrong, so it fails at import.
if (byId.size !== REGISTRY.length) throw new Error('two prompt fragments share an id')

/** One fragment by id. Throws on an id that does not exist, so a typo fails at the module that asked rather than renders. */
export const fragment = (id: string): PromptFragment => {
  const found = byId.get(id)
  if (found === undefined) throw new Error(`no prompt fragment is registered as ${id}`)

  return found
}

/** The app-wide system prompt: the contract every conversation receives before its agent's own append. */
export const APP_SYSTEM_PROMPT_FRAGMENTS: readonly PromptFragment[] = appContractFragments

/** The sub agent system prompt: a child answers a model, so it carries its own contract and not the app's. */
export const SUBAGENT_SYSTEM_PROMPT_FRAGMENTS: readonly PromptFragment[] = subagentContractFragments
