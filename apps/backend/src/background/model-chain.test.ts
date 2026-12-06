import type { AssistantMessage } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'

import type { ModelCatalog } from '../agents/run-settings.js'
import type { BackgroundModelChain, BackgroundModels } from './model-chain.js'
import { completeWithBackgroundChain, isOutOfUsageFailure, validateBackgroundModel } from './model-chain.js'

const FIRST = { modelId: 'deepseek:model-one', thinkingLevel: 'low' } as const
const SECOND = { modelId: 'deepseek:model-two', thinkingLevel: 'high' } as const
const CHAIN: BackgroundModelChain = [FIRST, SECOND]

const answer = (stopReason: AssistantMessage['stopReason'] = 'stop', errorMessage?: string): AssistantMessage => ({
  role: 'assistant',
  content: stopReason === 'stop' ? [{ type: 'text', text: 'A short title' }] : [],
  api: 'openai-completions',
  provider: 'router',
  model: 'deepseek:model-one',
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason,
  ...(errorMessage === undefined ? {} : { errorMessage }),
  timestamp: 0,
})

/** The router is the provider every model of the merged list answers on, so a test names no account at all. */
const modelsWith = (complete: (modelKey: string, reasoning: string | undefined) => Promise<AssistantMessage>) => {
  const calls: { modelKey: string; reasoning: string | undefined; sessionId?: string | undefined }[] = []
  const models = {
    getModel: (provider: string, id: string) => (provider === 'router' ? { provider, id } : undefined),
    completeSimple: async (model: { id: string }, _context: unknown, options: { reasoning?: string; sessionId?: string }) => {
      calls.push({ modelKey: model.id, reasoning: options.reasoning, sessionId: options.sessionId })
      return complete(model.id, options.reasoning)
    },
  } as unknown as BackgroundModels

  return { models, calls }
}

const context = { messages: [{ role: 'user' as const, content: 'title this', timestamp: 0 }] }

const catalog = (keys: readonly string[]): ModelCatalog => ({
  models: new Map(
    keys.map((key) => [key, { key, name: key, active: true, accountCount: 1 }]),
  ),
})

describe('completeWithBackgroundChain', () => {
  it('uses the second entry after a 429 GoUsageLimitError from the first', async () => {
    const { models, calls } = modelsWith(async (modelKey) =>
      modelKey === FIRST.modelId
        ? answer('error', '429 {"error":{"type":"GoUsageLimitError","message":"usage limit reached"}}')
        : answer(),
    )

    await expect(completeWithBackgroundChain(models, CHAIN, context, 'cake-title-1')).resolves.toMatchObject({
      message: { stopReason: 'stop' },
      // The second entry answered, so the second entry is what the run is recorded as having used.
      modelId: SECOND.modelId,
    })
    // Every attempt carries the job's session: OpenCode refuses a request without `x-opencode-session`.
    expect(calls).toEqual([
      { modelKey: FIRST.modelId, reasoning: 'low', sessionId: 'cake-title-1' },
      { modelKey: SECOND.modelId, reasoning: 'high', sessionId: 'cake-title-1' },
    ])
  })

  it('does not fall back after an ordinary provider error', async () => {
    const { models, calls } = modelsWith(async () => answer('error', '502 upstream temporarily unavailable'))

    await expect(completeWithBackgroundChain(models, CHAIN, context, 'cake-title-1')).rejects.toThrow('502 upstream')
    expect(calls).toHaveLength(1)
  })

  it('falls back when the first model is rejected, but not when it is not installed', async () => {
    const { models, calls } = modelsWith(async (modelKey) => {
      if (modelKey === FIRST.modelId) throw new Error('401 invalid api key')
      return answer()
    })
    await expect(completeWithBackgroundChain(models, CHAIN, context, 'cake-title-1')).resolves.toMatchObject({
      message: { stopReason: 'stop' },
      modelId: SECOND.modelId,
    })
    expect(calls).toHaveLength(2)

    const missing = {
      getModel: (provider: string, id: string) => (provider === 'router' ? undefined : { provider, id }),
      completeSimple: async () => answer(),
    } as unknown as BackgroundModels
    await expect(completeWithBackgroundChain(missing, CHAIN, context, 'cake-title-1')).rejects.toThrow('not installed')
  })
})

describe('background model settings', () => {
  it('validates a background model against the one merged list', () => {
    const keys = catalog(['deepseek:model-one'])
    expect(() => validateBackgroundModel([FIRST], keys)).not.toThrow()
    // A model no account offers is not runnable, and one Cake does not know is refused by name.
    expect(() => validateBackgroundModel([SECOND], keys)).toThrow(/does not know/i)
    expect(() =>
      validateBackgroundModel([{ modelId: 'deepseek:unknown', thinkingLevel: 'low' }], keys),
    ).toThrow(/does not know/i)
  })

  it('recognizes only explicit quota and key-auth failures', () => {
    expect(isOutOfUsageFailure(new Error('429 Too Many Requests'))).toBe(true)
    expect(isOutOfUsageFailure(new Error('403 credential revoked'))).toBe(true)
    expect(isOutOfUsageFailure(new Error('429 upstream busy'))).toBe(false)
    expect(isOutOfUsageFailure(new Error('500 model failed'))).toBe(false)
  })
})
