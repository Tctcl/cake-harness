import { fileURLToPath } from 'node:url'

import type { Context } from '@earendil-works/chord/context'
import { Connection, RemoteExecutionEnv, isConnectionLost } from '@earendil-works/pi-env'
import type { Reply } from '@earendil-works/pi-env'
import type { EnvTarget } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'

import type { EnvironmentApi } from './api.js'
import type { DaemonInstaller } from './daemon-installer.js'
import { watchLiveness } from './liveness.js'
import type { Liveness } from './liveness.js'
import type { ThreadPlace, ThreadPlaceThread } from './thread-environment.js'
import type { ThreadRepository } from '../threads/thread-repository.js'
import type { DelegationRepository } from '../delegations/delegation-repository.js'

/** The failure a tool sees when the daemon stopped answering probes: the request's outcome is unknown, not refused. */
export class WorkspaceUnresponsiveError extends Error {
  constructor(cause?: unknown) {
    super('environment container stopped responding', { cause })
    this.name = 'WorkspaceUnresponsiveError'
  }
}

export interface CachedEnvironment {
  readonly connection: Connection
}

/**
 * The cheapest round trip the protocol offers, on a path every environment image has: any answer at all means the daemon
 * is still there, and the frame queue is not blocked behind the request that is being watched.
 */
const daemonProbe = (connection: Connection) => (): Promise<unknown> => connection.request('lstat', { path: '/' })

/**
 * A daemon connection that also watches whether the daemon is still there. Nothing here times a command: a quiet
 * `sleep 600` answers nothing for ten minutes and is legitimate, so duration is the wrong signal. A daemon that stops
 * answering a cheap request is the right one: the connection is closed, the provider forgets it, the request in flight
 * fails with a message that says what happened, and the next tool call reconnects.
 */
export class ObservedConnection extends Connection {
  readonly #onLost: () => void
  readonly #liveness: Liveness
  #unresponsive = false

  constructor(
    options: ConstructorParameters<typeof Connection>[0],
    onLost: () => void,
    probe: (connection: Connection) => () => Promise<unknown> = daemonProbe,
  ) {
    super(options)
    this.#onLost = onLost
    this.#liveness = watchLiveness(probe(this), () => {
      this.#declareUnresponsive()
    })
  }

  override async request(...args: Parameters<Connection['request']>): Promise<Reply> {
    if (this.#unresponsive) throw new WorkspaceUnresponsiveError()

    try {
      return await super.request(...args)
    } catch (error) {
      // Closing the connection rejects what was in flight with `pi-env connection lost`. The reason is not the closure,
      // it is the silence before it, so the caller is told the one thing it can act on.
      if (this.#unresponsive) throw new WorkspaceUnresponsiveError(error)
      if (isConnectionLost(error)) this.#onLost()
      throw error
    }
  }

  override async close(): Promise<void> {
    this.#liveness.stop()
    await super.close()
  }

  #declareUnresponsive(): void {
    this.#unresponsive = true
    dropConnection(this)
    this.#onLost()
  }
}

/**
 * Stop using a connection that stopped working: the next tool call builds a new one rather than reusing a dead one. A
 * connection that was already replaced must not evict its successor, which is what the identity check is for.
 */
export const forgetConnection = (
  cached: Map<string, CachedEnvironment>,
  environmentId: string,
  entry: CachedEnvironment,
): void => {
  if (cached.get(environmentId) === entry) cached.delete(environmentId)
  dropConnection(entry.connection)
}

/**
 * Close a connection nobody uses any more without waiting for it. pi-env 1.9 made `close` async; a connection being
 * dropped has nothing left to report, so a failed close changes nothing for the caller that dropped it.
 */
const dropConnection = (connection: Connection): void => {
  connection.close().catch(() => undefined)
}

export interface ExecutionEnvironmentOptions {
  readonly threads: Pick<ThreadRepository, 'findByConversation' | 'find'>
  readonly delegations: Pick<DelegationRepository, 'findByChildConversation'>
  readonly environments: Pick<EnvironmentApi, 'find' | 'start'>
  readonly installer: DaemonInstaller
  /**
   * Where a conversation runs. Injected rather than read here, so this module knows nothing about projects or folders:
   * it opens the environment the resolver named, at the directory the resolver named.
   */
  readonly placeOf: (thread: ThreadPlaceThread) => Promise<ThreadPlace | undefined>
}

/** What resolving an environment needs: the conversation, and the directory its tools start in. */
export type EnvironmentTarget = Pick<EnvTarget, 'conversationId' | 'cwd'>

