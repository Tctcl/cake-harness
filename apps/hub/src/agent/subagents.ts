import crypto from 'node:crypto';
import type { AgentMode, RunLogEntry, RunOutcome } from '@cake/shared';
import type { GrantAxis } from '../security/permissions.js';
import type { RunsLogger } from './runs-log.js';

export const DEFAULT_SUBAGENT_MAX_DEPTH = 1;
export const HARD_MAX_SUBAGENT_DEPTH = 3;
export const DEFAULT_SUBAGENT_MAX_TREE_SPAWNS = 20;

export class SubagentLimitError extends Error {
  readonly statusCode = 429;

  constructor(message: string) {
    super(message);
    this.name = 'SubagentLimitError';
  }
}

export class SubagentPolicyError extends Error {
  readonly statusCode = 403;

  constructor(message: string) {
    super(message);
    this.name = 'SubagentPolicyError';
  }
}

/**
 * Strictly narrows child grants so `child ⊆ parent` always holds (`requested ∩ parent`).
 */
export function narrowChildGrants(
  parentGrants: readonly GrantAxis[],
  requestedGrants: readonly GrantAxis[],
): GrantAxis[] {
  const parentSet = new Set<GrantAxis>(parentGrants);
  const seen = new Set<GrantAxis>();
  const narrowed: GrantAxis[] = [];
  for (const grant of requestedGrants) {
    if (parentSet.has(grant) && !seen.has(grant)) {
      seen.add(grant);
      narrowed.push(grant);
    }
  }
  return narrowed;
}

export interface SubagentOrchestratorOptions {
  readonly maxDepth?: number | undefined;
  readonly maxTreeSpawns?: number | undefined;
  readonly runsLogger?: RunsLogger | undefined;
}

export interface SubagentContext {
  readonly runId: string;
  readonly rootRunId: string;
  readonly parentRunId: string;
  readonly depth: number;
  readonly grants: readonly GrantAxis[];
  readonly userId: string;
  readonly threadId: string;
  readonly projectId: string | null;
}

export interface SpawnSubagentInput {
  readonly userId: string;
  readonly threadId: string;
  readonly projectId?: string | null | undefined;
  readonly rootRunId?: string | undefined;
  readonly parentRunId: string;
  readonly parentDepth: number;
  readonly parentGrants: readonly GrantAxis[];
  readonly requestedGrants: readonly GrantAxis[];
  readonly taskType?: string | undefined;
  readonly agent?: string | undefined;
  readonly model?: string | undefined;
  readonly environment?: string | undefined;
  readonly mode?: AgentMode | undefined;
  readonly execute?: (
    ctx: SubagentContext,
  ) => Promise<{
    readonly outcome?: RunOutcome | undefined;
    readonly durationMs?: number | undefined;
    readonly tokensIn?: number | undefined;
    readonly tokensOut?: number | undefined;
    readonly costUsd?: number | undefined;
  } | void>;
}

export interface SpawnSubagentResult {
  readonly context: SubagentContext;
  readonly runEntry?: RunLogEntry | undefined;
}

/**
 * Configurable recursive subagent orchestrator enforcing depth caps, tree spawn limits,
 * monotonic grant narrowing (`child ⊆ parent`), and `parentRunId` / `depth` propagation.
 */
export class SubagentOrchestrator {
  readonly maxDepth: number;
  readonly maxTreeSpawns: number;
  readonly #runsLogger: RunsLogger | undefined;
  readonly #treeSpawns = new Map<string, number>();

  constructor(options: SubagentOrchestratorOptions = {}) {
    const rawDepth = options.maxDepth ?? DEFAULT_SUBAGENT_MAX_DEPTH;
    this.maxDepth = Math.max(0, Math.min(HARD_MAX_SUBAGENT_DEPTH, Math.trunc(rawDepth)));
    const rawSpawns = options.maxTreeSpawns ?? DEFAULT_SUBAGENT_MAX_TREE_SPAWNS;
    this.maxTreeSpawns = Math.max(1, Math.trunc(rawSpawns));
    this.#runsLogger = options.runsLogger;
  }

