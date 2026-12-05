import { createHash, randomBytes } from 'node:crypto'

import { AppError } from '../errors.js'

/**
 * What it takes to sign in to an MCP server, per the MCP authorization spec: OAuth 2.1 with PKCE (S256, mandatory), an
 * RFC 8707 `resource` naming the server, discovery through the server's own `WWW-Authenticate` → RFC 9728 protected
 * resource metadata → RFC 8414 authorization-server metadata, and RFC 7591 dynamic client registration where the
 * authorization server offers it. Nothing here is hardcoded per server: what is discovered is stored on the auth row.
 *
 * The browser has to come back somewhere, so the redirect URI is a real page in the settings window (`/settings/mcp`).
 * A server that only shows a code is not a problem: the same finish call accepts a pasted one.
 */

/** Where a browser comes back to: the MCP section of the settings window hears `code` and `state` when it is open. */
export const MCP_REDIRECT_PATH = '/settings/mcp'

/** How long a sign-in attempt stays usable. Long enough to read a consent screen, short enough to forget it. */
export const MCP_OAUTH_FLOW_MS = 15 * 60 * 1000

export interface OAuthDiscovery {
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly registrationEndpoint: string | null
  /** The RFC 8707 resource the token is for: the MCP endpoint itself unless the metadata names another. */
  readonly resource: string | null
  readonly scopes: readonly string[]
}

export interface RegisteredClient {
  readonly clientId: string
  readonly clientSecret: string | null
}

export interface OAuthTokens {
  readonly accessToken: string
  readonly refreshToken: string | null
  readonly expiresAt: Date | null
}

export interface OAuthDeps {
  /** Injected so the walk is testable without a network. */
  readonly fetch: typeof fetch
  /** What is appended to build the redirect URI, e.g. `https://cake.example.com`. */
  readonly publicUrl: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const stringAt = (value: unknown, key: string): string | null => {
  const found = isRecord(value) ? value[key] : undefined

  return typeof found === 'string' && found !== '' ? found : null
}

const arrayAt = (value: unknown, key: string): readonly unknown[] =>
  isRecord(value) && Array.isArray(value[key]) ? (value[key] as readonly unknown[]) : []

export const jsonOf = async (response: Response): Promise<unknown> => {
  try {
    return await response.json()
  } catch {
    return null
  }
}

const unreachable = (what: string, response: Response): AppError =>
  new AppError(`the MCP server's ${what} answered ${String(response.status)}`, {
    statusCode: 502,
    code: 'MCP_OAUTH_DISCOVERY_FAILED',
  })

/** `Bearer resource_metadata="https://…"` out of a `WWW-Authenticate` header, which is where discovery starts. */
export const resourceMetadataOf = (header: string | null): string | null => {
  if (header === null) return null
  const match = /resource_metadata\s*=\s*"([^"]+)"/i.exec(header)

  return match?.[1] ?? null
}

/** The well-known URLs a server's metadata may live at, in the order they are tried. */
const protectedResourceUrls = (serverUrl: string, advertised: string | null): readonly string[] => {
  if (advertised !== null) return [advertised]
  const url = new URL(serverUrl)
  // RFC 9728 puts the resource's path after the suffix; a bare origin is the common case and needs no path.
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')

  return [`${url.origin}/.well-known/oauth-protected-resource${path}`]
}

const authorizationServerUrls = (issuer: string): readonly string[] => {
  const url = new URL(issuer)
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')

  return [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ]
}

