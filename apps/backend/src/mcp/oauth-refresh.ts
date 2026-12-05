import type { Logger } from '../logger.js'
import type { McpOauthTokens } from './auth-repository.js'
import type { McpAuthKind } from './auth-resolution.js'
import type { OAuthDeps, OAuthTokens } from './oauth.js'
import { jsonOf, tokensOf } from './oauth.js'

/**
 * Keeping an MCP OAuth grant alive without asking the person to sign in again: the refresh-token grant of RFC 6749 §6
 * against the token endpoint discovery already found, with the client the sign-in used.
 *
 * Two callers ask for this and they must not stampede — a run about to spend a token that is already past its expiry, and
 * a call the server answered with 401. Both go through one flight per auth: a rotation the authorization server answers
 * with a new refresh token would otherwise be raced, and the losing request would spend a token that no longer exists.
 * A refresh that fails marks the auth as needing a sign-in, which is what the settings window and the next run read.
 */

export interface RefreshInput {
  readonly tokenEndpoint: string
  readonly clientId: string
  readonly clientSecret: string | null
  readonly refreshToken: string
  readonly resource: string | null
}

/** `grant_type=refresh_token`, sent as the code exchange is: a form body, Basic auth only when a secret exists. */
export const refreshAccess = async (deps: OAuthDeps, input: RefreshInput): Promise<OAuthTokens> => {
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: input.clientId,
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
  if (!response.ok) throw new Error(`the MCP server's token endpoint answered ${String(response.status)}`)
  const tokens = tokensOf(await jsonOf(response))
  if (tokens === null) throw new Error("the MCP server's token endpoint answered without an access token")

  return tokens
}

/** What one auth row has to say for a refresh to be possible, opened. */
export interface McpRefreshMaterial {
  readonly kind: McpAuthKind
  readonly status: 'ok' | 'needs-reauth'
  readonly accessToken: string | null
  readonly refreshToken: string | null
  readonly expiresAt: Date | null
  readonly tokenEndpoint: string | null
  readonly clientId: string | null
  readonly clientSecret: string | null
  readonly resource: string | null
}

/** The slice of the auth repository a keeper writes through; the class satisfies it, a test does not need a pool. */
export interface McpRefreshStore {
  refreshMaterial(ownerId: string, serverId: string, id: string): Promise<McpRefreshMaterial | undefined>
  storeTokens(ownerId: string, serverId: string, id: string, tokens: McpOauthTokens): Promise<unknown>
  markNeedsReauth(ownerId: string, serverId: string, id: string): Promise<void>
}

export interface McpTokenKeeper {
  /** Refresh when the stored token is past its expiry. A token with no expiry is left alone. */
  ensure(serverId: string, authId: string): Promise<void>
  /** The server answered 401: refresh whatever the expiry says. `false` when the auth can no longer be used. */
  reauthorize(serverId: string, authId: string): Promise<boolean>
}

export interface McpTokenKeeperOptions {
  readonly ownerId: string
  readonly store: McpRefreshStore
  readonly fetch: typeof fetch
  readonly log: Logger
}

export const createMcpTokenKeeper = (options: McpTokenKeeperOptions): McpTokenKeeper => {
  // One flight per auth: the second caller waits for the first rather than rotating a refresh token twice.
  const flights = new Map<string, Promise<boolean>>()

  const spend = async (serverId: string, authId: string): Promise<boolean> => {
    const material = await options.store.refreshMaterial(options.ownerId, serverId, authId)
    if (material === undefined || material.kind !== 'oauth' || material.status === 'needs-reauth') return false
    if (material.refreshToken === null || material.tokenEndpoint === null || material.clientId === null) {
      // Nothing to refresh with: an expired grant of this shape has to be signed in to again.
      await options.store.markNeedsReauth(options.ownerId, serverId, authId)

      return false
    }

    try {
      const refreshed = await refreshAccess(
        { fetch: options.fetch, publicUrl: '' },
        {
          tokenEndpoint: material.tokenEndpoint,
          clientId: material.clientId,
          clientSecret: material.clientSecret,
          refreshToken: material.refreshToken,
          resource: material.resource,
        },
      )
      await options.store.storeTokens(options.ownerId, serverId, authId, {
        accessToken: refreshed.accessToken,
        // A server may rotate the refresh token; one that does not keeps sending the pair it already issued.
        refreshToken: refreshed.refreshToken ?? material.refreshToken,
        expiresAt: refreshed.expiresAt,
      })

      return true
    } catch (error) {
      options.log.warn(
        { serverId, authId, reason: error instanceof Error ? error.message : String(error) },
        'an MCP sign-in could not be refreshed',
      )
      await options.store.markNeedsReauth(options.ownerId, serverId, authId)

      return false
    }
  }

  const refresh = async (serverId: string, authId: string): Promise<boolean> => {
    const key = `${serverId}:${authId}`
    const flying = flights.get(key)
    if (flying !== undefined) return await flying
    const flight = spend(serverId, authId).finally(() => {
      flights.delete(key)
    })
    flights.set(key, flight)

    return await flight
  }

  return {
    async ensure(serverId, authId) {
      const material = await options.store.refreshMaterial(options.ownerId, serverId, authId)
      if (material === undefined || material.kind !== 'oauth') return
      if (material.expiresAt === null || material.expiresAt.getTime() > Date.now()) return
      await refresh(serverId, authId)
    },

    reauthorize: refresh,
  }
}
