import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentMcpLink } from '../../lib/mcp-api.ts'
import { AgentMcpGrants } from './agent-mcp-grants.tsx'

/**
 * The agent editor's MCP list. A grant survives the server being archived or the project hiding it, so the row stays
 * checked and says why a run gets nothing from it (#151).
 *
 * The three reads below are the routes the component makes (`GET /mcp/servers`, `?archived=true` and one server's
 * auths); the backend answers them for real in `apps/backend/src/routes/mcp.test.ts` and, for the project's exclusions,
 * in `apps/backend/src/routes/project-overrides.test.ts`.
 */
const server = (id: string, name: string, archivedAt: string | null = null) => ({
  id,
  name,
  description: '',
  icon: null,
  transport: 'http',
  command: null,
  args: [],
  cwd: null,
  url: `https://example.com/${id}`,
  env: {},
  archivedAt,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
})

const live = server('live', 'files')
const hidden = server('hidden', 'issues')
const archived = server('archived', 'legacy', '2025-12-01T00:00:00Z')

const stubFetch = () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const reply = (payload: unknown) =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(payload) })

      if (url === '/mcp/servers') return reply({ servers: [live, hidden] })
      if (url === '/mcp/servers?archived=true') return reply({ servers: [archived] })
      if (url.endsWith('/auths')) return reply({ auths: [] })

      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
    }),
  )
}

const links: AgentMcpLink[] = [
  { serverId: live.id, authId: null },
  { serverId: hidden.id, authId: null },
  { serverId: archived.id, authId: null },
]

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('an agent’s MCP servers', () => {
  it('marks a granted server its runs will not get, and says why on the badge', async () => {
    stubFetch()
    render(<AgentMcpGrants links={links} excludedServerIds={new Set([hidden.id])} onChange={() => {}} />)

    // Three boxes are ticked: the grant is kept, so the editor never quietly drops it.
    const boxes = await screen.findAllByRole('checkbox')
    expect(boxes).toHaveLength(3)
    expect(boxes.every((box) => (box as HTMLInputElement).checked)).toBe(true)

    const badges = screen.getAllByText('unavailable')
    expect(badges).toHaveLength(2)

    const reasons = badges.map((badge) => badge.getAttribute('title'))
    expect(reasons).toContain('Hidden in this project, so a run here does not get it. Offering it again on the project’s MCP tab brings this grant back.')
    expect(reasons).toContain('Archived in Settings → MCP, so a run does not get it. Restoring the server there brings this grant back.')
  })

  it('leaves a server the run does reach unmarked, and an ungranted one too', async () => {
    stubFetch()
    render(
      <AgentMcpGrants
        links={[{ serverId: live.id, authId: null }]}
        excludedServerIds={new Set([hidden.id])}
        onChange={() => {}}
      />,
    )

    await screen.findAllByRole('checkbox')
    // The live grant, the shared server the project hid but this agent was not granted: neither is unavailable.
    expect(screen.queryByText('unavailable')).toBeNull()
  })
})
