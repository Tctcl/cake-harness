import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { AssistantMessage, Usage } from '@earendil-works/pi-ai'
import type { CommitObserver, CommitPublication, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { describe, expect, it } from 'vitest'

import type { Logger } from '../logger.js'
import type { UsageCall } from './accounting.js'
import { createUsageRecorder } from './recorder.js'
import type { Attribution } from './usage-repository.js'

const USAGE: Usage = {
  input: 1_000,
  output: 200,
  cacheRead: 4_000,
  cacheWrite: 100,
  totalTokens: 5_300,
  cost: { input: 0.003, output: 0.003, cacheRead: 0, cacheWrite: 0, total: 0.006 },
}

const answer = (usage: Usage = USAGE): AssistantMessage =>
  ({
    role: 'assistant',
    content: [{ type: 'text', text: 'done' }],
    api: 'opencode-go',
    provider: 'opencode-go',
    model: 'deepseek-v4.1-flash',
    usage,
    stopReason: 'stop',
    timestamp: Date.UTC(2026, 4, 12, 9, 30),
  }) as AssistantMessage

const entryOf = (id: number, conversationId: number, model: EntryRecord['model']): EntryRecord =>
  ({ id, conversationId, kind: 'pi.assistant', model }) as EntryRecord

/** A harness whose commits a test can publish, which is the one thing the recorder asks of a real one. */
const harnessOf = (): { harness: Harness; publish: (entries: readonly EntryRecord[]) => void } => {
  let observer: CommitObserver | undefined

  return {
    harness: {
      observeCommits: (attached: CommitObserver) => {
        observer = attached

        return { detach: () => undefined }
      },
    } as unknown as Harness,
    publish: (entries) => {
      // The `seq` is a branded sequence number, which only Storage mints; a test owns the one it publishes.
      const publication = {
        seq: 1,
        changes: entries.map((value) => ({ type: 'entry' as const, value })),
      } as unknown as CommitPublication
      observer?.advance(publication, BACKGROUND_CONTEXT)
    },
  }
}

const ledgerOf = (
  attribution: (conversationId: number) => Promise<Attribution | undefined> = async () => ({
    workspaceId: 'workspace-1',
    agentId: 'agent-1',
  }),
) => {
  const written: UsageCall[] = []
  const warnings: string[] = []

  return {
    written,
    warnings,
    ledger: {
      record: async (calls: readonly UsageCall[]) => {
        // The real table refuses a second row for the same call, which is what a replay has to look like here too.
        const fresh = calls.filter((call) => !written.some((seen) =>
          seen.conversationId === call.conversationId
          && seen.entryId === call.entryId
          && seen.callIndex === call.callIndex))
        written.push(...fresh)

        return fresh.length
      },
      attributionOf: attribution,
    },
    log: {
      warn: (_fields: Record<string, unknown>, message: string) => {
        warnings.push(message)
      },
      error: (_fields: Record<string, unknown>, message: string) => {
        warnings.push(message)
      },
    } satisfies Logger,
  }
}

describe('createUsageRecorder', () => {
  it('records every committed answer with the workspace and agent that own it', async () => {
    const { harness, publish } = harnessOf()
    const { ledger, written, log } = ledgerOf()
    const recorder = createUsageRecorder({ ledger, log })
    recorder.observe(harness)

    publish([entryOf(7, 3, [answer()])])
    await recorder.flush()

    expect(written).toHaveLength(1)
    expect(written[0]).toMatchObject({
      conversationId: 3,
      entryId: 7,
      callIndex: 1,
      provider: 'opencode-go',
      model: 'deepseek-v4.1-flash',
      workspaceId: 'workspace-1',
      agentId: 'agent-1',
      input: 1_000,
      billedTokens: 5_300,
      costUsd: 0.006,
    })
    expect(written[0]?.at.toISOString()).toBe('2026-05-12T09:30:00.000Z')
  })

  it('counts an entry the log publishes twice once', async () => {
    const { harness, publish } = harnessOf()
    const { ledger, written, log } = ledgerOf()
    const recorder = createUsageRecorder({ ledger, log })
    recorder.observe(harness)

    const entry = entryOf(7, 3, [answer()])
    publish([entry])
    publish([entry])
    await recorder.flush()

    expect(written).toHaveLength(1)
  })

  it('skips what cannot cost anything, and says so when nothing owns a conversation', async () => {
    const { harness, publish } = harnessOf()
    const { ledger, written, warnings, log } = ledgerOf(async () => undefined)
    const recorder = createUsageRecorder({ ledger, log })
    recorder.observe(harness)

    // A user line answers nothing, so it is never even attributed.
    publish([entryOf(1, 3, [{ role: 'user', content: 'hi', timestamp: 1 }])])
    await recorder.flush()
    expect(written).toHaveLength(0)
    expect(warnings).toHaveLength(0)

    publish([entryOf(2, 3, [answer()])])
    await recorder.flush()
    expect(written).toHaveLength(0)
    expect(warnings).toContain('no workspace owns this conversation; usage not recorded')
  })

  it('does not fail the run when the ledger cannot be written', async () => {
    const { harness, publish } = harnessOf()
    const { warnings, log } = ledgerOf()
    const recorder = createUsageRecorder({
      ledger: {
        record: async () => {
          throw new Error('the database is gone')
        },
        attributionOf: async () => ({ workspaceId: 'workspace-1', agentId: null }),
      },
      log,
    })
    recorder.observe(harness)

    publish([entryOf(7, 3, [answer()])])
    await expect(recorder.flush()).resolves.toBeUndefined()
    expect(warnings).toContain('failed to record model usage')
  })
})
