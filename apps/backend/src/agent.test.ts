import type { EntryRecord } from '@earendil-works/pi-durable'
import { CompactionEntry, ResetEntry, SystemEntry } from '@earendil-works/pi-durable'
import type { AssistantMessage, Message } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'

import { chatMessages, contextSizeOf, failedUpdate, resolveThreadTarget, toolCalls } from './agent.js'
import type { ThreadUpdate } from './agent.js'
import { TodoCheckEntry } from './capabilities/todo-entry.js'

const USAGE = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
}

// Entry and conversation ids are branded numbers; these fixtures only need stable numeric identities.
const entry = (id: number, kind: string, rest: Partial<EntryRecord> = {}): EntryRecord =>
  ({ id, conversationId: 1, kind, ...rest }) as EntryRecord

const assistant = (
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'] = 'stop',
  errorMessage?: string,
): AssistantMessage => ({
  role: 'assistant',
  content,
  api: 'opencode-go',
  provider: 'opencode-go',
  model: 'deepseek-v4.1-flash',
  usage: USAGE,
  stopReason,
  timestamp: 0,
  ...(errorMessage === undefined ? {} : { errorMessage }),
})

const user = (content: string): Message => ({ role: 'user', content, timestamp: 0 })

describe('resolveThreadTarget', () => {
  it('does not allow a subagent to own a user-facing chat thread', async () => {
    await expect(resolveThreadTarget(
      { find: async () => ({ id: 'subagent', kind: 'subagent', projectId: 'project', archivedAt: null }) } as never,
      'owner',
      { title: null, projectId: 'project', agentId: 'subagent' },
    )).rejects.toMatchObject({ code: 'AGENT_NOT_FOUND', statusCode: 404 })
  })

  it('files a thread under a global agent, whose project comes from the thread', async () => {
    const global = {
      id: 'global',
      kind: 'agent',
      projectId: null,
      archivedAt: null,
    }
    await expect(resolveThreadTarget(
      { find: async () => global } as never,
      'owner',
      { title: null, projectId: 'project', agentId: 'global' },
    )).resolves.toMatchObject({
      target: { projectId: 'project', agentId: 'global' },
      agent: { projectId: null },
    })
  })

  it('still refuses an agent of another project', async () => {
    await expect(resolveThreadTarget(
      { find: async () => ({ id: 'other', kind: 'agent', projectId: 'other', archivedAt: null }) } as never,
      'owner',
      { title: null, projectId: 'project', agentId: 'other' },
    )).rejects.toMatchObject({ code: 'AGENT_PROJECT_MISMATCH', statusCode: 400 })
  })

  it('refuses an archived global agent', async () => {
    await expect(resolveThreadTarget(
      {
        find: async () => ({
          id: 'global',
          kind: 'agent',
          projectId: null,
          archivedAt: new Date(0),
        }),
      } as never,
      'owner',
      { title: null, projectId: 'project', agentId: 'global' },
    )).rejects.toMatchObject({ code: 'AGENT_ARCHIVED', statusCode: 409 })
  })

  it('answers a thread filed under no project with the global default', async () => {
    const global = { id: 'global', kind: 'agent', projectId: null, archivedAt: null, isDefault: true }
    const agent = {
      find: async () => global,
      default: async (_owner: string, projectId: string | null) => (projectId === null ? global : undefined),
    } as never
    await expect(
      resolveThreadTarget(agent, 'owner', { title: null, projectId: undefined, agentId: undefined }),
    ).resolves.toMatchObject({ target: { projectId: null, agentId: 'global' } })
  })
})

describe('contextSizeOf', () => {
  it('reports the input side of the newest model call rather than the running ledger', () => {
    const context = contextSizeOf(
      [
        entry(1, 'pi.assistant', { model: [assistant([{ type: 'text', text: 'first' }])] }),
        entry(2, 'pi.user', { model: [user('and again')] }),
        entry(3, 'pi.assistant', {
          model: [
            {
              ...assistant([{ type: 'text', text: 'second' }]),
              usage: { ...USAGE, input: 1200, cacheRead: 3000, cacheWrite: 40, totalTokens: 4240 },
            },
          ],
        }),
      ],
      () => 64_000,
    )

    expect(context).toEqual({ input: 1200, cacheRead: 3000, cacheWrite: 40, window: 64_000 })
  })

  it('answers null before the conversation has answered and keeps a window it cannot know', () => {
    expect(contextSizeOf([entry(1, 'pi.user', { model: [user('hello')] })])).toBeNull()

    const context = contextSizeOf([
      entry(2, 'pi.assistant', { model: [assistant([{ type: 'text', text: 'hi' }])] }),
    ])

    expect(context).toEqual({ input: 1, cacheRead: 0, cacheWrite: 0, window: null })
  })
})

