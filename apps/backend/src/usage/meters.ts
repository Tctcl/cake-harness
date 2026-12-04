import type { UpstreamMeter } from '../providers/provider-client.js'
import type { AccountRepository } from '../providers/accounts.js'

/** What one connected account reports about its plan. `meters` is empty when the endpoint could not be read at all. */
export interface CredentialMeters {
  readonly loginId: string
  readonly label: string
  readonly meters: readonly UpstreamMeter[]
}

/** Every account that may pay for a call, and how many of them could not be asked. */
export interface MeterReport {
  readonly credentials: readonly CredentialMeters[]
  /**
   * Accounts whose meters could not be read. A count rather than a message: the panel says "2 accounts could not be read",
   * and the reason is the upstream's, which does not answer in a sentence worth repeating.
   */
  readonly unread: number
}

export interface MeterReader {
  /** The meters of every connected account, read now rather than stored. */
  of(): Promise<MeterReport>
}

export interface MeterReaderOptions {
  readonly ownerId: string
  /** The store holds the accounts; they are opened here only to ask the provider about its own windows. */
  readonly accounts: Pick<AccountRepository, 'list' | 'secrets'>
  readonly fetchMeters: (key: string) => Promise<readonly UpstreamMeter[] | undefined>
}

/** What one account's read produced: the meters, or nothing because the endpoint could not be asked. */
type ReadResult = { readonly ok: true; readonly meters: readonly UpstreamMeter[] } | { readonly ok: false }

/**
 * The subscription allowances behind the accounts.
 *
 * Nothing is stored: a meter is a percentage the provider computes over a window, so a snapshot is stale the moment it is
 * written, and polling an idle install would hammer somebody else's rate limit for a number nobody is reading. It is read
 * when a page asks — a read-through — and an account that cannot be read is counted, never drawn as a full meter. Dollar
 * spend comes from the ledger and is unaffected by any of this.
 */
export const createMeterReader = (options: MeterReaderOptions): MeterReader => {
  const { ownerId, accounts, fetchMeters } = options

  return {
    async of(): Promise<MeterReport> {
      // Every account is usable everywhere (#133): there is no per-workspace narrowing left to read. Only OpenCode Go
      // publishes an allowance endpoint, so only its accounts are asked — a metered key has no window to report, and
      // asking would spend somebody else's rate limit on an answer that is always empty.
      const all = (await accounts.list(ownerId)).filter((account) => account.provider === 'opencode-go')
      const read = await Promise.all(all.map(async (account): Promise<ReadResult & { readonly label: string; readonly loginId: string }> => {
        const secrets = await accounts.secrets(account.id)
        if (secrets === undefined) return { ok: false, label: account.label, loginId: account.id }

        const meters = await fetchMeters(secrets.secret)

        return meters === undefined
          ? { ok: false, label: account.label, loginId: account.id }
          : { ok: true, meters, label: account.label, loginId: account.id }
      }))

      const credentials: CredentialMeters[] = []
      let unread = 0
      for (const entry of read) {
        if (!entry.ok) {
          unread += 1
          continue
        }

        credentials.push({ loginId: entry.loginId, label: entry.label, meters: entry.meters })
      }

      return { credentials, unread }
    },
  }
}
