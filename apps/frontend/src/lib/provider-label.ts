import type { ProviderAccount } from './provider-api.ts'

/** The separator the backend puts between a provider and the account that served a call: `<provider>~<account id>`. */
const KEY_SEPARATOR = '~'

/**
 * The name a person gave an account, for a run whose provider id names it.
 *
 * A run reports the model-runtime provider id, which is the account's (`<provider>~<account id>`) whenever an account
 * answered the call. That id is useless in the Info panel, so it is resolved to the account's label — the one word a
 * person sees in Settings → Providers — and to the provider's name when the account carries no label. An id that names no
 * account (a bare provider such as `router`) is not ours to translate: it is shown as it came.
 */
export const providerLabelOf = (providerId: string, accounts: readonly ProviderAccount[]): string => {
  const at = providerId.indexOf(KEY_SEPARATOR)
  if (at <= 0) return providerId

  const accountId = providerId.slice(at + 1)
  const account = accounts.find((candidate) => candidate.id === accountId)
  if (account === undefined) return providerId

  const label = account.label.trim()

  return label === '' ? account.providerName : label
}
