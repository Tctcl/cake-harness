import { compose } from '../prompts/compose.js'
import { APP_SYSTEM_PROMPT_FRAGMENTS, SUBAGENT_SYSTEM_PROMPT_FRAGMENTS } from '../prompts/registry.js'

/**
 * The app-owned context every conversation receives before its agent-specific instructions. The words live in
 * `prompts/fragments/contract.ts`; this module is what names the order they are read in and what the settings row
 * defaults to.
 */
export const DEFAULT_SYSTEM_PROMPT = compose(APP_SYSTEM_PROMPT_FRAGMENTS).text

/** Sub agents answer another model, not a person: their final message is a compact result payload. */
export const DEFAULT_SUBAGENT_SYSTEM_PROMPT = compose(SUBAGENT_SYSTEM_PROMPT_FRAGMENTS).text

/**
 * The agent-specific addition to the durable system prompt: it follows Cake's base section, and unlike the agent's
 * instructions it is identity rather than a per-turn offer, so it stays in the system message.
 */
export const composeSystemAppend = (systemPromptAppend: string): string | undefined => {
  const text = systemPromptAppend.trim()

  return text === '' ? undefined : text
}
