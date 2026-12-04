import type { Pool } from 'pg'

import { AppError } from '../errors.js'
import type { PostgresSchema } from '../storage/postgres/schema.js'
import { LOCAL_USER_ID, LOCAL_USER_NAME } from '../threads/local-user.js'
import type { Actor, PendingStep } from './actor.js'
import { checkPassword, generatePassword, hashPassword, verifyPassword } from './password.js'
import type { SecretBox } from './secret-box.js'
import type { SessionRecord } from './session-repository.js'
import { SessionRepository } from './session-repository.js'
import type { Settings } from './settings-repository.js'
import { SettingsRepository } from './settings-repository.js'
import { hashSessionToken, newSessionToken } from './session-token.js'
import { newTotpSecret, totpProvisioningUri, verifyTotp } from './totp.js'
import type { UserRecord } from './user-repository.js'
import { normaliseUsername } from './user-repository.js'
import { UserRepository } from './user-repository.js'

/** Thirty days: long enough that a browser is not asked twice a week, short enough that a lost laptop ages out. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** How long a read of the settings is trusted before the next request reads them again. */
const SETTINGS_CACHE_MS = 5_000

/**
 * Compared against when the username is unknown, so a miss costs the same scrypt run as a wrong password. Without it
 * the response time alone says which usernames exist. Made once, lazily: hashing at import would slow every test file.
 */
let dummyHash: Promise<string> | undefined
const unknownUserHash = (): Promise<string> => (dummyHash ??= hashPassword(generatePassword()))

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/

const validUsername = (username: string): string => {
  const name = normaliseUsername(username)
  if (!USERNAME_PATTERN.test(name)) {
    throw new AppError('A username is 3 to 32 characters of lowercase letters, digits, dots, dashes or underscores.', {
      statusCode: 400,
      code: 'auth.invalid_username',
    })
  }

  return name
}

export interface AuthDependencies {
  readonly pool: Pool
  readonly schema: PostgresSchema
  readonly secrets: SecretBox
}

export interface LoginResult {
  readonly token: string
  readonly actor: Actor
}

/**
 * Everything that decides who a request is. Routes call this and nothing else reads a session row, so the session cookie
 * stays the one thing a handler has to know about.
 *
 * An install has one account — the seeded owner — so there is no list of people, no role and nothing to grant.
 */
export class AuthService {
  readonly users: UserRepository
  readonly sessions: SessionRepository
  readonly settings: SettingsRepository
  readonly #secrets: SecretBox
  /**
   * The settings are read on every request, so they are cached, but only briefly: another process writes them too
   * (`bootstrap-admin.js` sets the owner's password while the server runs), and a cache that outlived that write would
   * keep signing in against the password it replaced.
   */
  #cached: { readonly settings: Settings; readonly readAt: number } | undefined
  readonly #now: () => number

  constructor(dependencies: AuthDependencies, now: () => number = Date.now) {
    const { pool, schema } = dependencies
    this.#secrets = dependencies.secrets
    this.#now = now
    this.users = new UserRepository(pool, schema)
    this.sessions = new SessionRepository(pool, schema)
    this.settings = new SettingsRepository(pool, schema)
  }

  async currentSettings(): Promise<Settings> {
    const cached = this.#cached
    if (cached !== undefined && this.#now() - cached.readAt < SETTINGS_CACHE_MS) return cached.settings

    return this.#remember(await this.settings.read())
  }

  #remember(settings: Settings): Settings {
    this.#cached = { settings, readAt: this.#now() }

    return settings
  }

