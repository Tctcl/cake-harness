import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { ChatAgent } from '../../lib/chat-api.ts'
import { AgentPicker } from './agent-picker.tsx'

const agent = (id: string, name: string, workspaceId: string | null): ChatAgent => ({
  id,
  workspaceId,
  name,
  description: '',
  isDefault: false,
  allowAll: true,
  systemPromptAppend: '',
  instructions: '',
  credentialId: null,
  modelId: null,
  thinkingLevel: 'low',
  approvalPolicy: { tools: {}, commands: [] },
})

describe('AgentPicker', () => {
  it('groups the global profiles apart from the workspace’s own', () => {
    render(
      <AgentPicker
        workspaceName="Platform"
        agents={[agent('build', 'Build', null), agent('plan', 'Plan', null), agent('own', 'Reviewer', 'ws-1')]}
        onPick={() => {}}
        onCancel={() => {}}
      />,
    )

    const global = screen.getByRole('region', { name: 'Global' })
    const own = screen.getByRole('region', { name: 'This workspace' })
    expect(global).toHaveTextContent('Build')
    expect(global).toHaveTextContent('Plan')
    expect(own).toHaveTextContent('Reviewer')
    expect(own).not.toHaveTextContent('Build')
  })

  it('offers no empty group', () => {
    render(
      <AgentPicker
        workspaceName="Platform"
        agents={[agent('own', 'Reviewer', 'ws-1')]}
        onPick={() => {}}
        onCancel={() => {}}
      />,
    )

    expect(screen.queryByRole('region', { name: 'Global' })).toBeNull()
    expect(screen.getByRole('region', { name: 'This workspace' })).toHaveTextContent('Reviewer')
  })
})
