import { describe, expect, it, vi } from 'vitest'

import { createProjectToolsExtension } from './project-tools.js'
import type { ProjectToolTarget, ProjectToolsPort } from './project-tools.js'
import type { ProjectItem } from '../projects/item-repository.js'

const target: ProjectToolTarget = {
  projectId: 'project-1',
  projectName: 'chord-postgres',
  folder: 'chord-postgres',
  areaSlug: 'backend',
  areas: [
    { slug: 'backend', name: 'backend', path: 'apps/backend' },
    { slug: 'docs', name: 'docs', path: 'docs' },
  ],
  threadId: 'thread-1',
}

const itemOf = (overrides: Partial<ProjectItem> = {}): ProjectItem => ({
  id: 'item-1',
  projectId: 'project-1',
  areaId: null,
  kind: 'backlog',
  status: 'open',
  title: 'Fix the KV cache path',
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

const portOf = (overrides: Partial<ProjectToolsPort> = {}): ProjectToolsPort => ({
  targetOf: async () => target,
  list: async () => [itemOf()],
  areas: async () => [],
  add: async () => itemOf(),
  update: async () => itemOf(),
  link: async () => itemOf({ threadId: 'thread-1' }),
  record: async () => itemOf({ kind: 'test', status: 'failing', title: 'kv cache' }),
  ...overrides,
})

/** The registered tool by name, as durable would call it. */
const toolOf = (port: ProjectToolsPort, name: string) => {
  const extension = createProjectToolsExtension({ projects: port })
  const tool = extension.tools?.find((candidate) => candidate.name === name)
  if (tool === undefined) throw new Error(`${name} is not installed`)

  return tool
}

const api = { conversationId: 7, now: 1_000 } as never
interface ToolResult {
  readonly output?: readonly { readonly type: string; readonly text?: string }[]
  readonly isError?: boolean
}

/**
 * Durable hands a tool its arguments, its api and a signal; the suite needs the first two answers, so it calls the
 * registered `execute` the way durable does rather than through its signature.
 */
const call = (tool: { execute?: (...args: never[]) => unknown }, args: object): ToolResult =>
  (tool.execute as unknown as (args: object, api: unknown, signal: unknown) => ToolResult)(args, api, undefined)

const textOf = (result: ToolResult): string => (result.output ?? []).map((block) => block.text ?? '').join('')

describe('project tools', () => {
  it('installs the five project tools on one env-free extension', () => {
    const extension = createProjectToolsExtension({ projects: portOf() })

    expect(extension.name).toBe('project-tools')
    expect(extension.tools?.map((tool) => tool.name)).toEqual([
      'project_read',
      'project_item_add',
      'project_item_update',
      'project_link',
      'project_record',
    ])
  })

  it('reads the project, its areas and the items grouped by kind', async () => {
    const port = portOf({
      list: async () => [itemOf(), itemOf({ id: 'item-2', kind: 'test', status: 'failing' })],
      areas: async () => [
        { id: 'area-1', projectId: 'project-1', name: 'backend', slug: 'backend', path: 'apps/backend', createdAt: new Date(0) },
        { id: 'area-2', projectId: 'project-1', name: 'docs', slug: 'docs', path: 'docs', createdAt: new Date(0) },
      ],
    })
    const result = await call(toolOf(port, 'project_read'), {})

    expect(textOf(result)).toContain('chord-postgres (chord-postgres, working in backend)')
    expect(textOf(result)).toContain('areas: backend → apps/backend, docs → docs')
    expect(textOf(result)).toContain('backlog:')
    expect(textOf(result)).toContain('test:')
  })

  it('refuses every tool when the conversation is in no project', async () => {
    const port = portOf({ targetOf: async () => undefined })
    const result = await call(toolOf(port, 'project_item_add'), { kind: 'backlog', title: 'x' })

    expect(result?.isError).toBe(true)
    expect(textOf(result)).toContain('not in a project')
  })

  it('adds an item in the area the argument names, and refuses an area the project does not have', async () => {
    const add = vi.fn().mockResolvedValue(itemOf())
    const port = portOf({
      add,
      areas: async () => [
        { id: 'area-1', projectId: 'project-1', name: 'backend', slug: 'backend', path: 'apps/backend', createdAt: new Date(0) },
      ],
    })

    await call(toolOf(port, 'project_item_add'), { kind: 'backlog', title: 'Fix it', area: 'backend' })
    expect(add).toHaveBeenCalledWith('project-1', expect.objectContaining({ kind: 'backlog', areaId: 'area-1' }))

    const refused = await call(toolOf(port, 'project_item_add'), { kind: 'backlog', title: 'Fix it', area: 'nope' })
    expect(refused?.isError).toBe(true)
    expect(textOf(refused)).toContain('no area "nope"')
  })

  it('links an item to this conversation unless another thread is named', async () => {
    const link = vi.fn().mockResolvedValue(itemOf({ threadId: 'thread-1' }))
    const port = portOf({ link })

    await call(toolOf(port, 'project_link'), { itemId: 'item-1' })
    expect(link).toHaveBeenCalledWith('project-1', 'item-1', 'thread-1')

    await call(toolOf(port, 'project_link'), { itemId: 'item-1', threadId: 'thread-9' })
    expect(link).toHaveBeenLastCalledWith('project-1', 'item-1', 'thread-9')
  })

  it('records a test result with the status the run had, and defaults a release to shipped', async () => {
    const record = vi.fn().mockResolvedValue(itemOf({ kind: 'test', status: 'failing' }))
    const port = portOf({ record })

    await call(toolOf(port, 'project_record'), { kind: 'test', title: 'kv cache', status: 'failing', metadata: { failed: 2 } })
    expect(record).toHaveBeenLastCalledWith('project-1', expect.objectContaining({
      kind: 'test',
      status: 'failing',
      metadata: { failed: 2 },
    }))

    await call(toolOf(port, 'project_record'), { kind: 'release', title: '0.2.0' })
    expect(record).toHaveBeenLastCalledWith('project-1', expect.objectContaining({ kind: 'release', status: 'shipped' }))
  })

  it('refuses a status the kind does not have', async () => {
    const result = await call(toolOf(portOf(), 'project_record'), { kind: 'release', title: '0.2.0', status: 'failing' })

    expect(result?.isError).toBe(true)
    expect(textOf(result)).toContain('cannot be "failing"')
  })
})
