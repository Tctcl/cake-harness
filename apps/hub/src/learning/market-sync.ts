import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CustomEndpointRecord,
  MarketFeedStatus,
  MarketModelRecord,
  MarketSnapshot,
  RunLogEntry,
  SubscriptionCategory,
} from '@cake/shared';
import {
  CATALOG_VERIFIED_AT,
  CURATED_SUBSCRIPTION_CATALOG,
  computeSubscriptionRecommendations,
  type ActiveSubscriptionInput,
} from './subscription-catalog.js';

export const DEFAULT_MARKET_TTL_MS = 24 * 60 * 60 * 1000;
const FEED_TIMEOUT_MS = 15_000;

export const MARKET_FEED_DEFS = [
  {
    sourceId: 'models.dev',
    label: 'models.dev',
    url: 'https://models.dev/api.json',
  },
  {
    sourceId: 'openrouter',
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/models',
  },
  {
    sourceId: 'aider-polyglot',
    label: 'Aider Polyglot',
    url: 'https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml',
  },
  {
    sourceId: 'swe-bench',
    label: 'SWE-bench Verified',
    url: 'https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/data/leaderboards.json',
  },
  {
    sourceId: 'ugi-leaderboard',
    label: 'UGI Leaderboard',
    url: 'https://huggingface.co/spaces/DontPlanToEnd/UGI-Leaderboard/raw/main/ugi-leaderboard-data.csv',
  },
  {
    sourceId: 'artificial-analysis',
    label: 'Artificial Analysis',
    url: 'https://artificialanalysis.ai/api/v2/language/models/free?page=1',
  },
] as const;

export interface MarketCacheState {
  readonly version: 1;
  readonly updatedAt: string | null;
  readonly feeds: readonly MarketFeedStatus[];
  readonly models: readonly MarketModelRecord[];
}

export interface MarketSyncServiceOptions {
  readonly dataDir: string;
  readonly fetchFn?: typeof fetch | undefined;
  readonly artificialAnalysisApiKey?: string | undefined;
  readonly ttlMs?: number | undefined;
}

export interface MarketSnapshotQuery {
  readonly runs: readonly RunLogEntry[];
  readonly activeSubscriptions: readonly ActiveSubscriptionInput[];
  readonly customEndpoints: readonly CustomEndpointRecord[];
  readonly requireZdrAdvisory?: boolean | undefined;
  readonly category?: SubscriptionCategory | undefined;
  readonly query?: string | undefined;
  readonly uncensoredOnly?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly now?: Date | undefined;
}

const BUSINESS_ZDR_PREFERRED_ORDER = new Map<string, number>([
  ['chutes-plus', 0],
  ['nanogpt-pro', 1],
  ['copilot-pro-plus', 2],
  ['claude-max', 3],
  ['mistral-vibe-pro', 4],
  ['deepinfra-zdr', 5],
  ['venice-pro-plus', 6],
  ['openrouter-free-unlock', 7],
  ['cerebras-payg', 8],
  ['featherless-payg', 9],
  ['claude-ultra', 10],
  ['groq-free', 11],
]);

