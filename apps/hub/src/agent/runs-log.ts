import fs from 'node:fs/promises';
import path from 'node:path';
import type { RunLogEntry } from '@cake/shared';
import type { HubStore } from '../db/store.js';

export interface TodaySummaryResult {
  readonly runsToday: number;
  readonly verifiedPassRate: number | null;
  readonly verifiedCount: number;
  readonly spendUsd: number;
  readonly onlineWorkers: number;
  readonly pausedAll: boolean;
}

/**
 * Durable run logger writing both `<dataDir>/runs.jsonl` and the `ChordStore` `runs` index.
 */
export class RunsLogger {
  readonly #store: HubStore;
  readonly #jsonlPath: string;
  #dirReady = false;
  #writeChain: Promise<void> = Promise.resolve();

  constructor(store: HubStore, dataDir: string) {
    this.#store = store;
    this.#jsonlPath = path.join(dataDir, 'runs.jsonl');
  }

  get jsonlPath(): string {
    return this.#jsonlPath;
  }

  /**
   * Appends a run record atomically to `runs.jsonl` and indexes it in `ChordStore`.
   */
  async recordRun(entry: RunLogEntry): Promise<void> {
    const line = `${JSON.stringify(entry)}\n`;

    // Serialize appends so concurrent run completions never interleave partial JSON lines.
    const appendOp = this.#writeChain.then(async () => {
      if (!this.#dirReady) {
        await fs.mkdir(path.dirname(this.#jsonlPath), { recursive: true });
        this.#dirReady = true;
      }
      await fs.appendFile(this.#jsonlPath, line, { encoding: 'utf8', mode: 0o600 });
    });
    this.#writeChain = appendOp.catch(() => undefined);

    await Promise.all([appendOp, this.#store.insertRun(entry.userId, entry)]);
  }

  async listRuns(userId: string, limit = 50): Promise<RunLogEntry[]> {
    return this.#store.listRuns(userId, limit);
  }

  /**
   * Computes real today's summary for a user.
   * Per spec 6.3, only `deterministic` and `human` verified runs count toward `verifiedPassRate`
   * (`null` when 0 verified).
   */
  async getTodaySummary(
    userId: string,
    onlineWorkers: number,
    pausedAll: boolean,
  ): Promise<TodaySummaryResult> {
    const now = new Date();
    const utcMidnight = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0),
    );
    // Use 1ms before UTC midnight so strictly `gt(timestamp, sinceIso)` includes exact midnight.
    const sinceIso = new Date(utcMidnight.getTime() - 1).toISOString();
    const runs = await this.#store.listRunsSince(userId, sinceIso);

    let spendUsd = 0;
    let verifiedCount = 0;
    let verifiedPassed = 0;

    for (const run of runs) {
      spendUsd += run.costUsd;
      if (run.verificationTier === 'deterministic' || run.verificationTier === 'human') {
        verifiedCount += 1;
        if (run.outcome === 'pass') {
          verifiedPassed += 1;
        }
      }
    }

    const verifiedPassRate = verifiedCount === 0 ? null : verifiedPassed / verifiedCount;

    return {
      runsToday: runs.length,
      verifiedPassRate,
      verifiedCount,
      spendUsd: Number(spendUsd.toFixed(6)),
      onlineWorkers,
      pausedAll,
    };
  }
}
