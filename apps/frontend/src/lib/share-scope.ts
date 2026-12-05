import type { ShareScope, ShareScopeInput } from './share-api.ts'
import { DEFAULT_SHARE_SCOPE } from './share-api.ts'

/**
 * A scope while it is being edited: the same fields, all present, so a checkbox never reads `undefined`.
 *
 * The words are not among them: a share of a conversation is that conversation's messages, and every other part of it is
 * what the boxes decide.
 */
export type ScopeChoice = ShareScope

export const choiceOf = (scope: ShareScopeInput | undefined): ScopeChoice => ({
  toolCalls: scope?.toolCalls ?? DEFAULT_SHARE_SCOPE.toolCalls,
  subagents: scope?.subagents ?? DEFAULT_SHARE_SCOPE.subagents,
  artifacts: scope?.artifacts ?? DEFAULT_SHARE_SCOPE.artifacts,
  excludedArtifactIds: [...(scope?.excludedArtifactIds ?? DEFAULT_SHARE_SCOPE.excludedArtifactIds)],
})

/** What a link's scope says, in a line: the words always, then whichever parts were chosen. */
export const describeScope = (scope: ShareScope, artifactCount = 0): string => {
  const parts = ['Messages']
  if (scope.toolCalls) parts.push('tool calls')
  if (scope.subagents) parts.push('sub agents')
  if (scope.artifacts) {
    const shown = Math.max(0, artifactCount - scope.excludedArtifactIds.length)
    parts.push(artifactCount === 0 ? 'files' : `${String(shown)} of ${String(artifactCount)} files`)
  }

  return parts.join(' · ')
}