interface ParsedModelEntry {
  readonly sourceId: string;
  readonly provider: string;
  readonly rawId: string;
  readonly name: string;
  readonly inputUsdPer1M: number | null;
  readonly outputUsdPer1M: number | null;
  readonly cacheReadUsdPer1M: number | null;
  readonly contextWindow: number | null;
  readonly maxOutput: number | null;
  readonly toolCalling: boolean;
  readonly reasoning: boolean;
  readonly vision: boolean;
  readonly aiderPassRate: number | null;
  readonly aiderCostUsd: number | null;
  readonly sweBenchVerified: number | null;
  readonly ugiScore: number | null;
  readonly willingness10: number | null;
  readonly tokensPerSec: number | null;
  readonly ttftSec: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumericValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundPrice(usdPer1M: number): number {
  return Number(usdPer1M.toFixed(4));
}

function roundMetric(value: number): number {
  return Number(value.toFixed(2));
}

/**
 * Normalizes a model identifier or display name into a comparison slug.
 */
export function normalizeModelSlug(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  const slashIdx = trimmed.lastIndexOf('/');
  const modelPart = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return modelPart
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeProviderSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function defaultFeedStatuses(): MarketFeedStatus[] {
  return MARKET_FEED_DEFS.map((def) => ({
    sourceId: def.sourceId,
    label: def.label,
    url: def.url,
    lastSyncedAt: null,
    itemCount: 0,
    status: 'never',
    error: null,
  }));
}

function unquoteYamlValue(raw: string): string {
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    trimmed = trimmed.slice(1, -1);
  } else {
    const commentIdx = trimmed.indexOf(' #');
    if (commentIdx >= 0) {
      trimmed = trimmed.slice(0, commentIdx).trim();
    }
  }
  return trimmed;
}

function parseModelsDevPayload(payload: unknown): ParsedModelEntry[] {
  if (!isRecord(payload)) {
    throw new Error('models.dev payload is not an object');
  }
  const entries: ParsedModelEntry[] = [];
  for (const [providerKey, providerVal] of Object.entries(payload)) {
    if (!isRecord(providerVal)) {
      continue;
    }
    const provider = asString(providerVal.id) || providerKey;
    const modelsMap = providerVal.models;
    if (!isRecord(modelsMap)) {
      continue;
    }
    for (const [modelKey, modelVal] of Object.entries(modelsMap)) {
      if (!isRecord(modelVal)) {
        continue;
      }
      const rawId = asString(modelVal.id) || modelKey;
      if (!rawId) {
        continue;
      }
      const cost = isRecord(modelVal.cost) ? modelVal.cost : undefined;
      const limit = isRecord(modelVal.limit) ? modelVal.limit : undefined;
      const modalities = isRecord(modelVal.modalities) ? modelVal.modalities : undefined;
      const inputModalities = Array.isArray(modalities?.input) ? modalities.input : [];
      const inputUsd = asNumericValue(cost?.input);
      const outputUsd = asNumericValue(cost?.output);
      const cacheUsd = asNumericValue(cost?.cache_read);

      entries.push({
        sourceId: 'models.dev',
        provider,
        rawId: rawId.includes('/') ? rawId : `${provider}/${rawId}`,
        name: asString(modelVal.name) || rawId,
        inputUsdPer1M: inputUsd !== null ? roundPrice(inputUsd) : null,
        outputUsdPer1M: outputUsd !== null ? roundPrice(outputUsd) : null,
        cacheReadUsdPer1M: cacheUsd !== null ? roundPrice(cacheUsd) : null,
        contextWindow: asNumericValue(limit?.context),
        maxOutput: asNumericValue(limit?.output),
        toolCalling: modelVal.tool_call === true || modelVal.tool_calling === true,
        reasoning: modelVal.reasoning === true,
        vision: modelVal.vision === true || inputModalities.includes('image'),
        aiderPassRate: null,
        aiderCostUsd: null,
        sweBenchVerified: null,
        ugiScore: null,
        willingness10: null,
        tokensPerSec: null,
        ttftSec: null,
      });
    }
  }
  return entries;
}

function parseOpenRouterPayload(payload: unknown): ParsedModelEntry[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new Error('OpenRouter payload missing data array');
  }
  const entries: ParsedModelEntry[] = [];
  for (const item of payload.data) {
    if (!isRecord(item)) {
      continue;
    }
    const rawId = asString(item.id);
    if (!rawId) {
      continue;
    }
    const slashIdx = rawId.indexOf('/');
    const provider = slashIdx > 0 ? rawId.slice(0, slashIdx) : 'openrouter';
    const pricing = isRecord(item.pricing) ? item.pricing : undefined;
    const promptPerTok = asNumericValue(pricing?.prompt);
    const completionPerTok = asNumericValue(pricing?.completion);
    const cachePerTok = asNumericValue(pricing?.input_cache_read);
    const topProvider = isRecord(item.top_provider) ? item.top_provider : undefined;
    const supported = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];
    const arch = isRecord(item.architecture) ? item.architecture : undefined;
    const inputModalities = Array.isArray(arch?.input_modalities) ? arch.input_modalities : [];
    const modalityStr = asString(arch?.modality);

    entries.push({
      sourceId: 'openrouter',
      provider,
      rawId,
      name: asString(item.name) || rawId,
      inputUsdPer1M:
        promptPerTok !== null && promptPerTok >= 0 ? roundPrice(promptPerTok * 1_000_000) : null,
      outputUsdPer1M:
        completionPerTok !== null && completionPerTok >= 0
          ? roundPrice(completionPerTok * 1_000_000)
          : null,
      cacheReadUsdPer1M:
        cachePerTok !== null && cachePerTok >= 0 ? roundPrice(cachePerTok * 1_000_000) : null,
      contextWindow: asNumericValue(item.context_length),
      maxOutput: asNumericValue(topProvider?.max_completion_tokens),
      toolCalling: supported.includes('tools'),
      reasoning: supported.includes('reasoning') || supported.includes('include_reasoning'),
      vision: inputModalities.includes('image') || modalityStr.includes('image'),
      aiderPassRate: null,
      aiderCostUsd: null,
      sweBenchVerified: null,
      ugiScore: null,
      willingness10: null,
      tokensPerSec: null,
      ttftSec: null,
    });
  }
  return entries;
}

