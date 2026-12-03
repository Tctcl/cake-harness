import type { CredentialInfo, CredentialStore } from '@earendil-works/pi-ai'
import type { MutableModels, Provider } from '@earendil-works/pi-ai/models'

import { credentialIdOf, providerIdFor } from '../agents/run-settings.js'
import type { ProviderConfig } from './catalog.js'
import { configuredModels, loginEnv, providerFactory } from './catalog.js'
import type { ProviderRepository } from './provider-repository.js'

/** The two reads this store makes, so a test can answer without a database. */
export type StoredKeys = Pick<ProviderRepository, 'logins' | 'key'>

/** The facts about one stored login the model runtime needs to reach it. */
export interface LoginRef {
  readonly id: string
  readonly provider: string
  readonly config: ProviderConfig
}

const readOnly = async (): Promise<never> => {
  throw new Error('provider keys are written through the credentials API, not by the model runtime')
}

/**
 * The model runtime's view of the keys a user stored on the credentials page.
 *
 * Every stored login is its own provider (`<provider>~<credential id>`, see `registerKeyProvider`), so a conversation's
 * model reference names the key that pays for it and this store answers exactly that key. A bare provider id
 * (`anthropic`) answers the newest login on that provider, which is what a conversation written before per-key
 * providers names.
 */
export const storedCredentials = (keys: StoredKeys, ownerId: string): CredentialStore => ({
  async read(providerId) {
    const logins = await keys.logins(ownerId)
    const credentialId = credentialIdOf(providerId)
    const login =
      credentialId === undefined
        ? logins.find((candidate) => candidate.provider === providerId)
        : logins.find((candidate) => candidate.id === credentialId)
    if (login === undefined) return undefined

    const key = await keys.key(ownerId, login.id)
    if (key === undefined) return undefined

    const env = loginEnv(login.provider, login.config)

    return env === undefined ? { type: 'api_key', key } : { type: 'api_key', key, env }
  },

  async list() {
    const logins = await keys.logins(ownerId)

    return logins.map((login): CredentialInfo => ({ providerId: providerIdFor(login.provider, login.id), type: 'api_key' }))
  },

  modify: readOnly,
  delete: readOnly,
})

/**
 * Registers one stored login as a provider: its catalog and API under the login's own id, with the endpoints this login
 * was configured with. Idempotent, so it is called whenever a run is about to use a key, and once per key at startup so
 * a run resumed after a restart finds it.
 */
export const registerKeyProvider = (models: MutableModels, login: LoginRef): void => {
  const id = providerIdFor(login.provider, login.id)
  if (models.getProvider(id) !== undefined) return

  const base: Provider | undefined = providerFactory(login.provider)
  if (base === undefined) return

  const relabel = <M extends { readonly provider: string }>(model: M): M => ({ ...model, provider: id })
  const catalog = () => configuredModels(base.getModels(), login.config)

  models.setProvider({
    ...base,
    id,
    getModels: () => catalog().map(relabel),
    ...(base.getAllModels === undefined ? {} : { getAllModels: () => (base.getAllModels?.() ?? []).map(relabel) }),
  })
}
