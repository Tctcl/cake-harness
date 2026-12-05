/**
 * What one share link may show.
 *
 * A link always carries the conversation's own words — that is what a share of a conversation is — and everything else is
 * a choice the person made when they created it. The document is read whole with the row and never queried by field, the
 * same way an approval policy is, so it lives in one `jsonb` column.
 *
 * The default is the narrowest link there is: words only, no tool calls, no sub agents, no files. An older row, or one
 * written before this document existed, therefore still means exactly what every link meant then.
 */
export interface ShareScope {
  /** The tool calls the conversation made, with their arguments and results. */
  readonly toolCalls: boolean
  /** The sub agents it started, each with its own transcript. */
  readonly subagents: boolean
  /** The files it sent; `excludedArtifactIds` names the single ones this link leaves out. */
  readonly artifacts: boolean
  readonly excludedArtifactIds: readonly string[]
}

export const DEFAULT_SHARE_SCOPE: ShareScope = {
  toolCalls: false,
  subagents: false,
  artifacts: false,
  excludedArtifactIds: [],
}

/** What a caller may send: every field is a choice, and leaving one out takes the default. */
export interface ShareScopeInput {
  readonly toolCalls?: boolean | undefined
  readonly subagents?: boolean | undefined
  readonly artifacts?: boolean | undefined
  readonly excludedArtifactIds?: readonly string[] | undefined
}

export class ShareScopeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShareScopeError'
  }
}

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const idsOf = (value: readonly unknown[]): readonly string[] => {
  const unique = new Set<string>()
  for (const candidate of value) {
    if (typeof candidate !== 'string' || !UUID.test(candidate)) {
      throw new ShareScopeError('an excluded artifact must be an artifact id')
    }
    unique.add(candidate.toLowerCase())
  }

  return [...unique].toSorted()
}

const flagOf = (value: unknown, name: string): boolean => {
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new ShareScopeError(`${name} must be true or false`)

  return value
}

/**
 * The scope a request asked for, with every field present. A caller that sends nothing gets the default; a caller that
 * sends the wrong type is refused rather than quietly corrected, because a link that shows more than was asked for is
 * worse than one that was not created.
 */
export const checkedScope = (input: ShareScopeInput | undefined): ShareScope => {
  if (input === undefined) return DEFAULT_SHARE_SCOPE

  return {
    toolCalls: flagOf(input.toolCalls, 'tool calls'),
    subagents: flagOf(input.subagents, 'sub agents'),
    artifacts: flagOf(input.artifacts, 'artifacts'),
    excludedArtifactIds: idsOf(input.excludedArtifactIds ?? []),
  }
}

/**
 * The scope a stored row holds. Reading is deliberately forgiving where writing is strict: the column has a default of
 * `{}`, and a document that lost a field — an older row, or one written by an older version of this file — must fall back
 * to the narrowest reading rather than fail a public page that somebody is holding a link to.
 */
export const scopeOf = (value: unknown): ShareScope => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_SHARE_SCOPE
  const document = value as Record<string, unknown>
  const excluded = document['excludedArtifactIds']
  const ids = Array.isArray(excluded)
    ? excluded.filter((candidate): candidate is string => typeof candidate === 'string' && UUID.test(candidate))
    : []

  return {
    toolCalls: document['toolCalls'] === true,
    subagents: document['subagents'] === true,
    artifacts: document['artifacts'] === true,
    excludedArtifactIds: ids.map((id) => id.toLowerCase()).toSorted(),
  }
}

/** The document as the column stores it: normalised, so two equal scopes are one string. */
export const scopeDocument = (scope: ShareScope): Readonly<Record<string, unknown>> => ({
  toolCalls: scope.toolCalls,
  subagents: scope.subagents,
  artifacts: scope.artifacts,
  excludedArtifactIds: [...scope.excludedArtifactIds],
})
