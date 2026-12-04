import { openProcess } from '@earendil-works/pi-env'
import type { Connection } from '@earendil-works/pi-env'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { RemoteExecutionEnv } from '@earendil-works/pi-env'

import type { McpChannel } from './client.js'
import type { StdioProcess } from './stdio-channel.js'
import { createStdioChannel } from './stdio-channel.js'

/** Where a server's process starts when the row names no directory: the same place the agent's own tools start. */
export const WORKSPACE_CWD = '/home/dev/workspace'

/**
 * The daemon connection behind a workspace environment, when there is one. Only a pi-env-backed environment can start a
 * process, so a nil environment (General, or a workspace without a container) answers `undefined` rather than a guess.
 */
export const connectionOf = (env: ExecutionEnv | undefined): Connection | undefined =>
  env instanceof RemoteExecutionEnv ? env.connection : undefined

export interface DaemonProcessOptions {
  /** Program and arguments, run without a shell. */
  readonly argv: readonly string[]
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
}

/**
 * An MCP server started inside the workspace container. It belongs to that workspace: the row's `cwd` and `env` describe
 * the container, and the process dies with it — the daemon kills the whole process group on exit or loss of connection.
 */
export const openDaemonStdio = async (
  connection: Connection,
  options: DaemonProcessOptions,
): Promise<{ readonly channel: McpChannel; readonly pid: number }> => {
  // The channel exists before the program does, because the daemon takes its output handlers when it is started.
  const holder: { program: StdioProcess | undefined } = { program: undefined }
  const channel = createStdioChannel({
    write: (data) => {
      holder.program?.write(data)
    },
    closeStdin: () => {
      holder.program?.closeStdin()
    },
    close: () => {
      holder.program?.close()
    },
  })
  const started = await openProcess(connection, {
    cwd: options.cwd === undefined || options.cwd === '' ? WORKSPACE_CWD : options.cwd,
    argv: [...options.argv],
    env: { ...options.env },
    onStdout: (bytes) => {
      channel.receiveStdout(bytes)
    },
    onStderr: (bytes) => {
      channel.receiveStderr(bytes)
    },
  })
  holder.program = started
  void started.exited.then(
    (code) => {
      channel.receiveExit(code)
    },
    () => {
      channel.receiveExit(-1)
    },
  )

  return { channel, pid: started.pid }
}
