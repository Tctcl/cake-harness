import type {
  AgentMode,
  AnonymizedBenchmarkExport,
  ProjectCostRollup,
  ProjectRecord,
  RunLogEntry,
  StandardTaskType,
  SubscriptionPlanRecord,
  TaskRouteRule,
  ThreadRecord,
} from '@cake/shared';
import type { StoredSubscription, StoredTaskRoute } from '../db/store.js';

export type CostRollupWindow = 'month' | '30d' | 'all';

const SECURITY_AUDIT_RE =
  /\b(security|auth(?:entication|orization)?|vuln(?:erability|erabilities)?|pentest|cve|owasp|secret(?:s)?|xss|sql\s+injection|sqli|csrf|ssrf)\b/i;
const PHONE_ACTION_RE =
  /\b(phone|android|ghosthands|mobile\s+tap|screenshot)\b/i;
const UI_DESIGN_RE =
  /\b(css|ui|ux|layout|design(?!\s+doc\b)|landing|component(?:s)?|brand(?:ing)?|tailwind|responsive|theme|palette|typography|styling)\b/i;
const SYSTEMS_ARCH_RE =
  /\b(architect(?:ure)?|spec(?:ification)?|schema|migration(?:s)?|database|protocol|design\s+doc|distributed|docker|infra(?:structure)?)\b/i;
const REPO_SEARCH_RE =
  /\b(find|search|where\s+is|audit|inventory|list\s+all|scan|explain\s+(?:the\s+)?codebase)\b/i;
const SMALL_EDIT_RE =
  /\b(fix\s+typo|typo|rename|small\s+change|one-liner|bump\s+version|tweak)\b/i;

/**
 * Fast, deterministic prompt classifier mapping user messages + mode to standard
 * Smart Routing task types.
 */
export function classifyTaskType(text: string, mode: AgentMode): StandardTaskType {
  const trimmed = text.trim();
  if (!trimmed) {
    return mode === 'build' ? 'small-edit' : 'general-qa';
  }
  if (SECURITY_AUDIT_RE.test(trimmed)) {
    return 'security-audit';
  }
  if (PHONE_ACTION_RE.test(trimmed)) {
    return 'phone-action';
  }
  if (UI_DESIGN_RE.test(trimmed)) {
    return 'ui-design';
  }
  if (SYSTEMS_ARCH_RE.test(trimmed)) {
    return 'systems-architecture';
  }
  if (REPO_SEARCH_RE.test(trimmed)) {
    return 'repo-search';
  }
  if (SMALL_EDIT_RE.test(trimmed) || (mode === 'build' && trimmed.length < 120)) {
    return 'small-edit';
  }
  return 'general-qa';
}

export const STANDARD_TASK_TYPES: ReadonlyArray<{
  readonly taskType: StandardTaskType;
  readonly label: string;
}> = [
  { taskType: 'small-edit', label: 'Small Edit' },
  { taskType: 'repo-search', label: 'Repo Search' },
  { taskType: 'ui-design', label: 'UI Design' },
  { taskType: 'systems-architecture', label: 'Systems Architecture' },
  { taskType: 'security-audit', label: 'Security Audit' },
  { taskType: 'phone-action', label: 'Phone Action' },
  { taskType: 'general-qa', label: 'General Q&A' },
];

const DEFAULT_ROUTE_ENGINE = 'pi';
const DEFAULT_ROUTE_MODEL = 'auto';

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? null;
  }
  const left = sorted[mid - 1] ?? 0;
  const right = sorted[mid] ?? 0;
  return (left + right) / 2;
}

function isVerifiedRun(run: RunLogEntry): boolean {
  return run.verificationTier === 'deterministic' || run.verificationTier === 'human';
}

/**
 * Transparent reference API token rates (USD per 1M tokens) used to estimate
 * `apiEquivalentUsd` for flat-rate subscription plans.
 */