describe('chatMessages', () => {
  it('keeps thinking and text blocks in their original order, including redacted thinking', () => {
    const messages = chatMessages([
      entry(7, 'pi.assistant', {
        model: [
          assistant([
            { type: 'thinking', thinking: 'first thought' },
            { type: 'text', text: 'before ' },
            { type: 'thinking', thinking: '', thinkingSignature: 'opaque', redacted: true },
            { type: 'text', text: 'after' },
          ]),
        ],
      }),
    ])

    expect(messages).toEqual([
      {
        id: 7,
        role: 'assistant',
        text: 'before after',
        blocks: [
          { type: 'thinking', text: 'first thought', redacted: false },
          { type: 'text', text: 'before ' },
          { type: 'thinking', text: '', redacted: true },
          { type: 'text', text: 'after' },
        ],
        stopReason: 'stop',
        errorMessage: null,
        reason: null,
        // The fixture's usage reports no cost, so the line carries tokens and no dollar figure.
        spend: { input: 1, output: 1, billedTokens: 2, costUsd: null },
      },
    ])
  })

  it('gives an assistant line the spend of its own answer, and no other line one', () => {
    const priced = entry(13, 'pi.assistant', {
      model: [
        {
          ...assistant([{ type: 'text', text: 'done' }]),
          usage: { ...USAGE, totalTokens: 3_000, cost: { ...USAGE.cost, input: 0.002, total: 0.002 } },
        },
      ],
    })
    const messages = chatMessages([entry(14, 'pi.user', { model: [user('hello')] }), priced])

    expect(messages[1]?.spend).toMatchObject({ input: 1, output: 1, billedTokens: 3_000, costUsd: 0.002 })
    expect(messages[0]?.spend).toBeUndefined()
  })

  it('keeps an assistant entry that contains only a tool call', () => {
    const messages = chatMessages([
      entry(8, 'pi.assistant', {
        model: [
          assistant([
            { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'README.md' } },
          ]),
        ],
      }),
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 8,
      role: 'assistant',
      text: '',
      blocks: [
        { type: 'toolCall', callId: 'call-1', name: 'read', arguments: '{"path":"README.md"}' },
      ],
    })
  })

  it('carries an assistant failure even when the answer has no content', () => {
    const messages = chatMessages([
      entry(9, 'pi.assistant', { model: [assistant([], 'error', 'provider disconnected')] }),
    ])

    expect(messages).toEqual([
      {
        id: 9,
        role: 'assistant',
        text: '',
        blocks: [],
        stopReason: 'error',
        errorMessage: 'provider disconnected',
        reason: null,
        spend: { input: 1, output: 1, billedTokens: 2, costUsd: null },
      },
    ])
  })

  it('projects compaction and reset entries as their own visible line kinds', () => {
    const messages = chatMessages([
      entry(10, CompactionEntry.kind, {
        model: [user('summary of the earlier context')],
        data: { reason: 'threshold' },
      }),
      entry(11, ResetEntry.kind, { model: [user('continue with this handoff')] }),
      entry(12, ResetEntry.kind),
    ])

    expect(messages).toEqual([
      {
        id: 10,
        role: 'compaction',
        text: 'summary of the earlier context',
        blocks: [{ type: 'text', text: 'summary of the earlier context' }],
        stopReason: null,
        errorMessage: null,
        reason: 'threshold',
      },
      {
        id: 11,
        role: 'reset',
        text: 'continue with this handoff',
        blocks: [{ type: 'text', text: 'continue with this handoff' }],
        stopReason: null,
        errorMessage: null,
        reason: null,
      },
      {
        id: 12,
        role: 'reset',
        text: '',
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
      },
    ])
  })

  it('projects a harness check run as its own line, not as words the person typed', () => {
    const messages = chatMessages([
      entry(13, TodoCheckEntry.kind, {
        model: [user('Checks failed for "Fix ERC wiring": erc (exit 3).')],
        data: {
          itemId: 2,
          title: 'Fix ERC wiring',
          passed: false,
          checks: [{ name: 'erc', passed: false, exitCode: 3 }],
        },
      }),
    ])

    expect(messages).toEqual([{
      id: 13,
      role: 'check',
      text: 'Checks failed for "Fix ERC wiring": erc (exit 3).',
      blocks: [{ type: 'text', text: 'Checks failed for "Fix ERC wiring": erc (exit 3).' }],
      stopReason: null,
      errorMessage: null,
      reason: null,
      check: {
        itemId: 2,
        title: 'Fix ERC wiring',
        passed: false,
        checks: [{ name: 'erc', passed: false, exitCode: 3 }],
      },
    }])
  })

  it('projects system prompt sections and tool changes as a context line', () => {
    const messages = chatMessages([
      entry(14, SystemEntry.kind, {
        model: [{
          role: 'system',
          content: '',
          sections: { 'cake-system': 'Base prompt', instructions: null },
          toolsAdded: [{ name: 'read', description: 'Read files', parameters: { type: 'object' } }],
          toolsRemoved: [{ name: 'write' }],
          timestamp: 0,
        }],
      }),
    ])

    expect(messages).toEqual([
      {
        id: 14,
        role: 'context',
        text: '',
        blocks: [],
        stopReason: null,
        errorMessage: null,
        reason: null,
        sections: [
          { key: 'cake-system', text: 'Base prompt' },
          { key: 'instructions', text: null },
        ],
        toolsAdded: ['read'],
        toolsRemoved: ['write'],
      },
    ])
  })

  it('gives user lines the same ordered block shape', () => {
    expect(chatMessages([entry(13, 'pi.user', { model: [user('hello')] })])).toEqual([
      {
        id: 13,
        role: 'user',
        text: 'hello',
        blocks: [{ type: 'text', text: 'hello' }],
        stopReason: null,
        errorMessage: null,
        reason: null,
      },
    ])
  })
})

