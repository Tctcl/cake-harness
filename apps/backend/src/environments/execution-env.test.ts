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
  environmentId: 'environment-1',
  durableConversationId: 42,
  overrides: { credentialId: null, modelId: null, thinkingLevel: null },
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

const target = { conversationId: 42 } as EnvTarget

const environment: DevEnvironment = {
  id: 'environment-1',
  name: 'Node',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: null,
  sshPort: 22_000,
  createdAt: new Date(0),
  updatedAt: new Date(0),
}

/** The options every case starts from: one thread, one environment, and a resolver that names it. */
const options = (overrides: Partial<ExecutionEnvironmentOptions> = {}) => {
  const start = vi.fn()
  const ensure = vi.fn()
  const value: ExecutionEnvironmentOptions = {
    threads: {
      findByConversation: async (id) => id === 42 ? thread : undefined,
      find: async (id) => id === thread.id ? thread : undefined,
    },
    delegations: { findByChildConversation: async () => undefined },
    environments: {
      find: async (id) => id === environment.id ? environment : undefined,
      start,
    },
    installer: { ensure },
    placeOf: async () => ({
      environmentId: environment.id,
      folder: environment.folder,
      root: environment.folder,
      path: environment.folder,
      project: undefined,
      areaPath: null,
    }),
    ...overrides,
  }

  return { value, start, ensure }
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
  it('returns undefined for a conversation with nowhere to run, without starting anything', async () => {
    const { value, start, ensure } = options({ placeOf: async () => undefined })
    const provider = createExecutionEnvironment(value)

    await expect(provider.open(target, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
    await provider.close()
  })

  it('treats a resolver that throws as nowhere, rather than failing the tool call', async () => {
    const { value, start } = options({
      placeOf: async () => {
        throw new Error('the project is gone')
      },
    })
    const provider = createExecutionEnvironment(value)

    await expect(provider.open(target, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(start).not.toHaveBeenCalled()
    await provider.close()
  })

  it('returns undefined when the durable conversation is not filed as a thread', async () => {
    const { value } = options()
    const provider = createExecutionEnvironment(value)

    await expect(provider.open({ conversationId: 999 } as EnvTarget, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    await provider.close()
  })

  it('resolves a child delegation to its parent conversation', async () => {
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
    const places: string[] = []
    const { value } = options({
      delegations: {
        findByChildConversation: async (id) => id === delegation.childConversationId ? delegation : undefined,
      },
      // The parent's thread is what is asked, so a worktree path from the delegation is the only cwd that arrives.
      placeOf: async (asked) => {
        places.push(asked.projectId ?? 'none')

        return {
          environmentId: environment.id,
          folder: environment.folder,
          root: environment.folder,
          path: environment.folder,
          project: undefined,
          areaPath: null,
        }
      },
    })
    const provider = createExecutionEnvironment(value)

    // No daemon is reachable from a unit test, so the connect failure is the proof the parent was resolved at all.
    await expect(provider.open(
      { conversationId: 99, cwd: delegation.worktreePath ?? undefined } as EnvTarget,
      BACKGROUND_CONTEXT,
    )).rejects.toThrow()
    expect(places).toEqual(['none'])
    await provider.close()
  })

  it('opens an environment by id for the file browser, and refuses an unknown one without starting it', async () => {
    const known = options()
    const provider = createExecutionEnvironment(known.value)
    await expect(provider.openEnvironment('environment-1', undefined, BACKGROUND_CONTEXT)).rejects.toThrow()
    expect(known.start).toHaveBeenCalled()

    const unknown = options()
    const other = createExecutionEnvironment(unknown.value)
    await expect(other.openEnvironment('nope', undefined, BACKGROUND_CONTEXT)).resolves.toBeUndefined()
    expect(unknown.start).not.toHaveBeenCalled()
    await provider.close()
    await other.close()
  })
})
