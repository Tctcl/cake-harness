import { describe, expect, it } from 'vitest'

import type { OAuthDiscovery } from './oauth.js'
import {
  authorizationUrl,
  discoverAuthorizationServer,
  exchangeCode,
  MCP_REDIRECT_PATH,
  pkcePair,
  redirectUriOf,
  registerClient,
  resourceMetadataOf,
} from './oauth.js'

/** A fetch stub keyed by URL, so the walk is asserted rather than hoped for. */
const fetchOf = (answers: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) => {
  const seen: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    seen.push(url)
    const answer = answers[url]
    if (answer === undefined) return new Response(null, { status: 404 })

    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json', ...answer.headers },
    })
  }) as typeof globalThis.fetch

  return { fetch, seen }
}

const deps = (fetch: typeof globalThis.fetch) => ({ fetch, publicUrl: 'https://cake.example.com' })

describe('where an MCP server says its authorization server is', () => {
  it('reads the metadata URL out of WWW-Authenticate, which is what an unauthenticated call is for', () => {
    expect(resourceMetadataOf('Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"')).toBe(
      'https://mcp.example.com/.well-known/oauth-protected-resource',
    )
    expect(resourceMetadataOf('Bearer realm="x"')).toBeNull()
    expect(resourceMetadataOf(null)).toBeNull()
  })

  it('walks the advertised protected-resource metadata to its authorization server', async () => {
    const { fetch, seen } = fetchOf({
      'https://mcp.example.com/mcp': {
        status: 401,
        headers: { 'www-authenticate': 'Bearer resource_metadata="https://mcp.example.com/prm"' },
      },
      'https://mcp.example.com/prm': { body: { authorization_servers: ['https://auth.example.com'] } },
      'https://auth.example.com/.well-known/oauth-authorization-server': {
        body: {
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          registration_endpoint: 'https://auth.example.com/register',
          scopes_supported: ['repo', 'read:user'],
        },
      },
    })

    await expect(discoverAuthorizationServer(deps(fetch), 'https://mcp.example.com/mcp')).resolves.toEqual({
      authorizationEndpoint: 'https://auth.example.com/authorize',
      tokenEndpoint: 'https://auth.example.com/token',
      registrationEndpoint: 'https://auth.example.com/register',
      resource: 'https://mcp.example.com/mcp',
      scopes: ['repo', 'read:user'],
    })
    expect(seen).toContain('https://mcp.example.com/prm')
  })

  it('falls back to the server’s own origin when nothing advertises a metadata document', async () => {
    const { fetch } = fetchOf({
      'https://mcp.example.com/mcp': { status: 200 },
      'https://mcp.example.com/.well-known/oauth-protected-resource': { status: 404 },
      'https://mcp.example.com/.well-known/oauth-authorization-server': {
        body: {
          authorization_endpoint: 'https://mcp.example.com/authorize',
          token_endpoint: 'https://mcp.example.com/token',
        },
      },
    })

    const discovery = await discoverAuthorizationServer(deps(fetch), 'https://mcp.example.com/mcp')
    expect(discovery.authorizationEndpoint).toBe('https://mcp.example.com/authorize')
    expect(discovery.registrationEndpoint).toBeNull()
  })

  it('fails loudly when no metadata answers, naming what was last tried', async () => {
    const { fetch } = fetchOf({})
    await expect(discoverAuthorizationServer(deps(fetch), 'https://mcp.example.com/mcp')).rejects.toThrow(
      /authorization-server metadata answered 404/,
    )
  })
})

describe('the sign-in a browser is sent to', () => {
  const discovery: OAuthDiscovery = {
    authorizationEndpoint: 'https://auth.example.com/authorize',
    tokenEndpoint: 'https://auth.example.com/token',
    registrationEndpoint: null,
    resource: 'https://mcp.example.com/mcp',
    scopes: ['repo'],
  }

  it('registers a client where the authorization server offers dynamic registration, and not where it does not', async () => {
    const { fetch, seen } = fetchOf({
      'https://auth.example.com/register': { body: { client_id: 'client-1', client_secret: 'cs' } },
    })
    await expect(
      registerClient(deps(fetch), { ...discovery, registrationEndpoint: 'https://auth.example.com/register' }, 'Cake (github)'),
    ).resolves.toEqual({ clientId: 'client-1', clientSecret: 'cs' })
    expect(seen).toEqual(['https://auth.example.com/register'])

    await expect(registerClient(deps(fetch), discovery, 'Cake (github)')).resolves.toBeNull()
  })

  it('asks for PKCE S256, the state, the resource and the redirect into the settings window', () => {
    const pkce = pkcePair()
    expect(pkce.verifier).not.toBe(pkce.challenge)
    const url = new URL(
      authorizationUrl({
        discovery,
        clientId: 'client-1',
        redirectUri: redirectUriOf(deps(fetchOf({}).fetch)),
        state: 'state-1',
        challenge: pkce.challenge,
      }),
    )

    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(pkce.challenge)
    expect(url.searchParams.get('resource')).toBe('https://mcp.example.com/mcp')
    expect(url.searchParams.get('scope')).toBe('repo')
    expect(url.searchParams.get('redirect_uri')).toBe(`https://cake.example.com${MCP_REDIRECT_PATH}`)
  })

  it('stores what the token endpoint answered, with a minute of slack on the expiry', async () => {
    const { fetch } = fetchOf({
      'https://auth.example.com/token': {
        body: { access_token: 'at', refresh_token: 'rt', expires_in: 600 },
      },
    })
    const tokens = await exchangeCode(deps(fetch), {
      tokenEndpoint: 'https://auth.example.com/token',
      clientId: 'client-1',
      clientSecret: null,
      code: 'code-1',
      verifier: 'verifier-1',
      redirectUri: `https://cake.example.com${MCP_REDIRECT_PATH}`,
      resource: discovery.resource,
    })

    expect(tokens.accessToken).toBe('at')
    expect(tokens.refreshToken).toBe('rt')
    expect(tokens.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 500_000)
    expect(tokens.expiresAt?.getTime()).toBeLessThan(Date.now() + 600_000)
  })

  it('reports a refused exchange instead of storing an empty token', async () => {
    const { fetch } = fetchOf({ 'https://auth.example.com/token': { status: 400, body: { error: 'invalid_grant' } } })
    await expect(
      exchangeCode(deps(fetch), {
        tokenEndpoint: 'https://auth.example.com/token',
        clientId: 'client-1',
        clientSecret: null,
        code: 'bad',
        verifier: 'verifier-1',
        redirectUri: `https://cake.example.com${MCP_REDIRECT_PATH}`,
        resource: null,
      }),
    ).rejects.toThrow(/token endpoint answered 400/)
  })
})