function parseAiderPolyglotYaml(yamlText: string): ParsedModelEntry[] {
  const rows: Array<Record<string, string>> = [];
  let current: Record<string, string> | null = null;

  const lines = yamlText.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    if (trimmed.startsWith('- ')) {
      if (current) {
        rows.push(current);
      }
      current = {};
      const rest = trimmed.slice(2).trim();
      const colonIdx = rest.indexOf(':');
      if (colonIdx > 0) {
        const k = rest.slice(0, colonIdx).trim();
        const v = unquoteYamlValue(rest.slice(colonIdx + 1));
        current[k] = v;
      }
      continue;
    }
    if (current) {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx > 0) {
        const k = trimmed.slice(0, colonIdx).trim();
        const v = unquoteYamlValue(trimmed.slice(colonIdx + 1));
        current[k] = v;
      }
    }
  }
  if (current) {
    rows.push(current);
  }

  const entries: ParsedModelEntry[] = [];
  for (const row of rows) {
    const name = asString(row.model) || asString(row.dirname);
    if (!name) {
      continue;
    }
    const passRate = asNumericValue(row.pass_rate_2 ?? row.pass_rate);
    const totalCost = asNumericValue(row.total_cost);
    if (passRate === null && totalCost === null) {
      continue;
    }
    const slashIdx = name.indexOf('/');
    const provider = slashIdx > 0 ? name.slice(0, slashIdx) : 'aider';
    entries.push({
      sourceId: 'aider-polyglot',
      provider,
      rawId: name,
      name,
      inputUsdPer1M: null,
      outputUsdPer1M: null,
      cacheReadUsdPer1M: null,
      contextWindow: null,
      maxOutput: null,
      toolCalling: false,
      reasoning: false,
      vision: false,
      aiderPassRate: passRate !== null ? roundMetric(passRate) : null,
      aiderCostUsd: totalCost !== null ? roundMetric(totalCost) : null,
      sweBenchVerified: null,
      ugiScore: null,
      willingness10: null,
      tokensPerSec: null,
      ttftSec: null,
    });
  }
  return entries;
}