const authorizationServerOf = async (deps: OAuthDeps, serverUrl: string): Promise<string> => {
  // An unauthenticated call is what makes a server say where its resource metadata lives; a server that answers 200 has
  // nothing to advertise and the well-known path below covers it.
  const probe = await deps.fetch(serverUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  const advertised = resourceMetadataOf(probe.headers.get('www-authenticate'))

  for (const candidate of protectedResourceUrls(serverUrl, advertised)) {
    const metadata = await deps.fetch(candidate, { headers: { accept: 'application/json' } })
    if (!metadata.ok) continue
    const issuer = arrayAt(await jsonOf(metadata), 'authorization_servers')
      .find((entry): entry is string => typeof entry === 'string' && entry !== '')
    if (issuer !== undefined) return issuer
  }

  // No protected-resource metadata: the server's own origin is the authorization server, which older servers assume.
  return new URL(serverUrl).origin
}

/** Walk the metadata to what a sign-in needs, or fail with what answered instead of guessing endpoints. */
export const discoverAuthorizationServer = async (deps: OAuthDeps, serverUrl: string): Promise<OAuthDiscovery> => {
  const issuer = await authorizationServerOf(deps, serverUrl)
  let last: Response | undefined
  for (const candidate of authorizationServerUrls(issuer)) {
    const response = await deps.fetch(candidate, { headers: { accept: 'application/json' } })
    last = response
    if (!response.ok) continue
    const metadata = await jsonOf(response)
    const authorizationEndpoint = stringAt(metadata, 'authorization_endpoint')
    const tokenEndpoint = stringAt(metadata, 'token_endpoint')
    if (authorizationEndpoint === null || tokenEndpoint === null) continue
    const scopes = arrayAt(metadata, 'scopes_supported').filter(
      (scope): scope is string => typeof scope === 'string',
    )

    return {
      authorizationEndpoint,
      tokenEndpoint,
      registrationEndpoint: stringAt(metadata, 'registration_endpoint'),
      resource: serverUrl,
      scopes,
    }
  }

  throw unreachable(
    'authorization-server metadata',
    last ?? new Response(null, { status: 404 }),
  )
}

/** RFC 7591 registration, needing nothing from the person: the client is this install, named as such. */
export const registerClient = async (
  deps: OAuthDeps,
  discovery: OAuthDiscovery,
  clientName: string,
): Promise<RegisteredClient | null> => {
  if (discovery.registrationEndpoint === null) return null
  const redirectUris = [redirectUriOf(deps)]
  const response = await deps.fetch(discovery.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  })
  if (!response.ok) throw unreachable('client registration', response)
  const body = await jsonOf(response)
  const clientId = stringAt(body, 'client_id')
  if (clientId === null) throw unreachable('client registration', response)

  return { clientId, clientSecret: stringAt(body, 'client_secret') }
}

export const redirectUriOf = (deps: OAuthDeps): string =>
  `${deps.publicUrl.replace(/\/+$/, '')}${MCP_REDIRECT_PATH}`

/** PKCE: a fresh verifier per attempt, and the S256 challenge the authorization server sees. */
export const pkcePair = (): { readonly verifier: string; readonly challenge: string } => {
  const verifier = randomBytes(32).toString('base64url')

  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export const stateOf = (): string => randomBytes(16).toString('base64url')

export interface AuthorizationUrlInput {
  readonly discovery: OAuthDiscovery
  readonly clientId: string
  readonly redirectUri: string
  readonly state: string
  readonly challenge: string
}

export const authorizationUrl = (input: AuthorizationUrlInput): string => {
  const url = new URL(input.discovery.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('state', input.state)
  url.searchParams.set('code_challenge', input.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (input.discovery.resource !== null) url.searchParams.set('resource', input.discovery.resource)
  if (input.discovery.scopes.length > 0) url.searchParams.set('scope', input.discovery.scopes.join(' '))

  return url.toString()
}

export interface ExchangeInput {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientSecret: string | null
  readonly code: string
  readonly verifier: string
  readonly redirectUri: string
  readonly resource: string | null
}

/** `grant_type=authorization_code` as RFC 6749 §4.1.3 spells it, with PKCE and the resource it was issued for. */
export const exchangeCode = async (deps: OAuthDeps, input: ExchangeInput): Promise<OAuthTokens> => {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.verifier,
  })
  if (input.resource !== null) form.set('resource', input.resource)
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  }
  if (input.clientSecret !== null) {
    headers['authorization'] = `Basic ${Buffer.from(`${input.clientId}:${input.clientSecret}`).toString('base64')}`
  }
  const response = await deps.fetch(input.tokenEndpoint, { method: 'POST', headers, body: form.toString() })
  if (!response.ok) throw unreachable('token endpoint', response)

  const tokens = tokensOf(await jsonOf(response))
  if (tokens === null) throw unreachable('token endpoint', response)

  return tokens
}

/**
 * A token response, reduced to what is stored. `expires_in` is turned into an instant here, with a minute of slack: a
 * token fetched at the edge of its life must not be handed to a run that will outlast it.
 */
export const tokensOf = (body: unknown): OAuthTokens | null => {
  const accessToken = stringAt(body, 'access_token')
  if (accessToken === null) return null
  const expiresIn = isRecord(body) && typeof body['expires_in'] === 'number' ? body['expires_in'] : null

  return {
    accessToken,
    refreshToken: stringAt(body, 'refresh_token'),
    expiresAt: expiresIn === null ? null : new Date(Date.now() + expiresIn * 1000 - 60_000),
  }
}
