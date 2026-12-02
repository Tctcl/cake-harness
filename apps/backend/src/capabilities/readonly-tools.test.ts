import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { TaskId, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import type { ExecutionEnv } from '@earendil-works/pi-durable/env'
import { posix as path } from 'node:path'
import { describe, expect, it } from 'vitest'

import { findTool, gitTool, grepTool, lsTool } from './readonly-tools.js'
import type { ReadonlyEnvironment } from './workspace-work.js'

const CONTEXT = BACKGROUND_CONTEXT
const ROOT = '/home/dev/workspace'

/**
 * A workspace environment that runs nothing: it echoes the argv it was given as its output, so a test can see which
 * command a tool built without needing a container.
 */
const environment = (): ReadonlyEnvironment => ({
  cwd: ROOT,
  async canonicalPath(target) {
    return { ok: true, value: path.resolve(ROOT, target) }
  },
  async listDir() {
    return { ok: true, value: [{ kind: 'file', path: 'index.ts', name: 'index.ts', size: 12, mtimeMs: 0 }] }
  },
  async exec(command, options) {
    const argv = Array.isArray(command) ? command : [command]
    options?.onOutput?.(`${argv.join(' ')}\n`, CONTEXT, { stream: 'stdout' })

    return { ok: true, value: { exitCode: 0 } }
  },
})

/** A tool api that records any job the tool tries to start, which none of these may do. */
const apiOf = (env: ReadonlyEnvironment | undefined): { api: ToolExecutionApi; started: JsonValue[] } => {
  const started: JsonValue[] = []
  const api = {
    callId: 'tool:1:abc',
    taskId: 3 as TaskId,
    env: env as ExecutionEnv | undefined,
    getTask: async () => ({ input: { kind: 'model' } }),
    createTask: async (_task: unknown, input: JsonValue) => {
      started.push(input)

      return 9 as TaskId
    },
  } as unknown as ToolExecutionApi

  return { api, started }
}

const outputText = (result: { readonly output?: ToolExecutionResult['output'] }): string =>
  (result.output ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

describe('the read-only workspace tools', () => {
  it('answers grep inline, with the command it ran', async () => {
    const { api, started } = apiOf(environment())
    const result = await grepTool.execute({ pattern: 'needle' }, api, CONTEXT)

    expect(result.isError).toBeUndefined()
    expect(outputText(result)).toContain('rg --line-number --no-heading')
    expect(started).toEqual([])
  })

  it('answers find inline', async () => {
    const { api, started } = apiOf(environment())
    const result = await findTool.execute({ name: '*.ts' }, api, CONTEXT)

    expect(outputText(result)).toContain('find --')
    expect(started).toEqual([])
  })

  it('answers ls inline from the directory listing', async () => {
    const { api, started } = apiOf(environment())
    const result = await lsTool.execute({}, api, CONTEXT)

    expect(outputText(result)).toBe('file\t12\tindex.ts\n')
    expect(started).toEqual([])
  })

  it('answers git inline', async () => {
    const { api, started } = apiOf(environment())
    const result = await gitTool.execute({ subcommand: 'status' }, api, CONTEXT)

    expect(outputText(result)).toContain('git --no-pager -c core.fsmonitor=false status')
    expect(started).toEqual([])
  })

  it('reports a conversation without a workspace environment', async () => {
    const { api } = apiOf(undefined)

    for (const result of [
      await grepTool.execute({ pattern: 'needle' }, api, CONTEXT),
      await findTool.execute({}, api, CONTEXT),
      await lsTool.execute({}, api, CONTEXT),
      await gitTool.execute({ subcommand: 'status' }, api, CONTEXT),
    ]) {
      expect(result.isError).toBe(true)
      expect(outputText(result)).toContain('This tool requires a workspace container')
    }
  })
})

describe('the read-only tool schemas', () => {
  it('offer no background option: they are quick, and a job would only add a round trip', () => {
    for (const tool of [grepTool, findTool, lsTool, gitTool]) {
      expect(Object.keys(tool.parameters.properties ?? {})).not.toContain('background')
    }
  })
})