function parseSweBenchPayload(payload: unknown): ParsedModelEntry[] {
  let resultLists: Array<Array<Record<string, unknown>>> = [];

  if (Array.isArray(payload)) {
    resultLists.push(payload.filter(isRecord));
  } else if (isRecord(payload)) {
    if (Array.isArray(payload.leaderboards)) {
      const boards = payload.leaderboards.filter(isRecord);
      const verifiedBoards = boards.filter((b) =>
        asString(b.name).toLowerCase().includes('verified'),
      );
      const selected = verifiedBoards.length > 0 ? verifiedBoards : boards;
      resultLists = selected
        .map((b) => (Array.isArray(b.results) ? b.results.filter(isRecord) : []))
        .filter((list) => list.length > 0);
    } else if (Array.isArray(payload.results)) {
      resultLists.push(payload.results.filter(isRecord));
    } else if (Array.isArray(payload.verified)) {
      resultLists.push(payload.verified.filter(isRecord));
    } else {
      throw new Error('SWE-bench payload missing leaderboards/results');
    }
  } else {
    throw new Error('SWE-bench payload is invalid');
  }

  const bestByModel = new Map<string, { name: string; score: number }>();
  for (const list of resultLists) {
    for (const item of list) {
      const name = asString(item.name) || asString(item.model) || asString(item.id);
      const resolved = asNumericValue(item.resolved ?? item.score ?? item.pass_rate);
      if (!name || resolved === null) {
        continue;
      }
      const slug = normalizeModelSlug(name);
      if (!slug) {
        continue;
      }
      const existing = bestByModel.get(slug);
      if (!existing || resolved > existing.score) {
        bestByModel.set(slug, { name, score: resolved });
      }
    }
  }

  const entries: ParsedModelEntry[] = [];
  for (const [, item] of bestByModel) {
    entries.push({
      sourceId: 'swe-bench',
      provider: 'swe-bench',
      rawId: item.name,
      name: item.name,
      inputUsdPer1M: null,
      outputUsdPer1M: null,
      cacheReadUsdPer1M: null,
      contextWindow: null,
      maxOutput: null,
      toolCalling: false,
      reasoning: false,
      vision: false,
      aiderPassRate: null,
      aiderCostUsd: null,
      sweBenchVerified: roundMetric(item.score),
      ugiScore: null,
      willingness10: null,
      tokensPerSec: null,
      ttftSec: null,
    });
  }
  return entries;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';
    if (inQuotes) {
      if (ch === '"') {
        const next = text[i + 1];
        if (next === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function parseUgiCsv(csvText: string): ParsedModelEntry[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error('UGI CSV has no data rows');
  }
  const headers = (rows[0] ?? []).map((h) =>
    h
      .replace(/[^\x20-\x7E]/g, '')
      .trim()
      .toLowerCase(),
  );
  const modelIdx = headers.findIndex(
    (h) =>
      h === 'author/model_name' ||
      h === 'model' ||
      h === 'model_name' ||
      h.includes('model_name') ||
      h === 'name',
  );
  const ugiIdx = headers.findIndex(
    (h) =>
      h === 'ugi' ||
      h === 'ugi_score' ||
      h === 'ugi score' ||
      (h.startsWith('ugi') && !h.includes('non-w')),
  );
  const w10Idx = headers.findIndex(
    (h) =>
      h === 'w/10' ||
      h === 'willingness10' ||
      h === 'w10' ||
      h === 'willingness' ||
      (h.startsWith('w/10') && !h.includes('direct') && !h.includes('adherence')),
  );

  if (modelIdx < 0 || ugiIdx < 0) {
    throw new Error('UGI CSV missing required model or UGI header');
  }

  const entries: ParsedModelEntry[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r] ?? [];
    const rawName = (cells[modelIdx] ?? '').trim();
    if (!rawName) {
      continue;
    }
    const ugiScore = asNumericValue(cells[ugiIdx]);
    const w10 = w10Idx >= 0 ? asNumericValue(cells[w10Idx]) : null;
    if (ugiScore === null && w10 === null) {
      continue;
    }
    const slashIdx = rawName.indexOf('/');
    const provider = slashIdx > 0 ? rawName.slice(0, slashIdx) : 'ugi';
    entries.push({
      sourceId: 'ugi-leaderboard',
      provider,
      rawId: rawName,
      name: rawName,
      inputUsdPer1M: null,
      outputUsdPer1M: null,
      cacheReadUsdPer1M: null,
      contextWindow: null,
      maxOutput: null,
      toolCalling: false,
      reasoning: false,
      vision: false,
      aiderPassRate: null,
      aiderCostUsd: null,
      sweBenchVerified: null,
      ugiScore: ugiScore !== null ? roundMetric(ugiScore) : null,
      willingness10: w10 !== null ? roundMetric(w10) : null,
      tokensPerSec: null,
      ttftSec: null,
    });
  }
  return entries;
}

function parseArtificialAnalysisPayload(payload: unknown): ParsedModelEntry[] {
  const list = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.data)
      ? payload.data
      : null;
  if (!list) {
    throw new Error('Artificial Analysis payload missing data array');
  }
  const entries: ParsedModelEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) {
      continue;
    }
    const name = asString(item.name) || asString(item.slug);
    if (!name) {
      continue;
    }
    const creator = isRecord(item.model_creator) ? item.model_creator : undefined;
    const provider = asString(creator?.name) || 'artificial-analysis';
    const tps = asNumericValue(item.median_output_tokens_per_second);
    const ttft = asNumericValue(item.median_time_to_first_token_seconds);
    entries.push({
      sourceId: 'artificial-analysis',
      provider,
      rawId: asString(item.slug) || name,
      name,
      inputUsdPer1M: null,
      outputUsdPer1M: null,
      cacheReadUsdPer1M: null,
      contextWindow: null,
      maxOutput: null,
      toolCalling: false,
      reasoning: false,
      vision: false,
      aiderPassRate: null,
      aiderCostUsd: null,
      sweBenchVerified: null,
      ugiScore: null,
      willingness10: null,
      tokensPerSec: tps !== null ? roundMetric(tps) : null,
      ttftSec: ttft !== null ? Number(ttft.toFixed(3)) : null,
    });
  }
  return entries;
}

function addSource(sources: string[], sourceId: string): string[] {
  return sources.includes(sourceId) ? sources : [...sources, sourceId];
}

