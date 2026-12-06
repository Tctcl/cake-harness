import type { Logger } from '../logger.js'
import type { AutoTitles } from './auto-title.js'
import type { ThreadRepository } from './thread-repository.js'

/** The two readers a finished run needs; both exist in the process before any run does. */
export interface TitleOnRunEndDependencies {
  readonly titles: Pick<AutoTitles, 'runFinished'>
  readonly threads: Pick<ThreadRepository, 'findByConversation'>
}

/**
 * What a finished run says to automatic titles.
 *
 * `telemetry/turns.ts` observes `pi.live` on every harness and so learns about a run's end whether or not a browser is
 * watching it; that is where a title job has to start, because the stream watcher that used to start it only exists while
 * someone looks at the conversation. The telemetry learns a durable conversation id, while the job is keyed on a thread, so
 * the mapping is one lookup in `chat_threads` — the same reverse lookup `agent.ts` already does for a webhook and a tool.
 *
 * The telemetry is built before the title job exists, so the two halves are joined by `attach()`: a run that ends before
 * then is dropped, since there is nothing yet to generate with.
 */
export interface TitleOnRunEnd {
  /** The hook `createTurnTelemetry` is given. Never throws: it runs inside a commit. */
  onRunFinished(conversationId: number): void
  /** Hands over the job and the rows it reads, once both are built. */
  attach(dependencies: TitleOnRunEndDependencies): void
}

export const createTitleOnRunEnd = (log: Logger): TitleOnRunEnd => {
  let dependencies: TitleOnRunEndDependencies | undefined

  return {
    onRunFinished(conversationId) {
      const ready = dependencies
      if (ready === undefined) return

      void ready.threads.findByConversation(conversationId).then(
        (thread) => {
          // A sub agent's conversation has no thread of its own: only a chat the person opened is titled.
          if (thread !== undefined) ready.titles.runFinished(thread.id)
        },
        (failure: unknown) => {
          log.warn(
            { err: failure instanceof Error ? failure.message : String(failure), conversationId },
            'could not find the conversation a finished run belongs to',
          )
        },
      )
    },

    attach(next) {
      dependencies = next
    },
  }
}
