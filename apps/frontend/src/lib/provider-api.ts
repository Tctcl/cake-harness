/**
 * Provider logins and the models behind them. A login is the user's, not a workspace's: it is stored once, and a
 * workspace links the ones it may use, the same way a skill is granted rather than copied.
 *
 * Keys are added in Settings → Credentials (`credentials-api.ts`); here they are only listed by label and linked.
 */

import type { BillingKind } from './credentials-api.ts'
import { request } from './http.ts'

/** One non-secret setting a provider login may carry beside its key. */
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
  /** The OAuth/subscription login pi-ai offers and Cake cannot start yet, with the reason. */
  readonly oauth: { readonly name: string; readonly subscription: boolean; readonly reason: string } | null
  readonly billing: BillingKind
  readonly fields: readonly ProviderConfigField[]
  readonly modelCount: number
}

/** One stored provider key, belonging to the user. Two keys on one provider are two logins. */
export interface ProviderLogin {
  readonly id: string
  /** The pi-ai provider id, e.g. `anthropic`; `catalog` maps it to a name. */
  readonly provider: string
  /** What the user called it, so two keys on one provider can be told apart. */
  readonly label: string
  readonly config: Readonly<Record<string, string>>
  readonly billing: BillingKind
  readonly createdAt: string
}

/** What the catalog knows about a model, which is what a run reports once it uses one. */
export interface ProviderModel {
  /** Provider-qualified, e.g. `anthropic/claude-sonnet-4`: what an agent and a workspace grant name. */
  readonly id: string
  readonly provider: string
  readonly name: string
  readonly contextWindow: number | null
  readonly maxOutput: number | null
  readonly inputUsdPerMillion: number | null
  readonly outputUsdPerMillion: number | null
  readonly supportsReasoning: boolean
  readonly supportsTools: boolean
}

/** What a workspace may reach: the logins it links, and which of their models it allows. */
export interface WorkspaceProviders {
  readonly loginIds: readonly string[]
  /** Provider-qualified model ids the workspace allows its agents to pick. */
  readonly allowedModels: readonly string[]
  /** Every model any linked login reaches, so a model added later is allowed without being listed. */
  readonly allowAllModels: boolean
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** Every provider the installed pi-ai knows, unsupported ones included so a page can say why. */
export const listProviders = async (): Promise<ProviderDescriptor[]> =>
  (await request<{ providers: ProviderDescriptor[] }>('/providers')).providers

export const listProviderLogins = async (): Promise<ProviderLogin[]> =>
  (await request<{ logins: ProviderLogin[] }>('/providers/logins')).logins

/** Every model the linked providers serve, across every provider the user has a login on. */
export const listProviderModels = async (): Promise<ProviderModel[]> =>
  (await request<{ models: ProviderModel[] }>('/providers/models')).models

/** Re-reads the installed catalog of every provider with a login, so a price or model change lands. */
export const refreshProviderModels = async (): Promise<void> =>
  await request<void>('/providers/refresh', { method: 'POST' })

export const getWorkspaceProviders = async (workspaceId: string): Promise<WorkspaceProviders> =>
  await request<WorkspaceProviders>(`/workspaces/${workspaceId}/providers`)

export const setWorkspaceProviders = async (
  workspaceId: string,
  providers: WorkspaceProviders,
): Promise<WorkspaceProviders> =>
  await request<WorkspaceProviders>(`/workspaces/${workspaceId}/providers`, json('PUT', providers))

/** What one provider has been used for since it was linked, in the units a run reports. */
export interface ProviderUsage {
  readonly provider: string
  /** Which currency this row is in: a plan's allowance or a metered key's list price. */
  readonly billing: BillingKind
  /** Two keys on one provider are two logins; the panel says so rather than listing the same provider twice. */
  readonly loginCount: number
  readonly requests: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd: number
}

/** The usage of the providers this workspace reaches, one row per provider and billing kind. */
export const listProviderUsage = async (workspaceId: string): Promise<ProviderUsage[]> =>
  (await request<{ usage: ProviderUsage[] }>(`/workspaces/${workspaceId}/providers/usage`)).usage
