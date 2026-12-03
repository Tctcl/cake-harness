import { describe, expect, it } from 'vitest'

import { MCP_CREDENTIAL_ENV, launchEnv, launchHeaders } from './credentials.js'

describe('what an MCP server is told to authenticate with', () => {
  it('keeps the row’s own variables and adds the credential under one fixed name', () => {
    expect(launchEnv({ GITHUB_HOST: 'github.com' }, 'ghp_secret')).toEqual({
      GITHUB_HOST: 'github.com',
      [MCP_CREDENTIAL_ENV]: 'ghp_secret',
    })
    expect(launchEnv({ GITHUB_HOST: 'github.com' }, undefined)).toEqual({ GITHUB_HOST: 'github.com' })
  })

  it('sends the credential as a bearer token over http, and nothing when there is none', () => {
    expect(launchHeaders('ghp_secret')).toEqual({ authorization: 'Bearer ghp_secret' })
    expect(launchHeaders(undefined)).toEqual({})
  })
})
