import { describe, expect, it } from 'vitest'

import type { AccountCatalog } from './model-list.js'
import { inferVendor, mergeModels, modelIndexOf, modelKeyOf, offeringOf, splitOffered } from './model-list.js'

const cost = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 }

const account = (
  id: string,
  provider: string,
  models: readonly { id: string; name?: string; contextWindow?: number; maxOutput?: number }[],
  extra: Partial<AccountCatalog> = {},
): AccountCatalog => ({
  id,
  label: `${provider} ${id}`,
  provider,
  billing: 'subscription',
  status: 'ok',
  createdAt: `2026-01-0${id.length % 9 + 1}T00:00:00.000Z`,
  models: models.map((model) => ({
    id: model.id,
    name: model.name ?? model.id,
    contextWindow: model.contextWindow ?? 100_000,
    maxOutput: model.maxOutput ?? 8_000,
    reasoning: true,
    cost,
  })),
  ...extra,
})

describe('identity', () => {
  it('derives a key from a vendor segment, or from the id’s own prefix', () => {
    expect(splitOffered('anthropic/claude-fable-5')).toEqual({ vendor: 'anthropic', slug: 'claude-fable-5' })
    expect(splitOffered('claude-fable-5')).toEqual({ vendor: null, slug: 'claude-fable-5' })
    expect(modelKeyOf('claude-fable-5')).toBe('anthropic:claude-fable-5')
    expect(modelKeyOf('deepseek-v4.1-flash')).toBe('deepseek:deepseek-v4.1-flash')
    expect(modelKeyOf('qwen3.7-plus')).toBe('alibaba:qwen3.7-plus')
    expect(modelKeyOf('something-new-1')).toBe('other:something-new-1')
    expect(inferVendor('gpt-6.1-sol')).toBe('openai')
  })

  it('merges the same model offered by five providers into one row with five offerings', () => {
    const models = mergeModels(
      [
        account('a1', 'anthropic', [{ id: 'claude-fable-5' }]),
        account('a2', 'cloudflare-ai-gateway', [{ id: 'claude-fable-5' }]),
        account('a3', 'github-copilot', [{ id: 'claude-fable-5' }]),
        account('a4', 'opencode-go', [{ id: 'claude-fable-5' }]),
        account('a5', 'radius', [{ id: 'claude-fable-5' }]),
      ],
      new Map(),
    )

    expect(models).toHaveLength(1)
    expect(models[0]?.key).toBe('anthropic:claude-fable-5')
    expect(models[0]?.offerings.map((offering) => offering.accountId)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5'])
  })

  it('joins ids that differ only in punctuation', () => {
    const models = mergeModels(
      [
        account('a1', 'github-copilot', [{ id: 'claude-fable-5.1' }]),
        account('a2', 'anthropic', [{ id: 'claude-fable-5-1' }]),
      ],
      new Map(),
    )

    expect(models).toHaveLength(1)
    expect(models[0]?.offerings).toHaveLength(2)
  })

  it('strips an aggregator’s vendor segment so openrouter’s copy joins the vendor’s own row', () => {
    const models = mergeModels(
      [
        account('a1', 'anthropic', [{ id: 'claude-fable-5' }]),
        account('a2', 'openrouter', [{ id: 'anthropic/claude-fable-5' }]),
      ],
      new Map(),
    )

    expect(models).toHaveLength(1)
    expect(models[0]?.key).toBe('anthropic:claude-fable-5')
    expect(models[0]?.offerings.map((offering) => offering.provider)).toEqual(['anthropic', 'openrouter'])
  })

  it('keeps two vendors that each declare the same slug apart', () => {
    const models = mergeModels(
      [
        account('a1', 'vendor-one', [{ id: 'vendor-one/shared-model' }]),
        account('a2', 'vendor-two', [{ id: 'vendor-two/shared-model' }]),
      ],
      new Map(),
    )

    expect(models.map((model) => model.key).sort()).toEqual(['vendor-one:shared-model', 'vendor-two:shared-model'])
  })

  it('never merges two different slugs', () => {
    const models = mergeModels(
      [
        account('a1', 'anthropic', [{ id: 'claude-fable-5' }, { id: 'claude-fable-6' }]),
      ],
      new Map(),
    )

    expect(models).toHaveLength(2)
  })

  it('takes the widest context and output, and keeps each account’s own price', () => {
    const cheap = account('a1', 'anthropic', [{ id: 'claude-fable-5', contextWindow: 200_000, maxOutput: 8_000 }])
    const dear = account('a2', 'openrouter', [
      { id: 'claude-fable-5', contextWindow: 1_000_000, maxOutput: 64_000 },
    ])
    const [model] = mergeModels(
      [
        cheap,
        {
          ...dear,
          models: dear.models.map((entry) => ({ ...entry, cost: { input: 9, output: 9, cacheRead: 9, cacheWrite: 9 } })),
        },
      ],
      new Map(),
    )

    expect(model?.contextWindow).toBe(1_000_000)
    expect(model?.maxOutput).toBe(64_000)
    // Two offerings, one price block each: prices are never merged into the row.
    expect(model?.offerings.map((offering) => offering.cost.input)).toEqual([1, 9])
  })

  it('offers nothing from an account that needs re-authorising', () => {
    const models = mergeModels(
      [account('a1', 'anthropic', [{ id: 'claude-fable-5' }], { status: 'needs-reauth' })],
      new Map(),
    )

    expect(models).toEqual([])
  })

  it('sorts by name case-insensitively, ties by key', () => {
    const models = mergeModels(
      [
        account('a1', 'anthropic', [
          { id: 'claude-fable-5', name: 'zeta' },
          { id: 'claude-fable-6', name: 'Alpha' },
        ]),
        account('a2', 'deepseek', [{ id: 'deepseek-v4-pro', name: 'alpha' }]),
      ],
      new Map(),
    )

    expect(models.map((model) => model.name)).toEqual(['Alpha', 'alpha', 'zeta'])
  })
})

describe('activation', () => {
  it('is active without a stored row, and follows the stored one', () => {
    const models = mergeModels([account('a1', 'anthropic', [{ id: 'claude-fable-5' }])], new Map())
    expect(models[0]?.active).toBe(true)

    const off = mergeModels(
      [account('a1', 'anthropic', [{ id: 'claude-fable-5' }])],
      new Map([['anthropic:claude-fable-5', false]]),
    )
    expect(off[0]?.active).toBe(false)
  })
})

describe('lookup', () => {
  it('answers a row by key and one offering by account, and nothing else', () => {
    const models = mergeModels([account('a1', 'anthropic', [{ id: 'claude-fable-5' }])], new Map())
    const index = modelIndexOf(models)
    const model = index.get('anthropic:claude-fable-5')
    expect(model).toBeDefined()
    if (model === undefined) return

    expect(offeringOf(model, 'a1')?.provider).toBe('anthropic')
    expect(offeringOf(model, 'somebody-else')).toBeUndefined()
  })
})
