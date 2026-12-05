import { describe, expect, it } from 'vitest'

import type { LiveActivity } from '../live-activity.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'
import type { TodoItem } from '../threads/conversation-todos.js'
import type { ChatThread } from '../threads/thread-repository.js'
import type { ProjectItem } from './item-repository.js'
import type { ProjectArea } from './project-repository.js'
import { buildOverview, conversationStatus } from './overview.js'

const activity = (overrides: Partial<LiveActivity> = {}): LiveActivity => ({
  blocks: [],
  tools: [],
  turns: 0,
  compacting: 0,
  failure: null,
  ...overrides,
})

const threadOf = (overrides: Partial<ChatThread> = {}): ChatThread => ({
  id: 'thread-1',
  title: 'Fix the KV cache path',
  titleSource: 'auto',
  autoTitleEntryId: null,
  agentId: 'agent-1',
  projectId: 'project-1',
  areaId: null,
  environmentId: null,
  durableConversationId: 1,
  permissionMode: 'ask',
  overrides: { modelId: null, thinkingLevel: null },
  archivedAt: null,
  createdAt: new Date('2026-02-01T09:00:00.000Z'),
  updatedAt: new Date('2026-02-11T12:00:00.000Z'),
  ...overrides,
})

const todoOf = (id: number, status: TodoItem['status']): TodoItem => ({
  id,
  position: id,
  title: `item ${String(id)}`,
  detail: '',
  status,
  checks: [],
  results: {},
  verifiedEntry: null,
  verifiedAt: null,
  delegationId: null,
  startedAt: null,
  finishedAt: null,
  outcome: '',
})

const itemOf = (overrides: Partial<ProjectItem> = {}): ProjectItem => ({
  id: 'item-1',
  projectId: 'project-1',
  areaId: null,
  kind: 'goal',
  status: 'open',
  title: 'Ship 0.2',
  body: '',
  threadId: null,
  externalUrl: null,
  metadata: {},
  createdByAgentId: null,
  createdAt: new Date('2026-02-10T09:00:00.000Z'),
  updatedAt: new Date('2026-02-10T09:00:00.000Z'),
  closedAt: null,
  ...overrides,
})

const area: ProjectArea = {
  id: 'area-1',
  projectId: 'project-1',
  name: 'Backend',
  slug: 'backend',
  path: 'apps/backend',
  createdAt: new Date('2026-02-01T09:00:00.000Z'),
}

const delegation = (status: DelegationRecord['status']): DelegationRecord => ({
  id: `delegation-${status}`,
  parentThreadId: 'thread-1',
  parentConversationId: 1,
  parentTaskId: 1,
  parentCallId: 'call-1',
  subagentId: 'subagent-1',
  subagentName: 'Reviewer',
  childConversationId: 2,
  status,
  worktreePath: null,
  worktreeBranch: null,
  resultSummary: null,
  todoItemId: null,
  startedAt: new Date('2026-02-11T11:00:00.000Z'),
  finishedAt: null,
})

describe('conversationStatus', () => {
  it('reads the live document: idle, running or parked on a person', () => {
    expect(conversationStatus(undefined)).toBe('idle')
    expect(conversationStatus(activity())).toBe('idle')
    expect(conversationStatus(activity({ turns: 1 }))).toBe('running')
    expect(conversationStatus(activity({ compacting: 1 }))).toBe('running')
    expect(conversationStatus(activity({ blocks: [{ type: 'text', text: 'working' }] }))).toBe('running')
    // A call parked on ask_user is waiting for the person, not working for them.
    expect(conversationStatus(activity({
      tools: [{
        id: 'call-1',
        name: 'ask_user',
        status: 'waiting',
        output: null,
        droppedBytes: 0,
        droppedLines: 0,
        diagnostics: [],
        approval: null,
        question: { text: 'Which branch?', options: [], allowFreeText: true },
      }],
    }))).toBe('waiting')
  })
})

describe('buildOverview', () => {
  it('shows the conversations with their own counts and the lanes with the items of their kind', () => {
    const overview = buildOverview({
      project: {
        id: 'project-1',
        name: 'chord-postgres',
        folder: 'chord-postgres',
        remoteUrl: null,
        defaultBranch: 'main',
      },
      areas: [area],
      threads: [{ ...threadOf(), areaId: area.id }, threadOf({ id: 'thread-2', durableConversationId: 2 })],
      items: [
        itemOf(),
        itemOf({ id: 'item-2', kind: 'test', status: 'failing', title: 'kv cache', areaId: area.id }),
        itemOf({ id: 'item-3', kind: 'test', status: 'ok', title: 'lint' }),
        itemOf({ id: 'item-4', kind: 'idea', status: 'open', title: 'Maybe SQLite' }),
        itemOf({ id: 'item-5', kind: 'goal', status: 'done', title: 'Old goal' }),
      ],
      agentNames: new Map([['agent-1', 'Build']]),
      activity: new Map([
        ['1', activity({ turns: 2 })],
        ['2', activity()],
      ]),
      todos: new Map<string, readonly TodoItem[]>([
        ['1', [todoOf(1, 'done'), todoOf(2, 'pending')]],
        ['2', []],
      ]),
      delegations: new Map([['thread-1', [delegation('running'), delegation('done')]]]),
    })

    expect(overview.project.areaCount).toBe(1)
    expect(overview.conversations).toEqual([
      {
        threadId: 'thread-1',
        title: 'Fix the KV cache path',
        agentName: 'Build',
        areaName: 'Backend',
        status: 'running',
        lastActivityAt: '2026-02-11T12:00:00.000Z',
        todos: { done: 1, total: 2 },
        subagents: { running: 1, total: 2 },
      },
      expect.objectContaining({ threadId: 'thread-2', areaName: null, status: 'idle' }),
    ])
    // A finished goal leaves the lane; a passing test still shows, because the latest result is the state.
    expect(overview.items.goals.map((item) => item.id)).toEqual(['item-1'])
    expect(overview.items.tests.map((item) => `${item.title}:${item.status}`)).toEqual([
      'kv cache:failing',
      'lint:ok',
    ])
    expect(overview.items.ideas.map((item) => item.id)).toEqual(['item-4'])
    expect(overview.items.backlog).toEqual([])
  })

  it('names the area and the agent that wrote an item when there is one', () => {
    const overview = buildOverview({
      project: {
        id: 'project-1',
        name: 'chord-postgres',
        folder: 'chord-postgres',
        remoteUrl: null,
        defaultBranch: 'main',
      },
      areas: [area],
      threads: [],
      items: [itemOf({ areaId: area.id, createdByAgentId: 'agent-1' })],
      agentNames: new Map([['agent-1', 'Build']]),
      activity: new Map(),
      todos: new Map(),
      delegations: new Map(),
    })

    expect(overview.items.goals[0]).toMatchObject({ areaName: 'Backend', createdBy: 'Build' })
  })
})
