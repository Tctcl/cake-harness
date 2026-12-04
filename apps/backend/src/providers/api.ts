import type { Logger } from '../logger.js'
import { AppError } from '../errors.js'
import type { AccountPatch, AccountRepository, AccountStatus, ModelCost, ProviderAccount } from './accounts.js'
import { cachedCatalogOf } from './accounts.js'
import type { ProviderDescriptor } from './catalog.js'
import { providerCatalog, providerConfigOf, providerDescriptor } from './catalog.js'
import { offeringOf } from './model-list.js'
import type { OAuthFlowView, OAuthService } from './oauth.js'
import { oauthProviders } from './oauth.js'
import type { ProviderRouter } from './router-models.js'
import type { QuotaView, RoutingRepository } from './routing-repository.js'
import type { RouteStrategy } from './routing.js'
import { checkProviderKey, keyProblem } from './provider-client.js'

/** How a model's price is known: a metered key and OpenCode Go are exact, every other subscription is an estimate. */
export type CostClass = 'exact' | 'estimated'

/** One account as a page shows it. The secret is never part of this shape. */
export interface AccountView {
  readonly id: string
  readonly provider: string
  readonly providerName: string
  readonly label: string
  readonly authMethod: 'api-key' | 'oauth' | 'token'
  readonly billing: 'metered' | 'subscription' | 'personal'
  readonly status: AccountStatus
  readonly statusReason: string | null
  readonly config: Readonly<Record<string, string>>
  readonly expiresAt: string | null
  readonly createdAt: string
  readonly modelCount: number
  readonly costClass: CostClass
  /** The account's own window, when its provider reports one; `null` when it reports nothing at all. */
  readonly quota: QuotaView | null
}

/** One account's claim on a model, as the model list shows it. */
export interface OfferingView {
  readonly accountId: string
  readonly label: string
  readonly provider: string
  readonly billing: 'metered' | 'subscription' | 'personal'
  readonly costClass: CostClass
  readonly cost: ModelCost
}

/** One row of the merged list, with the route it currently takes. */
export interface ModelView {
  readonly key: string
  readonly name: string
  readonly vendor: string
  readonly active: boolean
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  readonly costClass: CostClass
  readonly offerings: readonly OfferingView[]
  readonly route: { readonly tiers: readonly RouteTierView[]; readonly isDefault: boolean }
}

export interface RouteTierView {
  readonly strategy: RouteStrategy
  readonly accounts: readonly { readonly accountId: string; readonly label: string }[]
}

/** A route as a page writes it: the whole thing, because the sheet saves everything it shows. */
export interface RouteInput {
  readonly tiers: readonly { readonly strategy: RouteStrategy; readonly accountIds: readonly string[] }[]
}

/** A key someone pasted, with the fields its provider asked for. */
export interface NewKeyInput {
  readonly provider: string
  readonly label: string
  readonly key: string
  readonly config: Readonly<Record<string, string>>
}

/** What one provider can be signed into, and how. */
export interface ProviderLoginView {
  readonly provider: string
  readonly shape: 'paste' | 'device'
}

export interface ProviderApiOptions {
  readonly ownerId: string
  readonly accounts: AccountRepository
  readonly routing: RoutingRepository
  readonly router: ProviderRouter
  readonly oauth: OAuthService
  readonly log: Logger
  readonly checkKey?: typeof checkProviderKey
}

/**
 * How a price is known, per account. Exact means the number is the one the provider's own price list states for that
 * account — a metered key, and OpenCode Go, whose allowance is expressed in those prices. Everything else is a
 * subscription that does not bill per token, so the figure is the equivalent API price and the UI labels it.
 */
export const costClassOf = (billing: ProviderAccount['billing'], provider: string): CostClass =>
  billing === 'metered' || provider === 'opencode-go' ? 'exact' : 'estimated'

/** The cost class of a model: exact only when every account that offers it is exact. */
const modelCostClass = (offerings: readonly OfferingView[]): CostClass =>
  offerings.every((offering) => offering.costClass === 'exact') ? 'exact' : 'estimated'

