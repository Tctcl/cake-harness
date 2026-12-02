import { CompactionEntry, ResetEntry, UserEntry } from '@earendil-works/pi-durable'
import type { Cursor, EntryRecord, Page } from '@earendil-works/pi-durable'

import { TURN_INPUT_KIND, basisOf, snapshotBaseOf } from './turn-reminder.js'
import type { PreviousTurn } from './turn-reminder.js'

/** How many entries one backwards page holds. One turn of ten tool calls already writes more than a handful. */
const PAGE_SIZE = 50

/** How many pages the scan reads before it stops: a ceiling on the read, not the length of a turn anyone has. */
const PAGE_LIMIT = 20

/** A page of the conversation's log, newest first. */
export type PreviousTurnPage = (limit: number, cursor: Cursor | undefined) => Promise<Page<EntryRecord, Cursor>>

/** The entry kinds a person's own message arrives in: an ordinary turn, and one carrying a reminder. */
const userKinds: ReadonlySet<string> = new Set([UserEntry.kind, TURN_INPUT_KIND])

/** The kinds that end a context: everything above them is what the model reads, and the account below is summarized. */
const contextBreaks: ReadonlySet<string> = new Set([CompactionEntry.kind, ResetEntry.kind])

const lastUserAtOf = (entry: EntryRecord): number | undefined =>
  userKinds.has(entry.kind)
    ? entry.model?.find((message) => message.role === 'user')?.timestamp
    : undefined

export interface PreviousTurnScan {
  readonly turn: PreviousTurn
  /** Whether the scan answered both questions: another page cannot change its answer. */
  readonly complete: boolean
}

/**
 * Read a descending scan: when the person last spoke, the offer the turn before this one was given, and whether a
 * compaction or a reset landed above that turn.
 *
 * The scan is over entries because that is what the log holds, and `done` says the scan reached the start of the
 * transcript — a page that ends without a user message is not the answer, it is the reason to read the next one.
 *
 * A compaction summary is a `UserMessage` too, and it is newer than the message it summarized: counting it would date the
 * person's last message to the compaction, which is exactly the case the restore line exists for.
 */
export const previousTurnIn = (entries: readonly EntryRecord[], done: boolean): PreviousTurnScan => {
  let lastUserAt: number | undefined
  let basis: string | undefined
  let accountGone = false
  let snapshotBase: string | undefined

  for (const entry of entries) {
    lastUserAt ??= lastUserAtOf(entry)
    if (basis !== undefined) continue
    basis = basisOf(entry.data)
    if (basis !== undefined) {
      // The same entry records where that turn's change summary ended, so the next one starts from there.
      snapshotBase = snapshotBaseOf(entry.data)
      continue
    }
    if (contextBreaks.has(entry.kind)) accountGone = true
  }

  return {
    turn: { lastUserAt, basis, accountGone, snapshotBase },
    complete: done || (lastUserAt !== undefined && basis !== undefined),
  }
}

/**
 * What the conversation's log says about the turn before this one, read backwards until it answers both questions or the
 * ceiling stops it. A page is not enough: after a busy turn the tail holds tool results and no user message at all, and
 * that is precisely the turn whose reminder needs to know when the person last spoke.
 *
 * A scan that hits the ceiling without finding the offer reports none, which the reminder reads as "the full account is
 * no longer in the window" and answers with the whole reminder again.
 */
export const readPreviousTurn = async (page: PreviousTurnPage): Promise<PreviousTurn> => {
  const entries: EntryRecord[] = []
  let cursor: Cursor | undefined

  for (let read = 0; read < PAGE_LIMIT; read += 1) {
    const result = await page(PAGE_SIZE, cursor)
    entries.push(...result.items)
    const scan = previousTurnIn(entries, result.next === undefined)
    if (scan.complete) return scan.turn
    cursor = result.next
    if (cursor === undefined) break
  }

  return previousTurnIn(entries, true).turn
}
