import { GenerationTask, defineExtension, defineTask, hook, hookTask } from '@earendil-works/pi-durable'

import { SNAPSHOTS_EXTENSION } from '../agents/tool-selection.js'
import { snapshotsTool } from '../capabilities/snapshots.js'
import { takeSnapshot } from './snapshot-store.js'

/** What the transcript's task graph calls the snapshot a turn leaves behind. */
export const TURN_SNAPSHOT_TASK = 'cake.turn-snapshot'

/**
 * One turn, identified by the conversation it ran in, when it ended, and the answer it ended with. A type alias rather
 * than an interface: durable types a task's input as `JsonValue`, and only an alias satisfies that without an index
 * signature.
 */
export type TurnSnapshotInput = {
  readonly conversationId: number
  readonly at: number
  /** The answer entry, so the turn's diff can be shown under the line that produced it. */
  readonly answer: number
}

/**
 * The snapshot of one finished turn. It runs off the answer's critical path — the answer is already committed when the
 * run asks its `afterRun` hooks for work — and it cannot fail the turn: `takeSnapshot` reports every failure as a note
 * the next reminder carries. A conversation without a container (General) has no environment and stores nothing.
 */
export const TurnSnapshot = defineTask<TurnSnapshotInput, { phase: 'work' }, null>({
  name: TURN_SNAPSHOT_TASK,
  version: 1,
  initial: () => ({ phase: 'work' }),
  phases: {
    work: async (task, runtime, context) => {
      const env = await runtime.env(context)
      if (env !== undefined) await takeSnapshot(env, task.input, context)
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context)
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context),
})

/**
 * The store, the tool that reads it, and the hook that writes it. The hook rides with the extension rather than with a
 * grant — every turn that ran in a container is snapshotted, whether or not the agent was allowed to touch the store —
 * exactly as the result limits extension does. The tool itself is offered only to an agent that holds the grant, and
 * never in General, where there is no workspace to snapshot.
 */
export const createSnapshotsExtension = () =>
  defineExtension({
    name: SNAPSHOTS_EXTENSION,
    tools: [snapshotsTool],
    tasks: [TurnSnapshot],
    hooks: [
      hook(GenerationTask, {
        afterRun(run, api) {
          // The hook's job is to name the work, not to do it: durable creates the task as the run's child, so the
          // snapshot it fails to take is a failed task rather than a failed answer. The answer entry travels with it
          // because it is what the diff of this turn is shown under; nothing else identifies that line.
          return {
            tasks: [hookTask(TurnSnapshot, {
              conversationId: Number(api.conversationId),
              at: api.now(),
              answer: Number(run.answer),
            })],
          }
        },
      }),
    ],
  })
