import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { JsonValue } from '@earendil-works/chord/json'
import type { TaskId, TaskRecord } from '@earendil-works/pi-durable'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { calledByTool, startJob } from './start-job.js'
import { runJob } from './job-work.js'

const CONTEXT = BACKGROUND_CONTEXT

type Starter = Parameters<typeof calledByTool>[0]

/** A tool api that only answers what starting a job asks of it. */
const starterOf = (record: Partial<TaskRecord<JsonValue, JsonValue, JsonValue>> | undefined, env: boolean) => ({
  callId: 'tool:1:abc',
  taskId: 3 as TaskId,
  env: env ? new NodeExecutionEnv({ cwd: tmpdir() }) : undefined,
  getTask: async () => record as TaskRecord<JsonValue, JsonValue, JsonValue> | undefined,
  createTask: async () => 9 as TaskId,
}) as unknown as Starter

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'cake-job-work-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('calledByTool', () => {
  it('is true only for a nested call, which needs its result now', async () => {
    const nested = starterOf({ input: { kind: 'nested' } }, true)
    const model = starterOf({ input: { kind: 'model' } }, true)
    const missing = starterOf(undefined, true)

    expect(await calledByTool(nested, CONTEXT)).toBe(true)
    expect(await calledByTool(model, CONTEXT)).toBe(false)
    expect(await calledByTool(missing, CONTEXT)).toBe(false)
  })
})

describe('startJob', () => {
  it('refuses to start a shell job without an environment', async () => {
    const result = await startJob(
      starterOf({ input: { kind: 'model' } }, false),
      CONTEXT,
      { tool: 'bash', label: 'bash: ls', args: { command: 'ls' } },
    )

    expect(result.isError).toBe(true)
    expect(result.output).toMatchObject([{ text: expect.stringContaining('no workspace environment') }])
  })

  it('answers with the job it started, not with the work', async () => {
    const result = await startJob(
      starterOf({ input: { kind: 'model' } }, false),
      CONTEXT,
      { tool: 'web_fetch', label: 'web_fetch: https://example.com', args: { url: 'https://example.com' } },
    )

    expect(result.isError).toBeUndefined()
    expect(result.output).toMatchObject([
      { text: expect.stringContaining('Started background job 9: web_fetch: https://example.com') },
    ])
  })
})

describe('runJob', () => {
  it('reports a missing environment instead of running anything', async () => {
    const outcome = await runJob(
      { tool: 'bash', label: 'bash: ls', args: { command: 'ls' } },
      { conversationId: 1, taskId: 9, env: async () => undefined },
      CONTEXT,
    )

    expect(outcome).toMatchObject({ failed: true })
    expect(outcome.output).toContain('needs a workspace container')
  })

  it('turns a failed shell command into a failed job that still carries its output', async () => {
    const env = new NodeExecutionEnv({ cwd: workspace })
    const outcome = await runJob(
      { tool: 'bash', label: 'bash: exit 3', args: { command: 'printf trouble >&2; exit 3' } },
      { conversationId: 1, taskId: 9, env: async () => env },
      CONTEXT,
    )

    expect(outcome.failed).toBe(true)
    expect(outcome.output).toContain('trouble')
  })

  it('keeps a shell command that succeeded, with its output', async () => {
    const env = new NodeExecutionEnv({ cwd: workspace })
    const outcome = await runJob(
      { tool: 'bash', label: 'bash: printf hi', args: { command: 'printf hi' } },
      { conversationId: 1, taskId: 9, env: async () => env },
      CONTEXT,
    )

    expect(outcome).toEqual({ output: 'hi', failed: false })
  })
})

describe('the output a shell job keeps', () => {
  it('keeps the end of a long run, which is where a failure is', async () => {
    const env = new NodeExecutionEnv({ cwd: workspace })
    const outcome = await runJob(
      {
        tool: 'bash',
        label: 'bash: seq',
        args: { command: 'seq 1 5000; printf "the last line\\n"' },
      },
      { conversationId: 1, taskId: 9, env: async () => env },
      CONTEXT,
    )

    expect(outcome.failed).toBe(false)
    expect(outcome.output).toContain('the last line')
    expect(outcome.output).toContain('[output truncated: showing the last 400 lines')
    expect(outcome.output).not.toContain('\n1\n')
  })
})