  /** Writes what the settings screen changed. The cache is refreshed with the result, so the next request sees it. */
  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    return this.#remember(await this.settings.write(patch))
  }

  /** The identity of a request, or `undefined` when there is no live session behind the cookie it arrived with. */
  async resolve(token: string | undefined): Promise<Actor | undefined> {
    if (token === undefined) return undefined

    const session = await this.sessions.findByTokenHash(hashSessionToken(token))
    if (session === undefined) return undefined

    const user = await this.users.findById(session.userId)
    if (user === undefined) return undefined

    await this.sessions.touch(session.id)

    return this.actorFor(user, session, await this.currentSettings())  }

  /** A password on its own may leave the session half-signed-in; the caller gets the step that remains, not a boolean. */
  async login(username: string, password: string): Promise<LoginResult> {
    const settings = await this.currentSettings()
    const user = await this.users.findByUsername(username)
    // One message and one status for every failure: a distinct "no such user" answers the only question a login form
    // is worth asking.
    const failed = new AppError('Wrong username or password.', { statusCode: 401, code: 'auth.invalid_credentials' })

    const verified = await verifyPassword(user?.passwordHash ?? (await unknownUserHash()), password)
    if (user === undefined || user.passwordHash === null || !verified) throw failed

    const token = newSessionToken()
    const authenticated = this.pendingStep(user, settings) === null
    const session = await this.sessions.create(hashSessionToken(token), user.id, SESSION_TTL_MS, authenticated)

    return { token, actor: this.actorFor(user, session, settings) }
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessions.remove(sessionId)
  }

  async completeSecondFactor(actor: Actor, code: string): Promise<void> {
    const user = await this.requireUser(actor)
    const secret = this.openSecret(user)

    if (secret === undefined) {
      throw new AppError('No second factor is enrolled.', { statusCode: 409, code: 'auth.no_totp' })
    }
    if (!verifyTotp(secret, this.account(user), code)) {
      throw new AppError('That code is not valid.', { statusCode: 401, code: 'auth.invalid_code' })
    }

    await this.sessions.markAuthenticated(actor.sessionId)
  }

  /** Enrolment hands the secret back once; the account only counts as protected after a code from it comes back. */
  async startTotpSetup(actor: Actor): Promise<{ readonly secret: string; readonly uri: string }> {
    const user = await this.requireUser(actor)
    const secret = newTotpSecret()

    await this.users.setTotpSecret(user.id, this.#secrets.seal(secret))

    return { secret, uri: totpProvisioningUri(secret, this.account(user)) }
  }

  async confirmTotp(actor: Actor, code: string): Promise<void> {
    const user = await this.requireUser(actor)
    const secret = this.openSecret(user)

    if (secret === undefined) {
      throw new AppError('Start the setup first.', { statusCode: 409, code: 'auth.no_totp' })
    }
    if (!verifyTotp(secret, this.account(user), code)) {
      throw new AppError('That code is not valid.', { statusCode: 401, code: 'auth.invalid_code' })
    }

    await this.users.confirmTotp(user.id)
    // The session was half-signed-in precisely because the second factor was missing.
    await this.sessions.markAuthenticated(actor.sessionId)
  }

  /** Turning the second factor off is password-guarded: the thing being weakened protects this very account. */
  async disableTotp(actor: Actor, password: string): Promise<void> {
    const user = await this.requireUser(actor)
    await this.assertPassword(user, password)

    await this.users.setTotpSecret(user.id, null)
    await this.sessions.removeForUser(user.id)
  }

  async changePassword(actor: Actor, current: string, next: string): Promise<void> {
    const user = await this.requireUser(actor)
    await this.assertPassword(user, current)
    checkPassword(next)

    await this.users.setPassword(user.id, await hashPassword(next))
    // Every other device is signed out; the one that made the change stays where it is.
    await this.sessions.removeForUser(user.id, { sessionId: actor.sessionId })
  }

  /**
   * Gives the seeded owner a username and password. Run once, by the installer, because a fresh database has the row but
   * no way to sign in through it.
   *
   * An owner that already has a password is left alone and the answer says so, which keeps a re-run of the installer
   * from resetting a password the owner has since changed.
   */
  async bootstrapOwner(username: string, password: string): Promise<'created' | 'exists'> {
    const owner = await this.users.findById(LOCAL_USER_ID)
    if (owner === undefined) throw new Error('the seeded owner row is missing; the schema migrations did not run')
    if (owner.passwordHash !== null) return 'exists'

    const name = validUsername(username)
    checkPassword(password)

    await this.users.rename(owner.id, name, owner.displayName === LOCAL_USER_NAME ? name : owner.displayName)
    await this.users.setPassword(owner.id, await hashPassword(password))
    // Last: until the password is stored, dropping sessions would lock the browser out for no reason.
    await this.sessions.removeAll()

    return 'created'
  }

  /** Whether a second factor is enrolled, without handing the sealed value to a caller that only draws a screen. */
  static totpEnabled(user: UserRecord): boolean {
    return user.totpConfirmedAt !== null
  }

  /** The actor a stored session resolves to — or nothing it may do while a step remains. */
  private actorFor(user: UserRecord, session: SessionRecord, settings: Settings): Actor {
    return {
      id: user.id,
      displayName: user.displayName,
      username: user.username,
      pending: session.authenticatedAt === null ? this.pendingStep(user, settings) : null,
      sessionId: session.id,
    }
  }

  /**
   * Which step remains, read from the rows rather than kept in a column: a required second factor has to be enrolled, an
   * enrolled one has to be presented.
   */
  private pendingStep(user: UserRecord, settings: Settings): PendingStep | null {
    if (settings.requireTwoFactor && user.totpConfirmedAt === null) return 'totp-setup'
    if (user.totpConfirmedAt !== null) return 'totp'

    return null
  }

  private account(user: UserRecord): string {
    return user.username ?? user.displayName
  }

  private async assertPassword(user: UserRecord, password: string): Promise<void> {
    if (user.passwordHash === null || !(await verifyPassword(user.passwordHash, password))) {
      throw new AppError('Wrong password.', { statusCode: 401, code: 'auth.invalid_credentials' })
    }
  }

  private async requireUser(actor: Actor): Promise<UserRecord> {
    const user = await this.users.findById(actor.id)
    if (user === undefined) throw new AppError('No such user.', { statusCode: 404, code: 'auth.no_user' })

    return user
  }

  private openSecret(user: UserRecord): string | undefined {
    return user.totpSecret === null ? undefined : this.#secrets.open(user.totpSecret)
  }

  static assertSignedIn(actor: Actor): void {
    if (actor.pending !== null) {
      throw new AppError('Finish signing in first.', { statusCode: 401, code: 'auth.pending' })
    }
  }
}
