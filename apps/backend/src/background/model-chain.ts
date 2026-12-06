import type { AssistantMessage, Context } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai/models'

import { THINKING_LEVELS } from '../agents/agent-repository.js'
import type { ThinkingLevel } from '../agents/agent-repository.js'
import { ROUTER_PROVIDER, validateRunSettings } from '../agents/run-settings.js'
import type { ModelCatalog } from '../agents/run-settings.js'

/** One background job's model choice. Unlike a run, it may move down this list when a model is out of usage. */
export interface BackgroundModelEntry {
  readonly modelId: string
  readonly thinkingLevel: ThinkingLevel
}

export type BackgroundModelChain = readonly BackgroundModelEntry[]

export type BackgroundModels = Pick<Models, 'getModel' | 'completeSimple'>

/** Validate global background choices against the one merged list: a background job answers for the whole install. */
export const validateBackgroundModel = (chain: BackgroundModelChain, catalog: ModelCatalog): void => {
  for (const entry of chain) validateRunSettings(entry, catalog)
}

/** A hand-edited or old settings value fails closed: background work is opt-in, never borrowed from an agent's key. */
export const backgroundModelOr = (value: unknown, fallback: BackgroundModelChain): BackgroundModelChain => {
  if (!Array.isArray(value)) return fallback

  const entries: BackgroundModelEntry[] = []
  for (const candidate of value) {
    if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return fallback
    if (!('modelId' in candidate) || typeof candidate.modelId !== 'string') return fallback
    if (!('thinkingLevel' in candidate) || typeof candidate.thinkingLevel !== 'string') return fallback
    const thinkingLevel = THINKING_LEVELS.find((level) => level === candidate.thinkingLevel)
    if (thinkingLevel === undefined) return fallback
    entries.push({ modelId: candidate.modelId, thinkingLevel })
  }

  return entries
}

const failureText = (failure: unknown): string => {
  if (failure instanceof Error) return failure.message
  if (typeof failure === 'object' && failure !== null && 'errorMessage' in failure) {
    return typeof failure.errorMessage === 'string' ? failure.errorMessage : ''
  }

  return typeof failure === 'string' ? failure : ''
}

/**
 * True only when this key cannot spend more (or is no longer accepted). Network failures, model errors and ordinary
 * provider 5xx responses must not make a background job spend the next key.
 */
export const isOutOfUsageFailure = (failure: unknown): boolean => {
  const text = failureText(failure)
  if (/GoUsageLimitError/i.test(text)) return true

  const status = (code: number): boolean => new RegExp(`(?:^|\\D)${code}(?:\\D|$)`).test(text)
  if (status(429) && /(?:usage|quota|rate.?limit|too many requests)/i.test(text)) return true
  if ((status(401) || status(403)) && /(?:auth|key|credential|token|unauthori[sz]ed|forbidden|permission)/i.test(text)) {
    return true
  }

  return /(?:provider is not configured|authentication failed|invalid (?:api.?key|credential|token)|(?:api.?key|credential|token) (?:is )?(?:invalid|expired|revoked))/i.test(text)
}

/** One model's answer, and which entry of the chain paid for it: a fallback is not the model the setting names first. */
export interface BackgroundCompletion {
  readonly message: AssistantMessage
  readonly modelId: string
}

/**
 * Make one non-durable completion. The next entry is attempted only after an explicit quota/auth failure; an ordinary
 * error is thrown on the spot, and a chain whose keys are all exhausted throws the last of those failures.
 */
export const completeWithBackgroundChain = async (
  models: BackgroundModels,
  chain: BackgroundModelChain,
  context: Context,
  /**
   * The job's own session: a provider that routes per conversation (OpenCode answers 400 `MissingSessionID` without
   * `x-opencode-session`) gets one stable id per job subject, and pi-ai adds the header from it.
   */
  sessionId: string,
): Promise<BackgroundCompletion> => {
  if (chain.length === 0) throw new Error('the background model chain is empty')

  let exhausted: unknown
  for (const entry of chain) {
    try {
      // A background job names a model of the merged list: which account pays is the router's decision, not the setting's.
      const model = models.getModel(ROUTER_PROVIDER, entry.modelId)
      if (model === undefined) throw new Error(`Background model is not installed: ${entry.modelId}`)
      const options = entry.thinkingLevel === 'off' ? { sessionId } : { sessionId, reasoning: entry.thinkingLevel }
      const result = await models.completeSimple(model, context, options)
      if (result.stopReason === 'error') throw new Error(result.errorMessage ?? 'Background model failed')

      return { message: result, modelId: entry.modelId }
    } catch (failure) {
      if (!isOutOfUsageFailure(failure)) throw failure
      exhausted = failure
    }
  }

  throw exhausted
}
