import type { ChatMessage } from '../agent.js'

/** One line of a shared conversation: the words, and whose they were. Nothing about the machinery behind them. */
export interface SharedMessage {
  /** The durable entry id, so a reader can point at a line the same way the chat does. */
  readonly id: number
  readonly role: 'user' | 'assistant'
  readonly text: string
}

/**
 * What a shared conversation may carry.
 *
 * A share is a link someone may open without an account, so the reduction happens here rather than in a renderer: only a
 * person's own words and the model's answer leave, as text. Thinking blocks stay (they are the model's private reasoning),
 * tool calls and their results stay (they name paths, commands and outputs the workspace owner did not choose to publish),
 * and `context` lines stay outright — they carry the system prompt and the offered tool names. Compaction, reset, job,
 * check and switch lines are bookkeeping, so they are not part of a shared transcript either.
 */
export const sharedMessages = (messages: readonly ChatMessage[]): SharedMessage[] =>
  messages.flatMap((message): SharedMessage[] => {
    if (message.role !== 'user' && message.role !== 'assistant') return []
    const text = message.text.trim()
    if (text === '') return []

    return [{ id: message.id, role: message.role, text: message.text }]
  })
