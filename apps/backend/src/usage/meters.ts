import type { UpstreamMeter } from '../providers/provider-client.js'
import type { ProviderRepository } from '../providers/provider-repository.js'
import type { WorkspaceRepository } from '../workspaces/workspace-repository.js'

/** What one linked key reports about its plan. `meters` is empty when the endpoint could not be read at all. */
export interface CredentialMeters {
  readonly loginId: string
  readonly label: string
  readonly meters: readonly UpstreamMeter[]
}

/** Every key a workspace may spend, and how many of them could not be asked. */
export interface MeterReport {
  readonly credentials: readonly CredentialMeters[]
  /**
   * Keys whose meters could not be read. A count rather than a message: the panel says "2 keys could not be read", and
   * the reason is the upstream's, which does not answer in a sentence worth repeating.
   */
  readonly unread: number
}

export interface MeterReader {
  /** The meters of the keys this workspace may spend, read now rather than stored. */
  of(workspaceId: string): Promise<MeterReport>
}

export interface MeterReaderOptions {
  readonly ownerId: string
  /** The store holds the keys; they are opened here only to ask the provider about its own windows. */
  readonly providers: Pick<ProviderRepository, 'logins' | 'key' | 'workspaceProviders'>
  /** A workspace that reaches everything may spend every key its owner stored, linked or not. */
  readonly workspaces: Pick<WorkspaceRepository, 'find'>
  readonly fetchMeters: (key: string) => Promise<readonly UpstreamMeter[] | undefined>
}

/** What one key's read produced: the meters, or nothing because the endpoint could not be asked. */
type ReadResult = { readonly ok: true; readonly meters: readonly UpstreamMeter[] } | { readonly ok: false }

/**
 * The subscription allowances behind a workspace's keys.
 *
 * Nothing is stored: a meter is a percentage the provider computes over a window, so a snapshot is stale the moment it
 * is written, and polling an idle install would hammer somebody else's rate limit for a number nobody is reading. It is
 * read when a workspace screen asks — a read-through — and a key that cannot be read is counted, never drawn as a full
 * meter. Dollar spend comes from the ledger and is unaffected by any of this.
 */
export const createMeterReader = (options: MeterReaderOptions): MeterReader => {
  const { ownerId, providers, workspaces, fetchMeters } = options

  return {
    async of(workspaceId: string): Promise<MeterReport> {
      const [logins, linked, workspace] = await Promise.all([
        providers.logins(ownerId),
        providers.workspaceProviders(ownerId, workspaceId),
        workspaces.find(workspaceId),
      ])
      if (linked === undefined || workspace === undefined) return { credentials: [], unread: 0 }

      // A workspace that reaches everything spends every key its owner stored; one that links a subset spends those.
      const reachable = logins.filter((login) => workspace.allowAll || linked.loginIds.includes(login.id))
      const read = await Promise.all(reachable.map(async (login): Promise<ReadResult & { readonly label: string; readonly loginId: string }> => {
        const key = await providers.key(ownerId, login.id)
        if (key === undefined) return { ok: false, label: login.label, loginId: login.id }

        const meters = await fetchMeters(key)

        return meters === undefined
          ? { ok: false, label: login.label, loginId: login.id }
          : { ok: true, meters, label: login.label, loginId: login.id }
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