function mergeParsedEntries(
  pricingEntries: readonly ParsedModelEntry[],
  benchmarkEntries: readonly ParsedModelEntry[],
): MarketModelRecord[] {
  const byId = new Map<string, MarketModelRecord>();
  const slugIndex = new Map<string, string[]>();

  const indexSlug = (slug: string, recordId: string): void => {
    if (!slug) {
      return;
    }
    const list = slugIndex.get(slug);
    if (!list) {
      slugIndex.set(slug, [recordId]);
    } else if (!list.includes(recordId)) {
      list.push(recordId);
    }
  };

  for (const entry of pricingEntries) {
    const providerSlug = normalizeProviderSlug(entry.provider) || 'unknown';
    const modelSlug = normalizeModelSlug(entry.rawId) || normalizeModelSlug(entry.name);
    if (!modelSlug) {
      continue;
    }
    const canonicalId = `${providerSlug}/${modelSlug}`;
    const existing = byId.get(canonicalId);
    if (!existing) {
      byId.set(canonicalId, {
        id: canonicalId,
        provider: providerSlug,
        name: entry.name,
        inputUsdPer1M: entry.inputUsdPer1M,
        outputUsdPer1M: entry.outputUsdPer1M,
        cacheReadUsdPer1M: entry.cacheReadUsdPer1M,
        contextWindow: entry.contextWindow,
        maxOutput: entry.maxOutput,
        toolCalling: entry.toolCalling,
        reasoning: entry.reasoning,
        vision: entry.vision,
        aiderPassRate: entry.aiderPassRate,
        aiderCostUsd: entry.aiderCostUsd,
        sweBenchVerified: entry.sweBenchVerified,
        ugiScore: entry.ugiScore,
        willingness10: entry.willingness10,
        tokensPerSec: entry.tokensPerSec,
        ttftSec: entry.ttftSec,
        sources: [entry.sourceId],
      });
      indexSlug(modelSlug, canonicalId);
      indexSlug(normalizeModelSlug(entry.name), canonicalId);
    } else {
      byId.set(canonicalId, {
        ...existing,
        name: existing.name || entry.name,
        inputUsdPer1M: existing.inputUsdPer1M ?? entry.inputUsdPer1M,
        outputUsdPer1M: existing.outputUsdPer1M ?? entry.outputUsdPer1M,
        cacheReadUsdPer1M: existing.cacheReadUsdPer1M ?? entry.cacheReadUsdPer1M,
        contextWindow: existing.contextWindow ?? entry.contextWindow,
        maxOutput: existing.maxOutput ?? entry.maxOutput,
        toolCalling: existing.toolCalling || entry.toolCalling,
        reasoning: existing.reasoning || entry.reasoning,
        vision: existing.vision || entry.vision,
        aiderPassRate: existing.aiderPassRate ?? entry.aiderPassRate,
        aiderCostUsd: existing.aiderCostUsd ?? entry.aiderCostUsd,
        sweBenchVerified: existing.sweBenchVerified ?? entry.sweBenchVerified,
        ugiScore: existing.ugiScore ?? entry.ugiScore,
        willingness10: existing.willingness10 ?? entry.willingness10,
        tokensPerSec: existing.tokensPerSec ?? entry.tokensPerSec,
        ttftSec: existing.ttftSec ?? entry.ttftSec,
        sources: addSource(existing.sources, entry.sourceId),
      });
    }
  }

  for (const bench of benchmarkEntries) {
    const slugA = normalizeModelSlug(bench.rawId);
    const slugB = normalizeModelSlug(bench.name);
    const matchedIds = new Set<string>([
      ...(slugA ? (slugIndex.get(slugA) ?? []) : []),
      ...(slugB ? (slugIndex.get(slugB) ?? []) : []),
    ]);

    if (matchedIds.size === 0) {
      const modelSlug = slugA || slugB;
      if (!modelSlug) {
        continue;
      }
      const providerSlug = normalizeProviderSlug(bench.provider) || bench.sourceId;
      const canonicalId = `${providerSlug}/${modelSlug}`;
      const existing = byId.get(canonicalId);
      if (!existing) {
        byId.set(canonicalId, {
          id: canonicalId,
          provider: providerSlug,
          name: bench.name,
          inputUsdPer1M: null,
          outputUsdPer1M: null,
          cacheReadUsdPer1M: null,
          contextWindow: null,
          maxOutput: null,
          toolCalling: false,
          reasoning: false,
          vision: false,
          aiderPassRate: bench.aiderPassRate,
          aiderCostUsd: bench.aiderCostUsd,
          sweBenchVerified: bench.sweBenchVerified,
          ugiScore: bench.ugiScore,
          willingness10: bench.willingness10,
          tokensPerSec: bench.tokensPerSec,
          ttftSec: bench.ttftSec,
          sources: [bench.sourceId],
        });
        indexSlug(modelSlug, canonicalId);
      } else {
        matchedIds.add(canonicalId);
      }
    }

    for (const targetId of matchedIds) {
      const existing = byId.get(targetId);
      if (!existing) {
        continue;
      }
      byId.set(targetId, {
        ...existing,
        aiderPassRate:
          bench.aiderPassRate !== null
            ? Math.max(existing.aiderPassRate ?? -Infinity, bench.aiderPassRate)
            : existing.aiderPassRate,
        aiderCostUsd: existing.aiderCostUsd ?? bench.aiderCostUsd,
        sweBenchVerified:
          bench.sweBenchVerified !== null
            ? Math.max(existing.sweBenchVerified ?? -Infinity, bench.sweBenchVerified)
            : existing.sweBenchVerified,
        ugiScore:
          bench.ugiScore !== null
            ? Math.max(existing.ugiScore ?? -Infinity, bench.ugiScore)
            : existing.ugiScore,
        willingness10:
          bench.willingness10 !== null
            ? Math.max(existing.willingness10 ?? -Infinity, bench.willingness10)
            : existing.willingness10,
        tokensPerSec:
          bench.tokensPerSec !== null
            ? Math.max(existing.tokensPerSec ?? -Infinity, bench.tokensPerSec)
            : existing.tokensPerSec,
        ttftSec: existing.ttftSec ?? bench.ttftSec,
        sources: addSource(existing.sources, bench.sourceId),
      });
    }
  }

  return [...byId.values()];
}

