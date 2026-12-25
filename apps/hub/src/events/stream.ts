import crypto from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type {
  ActiveRunSummary,
  ShareGuestParticipant,
  ShareMode,
  ShareScope,
  ThreadEvent,
  WorkerActivityEntry,
  WorkerPairingSession,
  WorkerRecord,
} from '@cake/shared';
import type { HubStore } from '../db/store.js';
import { redactEventsForShare } from '../sharing/redactor.js';

export const MAX_SSE_BACKPRESSURE_BYTES = 4 * 1024 * 1024; // 4 MiB
export const SSE_PING_INTERVAL_MS = 15_000;

export interface ActiveRunState {
  readonly runId: string;
  readonly userId: string;
  readonly threadId: string;
  title: string;
  status: 'running' | 'paused' | 'needs-you';
  step: string;
  readonly startedAt: string;
  pausedAt: string | null;
  abortController: AbortController;
}

interface SseSubscriber {
  readonly id: string;
  readonly userId: string;
  readonly threadId: string | null;
  readonly res: ServerResponse;
  readonly pingTimer: NodeJS.Timeout;
  bufferedBytes: number;
  closed: boolean;
}

interface GuestSseSubscriber {
  readonly guestId: string;
  readonly displayName: string;
  readonly joinedAt: string;
  readonly token: string;
  readonly res: ServerResponse;
  readonly pingTimer: NodeJS.Timeout;
  bufferedBytes: number;
  closed: boolean;
}

interface GuestShareContext {
  readonly ownerUserId: string;
  readonly threadId: string;
  scope: ShareScope;
  mode: ShareMode;
}

function toActiveRunSummary(state: ActiveRunState): ActiveRunSummary {
  return {
    runId: state.runId,
    threadId: state.threadId,
    title: state.title,
    status: state.status,
    step: state.step,
    startedAt: state.startedAt,
    pausedAt: state.pausedAt,
  };
}

/**
 * View-Not-Gate SSE streaming registry + per-user active runs and Pause All state.
 */
export class EventStreamHub {
  readonly #store: HubStore;
  readonly #subscribers = new Set<SseSubscriber>();
  readonly #guestSubscribersByToken = new Map<string, Set<GuestSseSubscriber>>();
  readonly #guestShareContextByToken = new Map<string, GuestShareContext>();
  readonly #pausedAllByUser = new Map<string, boolean>();
  readonly #activeRuns = new Map<string, ActiveRunState>();
  #subCounter = 0;

  constructor(store: HubStore) {
    this.#store = store;
  }

  isPausedAll(userId: string): boolean {
    return this.#pausedAllByUser.get(userId) === true;
  }

  setPausedAll(userId: string, paused: boolean): void {
    this.#pausedAllByUser.set(userId, paused);
    this.broadcastControl(userId, 'pause_all', { pausedAll: paused });
    this.broadcastRunsUpdated(userId);
  }

  registerActiveRun(state: ActiveRunState): void {
    this.#activeRuns.set(state.runId, state);
    this.broadcastRunsUpdated(state.userId);
  }

  updateActiveRun(
    runId: string,
    patch: Partial<Pick<ActiveRunState, 'title' | 'status' | 'step' | 'pausedAt'>>,
  ): void {
    const existing = this.#activeRuns.get(runId);
    if (!existing) {
      return;
    }
    if (patch.title !== undefined) existing.title = patch.title;
    if (patch.status !== undefined) existing.status = patch.status;
    if (patch.step !== undefined) existing.step = patch.step;
    if (patch.pausedAt !== undefined) existing.pausedAt = patch.pausedAt;
    this.broadcastRunsUpdated(existing.userId);
  }

  removeActiveRun(runId: string): void {
    const existing = this.#activeRuns.get(runId);
    if (!existing) {
      return;
    }
    this.#activeRuns.delete(runId);
    this.broadcastRunsUpdated(existing.userId);
  }

  getActiveRunByThread(userId: string, threadId: string): ActiveRunState | undefined {
    for (const run of this.#activeRuns.values()) {
      if (run.userId === userId && run.threadId === threadId) {
        return run;
      }
    }
    return undefined;
  }

  listActiveRuns(userId: string): ActiveRunSummary[] {
    const out: ActiveRunSummary[] = [];
    for (const run of this.#activeRuns.values()) {
      if (run.userId === userId) {
        out.push(toActiveRunSummary(run));
      }
    }
    return out;
  }

