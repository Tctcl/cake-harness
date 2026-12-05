/**
 * Provider accounts, the one merged model list, and the routes between them. An account is the install's, not a
 * workspace's: it is connected once in Settings → Providers and every agent may spend it, because which account pays for a
 * call is a property of the model, not of the workspace.
 */

import { request } from './http.ts'

/** One non-secret setting a provider account may carry beside its key. */
export interface ProviderConfigField {
  readonly name: string
  readonly label: string
  readonly required: boolean
  readonly help: string
  readonly placeholder?: string
}

/** What pi-ai offers for one provider, and what Cake can do with it today. */
export interface ProviderDescriptor {
  readonly id: string
  readonly name: string
  readonly login:
    | { readonly kind: 'api-key'; readonly keyLabel: string }
    | { readonly kind: 'unsupported'; readonly reason: string }
  /** The OAuth sign-in pi-ai declares, with the reason it is not offered when Cake cannot start it. */
  readonly oauth: { readonly name: string; readonly subscription: boolean; readonly reason: string } | null
  readonly billing: 'metered' | 'subscription'
  readonly fields: readonly ProviderConfigField[]
  readonly modelCount: number
}

/** Which shape a provider's sign-in is: a code pasted back, or one shown for the provider to poll. */
export interface ProviderLoginMethod {
  readonly provider: string
  readonly shape: 'paste' | 'device'
}

export type AccountStatus = 'ok' | 'unverified' | 'needs-reauth'
export type AccountBilling = 'metered' | 'subscription' | 'personal'
/** `exact` is the provider's own list price for that account; `estimated` is the equivalent price of a subscription. */
export type CostClass = 'exact' | 'estimated'

/** One allowance observation: a plan's window, the account's own or one the provider meters per model. */
export interface AccountQuota {
  readonly accountId: string
  readonly modelKey: string
  readonly state: 'ok' | 'exhausted' | 'unknown'
  readonly window: string | null
  readonly resetsAt: string | null
  readonly source: 'meter' | 'header' | 'error' | 'manual'
  readonly detail: string | null
}

/** One connected account. The secret is never part of this shape. */
export interface ProviderAccount {
  readonly id: string
  readonly provider: string
  readonly providerName: string
  readonly label: string
  readonly authMethod: 'api-key' | 'oauth' | 'token'
  readonly billing: AccountBilling
  readonly status: AccountStatus
  readonly statusReason: string | null
  readonly config: Readonly<Record<string, string>>
  readonly expiresAt: string | null
  readonly createdAt: string
  readonly modelCount: number
  readonly costClass: CostClass
  readonly quota: AccountQuota | null
}

/** One account's claim on a model: which account serves it, and at what price. */
export interface ModelOffering {
  readonly accountId: string
  readonly label: string
  readonly provider: string
  readonly billing: AccountBilling
  readonly costClass: CostClass
  readonly cost: { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number }
}

export type RouteStrategy = 'single' | 'failover' | 'round-robin'

export interface RouteTier {
  readonly strategy: RouteStrategy
  readonly accounts: readonly { readonly accountId: string; readonly label: string }[]
}

/** One row of the merged list. `key` (`vendor:slug`) is what an agent names, and what a route and the ledger use. */
export interface ProviderModel {
  readonly key: string
  readonly id: string
  readonly name: string
  readonly vendor: string
  readonly active: boolean
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  readonly costClass: CostClass
  readonly offerings: readonly ModelOffering[]
  readonly route: { readonly tiers: readonly RouteTier[]; readonly isDefault: boolean }
}