export function estimateApiEquivalentUsd(run: RunLogEntry): number {
  const lowerModel = run.model.toLowerCase();
  let inputPer1M = 3.0;
  let cacheReadPer1M = 0.3;
  let outputPer1M = 15.0;

  if (lowerModel.includes('opus')) {
    inputPer1M = 15.0;
    cacheReadPer1M = 1.5;
    outputPer1M = 75.0;
  } else if (
    lowerModel.includes('haiku') ||
    lowerModel.includes('flash') ||
    lowerModel.includes('mini') ||
    lowerModel.includes('nano')
  ) {
    inputPer1M = 0.8;
    cacheReadPer1M = 0.08;
    outputPer1M = 4.0;
  }

  const usd =
    (run.tokensIn / 1_000_000) * inputPer1M +
    (run.tokensCacheRead / 1_000_000) * cacheReadPer1M +
    (run.tokensOut / 1_000_000) * outputPer1M;

  return Number(usd.toFixed(6));
}

const GOOGLE_ACP_SUB_KEYS = new Set([
  'acp:google-ai-pro',
  'acp:google-ai-ultra',
  'acp:agy',
  'acp:gemini',
]);

const OPENCODE_SUB_KEYS = new Set(['opencode-go', 'opencode-go-plus', 'acp:opencode']);

/**
 * Matches a stored subscription `engineKey` (e.g. `acp:claude-max`, `opencode-go`)
 * against the normalized runtime `runAgent` / `runModel` recorded in `runs.jsonl`.
 */
export function normalizeEngineKeyForSubscription(
  subEngineKey: string,
  runAgent: string,
  runModel: string,
): boolean {
  const sub = subEngineKey.trim().toLowerCase();
  const agent = runAgent.trim().toLowerCase();
  const model = runModel.trim().toLowerCase();

  if (!sub) {
    return false;
  }
  if (sub === agent) {
    return true;
  }
  if (sub === 'local' && (agent === 'local' || model.startsWith('local'))) {
    return true;
  }
  if ((sub === 'acp:claude' || sub.startsWith('acp:claude-')) && agent === 'acp:claude') {
    return true;
  }
  if ((sub === 'acp:codex' || sub.startsWith('acp:codex-')) && agent === 'acp:codex') {
    return true;
  }
  if (
    (GOOGLE_ACP_SUB_KEYS.has(sub) || sub.startsWith('acp:google-ai-')) &&
    (agent === 'acp:agy' || agent === 'acp:gemini')
  ) {
    return true;
  }
  if (
    OPENCODE_SUB_KEYS.has(sub) &&
    (agent === 'acp:opencode' || model.startsWith('opencode-go/'))
  ) {
    return true;
  }
  return false;
}

function matchesSubscriptionEngine(run: RunLogEntry, engineKey: string): boolean {
  return normalizeEngineKeyForSubscription(engineKey, run.agent, run.model);
}

/**
 * Computes `TaskRouteRule[]` for all standard task types (plus any user-customized task types)
 * by joining configured overrides with measured `runs` statistics.
 */
