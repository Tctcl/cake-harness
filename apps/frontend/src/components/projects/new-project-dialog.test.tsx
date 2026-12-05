import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { EnvironmentListing } from '../../lib/environment-api.ts'
import type { Project } from '../../lib/project-api.ts'
import { NewProjectDialog } from './new-project-dialog.tsx'

const environment: EnvironmentListing = {
  id: 'e1',
  name: 'Node',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'node:26',
  tooling: [],
  containerId: null,
  sshPort: 2222,
  projects: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const created: Project = {
  id: 'p1',
  name: 'chord-postgres',
  slug: 'chord-postgres',
  folder: 'chord-postgres',
  position: 0,
  environmentId: environment.id,
  remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
  defaultBranch: 'main',
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

const onCreated = vi.fn()
const onCancel = vi.fn()
const onOpenEnvironments = vi.fn()

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** A backend that answers the one read the dialog makes and records every call, so the POST body can be asserted. */
function stubBackend(
  environments: readonly EnvironmentListing[],
  post: () => Promise<unknown> = () => Promise.resolve({ ok: true, status: 201, json: () => Promise.resolve(created) }),
) {
  const calls: { url: string; method: string; body?: unknown }[] = []
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input)
    const method = init?.method ?? 'GET'
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown)
    calls.push({ url, method, ...(body === undefined ? {} : { body }) })

    if (url === '/environments') {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ environments }) })
    }
    if (url === '/projects' && method === 'POST') return post()

    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) })
  }))

  return calls
}

function renderDialog() {
  render(<NewProjectDialog onCreated={onCreated} onOpenEnvironments={onOpenEnvironments} onCancel={onCancel} />)
}

describe('NewProjectDialog', () => {
  it('clones a remote, with the branch and first area it was given', async () => {
    const calls = stubBackend([environment])
    renderDialog()

    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'chord-postgres' } })
    fireEvent.change(screen.getByLabelText('Remote URL'), {
      target: { value: 'https://github.com/Tctcl/chord-postgres.git' },
    })
    fireEvent.change(screen.getByLabelText('Default branch (optional)'), { target: { value: 'develop' } })
    fireEvent.change(screen.getByLabelText('First area (optional)'), { target: { value: 'apps/backend' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
    expect(calls.find((call) => call.url === '/projects' && call.method === 'POST')?.body).toEqual({
      name: 'chord-postgres',
      mode: 'clone',
      environmentId: environment.id,
      remoteUrl: 'https://github.com/Tctcl/chord-postgres.git',
      defaultBranch: 'develop',
      areaHint: 'apps/backend',
    })
  })

  it('initialises an empty repository without a remote or a branch', async () => {
    const calls = stubBackend([environment])
    renderDialog()

    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'scratch' } })
    fireEvent.change(screen.getByLabelText('How the folder comes to exist'), { target: { value: 'init' } })
    fireEvent.change(screen.getByLabelText('First area (optional)'), { target: { value: 'apps/backend' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    const body = calls.find((call) => call.url === '/projects' && call.method === 'POST')?.body
    expect(body).toEqual({
      name: 'scratch',
      mode: 'init',
      environmentId: environment.id,
      areaHint: 'apps/backend',
    })
  })

  it('does not submit a clone until it has a remote URL', async () => {
    stubBackend([environment])
    renderDialog()

    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'chord-postgres' } })

    expect(screen.getByRole('button', { name: 'Create project' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Remote URL'), {
      target: { value: 'https://github.com/Tctcl/chord-postgres.git' },
    })
    expect(screen.getByRole('button', { name: 'Create project' })).toBeEnabled()
  })

  it('shows the backend refusing the folder it was asked to write into', async () => {
    stubBackend([environment], () =>
      Promise.resolve({
        ok: false,
        status: 409,
        json: () =>
          Promise.resolve({
            error: { code: 'PROJECT_FOLDER_NOT_EMPTY', message: 'the folder already holds .git, src' },
          }),
      }),
    )
    renderDialog()

    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'chord-postgres' } })
    fireEvent.change(screen.getByLabelText('Remote URL'), {
      target: { value: 'https://github.com/Tctcl/chord-postgres.git' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('the folder already holds .git, src')
    expect(onCreated).not.toHaveBeenCalled()
    // The form is still there and can be submitted again.
    expect(screen.getByRole('button', { name: 'Create project' })).toBeEnabled()
  })

  it('says there is nowhere to create a project and links to the environments settings', async () => {
    stubBackend([])
    renderDialog()

    expect(await screen.findByText(/No environments yet/u)).toBeInTheDocument()
    expect(screen.queryByLabelText('Name')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Open environments settings' }))
    expect(onOpenEnvironments).toHaveBeenCalled()
  })
})
