import type { OAuthCredential } from '@earendil-works/pi-ai'
import { randomUUID } from 'node:crypto'
import type { Pool, QueryResultRow } from 'pg'

import { AppError } from '../errors.js'
import type { SecretBox } from '../auth/secret-box.js'
import type { Value } from '../storage/postgres/db.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import type { AccountRepository, NewAccount, ProviderAccount } from './accounts.js'
import { cachedCatalogOf } from './accounts.js'
import { providerDescriptor, providerFactory } from './catalog.js'

/** The two shapes Cake starts: a code the person pastes back, or a code the provider shows and the server polls. */
export type OAuthShape = 'paste' | 'device'

/** What one provider's login needs. Tokens are exchanged by Cake; refresh stays pi-ai's (see `oauthRefresh`). */
export interface OAuthSpec {
  readonly shape: OAuthShape
  /** Where the browser goes to authorise (paste) or the provider's device-code endpoint (device). */
  readonly authorizeUrl: string
  readonly tokenUrl: string
  readonly clientId: string
  readonly scope: string
  /** The redirect URI the exchange is made with: Anthropic's copy-code page, Codex's loopback alias. */
  readonly redirectUri: string
  /** How the device endpoint and the token endpoint want their bodies. */
  readonly encoding: 'form' | 'json'
  /** Extra query parameters the provider's authorize URL requires. */
  readonly extras?: Readonly<Record<string, string>>
  /** A GitHub device grant hands back a token that must still be exchanged for the provider's own. */
  readonly deriveFromRefresh?: boolean
}

const SCOPES_ANTHROPIC =
  'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload'

/**
 * The providers Cake can sign into, mirroring pi-ai's own constants (`dist/auth/oauth/*.js`). Only the login front half is
 * here: refresh and `toAuth` stay pi-ai's, because they carry the provider-specific rotation and per-credential endpoints.
 */
