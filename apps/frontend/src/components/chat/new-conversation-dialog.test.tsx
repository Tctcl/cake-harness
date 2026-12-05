import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatAgent } from '../../lib/chat-api.ts'
import type { EnvironmentListing } from '../../lib/environment-api.ts'
import type { Project } from '../../lib/project-api.ts'
import { NewConversationDialog } from './new-conversation-dialog.tsx'

const listAgents = vi.fn<(projectId: string | null) => Promise<ChatAgent[]>>()
const listEnvironments = vi.fn<() => Promise<EnvironmentListing[]>>()

vi.mock('../../lib/chat-api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/chat-api.ts')>()

  return { ...actual, listAgents: (projectId: string | null) => listAgents(projectId) }
})

vi.mock('../../lib/environment-api.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/environment-api.ts')>()

  return { ...actual, listEnvironments: () => listEnvironments() }
})

const agent = (id: string, name: string, projectId: string | null): ChatAgent => ({
  id,
  projectId,
  name,
  description: '',
  isDefault: false,
  allowAll: false,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low',
  approvalPolicy: { tools: {}, commands: [] },
})

const project: Project = {
  id: 'p1',
  name: 'Platform',
  slug: 'platform',
  folder: '',
  position: 0,
  environmentId: 'e1',
  remoteUrl: null,
  defaultBranch: 'main',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const environment: EnvironmentListing = {
  id: 'e1',
  name: 'dev',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'node:26',
  tooling: [],
  containerId: null,
  sshPort: 2222,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  projects: [],
}

const noEnvironmentProject: Project = { ...project, id: 'p2', name: 'Loose ends', environmentId: null }

const onStart = vi.fn()
const onCancel = vi.fn()
const onOpenProjectSettings = vi.fn()

afterEach(() => {
  vi.clearAllMocks()
})

describe('NewConversationDialog', () => {
  it('offers the agents the project can see, and asks where it runs only without one', async () => {
    listAgents.mockResolvedValue([agent('ag1', 'Generalist', null), agent('ag2', 'Platformer', 'p1')])
    listEnvironments.mockResolvedValue([environment])
    render(
      <NewConversationDialog projects={[project]} initialProjectId={null} onStart={onStart} onOpenProjectSettings={onOpenProjectSettings} onCancel={onCancel} />,
    )

    await waitFor(() => expect(listAgents).toHaveBeenCalledWith(null))
    const dialog = screen.getByRole('dialog', { name: 'New conversation' })
    // With no project nothing else names a place, so the dialog asks.
    expect(await within(dialog).findByLabelText('Run in')).toBeInTheDocument()
    expect(await within(dialog).findByRole('button', { name: /Generalist/ })).toBeInTheDocument()

    fireEvent.change(within(dialog).getByLabelText('Project'), { target: { value: 'p1' } })

    // The project decides where its own conversations run, so the question disappears, and its agents replace the list.
    await waitFor(() => expect(listAgents).toHaveBeenCalledWith('p1'))
    expect(within(dialog).queryByLabelText('Run in')).toBeNull()
    expect(await within(dialog).findByRole('button', { name: /Platformer/ })).toBeInTheDocument()
  })

  it('starts the conversation in the project with the chosen agent', async () => {
    listAgents.mockResolvedValue([agent('ag1', 'Generalist', null), agent('ag2', 'Platformer', 'p1')])
    render(
      <NewConversationDialog projects={[project]} initialProjectId="p1" onStart={onStart} onOpenProjectSettings={onOpenProjectSettings} onCancel={onCancel} />,
    )

    fireEvent.click(await screen.findByRole('button', { name: /Platformer/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    expect(onStart).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'ag2', environmentId: null })
  })

  it('sends the environment it was told to run in when the conversation has no project', async () => {
    listAgents.mockResolvedValue([agent('ag1', 'Generalist', null)])
    listEnvironments.mockResolvedValue([environment])
    render(
      <NewConversationDialog projects={[project]} initialProjectId={null} onStart={onStart} onOpenProjectSettings={onOpenProjectSettings} onCancel={onCancel} />,
    )

    const runIn = await screen.findByLabelText('Run in')
    await waitFor(() => expect(within(runIn).getByRole('option', { name: /dev/ })).toBeInTheDocument())
    fireEvent.change(runIn, { target: { value: 'e1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))

    expect(onStart).toHaveBeenCalledWith({ projectId: null, agentId: 'ag1', environmentId: 'e1' })
  })

  it('warns that a project without an environment runs with no container, and links to its settings', async () => {
    listAgents.mockResolvedValue([agent('ag2', 'Platformer', 'p2')])
    render(
      <NewConversationDialog
        projects={[project, noEnvironmentProject]}
        initialProjectId="p2"
        onStart={onStart}
        onOpenProjectSettings={onOpenProjectSettings}
        onCancel={onCancel}
      />,
    )

    // The person is told what the conversation will not have before it starts answering without a shell.
    expect(await screen.findByText(/Loose ends has no environment/u)).toBeInTheDocument()
    expect(screen.getByText(/no shell, no files and no git/u)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open Loose ends settings' }))
    expect(onOpenProjectSettings).toHaveBeenCalledWith('p2')

    // A warning is not a refusal: the conversation can still start, with the agent that will explain itself.
    fireEvent.click(screen.getByRole('button', { name: /Platformer/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(onStart).toHaveBeenCalledWith({ projectId: 'p2', agentId: 'ag2', environmentId: null })
  })

  it('says nothing about a container for a project that has an environment', async () => {
    listAgents.mockResolvedValue([agent('ag2', 'Platformer', 'p1')])
    render(
      <NewConversationDialog
        projects={[project]}
        initialProjectId="p1"
        onStart={onStart}
        onOpenProjectSettings={onOpenProjectSettings}
        onCancel={onCancel}
      />,
    )

    await screen.findByRole('button', { name: /Platformer/ })
    expect(screen.queryByRole('button', { name: /settings$/u })).not.toBeInTheDocument()
  })

  it('says so when the project has no agent, and leaves the choice to the backend', async () => {
    listAgents.mockResolvedValue([])
    render(
      <NewConversationDialog projects={[project]} initialProjectId="p1" onStart={onStart} onOpenProjectSettings={onOpenProjectSettings} onCancel={onCancel} />,
    )

    expect(await screen.findByText(/No agent is available to Platform/)).toBeInTheDocument()

    // Nothing to choose is not nothing to run: the backend falls back to the project's default agent.
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(onStart).toHaveBeenCalledWith({ projectId: 'p1', agentId: undefined, environmentId: null })
  })
})
