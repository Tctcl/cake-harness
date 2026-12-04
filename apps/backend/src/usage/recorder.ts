import type { CommitChange, CommitObserver, CommitPublication, EntryRecord, Harness } from '@earendil-works/pi-durable'

import type { Logger } from '../logger.js'
import type { AccountRepository } from '../providers/accounts.js'
import { accountIdOf } from '../agents/run-settings.js'
import { costClassOf } from '../providers/prices.js'
import type { CallJournal } from '../providers/router-models.js'
import type { CallSpend, UsageCall } from './accounting.js'
import { callsOfEntry } from './accounting.js'
import type { Attribution, UsageRepository } from './usage-repository.js'

/** The rows a recorder writes, and the attribution it needs; narrowed so a test can answer both without a database. */
export type UsageLedger = Pick<UsageRepository, 'record' | 'attributionOf'>

/** What the router saw of a call, and who the account is: both narrowed so a test needs neither a database nor a router. */
export type UsageRouting = Pick<CallJournal, 'claim'>

export interface UsageRecorderOptions {
  readonly ledger: UsageLedger
  readonly log: Logger
  /** The attempts the router kept for a call. Absent in a build that routes nothing: every row is then a first attempt. */
  readonly journal?: UsageRouting | undefined
  /** The account store, read for the billing kind that decides whether a figure is exact or an estimate. */
  readonly accounts?: Pick<AccountRepository, 'byProviderId'> | undefined
}

export interface UsageRecorder {
  /**
   * Follow one harness. Called every time the Supervisor opens or reopens it: a reopened Session is a new line, and a
   * conversation's rows are keyed by the entry that produced them, so following twice cannot double count.
   */
  observe(harness: Harness): void
  /** Resolves once every row observed so far has been written, or failed and been logged. */
  flush(): Promise<void>
}

/** An observed entry, waiting for its attribution to be read. */
interface Pending {
  readonly entry: EntryRecord
}

const isEntryChange = (change: CommitChange): change is Extract<CommitChange, { type: 'entry' }> =>
  change.type === 'entry'

/** Only an entry that carries an answer can cost anything: a user line, a system line and a tool result cannot. */
const spends = (entry: EntryRecord): boolean =>
  (entry.model ?? []).some((message) => message.role === 'assistant')

/**
 * Records what every model call cost, from the commits the durable log publishes.
 *
 * The Session calls `advance` synchronously inside the database commit and forbids blocking it, so an observation only
 * queues the entry: attribution and the insert happen on a serialized writer behind it. Losing the process with a write
 * in flight loses those rows, which is why the summary of a workspace's spend is a query over rows that are re-derivable
 * from the transcript, not a running counter.
 */
export const createUsageRecorder = (options: UsageRecorderOptions): UsageRecorder => {
  const { ledger, log, journal, accounts } = options
  // Attribution is per conversation and never changes: a thread keeps its workspace and agent, a delegation keeps its
  // sub agent. Only a hit is cached, so a row written before its owner exists is retried on the next commit.
  const attributions = new Map<number, Attribution>()
  const queue: Pending[] = []
  let draining: Promise<void> | undefined

  const attributionOf = async (conversationId: number): Promise<Attribution | undefined> => {
    const cached = attributions.get(conversationId)
    if (cached !== undefined) return cached

    const found = await ledger.attributionOf(conversationId)
    if (found !== undefined) attributions.set(conversationId, found)

    return found
  }

  const rowOf = (
    entry: EntryRecord,
    call: { readonly callIndex: number; readonly provider: string; readonly model: string; readonly spend: CallSpend; readonly at: Date },
    attribution: Attribution,
  ): Omit<UsageCall, 'accountId' | 'estimated' | 'failovers' | 'attempts'> => ({
    conversationId: Number(entry.conversationId),
    entryId: Number(entry.id),
    callIndex: call.callIndex,
    provider: call.provider,
    model: call.model,
    ...call.spend,
    at: call.at,
    workspaceId: attribution.workspaceId,
    agentId: attribution.agentId,
  })

  /** What the account's billing says about the figure: exact for a metered key and OpenCode Go, an estimate otherwise. */
  const estimatedOf = async (providerId: string): Promise<boolean> => {
    if (accounts === undefined) return false
    const account = await accounts.byProviderId(providerId).catch(() => undefined)
    if (account === undefined) return false

    return costClassOf(account.billing, account.provider) === 'estimated'
  }

  const write = async (observed: readonly Pending[]): Promise<void> => {
    // One attribution read per conversation per batch, then one insert for the whole batch.
    const rows: UsageCall[] = []
    for (const { entry } of observed) {
      const attribution = await attributionOf(Number(entry.conversationId))
      // Nothing in this build creates an unattributed conversation. Recording one would have to invent a workspace, so
      // it is skipped and said out loud once per conversation rather than silently guessed at.
      if (attribution === undefined) {
        log.warn({ conversationId: Number(entry.conversationId) }, 'no workspace owns this conversation; usage not recorded')
        continue
      }

      for (const call of callsOfEntry(entry)) {
        // The committed message names the account that served it (`<provider>~<account id>`); the journal adds who refused
        // the call before that, which the transcript deliberately does not carry.
        const routing = journal?.claim(call.provider, call.model, call.at.getTime())
        const accountId = accountIdOf(call.provider) ?? routing?.accountId ?? null
        rows.push({
          ...rowOf(entry, call, attribution),
          accountId,
          estimated: await estimatedOf(call.provider),
          failovers: routing?.attempts.length ?? 0,
          attempts: routing?.attempts ?? [],
        })
      }
    }

    if (rows.length > 0) await ledger.record(rows)
  }

  const drain = async (): Promise<void> => {
    while (queue.length > 0) {
      const batch = queue.splice(0, queue.length)
      try {
        await write(batch)
      } catch (error) {
        // The turn already committed; a ledger that could not be written must not fail the run that paid for it.
        log.error(
          { err: error instanceof Error ? error.message : String(error), calls: batch.length },
          'failed to record model usage',
        )
      }
    }
  }

  const schedule = (): void => {
    if (draining !== undefined) return
    draining = drain().then(() => {
      draining = undefined
      // A batch that arrived while the last one was being written is not lost to a missing re-schedule.
      if (queue.length > 0) schedule()
    })
  }

  return {
    observe(harness: Harness) {
      const observer: CommitObserver = {
        advance(publication: CommitPublication) {
          for (const change of publication.changes) {
            if (!isEntryChange(change)) continue
            if (!spends(change.value)) continue

            queue.push({ entry: change.value })
          }

          if (queue.length > 0) schedule()
        },
        end() {
          // The Session is gone; its conversations keep theirs, and the next harness re-reads what it needs.
        },
      }

      try {
        harness.observeCommits(observer)
      } catch (error) {
        // A harness that is already closed cannot be observed; the next reopen attaches to the new one.
        log.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'could not observe a harness for usage',
        )
      }
    },

    async flush() {
      // One flush per queued batch: `schedule` empties the queue, and a batch that arrives while it runs is its own turn.
      while (draining !== undefined || queue.length > 0) {
        if (draining !== undefined) await draining
        else schedule()
      }
    },
  }
}
