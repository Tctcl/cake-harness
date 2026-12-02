import { CompactionEntry, ResetEntry, UserEntry } from '@earendil-works/pi-durable'
import type { Cursor, EntryRecord, Page } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import { previousTurnIn, readPreviousTurn } from './previous-turn.js'
import { TURN_INPUT_KIND } from './turn-reminder.js'

/** An entry as the log returns it: only the members this scan reads, with stable identities. */
const entry = (id: number, kind: string, rest: Partial<EntryRecord> = {}): EntryRecord =>
  ({ id, conversationId: 1, kind, ...rest }) as EntryRecord

/** The user entry a turn leaves behind, newer ids first in every descending fixture. */
const userEntry = (id: number, timestamp: number, basis?: string): EntryRecord =>
  entry(id, TURN_INPUT_KIND, {
    model: [{ role: 'user', content: 'build it', timestamp }],
    ...(basis === undefined ? {} : { data: { reminder: `${basis}\n\nreminder`, basis } }),
  })

const assistantEntry = (id: number): EntryRecord =>
  entry(id, 'pi.assistant', {
    model: [{
      role: 'assistant',
      content: [{ type: 'text', text: 'working' }],
      api: 'faux',
      provider: 'faux',
      model: 'parent',
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: 0,
    }],
  })

const toolResultEntry = (id: number): EntryRecord => entry(id, 'pi.tool-result', { model: [] })

describe('previousTurnIn', () => {
  it('finds the person’s message and the offer below a long page that holds neither', () => {
    // Twenty entries of a busy turn: tool results and assistant text, and no user message above them.
    const busy = Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0 ? assistantEntry(100 - index) : toolResultEntry(100 - index))
    const scan = previousTurnIn(busy, false)

    expect(scan.turn.lastUserAt).toBeUndefined()
    expect(scan.turn.basis).toBeUndefined()
    // Not "no user message": the page ended before the message, which is the reason to read the next page.
    expect(scan.complete).toBe(false)
    // The same page with the message below it, in the second page of a scan.
    const withUser = previousTurnIn([...busy, userEntry(79, 1_700, 'Tools: read')], false)

    expect(withUser.turn).toEqual({ lastUserAt: 1_700, basis: 'Tools: read', accountGone: false })
    expect(withUser.complete).toBe(true)
  })

  it('answers for the whole transcript even when the offer never turns up', () => {
    const scan = previousTurnIn([assistantEntry(2), userEntry(1, 1_700)], true)

    expect(scan.turn).toEqual({ lastUserAt: 1_700, basis: undefined, accountGone: false })
    expect(scan.complete).toBe(true)
  })

  it('does not mistake a compaction summary for a message the person sent', () => {
    // A summary is a `UserMessage` too, and it is newer than the message it summarized.
    const summary = entry(3, CompactionEntry.kind, { model: [{ role: 'user', content: 'summary', timestamp: 9_000 }] })
    const scan = previousTurnIn([summary, assistantEntry(2), userEntry(1, 1_700, 'Tools: read')], true)

    expect(scan.turn.lastUserAt).toBe(1_700)
  })

  it('says the account is gone when a compaction or a reset landed above the turn that carried it', () => {
    const compaction = entry(4, CompactionEntry.kind, { model: [{ role: 'user', content: 'summary', timestamp: 9_000 }] })
    const reset = entry(4, ResetEntry.kind)

    expect(previousTurnIn([compaction, userEntry(1, 1_700, 'Tools: read')], false).turn.accountGone).toBe(true)
    expect(previousTurnIn([reset, userEntry(1, 1_700, 'Tools: read')], false).turn.accountGone).toBe(true)
    // Below the offer it summarized nothing this reminder points at.
    const below = previousTurnIn([userEntry(2, 1_700, 'Tools: read'), compaction, userEntry(1, 1_000)], true)
    expect(below.turn).toEqual({ lastUserAt: 1_700, basis: 'Tools: read', accountGone: false })
  })

  it('reads an ordinary user entry as a message, and an entry with no basis as no offer', () => {
    const scan = previousTurnIn([entry(2, UserEntry.kind, { model: [{ role: 'user', content: 'hi', timestamp: 42 }] })], true)

    expect(scan.turn).toEqual({ lastUserAt: 42, basis: undefined, accountGone: false })
  })
})

describe('readPreviousTurn', () => {
  /** A conversation whose entries are handed out in pages, newest first, like durable's descending scan. */
  const pages = (entries: readonly EntryRecord[], size: number) => {
    const asked: (Cursor | undefined)[] = []
    const page = async (_limit: number, cursor: Cursor | undefined): Promise<Page<EntryRecord, Cursor>> => {
      asked.push(cursor)
      const start = cursor === undefined ? 0 : Number(cursor['offset'])
      const items = entries.slice(start, start + size)
      const next = start + size

      return next < entries.length ? { items, next: { offset: next } } : { items }
    }

    return { page, asked }
  }

  it('pages past a busy turn until it finds the message that started it', async () => {
    const busy = Array.from({ length: 30 }, (_, index) => assistantEntry(100 - index))
    const entries = [...busy, userEntry(69, 1_700, 'Tools: read'), userEntry(68, 1_000, 'Tools: nothing')]
    const { page, asked } = pages(entries, 10)

    const previous = await readPreviousTurn(page)

    expect(previous).toEqual({ lastUserAt: 1_700, basis: 'Tools: read', accountGone: false })
    // Only as far as the answer was: the turn before that one is not read.
    expect(asked).toHaveLength(4)
  })

  it('gives up on the whole transcript instead of assuming it found nothing', async () => {
    const { page, asked } = pages([assistantEntry(2), toolResultEntry(1)], 10)

    const previous = await readPreviousTurn(page)

    expect(previous).toEqual({ lastUserAt: undefined, basis: undefined, accountGone: false })
    expect(asked).toHaveLength(1)
  })

  it('stops at a ceiling rather than reading an unbounded transcript', async () => {
    const busy = Array.from({ length: 5_000 }, (_, index) => assistantEntry(10_000 - index))
    const { page } = pages(busy, 50)

    const previous = await readPreviousTurn(page)

    // Nothing found within the ceiling is reported as nothing found, which the reminder answers with the full account.
    expect(previous).toEqual({ lastUserAt: undefined, basis: undefined, accountGone: false })
  })
})