  /**
   * Persists a ThreadEvent with a monotonic per-user `seq` and broadcasts it to matching subscribers.
   */
  async emitThreadEvent<TType extends ThreadEvent['type']>(
    userId: string,
    threadId: string,
    type: TType,
    payload: Extract<ThreadEvent, { type: TType }>['payload'],
  ): Promise<Extract<ThreadEvent, { type: TType }>> {
    const event = await this.#store.appendThreadEvent(
      userId,
      threadId,
      type,
      payload as never,
    );
    this.broadcastThreadEvent(userId, event);
    return event;
  }

  /**
   * Broadcasts an already-persisted (or ephemeral) ThreadEvent to matching subscribers.
   */
  broadcastThreadEvent(userId: string, event: ThreadEvent): void {
    const frame = `event: thread_event\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const sub of [...this.#subscribers]) {
      if (sub.userId !== userId) {
        continue;
      }
      if (sub.threadId !== null && sub.threadId !== event.threadId) {
        continue;
      }
      this.#writeFrame(sub, frame);
    }

    for (const [token, ctx] of this.#guestShareContextByToken.entries()) {
      if (ctx.ownerUserId === userId && ctx.threadId === event.threadId) {
        this.broadcastRedactedToShareGuests(token, event, ctx.scope);
      }
    }
  }

  broadcastControl(userId: string, eventName: string, data: unknown): void {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const sub of [...this.#subscribers]) {
      if (sub.userId !== userId) {
        continue;
      }
      this.#writeFrame(sub, frame);
    }
  }

  broadcastRunsUpdated(userId: string): void {
    this.broadcastControl(userId, 'runs_updated', {
      runs: this.listActiveRuns(userId),
      pausedAll: this.isPausedAll(userId),
    });
  }

  async broadcastWorkersUpdated(
    userId: string,
    workers?: WorkerRecord[],
  ): Promise<void> {
    try {
      const resolvedWorkers =
        workers ?? (await this.#store.listWorkers(userId, false));
      this.broadcastControl(userId, 'workers_updated', {
        ts: new Date().toISOString(),
        workers: resolvedWorkers,
      });
    } catch {
      // Never throw unhandled rejections from SSE broadcast helpers.
    }
  }

  broadcastPairingUpdated(userId: string, pairing: WorkerPairingSession): void {
    this.broadcastControl(userId, 'pairing_updated', { pairing });
  }

  broadcastWorkerActivity(userId: string, entry: WorkerActivityEntry): void {
    this.broadcastControl(userId, 'worker_activity', { entry });
  }

  /**
   * Subscribes an HTTP response to live SSE events for `userId` (and optionally `threadId`),
   * replaying stored events with `seq > afterSeq`.
   */
  async subscribe(
    userId: string,
    threadId: string | null,
    afterSeq: number,
    res: ServerResponse,
  ): Promise<() => void> {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const id = `sub_${++this.#subCounter}`;
    const pingTimer = setInterval(() => {
      this.#writeFrame(
        sub,
        `event: ping\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`,
      );
    }, SSE_PING_INTERVAL_MS);
    pingTimer.unref();

    const sub: SseSubscriber = {
      id,
      userId,
      threadId,
      res,
      pingTimer,
      bufferedBytes: 0,
      closed: false,
    };

    const cleanup = (): void => {
      if (sub.closed) {
        return;
      }
      sub.closed = true;
      clearInterval(sub.pingTimer);
      this.#subscribers.delete(sub);
    };

    res.on('close', cleanup);
    res.on('error', cleanup);
    res.on('drain', () => {
      sub.bufferedBytes = 0;
    });

    this.#subscribers.add(sub);

    // Emit initial state & replay missed events with seq > afterSeq.
    this.#writeFrame(
      sub,
      `event: pause_all\ndata: ${JSON.stringify({ pausedAll: this.isPausedAll(userId) })}\n\n`,
    );
    this.#writeFrame(
      sub,
      `event: runs_updated\ndata: ${JSON.stringify({
        runs: this.listActiveRuns(userId),
        pausedAll: this.isPausedAll(userId),
      })}\n\n`,
    );

    const missed = await this.#store.listUserEventsAfterSeq(userId, afterSeq, threadId);
    for (const event of missed) {
      if (sub.closed) {
        break;
      }
      this.#writeFrame(
        sub,
        `event: thread_event\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`,
      );
    }

    return cleanup;
  }

  listShareParticipants(token: string): ShareGuestParticipant[] {
    const set = this.#guestSubscribersByToken.get(token);
    if (!set) {
      return [];
    }
    const participants: ShareGuestParticipant[] = [];
    for (const sub of set) {
      if (!sub.closed) {
        participants.push({
          guestId: sub.guestId,
          displayName: sub.displayName,
          joinedAt: sub.joinedAt,
        });
      }
    }
    return participants;
  }

  updateShareGuestContext(
    token: string,
    patch: { readonly scope?: ShareScope | undefined; readonly mode?: ShareMode | undefined },
  ): void {
    const ctx = this.#guestShareContextByToken.get(token);
    if (!ctx) {
      return;
    }
    if (patch.scope !== undefined) {
      ctx.scope = patch.scope;
    }
    if (patch.mode !== undefined) {
      ctx.mode = patch.mode;
    }
    const set = this.#guestSubscribersByToken.get(token);
    if (!set || set.size === 0) {
      return;
    }
    const frame = `event: share_updated\ndata: ${JSON.stringify({
      token,
      scope: ctx.scope,
      mode: ctx.mode,
    })}\n\n`;
    for (const sub of [...set]) {
      this.#writeGuestFrame(sub, frame);
    }
  }

  broadcastRedactedToShareGuests(
    token: string,
    event: ThreadEvent,
    scope: ShareScope,
  ): void {
    const set = this.#guestSubscribersByToken.get(token);
    if (!set || set.size === 0) {
      return;
    }
    const redacted = redactEventsForShare([event], scope);
    for (const cleanEvent of redacted) {
      const frame = `event: thread_event\nid: ${cleanEvent.seq}\ndata: ${JSON.stringify(cleanEvent)}\n\n`;
      for (const sub of [...set]) {
        this.#writeGuestFrame(sub, frame);
      }
    }
  }

  disconnectShareGuests(token: string): void {
    const ctx = this.#guestShareContextByToken.get(token);
    const set = this.#guestSubscribersByToken.get(token);
    this.#guestSubscribersByToken.delete(token);
    this.#guestShareContextByToken.delete(token);

    if (set) {
      for (const sub of [...set]) {
        sub.closed = true;
        clearInterval(sub.pingTimer);
        try {
          sub.res.destroy();
        } catch {
          // Ignore already-closed guest sockets.
        }
      }
      set.clear();
    }

    if (ctx) {
      this.broadcastControl(ctx.ownerUserId, 'participants_updated', {
        token,
        threadId: ctx.threadId,
        participants: [],
      });
    }
  }

  /**
   * Subscribes a public guest SSE connection to a share link, tracking participant presence
   * and replaying only redacted events with `seq > afterSeq`.
   */
  async subscribeGuestShare(
    token: string,
    displayName: string,
    afterSeq: number,
    res: ServerResponse,
    extraHeaders: Record<string, string> = {},
  ): Promise<() => void> {
    const share = await this.#store.getShareLinkByTokenInternal(token);
    if (!share) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
      res.end(JSON.stringify({ error: 'Not found.' }));
      return () => undefined;
    }

    res.writeHead(200, {
      ...extraHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const guestId = `gst_${crypto.randomUUID()}`;
    const cleanName = displayName.trim().slice(0, 64) || 'Guest';
    const joinedAt = new Date().toISOString();

    this.#guestShareContextByToken.set(token, {
      ownerUserId: share.ownerUserId,
      threadId: share.threadId,
      scope: share.scope,
      mode: share.mode,
    });

    let tokenSubs = this.#guestSubscribersByToken.get(token);
    if (!tokenSubs) {
      tokenSubs = new Set<GuestSseSubscriber>();
      this.#guestSubscribersByToken.set(token, tokenSubs);
    }

    const pingTimer = setInterval(() => {
      this.#writeGuestFrame(
        sub,
        `event: ping\ndata: ${JSON.stringify({ ts: new Date().toISOString() })}\n\n`,
      );
    }, SSE_PING_INTERVAL_MS);
    pingTimer.unref();

    const sub: GuestSseSubscriber = {
      guestId,
      displayName: cleanName,
      joinedAt,
      token,
      res,
      pingTimer,
      bufferedBytes: 0,
      closed: false,
    };

    const cleanup = (): void => {
      if (sub.closed) {
        return;
      }
      this.#dropGuestSubscriber(sub);
    };

    res.on('close', cleanup);
    res.on('error', cleanup);
    res.on('drain', () => {
      sub.bufferedBytes = 0;
    });

    tokenSubs.add(sub);

    const participants = this.listShareParticipants(token);
    this.broadcastControl(share.ownerUserId, 'participants_updated', {
      token,
      threadId: share.threadId,
      participants,
    });
    this.#broadcastGuestParticipants(token, participants);

    const missed = await this.#store.listThreadEvents(
      share.ownerUserId,
      share.threadId,
      afterSeq,
    );
    const activeScope = this.#guestShareContextByToken.get(token)?.scope ?? share.scope;
    const redactedMissed = redactEventsForShare(missed, activeScope);
    for (const event of redactedMissed) {
      if (sub.closed) {
        break;
      }
      this.#writeGuestFrame(
        sub,
        `event: thread_event\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`,
      );
    }

    return cleanup;
  }

  closeAll(): void {
    for (const sub of [...this.#subscribers]) {
      sub.closed = true;
      clearInterval(sub.pingTimer);
      try {
        sub.res.end();
      } catch {
        // Ignore already-closed responses.
      }
    }
    this.#subscribers.clear();

    for (const token of [...this.#guestSubscribersByToken.keys()]) {
      this.disconnectShareGuests(token);
    }
  }

  #broadcastGuestParticipants(
    token: string,
    participants: ShareGuestParticipant[],
  ): void {
    const set = this.#guestSubscribersByToken.get(token);
    if (!set || set.size === 0) {
      return;
    }
    const frame = `event: participants_updated\ndata: ${JSON.stringify({
      token,
      participants,
    })}\n\n`;
    for (const sub of [...set]) {
      this.#writeGuestFrame(sub, frame);
    }
  }

  #writeGuestFrame(sub: GuestSseSubscriber, frame: string): void {
    if (sub.closed || sub.res.writableEnded || sub.res.destroyed) {
      this.#dropGuestSubscriber(sub);
      return;
    }

    const byteLength = Buffer.byteLength(frame, 'utf8');
    const pendingBytes = (sub.res.writableLength ?? 0) + sub.bufferedBytes + byteLength;
    if (pendingBytes > MAX_SSE_BACKPRESSURE_BYTES) {
      this.#dropGuestSubscriber(sub);
      return;
    }

    try {
      const ok = sub.res.write(frame);
      if (!ok) {
        sub.bufferedBytes += byteLength;
      }
    } catch {
      this.#dropGuestSubscriber(sub);
    }
  }

  #dropGuestSubscriber(sub: GuestSseSubscriber): void {
    if (sub.closed) {
      return;
    }
    sub.closed = true;
    clearInterval(sub.pingTimer);
    const set = this.#guestSubscribersByToken.get(sub.token);
    if (set) {
      set.delete(sub);
      if (set.size === 0) {
        this.#guestSubscribersByToken.delete(sub.token);
      }
    }
    try {
      sub.res.destroy();
    } catch {
      // Ignore errors when dropping slow/disconnected guest SSE viewers.
    }

    const ctx = this.#guestShareContextByToken.get(sub.token);
    if (ctx) {
      const participants = this.listShareParticipants(sub.token);
      if (participants.length === 0) {
        this.#guestShareContextByToken.delete(sub.token);
      }
      this.broadcastControl(ctx.ownerUserId, 'participants_updated', {
        token: sub.token,
        threadId: ctx.threadId,
        participants,
      });
      this.#broadcastGuestParticipants(sub.token, participants);
    }
  }

  #writeFrame(sub: SseSubscriber, frame: string): void {
    if (sub.closed || sub.res.writableEnded || sub.res.destroyed) {
      this.#dropSubscriber(sub);
      return;
    }

    const byteLength = Buffer.byteLength(frame, 'utf8');
    // Check current Node stream writableLength + pending bytes against 4 MiB slow-viewer cap.
    const pendingBytes = (sub.res.writableLength ?? 0) + sub.bufferedBytes + byteLength;
    if (pendingBytes > MAX_SSE_BACKPRESSURE_BYTES) {
      this.#dropSubscriber(sub);
      return;
    }

    try {
      const ok = sub.res.write(frame);
      if (!ok) {
        sub.bufferedBytes += byteLength;
      }
    } catch {
      this.#dropSubscriber(sub);
    }
  }

  #dropSubscriber(sub: SseSubscriber): void {
    if (sub.closed) {
      return;
    }
    sub.closed = true;
    clearInterval(sub.pingTimer);
    this.#subscribers.delete(sub);
    try {
      sub.res.destroy();
    } catch {
      // Ignore errors when dropping slow/disconnected SSE viewers.
    }
  }
}
