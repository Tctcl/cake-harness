import type { MutableModels } from '@earendil-works/pi-ai/models'

import type { Credential, CredentialInput } from '../credentials/credential-repository.js'
import { AppError } from '../errors.js'
import { catalogModelsOf, providerConfigOf, providerDescriptor, storedConfig } from './catalog.js'
import type { Fetcher } from './provider-client.js'
import { checkProviderKey, keyProblem } from './provider-client.js'
import type { ProviderRepository } from './provider-repository.js'
import { registerKeyProvider } from './stored-credentials.js'

/**
 * What happens to a provider login around storing it. The key is proven against its provider first, so a mistyped or
 * uncovered key is refused on the page that took it; once stored, the login becomes a provider the model runtime can
 * use and the provider's catalog is cached so a workspace can allow its models.
 */
export interface ProviderLogins {
  /** Validates the provider and its settings and proves the key, returning what is safe to store. */
  verify(input: CredentialInput): Promise<CredentialInput>
  added(credential: Credential): Promise<void>
}

export interface ProviderLoginOptions {
  readonly models: MutableModels
  readonly providers: Pick<ProviderRepository, 'replaceModels'>
  /** Injectable only so a test can answer instead of reaching the network. */
  readonly fetcher?: Fetcher
}

const refused = (message: string, code: string): AppError => new AppError(message, { statusCode: 400, code })

export const createProviderLogins = (options: ProviderLoginOptions): ProviderLogins => ({
  verify: async (input) => {
    const provider = input.provider
    if (provider === undefined || provider === null) {
      throw refused('say which provider this key belongs to', 'PROVIDER_REQUIRED')
    }

    const descriptor = providerDescriptor(provider)
    if (descriptor === undefined) {
      throw refused(`${provider} is not a provider Cake knows: it is not in the installed pi-ai catalog.`, 'PROVIDER_UNKNOWN')
    }
    if (descriptor.login.kind === 'unsupported') {
      throw refused(`${descriptor.name} cannot be added: ${descriptor.login.reason}`, 'PROVIDER_UNSUPPORTED')
    }

    const config = providerConfigOf(descriptor, input.config ?? {})
    const check = await checkProviderKey(
      { descriptor, config, key: input.value },
      options.fetcher ?? fetch,
    )
    // A provider with no cheap read is accepted unverified: refusing there would refuse keys the provider accepts.
    if (!check.ok) throw keyProblem(check)

    return { ...input, provider: descriptor.id, config, billing: descriptor.billing }
  },

  added: async (credential) => {
    const provider = credential.provider
    if (provider === null) return

    registerKeyProvider(options.models, {
      id: credential.id,
      provider,
      config: storedConfig(credential.config),
    })
    await options.providers.replaceModels(provider, catalogModelsOf(provider))
  },
})