export const OAUTH_SPECS: Readonly<Record<string, OAuthSpec>> = {
  anthropic: {
    shape: 'paste',
    authorizeUrl: 'https://claude.ai/oauth/authorize',
    tokenUrl: 'https://platform.claude.com/v1/oauth/token',
    clientId: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
    scope: SCOPES_ANTHROPIC,
    redirectUri: 'https://platform.claude.com/oauth/code/callback',
    encoding: 'json',
    // The login method the copy-code flow declares, so the page shows a code instead of redirecting to a dead loopback URL.
    extras: { code: 'true' },
  },
  'openai-codex': {
    shape: 'paste',
    authorizeUrl: 'https://auth.openai.com/oauth/authorize',
    tokenUrl: 'https://auth.openai.com/oauth/token',
    clientId: 'app_EMoamEEZ73f0CkXaXp7hrann',
    scope: 'openid profile email offline_access',
    redirectUri: 'http://localhost:1455/auth/callback',
    encoding: 'form',
    extras: { id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true', originator: 'cake' },
  },
  'github-copilot': {
    shape: 'device',
    authorizeUrl: 'https://github.com/login/device/code',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    // pi-ai ships this client id base64-encoded; the GitHub device grant needs it in the clear.
    clientId: Buffer.from('SXYxLmI1MDdhMDhjODdlY2ZlOTg=', 'base64').toString('utf8'),
    scope: 'read:user',
    redirectUri: '',
    encoding: 'form',
    deriveFromRefresh: true,
  },
  xai: {
    shape: 'device',
    authorizeUrl: 'https://auth.x.ai/oauth2/device/code',
    tokenUrl: 'https://auth.x.ai/oauth2/token',
    clientId: 'b1a00492-073a-47ea-816f-4c329264a828',
    scope: 'openid profile email offline_access grok-cli:access api:access',
    redirectUri: '',
    encoding: 'form',
  },
}

const CLOCK_SKEW_MS = 5 * 60_000
const FLOW_TTL_MS = 15 * 60_000
const REQUEST_TIMEOUT_MS = 30_000

/** A login in progress, as a page shows it. Nothing secret is in here. */
export interface OAuthFlowView {
  readonly id: string
  readonly provider: string
  readonly kind: OAuthShape
  readonly status: 'pending' | 'complete' | 'failed'
  /** Where the person has to go, for either shape. */
  readonly url: string
  /** Only for a device flow: the code the provider shows, and where to enter it. */
  readonly userCode: string | null
  readonly verificationUri: string | null
  readonly expiresAt: string
  /** Why a failed flow failed, in the provider's own words. */
  readonly detail: string | null
  /** The account a finished flow created. */
  readonly accountId: string | null
}

export interface OAuthServiceOptions {
  readonly ownerId: string
  readonly accounts: AccountRepository
  readonly secrets: SecretBox
  readonly schema: PostgresSchema
  readonly pool: Pool
  readonly now?: () => Date
  /** Called once a flow created an account, so the router can register its provider and rebuild the list. */
  readonly onAccount: (account: ProviderAccount) => Promise<void>
  readonly fetch?: typeof fetch
}

/** A submitted code, in either shape: the paste field, or the token the device poll just returned. */
interface Exchanged {
  readonly access: string
  readonly refresh: string
  readonly expiresAt: Date
  readonly meta: Readonly<Record<string, unknown>>
}

interface FlowRow {
  readonly id: string
  readonly provider: string
  readonly kind: OAuthShape
  readonly status: 'pending' | 'complete' | 'failed'
  readonly state: string | null
  readonly verifier: string | null
  readonly device_code: string | null
  readonly verification_uri: string | null
  readonly user_code: string | null
  readonly interval_seconds: number
  readonly account_id: string | null
  readonly detail: string | null
  readonly expires_at: Date
}

const COLUMNS =
  'id, provider, kind, status, state, verifier, device_code, verification_uri, user_code, interval_seconds, account_id, detail, expires_at'

const statements = (schema: PostgresSchema) => {
  const { tables } = schema

  return {
    insert: `INSERT INTO ${tables.oauthFlows}
      (id, owner_id, provider, kind, state, verifier, device_code, verification_uri, user_code, interval_seconds, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    find: `SELECT ${COLUMNS} FROM ${tables.oauthFlows} WHERE owner_id = $1 AND id = $2`,
    complete: `UPDATE ${tables.oauthFlows} SET status = 'complete', account_id = $3 WHERE owner_id = $1 AND id = $2`,
    fail: `UPDATE ${tables.oauthFlows} SET status = 'failed', detail = $3 WHERE owner_id = $1 AND id = $2`,
    consume: `DELETE FROM ${tables.oauthFlows} WHERE owner_id = $1 AND id = $2`,
    sweep: `DELETE FROM ${tables.oauthFlows} WHERE expires_at < now()`,
  }
}

const poolRows = async <R extends QueryResultRow>(pool: Pool, text: string, values: readonly Value[] = []): Promise<R[]> =>
  (await pool.query<R>(text, [...values])).rows

const toView = (row: FlowRow, provider: string): OAuthFlowView => ({
  id: row.id,
  provider: row.provider,
  kind: row.kind,
  status: row.status,
  url: OAUTH_SPECS[row.provider]?.authorizeUrl ?? provider,
  userCode: row.user_code,
  verificationUri: row.verification_uri,
  expiresAt: row.expires_at.toISOString(),
  detail: row.detail,
  accountId: row.account_id,
})

/** The PKCE pair the paste flows need: the verifier stays server-side, the challenge travels in the URL. */
export const pkce = async (): Promise<{ verifier: string; challenge: string }> => {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))

  return { verifier, challenge: Buffer.from(digest).toString('base64url') }
}

/** The provider's token response, in the one shape a credential is. */
const credentialOf = (body: Record<string, unknown>, now: Date): Exchanged => {
  const access = body['access_token']
  const refresh = body['refresh_token']
  const expiresIn = body['expires_in']
  if (typeof access !== 'string' || access.length === 0) throw new Error('the provider returned no access token')

  return {
    access,
    refresh: typeof refresh === 'string' ? refresh : '',
    expiresAt: new Date(now.getTime() + (typeof expiresIn === 'number' ? expiresIn * 1000 : 3_600_000) - CLOCK_SKEW_MS),
    meta: typeof body['account'] === 'object' && body['account'] !== null ? (body['account'] as Record<string, unknown>) : {},
  }
}

/**
 * Signing in through a provider, started from a page and finished by a code.
 *
 * Every flow is a human round-trip by construction, so nothing here holds a connection: a `paste` flow returns the URL and
 * stores its verifier; a `device` flow stores the code the provider issued and is polled by the page. The flow rows are
 * short-lived, single-use and kept in the database so a restart does not strand a login halfway.
 */
export class OAuthService {
  readonly #options: OAuthServiceOptions
  readonly #sql: ReturnType<typeof statements>
  readonly #clock: () => Date
  readonly #fetch: typeof fetch

  constructor(options: OAuthServiceOptions) {
    this.#options = options
    this.#sql = statements(options.schema)
    this.#clock = options.now ?? ((): Date => new Date())
    this.#fetch = options.fetch ?? fetch
  }

  /** Whether a provider can be signed into, and why not when it cannot. */
  static shapeOf(provider: string): OAuthShape | undefined {
    return OAUTH_SPECS[provider]?.shape
  }

  /** Deletes flows nobody finished. Called at boot: a login in progress does not survive a restart worth waiting for. */
  async sweep(): Promise<void> {
    await this.#options.pool.query(this.#sql.sweep)
  }

  async status(id: string): Promise<OAuthFlowView> {
    const row = await this.#flow(id)
    const descriptor = providerDescriptor(row.provider)

    return toView(row, descriptor?.name ?? row.provider)
  }

  /**
   * Starts a login. A paste flow answers the URL the person has to open; a device flow asks the provider for a code first,
   * so the page has something to show immediately.
   */
  async begin(provider: string, label: string | undefined): Promise<OAuthFlowView & { readonly label: string }> {
    const spec = OAUTH_SPECS[provider]
    const descriptor = providerDescriptor(provider)
    if (spec === undefined || descriptor === undefined) {
      throw new AppError(`${provider} cannot be signed into from Cake.`, {
        statusCode: 400,
        code: 'PROVIDER_OAUTH_UNSUPPORTED',
      })
    }

    const now = this.#clock()
    const expiresAt = new Date(now.getTime() + FLOW_TTL_MS)
    const id = randomUUID()
    const chosen = label ?? descriptor.name

    if (spec.shape === 'paste') {
      const { verifier, challenge } = await pkce()
      const state = randomUUID()
      await this.#options.pool.query(this.#sql.insert, [
        id,
        this.#options.ownerId,
        provider,
        'paste',
        state,
        this.#options.secrets.seal(verifier),
        null,
        null,
        null,
        0,
        expiresAt.toISOString(),
      ])

      return {
        ...toView(
          {
            id,
            provider,
            kind: 'paste',
            status: 'pending',
            state,
            verifier,
            device_code: null,
            verification_uri: null,
            user_code: null,
            interval_seconds: 0,
            account_id: null,
            detail: null,
            expires_at: expiresAt,
          },
          descriptor.name,
        ),
        url: this.#authorizeUrl(spec, challenge, state),
        label: chosen,
      }
    }

    const issued = await this.#deviceCode(spec)
    await this.#options.pool.query(this.#sql.insert, [
      id,
      this.#options.ownerId,
      provider,
      'device',
      null,
      null,
      this.#options.secrets.seal(issued.deviceCode),
      issued.verificationUri,
      issued.userCode,
      issued.intervalSeconds,
      expiresAt.toISOString(),
    ])

    return {
      ...toView(
        {
          id,
          provider,
          kind: 'device',
          status: 'pending',
          state: null,
          verifier: null,
          device_code: null,
          verification_uri: issued.verificationUri,
          user_code: issued.userCode,
          interval_seconds: issued.intervalSeconds,
          account_id: null,
          detail: null,
          expires_at: expiresAt,
        },
        descriptor.name,
      ),
      url: issued.verificationUri,
      label: chosen,
    }
  }

  /**
   * Polls a device flow once. `pending` leaves it open, a token finishes it, a refusal fails it with the provider's words.
   * One poll per call so a page controls the cadence and a backend that hangs up does not keep polling.
   */
  async poll(id: string, label: string | undefined): Promise<OAuthFlowView> {
    const row = await this.#flow(id)
    if (row.kind !== 'device') return toView(row, row.provider)
    if (row.status !== 'pending') return toView(row, row.provider)
    if (row.expires_at.getTime() < this.#clock().getTime()) return this.#fail(id, 'the sign-in expired; start it again')
    const deviceCode = row.device_code === null ? undefined : this.#options.secrets.open(row.device_code)
    if (deviceCode === undefined) throw new AppError('this sign-in is unreadable', { statusCode: 500, code: 'OAUTH_FLOW_UNREADABLE' })

    const spec = OAUTH_SPECS[row.provider]
    if (spec === undefined) throw new AppError('this provider cannot be signed into', { statusCode: 400, code: 'PROVIDER_OAUTH_UNSUPPORTED' })

    const body = await this.#post(spec.tokenUrl, spec.encoding, {
      client_id: spec.clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    })
    const error = typeof body['error'] === 'string' ? body['error'] : undefined
    if (error === 'authorization_pending' || error === 'slow_down') return toView(row, row.provider)
    if (error !== undefined) return this.#fail(id, String(body['error_description'] ?? error))

    return this.#finishWith(id, row.provider, credentialOf(body, this.#clock()), label ?? row.provider)
  }

  /** Finishes a paste flow with what the person copied: a `code#state` pair, a redirect URL, or a bare code. */
  async finish(id: string, input: string, label: string | undefined): Promise<OAuthFlowView> {
    const row = await this.#flow(id)
    if (row.kind !== 'paste') return toView(row, row.provider)
    if (row.status !== 'pending') return toView(row, row.provider)
    if (row.expires_at.getTime() < this.#clock().getTime()) return this.#fail(id, 'the sign-in expired; start it again')

    const spec = OAUTH_SPECS[row.provider]
    const verifier = row.verifier === null ? undefined : this.#options.secrets.open(row.verifier)
    if (spec === undefined || verifier === undefined) {
      throw new AppError('this sign-in is unreadable; start it again', { statusCode: 400, code: 'OAUTH_FLOW_UNREADABLE' })
    }

    const parsed = parsePasted(input)
    if (row.state !== null && parsed.state !== undefined && parsed.state !== row.state) {
      return this.#fail(id, 'the pasted code belongs to a different sign-in')
    }
    if (parsed.code === undefined) return this.#fail(id, 'no code was pasted')

    const body = await this.#post(spec.tokenUrl, spec.encoding, {
      grant_type: 'authorization_code',
      client_id: spec.clientId,
      code: parsed.code,
      state: parsed.state ?? row.state ?? verifier,
      redirect_uri: spec.redirectUri,
      code_verifier: verifier,
    }).catch(async (error: unknown) => {
      await this.#fail(id, error instanceof Error ? error.message : String(error))
      throw error
    })

    return this.#finishWith(id, row.provider, credentialOf(body, this.#clock()), label ?? row.provider)
  }

  /** Abandons a flow: the row goes, so nothing can finish it later. */
  async cancel(id: string): Promise<void> {
    await this.#options.pool.query(this.#sql.consume, [this.#options.ownerId, id])
  }

  async #finishWith(id: string, provider: string, exchanged: Exchanged, label: string): Promise<OAuthFlowView> {
    const spec = OAUTH_SPECS[provider]
    const descriptor = providerDescriptor(provider)
    if (spec === undefined || descriptor === undefined) {
      throw new AppError('this provider cannot be signed into', { statusCode: 400, code: 'PROVIDER_OAUTH_UNSUPPORTED' })
    }

    const material = spec.deriveFromRefresh
      ? await deriveCopilot(exchanged, providerFactory(provider)?.auth.oauth?.refresh)
      : exchanged

    const input: NewAccount = {
      provider,
      label,
      authMethod: 'oauth',
      billing: descriptor.oauth?.subscription === true ? 'subscription' : 'metered',
      config: {},
      secret: material.access,
      refresh: material.refresh === '' ? undefined : material.refresh,
      expiresAt: material.expiresAt,
      oauthMeta: material.meta,
      models: cachedCatalogOf(provider, {}),
    }
    const account = await this.#options.accounts.create(this.#options.ownerId, input)
    await this.#options.pool.query(this.#sql.complete, [this.#options.ownerId, id, account.id])
    await this.#options.onAccount(account)

    return {
      id,
      provider,
      kind: spec.shape,
      status: 'complete',
      url: spec.authorizeUrl,
      userCode: null,
      verificationUri: null,
      expiresAt: this.#clock().toISOString(),
      detail: null,
      accountId: account.id,
    }
  }

  async #fail(id: string, detail: string): Promise<OAuthFlowView> {
    await this.#options.pool.query(this.#sql.fail, [this.#options.ownerId, id, detail])
    const row = await this.#flow(id)

    return toView(row, row.provider)
  }

  async #flow(id: string): Promise<FlowRow> {
    const [row] = await poolRows<FlowRow>(this.#options.pool, this.#sql.find, [this.#options.ownerId, id])
    if (row === undefined) {
      throw new AppError('that sign-in is unknown or was already finished', {
        statusCode: 404,
        code: 'OAUTH_FLOW_NOT_FOUND',
      })
    }

    return row
  }

  #authorizeUrl(spec: OAuthSpec, challenge: string, state: string): string {
    const url = new URL(spec.authorizeUrl)
    url.searchParams.set('client_id', spec.clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', spec.redirectUri)
    url.searchParams.set('scope', spec.scope)
    url.searchParams.set('code_challenge', challenge)
    url.searchParams.set('code_challenge_method', 'S256')
    url.searchParams.set('state', state)
    for (const [name, value] of Object.entries(spec.extras ?? {})) url.searchParams.set(name, value)

    return url.toString()
  }

  async #deviceCode(spec: OAuthSpec): Promise<{
    deviceCode: string
    userCode: string
    verificationUri: string
    intervalSeconds: number
  }> {
    const body = await this.#post(spec.authorizeUrl, spec.encoding, { client_id: spec.clientId, scope: spec.scope })
    const deviceCode = body['device_code']
    const userCode = body['user_code']
    const verificationUri = body['verification_uri']
    if (typeof deviceCode !== 'string' || typeof userCode !== 'string' || typeof verificationUri !== 'string') {
      throw new AppError('the provider did not issue a device code', {
        statusCode: 502,
        code: 'PROVIDER_OAUTH_UNAVAILABLE',
      })
    }

    return {
      deviceCode,
      userCode,
      verificationUri,
      intervalSeconds: typeof body['interval'] === 'number' ? body['interval'] : 5,
    }
  }

  async #post(url: string, encoding: 'form' | 'json', fields: Readonly<Record<string, string>>): Promise<Record<string, unknown>> {
    const response = await this.#fetch(url, {
      method: 'POST',
      headers:
        encoding === 'form'
          ? { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
          : { accept: 'application/json', 'content-type': 'application/json' },
      body: encoding === 'form' ? new URLSearchParams(fields).toString() : JSON.stringify(fields),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    const text = await response.text()

    const parsed = parseBody(text)
    if (!response.ok && parsed['error'] === undefined) {
      throw new Error(`the provider refused (${response.status}): ${text.slice(0, 300)}`)
    }

    return parsed
  }
}

