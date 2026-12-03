import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { afterAll, describe, expect, it } from 'vitest'

import { ShellRuns } from '../shells/runs.js'
import { createToolRegistry } from './tool-registry.js'
import { RESULT_LIMITS_EXTENSION, selectTools } from './tool-selection.js'
import type { ToolSelectionInput } from './tool-selection.js'

/** None of these runs: the suite reads what the production registry installs, it never delegates. */
const unused = async (): Promise<never> => {
  throw new Error('the delegate extension is installed but not called in this suite')
}

const sandbox = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 })
// Nothing here runs a command; the registry needs the process's run registry to build the tools that would.
const runs = new ShellRuns()
// The registry the process builds, not a copy of its install list: a suite that mirrors `agent.ts` by hand is a suite that
// stops testing it (this one did, and the result bound went uninstalled for a release).
const registry = createToolRegistry({
  systemPrompt: async () => 'Cake prompt',
  subagentSystemPrompt: async () => 'Subagent prompt',
  states: { write: unused },
  todos: { read: unused, replace: unused, record: unused },
  projects: {
    targetOf: unused,
    list: unused,
    areas: unused,
    add: unused,
    update: unused,
    link: unused,
    record: unused,
  },
  sandbox,
  coAuthor: async () => undefined,
  // No backend until a case configures one: the tool is installed, and withheld by `selectTools` without a backend.
  webSearch: async () => undefined,
  // No run reaches a tool here; the gate would read the policy of a conversation this suite never creates.
  approvals: { policy: unused },
  artifacts: { send: unused },
  runs,
  delegate: {
    threads: { findByConversation: unused },
    agents: { find: unused },
    subagents: { callableBy: unused, find: unused },
    todos: { read: unused },
    delegations: { start: unused, finish: unused },
    toolSelection: unused,
    runSettings: unused,
    promptAppend: unused,
  },
})
const snapshot = registry.snapshot()
const catalog = new Map([
  ['read-id', 'read'],
  ['write-id', 'write'],
  ['edit-id', 'edit'],
  ['bash-id', 'bash'],
  ['web-id', 'web_fetch'],
  ['web-search-id', 'web_search'],
  ['render-id', 'render'],
  ['grep-id', 'grep'],
  ['find-id', 'find'],
  ['ls-id', 'ls'],
  ['git-id', 'git'],
  ['codemode-id', 'codemode'],
  ['state-id', 'state'],
  ['todo-update-id', 'todo_update'],
  ['todo-complete-id', 'todo_complete'],
  ['snapshots-id', 'snapshots'],
  ['ask-user-id', 'ask_user'],
])

const input = (overrides: {
  workspace?: Partial<ToolSelectionInput['workspace']>
  agent?: Partial<ToolSelectionInput['agent']>
  hasEnvironment?: boolean
  subagent?: boolean
  canDelegate?: boolean
  webSearch?: boolean
} = {}): ToolSelectionInput => ({
  workspace: { isDefault: false, ...overrides.workspace },
  agent: { allowAll: true, toolGrants: [], ...overrides.agent },
  hasEnvironment: overrides.hasEnvironment ?? true,
  catalog,
  registry: snapshot,
  ...(overrides.subagent === undefined ? {} : { subagent: overrides.subagent }),
  ...(overrides.canDelegate === undefined ? {} : { canDelegate: overrides.canDelegate }),
  ...(overrides.webSearch === undefined ? {} : { webSearch: overrides.webSearch }),
})

const names = (selection: ReturnType<typeof selectTools>): string[] =>
  selection.tools.map(({ name }) => name)