function preserveEntriesFromPriorModels(
  sourceId: string,
  priorModels: readonly MarketModelRecord[],
): ParsedModelEntry[] {
  const preserved: ParsedModelEntry[] = [];
  for (const m of priorModels) {
    if (!m.sources.includes(sourceId)) {
      continue;
    }
    preserved.push({
      sourceId,
      provider: m.provider,
      rawId: m.id,
      name: m.name,
      inputUsdPer1M:
        sourceId === 'models.dev' || sourceId === 'openrouter' ? m.inputUsdPer1M : null,
      outputUsdPer1M:
        sourceId === 'models.dev' || sourceId === 'openrouter' ? m.outputUsdPer1M : null,
      cacheReadUsdPer1M:
        sourceId === 'models.dev' || sourceId === 'openrouter' ? m.cacheReadUsdPer1M : null,
      contextWindow:
        sourceId === 'models.dev' || sourceId === 'openrouter' ? m.contextWindow : null,
      maxOutput: sourceId === 'models.dev' || sourceId === 'openrouter' ? m.maxOutput : null,
      toolCalling:
        sourceId === 'models.dev' || sourceId === 'openrouter' ? m.toolCalling : false,
      reasoning: sourceId === 'models.dev' || sourceId === 'openrouter' ? m.reasoning : false,
      vision: sourceId === 'models.dev' || sourceId === 'openrouter' ? m.vision : false,
      aiderPassRate: sourceId === 'aider-polyglot' ? m.aiderPassRate : null,
      aiderCostUsd: sourceId === 'aider-polyglot' ? m.aiderCostUsd : null,
      sweBenchVerified: sourceId === 'swe-bench' ? m.sweBenchVerified : null,
      ugiScore: sourceId === 'ugi-leaderboard' ? m.ugiScore : null,
      willingness10: sourceId === 'ugi-leaderboard' ? m.willingness10 : null,
      tokensPerSec: sourceId === 'artificial-analysis' ? m.tokensPerSec : null,
      ttftSec: sourceId === 'artificial-analysis' ? m.ttftSec : null,
    });
  }
  return preserved;
}

function modelRankScore(model: MarketModelRecord): number {
  const hasBench =
    model.sweBenchVerified !== null ||
    model.aiderPassRate !== null ||
    model.ugiScore !== null ||
    model.tokensPerSec !== null;
  const hasPricing = model.inputUsdPer1M !== null || model.outputUsdPer1M !== null;

  let tier = 0;
  if (hasBench && hasPricing) {
    tier = 3000;
  } else if (hasBench) {
    tier = 2000;
  } else if (hasPricing) {
    tier = 1000;
  }

  const benchMetric =
    (model.sweBenchVerified ?? 0) * 3 +
    (model.aiderPassRate ?? 0) * 2 +
    (model.ugiScore ?? 0) +
    (model.tokensPerSec !== null ? Math.min(model.tokensPerSec / 100, 30) : 0);

  return tier + benchMetric + model.sources.length * 5;
}

/**
 * Zero-maintenance Market Intelligence service that syncs open pricing & benchmark feeds
 * into `market-cache.json` and joins them with curated subscription intelligence.
 */
export class MarketSyncService {
  readonly #dataDir: string;
  readonly #cachePath: string;
  readonly #fetchFn: typeof fetch;
  readonly #defaultAaApiKey: string | undefined;
  readonly #ttlMs: number;
  #cache: MarketCacheState | undefined;
  #inFlightRefresh: Promise<MarketCacheState> | undefined;

  constructor(options: MarketSyncServiceOptions) {
    this.#dataDir = options.dataDir;
    this.#cachePath = path.join(options.dataDir, 'market-cache.json');
    this.#fetchFn = options.fetchFn ?? globalThis.fetch;
    this.#defaultAaApiKey = options.artificialAnalysisApiKey;
    this.#ttlMs = options.ttlMs ?? DEFAULT_MARKET_TTL_MS;
  }

