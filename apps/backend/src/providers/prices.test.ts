import { describe, expect, it } from 'vitest'

import { catalogModelsOf } from './catalog.js'
import { costClassOf, goPriceOf, OPENCODE_GO_PRICES } from './prices.js'

describe('the OpenCode Go price table', () => {
  // The table is hand-kept and the catalog is installed, so this is the one test that fails when a pi-ai bump changes a Go
  // price: every "exact" figure in the ledger is computed from these numbers, and a silent drift makes them estimates.
  it('agrees with the installed catalog, to the cent', () => {
    const catalog = new Map(catalogModelsOf('opencode-go').map((model) => [model.id, model]))
    expect(OPENCODE_GO_PRICES.length).toBeGreaterThan(0)

    for (const price of OPENCODE_GO_PRICES) {
      const model = catalog.get(price.model)
      expect(model, `${price.model} is in the installed catalog`).toBeDefined()
      if (model === undefined) continue

      expect(model.name).toBe(price.name)
      expect(model.inputUsdPerMillion).toBe(price.input)
      expect(model.outputUsdPerMillion).toBe(price.output)
    }
  })

  it('names a model the catalog serves', () => {
    expect(goPriceOf('deepseek-v4.1-flash')?.input).toBe(0.15)
    expect(goPriceOf('not-a-model')).toBeUndefined()
  })
})

describe('costClassOf', () => {
  it('is exact for a metered key and for OpenCode Go, and estimated for every other subscription', () => {
    expect(costClassOf('metered', 'anthropic')).toBe('exact')
    expect(costClassOf('subscription', 'opencode-go')).toBe('exact')
    // A ChatGPT or Claude Max plan does not bill per token, so its figure is the equivalent API price.
    expect(costClassOf('subscription', 'openai')).toBe('estimated')
    expect(costClassOf('personal', 'github')).toBe('estimated')
  })
})
