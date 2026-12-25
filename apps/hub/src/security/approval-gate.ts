import type {
  AgentMode,
  ApprovalRecord,
  PermissionMode,
} from '@cake/shared';
import { StoreConflictError, type HubStore } from '../db/store.js';
import type { EventStreamHub } from '../events/stream.js';
import type { WebPushService } from '../push/web-push.js';
import {
  canonicalJson,
  evaluateToolCall,
  type CustomToolPolicy,
  type GrantAxis,
} from './permissions.js';

export interface GateApprovalInput {
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolName: string;
  readonly requiredGrant: GrantAxis | null;
  readonly args: unknown;
  readonly agentGrants: readonly GrantAxis[];
  readonly mode: AgentMode;
  readonly permissionMode: PermissionMode;
  readonly isGuest: boolean;
  readonly customPolicy?: CustomToolPolicy | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface GateApprovalResult {
  readonly approved: boolean;
  readonly decision: 'allow' | 'allow_once' | 'allow_session' | 'denied';
  readonly callHash: string;
  readonly reason: string;
  readonly approvalId?: string | undefined;
  readonly autoApprovedByYolo?: true | undefined;
}

export interface ResolveApprovalInput {
  readonly decision: 'allow_once' | 'allow_session' | 'denied';
  readonly expectedCallHash?: string | undefined;
  readonly denyReason?: string | undefined;
  readonly threadId?: string | undefined;
}

interface PendingWaiter {
  readonly approvalId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly toolName: string;
  readonly callHash: string;
  settled: boolean;
  resolve: (result: GateApprovalResult) => void;
  cleanup: () => void;
}

/**
 * Sacred Zone #3: Unified Durable Exact-Call Approval Gate.
 *
 * Single gate shared by Pi tools, ACP `session/request_permission`, and MCP/NOCA calls.
 * Enforces mode ceilings, explicit denies, guest isolation, exact-call SHA-256 `callHash`
 * binding, audit-first `ChordStore` persistence, and <100ms multi-device SSE sync.
 */
export class ApprovalGate {
  readonly #store: HubStore;
  readonly #eventHub: EventStreamHub;
  readonly #webPush: WebPushService | undefined;
  readonly #sessionAllowedTools = new Map<string, Set<string>>();
  readonly #pendingWaiters = new Map<string, PendingWaiter>();

  constructor(options: {
    readonly store: HubStore;
    readonly eventHub: EventStreamHub;
    readonly webPush?: WebPushService | undefined;
  }) {
    this.#store = options.store;
    this.#eventHub = options.eventHub;
    this.#webPush = options.webPush;
  }

  hasPendingWaiter(approvalId: string): boolean {
    return this.#pendingWaiters.has(approvalId);
  }

  isSessionToolAllowed(threadId: string, toolName: string): boolean {
    return this.#sessionAllowedTools.get(threadId)?.has(toolName) === true;
  }

  /**
   * Evaluates a tool invocation against policy and session allowlists.
   * When decision is `'ask'`, persists a durable `ApprovalRecord`, updates thread/run
   * status to `'needs-you'`, emits `approval_requested`, and parks until resolved or aborted.
   */
  async gateAndAwaitApproval(input: GateApprovalInput): Promise<GateApprovalResult> {
    const sessionTools = this.#sessionAllowedTools.get(input.threadId);
    const evalResult = evaluateToolCall({
      toolName: input.toolName,
      requiredGrant: input.requiredGrant,
      args: input.args,
      agentGrants: input.agentGrants,
      mode: input.mode,
      permissionMode: input.permissionMode,
      isGuest: input.isGuest,
      ...(sessionTools ? { sessionAllowedTools: sessionTools } : {}),
      ...(input.customPolicy ? { customPolicy: input.customPolicy } : {}),
    });

    if (evalResult.decision === 'allow') {
      return {
        approved: true,
        decision: 'allow',
        callHash: evalResult.callHash,
        reason: evalResult.reason,
        ...(evalResult.autoApprovedByYolo ? { autoApprovedByYolo: true } : {}),
      };
    }

    if (evalResult.decision === 'deny') {
      return {
        approved: false,
        decision: 'denied',
        callHash: evalResult.callHash,
        reason: evalResult.reason,
      };
    }

    if (input.signal?.aborted) {
      return {
        approved: false,
        decision: 'denied',
        callHash: evalResult.callHash,
        reason: 'Cancelled or paused before approval.',
      };
    }

    const argsJson = canonicalJson(input.args);
    const approval = await this.#store.createApproval(input.userId, {
      threadId: input.threadId,
      toolName: input.toolName,
      argsJson,
      callHash: evalResult.callHash,
      reason: evalResult.reason,
    });

