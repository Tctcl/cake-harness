import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { RunInPicker } from './run-in-picker.tsx'

const environment = {
  id: 'environment-1',
  name: 'Node',
  kind: 'docker-container' as const,
  folder: '/home/dev/workspace',
  image: 'cake-harness/dev-env:dev',
  tooling: [],
  containerId: 'container-one',
  sshPort: 22_000,
  projects: [],
  createdAt: '2026-02-01T09:00:00.000Z',
  updatedAt: '2026-02-01T09:00:00.000Z',
}

describe('RunInPicker', () => {
  it('offers every environment and the choice to run nowhere', () => {
    render(<RunInPicker environments={[environment]} loading={false} onPick={() => {}} onCancel={() => {}} />)

    expect(screen.getByRole('dialog', { name: 'Where the conversation runs' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Node/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Nowhere/ })).toBeInTheDocument()
  })

  it('answers the environment it was given', () => {
    const picked: (string | null)[] = []
    render(
      <RunInPicker
        environments={[environment]}
        loading={false}
        onPick={(id) => picked.push(id)}
        onCancel={() => {}}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Node/ }))

    expect(picked).toEqual([environment.id])
  })

  it('answers null for Nowhere, which is a conversation with no container at all', () => {
    const picked: (string | null)[] = []
    render(
      <RunInPicker environments={[]} loading={false} onPick={(id) => picked.push(id)} onCancel={() => {}} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /Nowhere/ }))

    expect(picked).toEqual([null])
  })
})