/**
 * The Providers surface: accounts, the one merged model list, the routes between them, and the sign-ins that create an
 * account. The owner is bound here, so a request cannot name somebody else's account.
 */
export interface ProviderApi {
  catalog(): readonly ProviderDescriptor[]
  loginMethods(): readonly ProviderLoginView[]
  accounts(): Promise<readonly AccountView[]>
  models(): Promise<readonly ModelView[]>
  quota(): Promise<readonly QuotaView[]>
  addKey(input: NewKeyInput): Promise<AccountView>
  updateAccount(id: string, patch: { readonly label?: string }): Promise<AccountView>
  removeAccount(id: string): Promise<void>
  beginLogin(input: { readonly provider: string; readonly label?: string }): Promise<OAuthFlowView>
  pollLogin(id: string, label?: string): Promise<OAuthFlowView>
  finishLogin(id: string, code: string, label?: string): Promise<OAuthFlowView>
  cancelLogin(id: string): Promise<void>
  setActive(key: string, active: boolean): Promise<void>
  setRoute(key: string, route: RouteInput): Promise<void>
  resetRoute(key: string): Promise<void>
  refresh(): Promise<void>
}

const unknownAccount = (): AppError =>
  new AppError('that account does not exist', { statusCode: 404, code: 'PROVIDER_ACCOUNT_NOT_FOUND' })