  getTreeSpawnCount(rootRunId: string): number {
    return this.#treeSpawns.get(rootRunId) ?? 0;
  }

  async spawnChild(input: SpawnSubagentInput): Promise<SpawnSubagentResult> {
    const rootRunId = input.rootRunId ?? input.parentRunId;
    const nextDepth = input.parentDepth + 1;

    if (nextDepth > this.maxDepth) {
      throw new SubagentLimitError(
        `Subagent maxDepth (${this.maxDepth}) exceeded at depth ${nextDepth}.`,
      );
    }

    const currentCount = this.#treeSpawns.get(rootRunId) ?? 0;
    if (currentCount >= this.maxTreeSpawns) {
      throw new SubagentLimitError(
        `Subagent maxTreeSpawns (${this.maxTreeSpawns}) exceeded for root run ${rootRunId}.`,
      );
    }

    const escalated = input.requestedGrants.filter((g) => !input.parentGrants.includes(g));
    if (escalated.length > 0) {
      throw new SubagentPolicyError(
        `Monotonic grant narrowing denied escalation of [${escalated.join(', ')}] beyond parent grants [${input.parentGrants.join(', ')}].`,
      );
    }

    const granted = narrowChildGrants(input.parentGrants, input.requestedGrants);
    this.#treeSpawns.set(rootRunId, currentCount + 1);

    const childRunId = `run_${crypto.randomUUID()}`;
    const context: SubagentContext = {
      runId: childRunId,
      rootRunId,
      parentRunId: input.parentRunId,
      depth: nextDepth,
      grants: granted,
      userId: input.userId,
      threadId: input.threadId,
      projectId: input.projectId ?? null,
    };

    const startedMs = Date.now();
    let outcome: RunOutcome = 'pass';
    let durationMs: number | undefined;
    let tokensIn = 0;
    let tokensOut = 0;
    let costUsd = 0;

    if (input.execute) {
      try {
        const res = await input.execute(context);
        if (res) {
          outcome = res.outcome ?? 'pass';
          durationMs = res.durationMs;
          tokensIn = res.tokensIn ?? 0;
          tokensOut = res.tokensOut ?? 0;
          costUsd = res.costUsd ?? 0;
        }
      } catch (err) {
        outcome = 'fail';
        if (this.#runsLogger) {
          const entry: RunLogEntry = {
            runId: childRunId,
            timestamp: new Date().toISOString(),
            threadId: input.threadId,
            userId: input.userId,
            projectId: input.projectId ?? null,
            parentRunId: input.parentRunId,
            depth: nextDepth,
            taskType: input.taskType ?? 'subagent',
            agent: input.agent ?? 'pi',
            model: input.model ?? 'auto',
            environment: input.environment ?? 'none',
            mode: input.mode ?? 'ask',
            durationMs: Math.max(0, Date.now() - startedMs),
            tokensIn: 0,
            tokensCacheRead: 0,
            tokensOut: 0,
            costUsd: 0,
            outcome: 'fail',
            verificationTier: 'unverified',
            verifiedBy: null,
            lessonsApplied: [],
          };
          await this.#runsLogger.recordRun(entry);
        }
        throw err;
      }
    }

    if (this.#runsLogger) {
      const runEntry: RunLogEntry = {
        runId: childRunId,
        timestamp: new Date().toISOString(),
        threadId: input.threadId,
        userId: input.userId,
        projectId: input.projectId ?? null,
        parentRunId: input.parentRunId,
        depth: nextDepth,
        taskType: input.taskType ?? 'subagent',
        agent: input.agent ?? 'pi',
        model: input.model ?? 'auto',
        environment: input.environment ?? 'none',
        mode: input.mode ?? 'ask',
        durationMs: durationMs ?? Math.max(0, Date.now() - startedMs),
        tokensIn,
        tokensCacheRead: 0,
        tokensOut,
        costUsd,
        outcome,
        verificationTier: 'unverified',
        verifiedBy: null,
        lessonsApplied: [],
      };
      await this.#runsLogger.recordRun(runEntry);
      return { context, runEntry };
    }

    return { context };
  }
}
