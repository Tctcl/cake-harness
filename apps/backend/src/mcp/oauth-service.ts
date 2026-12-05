import { AppError } from '../errors.js'
import type { McpServerAuthRepository } from './auth-repository.js'
import type { McpOauthFlowRepository } from './oauth-flow-repository.js'
import type { OAuthDeps } from './oauth.js'
import {
  authorizationUrl,
  discoverAuthorizationServer,
  exchangeCode,
  pkcePair,
  redirectUriOf,
  registerClient,
  stateOf,
} from './oauth.js'
import type { McpServerRepository } from './server-repository.js'

/**
 * The two halves of an MCP sign-in, split by the browser: `start` discovers the authorization server, registers a client
 * where the server allows it, and answers the URL to visit; `finish` takes the code back — pasted or echoed to
 * `/settings/mcp` — and stores the tokens. Nothing about a particular server is hardcoded.
 */
export interface McpOauthService {
  start(serverId: string, authId: string): Promise<{
    readonly flowId: string
    readonly authorizationUrl: string
    readonly redirectUri: string
  }>
  finish(input: {
    readonly code: string
    readonly flowId?: string | undefined
    readonly state?: string | undefined
  }): Promise<{ readonly serverId: string; readonly authId: string }>
}

export interface McpOauthServiceOptions {
  readonly ownerId: string
  readonly servers: McpServerRepository
  readonly auths: McpServerAuthRepository
  readonly flows: McpOauthFlowRepository
  readonly publicUrl: string
  readonly fetch: typeof fetch
}

const invalid = (message: string): AppError =>
  new AppError(message, { statusCode: 400, code: 'MCP_OAUTH_INVALID' })

export const createMcpOauthService = (options: McpOauthServiceOptions): McpOauthService => {
  const deps: OAuthDeps = { fetch: options.fetch, publicUrl: options.publicUrl }

  return {
    async start(serverId, authId) {
      const server = await options.servers.find(options.ownerId, serverId)
      if (server === undefined) {
        throw new AppError('the MCP server does not exist', { statusCode: 404, code: 'MCP_NOT_FOUND' })
      }
      if (server.transport !== 'http' || server.url === null) {
        throw invalid('only an http MCP server can be signed in to')
      }
      const auth = await options.auths.find(options.ownerId, serverId, authId)
      if (auth === undefined) {
        throw new AppError('that auth method does not exist', { statusCode: 404, code: 'MCP_AUTH_NOT_FOUND' })
      }
      if (auth.kind !== 'oauth') throw invalid('that auth method is not a sign-in')

      const discovery = await discoverAuthorizationServer(deps, server.url)
      // A client configured by hand — the only route into a server that offers no dynamic registration — is reused as
      // it stands; only a server with neither a stored nor a registered client asks for one.
      const stored = await options.auths.oauthMaterial(options.ownerId, serverId, authId)
      let clientId = auth.oauth.clientId
      let clientSecret = stored.clientSecret
      if (clientId === null) {
        const registered = await registerClient(deps, discovery, `Cake (${server.name})`)
        if (registered === null) {
          throw new AppError(
            'the MCP server does not offer dynamic client registration, so Cake needs a client id and secret for it',
            { statusCode: 502, code: 'MCP_OAUTH_NO_REGISTRATION' },
          )
        }
        clientId = registered.clientId
        clientSecret = registered.clientSecret
      }

      const redirectUri = redirectUriOf(deps)
      await options.auths.storeRegistration(options.ownerId, serverId, authId, {
        authorizationEndpoint: discovery.authorizationEndpoint,
        tokenEndpoint: discovery.tokenEndpoint,
        registrationEndpoint: discovery.registrationEndpoint,
        clientId,
        clientSecret,
        resource: discovery.resource,
        scopes: discovery.scopes,
      })

      const state = stateOf()
      const pkce = pkcePair()
      const flowId = await options.flows.start({
        ownerId: options.ownerId,
        authId,
        state,
        verifier: pkce.verifier,
        redirectUri,
      })

      return {
        flowId,
        redirectUri,
        authorizationUrl: authorizationUrl({
          discovery,
          clientId,
          redirectUri,
          state,
          challenge: pkce.challenge,
        }),
      }
    },

    async finish(input) {
      const flow = await options.flows.consume(options.ownerId, { id: input.flowId, state: input.state })
      const auth = await options.auths.findAny(options.ownerId, flow.authId)
      if (auth === undefined) throw invalid('that sign-in attempt names an auth method that is gone')
      const material = await options.auths.oauthMaterial(options.ownerId, auth.serverId, auth.id)
      const tokenEndpoint = auth.oauth.tokenEndpoint
      if (tokenEndpoint === null || auth.oauth.clientId === null) {
        throw invalid('that sign-in attempt has no registered client')
      }

      const tokens = await exchangeCode(deps, {
        tokenEndpoint,
        clientId: auth.oauth.clientId,
        clientSecret: material.clientSecret,
        code: input.code,
        verifier: flow.verifier,
        redirectUri: flow.redirectUri,
        resource: auth.oauth.resource,
      })
      await options.auths.storeTokens(options.ownerId, auth.serverId, auth.id, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? material.refreshToken,
        expiresAt: tokens.expiresAt,
      })

      return { serverId: auth.serverId, authId: auth.id }
    },
  }
}
