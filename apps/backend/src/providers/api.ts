import { AppError } from '../errors.js'
import type { ProviderDescriptor } from './catalog.js'
import { catalogModelsOf, providerCatalog } from './catalog.js'
import type { ProviderLogin, ProviderModel, ProviderRepository, ProviderUsage, WorkspaceProviders } from './provider-repository.js'

export interface ProviderApiOptions {
  readonly ownerId: string
  readonly providers: ProviderRepository
}

/**
 * One user's provider logins and one workspace's selection from them. The owner is bound here rather than passed by a
 * route, so a request cannot name somebody else's key. Keys are added on the credentials page (`credentials/api.ts`),
 * which proves them against their provider and loads their models; this api reads them, links them to workspaces and
 * refreshes the catalog.
 */
export interface ProviderApi {
  /** Every provider the installed pi-ai knows: what the pages list, unsupported ones with their reason. */
  catalog(): readonly ProviderDescriptor[]
  logins(): Promise<readonly ProviderLogin[]>
  models(): Promise<readonly ProviderModel[]>
  workspaceProviders(workspaceId: string): Promise<WorkspaceProviders>
  setWorkspaceProviders(workspaceId: string, providers: WorkspaceProviders): Promise<WorkspaceProviders>
  usage(workspaceId: string): Promise<readonly ProviderUsage[]>
  /** Re-reads the installed catalog of every provider the owner has a login on, so a price or a model change lands. */
  refresh(): Promise<void>
}

/** A workspace that is unknown and one that is somebody else's are one answer, because the repository cannot tell. */
const notFound = (): AppError => new AppError('workspace not found', { statusCode: 404, code: 'WORKSPACE_NOT_FOUND' })

export const createProviderApi = (options: ProviderApiOptions): ProviderApi => {
  const { ownerId, providers } = options

  return {
    catalog: () => providerCatalog(),

    logins: () => providers.logins(ownerId),

    models: () => providers.models(),

    workspaceProviders: async (workspaceId: string) =>
      (await providers.workspaceProviders(ownerId, workspaceId)) ?? Promise.reject(notFound()),

    setWorkspaceProviders: async (workspaceId: string, input: WorkspaceProviders) =>
      (await providers.setWorkspaceProviders(ownerId, workspaceId, input)) ?? Promise.reject(notFound()),

    usage: async (workspaceId: string) => (await providers.usage(ownerId, workspaceId)) ?? Promise.reject(notFound()),

    refresh: async () => {
      const configured = new Set((await providers.logins(ownerId)).map((login) => login.provider))
      for (const provider of configured) await providers.replaceModels(provider, catalogModelsOf(provider))
    },
  }
}