/** A login in progress, with the URL to open and, for a device flow, the code to enter there. */
export interface OAuthFlow {
  readonly id: string
  readonly provider: string
  readonly kind: 'paste' | 'device'
  readonly status: 'pending' | 'complete' | 'failed'
  readonly url: string
  readonly userCode: string | null
  readonly verificationUri: string | null
  readonly expiresAt: string
  readonly detail: string | null
  readonly accountId: string | null
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** The wire shape: a model's key is its id on the wire, so every picker keeps naming one thing. */
interface ModelWire extends Omit<ProviderModel, 'id'> {}

const withId = (model: ModelWire): ProviderModel => ({ ...model, id: model.key })

/** Every provider the installed pi-ai knows, unsupported ones included so a page can say why. */
export const listProviders = async (): Promise<ProviderDescriptor[]> =>
  (await request<{ providers: ProviderDescriptor[] }>('/providers')).providers

/** The providers Cake can start a sign-in for, and which shape each one is. */
export const listLoginMethods = async (): Promise<ProviderLoginMethod[]> =>
  (await request<{ methods: ProviderLoginMethod[] }>('/providers/logins')).methods

export const listAccounts = async (): Promise<ProviderAccount[]> =>
  (await request<{ accounts: ProviderAccount[] }>('/provider-accounts')).accounts

/**
 * What one account was charged this month. `estimatedCostUsd` is how much of `costUsd` is the equivalent price of a
 * subscription rather than a bill, so the two never have to be added up by a reader.
 */
export interface AccountSpend {
  readonly accountId: string
  readonly provider: string
  readonly label: string
  readonly calls: number
  readonly costUsd: number
  readonly estimatedCostUsd: number
  readonly pricedCalls: number
}

/** This month's spend per account, as the ledger attributes it. */
export const listAccountSpend = async (): Promise<AccountSpend[]> =>
  (await request<{ accounts: AccountSpend[] }>('/provider-accounts/spend')).accounts

/** Every model of the one merged list, sorted by name, each with the accounts that offer it. */
export const listProviderModels = async (): Promise<ProviderModel[]> =>
  (await request<{ models: ModelWire[] }>('/models')).models.map(withId)

/** Re-reads every account's catalog, so a price or a model change lands without a restart. */
export const refreshProviderModels = async (): Promise<void> =>
  await request<void>('/models/refresh', { method: 'POST' })

export const addProviderKey = async (input: {
  readonly provider: string
  readonly label: string
  readonly key: string
  readonly config: Readonly<Record<string, string>>
}): Promise<ProviderAccount> => await request<ProviderAccount>('/provider-accounts', json('POST', input))

export const renameAccount = async (accountId: string, label: string): Promise<ProviderAccount> =>
  await request<ProviderAccount>(`/provider-accounts/${accountId}`, json('PUT', { label }))

export const removeAccount = async (accountId: string): Promise<void> =>
  await request<void>(`/provider-accounts/${accountId}`, { method: 'DELETE' })

/** Starts a sign-in: the answer carries the URL, and for a device flow the code to type there. */
export const beginLogin = async (provider: string, label?: string): Promise<OAuthFlow> =>
  await request<OAuthFlow>('/provider-accounts/login', json('POST', { provider, ...(label === undefined ? {} : { label }) }))

/** Polls a device flow once; `pending` while the person has not finished in the provider's page. */
export const pollLogin = async (flowId: string, label?: string): Promise<OAuthFlow> =>
  await request<OAuthFlow>(
    `/provider-accounts/login/${flowId}${label === undefined ? '' : `?label=${encodeURIComponent(label)}`}`,
  )

/** Finishes a paste flow with what the provider showed. */
export const finishLogin = async (flowId: string, code: string, label?: string): Promise<OAuthFlow> =>
  await request<OAuthFlow>(`/provider-accounts/login/${flowId}`, json('POST', { code, ...(label === undefined ? {} : { label }) }))

export const cancelLogin = async (flowId: string): Promise<void> =>
  await request<void>(`/provider-accounts/login/${flowId}`, { method: 'DELETE' })

/** Turns one model on or off for new selections. A conversation that already names it keeps running it. */
export const setModelActive = async (key: string, active: boolean): Promise<void> =>
  await request<void>(`/models/${encodeURIComponent(key)}`, json('PUT', { active }))

export const setModelRoute = async (
  key: string,
  tiers: readonly { readonly strategy: RouteStrategy; readonly accountIds: readonly string[] }[],
): Promise<void> => await request<void>(`/models/${encodeURIComponent(key)}/route`, json('PUT', { tiers }))

/** "Reset to default": the rows go, and the model routes over every offering account again. */
export const resetModelRoute = async (key: string): Promise<void> =>
  await request<void>(`/models/${encodeURIComponent(key)}/route`, { method: 'DELETE' })
