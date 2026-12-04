import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EnvironmentsSection } from './environments-section.tsx'

const ENVIRONMENT_ID = '2f1c1f9e-3f6d-4b0a-9d1e-1a2b3c4d5e6f'

const environment = {
  id: ENVIRONMENT_ID,
  name: 'Node',
  kind: 'docker-container',
  folder: '/home/dev/workspace',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: 'container-one',
  sshPort: 22_000,
  status: 'running',
  projects: [] as { id: string; name: string }[],
  createdAt: '2026-02-01T09:00:00.000Z',
  updatedAt: '2026-02-01T09:00:00.000Z',
}

const urlOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

const reply = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) })

afterEach(() => vi.unstubAllGlobals())

function stub(overrides: { readonly list?: typeof environment[]; readonly deletion?: () => Promise<unknown> } = {}) {
  const calls: { url: string; method: string }[] = []
  const fetchStub = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method })

    if (url === '/environments' && method === 'GET') return reply({ environments: overrides.list ?? [environment] })
    if (url === '/environments' && method === 'POST') {
      return reply({ ...environment, id: 'created', name: 'Fresh', folder: '/srv/work' }, 201)
    }
    if (url === `/environments/${ENVIRONMENT_ID}` && method === 'DELETE') {
      return overrides.deletion === undefined
        ? reply(undefined, 204)
        : overrides.deletion().then(() => reply(undefined, 204))
    }
    if (url === `/environments/${ENVIRONMENT_ID}`) return reply(environment)
    if (url === `/environments/${ENVIRONMENT_ID}/ssh`) return reply(null)
    if (url === `/environments/${ENVIRONMENT_ID}/metrics`) {
      return reply({
        cpuPercent: 1,
        memoryUsedBytes: 1024,
        memoryLimitBytes: 2048,
        networkReceiveBytes: 0,
        networkTransmitBytes: 0,
        blockReadBytes: 0,
        blockWriteBytes: 0,
      })
    }
    if (url === `/environments/${ENVIRONMENT_ID}/ports`) return reply({ ports: [] })
    if (url === '/account/ssh-keys') return reply({ keys: [] })

    return reply({})
  })
  vi.stubGlobal('fetch', fetchStub)

  return { calls }
}

describe('EnvironmentsSection', () => {
  it('lists the environments with their kind, folder and the projects that name them', async () => {
    stub({ list: [{ ...environment, projects: [{ id: 'p1', name: 'Chord Postgres' }] }] })

    render(<EnvironmentsSection onOpenSshKeys={() => {}} onOpenTerminal={() => {}} />)

    expect(await screen.findByRole('button', { name: /Node/ })).toBeInTheDocument()
    expect(screen.getByText('container')).toBeInTheDocument()
    expect(screen.getByText(/Chord Postgres/)).toBeInTheDocument()
  })

  it('creates an environment with the folder it was given', async () => {
    const { calls } = stub({ list: [] })

    render(<EnvironmentsSection onOpenSshKeys={() => {}} onOpenTerminal={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'New environment' }))

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Fresh' } })
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '/srv/work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create environment' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true))
    const bodies = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls
    const posted = bodies.find(([, init]) => init?.method === 'POST')

    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({ name: 'Fresh', folder: '/srv/work' })
  })

  it('says why a delete was refused, which is the project that names it', async () => {
    stub({
      deletion: async () => {
        throw new Error('a project runs in this environment (Chord Postgres); point it elsewhere or delete it first')
      },
    })

    render(<EnvironmentsSection onOpenSshKeys={() => {}} onOpenTerminal={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: /Node/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))

    expect(await screen.findAllByRole('alert')).not.toHaveLength(0)
    expect(screen.getByText(/Chord Postgres/)).toBeInTheDocument()
  })

  it('opens a terminal pinned to the environment it was clicked in', async () => {
    const opened: string[] = []
    stub()

    render(<EnvironmentsSection onOpenSshKeys={() => {}} onOpenTerminal={(id) => opened.push(id)} />)

    fireEvent.click(await screen.findByRole('button', { name: /Node/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open terminal' }))

    expect(opened).toEqual([ENVIRONMENT_ID])
  })
})
