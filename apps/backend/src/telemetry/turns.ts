import type { CommitChange, Harness, LiveState } from '@earendil-works/pi-durable'

import type { Logger } from '../logger.js'
import type { HarnessTelemetry } from './emitter.js'
import { harnessEvent } from './events.js'
import type { ReminderMode } from './prompt.js'
import { hashOf, redactSignature } from './redact.js'

/** What a turn knew about itself when it was admitted; everything `turn.started` reports. */
export interface TurnStartedInput {
  readonly conversationId: number
  readonly projectId: string | null
  readonly agentId: string
  readonly model: string
  readonly provider: string
  readonly thinkingLevel: string
  /** `ask` or `yolo`: how much the turn asks before a tool call runs. Not the agent's mode of `docs/agent-model.md`. */
  readonly permissionMode: string
  /** The agent's own prompt. Only its digest is stored. */
  readonly instructions: string
  /** The frozen append of this conversation, when it has one. Only its digest is stored. */
  readonly append: string | null
  /** The tools the turn offered, by name: their set is what `toolSetHash` identifies. */
  readonly tools: readonly string[]
  /** The capability extensions the turn ran with — skills, MCP servers and the tools they bring. */
  readonly features: readonly string[]
  readonly reminderMode: ReminderMode
  /** Whether the message joined a run in flight instead of starting one. */
  readonly isSteer: boolean
  readonly userChars: number
}

export interface TurnTelemetry {
  /** Record a turn the moment its input was admitted, which is when Cake knows what the turn is. */
  started(input: TurnStartedInput): void
  /**
   * Follow one harness's commits. `pi.live` is where a run's beginning and end are published, so an observer of it sees
   * every run however it was started — a watcher's frames are not needed, and a run nobody is watching is exactly the
   * kind telemetry must not lose.
   */
  observe(harness: Pick<Harness, 'observeCommits'>): void
}

/** Where one run of one conversation stands: what its end reports, gathered while it goes. */
interface RunState {
  readonly startedAt: number
  /** The highest tool round the run reached. */
  steps: number
  /** The model-issued calls it made, by call id, so a slot observed twice counts once. */
  readonly calls: Set<string>
  checksRun: number
  checksFailed: number
}

/** What the turn's own admission knew, kept until the run it belongs to ends. */
interface StartState {
  readonly turn: number
  readonly projectId: string | null
  readonly agentId: string
  readonly model: string
}

const isLiveDoc = (change: CommitChange): change is Extract<CommitChange, { type: 'document'; kind: 'change' }> =>
  change.type === 'document'
  && change.kind === 'change'
  && change.record.kind === 'pi.live'
  && change.conversationId !== undefined

/**
 * `turn.started` and `turn.finished`, the two rows a conversation's history is read from.
 *
 * The start comes from the submission, because that is where the model, the reminder mode and the whole offer exist. The
 * finish comes from `pi.live`: a run appears there when it starts and is gone when it ends — with `runFailure` set when
 * it ended without an answer — so no watcher and no polling are needed to know a run is over.
 */