    await this.#store.updateThread(input.userId, input.threadId, { status: 'needs-you' });
    this.#eventHub.updateActiveRun(input.runId, {
      status: 'needs-you',
      step: `Waiting for approval: ${input.toolName}`,
    });

    await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'approval_requested', {
      approvalId: approval.id,
      runId: input.runId,
      toolName: input.toolName,
      argsJson,
      callHash: evalResult.callHash,
      reason: evalResult.reason,
    });

    void this.#webPush
      ?.notify(input.userId, 'approval_needed', {
        threadId: input.threadId,
        title: `Approval needed: ${input.toolName}`,
        body: evalResult.reason,
      })
      .catch(() => undefined);

    return new Promise<GateApprovalResult>((resolve) => {
      const waiter: PendingWaiter = {
        approvalId: approval.id,
        userId: input.userId,
        threadId: input.threadId,
        runId: input.runId,
        toolName: input.toolName,
        callHash: evalResult.callHash,
        settled: false,
        resolve: (result) => {
          if (waiter.settled) {
            return;
          }
          waiter.settled = true;
          waiter.cleanup();
          this.#pendingWaiters.delete(approval.id);
          resolve(result);
        },
        cleanup: () => {
          if (input.signal) {
            input.signal.removeEventListener('abort', onAbort);
          }
        },
      };

      const onAbort = (): void => {
        waiter.resolve({
          approved: false,
          decision: 'denied',
          callHash: evalResult.callHash,
          approvalId: approval.id,
          reason: 'Cancelled or paused while awaiting approval.',
        });
      };

      this.#pendingWaiters.set(approval.id, waiter);
      if (input.signal) {
        if (input.signal.aborted) {
          onAbort();
          return;
        }
        input.signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /**
   * NOCA Audit-First + Exact-Call Resolution:
   * 1. Validates user ownership & `callHash` binding (always required for `allow_once`).
   * 2. Commits resolved status to `ChordStore` BEFORE waking parked execution.
   * 3. Records `allow_session` allowance, emits `approval_resolved` SSE, restores
   *    `'running'` status if parked, and wakes the parked waiter.
   */
  async resolveApproval(
    userId: string,
    approvalId: string,
    input: ResolveApprovalInput,
  ): Promise<ApprovalRecord | undefined> {
    const existing = await this.#store.getApproval(userId, approvalId);
    if (!existing || (input.threadId && existing.threadId !== input.threadId)) {
      return undefined;
    }

    if (input.decision === 'allow_once' && !input.expectedCallHash) {
      throw new StoreConflictError(
        'callHash is required when resolving an approval with allow_once.',
        409,
      );
    }

    if (input.expectedCallHash !== undefined && input.expectedCallHash !== existing.callHash) {
      throw new StoreConflictError('Approval callHash mismatch (arguments altered).', 409);
    }

    const wasPending = existing.status === 'pending';
    const resolved = await this.#store.resolveApproval(userId, approvalId, {
      decision: input.decision,
      denyReason: input.denyReason,
      expectedCallHash: input.expectedCallHash,
      threadId: input.threadId,
    });
    if (!resolved) {
      return undefined;
    }

    if (resolved.status === 'allow_session') {
      let allowed = this.#sessionAllowedTools.get(resolved.threadId);
      if (!allowed) {
        allowed = new Set<string>();
        this.#sessionAllowedTools.set(resolved.threadId, allowed);
      }
      allowed.add(resolved.toolName);
    }

    const waiter = this.#pendingWaiters.get(approvalId);
    const activeRun = waiter ? undefined : this.#eventHub.getActiveRunByThread(userId, resolved.threadId);
    const runId = waiter?.runId ?? activeRun?.runId ?? '';

    if (wasPending) {
      await this.#eventHub.emitThreadEvent(userId, resolved.threadId, 'approval_resolved', {
        approvalId: resolved.id,
        runId,
        decision: input.decision,
        denyReason: resolved.denyReason,
      });
    }

    if (waiter || activeRun) {
      await this.#store.updateThread(userId, resolved.threadId, { status: 'running' });
      if (runId) {
        this.#eventHub.updateActiveRun(runId, {
          status: 'running',
          step:
            input.decision === 'denied'
              ? `Approval denied: ${resolved.toolName}`
              : `Resumed: ${resolved.toolName}`,
        });
      }
    }

    if (waiter) {
      waiter.resolve({
        approved: input.decision !== 'denied',
        decision: input.decision,
        callHash: resolved.callHash,
        approvalId: resolved.id,
        reason:
          input.decision === 'denied'
            ? (resolved.denyReason ?? 'Denied by user')
            : `Approved (${input.decision})`,
      });
    }

    return resolved;
  }

  /**
   * Wakes all parked approval waiters for `threadId` as denied/cancelled.
   */
  async cancelThreadWaiters(threadId: string, reason: string): Promise<number> {
    const matching = [...this.#pendingWaiters.values()].filter((w) => w.threadId === threadId);
    return this.#cancelWaiters(matching, reason);
  }

  /**
   * Wakes all parked approval waiters for `userId` as denied/cancelled (e.g. Pause All).
   */
  async cancelUserWaiters(userId: string, reason: string): Promise<number> {
    const matching = [...this.#pendingWaiters.values()].filter((w) => w.userId === userId);
    return this.#cancelWaiters(matching, reason);
  }

  async #cancelWaiters(waiters: PendingWaiter[], reason: string): Promise<number> {
    if (waiters.length === 0) {
      return 0;
    }

    for (const waiter of waiters) {
      waiter.resolve({
        approved: false,
        decision: 'denied',
        callHash: waiter.callHash,
        approvalId: waiter.approvalId,
        reason,
      });
    }

    await Promise.all(
      waiters.map(async (waiter) => {
        try {
          const current = await this.#store.getApproval(waiter.userId, waiter.approvalId);
          if (current && current.status === 'pending') {
            await this.#store.resolveApproval(waiter.userId, waiter.approvalId, {
              decision: 'denied',
              denyReason: reason,
              expectedCallHash: waiter.callHash,
              threadId: waiter.threadId,
            });
            await this.#eventHub.emitThreadEvent(waiter.userId, waiter.threadId, 'approval_resolved', {
              approvalId: waiter.approvalId,
              runId: waiter.runId,
              decision: 'denied',
              denyReason: reason,
            });
          }
        } catch {
          // Best-effort cleanup if store/server is already closing.
        }
      }),
    );

    return waiters.length;
  }
}
