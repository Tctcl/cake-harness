/**
 * A change another client has to hear about. Deliberately not the data: an event says which list is out of date, and the
 * client reads that list again. A payload would be a second copy of the answer, and a copy that can be wrong.
 */
export type CakeEvent =
  /** The conversation list changed: created, renamed, archived, restored, deleted, or moved to another agent. */
  | { readonly type: 'threads' }
  /** The workspace list changed: created, renamed, reordered, archived, restored or deleted. */
  | { readonly type: 'workspaces' }

export type EventListener = (event: CakeEvent) => void

/**
 * Fan-out of those events to the streams that are watching.
 *
 * It is in memory, and that is the whole of it: one backend process is the deployment (`deploy/compose.yaml` runs one
 * service, and the terminal and shell registries are already process state), so every subscriber of this process is every
 * subscriber there is. A second replica would need a broker in front of this, and the streams would need to be told.
 *
 * There is no audience key either. Every list these events name is the one owner's rows — `chat_threads` and
 * `workspaces` are read for the local user — so every subscriber would be told to refetch the same list anyway.
 */
export class EventBus {
  readonly #listeners = new Set<EventListener>()

  /**
   * Tell every current subscriber. Dispatched over a snapshot, so a listener that subscribes or unsubscribes during the
   * dispatch neither misses the event nor receives one that was published before it was listening.
   */
  publish(event: CakeEvent): void {
    for (const listener of Array.from(this.#listeners)) listener(event)
  }

  /** Listen until the returned function is called. Calling it twice is safe. */
  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener)

    return () => {
      this.#listeners.delete(listener)
    }
  }

  /** How many streams are listening; a stream that leaks its subscription is a socket that is never released. */
  get size(): number {
    return this.#listeners.size
  }
}

/** The bus this process publishes to and `GET /events` reads from. */
export const cakeEvents = new EventBus()
