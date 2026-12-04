/**
 * What is left to finish signing in, or `null` once the person is themselves. Two states rather than a boolean because
 * they lead to different screens: enrol a second factor, or type the six digits from it.
 */
export type PendingStep = 'totp' | 'totp-setup'

/**
 * The caller, resolved once per request. Everything a route needs to decide on is here, so no handler reads a cookie or
 * asks the database who is knocking.
 */
export interface Actor {
  readonly id: string
  readonly displayName: string
  readonly username: string | null
  readonly pending: PendingStep | null
  /** The session this request arrived on; a request without one never gets this far. */
  readonly sessionId: string
}