describe('toolCalls', () => {
  it('joins a result to its call and retains the assistant entry id', () => {
    const calls = toolCalls([
      entry(20, 'pi.assistant', {
        model: [
          assistant([
            { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'README.md' } },
          ]),
        ],
      }),
      entry(21, 'pi.tool-result', {
        model: [
          {
            role: 'toolResult',
            toolCallId: 'call-1',
            toolName: 'read',
            content: [{ type: 'text', text: '# Cake' }],
            isError: false,
            timestamp: 1,
            durationMs: 12,
          },
        ],
      }),
    ])

    expect(calls).toEqual([
      {
        id: 'call-1',
        entryId: 20,
        name: 'read',
        arguments: '{"path":"README.md"}',
        status: 'ok',
        result: '# Cake',
        durationMs: 12,
        truncated: false,
        fullByteLength: Buffer.byteLength('{"path":"README.md"}') + Buffer.byteLength('# Cake'),
      },
    ])
  })

  it('clips stream text while reporting truncation and the full UTF-8 byte length', () => {
    const output = 'a'.repeat(4001)
    const calls = toolCalls([
      entry(30, 'pi.assistant', {
        model: [
          assistant([
            { type: 'toolCall', id: 'call-large', name: 'read', arguments: { path: output } },
          ]),
        ],
      }),
      entry(31, 'pi.tool-result', {
        model: [
          {
            role: 'toolResult',
            toolCallId: 'call-large',
            toolName: 'read',
            content: [{ type: 'text', text: output }],
            isError: false,
            timestamp: 1,
          },
        ],
      }),
    ])

    expect(calls[0]).toMatchObject({
      truncated: true,
      fullByteLength: Buffer.byteLength(JSON.stringify({ path: output })) + Buffer.byteLength(output),
      arguments: `${JSON.stringify({ path: output }).slice(0, 4000)}…`,
      result: `${output.slice(0, 4000)}…`,
    })
  })
})

describe('failedUpdate', () => {
  const frame = (): ThreadUpdate => ({
    title: 'A thread',
    sequence: 1,
    emittedAt: 1_000,
    messages: [
      {
        id: 1,
        role: 'assistant',
        text: 'half an answer',
        blocks: [{ type: 'text', text: 'half an answer' }],
        stopReason: null,
        errorMessage: null,
        reason: null,
      },
    ],
    tools: [],
    run: null,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 },
    context: null,
    live: {
      blocks: [{ type: 'text', text: 'half an answer' }],
      tools: [],
      turns: 2,
      compacting: 0,
      failure: null,
    },
    delegations: [],
    todos: { items: [], done: 0, total: 0, failingChecks: 0 },
    stop: null,
  })

  it('keeps the transcript and says why the run stopped', () => {
    const last = frame()
    const failure = new Error('Session failed after a storage error; close and reopen it')

    const failed = failedUpdate(last, failure, 9)

    // The reader keeps what it already had: only the run's own state changes.
    expect(failed.messages).toBe(last.messages)
    expect(failed.title).toBe(last.title)
    expect(failed.sequence).toBe(9)
    expect(failed.live).toEqual({
      blocks: [],
      tools: [],
      turns: 0,
      compacting: 0,
      failure: { reason: 'faulted', detail: failure.message },
    })
  })

  it('reports a failure that is not an Error as its text', () => {
    expect(failedUpdate(frame(), 'the store refused', 2).live.failure).toEqual({
      reason: 'faulted',
      detail: 'the store refused',
    })
  })
})
