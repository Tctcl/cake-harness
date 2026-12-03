import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { Connection } from '@earendil-works/pi-env'
import type { EnvTarget } from '@earendil-works/pi-durable'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createExecutionEnvironment,
  forgetConnection,
  ObservedConnection,
  WorkspaceUnresponsiveError,
} from './execution-env.js'
import type { CachedEnvironment, ExecutionEnvironmentOptions } from './execution-env.js'
import type { DevEnvironment } from './environment-repository.js'
import type { ChatThread } from '../threads/thread-repository.js'
import { EMPTY_APPROVAL_POLICY } from '../approvals/policy.js'
import type { Workspace } from '../workspaces/workspace-repository.js'
import type { DelegationRecord } from '../delegations/delegation-repository.js'

const thread: ChatThread = {
  id: 'thread-1',
  title: null,
  titleSource: 'auto',
  autoTitleEntryId: null,
  workspaceId: 'workspace-1',
  agentId: 'agent-1',
  projectId: null,
  areaId: null,
  durableConversationId: 42,
  overrides: { credentialId: null, modelId: null, thinkingLevel: null },
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

const workspace = (isDefault: boolean): Workspace => ({
  id: 'workspace-1',
  name: 'Workspace',
  description: '',
  isDefault,
  allowAll: true,
  archivedAt: null,
  position: 0,
  approvalPolicy: EMPTY_APPROVAL_POLICY,
  createdAt: new Date(0),
  updatedAt: new Date(0),
})

const target = { conversationId: 42 } as EnvTarget

const options = (
  current: Workspace,
  attached: readonly DevEnvironment[],
  delegation?: DelegationRecord,
) => {
  const start = vi.fn()
  const ensure = vi.fn()
  const value: ExecutionEnvironmentOptions = {
    threads: {
      findByConversation: async (id) => id === 42 ? thread : undefined,
      find: async (id) => id === thread.id ? thread : undefined,
    },
    workspaces: { find: async () => current },
    delegations: { findByChildConversation: async (id) => id === delegation?.childConversationId ? delegation : undefined },
    environments: {
      ofWorkspace: async () => [...attached],
      start,
    },
    installer: { ensure },
  }

  return { value, start, ensure }
}

const attachedEnvironment: DevEnvironment = {
  id: 'environment-1',
  name: 'General',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: null,
  sshPort: 22_000,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

describe('ObservedConnection', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('calls a daemon that stops answering dead, and fails the next request with what happened', async () => {
    vi.useFakeTimers()
    const onLost = vi.fn()
    // A probe that never answers is a daemon whose pipe is open and whose process is gone.
    const connection = new ObservedConnection(
      { command: [process.execPath, '-e', ''] },
      onLost,
      () => () => new Promise(() => undefined),
    )
    const closed = vi.spyOn(connection, 'close')

    await vi.advanceTimersByTimeAsync(10_000 * 3 + 5000 * 3)

    expect(onLost).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalled()
    // The next tool call says what happened instead of hanging on a connection that will never answer.
    await expect(connection.request('lstat', { path: '/' })).rejects.toBeInstanceOf(WorkspaceUnresponsiveError)
  })

  it('leaves a daemon that answers alone, however quiet the command it is running', async () => {
    vi.useFakeTimers()
    const onLost = vi.fn()
    const probe = vi.fn(() => Promise.resolve({}))
    const connection = new ObservedConnection(
      { command: [process.execPath, '-e', ''] },
      onLost,
      () => probe,
    )

    await vi.advanceTimersByTimeAsync(10_000 * 5)

    expect(probe.mock.calls.length).toBeGreaterThanOrEqual(5)
    expect(onLost).not.toHaveBeenCalled()
    connection.close()
  })
})

describe('forgetConnection', () => {
  const fake = (): CachedEnvironment => ({ connection: { close: vi.fn() } as unknown as Connection })

  it('evicts the connection it was given and closes it', () => {
    const cached = new Map<string, CachedEnvironment>()
    const entry = fake()
    cached.set('environment-1', entry)

    forgetConnection(cached, 'environment-1', entry)

    expect(cached.has('environment-1')).toBe(false)
    expect(entry.connection.close).toHaveBeenCalledOnce()
  })

  it('does not evict a connection that already replaced the dead one', () => {
    const cached = new Map<string, CachedEnvironment>()
    const dead = fake()
    const successor = fake()
    cached.set('environment-1', successor)

    forgetConnection(cached, 'environment-1', dead)

    expect(cached.get('environment-1')).toBe(successor)
    expect(successor.connection.close).not.toHaveBeenCalled()
  })
})

describe('createExecutionEnvironment', () => {
  it('returns undefined for General even with an environment, without starting its container', async () => {
    const { value, start, ensure } = options(workspace(true), [attachedEnvironment])
    const provider = createExecutionEnvironment(value)

    await expect(provider.open(target, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
    await provider.close()
  })

  it('returns undefined for a workspace without an environment', async () => {
    const { value, start, ensure } = options(workspace(false), [])
    const provider = createExecutionEnvironment(value)

    await expect(provider.open(target, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
    await provider.close()
  })

  it('returns undefined when the durable conversation is not filed as a thread', async () => {
    const { value } = options(workspace(false), [])
    const provider = createExecutionEnvironment(value)

    await expect(provider.open({ conversationId: 999 } as EnvTarget, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    await provider.close()
  })

  it('resolves a child delegation to its parent workspace without treating it as a chat thread', async () => {
    const delegation: DelegationRecord = {
      id: 'delegation-1',
      parentThreadId: thread.id,
      parentConversationId: 42,
      parentTaskId: 7,
      parentCallId: 'call-1',
      subagentId: 'subagent-1',
      subagentName: 'Reviewer',
      childConversationId: 99,
      status: 'running',
      todoItemId: null,
      worktreePath: '/home/dev/workspace/.cake/worktrees/delegation-1',
      worktreeBranch: 'cake/delegation-1',
      resultSummary: null,
      startedAt: new Date(0),
      finishedAt: null,
    }
    const { value, start } = options(workspace(false), [], delegation)
    const provider = createExecutionEnvironment(value)

    await expect(provider.open({ conversationId: 99, cwd: delegation.worktreePath ?? undefined } as EnvTarget, BACKGROUND_CONTEXT))
      .resolves.toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    await provider.close()
  })

  it('opens by workspace for the file browser, and refuses General and an unknown id the same way', async () => {
    const general = createExecutionEnvironment(options(workspace(true), [attachedEnvironment]).value)
    await expect(general.openWorkspace('workspace-1', BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    await general.close()

    const unknown = options(workspace(false), [attachedEnvironment])
    const provider = createExecutionEnvironment({ ...unknown.value, workspaces: { find: async () => undefined } })
    await expect(provider.openWorkspace('nope', BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(unknown.start).not.toHaveBeenCalled()
    await provider.close()
  })
})
