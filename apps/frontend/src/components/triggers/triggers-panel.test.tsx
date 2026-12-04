import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TriggersPanel } from './triggers-panel.tsx'

const agent = {
  id: 'agent-build',
  workspaceId: null,
  name: 'Build',
  description: '',
  isDefault: true,
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low' as const,
  approvalPolicy: { tools: {}, commands: [] },
}

const project = {
  id: 'project-1',
  workspaceId: 'workspace-1',
  environmentId: null,
  name: 'Cake',
  slug: 'cake',
  folder: 'cake',
  remoteUrl: null,
  defaultBranch: 'main',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}

const schedule = {
  id: 'trigger-1',
  projectId: 'project-1',
  environmentId: null,
  agentId: 'agent-build',
  agentName: 'Build',
  name: 'Nightly upstream check',
  description: '',
  kind: 'schedule' as const,
  config: { cron: '0 3 * * *', tz: 'UTC' },
  messageTemplate: 'Check upstream',
  target: 'new' as const,
  threadId: null,
  enabled: true,
  createdByAgentId: null,
  hasSecret: false,
  nextDueAt: '2026-01-02T03:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const webhook = {
  ...schedule,
  id: 'trigger-2',
  projectId: null,
  name: 'Release hook',
  kind: 'webhook' as const,
  config: {},
  enabled: true,
  hasSecret: true,
  nextDueAt: null,
  target: 'append' as const,
  threadId: 'thread-1',
}

afterEach(() => vi.unstubAllGlobals())

interface Call {
  readonly url: string
  readonly method: string
  readonly body?: unknown
}

/** A stub backend: the calls land in `calls`, and a create answers the secret the panel may show once. */
const serve = (calls: Call[], options: { readonly triggers?: readonly unknown[] } = {}): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? 'GET'
      const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body))
      calls.push({ url, method, ...(body === undefined ? {} : { body }) })

      let result: unknown = {}
      if (url === '/triggers' && method === 'GET') result = { triggers: options.triggers ?? [schedule, webhook] }
      else if (url === '/triggers' && method === 'POST') result = { ...webhook, id: 'trigger-new', secret: 'the-secret' }
      else if (url.startsWith('/triggers/') && url.endsWith('/runs')) {
        result = {
          runs: [
            {
              id: 'run-1',
              triggerId: 'trigger-1',
              status: 'failed',
              startedAt: '2026-01-01T03:00:00.000Z',
              finishedAt: '2026-01-01T03:00:01.000Z',
              threadId: null,
              message: 'Check upstream',
              error: 'the container would not start',
              summary: 'schedule 0 3 * * *',
            },
          ],
        }
      } else if (url === '/agents') result = { agents: [agent] }
      else if (url === '/workspaces/workspace-1/projects') result = { projects: [project] }
      else if (url.startsWith('/triggers/')) result = { ...schedule }

      return Promise.resolve(
        new Response(method === 'DELETE' ? null : JSON.stringify(result), {
          status: method === 'POST' ? 201 : method === 'DELETE' ? 204 : 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    }),
  )
}

describe('TriggersPanel', () => {
  it('lists every trigger with its kind, its project and what it is waiting for', async () => {
    const calls: Call[] = []
    serve(calls)
    render(<TriggersPanel workspaceId="workspace-1" />)

    expect(await screen.findByText('Nightly upstream check')).toBeDefined()
    expect(screen.getByText('Release hook')).toBeDefined()
    // The project a trigger belongs to is named in its row; one with no project says so.
    expect(screen.getByText('Cake')).toBeDefined()
    expect(screen.getByText('No project')).toBeDefined()
    expect(screen.getByText('calls the webhook')).toBeDefined()
    expect(calls.some((call) => call.url === '/workspaces/workspace-1/projects')).toBe(true)
  })

  it('turns a trigger off with the rest of its own fields, which a patch carries whole', async () => {
    const calls: Call[] = []
    serve(calls)
    render(<TriggersPanel workspaceId="workspace-1" />)

    const row = (await screen.findByText('Nightly upstream check')).closest('li')
    if (row === null) throw new Error('the row is not there')
    fireEvent.click(within(row).getByRole('button', { name: 'Disable' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true))
    const patch = calls.find((call) => call.method === 'PATCH')
    expect(patch?.url).toBe('/triggers/trigger-1')
    expect(patch?.body).toMatchObject({
      name: 'Nightly upstream check',
      enabled: false,
      config: { cron: '0 3 * * *', tz: 'UTC' },
    })
  })

  it('shows the secret and the delivery URL once, on the answer that created the webhook', async () => {
    const calls: Call[] = []
    serve(calls, { triggers: [] })
    render(<TriggersPanel workspaceId="workspace-1" />)

    fireEvent.click(await screen.findByRole('button', { name: 'New trigger' }))
    const form = await screen.findByRole('form', { name: 'New trigger' })
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Release hook' } })
    fireEvent.change(within(form).getByLabelText('Kind'), { target: { value: 'webhook' } })
    fireEvent.change(within(form).getByLabelText('Message'), { target: { value: '{{action}} on {{repo}}' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('the-secret')).toBeDefined()
    expect(screen.getByText(/\/webhooks\/triggers\/trigger-new$/)).toBeDefined()
    const created = calls.find((call) => call.method === 'POST' && call.url === '/triggers')
    expect(created?.body).toMatchObject({ name: 'Release hook', kind: 'webhook', config: {}, messageTemplate: '{{action}} on {{repo}}' })
  })

  it('shows the run history of one trigger, with the reason a run failed', async () => {
    const calls: Call[] = []
    serve(calls)
    render(<TriggersPanel workspaceId="workspace-1" />)

    const row = (await screen.findByText('Nightly upstream check')).closest('li')
    if (row === null) throw new Error('the row is not there')
    fireEvent.click(within(row).getByRole('button', { name: 'History' }))

    expect(await screen.findByText('the container would not start')).toBeDefined()
    expect(screen.getByText('schedule 0 3 * * *')).toBeDefined()
    expect(calls.some((call) => call.url === '/triggers/trigger-1/runs')).toBe(true)
  })
})
