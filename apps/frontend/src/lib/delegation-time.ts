import type { ChatDelegation } from './chat-api.ts'

/**
 * How long a child has been working: from its start to its finish once it has one, and to `now` while it runs. The
 * server's own timestamps decide it, so a panel reopened after a reload still shows the whole duration instead of
 * counting from when the browser happened to look.
 */
export const delegationElapsedOf = (
  delegation: Pick<ChatDelegation, 'startedAt' | 'finishedAt'>,
  now: number,
): number => Math.max(0, (delegation.finishedAt ?? now) - delegation.startedAt)
