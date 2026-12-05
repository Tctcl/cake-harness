import { describe, expect, it } from 'vitest'

import type { McpAuthLaunch } from './auth-resolution.ts'
import { authEnv, authHeaders, authProblem, chooseAuth, MCP_CREDENTIAL_ENV } from './auth-resolution.js'

const launch = (overrides: Partial<McpAuthLaunch> = {}): McpAuthLaunch => ({
  id: 'auth-1',
  kind: 'bearer',
  headerName: null,
  envName: null,
  secret: 's3cret',
  accessToken: null,
  expiresAt: null,
  status: 'ok',
  ...overrides,
})

describe('what an MCP server is told to authenticate with', () => {
  it('sends a bearer token as an Authorization header over http and as one variable over stdio', () => {
    expect(authHeaders(launch())).toEqual({ authorization: 'Bearer s3cret' })
    expect(authEnv({ GITHUB_HOST: 'github.com' }, launch())).toEqual({
      GITHUB_HOST: 'github.com',
      [MCP_CREDENTIAL_ENV]: 's3cret',
    })
  })

  it('sends a key in the header the row names, and an env secret in the variable it names', () => {
    const key = launch({ kind: 'key', headerName: 'X-Api-Key' })
    expect(authHeaders(key)).toEqual({ 'x-api-key': 's3cret' })
    expect(authEnv({}, key)).toEqual({})
    expect(authEnv({}, launch({ kind: 'env', envName: 'GH_TOKEN' }))).toEqual({ GH_TOKEN: 's3cret' })
  })

  it('uses the OAuth access token where a bearer token would go', () => {
    expect(authHeaders(launch({ kind: 'oauth', secret: null, accessToken: 'at' }))).toEqual({
      authorization: 'Bearer at',
    })
  })

  it('sends nothing for no auth, and nothing when the row carries nothing', () => {
    expect(authHeaders(null)).toEqual({})
    expect(authHeaders(launch({ kind: 'none', secret: null }))).toEqual({})
    expect(authHeaders(launch({ secret: null }))).toEqual({})
    expect(authEnv({ A: '1' }, null)).toEqual({ A: '1' })
  })
})

describe('which auth methods a transport can use', () => {
  it('refuses a header on stdio, a variable on http, and a sign-in on stdio', () => {
    expect(authProblem(launch({ kind: 'key', headerName: 'X' }), 'stdio')).toMatch(/header/)
    expect(authProblem(launch({ kind: 'env', envName: 'X' }), 'http')).toMatch(/variable/)
    expect(authProblem(launch({ kind: 'oauth', secret: null, accessToken: 'at' }), 'stdio')).toMatch(/http/)
  })

  it('refuses a row whose sign-in expired, or that was never completed', () => {
    expect(authProblem(launch({ status: 'needs-reauth' }), 'http')).toMatch(/expired/)
    expect(authProblem(launch({ kind: 'oauth', secret: null, accessToken: null }), 'http')).toMatch(/signed in/)
    expect(
      authProblem(launch({ kind: 'oauth', secret: null, accessToken: 'at', expiresAt: new Date(Date.now() - 1) }), 'http'),
    ).toMatch(/expired/)
  })

  it('accepts each kind on the transport it was meant for', () => {
    expect(authProblem(launch(), 'http')).toBeNull()
    expect(authProblem(launch(), 'stdio')).toBeNull()
    expect(authProblem(launch({ kind: 'none', secret: null }), 'http')).toBeNull()
    expect(authProblem(launch({ kind: 'key', headerName: 'X-Api-Key' }), 'http')).toBeNull()
    expect(authProblem(launch({ kind: 'env', envName: 'GH_TOKEN' }), 'stdio')).toBeNull()
    expect(authProblem(launch({ kind: 'oauth', secret: null, accessToken: 'at' }), 'http')).toBeNull()
  })
})

describe('choosing one auth method for a run', () => {
  const personal = { id: 'a1', label: 'personal' }
  const work = { id: 'a2', label: 'work' }
  const auths = [personal, work]

  it('prefers the agent’s choice, then the project default, then the only method', () => {
    expect(chooseAuth('github', auths, { agentAuthId: 'a2', projectAuthId: 'a1' })?.id).toBe('a2')
    expect(chooseAuth('github', auths, { projectAuthId: 'a1' })?.id).toBe('a1')
    expect(chooseAuth('github', [personal], {})?.id).toBe('a1')
    expect(chooseAuth('github', [], {})).toBeNull()
  })

  it('puts the project’s choice between the agent’s and the project default', () => {
    const third = { id: 'a3', label: 'team' }
    const three = [...auths, third]

    // The per-agent credential still wins: a project cannot spend an agent's key behind its back.
    expect(
      chooseAuth('github', three, { agentAuthId: 'a2', projectAuthId: 'a3' })?.id,
    ).toBe('a2')
    expect(chooseAuth('github', three, { projectAuthId: 'a3' })?.id).toBe('a3')
    // A link that names no method of this server is not a choice, so the next one down decides.
    expect(chooseAuth('github', three, { agentAuthId: 'gone', projectAuthId: 'a3' })?.id).toBe('a3')
  })

  it('refuses to guess when several methods and no choice', () => {
    expect(() => chooseAuth('github', auths, {})).toThrow(/2 auth methods/)
    try {
      chooseAuth('github', auths, {})
    } catch (error) {
      expect((error as { code?: string }).code).toBe('MCP_AUTH_AMBIGUOUS')
    }
  })

  it('falls through a choice that names a method the server no longer has', () => {
    expect(chooseAuth('github', [personal], { agentAuthId: 'gone' })?.id).toBe('a1')
  })
})
