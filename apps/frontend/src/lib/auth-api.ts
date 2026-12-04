import { HttpError, request } from './http.ts'

/** The step a half-signed-in session still has to take before anything else answers. */
export type PendingStep = 'password' | 'totp-setup' | 'totp'

/** Who the browser is signed in as. There is one account, and a cookie is the only way to be it. */
export interface Session {
  readonly id: string
  readonly name: string
  readonly username: string | null
  readonly pending: PendingStep | null
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** The current session, or `null` when nobody is signed in. Any other failure is not an answer and propagates. */
export const readSession = async (): Promise<Session | null> => {
  try {
    return await request<Session>('/auth/session')
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) return null
    throw error
  }
}

export interface GitIdentity {
  readonly name: string
  readonly email: string
}

export const readGitIdentity = async (): Promise<GitIdentity> => await request<GitIdentity>('/account/git')

export const saveGitIdentity = async (identity: GitIdentity): Promise<GitIdentity> =>
  await request<GitIdentity>('/account/git', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(identity),
  })

export const signIn = async (username: string, password: string): Promise<Session> =>
  await request<Session>('/auth/login', post({ username, password }))

export const signOut = async (): Promise<void> => {
  await request('/auth/logout', post({}))
}

/** The second factor of a session whose `pending` is `totp`. */
export const verifySecondFactor = async (code: string): Promise<void> => {
  await request('/auth/2fa/verify', post({ code }))
}

/** Replaces the signed-in account's password; every other session of the account is signed out. */
export const changePassword = async (current: string, next: string): Promise<void> => {
  await request('/auth/password/change', post({ current, next }))
}

/** Whether the account has a second factor enrolled; the account screen draws its two forms from this. */
export const readSecondFactor = async (): Promise<boolean> => {
  const status = await request<{ readonly enabled: boolean }>('/account/second-factor')

  return status.enabled
}

/** Starts enrolment: the secret to type into an authenticator app, and the same as an `otpauth://` link. */
export const startSecondFactor = async (): Promise<{ readonly secret: string; readonly uri: string }> =>
  await request('/auth/2fa/setup', post({}))

/** Finishes enrolment with a code the authenticator shows. */
export const enableSecondFactor = async (code: string): Promise<void> => {
  await request('/auth/2fa/enable', post({ code }))
}

/** Turns the second factor off; guarded by the password, and it signs out every session. */
export const disableSecondFactor = async (password: string): Promise<void> => {
  await request('/auth/2fa/disable', post({ password }))
}