describe('selectTools', () => {
  afterAll(async () => sandbox.close())

  it('always selects the extension that bounds a tool result, which no grant names', () => {
    // Installed in the process registry and selected into every conversation: without both, the bound does nothing.
    expect(snapshot.extension(RESULT_LIMITS_EXTENSION)).toBeDefined()
    expect(selectTools(input()).extensions.map(({ name }) => name)).toContain(RESULT_LIMITS_EXTENSION)
    expect(selectTools(input({ agent: { allowAll: false, toolGrants: [] } })).extensions
      .map(({ name }) => name)).toContain(RESULT_LIMITS_EXTENSION)
  })

  it('gives an allowAll agent every available installed tool in registry order', () => {
    const selection = selectTools(input())

    expect(names(selection)).toEqual([
      'read',
      'write',
      'edit',
      'bash',
      'grep',
      'find',
      'ls',
      'git',
      'web_fetch',
      'render',
      'artifact_send',
      'codemode',
      'state',
      'todo_update',
      'todo_complete',
      'project_read',
      'project_item_add',
      'project_item_update',
      'project_link',
      'project_record',
      'snapshots',
      'ask_user',
    ])
    expect(selection.extensions.map(({ name }) => name)).toEqual([
      'cake',
      'result-limits',
      'snapshots',
      'coding-tools',
      'readonly-tools',
      'web',
      'render',
      'artifacts',
      'codemode',
      'state',
      'todos',
      'project-tools',
      'ask-user',
    ])
  })

  it('never offers an MCP server’s tools through a tool grant: the server grant is what selects them', () => {
    // A server installed into the registry after startup is what the process does as a turn dials one. Its tools are
    // added to the selection by that turn, never by the catalog: the catalog is a startup snapshot of the registry, so a
    // row per server would be a row the catalog sync cannot see.
    const server = defineExtension({
      name: 'mcp:6c1a0f7e-0a1b-4c2d-8e3f-0a1b2c3d4e5f',
      tools: [
        defineTool({
          name: 'mcp__github__search',
          description: 'Search issues.',
          parameters: { type: 'object' },
          async execute() {
            return { output: [{ type: 'text' as const, text: 'none' }] }
          },
        }),
      ],
    })
    registry.install(server)
    try {
      const live = registry.snapshot()
      expect(names(selectTools({ ...input(), registry: live }))).not.toContain('mcp__github__search')
      expect(names(selectTools({
        ...input({ agent: { allowAll: false, toolGrants: ['mcp__github__search'] } }),
        registry: live,
        catalog: new Map([['server-tool', 'mcp__github__search']]),
      }))).not.toContain('mcp__github__search')
    } finally {
      registry.uninstall(server)
    }
  })

  it('keeps code mode in General but drops environment tools even though its container exists', () => {
    const selection = selectTools(input({ workspace: { isDefault: true } }))

    expect(names(selection)).toEqual([
      'web_fetch',
      'codemode',
      'state',
      'todo_update',
      'todo_complete',
      'project_read',
      'project_item_add',
      'project_item_update',
      'project_link',
      'project_record',
      'ask_user',
    ])
    // The project tools need no container, so General keeps them: the tracking is rows, not files.
    expect(selection.extensions.map(({ name }) => name)).toEqual([
      'cake',
      'result-limits',
      'web',
      'codemode',
      'state',
      'todos',
      'project-tools',
      'ask-user',
    ])
  })

  it('drops render in General, where it has no container to convert in', () => {
    expect(names(selectTools(input({ workspace: { isDefault: true } })))).not.toContain('render')
    expect(names(selectTools(input({ hasEnvironment: false })))).not.toContain('render')
    expect(names(selectTools(input()))).toContain('render')
  })

  it('snapshots every turn of a container workspace, whether or not the agent may read the store', () => {
    // The hook is what writes the store, so it is selected with the environment rather than with a grant.
    expect(selectTools(input()).extensions.map(({ name }) => name)).toContain('snapshots')
    expect(selectTools(input({ agent: { allowAll: false, toolGrants: ['read-id'] } }))
      .extensions.map(({ name }) => name)).toContain('snapshots')
    // The tool is a grant like any other.
    expect(names(selectTools(input({ agent: { allowAll: false, toolGrants: ['read-id'] } })))).toEqual(['read'])
    expect(names(selectTools(input({ agent: { allowAll: false, toolGrants: ['snapshots-id'] } })))).toEqual([
      'snapshots',
    ])
  })

  it('does not snapshot General, which has no workspace tree to store', () => {
    const general = selectTools(input({ workspace: { isDefault: true } }))

    expect(general.extensions.map(({ name }) => name)).not.toContain('snapshots')
    expect(names(general)).not.toContain('snapshots')
    // A workspace whose environment is gone is the same case: nothing to snapshot until it is attached again.
    expect(selectTools(input({ hasEnvironment: false })).extensions.map(({ name }) => name))
      .not.toContain('snapshots')
  })

  it('drops environment-backed tools when a non-default workspace has no environment', () => {
    expect(names(selectTools(input({ hasEnvironment: false })))).toEqual([
      'web_fetch',
      'codemode',
      'state',
      'todo_update',
      'todo_complete',
      'project_read',
      'project_item_add',
      'project_item_update',
      'project_link',
      'project_record',
      'ask_user',
    ])
  })

  it('gives a restricted agent the todo tools it was granted, and only those', () => {
    // The seeded Plan agent holds todo_update but not todo_complete: it may write the list, never run the container gate.
    const plan = selectTools(input({ agent: { allowAll: false, toolGrants: ['read-id', 'todo-update-id'] } }))
    expect(names(plan)).toEqual(['read', 'todo_update'])
    expect(names(selectTools(input({ agent: { allowAll: false, toolGrants: ['todo-update-id'] } })))).toEqual([
      'todo_update',
    ])
  })

  it('offers the pinned state to an agent that was granted it, and to one granted everything', () => {
    expect(names(selectTools(input()))).toContain('state')
    expect(names(selectTools(input({
      agent: { allowAll: false, toolGrants: ['read-id', 'state-id'] },
    })))).toEqual(['read', 'state'])
  })

  it('gives a restricted agent exactly its granted tools', () => {
    const selection = selectTools(input({
      agent: { allowAll: false, toolGrants: ['bash-id', 'web-id', 'ask-user-id'] },
    }))

    expect(names(selection)).toEqual(['bash', 'web_fetch', 'ask_user'])
  })

  it('filters unavailable environment tools out of explicit grants', () => {
    const selection = selectTools(input({
      workspace: { isDefault: true },
      agent: { allowAll: false, toolGrants: ['read-id', 'web-id', 'ask-user-id'] },
    }))

    expect(names(selection)).toEqual(['web_fetch', 'ask_user'])
  })

  it('ignores grants for ids absent from the live catalog', () => {
    const selection = selectTools(input({
      agent: { allowAll: false, toolGrants: ['missing-id'] },
    }))

    expect(selection.extensions.map(({ name }) => name)).toEqual(['cake', 'result-limits', 'snapshots'])
    expect(selection.tools).toEqual([])
  })

  it('offers delegate only to an ordinary agent with callable sub agents', () => {
    expect(names(selectTools(input()))).not.toContain('delegate')
    const selection = selectTools(input({ canDelegate: true }))

    expect(names(selection)).toContain('delegate')
    expect(selection.extensions.map(({ name }) => name)).toContain('delegate')
  })

  it('withholds web_search until a backend is configured, and offers it as any other grant once one is', () => {
    // The tool is installed in the registry either way: it is the offer that depends on a backend that can search.
    expect(snapshot.tools().map(({ tool }) => tool.name)).toContain('web_search')
    expect(names(selectTools(input()))).not.toContain('web_search')
    expect(names(selectTools(input({ webSearch: false })))).not.toContain('web_search')
    expect(names(selectTools(input({ webSearch: true })))).toContain('web_search')
    // Offered by name, so a grant that names it is the same grant as any other; and General can use it, having no shell.
    expect(names(selectTools(input({ webSearch: true, agent: { allowAll: false, toolGrants: ['web-search-id'] } }))))
      .toEqual(['web_search'])
    expect(names(selectTools(input({ webSearch: true, workspace: { isDefault: true } })))).toContain('web_search')
    expect(names(selectTools(input({ webSearch: false, workspace: { isDefault: true } })))).not.toContain('web_search')
  })

  it('uses the subagent prompt and strips ask_user and delegate even when granted', () => {
    const selection = selectTools(input({ subagent: true, canDelegate: true }))

    expect(names(selection)).not.toContain('ask_user')
    expect(names(selection)).not.toContain('delegate')
    expect(selection.extensions.map(({ name }) => name)).toContain('cake-subagent')
    expect(selection.extensions.map(({ name }) => name)).not.toContain('cake')
    expect(selection.extensions.map(({ name }) => name)).not.toContain('delegate')
  })
})
