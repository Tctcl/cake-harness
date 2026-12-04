import { AppError } from '../errors.js'

/**
 * How one MCP auth method is sent, in one place because the answer has to be the same for both transports and because a
 * server's row must not carry the rule.
 *
 * | kind     | http                          | stdio                                   |
 * | -------- | ----------------------------- | --------------------------------------- |
 * | `none`   | nothing                       | nothing                                 |
 * | `bearer` | `Authorization: Bearer <…>`   | `MCP_CREDENTIAL=<…>`                    |
 * | `key`    | `<header_name>: <…>`          | refused — a header is not a variable    |
 * | `env`    | refused — a variable is not a header | `<env_name>=<…>`                 |
 * | `oauth`  | `Authorization: Bearer <access>` | refused — an OAuth grant is an http one |
 *
 * Which auth a run uses, first hit wins: the agent's own choice, then the project's choice for that server, then the
 * workspace's default, then the server's only auth, then `none`. Several auths with none of the first three answered is
 * ambiguous, and refusing names the server rather than guessing who pays.
 */

export const MCP_AUTH_KINDS = ['none', 'key', 'bearer', 'oauth', 'env'] as const

export type McpAuthKind = (typeof MCP_AUTH_KINDS)[number]

export type McpTransport = 'stdio' | 'http'

/** The variable a bearer token fills for a stdio server. */
export const MCP_CREDENTIAL_ENV = 'MCP_CREDENTIAL'

/** What a launch needs of an auth row: no sealed value, because the caller has already opened the one it needs. */
export interface McpAuthLaunch {
  readonly kind: McpAuthKind
  readonly headerName: string | null
  readonly envName: string | null
  /** The opened `secret` value, or `null` for the kinds that carry none. */
  readonly secret: string | null
  /** The opened OAuth access token, or `null` while the row has not completed a sign-in. */
  readonly accessToken: string | null
  /** When the OAuth access token stops being accepted; `null` for the kinds that carry none. */
  readonly expiresAt: Date | null
  readonly status: 'ok' | 'needs-reauth'
}

const missing = (auth: McpAuthLaunch): string | null => {
  if (auth.kind === 'key' && auth.headerName === null) return 'its header name is empty'
  if (auth.kind === 'env' && auth.envName === null) return 'its variable name is empty'
  if (auth.kind !== 'oauth' && auth.kind !== 'none' && auth.secret === null) return 'its secret is missing'
  if (auth.kind === 'oauth' && auth.accessToken === null) return 'it has not been signed in to yet'

  return null
}

/** Why a row cannot be used with this transport, or `null` when it can. */
export const authProblem = (auth: McpAuthLaunch, transport: McpTransport): string | null => {
  if (auth.status === 'needs-reauth') return 'the sign-in for it expired'
  if (auth.expiresAt !== null && auth.expiresAt.getTime() <= Date.now()) return 'the sign-in for it expired'
  if (transport === 'stdio' && auth.kind === 'key') return 'a header cannot be set on a stdio server'
  if (transport === 'stdio' && auth.kind === 'oauth') return 'a sign-in only applies to an http server'
  if (transport === 'http' && auth.kind === 'env') return 'a variable only applies to a stdio server'

  return missing(auth)
}

/** The headers every request to an http server carries. */
export const authHeaders = (auth: McpAuthLaunch | null): Record<string, string> => {
  if (auth === null || auth.kind === 'none' || auth.kind === 'env') return {}
  const token = auth.kind === 'oauth' ? auth.accessToken : auth.secret
  if (token === null) return {}
  if (auth.kind === 'key' && auth.headerName !== null) return { [auth.headerName.toLowerCase()]: token }

  return { authorization: `Bearer ${token}` }
}

/** The literal variables of a stdio server, plus the one the chosen auth fills. */
export const authEnv = (
  env: Readonly<Record<string, string>>,
  auth: McpAuthLaunch | null,
): Record<string, string> => {
  if (auth === null || auth.kind === 'none' || auth.kind === 'key' || auth.kind === 'oauth') return { ...env }
  const value = auth.secret
  if (value === null) return { ...env }
  // `env` names the variable the server's own code reads; a bearer token falls back to the fixed name both docs use.
  const name = auth.kind === 'env' ? auth.envName : MCP_CREDENTIAL_ENV
  if (name === null) return { ...env }

  return { ...env, [name]: value }
}

/** One auth method, reduced to what choosing between them needs. */
export interface AuthCandidate {
  readonly id: string
  readonly label: string
}

/**
 * Which of a server's auth methods a run uses. `agentAuthId` is the agent's own choice — per-agent credential still wins
 * over everything — `projectAuthId` the project the thread is filed under, `workspaceDefaultAuthId` the workspace's
 * default for this server; `undefined` for any of them means that link did not name one.
 */
export const chooseAuth = (
  serverName: string,
  auths: readonly AuthCandidate[],
  options: {
    readonly agentAuthId?: string | undefined
    readonly projectAuthId?: string | undefined
    readonly workspaceDefaultAuthId?: string | undefined
  },
): AuthCandidate | null => {
  const named = [options.agentAuthId, options.projectAuthId, options.workspaceDefaultAuthId].filter(
    (id): id is string => id !== undefined && id !== null,
  )
  for (const id of named) {
    const found = auths.find((auth) => auth.id === id)
    if (found !== undefined) return found
  }
  if (auths.length === 0) return null
  if (auths.length === 1) return auths[0] ?? null

  throw new AppError(
    `the MCP server "${serverName}" has ${String(auths.length)} auth methods and none was chosen for this run`,
    { statusCode: 409, code: 'MCP_AUTH_AMBIGUOUS' },
  )
}