export const createProviderApi = (options: ProviderApiOptions): ProviderApi => {
  const { ownerId, accounts, routing, router, oauth } = options
  const checkKey = options.checkKey ?? checkProviderKey

  const view = async (account: ProviderAccount, quota: readonly QuotaView[]): Promise<AccountView> => {
    const descriptor = providerDescriptor(account.provider)

    return {
      id: account.id,
      provider: account.provider,
      providerName: descriptor?.name ?? account.provider,
      label: account.label,
      authMethod: account.authMethod,
      billing: account.billing,
      status: account.status,
      statusReason: account.statusReason,
      config: account.config,
      expiresAt: account.expiresAt,
      createdAt: account.createdAt,
      modelCount: account.models.length,
      costClass: costClassOf(account.billing, account.provider),
      quota: quota.find((entry) => entry.accountId === account.id && entry.modelKey === '') ?? null,
    }
  }

  const modelViews = async (): Promise<readonly ModelView[]> => {
    const routes = await routing.routes()

    return router.list().map((model): ModelView => {
      const offerings: OfferingView[] = model.offerings.map((offering) => ({
        accountId: offering.accountId,
        label: offering.label,
        provider: offering.provider,
        billing: offering.billing,
        costClass: costClassOf(offering.billing, offering.provider),
        cost: offering.cost,
      }))
      const stored = routes.get(model.key)
      const tiers: RouteTierView[] =
        stored === undefined
          ? [
              {
                strategy: 'failover',
                accounts: offerings.map((offering) => ({ accountId: offering.accountId, label: offering.label })),
              },
            ]
          : stored.tiers.map((tier) => ({
              strategy: tier.strategy,
              accounts: tier.accountIds.flatMap((accountId) => {
                const offering = offerings.find((candidate) => candidate.accountId === accountId)

                return offering === undefined ? [] : [{ accountId, label: offering.label }]
              }),
            }))

      return {
        key: model.key,
        name: model.name,
        vendor: model.vendor,
        active: model.active,
        contextWindow: model.contextWindow,
        maxOutput: model.maxOutput,
        costClass: modelCostClass(offerings),
        offerings,
        route: { tiers, isDefault: stored === undefined },
      }
    })
  }

  const afterChange = async (): Promise<void> => {
    await router.refreshCatalog()
  }

  return {
    catalog: () => providerCatalog(),

    loginMethods: () => oauthProviders(),

    accounts: async () => {
      const [all, quota] = await Promise.all([accounts.list(ownerId), routing.quotaView()])

      return Promise.all(all.map((account) => view(account, quota)))
    },

    models: modelViews,

    quota: () => routing.quotaView(),

    /**
     * A key is proven against its provider before it is stored, exactly as it was on the credentials page: a mistyped key
     * is refused where it was typed, and a stored account is one the runtime can spend.
     */
    async addKey(input) {
      const descriptor = providerDescriptor(input.provider)
      if (descriptor === undefined) {
        throw new AppError(`${input.provider} is not a provider Cake knows.`, {
          statusCode: 400,
          code: 'PROVIDER_UNKNOWN',
        })
      }
      const config = providerConfigOf(descriptor, input.config)

      const check = await checkKey({ descriptor, config, key: input.key })
      if (!check.ok) throw keyProblem(check)

      const account = await accounts.create(ownerId, {
        provider: descriptor.id,
        label: input.label.trim() === '' ? descriptor.name : input.label.trim(),
        authMethod: 'api-key',
        billing: descriptor.billing,
        config,
        secret: input.key,
        models: cachedCatalogOf(descriptor.id, config),
      })
      await afterChange()

      return view(account, await routing.quotaView())
    },

    async updateAccount(id, patch) {
      const updated = await accounts.update(ownerId, id, patch as AccountPatch)
      if (updated === undefined) throw unknownAccount()
      await afterChange()

      return view(updated, await routing.quotaView())
    },

    async removeAccount(id) {
      if (!(await accounts.remove(ownerId, id))) throw unknownAccount()
      await afterChange()
    },

    async beginLogin(input) {
      const flow = await oauth.begin(input.provider, input.label)
      options.log.warn({ provider: input.provider, flow: flow.id }, 'a provider sign-in was started')

      return flow
    },

    pollLogin: (id, label) => oauth.poll(id, label),

    finishLogin: (id, code, label) => oauth.finish(id, code, label),

    cancelLogin: (id) => oauth.cancel(id),

    async setActive(key, active) {
      if (!router.list().some((model) => model.key === key)) {
        throw new AppError(`Cake does not know the model “${key}”.`, { statusCode: 404, code: 'MODEL_UNKNOWN' })
      }
      await routing.setActive(key, active)
      await afterChange()
    },

    /**
     * Writes the sheet's whole route. `single` has exactly one account and an account appears in at most one tier, because
     * the two rules the sheet enforces are the two the database would otherwise accept silently.
     */
    async setRoute(key, route) {
      const model = router.list().find((candidate) => candidate.key === key)
      if (model === undefined) {
        throw new AppError(`Cake does not know the model “${key}”.`, { statusCode: 404, code: 'MODEL_UNKNOWN' })
      }
      if (route.tiers.length === 0) {
        throw new AppError('a route needs at least one tier', { statusCode: 400, code: 'ROUTE_EMPTY' })
      }

      const seen = new Set<string>()
      for (const tier of route.tiers) {
        if (tier.accountIds.length === 0) {
          throw new AppError('every tier needs at least one account', { statusCode: 400, code: 'ROUTE_TIER_EMPTY' })
        }
        if (tier.strategy === 'single' && tier.accountIds.length !== 1) {
          throw new AppError('a single tier has exactly one account', { statusCode: 400, code: 'ROUTE_SINGLE_INVALID' })
        }
        for (const accountId of tier.accountIds) {
          if (offeringOf(model, accountId) === undefined) {
            throw new AppError('that account does not offer this model', {
              statusCode: 400,
              code: 'ROUTE_ACCOUNT_NOT_OFFERING',
            })
          }
          if (seen.has(accountId)) {
            throw new AppError('an account may appear in at most one tier', {
              statusCode: 400,
              code: 'ROUTE_ACCOUNT_REPEATED',
            })
          }
          seen.add(accountId)
        }
      }

      await routing.replaceRoute({ modelKey: key, tiers: route.tiers.map((tier) => ({ ...tier })) })
    },

    async resetRoute(key) {
      await routing.deleteRoute(key)
    },

    async refresh() {
      await afterChange()
    },
  }
}
