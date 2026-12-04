import type { AccountBilling, ModelCost } from './accounts.js'

/** How a model's price is known: exact means the provider's own list price for that account, estimated is a stand-in. */
export type CostClass = 'exact' | 'estimated'

/**
 * How a price is known, per account. Exact means the number is the one the provider's own price list states for that
 * account — a metered key, and OpenCode Go, whose allowance is expressed in those prices. Everything else is a subscription
 * that does not bill per token, so the figure is the equivalent API price of the same model and the UI labels it.
 */
export const costClassOf = (billing: AccountBilling, provider: string): CostClass =>
  billing === 'metered' || provider === 'opencode-go' ? 'exact' : 'estimated'

/** One row of the Go price list: USD per million tokens, cache columns as the plan publishes them. */
export interface GoPrice extends ModelCost {
  readonly model: string
  readonly name: string
}

/**
 * OpenCode Go's published prices, the one table Cake keeps by hand. It is regenerated from the installed catalog by
 * `prices.test.ts`, which fails the moment pi-ai's numbers and these disagree: a price that drifts silently would make
 * every "exact" figure in the ledger a lie.
 *
 * Numbers: Console price list, <https://opencode.ai/console/models>; plan shape,
 * <https://opencode.ai/docs/console/go/>.
 */
export const OPENCODE_GO_PRICES: readonly GoPrice[] = [
  { model: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  { model: 'qwen3.7-plus', name: 'Qwen3.7 Plus', input: 0.4, output: 1.6, cacheRead: 0.04, cacheWrite: 0.5 },
  {
    model: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash 1017',
    input: 0.15,
    output: 0.6,
    cacheRead: 0.003,
    cacheWrite: 0,
  },
  { model: 'glm-5.3', name: 'GLM-5.3', input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
]

/** The published price of one Go model, or `undefined` when the table does not know it. */
export const goPriceOf = (modelId: string): GoPrice | undefined =>
  OPENCODE_GO_PRICES.find((entry) => entry.model === modelId)