/** A token response as JSON, or a form-encoded one, which GitHub answers with when it ignores `Accept`. */
const parseBody = (text: string): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null) return parsed as Record<string, unknown>
  } catch {
    // Not JSON: fall through to the form-encoded shape.
  }

  return Object.fromEntries(new URLSearchParams(text))
}

/** The code and state out of anything a provider's page let somebody copy. */
export const parsePasted = (input: string): { readonly code?: string; readonly state?: string } => {
  const value = input.trim()
  if (value === '') return {}

  try {
    const url = new URL(value)
    const code = url.searchParams.get('code') ?? undefined
    const state = url.searchParams.get('state') ?? undefined

    return { ...(code === undefined ? {} : { code }), ...(state === undefined ? {} : { state }) }
  } catch {
    // Not a URL.
  }

  if (value.includes('#')) {
    const [code, state] = value.split('#', 2)

    return { ...(code === undefined ? {} : { code }), ...(state === undefined ? {} : { state }) }
  }

  return { code: value }
}

/**
 * GitHub's device grant hands back a GitHub token, and every Copilot request is authenticated with the short-lived Copilot
 * token derived from it. pi-ai owns that derivation, so it is called here once and the derived pair is what is stored:
 * the Copilot token as the access token, the GitHub token as the refresh.
 */
