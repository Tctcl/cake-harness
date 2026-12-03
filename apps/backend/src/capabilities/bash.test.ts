import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { TaskId, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createBashTool } from './bash.js'

const CONTEXT = BACKGROUND_CONTEXT

/** The tool as the process builds it; the trailer itself is the settings' business, tested where it is derived. */
const bashTool = createBashTool({ coAuthor: async () => undefined })

/**
 * A tool api that answers what the tool asks of it, and records any job it starts. `nested` is how a code mode script
 * appears: the call's own task is the parent's, not the model's.
 */
const apiOf = (
  options: { readonly env?: NodeExecutionEnv; readonly nested?: boolean },
): { api: ToolExecutionApi; started: JsonValue[] } => {
  const started: JsonValue[] = []

  const api = {
    callId: 'tool:1:abc',
    taskId: 3 as TaskId,
    env: options.env,
    getTask: async () => ({ input: { kind: options.nested === true ? 'nested' : 'model' } }),
    createTask: async (_task: unknown, input: JsonValue) => {
      started.push(input)

      return 9 as TaskId
    },
  } as unknown as ToolExecutionApi

  return { api, started }
}

const outputText = (result: { readonly output?: ToolExecutionResult['output'] }): string =>
  (result.output ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

let workspace = ''
let env: NodeExecutionEnv

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'cake-bash-tool-'))
  env = new NodeExecutionEnv({ cwd: workspace })
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('bash without background', () => {
  it('waits for the command and returns its output, exactly as an ordinary tool does', async () => {
    const { api, started } = apiOf({ env })
    const result = await bashTool.execute({ command: 'printf hi' }, api, CONTEXT)

    expect(outputText(result)).toBe('hi')
    expect(result.isError).toBeUndefined()
    // The call did the work itself: nothing was handed to a job.
    expect(started).toEqual([])
  })

  it('turns a nonzero exit into an error result that still carries the output', async () => {
    const { api, started } = apiOf({ env })
    const result = await bashTool.execute({ command: 'printf trouble >&2; exit 3' }, api, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('trouble')
    expect(started).toEqual([])
  })

  it('honours the timeout it was given', async () => {
    const { api } = apiOf({ env })
    const result = await bashTool.execute({ command: 'sleep 5', timeout: 0.2 }, api, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('timed out after 0.2s')
  }, 20_000)

  it('reports a conversation without a workspace environment', async () => {
    const { api } = apiOf({})
    const result = await bashTool.execute({ command: 'printf hi' }, api, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('no workspace environment')
  })
})

describe('bash with background', () => {
  it('starts a job and answers with its id instead of the command output', async () => {
    const { api, started } = apiOf({ env })
    const result = await bashTool.execute({ command: 'printf hi', timeout: 30, background: true }, api, CONTEXT)

    expect(outputText(result)).toContain('Started background job 9: bash: printf hi')
    expect(result.isError).toBeUndefined()
    // The job carries the command, not the flag that made it one.
    expect(started).toEqual([{ tool: 'bash', label: 'bash: printf hi', args: { command: 'printf hi', timeout: 30 } }])
  })

  it('runs inline when a program asked for it, because a job id is no use to a program', async () => {
    const { api, started } = apiOf({ env, nested: true })
    const result = await bashTool.execute({ command: 'printf nested-output', background: true }, api, CONTEXT)

    expect(outputText(result)).toBe('nested-output')
    expect(started).toEqual([])
  })

  it('refuses to start a job without a workspace environment', async () => {
    const { api, started } = apiOf({})
    const result = await bashTool.execute({ command: 'printf hi', background: true }, api, CONTEXT)

    expect(result.isError).toBe(true)
    expect(outputText(result)).toContain('no workspace environment')
    expect(started).toEqual([])
  })
})

describe('the bash schema', () => {
  it('defaults background to false, so the model has to ask for one', () => {
    expect(bashTool.parameters.properties?.['background']).toMatchObject({ type: 'boolean', default: false })
  })
})

describe('the co-author a run adds', () => {
  const trailer = 'Cake <cake@example.com>'
  const withCoAuthor = createBashTool({ coAuthor: async () => trailer })

  it('is in the environment of the command, where the image hook reads it', async () => {
    const { api } = apiOf({ env })
    const result = await withCoAuthor.execute({ command: 'printf %s "$CAKE_CO_AUTHOR"' }, api, CONTEXT)

    expect(outputText(result)).toBe(trailer)
  })

  it('points git at the image’s hook shims from the same environment, so no repository config is touched', async () => {
    const { api } = apiOf({ env })
    const result = await withCoAuthor.execute(
      { command: 'printf %s "$GIT_CONFIG_COUNT $GIT_CONFIG_KEY_0=$GIT_CONFIG_VALUE_0"' },
      api,
      CONTEXT,
    )

    expect(outputText(result)).toBe('1 core.hooksPath=/usr/local/share/cake/git-hooks')
  })

  it('travels with a job, which runs in another task with its own environment', async () => {
    const { api, started } = apiOf({ env })
    await withCoAuthor.execute({ command: 'printf hi', background: true }, api, CONTEXT)

    expect(started).toEqual([
      { tool: 'bash', label: 'bash: printf hi', args: { command: 'printf hi' }, coAuthor: trailer },
    ])
  })
})
