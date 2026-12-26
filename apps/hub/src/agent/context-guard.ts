import crypto from 'node:crypto';
import { canonicalJson } from '../security/permissions.js';

export const DEFAULT_DOOM_LOOP_THRESHOLD = 3;
export const DEFAULT_PRUNE_MAX_CHARS = 2000;
export const DEFAULT_PRUNE_KEEP_RECENT_TURNS = 4;
export const IRREDUCIBLE_FLOOR_MAX_RATIO = 0.65;

export interface DoomLoopStatus {
  readonly tripped: boolean;
  readonly count: number;
  readonly fingerprint: string | null;
  readonly guidance?: string | undefined;
}

function normalizeErrorText(raw: string): string {
  return raw
    .trim()
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<ts>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\s+/g, ' ')
    .slice(0, 512);
}

/**
 * Per-run Doom-Loop Circuit Breaker: tracks rolling SHA-256 of
 * `(toolName, canonicalArgs, normalizedError)` and trips after `threshold`
 * identical consecutive failures so the agent stops burning tokens.
 */
export class DoomLoopBreaker {
  readonly #threshold: number;
  #lastFingerprint: string | null = null;
  #consecutiveCount = 0;

  constructor(threshold = DEFAULT_DOOM_LOOP_THRESHOLD) {
    this.#threshold = Math.max(1, Math.trunc(threshold));
  }

  record(
    toolName: string,
    args: unknown,
    outcome: { readonly isError: boolean; readonly output: string },
  ): DoomLoopStatus {
    if (!outcome.isError) {
      this.reset();
      return { tripped: false, count: 0, fingerprint: null };
    }

    const fingerprint = crypto
      .createHash('sha256')
      .update(`${toolName}\0${canonicalJson(args)}\0${normalizeErrorText(outcome.output)}`)
      .digest('hex');

    if (fingerprint === this.#lastFingerprint) {
      this.#consecutiveCount += 1;
    } else {
      this.#lastFingerprint = fingerprint;
      this.#consecutiveCount = 1;
    }

    if (this.#consecutiveCount >= this.#threshold) {
      return {
        tripped: true,
        count: this.#consecutiveCount,
        fingerprint,
        guidance: `Same tool call failed ${this.#consecutiveCount} times consecutively (${toolName}). Stop repeating the identical failing call; inspect the error, change arguments/approach, or ask the user for guidance.`,
      };
    }

    return {
      tripped: false,
      count: this.#consecutiveCount,
      fingerprint,
    };
  }

  reset(): void {
    this.#lastFingerprint = null;
    this.#consecutiveCount = 0;
  }
}

export interface PrunableToolEntry {
  readonly role?: string | undefined;
  readonly type?: string | undefined;
  readonly toolName?: string | undefined;
  readonly output?: string | undefined;
  readonly content?: string | undefined;
  readonly isError?: boolean | undefined;
  readonly exitCode?: number | null | undefined;
  readonly turnIndex?: number | undefined;
}

export interface PruneToolResultsOptions {
  readonly maxChars?: number | undefined;
  readonly keepRecentTurns?: number | undefined;
}

export interface PruneToolResultsSummary<T extends PrunableToolEntry> {
  readonly entries: T[];
  readonly prunedCount: number;
  readonly savedChars: number;
}

function summarizeFirstLine(text: string, maxLen = 120): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  if (line.length <= maxLen) {
    return line;
  }
  return `${line.slice(0, maxLen - 1)}…`;
}

function isUserTurnMarker(entry: PrunableToolEntry): boolean {
  return entry.role === 'user' || entry.type === 'user_message';
}

function isToolResultEntry(entry: PrunableToolEntry): boolean {
  return (
    entry.role === 'toolResult' ||
    entry.type === 'tool_result' ||
    (entry.toolName !== undefined &&
      (typeof entry.output === 'string' || typeof entry.content === 'string'))
  );
}

/**
 * Collapses oversized tool result payloads (`> maxChars`) older than `keepRecentTurns`,
 * preserving tool name, exit status, and a 1-line summary.
 */