export function computeTaskRoutes(
  runs: readonly RunLogEntry[],
  overrides: readonly StoredTaskRoute[],
  subscriptions: readonly StoredSubscription[],
): TaskRouteRule[] {
  const overrideByTask = new Map<string, StoredTaskRoute>();
  for (const ov of overrides) {
    overrideByTask.set(ov.taskType, ov);
  }

  const seenTaskTypes = new Set<string>();
  const orderedTaskDefs: Array<{ readonly taskType: string; readonly label: string }> = [];
  for (const std of STANDARD_TASK_TYPES) {
    seenTaskTypes.add(std.taskType);
    orderedTaskDefs.push(std);
  }
  for (const ov of overrides) {
    if (!seenTaskTypes.has(ov.taskType)) {
      seenTaskTypes.add(ov.taskType);
      orderedTaskDefs.push({ taskType: ov.taskType, label: ov.taskType });
    }
  }

  return orderedTaskDefs.map(({ taskType, label }) => {
    const override = overrideByTask.get(taskType);
    const agentEngine = override?.agentEngine ?? DEFAULT_ROUTE_ENGINE;
    const model = override?.model ?? DEFAULT_ROUTE_MODEL;

    const matchingRuns = runs.filter((r) => r.taskType === taskType);
    const verified = matchingRuns.filter(isVerifiedRun);
    const verifiedPassed = verified.filter((r) => r.outcome === 'pass').length;
    const passRate =
      verified.length === 0 ? null : Number((verifiedPassed / verified.length).toFixed(4));

    const medDuration = median(matchingRuns.map((r) => r.durationMs));
    const medCost = median(matchingRuns.map((r) => r.costUsd));

    // Group runs by (agent, model) to recommend the best measured candidate.
    const candidates = new Map<
      string,
      {
        readonly agent: string;
        readonly model: string;
        verifiedCount: number;
        verifiedPass: number;
        costs: number[];
        durations: number[];
      }
    >();

    for (const run of matchingRuns) {
      const key = `${run.agent}\0${run.model}`;
      let bucket = candidates.get(key);
      if (!bucket) {
        bucket = {
          agent: run.agent,
          model: run.model,
          verifiedCount: 0,
          verifiedPass: 0,
          costs: [],
          durations: [],
        };
        candidates.set(key, bucket);
      }
      bucket.costs.push(run.costUsd);
      bucket.durations.push(run.durationMs);
      if (isVerifiedRun(run)) {
        bucket.verifiedCount += 1;
        if (run.outcome === 'pass') {
          bucket.verifiedPass += 1;
        }
      }
    }

    const verifiedCandidates = [...candidates.values()].filter((c) => c.verifiedCount > 0);
    verifiedCandidates.sort((a, b) => {
      const rateA = a.verifiedPass / a.verifiedCount;
      const rateB = b.verifiedPass / b.verifiedCount;
      if (rateB !== rateA) {
        return rateB - rateA;
      }
      const costA = median(a.costs) ?? Number.POSITIVE_INFINITY;
      const costB = median(b.costs) ?? Number.POSITIVE_INFINITY;
      if (costA !== costB) {
        return costA - costB;
      }
      const durA = median(a.durations) ?? Number.POSITIVE_INFINITY;
      const durB = median(b.durations) ?? Number.POSITIVE_INFINITY;
      return durA - durB;
    });

    const best = verifiedCandidates[0];
    return {
      taskType,
      label,
      agentEngine,
      model,
      runs: matchingRuns.length,
      verifiedRuns: verified.length,
      passRate,
      medianDurationMs: medDuration !== null ? Math.round(medDuration) : null,
      medianCostUsd: medCost !== null ? Number(medCost.toFixed(6)) : null,
      isSubscription: subscriptions.some((s) =>
        normalizeEngineKeyForSubscription(s.engineKey, agentEngine, model),
      ),
      ...(best ? { recommendedEngine: best.agent, recommendedModel: best.model } : {}),
    };
  });
}

/**
 * Computes subscription plan utilization, API-equivalent value, effective cost per run,
 * and value multiplier for the current UTC calendar month.
 */
