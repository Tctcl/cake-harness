import { describe, expect, it } from 'vitest'

import { DEFAULT_APPROVAL_POLICY, evaluateApproval } from '../approvals/policy.js'
import { createToolRegistry } from '../agents/tool-registry.js'
import { createTriggerCreateExtension } from './trigger-create.js'
import type { TriggerCreateArgs, TriggerCreatePort } from './trigger-create.js'

const portOf = (created: TriggerCreateArgs[]): TriggerCreatePort => ({
  create: async (_conversationId, args) => {
    created.push(args)

    return { id: 'trigger-1', name: args.name }
  },
})

const call = (tool: { execute?: (...args: never[]) => unknown }, args: object, conversationId = 7) =>
  (tool.execute as unknown as (args: object, api: unknown, signal: unknown) => unknown)(
    args,
    { conversationId, now: 1_000 },
    undefined,
  ) as Promise<{ output?: readonly { text?: string }[]; isError?: boolean }>

const toolOf = (port: TriggerCreatePort) => {
  const tool = createTriggerCreateExtension({ triggers: port }).tools?.find((entry) => entry.name === 'trigger_create')
  if (tool === undefined) throw new Error('trigger_create is not installed')

  return tool
}

describe('trigger_create', () => {
  it('flattens a schedule into the config a trigger stores', async () => {
    const created: TriggerCreateArgs[] = []
    const result = await call(toolOf(portOf(created)), {
      name: 'Nightly upstream check',
      kind: 'schedule',
      message: 'Check {{repo}} for new releases',
      cron: '0 3 * * *',
      timezone: 'Europe/Berlin',
      enabled: true,
    })

    expect(created[0]).toMatchObject({
      name: 'Nightly upstream check',
      kind: 'schedule',
      config: { cron: '0 3 * * *', tz: 'Europe/Berlin' },
      messageTemplate: 'Check {{repo}} for new releases',
      enabled: true,
    })
    expect(result.output?.[0]?.text).toContain('Nightly upstream check')
  })

  it('flattens a release poll into the source and the interval it watches', async () => {
    const created: TriggerCreateArgs[] = []
    await call(toolOf(portOf(created)), {
      name: 'Releases',
      kind: 'poll',
      message: '{{tag}} was released',
      repo: 'Tctcl/cake-harness',
      intervalMinutes: 30,
    })

    expect(created[0]?.config).toEqual({ source: 'github-releases', repo: 'Tctcl/cake-harness', intervalMinutes: '30' })
  })

  it('leaves a webhook with no config, and off until someone turns it on', async () => {
    const created: TriggerCreateArgs[] = []
    await call(toolOf(portOf(created)), { name: 'Hooks', kind: 'webhook', message: '{{action}} on {{repo}}' })

    // `threadId` is always present because the tool always sends it; `target` is only there when it appends.
    expect(created[0]).toMatchObject({ kind: 'webhook', config: {}, enabled: false, threadId: null })
    expect(created[0]?.target).toBeUndefined()
  })
})

describe('the approval gate over trigger_create', () => {
  const verdictOf = (requests: boolean) =>
    evaluateApproval(DEFAULT_APPROVAL_POLICY, {
      tool: 'trigger_create',
      arguments: { name: 'Nightly', kind: 'schedule' },
      workspacePath: undefined,
      ...(requests ? { requested: true } : {}),
    })

  it('asks before an agent builds work that outlives the conversation', () => {
    // The default policy names it: nothing else in the registry asks out of the box.
    expect(DEFAULT_APPROVAL_POLICY.tools['trigger_create']).toBe('ask')
    expect(verdictOf(false).decision).toBe('ask')
  })

  it('is installed by the registry, so the tool is in the catalog a policy can name', () => {
    const registry = createToolRegistry({
      systemPrompt: async () => '',
      prompts: { system: () => '', skills: async () => '' } as never,
      capabilities: { tools: async () => [], skills: async () => [], servers: async () => [] } as never,
      tools: { list: async () => [] } as never,
      help: { read: async () => undefined } as never,
      todos: {} as never,
      projects: {} as never,
      delegations: {} as never,
      approvals: { policy: () => DEFAULT_APPROVAL_POLICY } as never,
      artifacts: { send: async () => ({}) as never },
      triggers: portOf([]),
      state: {} as never,
      skills: {} as never,
      mcp: {} as never,
      subagents: {} as never,
    } as never)

    expect(registry.snapshot().tools().map(({ tool }) => tool.name)).toContain('trigger_create')
  })
})