export const createTurnTelemetry = (options: {
  readonly telemetry: HarnessTelemetry
  readonly log: Logger
  /**
   * Called when a run of that conversation ends — watched or not, which is the whole point of reading `pi.live` here.
   * It is what a finished run is allowed to set off (an automatic title), and it never sees the run itself.
   */
  readonly onRunFinished?: ((conversationId: number) => void) | undefined
}): TurnTelemetry => {
  const { telemetry, log, onRunFinished } = options
  const runs = new Map<number, RunState>()
  const starts = new Map<number, StartState>()
  /**
   * How many turns each conversation has had: `turn` counts from 1, as the doc defines it. The first turn a process sees
   * of a conversation reads the stored ordinal, so a restart does not start the count over.
   */
  const turnCounts = new Map<number, Promise<number>>()
  /** The `turn.started` row each conversation's run is waiting on, so its `turn.finished` is never written first. */
  const recorded = new Map<number, Promise<void>>()

  // The checks a turn runs are counted from the rows the check runner queued, so `turn.finished` needs no second read.
  telemetry.onEmit((event) => {
    if (event.kind !== 'check.run' || event.conversationId === null) return
    const run = runs.get(event.conversationId)
    if (run === undefined) return
    run.checksRun += 1
    if (event.outcome !== 'passed') run.checksFailed += 1
  })

  const finished = (conversationId: number, live: Readonly<LiveState>): void => {
    const run = runs.get(conversationId)
    if (run === undefined) return
    runs.delete(conversationId)
    try {
      onRunFinished?.(conversationId)
    } catch (error) {
      // Also inside a commit: a listener that throws costs its own log line, never the turn.
      log.warn(
        { err: error instanceof Error ? error.message : String(error), conversationId },
        'could not pass a finished run on',
      )
    }
    const startedRow = recorded.get(conversationId) ?? Promise.resolve()
    const endedAt = Date.now()
    void startedRow.then(() => writeFinished(conversationId, live, run, endedAt))
  }

  const writeFinished = (conversationId: number, live: Readonly<LiveState>, run: RunState, endedAt: number): void => {
    const start = starts.get(conversationId)
    // `runFailure` is written by the commit that ends a run without an answer, and removed by the next run's start.
    const failure = live.runFailure
    const stopReason = failure?.reason ?? 'completed'

    telemetry.emit(harnessEvent({
      kind: 'turn.finished',
      projectId: start?.projectId ?? null,
      conversationId,
      agentId: start?.agentId ?? null,
      turn: start?.turn ?? null,
      model: start?.model ?? null,
      outcome: stopReason,
      durationMs: Math.max(0, endedAt - run.startedAt),
      payload: {
        steps: run.steps,
        toolCalls: run.calls.size,
        checksRun: run.checksRun,
        checksFailed: run.checksFailed,
        stopReason,
        ...(failure?.detail === undefined ? {} : { detail: redactSignature(failure.detail) }),
      },
    }))
  }

  const observed = (change: CommitChange): void => {
    if (!isLiveDoc(change)) return
    // The document's own conversation: `pi.live` is a conversation document, so this is the run's conversation.
    const conversationId = Number(change.conversationId)
    const live = change.value as unknown as Readonly<LiveState>
    const running = live.run

    if (running === undefined) {
      finished(conversationId, live)
      return
    }

    // A run that starts without a submission of ours — a resumed one — still gets a row, with what is knowable.
    const run = runs.get(conversationId) ?? { startedAt: Date.now(), steps: 0, calls: new Set<string>(), checksRun: 0, checksFailed: 0 }
    runs.set(conversationId, run)
    run.steps = Math.max(run.steps, running.turns)
    for (const slot of live.tools ?? []) run.calls.add(slot.callId)
  }

  const record = (input: TurnStartedInput, turn: number): void => {
    if (!input.isSteer) {
      starts.set(input.conversationId, {
        turn,
        projectId: input.projectId,
        agentId: input.agentId,
        model: input.model,
      })
    }

    telemetry.emit(harnessEvent({
      kind: 'turn.started',
      projectId: input.projectId,
      conversationId: input.conversationId,
      agentId: input.agentId,
      turn,
      model: input.model,
      payload: {
        provider: input.provider,
        thinkingLevel: input.thinkingLevel,
        permissionMode: input.permissionMode,
        // Digests, not text: the same prompt is the same hash across turns, and no prompt text is stored.
        promptHash: hashOf(`${input.instructions}\n${input.append ?? ''}`),
        appendHash: input.append === null ? null : hashOf(input.append),
        // The append is written before the reminder is composed, so its size is reported here rather than in prompt.render.
        appendBytes: input.append === null ? 0 : Buffer.byteLength(input.append, 'utf8'),
        toolSetHash: hashOf([...input.tools].sort().join('\n')),
        featureSetHash: hashOf([...input.features].sort().join('\n')),
        reminderMode: input.reminderMode,
        isSteer: input.isSteer,
        userChars: input.userChars,
      },
    }))
  }

  return {
    started(input) {
      const previous = turnCounts.get(input.conversationId) ?? telemetry.lastTurn(input.conversationId)
      const next = previous.then((count) => count + (input.isSteer ? 0 : 1))
      turnCounts.set(input.conversationId, next)
      recorded.set(input.conversationId, next.then((turn) => record(input, turn)).catch((error: unknown) => {
        // A failed read costs this row, never the turn; the next turn reads again.
        turnCounts.delete(input.conversationId)
        log.warn({ err: error instanceof Error ? error.message : String(error) }, 'could not number a turn for telemetry')
      }))
    },

    observe(harness) {
      try {
        harness.observeCommits({
          advance(publication) {
            for (const change of publication.changes) {
              try {
                observed(change)
              } catch (error) {
                // This runs inside a commit: telemetry must never be the reason a turn fails.
                log.warn(
                  { err: error instanceof Error ? error.message : String(error) },
                  'could not observe a run for telemetry',
                )
              }
            }
          },
          end() {
            // The Session is gone; the runs it held ended with it and the next harness reports its own.
          },
        })
      } catch (error) {
        log.warn(
          { err: error instanceof Error ? error.message : String(error) },
          'could not observe a harness for telemetry',
        )
      }
    },
  }
}
