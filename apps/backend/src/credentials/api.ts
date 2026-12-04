import type { SearchKeyCheck } from '../capabilities/web-search.js'
import { AppError } from '../errors.js'
import type { ProviderLogins } from '../providers/login-service.js'
import type { Credential, CredentialInput, CredentialRepository } from './credential-repository.js'

/**
 * What happens to a Brave Search key before it is stored: the only way to know a key works is to search with it, so
 * saving one costs a search. Nothing else happens to it, because the backend reads the key when it is used, not when it
 * is stored.
 */
export interface SearchKeyHooks {
  check(key: string): Promise<SearchKeyCheck>
}

export interface CredentialApiOptions {
  readonly ownerId: string
  readonly credentials: CredentialRepository
  /** Absent only in a build that does not serve provider logins; a `provider` key is then refused rather than stored. */
  readonly providerLogins?: ProviderLogins
  readonly searchKeys?: SearchKeyHooks
}

/** A refused search key is the user's to fix; an unreachable search API is not, so the two carry different statuses. */
const searchKeyProblem = (check: Extract<SearchKeyCheck, { ok: false }>): AppError =>
  check.problem === 'invalid'
    ? new AppError(check.message, { statusCode: 400, code: 'BRAVE_SEARCH_KEY_INVALID' })
    : new AppError(check.message, { statusCode: 502, code: 'BRAVE_SEARCH_UNAVAILABLE' })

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
    if (input.kind === 'brave-search') {
      const check = await options.searchKeys?.check(input.value)
      if (check !== undefined && !check.ok) throw searchKeyProblem(check)

      return options.credentials.create(options.ownerId, input)
    }

    // A `provider` key is proven against the provider it names before it is stored, so a mistyped key is refused on the
    // page that took it and a stored one is a login the model runtime can use.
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