export interface ExecutionEnvironmentProvider {
  open(target: EnvironmentTarget, context: Context): Promise<ExecutionEnv | undefined>
  /**
   * The same environment, reached by id instead of conversation: the file browser has no conversation to start from,
   * and provisioning a project runs before its first thread. A stopped or unknown environment starts like any other.
   */
  openEnvironment(environmentId: string, cwd: string | undefined, context: Context): Promise<ExecutionEnv | undefined>
  close(): Promise<void>
}

// tsx leaves this module's URL ending in .ts; tsc rewrites the specifier to .js. Node 26 runs the source bridge directly.
const bridgePath = (): string => {
  const extension = fileURLToPath(import.meta.url).endsWith('.ts') ? 'ts' : 'js'

  return fileURLToPath(new URL(`./daemon-bridge.${extension}`, import.meta.url))
}

/** One lazily-started daemon connection per environment, shared by every conversation and tool call in it. */
export const createExecutionEnvironment = (
  options: ExecutionEnvironmentOptions,
): ExecutionEnvironmentProvider => {
  const cached = new Map<string, CachedEnvironment>()
  const opening = new Map<string, Promise<CachedEnvironment>>()
  let closed = false

  const connect = async (environmentId: string, context: Context): Promise<CachedEnvironment> => {
    // EnvironmentApi.start owns ensureRunning and setContainer: a replaced container never leaves this cache using its old id.
    const started = await options.environments.start(environmentId)
    if (started === undefined || started.containerId === null) {
      throw new Error(`environment ${environmentId} has no running container`)
    }
    const daemonPath = await options.installer.ensure(started.containerId)
    const connection = new ObservedConnection(
      { command: [process.execPath, bridgePath(), started.containerId, daemonPath] },
      () => {
        forgetConnection(cached, environmentId, entry)
      },
    )
    const entry: CachedEnvironment = { connection }

    try {
      // This performs the PI-ENV token sync and hello before a tool can see the environment.
      await connection.info(context.abortSignal)
      if (closed) throw new Error('the execution environment provider is closed')
      cached.set(environmentId, entry)
      return entry
    } catch (error) {
      dropConnection(connection)
      throw error
    }
  }

  const forEnvironment = (environmentId: string, context: Context): Promise<CachedEnvironment> => {
    const existing = cached.get(environmentId)
    if (existing !== undefined) return Promise.resolve(existing)
    const pending = opening.get(environmentId)
    if (pending !== undefined) return pending

    const created = connect(environmentId, context)
    opening.set(environmentId, created)
    void created.finally(() => {
      if (opening.get(environmentId) === created) opening.delete(environmentId)
    }).catch(() => {
      // The caller receives the connection failure; this handler only keeps the bookkeeping promise from being unhandled.
    })

    return created
  }

  /** The environment's container, with `cwd` as the directory its tools start in. */
  const openIn = async (
    environmentId: string,
    cwd: string,
    context: Context,
  ): Promise<ExecutionEnv | undefined> => {
    if ((await options.environments.find(environmentId)) === undefined) return undefined
    const { connection } = await forEnvironment(environmentId, context)

    // cwd is per conversation, not per container: a shared mutable env would race parallel worktree delegations.
    return new RemoteExecutionEnv({ connection, id: `pi-env:${environmentId}`, cwd })
  }

  return {
    async open(target, context) {
      if (closed) return undefined
      const direct = await options.threads.findByConversation(Number(target.conversationId))
      const delegation = direct === undefined
        ? await options.delegations.findByChildConversation(Number(target.conversationId))
        : undefined
      const thread = direct ?? (delegation === undefined
        ? undefined
        : await options.threads.find(delegation.parentThreadId))
      if (thread === undefined) return undefined

      // No place means nowhere: only environment-free tools run, and nothing is started here.
      const place = await options.placeOf(thread).catch(() => undefined)
      if (place === undefined) return undefined

      return openIn(place.environmentId, target.cwd ?? place.path, context)
    },

    async openEnvironment(environmentId, cwd, context) {
      if (closed) return undefined
      const environment = await options.environments.find(environmentId)
      if (environment === undefined) return undefined

      return openIn(environmentId, cwd ?? environment.folder, context)
    },

    async close() {
      closed = true
      await Promise.allSettled(opening.values())
      await Promise.allSettled([...cached.values()].map(({ connection }) => connection.close()))
      cached.clear()
    },
  }
}
