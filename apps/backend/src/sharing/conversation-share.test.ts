import { describe, expect, it } from 'vitest'

import type { ChatMessage, ToolCallView } from '../agent.js'
import type { ArtifactSummary } from '../artifacts/api.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import { conversationShareSource } from './conversation-share.js'

const message = (overrides: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'role'>): ChatMessage => ({
  text: '',
  blocks: [],
  stopReason: null,
  errorMessage: null,
  reason: null,
  ...overrides,
})

const call = (overrides: Partial<ToolCallView> = {}): ToolCallView => ({
  id: 'call-1',
  entryId: 2,
  name: 'bash',
  arguments: '{"command":"pnpm build"}',
  status: 'error',
  result: 'error TS2304',
  durationMs: 1200,
  truncated: false,
  fullByteLength: 22,
  ...overrides,
})

const delegation = (overrides: Partial<DelegationRecord> = {}): DelegationRecord => ({
  id: '6e5f4a3b-2c1d-4e5f-8a9b-0c1d2e3f4a5b',
  parentThreadId: '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f',
  parentConversationId: 1,
  parentTaskId: 1,
  parentCallId: 'call-1',
  subagentId: '7f6a5b4c-3d2e-4f60-9b1c-2d3e4f5a6b7c',
  subagentName: 'Reviewer',
  childConversationId: 2,
  status: 'done',
  worktreePath: '/home/dev/workspace/.cake/subagents/one',
  worktreeBranch: 'cake/reviewer',
  resultSummary: 'nothing to report',
  todoItemId: null,
  startedAt: new Date('2026-01-01T00:00:00.000Z'),
  finishedAt: new Date('2026-01-01T00:01:00.000Z'),
  ...overrides,
})

const artifact = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f',
  name: 'build.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 1024,
  callId: 'call-1',
  createdBy: 'agent',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const sourceOf = async (
  overrides: Partial<Parameters<typeof conversationShareSource>[0]> = {},
) =>
  await conversationShareSource({
    messages: [
      message({ id: 1, role: 'user', text: 'Look at the build' }),
      message({
        id: 2,
        role: 'assistant',
        text: 'It failed.',
        blocks: [
          { type: 'thinking', text: 'secret reasoning', redacted: false },
          { type: 'toolCall', callId: 'call-1', name: 'bash', arguments: '{"command":"pnpm build"}' },
          { type: 'text', text: 'It failed.' },
        ],
      }),
    ],
    tools: [call()],
    truncated: false,
    delegations: [],
    artifacts: [],
    childMessages: async () => [],
    ...overrides,
  })

describe('a conversation as one share source', () => {
  it('keeps the words and drops the thinking behind them', async () => {
    const source = await sourceOf()

    expect(source.messages).toEqual([
      { id: 1, role: 'user', text: 'Look at the build' },
      { id: 2, role: 'assistant', text: 'It failed.' },
    ])
    expect(JSON.stringify(source.messages)).not.toContain('secret reasoning')
  })

  it('carries the tool traffic with the entry that made each call, and nothing a page cannot use', async () => {
    const source = await sourceOf()

    expect(source.tools).toEqual([
      {
        entryId: 2,
        name: 'bash',
        arguments: '{"command":"pnpm build"}',
        result: 'error TS2304',
        status: 'error',
        truncated: false,
      },
    ])
    expect(JSON.stringify(source.tools)).not.toContain('durationMs')
    expect(JSON.stringify(source.tools)).not.toContain('fullByteLength')
  })

  it('reads every sub agent’s own transcript, and keeps its worktree and parent out of the share', async () => {
    const source = await sourceOf({
      delegations: [delegation()],
      childMessages: async () => [{ id: 9, role: 'assistant', text: 'Looks fine to me.' }],
    })

    expect(source.subagents).toEqual([
      {
        name: 'Reviewer',
        status: 'done',
        messages: [{ id: 9, role: 'assistant', text: 'Looks fine to me.' }],
      },
    ])
    expect(JSON.stringify(source)).not.toContain('/home/dev/workspace')
    expect(JSON.stringify(source.subagents)).not.toContain('childConversationId')
  })

  it('keeps the child’s messages in the order the delegations were made', async () => {
    const source = await sourceOf({
      delegations: [delegation(), delegation({ subagentName: 'Test writer', status: 'failed' })],
      childMessages: async (one) => [{ id: 10, role: 'assistant', text: `${one.subagentName} was here` }],
    })

    expect(source.subagents.map((one) => [one.name, one.messages[0]?.text])).toEqual([
      ['Reviewer', 'Reviewer was here'],
      ['Test writer', 'Test writer was here'],
    ])
  })

  it('names each file by what its bytes are, without the call or the owner', async () => {
    const source = await sourceOf({ artifacts: [artifact()] })

    expect(source.artifacts).toEqual([
      { id: '4c3d2e5f-6a7b-4c9d-8e1f-2a3b4c5d6e7f', name: 'build.png', mimeType: 'image/png', size: 1024, kind: 'image' },
    ])
    expect(JSON.stringify(source.artifacts)).not.toContain('callId')
  })

  it('says when the transcript was cut at its ceiling', async () => {
    expect((await sourceOf({ truncated: true })).truncated).toBe(true)
  })
})
