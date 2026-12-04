import type { SearchKeyCheck } from '../capabilities/web-search.js'
import { AppError } from '../errors.js'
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

    // A provider account is added through the Providers page, which proves its key against its provider first.
    return options.credentials.create(options.ownerId, input)
  },

  remove: (id) => options.credentials.remove(options.ownerId, id),
})