export function computeSubscriptions(
  subscriptions: readonly StoredSubscription[],
  runs: readonly RunLogEntry[],
  now: Date = new Date(),
): SubscriptionPlanRecord[] {
  const currentMonthPrefix = now.toISOString().slice(0, 7);
  const monthRuns = runs.filter((r) => r.timestamp.startsWith(currentMonthPrefix));

  return subscriptions.map((sub) => {
    const matching = monthRuns.filter((r) => matchesSubscriptionEngine(r, sub.engineKey));
    const runsThisMonth = matching.length;
    let tokensThisMonth = 0;
    let apiEquivalentUsd = 0;

    for (const run of matching) {
      tokensThisMonth += run.tokensIn + run.tokensCacheRead + run.tokensOut;
      apiEquivalentUsd += estimateApiEquivalentUsd(run);
    }

    const effectiveCostPerRunUsd =
      runsThisMonth > 0 ? Number((sub.monthlyCostUsd / runsThisMonth).toFixed(6)) : null;

    const valueMultiplier =
      sub.monthlyCostUsd > 0 && runsThisMonth > 0
        ? Number((apiEquivalentUsd / sub.monthlyCostUsd).toFixed(4))
        : sub.monthlyCostUsd > 0
          ? 0
          : null;

    return {
      id: sub.id,
      engineKey: sub.engineKey,
      label: sub.label,
      monthlyCostUsd: sub.monthlyCostUsd,
      runsThisMonth,
      tokensThisMonth,
      apiEquivalentUsd: Number(apiEquivalentUsd.toFixed(6)),
      effectiveCostPerRunUsd,
      valueMultiplier,
    };
  });
}

function isRunInCostWindow(
  timestamp: string,
  window: CostRollupWindow,
  now: Date,
): boolean {
  if (window === 'all') {
    return true;
  }
  if (window === 'month') {
    const currentMonthPrefix = now.toISOString().slice(0, 7);
    return timestamp.startsWith(currentMonthPrefix);
  }
  const ts = Date.parse(timestamp);
  const nowMs = now.getTime();
  const cutoffMs = nowMs - 30 * 24 * 60 * 60 * 1000;
  return Number.isFinite(ts) && ts >= cutoffMs && ts <= nowMs + 60_000;
}

/**
 * Computes per-project cost rollups summing direct API spend plus proportionally amortized
 * subscription cost per run within `window` (`'month' | '30d' | 'all'`, defaulting to `'month'`).
 * Resolves missing `run.projectId` via `threads`.
 */
