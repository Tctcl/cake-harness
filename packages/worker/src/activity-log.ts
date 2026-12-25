import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkerActivityEntry } from '@cake/shared';

export type WorkerLocalActivityEntry = Omit<WorkerActivityEntry, 'userId' | 'workerName'>;

export interface OpLedgerEntry {
  status: 'running' | 'completed' | 'failed';
  result?: string;
}

export interface AppendActivityInput {
  workerId?: string;
  agent: string;
  kind: WorkerActivityEntry['kind'];
  details: string;
  result: string;
  durationMs: number | null;
  allowed: boolean;
  opId?: string;
}

const ACTIVITY_FILENAME = 'activity.jsonl';

/**
 * Append-only worker activity log (`<stateDir>/activity.jsonl`) plus an in-memory
 * operation ledger for reconcile-not-replay after WebSocket disconnects.
 */
export class ActivityLog {
  private readonly filePath: string;
  private readonly getWorkerId: () => string;
  private readonly ledger = new Map<string, OpLedgerEntry>();

  constructor(stateDir: string, getWorkerId: () => string = () => 'unpaired') {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    this.filePath = join(stateDir, ACTIVITY_FILENAME);
    this.getWorkerId = getWorkerId;
  }

  append(input: AppendActivityInput): WorkerLocalActivityEntry {
    const entry: WorkerLocalActivityEntry = {
      id: randomUUID(),
      workerId: input.workerId ?? this.getWorkerId(),
      timestamp: new Date().toISOString(),
      agent: input.agent,
      kind: input.kind,
      details: input.details,
      result: input.result,
      durationMs: input.durationMs,
      allowed: input.allowed,
    };
    if (input.opId !== undefined) {
      entry.opId = input.opId;
    }

    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    return entry;
  }

  readRecent(limit = 100): WorkerLocalActivityEntry[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    const content = readFileSync(this.filePath, 'utf8');
    const lines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const slice = lines.slice(-Math.max(0, limit));
    const entries: WorkerLocalActivityEntry[] = [];
    for (const line of slice) {
      try {
        entries.push(JSON.parse(line) as WorkerLocalActivityEntry);
      } catch {
        // Ignore malformed trailing lines
      }
    }
    return entries;
  }

  /**
   * Registers an operation ID as `running` if not already tracked.
   * Returns `false` if this `opId` has already been seen (preventing replay).
   */
  startOp(opId: string): boolean {
    if (this.ledger.has(opId)) {
      return false;
    }
    this.ledger.set(opId, { status: 'running' });
    return true;
  }

  completeOp(opId: string, result?: string): void {
    const entry: OpLedgerEntry = { status: 'completed' };
    if (result !== undefined) {
      entry.result = result;
    }
    this.ledger.set(opId, entry);
  }

  failOp(opId: string, result?: string): void {
    const entry: OpLedgerEntry = { status: 'failed' };
    if (result !== undefined) {
      entry.result = result;
    }
    this.ledger.set(opId, entry);
  }

  getOpStatus(opId: string): {
    status: 'unknown' | 'running' | 'completed' | 'failed';
    result?: string;
  } {
    const existing = this.ledger.get(opId);
    if (!existing) {
      return { status: 'unknown' };
    }
    const out: { status: 'running' | 'completed' | 'failed'; result?: string } = {
      status: existing.status,
    };
    if (existing.result !== undefined) {
      out.result = existing.result;
    }
    return out;
  }
}
