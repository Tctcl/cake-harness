import type { AssistantMessage } from '@earendil-works/pi-ai'
import { describe, expect, it, vi } from 'vitest'

import type { BackgroundJobResult, BackgroundRunLog } from '../background/run-log.js'
import type { BackgroundModelChain } from '../background/model-chain.js'
import { AutoTitles, cleanTitle, titleTranscript } from './auto-title.js'
import type { ChatThread } from './thread-repository.js'

const CHAIN: BackgroundModelChain = [
  { modelId: 'model', thinkingLevel: 'off' },
]

const answer = (text: string): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'openai-completions',
  provider: 'opencode-go',
  model: 'model',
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
})

const threadOf = (overrides: Partial<ChatThread> = {}): ChatThread => ({
  id: 'thread',
  title: null,
  titleSource: 'auto',
  autoTitleEntryId: null,
  agentId: 'agent',
  projectId: null,
  areaId: null,
  environmentId: null,
  durableConversationId: 1,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
})

const setup = (initial: ChatThread, chain: BackgroundModelChain = CHAIN) => {
  let thread = initial
  const complete = vi.fn(async () => ({ message: answer('A useful title'), modelId: 'model' }))
  const readTranscript = vi.fn(async () => ({ latestEntryId: 12, text: 'user: hello\nassistant: world' }))
  /** The wrapper's writing half, recorded instead of stored: what a job reports is what would become the row. */
  const recorded: BackgroundJobResult[] = []
  const runs: Pick<BackgroundRunLog, 'run'> = {
    run: async (_scope, work) => {
      try {
        recorded.push(await work())
      } catch (failure) {
        recorded.push({ outcome: 'skipped', detail: failure instanceof Error ? failure.message : 'failed' })
      }
    },
  }
  const threads = {
    find: async () => ({ ...thread }),
    setAutoTitle: async (_id: string, title: string, entryId: number) => {
      if (thread.titleSource === 'user') return undefined
      thread = { ...thread, title, titleSource: 'auto', autoTitleEntryId: entryId }
      return { ...thread }
    },
  }
  const titles = new AutoTitles({
    threads,
    settings: { currentSettings: async () => ({ backgroundModel: chain }) },
    readTranscript,
    complete,
    runs,
  })

  return { titles, complete, readTranscript, recorded, current: () => thread }
}

describe('AutoTitles', () => {
  it('does not generate or replace a user-set title', async () => {
    const { titles, complete, readTranscript, recorded, current } = setup(threadOf({ title: 'Mine', titleSource: 'user' }))

    titles.runFinished('thread')
    await titles.close()

    expect(readTranscript).not.toHaveBeenCalled()
    expect(complete).not.toHaveBeenCalled()
    expect(current().title).toBe('Mine')
    expect(recorded).toEqual([{ outcome: 'skipped', detail: 'a person named this conversation' }])
  })

  it('generates for an untitled thread and notifies its stream listeners', async () => {
    const { titles, complete, current, recorded } = setup(threadOf())
    const listener = vi.fn()
    titles.listen('thread', listener)

    titles.runFinished('thread')
    await titles.close()

    expect(complete).toHaveBeenCalledWith(CHAIN, expect.objectContaining({
      messages: [expect.objectContaining({ content: 'Conversation:\nuser: hello\nassistant: world' })],
    }), 'cake-title-thread')
    expect(current()).toMatchObject({ title: 'A useful title', titleSource: 'auto', autoTitleEntryId: 12 })
    expect(listener).toHaveBeenCalledOnce()
    // The model that answered is the one the row names, which a fallback down the chain would have made a lie.
    expect(recorded).toEqual([{ outcome: 'succeeded', modelId: 'model' }])
  })

  it('generates a replacement for an existing automatic title only when new prose arrived', async () => {
    const { titles, complete, readTranscript, recorded } = setup(threadOf({
      title: 'Old automatic title',
      titleSource: 'auto',
      autoTitleEntryId: 12,
    }))

    titles.runFinished('thread')
    await titles.close()
    expect(complete).not.toHaveBeenCalled()
    expect(recorded).toEqual([{ outcome: 'skipped', detail: 'nothing new since the last title' }])

    readTranscript.mockResolvedValue({ latestEntryId: 13, text: 'user: something new' })
    titles.runFinished('thread')
    await titles.close()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('does nothing with an empty chain and reports a completion failure without rethrowing', async () => {
    const empty = setup(threadOf(), [])
    empty.titles.runFinished('thread')
    await empty.titles.close()
    expect(empty.complete).not.toHaveBeenCalled()
    expect(empty.recorded).toEqual([{ outcome: 'skipped', detail: 'no background model is configured' }])

    const failed = setup(threadOf())
    failed.complete.mockRejectedValue(new Error('provider offline'))
    failed.titles.runFinished('thread')
    await failed.titles.close()
    // The wrapper is what records a failure; the job only throws, and the title stays as it was.
    expect(failed.recorded).toEqual([{ outcome: 'skipped', detail: 'provider offline' }])
    expect(failed.current().title).toBeNull()
  })
})

describe('title transcript and answer cleanup', () => {
  it('uses only recent user and assistant text', () => {
    expect(titleTranscript([
      { id: 1, role: 'user', text: ' first ' },
      { id: 2, role: 'context', text: 'system text' },
      { id: 3, role: 'assistant', text: ' answer ' },
      { id: 4, role: 'assistant', text: '' },
    ])).toEqual({ latestEntryId: 3, text: 'user: first\nassistant: answer' })
  })

  it('strips wrapping quotes and a trailing period and caps verbose answers at six words', () => {
    expect(cleanTitle(answer('"One two three four five six seven."'))).toBe('One two three four five six')
    expect(cleanTitle(answer('   '))).toBeNull()
  })
})
