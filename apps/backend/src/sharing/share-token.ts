import { randomBytes } from 'node:crypto'

/**
 * A share token is a bearer capability: whoever holds it reads the artifact or conversation, with no account. 32 random
 * bytes (256 bits) answered as base64url is 43 characters, short enough for a message and far past guessing.
 */
export const SHARE_TOKEN_BYTES = 32

/** Exactly what base64url produces for 32 bytes: no padding, and only the URL-safe alphabet. */
const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export const mintShareToken = (): string => randomBytes(SHARE_TOKEN_BYTES).toString('base64url')

/**
 * Whether a path segment could be a token. Checked before the database is touched, so a scanner walking `/s/` costs a
 * regular expression rather than a query — and it cannot make the query log a value that is not a token.
 */
export const isShareToken = (value: string): boolean => SHARE_TOKEN_PATTERN.test(value)
