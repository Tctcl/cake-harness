/** What the transcript shows about a child's life: when it started, and when it ended if it has. */
export interface DelegationTiming {
  /** Epoch milliseconds, so a client can measure a running child against its own clock. */
  readonly startedAt: number
  readonly finishedAt: number | null
}

/**
 * The two columns the delegation table already keeps, turned into the frame's numbers. A finished child keeps the
 * duration it took; a running one has no finish, and the panel ticks from the start instead.
 */
export const delegationTimingOf = (record: Pick<DelegationTimingLike, 'startedAt' | 'finishedAt'>): DelegationTiming => ({
  startedAt: record.startedAt.getTime(),
  finishedAt: record.finishedAt === null ? null : record.finishedAt.getTime(),
})

/** The shape `DelegationRecord` carries, named here so this module does not import the repository back. */
interface DelegationTimingLike {
  readonly startedAt: Date
  readonly finishedAt: Date | null
}
