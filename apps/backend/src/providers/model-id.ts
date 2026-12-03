/**
 * A model id on the wire is provider-qualified: `opencode-go/deepseek-v4.1-flash`,
 * `openrouter/anthropic/claude-sonnet-4`. Model ids are only unique within one provider — two providers may both serve
 * `anthropic/claude-sonnet-4` — so a workspace's allowed list, an agent's `model_id` and a conversation's override all
 * carry the provider. Provider ids are kebab-case and contain no `/`, so the first `/` is the boundary.
 */

/** The two halves of a qualified model id. */
export interface ProviderModelRef {
  readonly provider: string
  /** The id within the provider, exactly as the provider's own catalog names it. */
  readonly modelId: string
}

const SEPARATOR = '/'

/** `openrouter/anthropic/claude-sonnet-4` from `openrouter` and `anthropic/claude-sonnet-4`. */
export const qualifyModel = (provider: string, modelId: string): string => `${provider}${SEPARATOR}${modelId}`

/** `undefined` when the id names no provider, which only an id written before qualification could do. */
export const splitModel = (qualified: string): ProviderModelRef | undefined => {
  const at = qualified.indexOf(SEPARATOR)
  if (at <= 0 || at === qualified.length - 1) return undefined

  return { provider: qualified.slice(0, at), modelId: qualified.slice(at + 1) }
}
