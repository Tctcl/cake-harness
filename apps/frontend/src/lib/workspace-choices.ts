import type { ProviderModel } from './provider-api.ts'

/** The models an agent may pick, shared by agent defaults and per-conversation overrides. */
export interface Choices {
  readonly models: readonly ProviderModel[]
}

/**
 * What is on offer: the one merged list, minus the models the user deactivated. Nothing narrows it per workspace — every
 * connected account is usable everywhere, and which of them pays is the route's business.
 */
export const choicesOf = (models: readonly ProviderModel[]): Choices => ({
  models: models.filter((model) => model.active),
})