const deriveCopilot = async (
  exchanged: Exchanged,
  refresh: ((credential: OAuthCredential, signal: AbortSignal) => Promise<OAuthCredential>) | undefined,
): Promise<Exchanged> => {
  if (refresh === undefined) throw new Error('the installed pi-ai has no GitHub Copilot sign-in')
  const credential = await refresh(
    { type: 'oauth', access: exchanged.access, refresh: exchanged.access, expires: 0 },
    AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  )

  return {
    access: credential.access,
    refresh: typeof credential.refresh === 'string' ? credential.refresh : exchanged.access,
    expiresAt: new Date(credential.expires),
    meta: exchanged.meta,
  }
}

/** pi-ai's own refresh, which is the provider-specific half Cake does not reimplement. */
export const oauthRefresh = async (provider: string, credential: OAuthCredential): Promise<OAuthCredential> => {
  const oauth = providerFactory(provider)?.auth.oauth
  if (oauth === undefined) throw new Error(`${provider} has no sign-in to refresh`)

  return await oauth.refresh(credential, AbortSignal.timeout(REQUEST_TIMEOUT_MS))
}

/** What a page needs to offer a provider at all. */
export const oauthProviders = (): readonly { readonly provider: string; readonly shape: OAuthShape }[] =>
  Object.entries(OAUTH_SPECS).map(([provider, spec]) => ({ provider, shape: spec.shape }))
