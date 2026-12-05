import { createHash } from 'node:crypto'

/**
 * What a stored event may say about something that was not a number, a count or a name from a closed vocabulary.
 *
 * Everything here is either a placeholder or a digest: an error signature that names a path, an account or a token is
 * still useful with those replaced, and a tool's arguments are useless except as "was this the same call as that one".
 */

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
/** Any address with a dotted domain, which also catches `user+tag@sub.example.co.uk`. */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g
/** A JWT before the token prefixes below: its shape is unambiguous and `eyJ` is only its header. */
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g
/**
 * Provider keys and the like, recognised by their prefix rather than by entropy: `sk-…`, `ghp_…`, `xoxb-…`, `AKIA…`,
 * `glpat-…`. Only the prefix plus a run of token characters, so an ordinary word that happens to start with `pk` stays.
 */
const TOKEN = /\b(?:sk|rk|pk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abposr]|AKIA|ASIA)[-_A-Za-z0-9]{8,}/g
/** A Windows drive path, and a POSIX path of at least two segments. */
const WINDOWS_PATH = /\b[A-Za-z]:\\[^\s'"`,;:)]+/g
const POSIX_PATH = /(^|[\s("'`=:,])\/(?:[A-Za-z0-9._@+-]+\/)+[A-Za-z0-9._@+-]*/g
/** Digits over four: a port is a number, an account id or a build number is not something a signature needs. */
const LONG_NUMBER = /\d{5,}/g

/**
 * A signature with the identifying parts replaced: absolute paths, emails, UUIDs, token-shaped strings and long numbers.
 * Idempotent enough to apply twice, which is what lets every call site redact without checking whether it already did.
 */
export const redactSignature = (text: string): string =>
  text
    .replace(UUID, '<uuid>')
    .replace(EMAIL, '<email>')
    .replace(JWT, '<token>')
    .replace(TOKEN, '<token>')
    .replace(WINDOWS_PATH, '<path>')
    .replace(POSIX_PATH, (_match, lead: string) => `${lead}<path>`)
    .replace(LONG_NUMBER, '<n>')

/**
 * The digest a row carries instead of the text it was made from.
 *
 * SHA-256 from the standard library, cut to sixteen hex characters: this is an identity — "the same call as that one" —
 * not a security boundary, and no dependency is worth inventing a weaker hash for.
 */
export const hashOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)

/** JSON with object keys in a fixed order, so two equal argument objects hash the same however they were built. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonical(entry)]),
    )
  }

  return value
}

/** A tool call's identity: its normalised arguments, hashed. The arguments themselves are never stored or logged. */
export const argsHash = (args: unknown): string => hashOf(JSON.stringify(canonical(args ?? null)) ?? 'null')
