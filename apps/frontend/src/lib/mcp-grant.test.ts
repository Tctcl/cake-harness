import { describe, expect, it } from 'vitest'

import { MCP_GRANT_PROBLEM_TEXT, mcpGrantProblem, NO_EXCLUDED_SERVERS } from './mcp-grant.ts'

const live = { id: 'live', archivedAt: null }
const archived = { id: 'archived', archivedAt: '2026-01-01T00:00:00.000Z' }
const shared = { id: 'shared', archivedAt: null }

describe('MCP grant availability', () => {
  it('reaches a run when the server is live and the project kept it', () => {
    expect(mcpGrantProblem(live, NO_EXCLUDED_SERVERS)).toBeNull()
    expect(mcpGrantProblem(shared, new Set(['another']))).toBeNull()
  })

  it('names an archived server first, because restoring it is the only thing that can help', () => {
    expect(mcpGrantProblem(archived, NO_EXCLUDED_SERVERS)).toBe('archived')
    expect(mcpGrantProblem(archived, new Set(['archived']))).toBe('archived')
  })

  it('names a shared server the project hid', () => {
    expect(mcpGrantProblem(shared, new Set(['shared']))).toBe('excluded')
  })

  it('says what brings the server back, one sentence per cause', () => {
    expect(MCP_GRANT_PROBLEM_TEXT.archived).toContain('Settings → MCP')
    expect(MCP_GRANT_PROBLEM_TEXT.excluded).toContain('MCP tab')
  })
})