  #ensureLoaded(): MarketCacheState {
    if (this.#cache) {
      return this.#cache;
    }
    try {
      const raw = fsSync.readFileSync(this.#cachePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (isRecord(parsed) && Array.isArray(parsed.feeds) && Array.isArray(parsed.models)) {
        const feedById = new Map<string, MarketFeedStatus>();
        for (const f of parsed.feeds) {
          if (isRecord(f) && typeof f.sourceId === 'string') {
            const def = MARKET_FEED_DEFS.find((d) => d.sourceId === f.sourceId);
            if (!def) {
              continue;
            }
            const status =
              f.status === 'fresh' ||
              f.status === 'stale' ||
              f.status === 'error' ||
              f.status === 'never'
                ? f.status
                : 'never';
            feedById.set(def.sourceId, {
              sourceId: def.sourceId,
              label: def.label,
              url: def.url,
              lastSyncedAt: typeof f.lastSyncedAt === 'string' ? f.lastSyncedAt : null,
              itemCount: typeof f.itemCount === 'number' ? f.itemCount : 0,
              status,
              error: typeof f.error === 'string' ? f.error : null,
            });
          }
        }
        const feeds = MARKET_FEED_DEFS.map(
          (def) =>
            feedById.get(def.sourceId) ?? {
              sourceId: def.sourceId,
              label: def.label,
              url: def.url,
              lastSyncedAt: null,
              itemCount: 0,
              status: 'never' as const,
              error: null,
            },
        );
        this.#cache = {
          version: 1,
          updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
          feeds,
          models: parsed.models as MarketModelRecord[],
        };
        return this.#cache;
      }
    } catch {
      // Missing or corrupt cache falls back cleanly to empty state.
    }

    this.#cache = {
      version: 1,
      updatedAt: null,
      feeds: defaultFeedStatuses(),
      models: [],
    };
    return this.#cache;
  }

  async #fetchText(url: string, headers?: Record<string, string>): Promise<string> {
    const response = await this.#fetchFn(url, {
      method: 'GET',
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      ...(headers ? { headers } : {}),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    }
    return response.text();
  }

  async #fetchJson(url: string, headers?: Record<string, string>): Promise<unknown> {
    const text = await this.#fetchText(url, headers);
    return JSON.parse(text) as unknown;
  }

  async refresh(options?: { readonly artificialAnalysisApiKey?: string | undefined }): Promise<MarketCacheState> {
    if (this.#inFlightRefresh) {
      return this.#inFlightRefresh;
    }

    const promise = this.#performRefresh(options).finally(() => {
      if (this.#inFlightRefresh === promise) {
        this.#inFlightRefresh = undefined;
      }
    });
    this.#inFlightRefresh = promise;
    return promise;
  }

  async #performRefresh(
    options?: { readonly artificialAnalysisApiKey?: string | undefined },
  ): Promise<MarketCacheState> {
    const prior = this.#ensureLoaded();
    const priorFeedById = new Map(prior.feeds.map((f) => [f.sourceId, f]));
    const aaKey = (options?.artificialAnalysisApiKey ?? this.#defaultAaApiKey ?? '').trim();
    const nowIso = new Date().toISOString();

    type FeedTask = {
      readonly sourceId: string;
      readonly kind: 'pricing' | 'benchmark';
      run(): Promise<ParsedModelEntry[]>;
    };

    const tasks: FeedTask[] = [
      {
        sourceId: 'models.dev',
        kind: 'pricing',
        run: async () => parseModelsDevPayload(await this.#fetchJson(MARKET_FEED_DEFS[0].url)),
      },
      {
        sourceId: 'openrouter',
        kind: 'pricing',
        run: async () => parseOpenRouterPayload(await this.#fetchJson(MARKET_FEED_DEFS[1].url)),
      },
      {
        sourceId: 'aider-polyglot',
        kind: 'benchmark',
        run: async () => parseAiderPolyglotYaml(await this.#fetchText(MARKET_FEED_DEFS[2].url)),
      },
      {
        sourceId: 'swe-bench',
        kind: 'benchmark',
        run: async () => parseSweBenchPayload(await this.#fetchJson(MARKET_FEED_DEFS[3].url)),
      },
      {
        sourceId: 'ugi-leaderboard',
        kind: 'benchmark',
        run: async () => parseUgiCsv(await this.#fetchText(MARKET_FEED_DEFS[4].url)),
      },
    ];

    if (aaKey.length > 0) {
      tasks.push({
        sourceId: 'artificial-analysis',
        kind: 'benchmark',
        run: async () =>
          parseArtificialAnalysisPayload(
            await this.#fetchJson(MARKET_FEED_DEFS[5].url, { 'x-api-key': aaKey }),
          ),
      });
    }

    const settled = await Promise.allSettled(tasks.map((t) => t.run()));

    const pricingEntries: ParsedModelEntry[] = [];
    const benchmarkEntries: ParsedModelEntry[] = [];
    const nextFeedById = new Map<string, MarketFeedStatus>();

    for (let i = 0; i < tasks.length; i += 1) {
      const task = tasks[i]!;
      const outcome = settled[i]!;
      const def = MARKET_FEED_DEFS.find((d) => d.sourceId === task.sourceId)!;
      const prevStatus = priorFeedById.get(task.sourceId);

      if (outcome.status === 'fulfilled') {
        const entries = outcome.value;
        if (task.kind === 'pricing') {
          pricingEntries.push(...entries);
        } else {
          benchmarkEntries.push(...entries);
        }
        nextFeedById.set(task.sourceId, {
          sourceId: def.sourceId,
          label: def.label,
          url: def.url,
          lastSyncedAt: nowIso,
          itemCount: entries.length,
          status: 'fresh',
          error: null,
        });
      } else {
        const message =
          outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        const preserved = preserveEntriesFromPriorModels(task.sourceId, prior.models);
        if (task.kind === 'pricing') {
          pricingEntries.push(...preserved);
        } else {
          benchmarkEntries.push(...preserved);
        }
        nextFeedById.set(task.sourceId, {
          sourceId: def.sourceId,
          label: def.label,
          url: def.url,
          lastSyncedAt: prevStatus?.lastSyncedAt ?? null,
          itemCount: prevStatus?.itemCount ?? 0,
          status: 'error',
          error: message,
        });
      }
    }

    // Preserve artificial-analysis status & items if no key was supplied this round
    if (aaKey.length === 0) {
      const aaDef = MARKET_FEED_DEFS[5];
      const prevAa = priorFeedById.get(aaDef.sourceId);
      if (prevAa) {
        nextFeedById.set(aaDef.sourceId, prevAa);
      }
      benchmarkEntries.push(...preserveEntriesFromPriorModels(aaDef.sourceId, prior.models));
    }

    const mergedModels = mergeParsedEntries(pricingEntries, benchmarkEntries);
    const feeds = MARKET_FEED_DEFS.map(
      (def) =>
        nextFeedById.get(def.sourceId) ?? {
          sourceId: def.sourceId,
          label: def.label,
          url: def.url,
          lastSyncedAt: null,
          itemCount: 0,
          status: 'never' as const,
          error: null,
        },
    );

    const nextState: MarketCacheState = {
      version: 1,
      updatedAt: nowIso,
      feeds,
      models: mergedModels,
    };

    await fs.mkdir(this.#dataDir, { recursive: true });
    const tmpPath = `${this.#cachePath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmpPath, JSON.stringify(nextState, null, 2), 'utf8');
    await fs.rename(tmpPath, this.#cachePath);

    this.#cache = nextState;
    return nextState;
  }

  getSnapshot(input: MarketSnapshotQuery): MarketSnapshot {
    const state = this.#ensureLoaded();
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const q = input.query?.trim().toLowerCase() ?? '';
    const uncensoredOnly = input.uncensoredOnly === true;
    const limit = Math.max(1, Math.min(input.limit ?? 40, 200));

    const feeds: MarketFeedStatus[] = state.feeds.map((feed) => {
      if (feed.status === 'error') {
        return feed;
      }
      if (!feed.lastSyncedAt) {
        return { ...feed, status: 'never' };
      }
      const syncedMs = Date.parse(feed.lastSyncedAt);
      if (!Number.isFinite(syncedMs) || nowMs - syncedMs > this.#ttlMs) {
        return { ...feed, status: 'stale' };
      }
      return { ...feed, status: 'fresh' };
    });

    const filteredSubscriptions = CURATED_SUBSCRIPTION_CATALOG.filter((plan) => {
      if (input.category && plan.category !== input.category) {
        return false;
      }
      if (uncensoredOnly && !plan.uncensoredFriendly) {
        return false;
      }
      if (q) {
        const haystack = [
          plan.id,
          plan.provider,
          plan.planName,
          plan.modelsSummary,
          plan.quotaSummary,
          plan.bestRole,
          plan.tosNote,
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });

    const subscriptions =
      input.requireZdrAdvisory === true
        ? [...filteredSubscriptions].sort((a, b) => {
            const rankA = BUSINESS_ZDR_PREFERRED_ORDER.get(a.id) ?? 100;
            const rankB = BUSINESS_ZDR_PREFERRED_ORDER.get(b.id) ?? 100;
            return rankA - rankB;
          })
        : filteredSubscriptions;

    const filteredModels = state.models.filter((model) => {
      if (uncensoredOnly) {
        if (model.willingness10 === null || model.willingness10 < 7) {
          return false;
        }
      }
      if (q) {
        const haystack = `${model.id} ${model.provider} ${model.name} ${model.sources.join(' ')}`.toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });

    const topModels = [...filteredModels]
      .sort((a, b) => {
        const diff = modelRankScore(b) - modelRankScore(a);
        if (diff !== 0) {
          return diff;
        }
        const costA = a.inputUsdPer1M ?? Number.POSITIVE_INFINITY;
        const costB = b.inputUsdPer1M ?? Number.POSITIVE_INFINITY;
        if (costA !== costB) {
          return costA - costB;
        }
        return a.id.localeCompare(b.id);
      })
      .slice(0, limit);

    const recommendations = computeSubscriptionRecommendations({
      runs: input.runs,
      activeSubscriptions: input.activeSubscriptions,
      customEndpoints: input.customEndpoints,
      requireZdrAdvisory: input.requireZdrAdvisory,
      now,
    });

    return {
      catalogVerifiedAt: CATALOG_VERIFIED_AT,
      feeds,
      subscriptions,
      recommendations,
      topModels,
      totalModelsIndexed: state.models.length,
    };
  }
}
