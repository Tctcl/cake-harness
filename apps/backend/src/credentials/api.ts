import { AppError } from '../errors.js'
import type { ProviderLogins } from '../providers/login-service.js'
import type { Credential, CredentialInput, CredentialRepository } from './credential-repository.js'

/**
 * What happens to a provider key around storing it: it is proven against the provider it names, so a mistyped key is
 * refused on the page that took it, and once stored it becomes a provider the model runtime can use.
 */
export interface CredentialApiOptions {
  readonly ownerId: string
  readonly credentials: CredentialRepository
  /** Absent only in a build that does not serve provider logins; a `provider` key is then refused rather than stored. */
  readonly providerLogins?: ProviderLogins
}

/**
 * The credential list of one user. The owner is bound here rather than passed by every caller, so a route can never ask
 * for somebody else's keys by accident.
 */
export interface CredentialApi {
  list(): Promise<Credential[]>
  create(input: CredentialInput): Promise<Credential>
  /** `false` when the id is unknown. */
  remove(id: string): Promise<boolean>
}

export const createCredentialApi = (options: CredentialApiOptions): CredentialApi => ({
  list: () => options.credentials.list(options.ownerId),

  create: async (input) => {
    if (input.kind !== 'provider') return options.credentials.create(options.ownerId, input)

    const logins = options.providerLogins
    if (logins === undefined) {
      throw new AppError('provider logins are not configured on this server', {
        statusCode: 503,
        code: 'PROVIDER_LOGINS_UNAVAILABLE',
      })
    }

    const verified = await logins.verify(input)
    const created = await options.credentials.create(options.ownerId, verified)
    await logins.added(created)

    return created
  },

  remove: (id) => options.credentials.remove(options.ownerId, id),
})
