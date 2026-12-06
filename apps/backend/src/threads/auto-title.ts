import type { Context } from '@earendil-works/pi-ai'

import type { BackgroundCompletion } from '../background/model-chain.js'
import type { BackgroundModelChain } from '../background/model-chain.js'
import type { BackgroundJobResult, BackgroundRunLog } from '../background/run-log.js'
import { cakeEvents } from '../events/bus.js'
import type { ChatThread, ThreadRepository } from './thread-repository.js'

const TRANSCRIPT_LINES = 12
const TRANSCRIPT_CHARACTERS = 8_000
const TITLE_CHARACTERS = 120

export interface TitleLine {
  readonly id: number
  readonly role: string
  readonly text: string
}

export interface TitleTranscript {
  /** Newest text-bearing user/assistant entry; automatic generation is idempotent on this id. */
  readonly latestEntryId: number
  readonly text: string
}

/** Only conversation prose names a chat: tools, reasoning, compaction and failures never become title source text. */
export const titleTranscript = (messages: readonly TitleLine[]): TitleTranscript | null => {
  const lines = messages.filter((message) =>
    (message.role === 'user' || message.role === 'assistant') && message.text.trim() !== '',
  )
  const latest = lines.at(-1)
  if (latest === undefined) return null

  const recent = lines.slice(-TRANSCRIPT_LINES)
  const rendered = recent.map((line) => `${line.role}: ${line.text.trim()}`).join('\n')

  return {
    latestEntryId: latest.id,
    text: rendered.length <= TRANSCRIPT_CHARACTERS ? rendered : rendered.slice(-TRANSCRIPT_CHARACTERS),
  }
}

/** Keep the model's answer to one bare, short title even when it adds wrapping quotes or a final period anyway. */
export const cleanTitle = (answer: BackgroundCompletion['message']): string | null => {
  const text = answer.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.。]+$/u, '')
    .trim()
  if (text === '') return null

  const words = text.split(' ')
  const short = words.length > 6 ? words.slice(0, 6).join(' ') : text

  return short.slice(0, TITLE_CHARACTERS).replace(/[.。]+$/u, '').trim() || null
}

export const titleContext = (transcript: string): Context => ({
  systemPrompt:
    'Write a short title for this conversation. Return only 3 to 6 words in the same language as the conversation. No quotes and no trailing period.',
  messages: [{ role: 'user', content: `Conversation:\n${transcript}`, timestamp: Date.now() }],
})

interface AutoTitleDependencies {
  readonly threads: Pick<ThreadRepository, 'find' | 'setAutoTitle'>
  readonly settings: { currentSettings(): Promise<{ readonly backgroundModel: BackgroundModelChain }> }
  readonly readTranscript: (thread: ChatThread) => Promise<TitleTranscript | null>
  readonly complete: (chain: BackgroundModelChain, context: Context, sessionId: string) => Promise<BackgroundCompletion>
  /** The one wrapper that writes the row this job is remembered by: the job itself knows no table. */
  readonly runs: Pick<BackgroundRunLog, 'run'>
}

/**
 * Serializes title jobs per thread, so two runs that end together cannot spend duplicate requests or write an older title
 * over a newer one. A queued repeat normally finds the same entry id and exits without a model call.
 *
 * How a job ended is not written here: it is returned, and `background/run-log.ts` records it.
 */
export class AutoTitles {
  readonly #dependencies: AutoTitleDependencies
  readonly #jobs = new Map<string, Promise<void>>()
  readonly #listeners = new Map<string, Set<() => void>>()

  constructor(dependencies: AutoTitleDependencies) {
    this.#dependencies = dependencies
  }

  /** A watcher asks to be refreshed after an automatic write; no title failure is sent through that watcher. */
  listen(threadId: string, listener: () => void): () => void {
    const listeners = this.#listeners.get(threadId) ?? new Set<() => void>()
    listeners.add(listener)
    this.#listeners.set(threadId, listeners)

    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#listeners.delete(threadId)
    }
  }

  runFinished(threadId: string): void {
    const previous = this.#jobs.get(threadId) ?? Promise.resolve()
    const job = previous
      .then(() => this.#dependencies.runs.run({ kind: 'title', threadId }, async () => await this.#generate(threadId)))
      // A chain must survive a job that threw: the next run of this thread is still titled.
      .catch(() => undefined)
      .finally(() => {
        if (this.#jobs.get(threadId) === job) this.#jobs.delete(threadId)
      })
    this.#jobs.set(threadId, job)
  }

  async close(): Promise<void> {
    await Promise.all(this.#jobs.values())
    this.#listeners.clear()
  }

  async #generate(threadId: string): Promise<BackgroundJobResult> {
    const { threads, settings, readTranscript, complete } = this.#dependencies
    const [thread, current] = await Promise.all([threads.find(threadId), settings.currentSettings()])
    if (thread === undefined) return { outcome: 'skipped', detail: 'the conversation is gone' }
    if (thread.titleSource === 'user') return { outcome: 'skipped', detail: 'a person named this conversation' }
    if (current.backgroundModel.length === 0) {
      return { outcome: 'skipped', detail: 'no background model is configured' }
    }

    const transcript = await readTranscript(thread)
    if (transcript === null) return { outcome: 'skipped', detail: 'there is nothing to read yet' }
    if (transcript.latestEntryId === thread.autoTitleEntryId) {
      return { outcome: 'skipped', detail: 'nothing new since the last title' }
    }

    const { message: answer, modelId } = await complete(current.backgroundModel, titleContext(transcript.text), `cake-title-${threadId}`)
    if (answer.stopReason === 'error') throw new Error(answer.errorMessage ?? 'Title generation failed')
    const title = cleanTitle(answer)
    if (title === null) throw new Error('Title generation returned no title')

    const updated = await threads.setAutoTitle(threadId, title, transcript.latestEntryId)
    // A rename that landed mid-flight is not overwritten and nothing is announced.
    if (updated === undefined) return { outcome: 'skipped', detail: 'a person named this conversation meanwhile' }
    // The list draws the title, and the client that reads it may not have this conversation open, so it is told too.
    cakeEvents.publish({ type: 'threads' })
    for (const listener of this.#listeners.get(threadId) ?? []) listener()

    return { outcome: 'succeeded', modelId }
  }
}