export function computeProjectCostRollup(
  projects: readonly ProjectRecord[],
  threads: readonly ThreadRecord[],
  runs: readonly RunLogEntry[],
  subscriptions: readonly StoredSubscription[],
  now: Date = new Date(),
  window: CostRollupWindow = 'month',
): ProjectCostRollup[] {
  const windowRuns = runs.filter((r) => isRunInCostWindow(r.timestamp, window, now));
  const threadProjectMap = new Map<string, string | null>();
  for (const thread of threads) {
    threadProjectMap.set(thread.id, thread.projectId);
  }

  const projectNames = new Map<string, string>();
  for (const project of projects) {
    projectNames.set(project.id, project.name);
  }

  // Compute per-run amortized subscription cost aligned with the selected window.
  const perRunSubCostByEngine = new Map<string, number>();
  const perMonthSubCostByEngine = new Map<string, number>();
  if (window === 'month') {
    const computedSubs = computeSubscriptions(subscriptions, runs, now);
    for (const sub of computedSubs) {
      if (sub.runsThisMonth > 0 && sub.effectiveCostPerRunUsd !== null) {
        perRunSubCostByEngine.set(sub.engineKey, sub.effectiveCostPerRunUsd);
      }
    }
  } else if (window === '30d') {
    for (const sub of subscriptions) {
      const count = windowRuns.filter((r) => matchesSubscriptionEngine(r, sub.engineKey)).length;
      if (count > 0) {
        perRunSubCostByEngine.set(
          sub.engineKey,
          Number((sub.monthlyCostUsd / count).toFixed(6)),
        );
      }
    }
  } else {
    const countsByMonthEngine = new Map<string, number>();
    for (const run of windowRuns) {
      const monthKey = /^\d{4}-\d{2}/.test(run.timestamp) ? run.timestamp.slice(0, 7) : 'unknown';
      for (const sub of subscriptions) {
        if (matchesSubscriptionEngine(run, sub.engineKey)) {
          const mapKey = `${monthKey}\0${sub.engineKey}`;
          countsByMonthEngine.set(mapKey, (countsByMonthEngine.get(mapKey) ?? 0) + 1);
          break;
        }
      }
    }
    for (const [mapKey, count] of countsByMonthEngine) {
      const sepIdx = mapKey.indexOf('\0');
      const engineKey = mapKey.slice(sepIdx + 1);
      const sub = subscriptions.find((s) => s.engineKey === engineKey);
      if (sub && count > 0) {
        perMonthSubCostByEngine.set(mapKey, Number((sub.monthlyCostUsd / count).toFixed(6)));
      }
    }
  }

  const buckets = new Map<
    string,
    {
      readonly projectId: string | null;
      readonly projectName: string;
      runs: number;
      verifiedCount: number;
      verifiedPass: number;
      directApiCostUsd: number;
      amortizedSubCostUsd: number;
    }
  >();

  for (const run of windowRuns) {
    const resolvedProjectId =
      run.projectId !== undefined && run.projectId !== null
        ? run.projectId
        : (threadProjectMap.get(run.threadId) ?? null);
    const key = resolvedProjectId ?? '__unassigned__';
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        projectId: resolvedProjectId,
        projectName: resolvedProjectId
          ? (projectNames.get(resolvedProjectId) ?? resolvedProjectId)
          : 'Unassigned',
        runs: 0,
        verifiedCount: 0,
        verifiedPass: 0,
        directApiCostUsd: 0,
        amortizedSubCostUsd: 0,
      };
      buckets.set(key, bucket);
    }

    bucket.runs += 1;
    bucket.directApiCostUsd += run.costUsd;

    const monthKey = /^\d{4}-\d{2}/.test(run.timestamp) ? run.timestamp.slice(0, 7) : 'unknown';
    for (const sub of subscriptions) {
      if (matchesSubscriptionEngine(run, sub.engineKey)) {
        const perRun =
          window === 'all'
            ? perMonthSubCostByEngine.get(`${monthKey}\0${sub.engineKey}`)
            : perRunSubCostByEngine.get(sub.engineKey);
        if (perRun !== undefined) {
          bucket.amortizedSubCostUsd += perRun;
        }
        break;
      }
    }

    if (isVerifiedRun(run)) {
      bucket.verifiedCount += 1;
      if (run.outcome === 'pass') {
        bucket.verifiedPass += 1;
      }
    }
  }

  const result: ProjectCostRollup[] = [...buckets.values()].map((b) => {
    const direct = Number(b.directApiCostUsd.toFixed(6));
    const amortized = Number(b.amortizedSubCostUsd.toFixed(6));
    return {
      projectId: b.projectId,
      projectName: b.projectName,
      runs: b.runs,
      verifiedPassRate:
        b.verifiedCount === 0 ? null : Number((b.verifiedPass / b.verifiedCount).toFixed(4)),
      directApiCostUsd: direct,
      amortizedSubCostUsd: amortized,
      totalEffectiveCostUsd: Number((direct + amortized).toFixed(6)),
    };
  });

  return result.sort((a, b) => b.totalEffectiveCostUsd - a.totalEffectiveCostUsd);
}

/**
 * Builds an anonymized benchmark export strictly adhering to spec §6.3.
 * Strips all prompts, code, file paths, userId, threadId, runId, verifiedBy, and lessonsApplied.
 */
export function buildAnonymizedExport(runs: readonly RunLogEntry[]): AnonymizedBenchmarkExport {
  return {
    schema: 'cake-benchmark-v1',
    exportedAt: new Date().toISOString(),
    entries: runs.map((run) => ({
      taskType: run.taskType,
      model: run.model,
      agent: run.agent,
      durationMs: run.durationMs,
      tokensIn: run.tokensIn,
      tokensCacheRead: run.tokensCacheRead,
      tokensOut: run.tokensOut,
      costUsd: run.costUsd,
      outcome: run.outcome,
      verificationTier: run.verificationTier,
    })),
  };
}