export function pruneStaleToolResults<T extends PrunableToolEntry>(
  entries: readonly T[],
  options: PruneToolResultsOptions = {},
): PruneToolResultsSummary<T> {
  const maxChars = Math.max(64, Math.trunc(options.maxChars ?? DEFAULT_PRUNE_MAX_CHARS));
  const keepRecentTurns = Math.max(
    0,
    Math.trunc(options.keepRecentTurns ?? DEFAULT_PRUNE_KEEP_RECENT_TURNS),
  );

  const hasExplicitTurns = entries.some((e) => typeof e.turnIndex === 'number');
  const hasUserMarkers = entries.some(isUserTurnMarker);

  let turnNumbers: number[];
  if (hasExplicitTurns) {
    let fallbackTurn = 0;
    turnNumbers = entries.map((e) => {
      if (typeof e.turnIndex === 'number') {
        fallbackTurn = e.turnIndex;
      }
      return fallbackTurn;
    });
  } else if (hasUserMarkers) {
    let turn = 0;
    turnNumbers = entries.map((e) => {
      if (isUserTurnMarker(e)) {
        turn += 1;
      }
      return turn;
    });
  } else {
    turnNumbers = entries.map((_, idx) => idx + 1);
  }

  const maxTurn = turnNumbers.reduce((m, n) => Math.max(m, n), 0);
  const cutoffTurn = maxTurn - keepRecentTurns;

  let prunedCount = 0;
  let savedChars = 0;

  const out: T[] = entries.map((entry, idx) => {
    const turn = turnNumbers[idx] ?? 0;
    if (turn > cutoffTurn || !isToolResultEntry(entry)) {
      return entry;
    }

    const payload =
      typeof entry.output === 'string'
        ? entry.output
        : typeof entry.content === 'string'
          ? entry.content
          : undefined;
    if (payload === undefined || payload.length <= maxChars) {
      return entry;
    }

    const toolName = entry.toolName ?? 'tool';
    const status =
      typeof entry.exitCode === 'number'
        ? `exit=${entry.exitCode}`
        : entry.isError
          ? 'error'
          : 'ok';
    const summaryLine = summarizeFirstLine(payload);
    const collapsed = summaryLine
      ? `[pruned tool_result: ${toolName} (${status}, ${payload.length} chars) — ${summaryLine}]`
      : `[pruned tool_result: ${toolName} (${status}, ${payload.length} chars)]`;

    if (collapsed.length >= payload.length) {
      return entry;
    }

    prunedCount += 1;
    savedChars += payload.length - collapsed.length;

    return {
      ...entry,
      ...(typeof entry.output === 'string' ? { output: collapsed } : {}),
      ...(typeof entry.content === 'string' ? { content: collapsed } : {}),
    };
  });

  return { entries: out, prunedCount, savedChars };
}

export interface IrreducibleFloorInput {
  readonly systemTokens: number;
  readonly pinnedTokens: number;
  readonly schemaTokens: number;
  readonly contextWindow: number;
}

export interface IrreducibleFloorResult {
  readonly ok: boolean;
  readonly floorTokens: number;
  readonly maxFloorTokens: number;
  readonly ratio: number;
  readonly budgetRemaining: number;
}

/**
 * Verifies `(system + pinned + schemas) < 0.65 * contextWindow` so compaction never infinite-loops.
 */
export function checkIrreducibleFloor(
  input: IrreducibleFloorInput,
): IrreducibleFloorResult {
  const floorTokens =
    Math.max(0, input.systemTokens) +
    Math.max(0, input.pinnedTokens) +
    Math.max(0, input.schemaTokens);
  const contextWindow = Math.max(0, input.contextWindow);
  const maxFloorTokens = Math.floor(IRREDUCIBLE_FLOOR_MAX_RATIO * contextWindow);
  const ratio = contextWindow > 0 ? floorTokens / contextWindow : 1;
  const ok = contextWindow > 0 && floorTokens < IRREDUCIBLE_FLOOR_MAX_RATIO * contextWindow;
  const budgetRemaining = Math.max(
    0,
    Math.floor(IRREDUCIBLE_FLOOR_MAX_RATIO * contextWindow - floorTokens),
  );

  return {
    ok,
    floorTokens,
    maxFloorTokens,
    ratio,
    budgetRemaining,
  };
}
