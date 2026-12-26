import crypto from 'node:crypto';
import type {
  AgentMode,
  ArtifactKind,
  CustomEndpointRecord,
  NocaActionRequest,
  PermissionMode,
  PlanStep,
  ProjectPriority,
  RunLogEntry,
  RunOutcome,
  SkillSummary,
  ThreadEvent,
  VerificationTier,
} from '@cake/shared';
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context';
import {
  createProvider,
  type Api,
  type AssistantMessage,
  type ImageContent,
  type Model,
  type Models,
  type MutableModels,
  type TextContent,
} from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { fauxProvider, type FauxProviderHandle, type FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  LiveDoc,
  ProviderDoc,
  type Conversation,
  type ConversationId,
  type ConversationWatch,
  type EntryId,
  type RunEnd,
  type RunEndApi,
  type Submission,
  type ToolExecutionResult,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import type { FileListEntry } from '@earendil-works/pi-durable/env';
import { StoreStorage } from '@earendil-works/pi-durable/storage/store';
import type { RemoteExecutionEnv } from '@earendil-works/pi-env';
import type { HubStore } from '../db/store.js';
import { StoreConflictError, StoreNotFoundError } from '../db/store.js';
import type { EventStreamHub } from '../events/stream.js';
import {
  CAKE_SELF_IDENTITY,
  getBuiltinSelfSkill,
  listBuiltinSelfSkillSummaries,
} from '../knowledge/self-guides.js';
import { KnowledgePathError, LESSON_CONTEXT_TOKEN_LIMIT, composeSkillMenu, type KnowledgeTree } from '../knowledge/tree.js';
import { classifyTaskType, computeTaskRoutes } from '../learning/analytics.js';
import { MARKET_FEED_DEFS, type MarketSyncService } from '../learning/market-sync.js';
import {
  CATALOG_VERIFIED_AT,
  CURATED_SUBSCRIPTION_CATALOG,
  computeSubscriptionRecommendations,
} from '../learning/subscription-catalog.js';
import { callRemoteMcpTool, listRemoteMcpTools } from '../mcp/remote-client.js';
import type { WebPushService } from '../push/web-push.js';
import type { ApprovalGate } from '../security/approval-gate.js';
import { decryptSecret } from '../security/crypto.js';
import {
  canonicalJson,
  effectiveGrants,
  type CustomToolPolicy,
  type GrantAxis,
} from '../security/permissions.js';
import type { WorkerGateway } from '../workers/gateway.js';
import { DoomLoopBreaker } from './context-guard.js';
import type { RunsLogger } from './runs-log.js';
import {
  DEFAULT_SUBAGENT_MAX_TREE_SPAWNS,
  HARD_MAX_SUBAGENT_DEPTH,
} from './subagents.js';

export const MOCK_PROVIDER_ID = 'cake-mock';
export const MOCK_MODEL_ID = 'mock-1';
export const MOCK_REVIEW_MODEL_ID = 'mock-reviewer';

const NO_ENV_AUTH_CONTEXT = {
  env: async () => undefined,
  fileExists: async () => false,
};

const DEFAULT_PROVIDER_MODELS: Record<string, string> = {
  anthropic: 'claude-sonnet-5-6',
  openai: 'gpt-5.4',
  google: 'gemini-3.6-flash',
  deepseek: 'deepseek-flash',
  'opencode-go': 'deepseek-v4.1-flash',
  openrouter: '~anthropic/claude-sonnet-latest',
};

const AUTO_PROVIDER_PRIORITY = [
  'opencode-go',
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'deepseek',
] as const;

const VERIFY_EXECUTION_TOOLS = new Set([
  'cake_run_shell',
  'cake_noca_action',
  'cake_mcp_call_tool',
]);

function isVerifyPrompt(text: string): boolean {
  const trimmed = text.trim();
  return /^\/(?:verify|cake-qa-verify)\b/i.test(trimmed) || text.includes('/cake-qa-verify');
}

function isTransientRateLimitOrOverloadError(errorMessage: string | undefined): boolean {
  if (!errorMessage) {
    return false;
  }
  return /(?:\b429\b|\b529\b|rate[-_\s]?limit|too many requests|overloaded|resource_exhausted|quota exceeded)/i.test(
    errorMessage,
  );
}

export interface PiEngineOptions {
  readonly store: HubStore;
  readonly runsLogger: RunsLogger;
  readonly eventHub: EventStreamHub;
  readonly workerGateway: WorkerGateway;
  readonly approvalGate: ApprovalGate;
  readonly webPush?: WebPushService | undefined;
  readonly knowledgeTree?: KnowledgeTree | undefined;
  readonly marketSync?: MarketSyncService | undefined;
  readonly masterKey: Buffer;
  readonly enableMockModel?: boolean | undefined;
  readonly mockTokensPerSecond?: number | undefined;
  readonly webFetchFn?: typeof fetch | undefined;
  readonly mcpFetchFn?: typeof fetch | undefined;
  readonly requireZdrAdvisory?: boolean | undefined;
}

export interface ImageAttachmentInput {
  readonly name: string;
  readonly mimeType: string;
  readonly dataBase64: string;
}

interface PendingSteerEntry {
  readonly text: string;
  readonly authorName?: string | undefined;
  readonly userEvent: ThreadEvent;
  readonly submission: Submission;
}

interface QueuedFollowUpEntry {
  readonly text: string;
  readonly authorName?: string | undefined;
  readonly userEvent: ThreadEvent;
}

interface ActivePiTurnState {
  readonly runId: string;
  readonly rootRunId: string;
  readonly userId: string;
  readonly threadId: string;
  readonly title: string;
  readonly projectId: string | null;
  readonly parentRunId: string | null;
  readonly depth: number;
  readonly taskType: string;
  readonly lessonsApplied: string[];
  readonly piConvId: ConversationId;
  readonly provider: string;
  readonly internalProvider: string;
  readonly modelId: string;
  readonly customEndpointEncryptedKey?: string | undefined;
  readonly customEndpointIsLocal?: boolean | undefined;
  readonly mode: AgentMode;
  readonly permissionMode: PermissionMode;
  readonly isGuest: boolean;
  readonly isVerifyTurn: boolean;
  readonly failoverAttempted: boolean;
  readonly promptText: string;
  readonly environment: string;
  readonly startedAtMs: number;
  readonly assistantMessageId: string;
  readonly abortController: AbortController;
  readonly doomLoopBreaker: DoomLoopBreaker;
  readonly pendingSteers: PendingSteerEntry[];
  readonly queuedFollowUps: QueuedFollowUpEntry[];
  streamedTextLen: number;
  lastStreamMsgTimestamp: number | undefined;
  emittedEntryIds: Set<number>;
  watch: ConversationWatch | undefined;
  abortReason: 'paused' | 'cancelled' | null;
  planProposed: boolean;
  settled: boolean;
  providerSessionId: string | undefined;
  resolveSettled: () => void;
  readonly settledPromise: Promise<void>;
}

export interface ResolvedModelRef {
  readonly provider: string;
  readonly modelId: string;
  readonly customEndpoint?: CustomEndpointRecord | undefined;
  readonly customModel?: Model<'openai-completions'> | undefined;
}

function buildCustomOpenAiModel(
  endpoint: CustomEndpointRecord,
  modelId: string,
  providerOverride?: string,
): Model<'openai-completions'> {
  return {
    id: modelId,
    name: `${endpoint.name} (${modelId})`,
    api: 'openai-completions',
    provider: providerOverride ?? endpoint.providerId,
    baseUrl: endpoint.baseUrl,
    input: ['text', 'image'],
    reasoning: false,
    contextWindow: 128_000,
    maxTokens: 4096,
    cost: endpoint.isLocal
      ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

interface EngineToolBundle {
  readonly proposePlan: ToolRegistration;
  readonly emitArtifact: ToolRegistration;
  readonly readFile: ToolRegistration;
  readonly writeFile: ToolRegistration;
  readonly editFile: ToolRegistration;
  readonly listFiles: ToolRegistration;
  readonly searchFiles: ToolRegistration;
  readonly runShell: ToolRegistration;
  readonly readSkill: ToolRegistration;
  readonly inspectSelf: ToolRegistration;
  readonly spawnSubagent: ToolRegistration;
  readonly upsertProject: ToolRegistration;
  readonly writeKnowledge: ToolRegistration;
  readonly proposeLesson: ToolRegistration;
  readonly webFetch: ToolRegistration;
  readonly nocaObserve: ToolRegistration;
  readonly nocaAction: ToolRegistration;
  readonly mcpListTools: ToolRegistration;
  readonly mcpCallTool: ToolRegistration;
}

const MODE_RANK: Readonly<Record<AgentMode, number>> = {
  ask: 0,
  plan: 1,
  build: 2,
};

const DEFAULT_LIST_FILES_CAP = 200;
const MAX_LIST_FILES_CAP = 500;
const DEFAULT_SEARCH_MATCHES_CAP = 100;
const MAX_SEARCH_MATCHES_CAP = 500;
const MAX_SEARCH_LINE_CHARS = 240;
const DEFAULT_WEB_FETCH_CHARS = 12_000;
const MAX_WEB_FETCH_CHARS = 32_000;
const WEB_FETCH_TIMEOUT_MS = 10_000;
const MAX_WEB_FETCH_REDIRECTS = 5;

function isPrivateOrBlockedIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
    return true;
  }
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  return false;
}

function validateWebFetchUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid URL: '${rawUrl}'.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL protocol '${parsed.protocol}': only http: and https: are allowed.`);
  }

  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!host) {
    throw new Error('URL must include a hostname.');
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    throw new Error(`Blocked SSRF target hostname '${host}'.`);
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (isPrivateOrBlockedIpv4Octets(a, b, c, d)) {
      throw new Error(`Blocked private/loopback/link-local IPv4 address '${host}'.`);
    }
  }

  if (host.includes(':')) {
    if (
      host === '::' ||
      host === '::1' ||
      host === '0:0:0:0:0:0:0:0' ||
      host === '0:0:0:0:0:0:0:1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      /^fe[89ab]/.test(host)
    ) {
      throw new Error(`Blocked loopback/ULA/link-local IPv6 address '${host}'.`);
    }
    const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (mappedDotted) {
      const a = Number(mappedDotted[1]);
      const b = Number(mappedDotted[2]);
      const c = Number(mappedDotted[3]);
      const d = Number(mappedDotted[4]);
      if (isPrivateOrBlockedIpv4Octets(a, b, c, d)) {
        throw new Error(`Blocked mapped private IPv4 address '${host}'.`);
      }
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1]!, 16);
      const lo = Number.parseInt(mappedHex[2]!, 16);
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      const c = (lo >> 8) & 0xff;
      const d = lo & 0xff;
      if (isPrivateOrBlockedIpv4Octets(a, b, c, d)) {
        throw new Error(`Blocked mapped private IPv4 address '${host}'.`);
      }
    }
  }

  return parsed;
}

function stripHtmlToText(raw: string): string {
  const withoutScripts = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
  const withNewlines = withoutScripts.replace(
    /<\/?(?:p|div|section|article|header|footer|aside|li|tr|h[1-6]|br|hr|blockquote|pre)[^>]*>/gi,
    '\n',
  );
  const withoutTags = withNewlines.replace(/<[^>]+>/g, ' ');
  const decoded = withoutTags
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
  return decoded
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  for (;;) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      return count;
    }
    count += 1;
    pos = idx + needle.length;
  }
}

async function listFilesWithFallback(
  env: RemoteExecutionEnv,
  targetDir: string,
  maxEntries: number,
  ctx: Context,
): Promise<{ entries: FileListEntry[]; truncated: boolean }> {
  const listRes = await env.listFiles(
    targetDir,
    { maxEntries, exclude: ['node_modules', '.git'] },
    ctx,
  );
  if (listRes.ok) {
    return listRes.value;
  }
  if (listRes.error.code !== 'not_supported') {
    throw new Error(listRes.error.message);
  }

  // Fallback walk using listDir when daemon doesn't support listFiles.
  const collected: FileListEntry[] = [];
  let truncated = false;
  const walk = async (absDir: string, relPrefix: string): Promise<void> => {
    if (collected.length >= maxEntries) {
      truncated = true;
      return;
    }
    const dirRes = await env.listDir(absDir, ctx);
    if (!dirRes.ok) {
      if (relPrefix === '') {
        throw new Error(dirRes.error.message);
      }
      return;
    }
    const sorted = [...dirRes.value].sort((a, b) => a.name.localeCompare(b.name));
    for (const item of sorted) {
      if (item.name === '.git' || item.name === 'node_modules') {
        continue;
      }
      if (collected.length >= maxEntries) {
        truncated = true;
        return;
      }
      const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name;
      collected.push({ path: relPath, kind: item.kind });
      if (item.kind === 'directory') {
        await walk(item.path, relPath);
      }
    }
  };
  await walk(targetDir, '');
  return { entries: collected, truncated };
}

function mergeSkillSummaries(
  userSkills: readonly SkillSummary[],
  builtinSkills: readonly SkillSummary[],
): SkillSummary[] {
  const userNames = new Set(userSkills.map((s) => s.name));
  return [...userSkills, ...builtinSkills.filter((s) => !userNames.has(s.name))];
}

function isAbsoluteRemotePath(targetPath: string): boolean {
  return targetPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(targetPath);
}

async function resolveRemotePath(
  env: RemoteExecutionEnv,
  rawPath: string,
  context: Context,
): Promise<string> {
  if (isAbsoluteRemotePath(rawPath)) {
    return rawPath;
  }
  const joined = await env.joinPath([env.cwd, rawPath], context);
  if (!joined.ok) {
    throw new Error(joined.error.message);
  }
  return joined.value;
}

export interface StartTurnResult {
  readonly runId: string;
  readonly userEvent: ThreadEvent;
  readonly failedImmediately: boolean;
}

function extractTextFromAssistant(message: AssistantMessage): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === 'text') {
      parts.push(block.text);
    }
  }
  return parts.join('');
}

function extractThinkingFromAssistant(message: AssistantMessage): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === 'thinking') {
      parts.push(block.thinking);
    }
  }
  return parts.join('\n').trim();
}

function preferredProvidersForModelId(modelId: string): string[] {
  const lower = modelId.toLowerCase();
  if (lower.startsWith('mock')) {
    return [MOCK_PROVIDER_ID];
  }
  if (lower.startsWith('deepseek-v4.1-flash')) {
    return ['opencode-go'];
  }
  if (lower === 'deepseek-flash' || lower === 'deepseek-v4-pro') {
    return ['deepseek', 'opencode-go'];
  }
  if (lower.startsWith('deepseek-')) {
    return ['opencode-go', 'deepseek'];
  }
  if (lower.startsWith('claude')) {
    return ['anthropic', 'openrouter'];
  }
  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4')
  ) {
    return ['openai', 'openrouter'];
  }
  if (lower.startsWith('gemini')) {
    return ['google', 'openrouter'];
  }
  return ['anthropic'];
}

function resolveProviderFromModels(modelId: string, baseModels: MutableModels): string {
  const preferred = preferredProvidersForModelId(modelId);
  if (preferred[0] === MOCK_PROVIDER_ID) {
    return MOCK_PROVIDER_ID;
  }

  const candidates = [
    ...preferred,
    ...AUTO_PROVIDER_PRIORITY,
    ...baseModels.getProviders().map((p) => p.id),
  ];
  const seen = new Set<string>();
  for (const providerId of candidates) {
    if (seen.has(providerId)) {
      continue;
    }
    seen.add(providerId);
    if (baseModels.getModel(providerId, modelId)) {
      return providerId;
    }
  }
  return preferred[0] ?? 'anthropic';
}

function modeInstructions(mode: AgentMode): string {
  switch (mode) {
    case 'ask':
      return 'You are in Ask mode (read-only Q&A). Answer clearly and concisely without modifying files or running commands.';
    case 'plan':
      return 'You are in Plan mode (read-only exploration). Propose ordered steps, target files, checks, and open questions before building.';
    case 'build':
      return 'You are in Build mode. Work methodically, verify changes deterministically, and report exact observed outcomes.';
  }
}

/**
 * Wraps `pi-durable` Harness over the shared `ChordStore` (`owner = 'pi'`) with strict
 * per-user encrypted API key isolation, View-Not-Gate SSE streaming, and `runs.jsonl` logging.
 */
export class PiEngine {
  readonly #store: HubStore;
  readonly #runsLogger: RunsLogger;
  readonly #eventHub: EventStreamHub;
  readonly #workerGateway: WorkerGateway;
  readonly #approvalGate: ApprovalGate;
  readonly #webPush: WebPushService | undefined;
  readonly #knowledgeTree: KnowledgeTree | undefined;
  readonly #marketSync: MarketSyncService | undefined;
  readonly #masterKey: Buffer;
  readonly #enableMockModel: boolean;
  readonly #webFetchFn: typeof fetch;
  readonly #mcpFetchFn: typeof fetch;
  readonly #requireZdrAdvisory: boolean;
  readonly #storage: StoreStorage;
  readonly #harness: Harness;
  readonly #baseModels: MutableModels;
  readonly #faux: FauxProviderHandle | undefined;
  readonly #tools: EngineToolBundle;

  // Per-conversation active turn state keyed by pi ConversationId.
  readonly #activeTurnsByConv = new Map<ConversationId, ActivePiTurnState>();
  // Short-lived decrypted API key cache keyed by `${providerSessionId}:${provider}`, cleared on run end.
  readonly #sessionKeyCache = new Map<string, string>();
  // Serializes startTurn per thread to avoid duplicate concurrent runs on the same thread.
  readonly #startingThreads = new Set<string>();
  // Tracks total child subagents spawned per rootRunId to enforce tree spawn limits.
  readonly #subagentTreeSpawns = new Map<string, number>();

  private constructor(
    options: PiEngineOptions,
    storage: StoreStorage,
    harness: Harness,
    baseModels: MutableModels,
    faux: FauxProviderHandle | undefined,
    tools: EngineToolBundle,
  ) {
    this.#store = options.store;
    this.#runsLogger = options.runsLogger;
    this.#eventHub = options.eventHub;
    this.#workerGateway = options.workerGateway;
    this.#approvalGate = options.approvalGate;
    this.#webPush = options.webPush;
    this.#knowledgeTree = options.knowledgeTree;
    this.#marketSync = options.marketSync;
    this.#masterKey = options.masterKey;
    this.#enableMockModel = options.enableMockModel === true;
    this.#webFetchFn = options.webFetchFn ?? globalThis.fetch;
    this.#mcpFetchFn = options.mcpFetchFn ?? options.webFetchFn ?? globalThis.fetch;
    this.#requireZdrAdvisory = options.requireZdrAdvisory === true;
    this.#storage = storage;
    this.#harness = harness;
    this.#baseModels = baseModels;
    this.#faux = faux;
    this.#tools = tools;
  }

  static async open(
    options: PiEngineOptions,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<PiEngine> {
    const storage = await StoreStorage.open(options.store.chord, 'pi', context);
    const baseModels = builtinModels({ authContext: NO_ENV_AUTH_CONTEXT });

    let faux: FauxProviderHandle | undefined;
    if (options.enableMockModel) {
      faux = fauxProvider({
        provider: MOCK_PROVIDER_ID,
        api: 'faux',
        tokensPerSecond: options.mockTokensPerSecond ?? 2000,
        models: [
          {
            id: MOCK_MODEL_ID,
            name: 'Cake Mock Model',
            reasoning: true,
            contextWindow: 128_000,
            maxTokens: 4096,
            cost: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.5 },
          },
          {
            id: MOCK_REVIEW_MODEL_ID,
            name: 'Cake Mock Reviewer',
            reasoning: true,
            contextWindow: 128_000,
            maxTokens: 4096,
            cost: { input: 0.5, output: 1.5, cacheRead: 0.05, cacheWrite: 0.5 },
          },
        ],
      });
      baseModels.setProvider(faux.provider);
    }

    let engineRef: PiEngine | undefined;

    const scopedModels: Models = {
      getProviders: () => baseModels.getProviders(),
      getProvider: (id) => baseModels.getProvider(id),
      getModels: (provider) => baseModels.getModels(provider),
      getModel: (provider, id) => baseModels.getModel(provider, id),
      getModelsOfType: (type, provider) => baseModels.getModelsOfType(type, provider),
      getModelOfType: (type, provider, id) => baseModels.getModelOfType(type, provider, id),
      getAllModels: (provider) => baseModels.getAllModels(provider),
      refresh: (opts) => baseModels.refresh(opts),
      checkAuth: (providerId, opts) => baseModels.checkAuth(providerId, opts),
      getAvailable: (providerId, opts) => baseModels.getAvailable(providerId, opts),
      getAvailableOfType: (type, providerId, opts) =>
        baseModels.getAvailableOfType(type, providerId, opts),
      getAllAvailable: (providerId, opts) => baseModels.getAllAvailable(providerId, opts),
      getAuth: (arg: string | Parameters<Models['getAuth']>[0], overrides) =>
        typeof arg === 'string'
          ? baseModels.getAuth(arg, overrides)
          : baseModels.getAuth(arg, overrides),
      login: () => {
        throw new Error('Interactive provider login is not supported on Hub.');
      },
      logout: () => {
        throw new Error('Interactive provider logout is not supported on Hub.');
      },
      stream: (model, ctx, opts) => {
        const injected = engineRef ? engineRef.#injectKeyOption(model, opts) : opts;
        return baseModels.stream(model, ctx, injected);
      },
      complete: (model, ctx, opts) => {
        const injected = engineRef ? engineRef.#injectKeyOption(model, opts) : opts;
        return baseModels.complete(model, ctx, injected);
      },
      streamSimple: (model, ctx, opts) => {
        const injected = engineRef ? engineRef.#injectKeyOption(model, opts) : opts;
        return baseModels.streamSimple(model, ctx, injected);
      },
      completeSimple: (model, ctx, opts) => {
        const injected = engineRef ? engineRef.#injectKeyOption(model, opts) : opts;
        return baseModels.completeSimple(model, ctx, injected);
      },
      streamDeferred: (model, handle, opts) => baseModels.streamDeferred(model, handle, opts),
      fetchDeferred: (model, handle, opts) => baseModels.fetchDeferred(model, handle, opts),
      cancelDeferred: (model, handle, opts) => baseModels.cancelDeferred(model, handle, opts),
      generateImages: (model, ctx, opts) => baseModels.generateImages(model, ctx, opts),
      classify: (model, ctx, opts) => baseModels.classify(model, ctx, opts),
    };

    const proposePlanTool = defineTool({
      name: 'cake_propose_plan',
      description:
        'Propose a structured implementation plan in Plan mode for user approval before switching to Build mode.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                detail: { type: 'string' },
              },
              required: ['title'],
              additionalProperties: false,
            },
          },
          targetFiles: { type: 'array', items: { type: 'string' } },
          checks: { type: 'array', items: { type: 'string' } },
          openQuestions: { type: 'array', items: { type: 'string' } },
        },
        required: ['summary', 'steps'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          summary: string;
          steps: PlanStep[];
          targetFiles?: string[];
          checks?: string[];
          openQuestions?: string[];
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeProposePlan(api.conversationId, api.callId, args);
      },
    });

    const readFileTool = defineTool({
      name: 'cake_read_file',
      description: 'Read a text file from the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          offset: { type: 'number' },
          limit: { type: 'number' },
        },
        required: ['path'],
        additionalProperties: true,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { path: string; offset?: number; limit?: number };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_read_file',
            requiredGrant: 'read',
            workerPermissionKey: 'read',
            args,
            run: async (env) => {
              const target = await resolveRemotePath(env, args.path, ctx);
              const readRes = await env.readTextFile(target, ctx);
              if (!readRes.ok) {
                return { text: readRes.error.message, isError: true };
              }
              let content = readRes.value;
              if (args.offset !== undefined || args.limit !== undefined) {
                const lines = content.split('\n');
                const startIdx = Math.max(0, Math.trunc((args.offset ?? 1) - 1));
                const endIdx =
                  args.limit !== undefined ? startIdx + Math.max(0, Math.trunc(args.limit)) : undefined;
                content = lines.slice(startIdx, endIdx).join('\n');
              }
              return { text: content };
            },
          },
          ctx,
        );
      },
    });

    const writeFileTool = defineTool({
      name: 'cake_write_file',
      description: 'Write a file inside the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'content'],
        additionalProperties: true,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { path: string; content: string };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_write_file',
            requiredGrant: 'write',
            workerPermissionKey: 'write',
            args,
            run: async (env) => {
              const target = await resolveRemotePath(env, args.path, ctx);
              const writeRes = await env.writeFile(target, args.content, ctx);
              if (!writeRes.ok) {
                return { text: writeRes.error.message, isError: true };
              }
              return { text: `Successfully wrote ${args.path}` };
            },
          },
          ctx,
        );
      },
    });

    const runShellTool = defineTool({
      name: 'cake_run_shell',
      description: 'Execute a shell command in the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          timeout: { type: 'number' },
        },
        required: ['command'],
        additionalProperties: true,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { command: string; timeout?: number };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_run_shell',
            requiredGrant: 'execute',
            workerPermissionKey: 'shell',
            args,
            run: async (env, state) => {
              let output = '';
              let pendingChunk = '';
              let lastFlushMs = 0;
              let flushTimer: ReturnType<typeof setTimeout> | undefined;

              const flushDelta = (): void => {
                if (flushTimer !== undefined) {
                  clearTimeout(flushTimer);
                  flushTimer = undefined;
                }
                if (!pendingChunk || !engineRef) {
                  return;
                }
                const chunk = pendingChunk;
                pendingChunk = '';
                lastFlushMs = Date.now();
                engineRef.#eventHub.broadcastThreadEvent(state.userId, {
                  seq: 0,
                  threadId: state.threadId,
                  timestamp: new Date().toISOString(),
                  type: 'tool_output_delta',
                  payload: {
                    runId: state.runId,
                    toolCallId: api.callId,
                    chunk,
                  },
                });
              };

              try {
                const execRes = await env.exec(
                  args.command,
                  {
                    cwd: env.cwd,
                    ...(args.timeout !== undefined ? { timeout: args.timeout } : {}),
                    onOutput: (chunk) => {
                      output += chunk;
                      pendingChunk += chunk;
                      const now = Date.now();
                      if (
                        Buffer.byteLength(pendingChunk, 'utf8') >= 512 ||
                        now - lastFlushMs >= 150
                      ) {
                        flushDelta();
                      } else if (flushTimer === undefined) {
                        flushTimer = setTimeout(
                          flushDelta,
                          Math.max(10, 150 - (now - lastFlushMs)),
                        );
                        flushTimer.unref?.();
                      }
                    },
                  },
                  ctx,
                );
                if (!execRes.ok) {
                  return { text: execRes.error.message, isError: true };
                }
                const exitCode = execRes.value.exitCode;
                const combined = output.trim()
                  ? `${output.trim()}\n[exitCode=${exitCode}]`
                  : `[exitCode=${exitCode}]`;
                return { text: combined, isError: exitCode !== 0 };
              } finally {
                flushDelta();
              }
            },
          },
          ctx,
        );
      },
    });

    const emitArtifactTool = defineTool({
      name: 'cake_emit_artifact',
      description:
        'Emit an interactive Artifact (HTML, SVG, Markdown, Mermaid, or SEP-1865 MCP App) onto the thread.',
      parameters: {
        type: 'object',
        properties: {
          artifactId: { type: 'string' },
          title: { type: 'string' },
          kind: {
            type: 'string',
            enum: ['html', 'svg', 'markdown', 'mermaid', 'mcp-app'],
          },
          content: { type: 'string' },
          mimeType: { type: 'string' },
          sourceLabel: { type: 'string' },
          mcpAppUri: { type: 'string' },
        },
        required: ['title', 'kind', 'content'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          artifactId?: string;
          title: string;
          kind: ArtifactKind;
          content: string;
          mimeType?: string;
          sourceLabel?: string;
          mcpAppUri?: string;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeEmitArtifact(api.conversationId, api.callId, args);
      },
    });

    const readSkillTool = defineTool({
      name: 'cake_read_skill',
      description:
        'Load the full SKILL.md instructions for a named skill from the user knowledge tree, built-in Cake guides, or attached workspace.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { name: string };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeReadSkill(api.conversationId, api.callId, args, ctx);
      },
    });

    const inspectSelfTool = defineTool({
      name: 'cake_inspect_self',
      description:
        'Inspect live Cake Hub state for the current user across overview, workers, models, learning, or market.',
      parameters: {
        type: 'object',
        properties: {
          section: {
            type: 'string',
            enum: ['overview', 'workers', 'models', 'learning', 'market'],
          },
        },
        required: ['section'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          section: 'overview' | 'workers' | 'models' | 'learning' | 'market';
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeInspectSelf(api.conversationId, api.callId, args);
      },
    });

    const listFilesTool = defineTool({
      name: 'cake_list_files',
      description: 'List files and directories in the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          maxEntries: { type: 'number' },
        },
        additionalProperties: false,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { path?: string; maxEntries?: number };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_list_files',
            requiredGrant: 'read',
            workerPermissionKey: 'read',
            args,
            run: async (env) => {
              const targetDir = args.path
                ? await resolveRemotePath(env, args.path, ctx)
                : env.cwd;
              const maxEntries = Math.max(
                1,
                Math.min(
                  MAX_LIST_FILES_CAP,
                  Math.trunc(args.maxEntries ?? DEFAULT_LIST_FILES_CAP),
                ),
              );
              const listing = await listFilesWithFallback(env, targetDir, maxEntries, ctx);
              if (listing.entries.length === 0) {
                return { text: '(empty directory)' };
              }
              const shown = listing.entries.slice(0, maxEntries);
              const lines = shown.map((entry) =>
                entry.kind === 'directory' ? `${entry.path}/` : entry.path,
              );
              if (listing.truncated || listing.entries.length > maxEntries) {
                lines.push(`[truncated at ${shown.length} entries]`);
              }
              return { text: lines.join('\n') };
            },
          },
          ctx,
        );
      },
    });

    const searchFilesTool = defineTool({
      name: 'cake_search_files',
      description: 'Search text contents across files in the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          path: { type: 'string' },
          maxMatches: { type: 'number' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as { query: string; path?: string; maxMatches?: number };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_search_files',
            requiredGrant: 'read',
            workerPermissionKey: 'read',
            args,
            run: async (env) => {
              const query = typeof args.query === 'string' ? args.query : '';
              if (!query) {
                return { text: 'query must be non-empty.', isError: true };
              }
              const lowerQuery = query.toLowerCase();
              const maxMatches = Math.max(
                1,
                Math.min(
                  MAX_SEARCH_MATCHES_CAP,
                  Math.trunc(args.maxMatches ?? DEFAULT_SEARCH_MATCHES_CAP),
                ),
              );
              const targetPath = args.path
                ? await resolveRemotePath(env, args.path, ctx)
                : env.cwd;

              const matches: string[] = [];
              let capped = false;
              const scanFile = async (absPath: string, displayPath: string): Promise<void> => {
                if (matches.length >= maxMatches) {
                  capped = true;
                  return;
                }
                const readRes = await env.readTextFile(absPath, ctx);
                if (!readRes.ok || readRes.value.includes('\0')) {
                  return;
                }
                const lines = readRes.value.split(/\r?\n/);
                for (let idx = 0; idx < lines.length; idx += 1) {
                  const line = lines[idx] ?? '';
                  if (line.toLowerCase().includes(lowerQuery)) {
                    matches.push(
                      `${displayPath}:${idx + 1}: ${line.slice(0, MAX_SEARCH_LINE_CHARS)}`,
                    );
                    if (matches.length >= maxMatches) {
                      capped = true;
                      return;
                    }
                  }
                }
              };

              const infoRes = await env.fileInfo(targetPath, ctx);
              if (infoRes.ok && infoRes.value.kind === 'file') {
                await scanFile(targetPath, args.path ?? infoRes.value.name);
              } else {
                const listing = await listFilesWithFallback(env, targetPath, 2_000, ctx);
                for (const entry of listing.entries) {
                  if (entry.kind !== 'file') {
                    continue;
                  }
                  const joined = await env.joinPath([targetPath, entry.path], ctx);
                  if (!joined.ok) {
                    continue;
                  }
                  await scanFile(joined.value, entry.path);
                  if (capped) {
                    break;
                  }
                }
              }

              if (matches.length === 0) {
                return { text: `No matches found for '${query}'.` };
              }
              if (capped) {
                matches.push(`[capped at ${maxMatches} matches]`);
              }
              return { text: matches.join('\n') };
            },
          },
          ctx,
        );
      },
    });

    const editFileTool = defineTool({
      name: 'cake_edit_file',
      description:
        'Perform an exact string replacement in a file inside the attached worker workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          target: { type: 'string' },
          replacement: { type: 'string' },
          replaceAll: { type: 'boolean' },
        },
        required: ['path', 'target', 'replacement'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api, ctx) => {
        const args = rawArgs as {
          path: string;
          target: string;
          replacement: string;
          replaceAll?: boolean;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWorkerTool(
          {
            conversationId: api.conversationId,
            callId: api.callId,
            toolName: 'cake_edit_file',
            requiredGrant: 'write',
            workerPermissionKey: 'write',
            args,
            run: async (env) => {
              if (!args.target) {
                return { text: 'target must be non-empty.', isError: true };
              }
              const targetPath = await resolveRemotePath(env, args.path, ctx);
              const readRes = await env.readTextFile(targetPath, ctx);
              if (!readRes.ok) {
                return { text: readRes.error.message, isError: true };
              }
              const content = readRes.value;
              const occurrences = countOccurrences(content, args.target);
              if (occurrences === 0) {
                return { text: `Target string not found in ${args.path}.`, isError: true };
              }
              if (occurrences > 1 && args.replaceAll !== true) {
                return {
                  text: `Ambiguous edit: target string matched ${occurrences} times in ${args.path}. Provide more context or set replaceAll=true.`,
                  isError: true,
                };
              }
              const nextContent =
                args.replaceAll === true
                  ? content.split(args.target).join(args.replacement)
                  : content.replace(args.target, () => args.replacement);
              const writeRes = await env.writeFile(targetPath, nextContent, ctx);
              if (!writeRes.ok) {
                return { text: writeRes.error.message, isError: true };
              }
              const replacedCount = args.replaceAll === true ? occurrences : 1;
              return {
                text: `Edited ${args.path} (${replacedCount} replacement${replacedCount === 1 ? '' : 's'}).`,
              };
            },
          },
          ctx,
        );
      },
    });

    const spawnSubagentTool = defineTool({
      name: 'cake_spawn_subagent',
      description:
        'Spawn a child thread and run a bounded subagent turn (monotonically capped to parent mode ceiling and max depth 3).',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          prompt: { type: 'string' },
          mode: { type: 'string', enum: ['ask', 'plan', 'build'] },
          model: { type: 'string' },
          taskType: { type: 'string' },
          waitForResult: { type: 'boolean' },
        },
        required: ['title', 'prompt'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          title: string;
          prompt: string;
          mode?: AgentMode;
          model?: string;
          taskType?: string;
          waitForResult?: boolean;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeSpawnSubagent(api.conversationId, api.callId, args);
      },
    });

    const upsertProjectTool = defineTool({
      name: 'cake_upsert_project',
      description:
        'Create or update a Hub project by slug (including workspacePath, priority, commitments, and status).',
      parameters: {
        type: 'object',
        properties: {
          slug: { type: 'string' },
          name: { type: 'string' },
          status: { type: 'string', enum: ['active', 'parked', 'archived'] },
          priority: { type: 'string', enum: ['p0', 'p1', 'p2', 'p3', 'archive', 'delete'] },
          workspacePath: { type: ['string', 'null'] },
          goal: { type: 'string' },
          inScopeNow: { type: 'string' },
          notNow: { type: 'string' },
          commitments: { type: 'string' },
        },
        required: ['slug', 'name'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          slug: string;
          name: string;
          status?: 'active' | 'parked' | 'archived';
          priority?: ProjectPriority;
          workspacePath?: string | null;
          goal?: string;
          inScopeNow?: string;
          notNow?: string;
          commitments?: string;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeUpsertProject(api.conversationId, api.callId, args);
      },
    });

    const writeKnowledgeTool = defineTool({
      name: 'cake_write_knowledge',
      description:
        'Write a scoped Markdown knowledge file in the user knowledge tree (e.g. project/<slug>/scope.md, me/commitments.md).',
      parameters: {
        type: 'object',
        properties: {
          relativePath: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['relativePath', 'content'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as { relativePath: string; content: string };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWriteKnowledge(api.conversationId, api.callId, args);
      },
    });

    const proposeLessonTool = defineTool({
      name: 'cake_propose_lesson',
      description:
        'Propose a candidate scoped Markdown lesson (me, global, domain/<name>, project/<slug>, app/<name>) for A/B testing and evidence-gated promotion.',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string' },
          slug: { type: 'string' },
          title: { type: 'string' },
          rule: { type: 'string' },
          rationale: { type: 'string' },
        },
        required: ['scope', 'title', 'rule'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          scope: string;
          slug?: string;
          title: string;
          rule: string;
          rationale?: string;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeProposeLesson(api.conversationId, api.callId, args);
      },
    });

    const webFetchTool = defineTool({
      name: 'cake_web_fetch',
      description:
        'Fetch an external http/https web page safely with SSRF protection, HTML stripping, and untrusted-data framing.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          maxChars: { type: 'number' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as { url: string; maxChars?: number };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeWebFetch(api.conversationId, api.callId, args);
      },
    });

    const nocaObserveTool = defineTool({
      name: 'cake_noca_observe',
      description:
        'Capture a structured NOCA observation (browser DOM or desktop UIA tree) with state_id from the attached worker.',
      parameters: {
        type: 'object',
        properties: {
          lane: { type: 'string', enum: ['browser', 'desktop'] },
          url: { type: 'string' },
        },
        required: ['lane'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as { lane: 'browser' | 'desktop'; url?: string };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeNocaObserve(api.conversationId, api.callId, args);
      },
    });

    const nocaActionTool = defineTool({
      name: 'cake_noca_action',
      description:
        'Execute an observation-bound NOCA browser or desktop action on the attached worker.',
      parameters: {
        type: 'object',
        properties: {
          lane: { type: 'string', enum: ['browser', 'desktop'] },
          stateId: { type: 'string' },
          action: {
            type: 'string',
            enum: ['navigate', 'click', 'type', 'key', 'focus', 'observe'],
          },
          targetIndex: { type: 'number' },
          selector: { type: 'string' },
          url: { type: 'string' },
          text: { type: 'string' },
          key: { type: 'string' },
          opId: { type: 'string' },
        },
        required: ['lane', 'stateId', 'action'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as NocaActionRequest;
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeNocaAction(api.conversationId, api.callId, args);
      },
    });

    const mcpListToolsTool = defineTool({
      name: 'cake_mcp_list_tools',
      description: 'List available MCP server tools (Hub remote HTTP MCP servers and attached worker local MCP servers).',
      parameters: {
        type: 'object',
        properties: {
          serverId: { type: 'string' },
        },
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as { serverId?: string };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeMcpListTools(api.conversationId, api.callId, args);
      },
    });

    const mcpCallTool = defineTool({
      name: 'cake_mcp_call_tool',
      description: 'Invoke a tool on an enabled Hub remote HTTP MCP server or an attached worker local MCP server.',
      parameters: {
        type: 'object',
        properties: {
          serverId: { type: 'string' },
          toolName: { type: 'string' },
          args: { type: 'object' },
          opId: { type: 'string' },
        },
        required: ['serverId', 'toolName'],
        additionalProperties: false,
      },
      execute: async (rawArgs, api) => {
        const args = rawArgs as {
          serverId: string;
          toolName: string;
          args?: Record<string, unknown>;
          opId?: string;
        };
        if (!engineRef) {
          return { output: [{ type: 'text', text: 'Engine not initialized.' }], isError: true };
        }
        return engineRef.#executeMcpCallTool(api.conversationId, api.callId, args);
      },
    });

    const tools: EngineToolBundle = {
      proposePlan: proposePlanTool,
      emitArtifact: emitArtifactTool,
      readFile: readFileTool,
      writeFile: writeFileTool,
      editFile: editFileTool,
      listFiles: listFilesTool,
      searchFiles: searchFilesTool,
      runShell: runShellTool,
      readSkill: readSkillTool,
      inspectSelf: inspectSelfTool,
      spawnSubagent: spawnSubagentTool,
      upsertProject: upsertProjectTool,
      writeKnowledge: writeKnowledgeTool,
      proposeLesson: proposeLessonTool,
      webFetch: webFetchTool,
      nocaObserve: nocaObserveTool,
      nocaAction: nocaActionTool,
      mcpListTools: mcpListToolsTool,
      mcpCallTool: mcpCallTool,
    };

    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: 'cake-hub',
        tools: [
          proposePlanTool,
          emitArtifactTool,
          readFileTool,
          writeFileTool,
          editFileTool,
          listFilesTool,
          searchFilesTool,
          runShellTool,
          readSkillTool,
          inspectSelfTool,
          spawnSubagentTool,
          upsertProjectTool,
          writeKnowledgeTool,
          proposeLessonTool,
          webFetchTool,
          nocaObserveTool,
          nocaActionTool,
          mcpListToolsTool,
          mcpCallTool,
        ],
        hooks: [
          hook(GenerationTask, {
            beforeRequest: async (_req, api, ctx) => {
              if (engineRef) {
                await engineRef.#prepareRequestCredentials(api.conversationId, ctx, (doc, id) =>
                  api.snapshot(doc, id, ctx),
                );
              }
              return undefined;
            },
            onRunEnd: async (end, api, ctx) => {
              if (engineRef) {
                await engineRef.#handleRunEnd(end, api, ctx);
              }
            },
          }),
        ],
      }),
    );

    const harness = await Harness.open(
      storage,
      {
        models: () => scopedModels,
        registry,
        settings: {
          progress: {
            partialIntervalMs: 30,
            persistWithinMs: 200,
          },
          afterFailedRun: 'withdraw',
          retry: options.enableMockModel
            ? {
                enabled: false,
                maxRetries: 0,
              }
            : {
                enabled: true,
                maxRetries: 3,
              },
        },
        onReport: (report) => {
          if (report.kind === 'storage_failed') {
            console.error('[cake-hub] pi-durable storage failed:', report.error);
          }
        },
      },
      context,
    );

    const engine = new PiEngine(options, storage, harness, baseModels, faux, tools);
    engineRef = engine;
    return engine;
  }

  get enableMockModel(): boolean {
    return this.#enableMockModel;
  }

  setMockResponses(responses: FauxResponseStep[]): void {
    if (!this.#faux) {
      throw new Error('Mock model is not enabled on this PiEngine instance.');
    }
    this.#faux.setResponses(responses);
  }

  async close(context: Context = BACKGROUND_CONTEXT): Promise<void> {
    for (const state of this.#activeTurnsByConv.values()) {
      await state.watch?.stop().catch(() => undefined);
    }
    this.#activeTurnsByConv.clear();
    this.#sessionKeyCache.clear();
    await this.#harness.close(context);
    await this.#storage.close(context);
  }

  /**
   * Resolves a user-supplied model string (`auto`, `provider/modelId`, or `modelId`)
   * into `{ provider, modelId }`, checking configured API keys and user custom endpoints.
   */
  async resolveModelRef(
    userId: string,
    rawModel: string,
    taskType?: string,
  ): Promise<ResolvedModelRef> {
    const resolved = await this.#resolveModelRefInternal(userId, rawModel, taskType);
    return {
      provider: resolved.provider,
      modelId: resolved.modelId,
      ...(resolved.customEndpoint !== undefined ? { customEndpoint: resolved.customEndpoint } : {}),
      ...(resolved.customModel !== undefined ? { customModel: resolved.customModel } : {}),
    };
  }

  async #resolveExplicitModelRef(
    userId: string,
    trimmed: string,
    preloadedEndpoints?: readonly CustomEndpointRecord[],
  ): Promise<ResolvedModelRef> {
    const slashIndex = trimmed.indexOf('/');
    if (slashIndex > 0) {
      const provider = trimmed.slice(0, slashIndex);
      const modelId = trimmed.slice(slashIndex + 1);
      const custom = await this.#store.getCustomEndpointWithKey(userId, provider);
      if (custom) {
        return {
          provider,
          modelId,
          customEndpoint: custom.endpoint,
          customModel: buildCustomOpenAiModel(custom.endpoint, modelId),
        };
      }
      if (this.#baseModels.getModel(provider, modelId)) {
        return { provider, modelId };
      }
      if (this.#baseModels.getModel('openrouter', trimmed)) {
        return { provider: 'openrouter', modelId: trimmed };
      }
      return { provider, modelId };
    }

    const endpoints = preloadedEndpoints ?? (await this.#store.listCustomEndpoints(userId));
    for (const ep of endpoints) {
      if (ep.models.includes(trimmed)) {
        return {
          provider: ep.providerId,
          modelId: trimmed,
          customEndpoint: ep,
          customModel: buildCustomOpenAiModel(ep, trimmed),
        };
      }
    }

    const inferredProvider = resolveProviderFromModels(trimmed, this.#baseModels);
    return { provider: inferredProvider, modelId: trimmed };
  }

  async #resolveModelRefInternal(
    userId: string,
    rawModel: string,
    taskType?: string,
  ): Promise<ResolvedModelRef & { readonly routedTaskType?: string | undefined }> {
    const trimmed = rawModel.trim();
    if (trimmed === '' || trimmed === 'auto') {
      const userKeys = await this.#store.listApiKeys(userId);
      const keyByProvider = new Map(userKeys.map((k) => [k.provider, k]));
      const endpoints = await this.#store.listCustomEndpoints(userId);
      const endpointByProvider = new Map(endpoints.map((ep) => [ep.providerId, ep]));

      if (taskType) {
        const routes = await this.#store.listTaskRoutes(userId);
        const rule = routes.find((r) => r.taskType === taskType);
        if (rule && rule.model.trim() !== '' && rule.model.trim() !== 'auto') {
          const ruleEngine = rule.agentEngine.trim();
          const normalizedCustomId = ruleEngine.startsWith('custom:')
            ? ruleEngine.slice('custom:'.length)
            : ruleEngine;
          const matchedEndpoint =
            endpointByProvider.get(ruleEngine) ?? endpointByProvider.get(normalizedCustomId);
          const isPiOrCustom = ruleEngine === 'pi' || matchedEndpoint !== undefined;

          if (isPiOrCustom) {
            const ruleModelStr = rule.model.trim();
            const candidateSpec =
              matchedEndpoint && !ruleModelStr.includes('/')
                ? `${matchedEndpoint.providerId}/${ruleModelStr}`
                : ruleModelStr;
            const candidate = await this.#resolveExplicitModelRef(userId, candidateSpec, endpoints);

            if (candidate.customEndpoint) {
              const ep = candidate.customEndpoint;
              const modelAllowed = ep.models.length === 0 || ep.models.includes(candidate.modelId);
              if (modelAllowed && (ep.isLocal || ep.hasApiKey)) {
                return { ...candidate, routedTaskType: taskType };
              }
            } else if (
              candidate.provider === MOCK_PROVIDER_ID &&
              this.#enableMockModel &&
              this.#baseModels.getModel(candidate.provider, candidate.modelId)
            ) {
              return { ...candidate, routedTaskType: taskType };
            } else if (
              keyByProvider.has(candidate.provider) &&
              this.#baseModels.getModel(candidate.provider, candidate.modelId)
            ) {
              return { ...candidate, routedTaskType: taskType };
            }
          }
        }
      }

      const orderedKeys = [
        ...AUTO_PROVIDER_PRIORITY.map((p) => keyByProvider.get(p)).filter(
          (k): k is NonNullable<typeof k> => k !== undefined,
        ),
        ...userKeys.filter(
          (k) => !(AUTO_PROVIDER_PRIORITY as readonly string[]).includes(k.provider),
        ),
      ];

      for (const key of orderedKeys) {
        const defaultId = DEFAULT_PROVIDER_MODELS[key.provider];
        if (defaultId && this.#baseModels.getModel(key.provider, defaultId)) {
          return { provider: key.provider, modelId: defaultId };
        }
        const firstModel = this.#baseModels.getModels(key.provider)[0];
        if (firstModel) {
          return { provider: key.provider, modelId: firstModel.id };
        }
      }
      for (const ep of endpoints) {
        const firstCustomModel = ep.models[0];
        if (firstCustomModel && (ep.isLocal || ep.hasApiKey)) {
          return {
            provider: ep.providerId,
            modelId: firstCustomModel,
            customEndpoint: ep,
            customModel: buildCustomOpenAiModel(ep, firstCustomModel),
          };
        }
      }
      const enabledSharedKeys = (await this.#store.listHubSharedKeys()).filter((k) => k.enabled);
      if (enabledSharedKeys.length > 0) {
        const sharedByProvider = new Map(enabledSharedKeys.map((k) => [k.provider, k]));
        const orderedShared = [
          ...AUTO_PROVIDER_PRIORITY.map((p) => sharedByProvider.get(p)).filter(
            (k): k is NonNullable<typeof k> => k !== undefined,
          ),
          ...enabledSharedKeys.filter(
            (k) => !(AUTO_PROVIDER_PRIORITY as readonly string[]).includes(k.provider),
          ),
        ];
        for (const key of orderedShared) {
          const defaultId = DEFAULT_PROVIDER_MODELS[key.provider];
          if (defaultId && this.#baseModels.getModel(key.provider, defaultId)) {
            return { provider: key.provider, modelId: defaultId };
          }
          const firstModel = this.#baseModels.getModels(key.provider)[0];
          if (firstModel) {
            return { provider: key.provider, modelId: firstModel.id };
          }
        }
      }
      if (this.#enableMockModel) {
        return { provider: MOCK_PROVIDER_ID, modelId: MOCK_MODEL_ID };
      }
      return { provider: 'anthropic', modelId: 'claude-sonnet-5-6' };
    }

    return this.#resolveExplicitModelRef(userId, trimmed);
  }

  /**
   * Starts a durable Pi turn on a thread, streaming deltas via SSE and logging `runs.jsonl`.
   */
  async startTurn(input: {
    readonly userId: string;
    readonly threadId: string;
    readonly text: string;
    readonly authorName?: string | undefined;
    readonly mode?: AgentMode | undefined;
    readonly model?: string | undefined;
    readonly attachments?: readonly ImageAttachmentInput[] | undefined;
    readonly taskType?: string | undefined;
    readonly parentRunId?: string | undefined;
    readonly rootRunId?: string | undefined;
    readonly depth?: number | undefined;
    readonly isGuest?: boolean | undefined;
  }): Promise<StartTurnResult> {
    return this.#startTurnInternal(input);
  }

  async #startTurnInternal(input: {
    readonly userId: string;
    readonly threadId: string;
    readonly text: string;
    readonly authorName?: string | undefined;
    readonly mode?: AgentMode | undefined;
    readonly model?: string | undefined;
    readonly attachments?: readonly ImageAttachmentInput[] | undefined;
    readonly taskType?: string | undefined;
    readonly parentRunId?: string | undefined;
    readonly rootRunId?: string | undefined;
    readonly depth?: number | undefined;
    readonly isGuest?: boolean | undefined;
    readonly existingUserEvent?: ThreadEvent | undefined;
    readonly failoverAttempted?: boolean | undefined;
    readonly isVerifyTurnOverride?: boolean | undefined;
    readonly fromFailover?: boolean | undefined;
  }): Promise<StartTurnResult> {
    if (this.#eventHub.isPausedAll(input.userId)) {
      throw new StoreConflictError(
        'All runs are currently paused. Resume before sending a message.',
        409,
      );
    }

    const found = await this.#store.getThreadWithInternal(input.userId, input.threadId);
    if (!found) {
      throw new StoreNotFoundError('Thread not found.');
    }

    if (
      (!input.fromFailover && this.#startingThreads.has(input.threadId)) ||
      this.#eventHub.getActiveRunByThread(input.userId, input.threadId)
    ) {
      throw new StoreConflictError('Thread already has an active run.', 409);
    }

    this.#startingThreads.add(input.threadId);
    try {
      let thread = found.thread;
      const isGuest = input.isGuest === true;
      // Owner-Sovereign Untrusted Guest Rule: guests ALWAYS run in read-only 'ask' posture
      // without ever mutating the owner's thread mode or permissionMode.
      const effectiveMode: AgentMode = isGuest ? 'ask' : (input.mode ?? thread.mode);
      const effectiveModelStr = isGuest ? thread.model : (input.model ?? thread.model);
      const taskType = input.taskType ?? classifyTaskType(input.text, effectiveMode);
      const modeUpdate = isGuest ? {} : { mode: effectiveMode };
      const isVerifyTurn =
        input.isVerifyTurnOverride ??
        (!isGuest && effectiveMode === 'plan' && isVerifyPrompt(input.text));

      const validAttachments = (input.attachments ?? [])
        .filter(
          (img) =>
            img.name.trim().length > 0 &&
            /^image\/(png|jpeg|webp|gif)$/.test(img.mimeType) &&
            img.dataBase64.length > 0 &&
            img.dataBase64.length <= 4 * 1024 * 1024,
        )
        .slice(0, 4);
      const attachmentSummaries = validAttachments.map((img) => ({
        name: img.name,
        mimeType: img.mimeType,
      }));
      const userEventPayload = {
        messageId: `msg_${crypto.randomUUID()}`,
        text: input.text,
        ...(input.authorName ? { authorName: input.authorName } : {}),
        ...(attachmentSummaries.length > 0 ? { attachments: attachmentSummaries } : {}),
      };

      const userEvent =
        input.existingUserEvent ??
        (await this.#eventHub.emitThreadEvent(
          input.userId,
          input.threadId,
          'user_message',
          userEventPayload as Extract<ThreadEvent, { type: 'user_message' }>['payload'],
        ));

      if (!input.existingUserEvent && !isGuest && effectiveMode !== thread.mode) {
        await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'mode_changed', {
          previousMode: thread.mode,
          mode: effectiveMode,
          permissionMode: thread.permissionMode,
        });
      }

      const modelRef = await this.#resolveModelRefInternal(
        input.userId,
        effectiveModelStr,
        taskType,
      );
      const runId = `run_${crypto.randomUUID()}`;
      let internalProvider = modelRef.provider;
      let customEndpointEncryptedKey: string | undefined;
      let customEndpointIsLocal = false;

      if (modelRef.customEndpoint) {
        const storedCustom = await this.#store.getCustomEndpointWithKey(
          input.userId,
          modelRef.provider,
        );
        if (!storedCustom) {
          const errorMsg = `Custom endpoint '${modelRef.provider}' was not found.`;
          await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
            runId,
            error: errorMsg,
          });
          await this.#store.updateThread(input.userId, input.threadId, {
            ...modeUpdate,
            model: effectiveModelStr,
            status: 'failed',
          });
          return { runId, userEvent, failedImmediately: true };
        }
        customEndpointEncryptedKey = storedCustom.encryptedKey;
        customEndpointIsLocal = storedCustom.endpoint.isLocal;

        if (!storedCustom.endpoint.isLocal && !storedCustom.encryptedKey) {
          const errorMsg = `No API key configured for ${modelRef.provider}. Add one in Settings -> Endpoints.`;
          await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
            runId,
            error: errorMsg,
          });
          await this.#store.updateThread(input.userId, input.threadId, {
            ...modeUpdate,
            model: effectiveModelStr,
            status: 'failed',
          });
          await this.#runsLogger.recordRun({
            runId,
            timestamp: new Date().toISOString(),
            threadId: input.threadId,
            userId: input.userId,
            projectId: thread.projectId ?? null,
            parentRunId: input.parentRunId ?? null,
            depth: input.depth ?? 0,
            taskType,
            agent: thread.agentEngine,
            model: `${modelRef.provider}/${modelRef.modelId}`,
            environment: thread.environmentLabel ?? 'none',
            mode: effectiveMode,
            durationMs: 0,
            tokensIn: 0,
            tokensCacheRead: 0,
            tokensOut: 0,
            costUsd: 0,
            outcome: 'fail',
            verificationTier: 'unverified',
            verifiedBy: null,
            lessonsApplied: [],
          });
          return { runId, userEvent, failedImmediately: true };
        }

        if (
          storedCustom.endpoint.models.length > 0 &&
          !storedCustom.endpoint.models.includes(modelRef.modelId)
        ) {
          const errorMsg = `Unknown model '${modelRef.provider}/${modelRef.modelId}'.`;
          await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
            runId,
            error: errorMsg,
          });
          await this.#store.updateThread(input.userId, input.threadId, {
            ...modeUpdate,
            model: effectiveModelStr,
            status: 'failed',
          });
          await this.#runsLogger.recordRun({
            runId,
            timestamp: new Date().toISOString(),
            threadId: input.threadId,
            userId: input.userId,
            projectId: thread.projectId ?? null,
            parentRunId: input.parentRunId ?? null,
            depth: input.depth ?? 0,
            taskType,
            agent: thread.agentEngine,
            model: `${modelRef.provider}/${modelRef.modelId}`,
            environment: thread.environmentLabel ?? 'none',
            mode: effectiveMode,
            durationMs: 0,
            tokensIn: 0,
            tokensCacheRead: 0,
            tokensOut: 0,
            costUsd: 0,
            outcome: 'fail',
            verificationTier: 'unverified',
            verifiedBy: null,
            lessonsApplied: [],
          });
          return { runId, userEvent, failedImmediately: true };
        }

        // Namespace per-user in `baseModels` so two tenants using `local-ollama` never collide.
        internalProvider = `custom:${input.userId}:${storedCustom.endpoint.providerId}`;
        const modelIds = storedCustom.endpoint.models.includes(modelRef.modelId)
          ? storedCustom.endpoint.models
          : [...storedCustom.endpoint.models, modelRef.modelId];

        this.#baseModels.setProvider(
          createProvider({
            id: internalProvider,
            name: storedCustom.endpoint.name,
            baseUrl: storedCustom.endpoint.baseUrl,
            auth: {
              apiKey: {
                name: storedCustom.endpoint.name,
                resolve: async () => ({
                  auth: {
                    apiKey: storedCustom.endpoint.isLocal ? 'local-no-key' : 'pending-session-key',
                  },
                }),
              },
            },
            models: modelIds.map((id) =>
              buildCustomOpenAiModel(storedCustom.endpoint, id, internalProvider),
            ),
            api: openAICompletionsApi(),
          }),
        );
      } else {
        // Check API key availability before starting any run (unless mock model is explicitly enabled).
        const isMock = modelRef.provider === MOCK_PROVIDER_ID && this.#enableMockModel;
        if (!isMock) {
          const encrypted = await this.#store.getEncryptedApiKey(input.userId, modelRef.provider);
          let keyUnavailableError: string | undefined;
          if (!encrypted) {
            const sharedKey = await this.#store.getHubSharedKeyByProvider(modelRef.provider);
            if (sharedKey && sharedKey.enabled) {
              const userRecord = await this.#store.getUserById(input.userId);
              const effectiveCap =
                userRecord?.monthlyBudgetUsd ?? sharedKey.defaultMonthlyCapUsd;
              if (effectiveCap !== null) {
                const monthSpend = await this.#store.getUserMonthSpendUsd(input.userId);
                if (monthSpend >= effectiveCap) {
                  keyUnavailableError = `Monthly shared AI allowance ($${effectiveCap.toFixed(2)}) reached — add your own API key or ask your Hub admin.`;
                }
              }
            } else {
              const isAuto =
                effectiveModelStr.trim() === '' || effectiveModelStr.trim() === 'auto';
              keyUnavailableError = isAuto
                ? 'No AI provider configured yet. Add an API key or custom endpoint (e.g. OpenCode Go or Ollama) in Settings -> API keys.'
                : `No API key configured for ${modelRef.provider}. Add one in Settings -> API Keys.`;
            }
          }
          if (keyUnavailableError !== undefined) {
            const errorMsg = keyUnavailableError;
            await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
              runId,
              error: errorMsg,
            });
            void this.#webPush
              ?.notify(input.userId, 'run_failed', {
                threadId: input.threadId,
                title: 'Run failed',
                body: errorMsg,
              })
              .catch(() => undefined);
            await this.#store.updateThread(input.userId, input.threadId, {
              ...modeUpdate,
              model: effectiveModelStr,
              status: 'failed',
            });
            await this.#runsLogger.recordRun({
              runId,
              timestamp: new Date().toISOString(),
              threadId: input.threadId,
              userId: input.userId,
              projectId: thread.projectId ?? null,
              parentRunId: input.parentRunId ?? null,
              depth: input.depth ?? 0,
              taskType,
              agent: thread.agentEngine,
              model: `${modelRef.provider}/${modelRef.modelId}`,
              environment: thread.environmentLabel ?? 'none',
              mode: effectiveMode,
              durationMs: 0,
              tokensIn: 0,
              tokensCacheRead: 0,
              tokensOut: 0,
              costUsd: 0,
              outcome: 'fail',
              verificationTier: 'unverified',
              verifiedBy: null,
              lessonsApplied: [],
            });
            return { runId, userEvent, failedImmediately: true };
          }
        }

        const resolvedModel = this.#baseModels.getModel(internalProvider, modelRef.modelId);
        if (!resolvedModel) {
          const errorMsg = `Unknown model '${modelRef.provider}/${modelRef.modelId}'.`;
          await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_failed', {
            runId,
            error: errorMsg,
          });
          void this.#webPush
            ?.notify(input.userId, 'run_failed', {
              threadId: input.threadId,
              title: 'Run failed',
              body: errorMsg,
            })
            .catch(() => undefined);
          await this.#store.updateThread(input.userId, input.threadId, {
            ...modeUpdate,
            model: effectiveModelStr,
            status: 'failed',
          });
          await this.#runsLogger.recordRun({
            runId,
            timestamp: new Date().toISOString(),
            threadId: input.threadId,
            userId: input.userId,
            projectId: thread.projectId ?? null,
            parentRunId: input.parentRunId ?? null,
            depth: input.depth ?? 0,
            taskType,
            agent: thread.agentEngine,
            model: `${modelRef.provider}/${modelRef.modelId}`,
            environment: thread.environmentLabel ?? 'none',
            mode: effectiveMode,
            durationMs: 0,
            tokensIn: 0,
            tokensCacheRead: 0,
            tokensOut: 0,
            costUsd: 0,
            outcome: 'fail',
            verificationTier: 'unverified',
            verifiedBy: null,
            lessonsApplied: [],
          });
          return { runId, userEvent, failedImmediately: true };
        }
      }

      const project =
        !isGuest && thread.projectId
          ? await this.#store.getProject(input.userId, thread.projectId)
          : undefined;
      const knowledge =
        !isGuest && this.#knowledgeTree
          ? await this.#knowledgeTree.composeKnowledgeContext(input.userId, {
              projectSlug: project?.slug,
              taskType,
            })
          : { promptBlock: '', lessonsApplied: [], lessonTokensUsed: 0 };

      const userSkills =
        !isGuest && this.#knowledgeTree
          ? await this.#knowledgeTree.listSkills(input.userId)
          : [];
      const skillMenu = isGuest
        ? ''
        : composeSkillMenu(mergeSkillSummaries(userSkills, listBuiltinSelfSkillSummaries()));

      const baseInstructions = modeInstructions(effectiveMode);
      const instructionParts = isGuest
        ? [baseInstructions]
        : [CAKE_SELF_IDENTITY, baseInstructions];
      if (knowledge.promptBlock) {
        instructionParts.push(knowledge.promptBlock);
      }
      if (skillMenu) {
        instructionParts.push(skillMenu);
      }
      const instructions = instructionParts.join('\n\n');

      const harnessModelRef = { provider: internalProvider, modelId: modelRef.modelId };
      const toolsForMode = this.#toolsForMode(effectiveMode, isGuest, isVerifyTurn);
      let conv: Conversation | undefined;
      if (found.piConvId) {
        const parsedId = Number(found.piConvId) as ConversationId;
        conv = await this.#harness.conversation(parsedId, BACKGROUND_CONTEXT);
      }

      if (!conv) {
        conv = await this.#harness.createConversation(
          {
            ownership: { kind: 'ownerless' },
            agent: {
              model: harnessModelRef,
              instructions,
              tools: toolsForMode,
            },
          },
          BACKGROUND_CONTEXT,
        );
      } else {
        await conv.configure(
          {
            model: harnessModelRef,
            instructions,
            tools: toolsForMode,
          },
          BACKGROUND_CONTEXT,
        );
      }

      thread =
        (await this.#store.updateThread(input.userId, input.threadId, {
          piConvId: String(conv.id),
          ...modeUpdate,
          model: effectiveModelStr,
          status: 'running',
        })) ?? thread;

      let resolveSettled = (): void => {};
      const settledPromise = new Promise<void>((resolve) => {
        resolveSettled = resolve;
      });

      const abortController = new AbortController();
      const rootRunId = input.rootRunId ?? runId;
      const state: ActivePiTurnState = {
        runId,
        rootRunId,
        userId: input.userId,
        threadId: input.threadId,
        title: thread.title,
        projectId: thread.projectId ?? null,
        parentRunId: input.parentRunId ?? null,
        depth: input.depth ?? 0,
        taskType,
        lessonsApplied: knowledge.lessonsApplied,
        piConvId: conv.id,
        provider: modelRef.provider,
        internalProvider,
        modelId: modelRef.modelId,
        customEndpointEncryptedKey,
        customEndpointIsLocal,
        mode: effectiveMode,
        permissionMode: isGuest ? 'ask' : thread.permissionMode,
        isGuest,
        isVerifyTurn,
        failoverAttempted: input.failoverAttempted === true,
        promptText: input.text,
        environment: thread.environmentLabel ?? 'none',
        startedAtMs: Date.now(),
        assistantMessageId: `msg_${crypto.randomUUID()}`,
        abortController,
        doomLoopBreaker: new DoomLoopBreaker(),
        pendingSteers: [],
        queuedFollowUps: [],
        streamedTextLen: 0,
        lastStreamMsgTimestamp: undefined,
        emittedEntryIds: new Set<number>(),
        watch: undefined,
        abortReason: null,
        planProposed: false,
        settled: false,
        providerSessionId: undefined,
        resolveSettled,
        settledPromise,
      };

      // Mark already-existing entries as seen so reconnect/next turn only emits new assistant entries.
      const existingCtx = await conv.context(BACKGROUND_CONTEXT);
      for (const existingEntry of existingCtx.entries) {
        state.emittedEntryIds.add(existingEntry.id);
      }

      this.#activeTurnsByConv.set(conv.id, state);
      await this.#attachTurnWatch(conv, state);

      await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'run_started', {
        runId,
        agentEngine: 'pi',
        model: `${modelRef.provider}/${modelRef.modelId}`,
        mode: effectiveMode,
      });

      if (modelRef.routedTaskType) {
        await this.#eventHub.emitThreadEvent(input.userId, input.threadId, 'thought', {
          runId,
          text: `Smart routing (${modelRef.routedTaskType}) -> ${modelRef.provider}/${modelRef.modelId}`,
          model: `${modelRef.provider}/${modelRef.modelId}`,
        });
      }

      this.#eventHub.registerActiveRun({
        runId,
        userId: input.userId,
        threadId: input.threadId,
        title: thread.title,
        status: 'running',
        step: `Streaming ${modelRef.modelId}`,
        startedAt: new Date(state.startedAtMs).toISOString(),
        pausedAt: null,
        abortController,
      });

      // Build submission content: multimodal array when images are present and model supports image input,
      // falling back safely to text annotations if model is mock/unsupported or multimodal submit throws.
      const resolvedSubmissionModel = this.#baseModels.getModel(internalProvider, modelRef.modelId);
      const modelSupportsImages =
        Boolean(modelRef.customEndpoint) ||
        Boolean(resolvedSubmissionModel?.input?.includes('image'));
      const fallbackAnnotation =
        validAttachments.length > 0
          ? `${input.text}\n\n${validAttachments
              .map((img) => `[Attached image: ${img.name} (${img.mimeType})]`)
              .join('\n')}`
          : input.text;

      let submission;
      if (validAttachments.length > 0 && modelSupportsImages) {
        const multimodalContent: Array<TextContent | ImageContent> = [
          { type: 'text', text: input.text },
          ...validAttachments.map(
            (img): ImageContent => ({
              type: 'image',
              data: img.dataBase64,
              mimeType: img.mimeType,
            }),
          ),
        ];
        try {
          submission = await conv.submit(
            {
              type: 'input',
              content: multimodalContent,
              requestId: runId,
            },
            BACKGROUND_CONTEXT,
          );
        } catch {
          submission = await conv.submit(
            {
              type: 'input',
              content: fallbackAnnotation,
              requestId: `${runId}-text-fallback`,
            },
            BACKGROUND_CONTEXT,
          );
        }
      } else {
        submission = await conv.submit(
          {
            type: 'input',
            content: fallbackAnnotation,
            requestId: runId,
          },
          BACKGROUND_CONTEXT,
        );
      }

      // Watch submission settlement in case the conversation settles without invoking onRunEnd.
      void submission.wait(BACKGROUND_CONTEXT).catch(() => undefined);

      return { runId, userEvent, failedImmediately: false };
    } finally {
      this.#startingThreads.delete(input.threadId);
    }
  }

  async #attachTurnWatch(conv: Conversation, state: ActivePiTurnState): Promise<void> {
    const watch = await conv.watch(BACKGROUND_CONTEXT);
    state.watch = watch;
    watch.start(async (call) => {
      if (call.kind !== 'value') {
        return;
      }
      const live = call.value.docs['pi.live'] as
        | { generation?: { message?: AssistantMessage } }
        | undefined;
      const partial = live?.generation?.message;
      if (partial) {
        if (partial.timestamp !== state.lastStreamMsgTimestamp) {
          state.lastStreamMsgTimestamp = partial.timestamp;
          state.streamedTextLen = 0;
        }
        const fullText = extractTextFromAssistant(partial);
        if (fullText.length > state.streamedTextLen) {
          const delta = fullText.slice(state.streamedTextLen);
          state.streamedTextLen = fullText.length;
          this.#eventHub.broadcastThreadEvent(state.userId, {
            seq: 0,
            threadId: state.threadId,
            timestamp: new Date().toISOString(),
            type: 'assistant_delta',
            payload: {
              runId: state.runId,
              messageId: state.assistantMessageId,
              delta,
            },
          });
        }
      }
    });
  }

  /**
   * Steers an active Pi turn mid-flight (or queues as a follow-up turn if steering is unsupported or the run is finishing).
   * Returns `{ steered: false }` when no active Pi turn is running on the thread.
   */
  async steerTurn(
    userId: string,
    threadId: string,
    text: string,
    authorName?: string,
  ): Promise<{ readonly steered: boolean; readonly userEvent?: ThreadEvent | undefined }> {
    if (this.#eventHub.isPausedAll(userId)) {
      throw new StoreConflictError(
        'All runs are currently paused. Resume before sending a message.',
        409,
      );
    }

    // If startTurn is mid-initialization on this thread, wait briefly for ActivePiTurnState registration.
    if (this.#startingThreads.has(threadId) && !this.#findStateByThread(userId, threadId)) {
      for (let i = 0; i < 20; i += 1) {
        if (!this.#startingThreads.has(threadId) || this.#findStateByThread(userId, threadId)) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
    }

    const state = this.#findStateByThread(userId, threadId);
    if (!state || state.settled) {
      return { steered: false };
    }

    const userEvent = await this.#eventHub.emitThreadEvent(userId, threadId, 'user_message', {
      messageId: `msg_${crypto.randomUUID()}`,
      text,
      ...(authorName ? { authorName } : {}),
    });

    try {
      const conv = await this.#harness.conversation(state.piConvId, BACKGROUND_CONTEXT);
      if (conv && !state.settled) {
        const submission = await conv.submit(
          {
            type: 'input',
            content: text,
            whenBusy: 'steer',
            whenIdle: 'reject',
          },
          BACKGROUND_CONTEXT,
        );
        void submission.wait(BACKGROUND_CONTEXT).catch(() => undefined);
        if (!state.settled) {
          state.pendingSteers.push({ text, authorName, userEvent, submission });
          return { steered: true, userEvent };
        }
      }
    } catch {
      // Fall back safely to queuing a follow-up turn when the active turn completes.
    }

    if (!state.settled) {
      state.queuedFollowUps.push({ text, authorName, userEvent });
      return { steered: true, userEvent };
    }

    // If the active run settled while steering was in flight, immediately start the follow-up turn.
    setImmediate(() => {
      void this.#startTurnInternal({
        userId,
        threadId,
        text,
        authorName,
        existingUserEvent: userEvent,
        fromFailover: true,
      }).catch(() => undefined);
    });
    return { steered: true, userEvent };
  }

  /**
   * Aborts an active run on a thread (for Stop or Pause All) and waits for settlement.
   */
  async abortThread(
    userId: string,
    threadId: string,
    reason: 'paused' | 'cancelled',
  ): Promise<boolean> {
    const state = this.#findStateByThread(userId, threadId);
    if (!state) {
      return false;
    }
    state.abortReason = reason;
    state.abortController.abort(new Error(`Turn ${reason}`));
    await this.#approvalGate.cancelThreadWaiters(threadId, `Turn ${reason}`);
    const conv = await this.#harness.conversation(state.piConvId, BACKGROUND_CONTEXT);
    if (conv) {
      await conv.abort(BACKGROUND_CONTEXT);
    }
    // Wait briefly for onRunEnd hook microtask to settle; finalize defensively if withdrawn early.
    await Promise.race([
      state.settledPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
    ]);
    if (!state.settled) {
      await this.#finalizeRun(state, {
        outcome: reason === 'paused' ? 'paused' : 'cancelled',
        durationMs: Date.now() - state.startedAtMs,
        tokensIn: 0,
        tokensCacheRead: 0,
        tokensOut: 0,
        costUsd: 0,
        assistantMessage: undefined,
        errorMessage: undefined,
      });
    }
    return true;
  }

  /**
   * Aborts all active runs for `userId` (Pause All). Returns aborted run IDs.
   */
  async pauseAllForUser(userId: string): Promise<string[]> {
    this.#eventHub.setPausedAll(userId, true);
    await this.#approvalGate.cancelUserWaiters(userId, 'Paused via Pause All');
    const matching = [...this.#activeTurnsByConv.values()].filter(
      (s) => s.userId === userId && !s.settled,
    );
    const runIds = matching.map((s) => s.runId);
    await Promise.all(matching.map((s) => this.abortThread(userId, s.threadId, 'paused')));
    return runIds;
  }

  #toolsForMode(mode: AgentMode, isGuest: boolean, isVerifyTurn = false): ToolRegistration[] {
    if (isGuest) {
      return [this.#tools.emitArtifact];
    }
    switch (mode) {
      case 'ask':
        return [
          this.#tools.emitArtifact,
          this.#tools.readSkill,
          this.#tools.inspectSelf,
          this.#tools.webFetch,
        ];
      case 'plan':
        if (isVerifyTurn) {
          // /verify runs in Plan mode (no cake_write_file or cake_edit_file) while granting
          // read + verification execution tools still gated by ApprovalGate & worker policy.
          return [
            this.#tools.proposePlan,
            this.#tools.readFile,
            this.#tools.listFiles,
            this.#tools.searchFiles,
            this.#tools.runShell,
            this.#tools.emitArtifact,
            this.#tools.readSkill,
            this.#tools.inspectSelf,
            this.#tools.spawnSubagent,
            this.#tools.upsertProject,
            this.#tools.writeKnowledge,
            this.#tools.proposeLesson,
            this.#tools.webFetch,
            this.#tools.nocaObserve,
            this.#tools.nocaAction,
            this.#tools.mcpListTools,
            this.#tools.mcpCallTool,
          ];
        }
        return [
          this.#tools.proposePlan,
          this.#tools.readFile,
          this.#tools.listFiles,
          this.#tools.searchFiles,
          this.#tools.emitArtifact,
          this.#tools.readSkill,
          this.#tools.inspectSelf,
          this.#tools.spawnSubagent,
          this.#tools.upsertProject,
          this.#tools.writeKnowledge,
          this.#tools.proposeLesson,
          this.#tools.webFetch,
          this.#tools.nocaObserve,
          this.#tools.mcpListTools,
        ];
      case 'build':
        return [
          this.#tools.readFile,
          this.#tools.writeFile,
          this.#tools.editFile,
          this.#tools.listFiles,
          this.#tools.searchFiles,
          this.#tools.runShell,
          this.#tools.emitArtifact,
          this.#tools.readSkill,
          this.#tools.inspectSelf,
          this.#tools.spawnSubagent,
          this.#tools.upsertProject,
          this.#tools.writeKnowledge,
          this.#tools.proposeLesson,
          this.#tools.webFetch,
          this.#tools.nocaObserve,
          this.#tools.nocaAction,
          this.#tools.mcpListTools,
          this.#tools.mcpCallTool,
        ];
    }
  }

  async #executeReadSkill(
    conversationId: ConversationId,
    callId: string,
    args: { name: string },
    ctx: Context,
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }
    if (state.isGuest) {
      return { output: [{ type: 'text', text: 'Guest collaborators cannot read owner skills.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_read_skill',
      argsJson: canonicalJson(args),
    });

    const finish = async (text: string, isError: boolean): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_read_skill',
        output: text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
    };

    const rawName = typeof args.name === 'string' ? args.name.trim() : '';
    if (!rawName) {
      return finish('Skill name must be non-empty.', true);
    }

    const recordSkillTag = (skillName: string): void => {
      const tag = `skill:${skillName}`;
      if (!state.lessonsApplied.includes(tag)) {
        state.lessonsApplied.push(tag);
      }
    };

    if (this.#knowledgeTree) {
      try {
        const hubSkill = await this.#knowledgeTree.getSkill(state.userId, rawName);
        if (hubSkill) {
          recordSkillTag(hubSkill.name);
          return await finish(hubSkill.content, false);
        }
      } catch (err) {
        if (err instanceof KnowledgePathError) {
          return finish(err.message, true);
        }
        throw err;
      }
    }

    const builtinSkill = getBuiltinSelfSkill(rawName);
    if (builtinSkill) {
      recordSkillTag(builtinSkill.name);
      return await finish(builtinSkill.content, false);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const workerId = thread?.environmentId ?? null;
    if (workerId && this.#workerGateway.isWorkerOnline(state.userId, workerId)) {
      if (
        !/^[a-z0-9._-]+$/.test(rawName) ||
        rawName === '.' ||
        rawName === '..' ||
        rawName.includes('..')
      ) {
        return finish(`Invalid workspace skill slug '${rawName}'.`, true);
      }

      const worker = await this.#store.getWorker(state.userId, workerId);
      if (worker && worker.localPolicy.allowRead && worker.permissions.read !== 'off') {
        const workspacePath = await this.#resolveWorkspacePath(state.userId, thread);
        const env = await this.#workerGateway.openRemoteEnv(
          state.userId,
          workerId,
          workspacePath,
        );
        try {
          for (const relPath of [
            `.claude/skills/${rawName}/SKILL.md`,
            `.agents/skills/${rawName}/SKILL.md`,
          ]) {
            const target = await resolveRemotePath(env, relPath, ctx);
            const readRes = await env.readTextFile(target, ctx);
            if (readRes.ok) {
              recordSkillTag(rawName);
              return await finish(readRes.value, false);
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return await finish(message, true);
        } finally {
          await env.cleanup(ctx).catch(() => undefined);
        }
      }
    }

    return finish(`Skill '${rawName}' not found.`, true);
  }

  async #executeInspectSelf(
    conversationId: ConversationId,
    callId: string,
    args: { section: 'overview' | 'workers' | 'models' | 'learning' | 'market' },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }
    if (state.isGuest) {
      return { output: [{ type: 'text', text: 'Guest collaborators cannot inspect owner Hub state.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_inspect_self',
      argsJson: canonicalJson(args),
    });

    const finish = async (text: string, isError: boolean): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_inspect_self',
        output: text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
    };

    try {
      const userId = state.userId;
      let payload: unknown;

      switch (args.section) {
        case 'overview': {
          const [thread, workers, projects, threads] = await Promise.all([
            this.#store.getThread(userId, state.threadId),
            this.#store.listWorkers(userId, false),
            this.#store.listProjects(userId),
            this.#store.listThreads(userId),
          ]);
          payload = {
            section: 'overview',
            thread: thread
              ? {
                  id: thread.id,
                  title: thread.title,
                  mode: thread.mode,
                  permissionMode: thread.permissionMode,
                  environmentLabel: thread.environmentLabel,
                  worktreePath: thread.worktreePath,
                  agentEngine: thread.agentEngine,
                  model: thread.model,
                }
              : null,
            pausedAll: this.#eventHub.isPausedAll(userId),
            onlineWorkers: this.#workerGateway.countOnlineWorkers(userId),
            totalWorkers: workers.length,
            activeProjects: projects.filter((p) => p.status === 'active').length,
            totalThreads: threads.length,
          };
          break;
        }
        case 'workers': {
          const workers = await this.#store.listWorkers(userId, false);
          payload = {
            section: 'workers',
            workers: workers.map((w) => ({
              id: w.id,
              name: w.name,
              status: this.#workerGateway.isWorkerOnline(userId, w.id) ? 'online' : w.status,
              latencyMs: w.latencyMs,
              rootPath: w.rootPath,
              localPolicy: w.localPolicy,
              permissions: w.permissions,
              acpAgents: w.acpAgents,
              mcpServers: w.mcpServers,
            })),
          };
          break;
        }
        case 'models': {
          const [apiKeys, customEndpoints, runs, overrides, subscriptions] = await Promise.all([
            this.#store.listApiKeys(userId),
            this.#store.listCustomEndpoints(userId),
            this.#store.listRuns(userId, 2000),
            this.#store.listTaskRoutes(userId),
            this.#store.listSubscriptions(userId),
          ]);
          const taskRoutes = computeTaskRoutes(runs, overrides, subscriptions);
          payload = {
            section: 'models',
            apiKeys: apiKeys.map((k) => ({
              provider: k.provider,
              label: k.label,
              last4: k.last4,
            })),
            customEndpoints: customEndpoints.map((ep) => ({
              name: ep.name,
              providerId: ep.providerId,
              baseUrl: ep.baseUrl,
              models: ep.models,
              isLocal: ep.isLocal,
              hasApiKey: ep.hasApiKey,
            })),
            taskRoutes: taskRoutes.map((r) => ({
              taskType: r.taskType,
              agentEngine: r.agentEngine,
              model: r.model,
              runs: r.runs,
              passRate: r.passRate,
            })),
          };
          break;
        }
        case 'learning': {
          const [projects, userSkills, lessons, files] = await Promise.all([
            this.#store.listProjects(userId),
            this.#knowledgeTree ? this.#knowledgeTree.listSkills(userId) : Promise.resolve([]),
            this.#knowledgeTree ? this.#knowledgeTree.listLessons(userId) : Promise.resolve([]),
            this.#knowledgeTree ? this.#knowledgeTree.listFiles(userId) : Promise.resolve([]),
          ]);
          const skills = mergeSkillSummaries(userSkills, listBuiltinSelfSkillSummaries());
          const activeLessonTokens = lessons
            .filter((l) => l.status === 'proven' || l.status === 'testing')
            .reduce((sum, l) => sum + l.tokenCost, 0);
          payload = {
            section: 'learning',
            projects: projects.map((p) => ({
              name: p.name,
              slug: p.slug,
              status: p.status,
            })),
            skills,
            lessonsCount: lessons.length,
            activeLessonTokens,
            lessonTokenBudget: LESSON_CONTEXT_TOKEN_LIMIT,
            files: files.map((f) => f.relativePath),
          };
          break;
        }
        case 'market': {
          const [runs, activeSubscriptions, customEndpoints] = await Promise.all([
            this.#store.listRuns(userId, 2000),
            this.#store.listSubscriptions(userId),
            this.#store.listCustomEndpoints(userId),
          ]);
          const snapshot = this.#marketSync
            ? this.#marketSync.getSnapshot({
                runs,
                activeSubscriptions,
                customEndpoints,
                requireZdrAdvisory: this.#requireZdrAdvisory,
                limit: 15,
              })
            : {
                catalogVerifiedAt: CATALOG_VERIFIED_AT,
                feeds: MARKET_FEED_DEFS.map((d) => ({
                  sourceId: d.sourceId,
                  label: d.label,
                  url: d.url,
                  lastSyncedAt: null,
                  itemCount: 0,
                  status: 'never' as const,
                  error: null,
                })),
                subscriptions: CURATED_SUBSCRIPTION_CATALOG,
                recommendations: computeSubscriptionRecommendations({
                  runs,
                  activeSubscriptions,
                  customEndpoints,
                  requireZdrAdvisory: this.#requireZdrAdvisory,
                }),
                topModels: [],
                totalModelsIndexed: 0,
              };
          payload = {
            section: 'market',
            catalogVerifiedAt: snapshot.catalogVerifiedAt,
            recommendations: snapshot.recommendations,
            subscriptions: snapshot.subscriptions.slice(0, 10).map((s) => ({
              id: s.id,
              provider: s.provider,
              planName: s.planName,
              monthlyCostUsd: s.monthlyCostUsd,
              category: s.category,
              quotaSummary: s.quotaSummary,
              integrationMode: s.integrationMode,
              uncensoredFriendly: s.uncensoredFriendly,
              tosNote: s.tosNote,
            })),
            feeds: snapshot.feeds.map((f) => ({
              sourceId: f.sourceId,
              status: f.status,
              itemCount: f.itemCount,
              lastSyncedAt: f.lastSyncedAt,
              error: f.error,
            })),
            totalModelsIndexed: snapshot.totalModelsIndexed,
            topModels: snapshot.topModels.slice(0, 15).map((m) => ({
              id: m.id,
              provider: m.provider,
              name: m.name,
              inputUsdPer1M: m.inputUsdPer1M,
              outputUsdPer1M: m.outputUsdPer1M,
              contextWindow: m.contextWindow,
              aiderPassRate: m.aiderPassRate,
              sweBenchVerified: m.sweBenchVerified,
              ugiScore: m.ugiScore,
              willingness10: m.willingness10,
              tokensPerSec: m.tokensPerSec,
            })),
          };
          break;
        }
        default: {
          return await finish(
            `Unknown inspect_self section '${String(args.section)}'. Expected 'overview', 'workers', 'models', 'learning', or 'market'.`,
            true,
          );
        }
      }

      return await finish(JSON.stringify(payload), false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return await finish(message, true);
    }
  }

  async #executeEmitArtifact(
    conversationId: ConversationId,
    callId: string,
    args: {
      artifactId?: string;
      title: string;
      kind: ArtifactKind;
      content: string;
      mimeType?: string;
      sourceLabel?: string;
      mcpAppUri?: string;
    },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_emit_artifact',
      argsJson: canonicalJson(args),
    });

    try {
      const artifact = await this.#store.upsertArtifact(state.userId, state.threadId, {
        ...(args.artifactId ? { artifactId: args.artifactId } : {}),
        title: args.title,
        kind: args.kind,
        content: args.content,
        ...(args.mimeType ? { mimeType: args.mimeType } : {}),
        ...(args.sourceLabel ? { sourceLabel: args.sourceLabel } : {}),
        ...(args.mcpAppUri ? { mcpAppUri: args.mcpAppUri } : {}),
      });
      const latest = artifact.versions[artifact.versions.length - 1];
      const mimeType = latest?.mimeType ?? args.mimeType ?? 'text/plain';
      const content = latest?.content ?? args.content;

      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'artifact_emitted', {
        artifactId: artifact.id,
        runId: state.runId,
        title: artifact.title,
        kind: artifact.kind,
        sourceLabel: artifact.sourceLabel,
        version: artifact.latestVersion,
        mimeType,
        content,
        ...(artifact.mcpAppUri !== null ? { mcpAppUri: artifact.mcpAppUri } : {}),
      });

      const summary = `Emitted artifact '${artifact.title}' (${artifact.id}, v${artifact.latestVersion}).`;
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_emit_artifact',
        output: summary,
        isError: false,
        durationMs: Date.now() - startedMs,
      });

      return { output: [{ type: 'text', text: summary }] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_emit_artifact',
        output: message,
        isError: true,
        durationMs: Date.now() - startedMs,
      });
      return { output: [{ type: 'text', text: message }], isError: true };
    }
  }

  async #executeProposePlan(
    conversationId: ConversationId,
    callId: string,
    args: {
      summary: string;
      steps: PlanStep[];
      targetFiles?: string[];
      checks?: string[];
      openQuestions?: string[];
    },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_propose_plan',
      argsJson: canonicalJson(args),
    });

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    if (currentMode !== 'plan') {
      const msg = `cake_propose_plan is only allowed in 'plan' mode (current mode: '${currentMode}').`;
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_propose_plan',
        output: msg,
        isError: true,
        durationMs: Date.now() - startedMs,
      });
      return { output: [{ type: 'text', text: msg }], isError: true };
    }

    const planId = `plan_${crypto.randomUUID()}`;
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'plan_proposed', {
      runId: state.runId,
      planId,
      summary: args.summary,
      steps: args.steps,
      targetFiles: args.targetFiles ?? [],
      checks: args.checks ?? [],
      openQuestions: args.openQuestions ?? [],
    });

    void this.#webPush
      ?.notify(state.userId, 'plan_ready', {
        threadId: state.threadId,
        title: 'Plan ready for review',
        body: args.summary,
      })
      .catch(() => undefined);

    state.planProposed = true;
    await this.#store.updateThread(state.userId, state.threadId, { status: 'needs-you' });
    this.#eventHub.updateActiveRun(state.runId, {
      status: 'needs-you',
      step: 'Plan awaiting approval',
    });

    const text = `Plan ${planId} proposed and awaiting approval.`;
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
      runId: state.runId,
      callId,
      toolName: 'cake_propose_plan',
      output: text,
      isError: false,
      durationMs: Date.now() - startedMs,
    });

    return {
      output: [{ type: 'text', text }],
      control: { terminate: true },
    };
  }

  async #executeWorkerTool(
    input: {
      readonly conversationId: ConversationId;
      readonly callId: string;
      readonly toolName: string;
      readonly requiredGrant: GrantAxis;
      readonly workerPermissionKey: 'read' | 'write' | 'shell';
      readonly args: Record<string, unknown>;
      readonly run: (
        env: RemoteExecutionEnv,
        state: ActivePiTurnState,
      ) => Promise<{ text: string; isError?: boolean }>;
    },
    context: Context,
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(input.conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId: input.callId,
      toolName: input.toolName,
      argsJson: canonicalJson(input.args),
    });

    const failTool = async (text: string): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId: input.callId,
        toolName: input.toolName,
        output: text,
        isError: true,
        durationMs: Date.now() - startedMs,
      });
      return { output: [{ type: 'text', text }], isError: true };
    };

    if (state.isGuest) {
      return failTool(`Guest collaborators cannot invoke '${input.toolName}'.`);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    const currentPermissionMode = thread?.permissionMode ?? state.permissionMode;
    const workerId = thread?.environmentId ?? null;
    const gateMode: AgentMode =
      state.isVerifyTurn &&
      currentMode === 'plan' &&
      VERIFY_EXECUTION_TOOLS.has(input.toolName)
        ? 'build'
        : currentMode;

    // Enforce mode ceilings strictly outside the prompt before worker or YOLO checks.
    if (!effectiveGrants(['read', 'write', 'execute'], gateMode).includes(input.requiredGrant)) {
      return failTool(
        `Mode '${currentMode}' does not grant '${input.requiredGrant}' for tool '${input.toolName}'.`,
      );
    }

    if (!workerId || !this.#workerGateway.isWorkerOnline(state.userId, workerId)) {
      return failTool('No online worker environment is attached to this thread.');
    }

    const worker = await this.#store.getWorker(state.userId, workerId);
    if (!worker) {
      return failTool('Target worker environment was not found.');
    }

    const localAllowed =
      input.workerPermissionKey === 'read'
        ? worker.localPolicy.allowRead
        : input.workerPermissionKey === 'write'
          ? worker.localPolicy.allowWrite
          : worker.localPolicy.allowShell;
    const hubSetting = worker.permissions[input.workerPermissionKey];

    let customPolicy: CustomToolPolicy | undefined;
    if (!localAllowed || hubSetting === 'off') {
      customPolicy = { denyTools: [input.toolName] };
    } else if (hubSetting === 'ask') {
      customPolicy = { askTools: [input.toolName] };
    }

    const gateResult = await this.#approvalGate.gateAndAwaitApproval({
      userId: state.userId,
      threadId: state.threadId,
      runId: state.runId,
      toolName: input.toolName,
      requiredGrant: input.requiredGrant,
      args: input.args,
      agentGrants: ['read', 'write', 'execute'],
      mode: gateMode,
      permissionMode: currentPermissionMode,
      isGuest: false,
      ...(customPolicy ? { customPolicy } : {}),
      signal: state.abortController.signal,
    });

    if (!gateResult.approved) {
      return failTool(gateResult.reason);
    }

    const workspacePath = await this.#resolveWorkspacePath(state.userId, thread);
    const env = await this.#workerGateway.openRemoteEnv(
      state.userId,
      workerId,
      workspacePath,
    );
    try {
      const outcome = await input.run(env, state);
      let isError = outcome.isError === true;
      let outputText = outcome.text;

      if (
        (input.toolName === 'cake_write_file' || input.toolName === 'cake_edit_file') &&
        !isError
      ) {
        try {
          const changedPath =
            typeof input.args.path === 'string' ? input.args.path : undefined;
          const hookRes = await this.#workerGateway.runHook(state.userId, workerId, {
            hook: 'postEdit',
            ...(changedPath !== undefined ? { changedPath } : {}),
            ...(workspacePath !== undefined ? { workspacePath } : {}),
          });
          if (hookRes.ran && hookRes.result) {
            const trimmedOut = hookRes.result.output.trim();
            outputText += trimmedOut
              ? `\n[hook:postEdit exit=${hookRes.result.exitCode}]\n${trimmedOut}`
              : `\n[hook:postEdit exit=${hookRes.result.exitCode}]`;
          }
        } catch {
          // Non-fatal if worker does not configure or support postEdit hook.
        }
      }

      const doom = state.doomLoopBreaker.record(input.toolName, input.args, {
        isError,
        output: outputText,
      });
      if (doom.tripped && doom.guidance) {
        isError = true;
        outputText = `${outputText}\n\n[Doom-Loop Circuit Breaker] ${doom.guidance}`;
      }

      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId: input.callId,
        toolName: input.toolName,
        output: outputText,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text: outputText }],
        ...(isError ? { isError: true } : {}),
        ...(doom.tripped ? { control: { terminate: true } } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const doom = state.doomLoopBreaker.record(input.toolName, input.args, {
        isError: true,
        output: message,
      });
      if (doom.tripped && doom.guidance) {
        const finalMsg = `${message}\n\n[Doom-Loop Circuit Breaker] ${doom.guidance}`;
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
          runId: state.runId,
          callId: input.callId,
          toolName: input.toolName,
          output: finalMsg,
          isError: true,
          durationMs: Date.now() - startedMs,
        });
        return {
          output: [{ type: 'text', text: finalMsg }],
          isError: true,
          control: { terminate: true },
        };
      }
      return failTool(message);
    } finally {
      await env.cleanup(context).catch(() => undefined);
    }
  }

  async #resolveWorkspacePath(
    userId: string,
    thread:
      | { readonly worktreePath?: string | null | undefined; readonly projectId: string | null }
      | undefined,
  ): Promise<string | undefined> {
    if (thread?.worktreePath) {
      return thread.worktreePath;
    }
    if (thread?.projectId) {
      const project = await this.#store.getProject(userId, thread.projectId);
      if (project?.workspacePath) {
        return project.workspacePath;
      }
    }
    return undefined;
  }

  #findStateByRunId(runId: string): ActivePiTurnState | undefined {
    for (const state of this.#activeTurnsByConv.values()) {
      if (state.runId === runId) {
        return state;
      }
    }
    return undefined;
  }

  async #runOwnerTool(
    conversationId: ConversationId,
    callId: string,
    toolName: string,
    args: unknown,
    allowedModes: readonly AgentMode[],
    handler: (
      state: ActivePiTurnState,
      currentMode: AgentMode,
    ) => Promise<{ text: string; isError?: boolean }>,
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName,
      argsJson: canonicalJson(args),
    });

    const finish = async (text: string, isError: boolean): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName,
        output: text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
    };

    if (state.isGuest) {
      return finish(`Guest collaborators cannot invoke '${toolName}'.`, true);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    if (!allowedModes.includes(currentMode)) {
      return finish(
        `Tool '${toolName}' is not allowed in '${currentMode}' mode.`,
        true,
      );
    }

    try {
      const outcome = await handler(state, currentMode);
      return await finish(outcome.text, outcome.isError === true);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return await finish(message, true);
    }
  }

  async #runWorkerCapabilityTool(
    conversationId: ConversationId,
    callId: string,
    input: {
      readonly toolName: string;
      readonly policyToolName: string;
      readonly requiredGrant: GrantAxis;
      readonly capability: 'browser' | 'desktop' | 'mcp';
      readonly requireApprovalWhenAsk: boolean;
      readonly args: unknown;
      readonly execute: (ctx: {
        readonly state: ActivePiTurnState;
        readonly workerId: string;
        readonly currentMode: AgentMode;
      }) => Promise<{ text: string; isError?: boolean }>;
    },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: input.toolName,
      argsJson: canonicalJson(input.args),
    });

    const fail = async (text: string): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: input.toolName,
        output: text,
        isError: true,
        durationMs: Date.now() - startedMs,
      });
      return { output: [{ type: 'text', text }], isError: true };
    };

    if (state.isGuest) {
      return fail(`Guest collaborators cannot invoke '${input.toolName}'.`);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    const currentPermissionMode = thread?.permissionMode ?? state.permissionMode;
    const workerId = thread?.environmentId ?? null;
    const gateMode: AgentMode =
      state.isVerifyTurn &&
      currentMode === 'plan' &&
      VERIFY_EXECUTION_TOOLS.has(input.toolName)
        ? 'build'
        : currentMode;

    if (!effectiveGrants(['read', 'write', 'execute'], gateMode).includes(input.requiredGrant)) {
      return fail(
        `Mode '${currentMode}' does not grant '${input.requiredGrant}' for tool '${input.toolName}'.`,
      );
    }

    if (!workerId || !this.#workerGateway.isWorkerOnline(state.userId, workerId)) {
      return fail('No online worker environment is attached to this thread.');
    }

    const worker = await this.#store.getWorker(state.userId, workerId);
    if (!worker) {
      return fail('Target worker environment was not found.');
    }

    const localAllowed =
      input.capability === 'browser'
        ? worker.localPolicy.allowBrowser
        : input.capability === 'desktop'
          ? worker.localPolicy.allowDesktop
          : worker.localPolicy.allowLocalMcpBridge;
    const hubSetting = worker.permissions[input.capability];

    let customPolicy: CustomToolPolicy | undefined;
    if (!localAllowed || hubSetting === 'off') {
      customPolicy = { denyTools: [input.policyToolName] };
    } else if (hubSetting === 'ask' && input.requireApprovalWhenAsk) {
      customPolicy = { askTools: [input.policyToolName] };
    }

    const gateResult = await this.#approvalGate.gateAndAwaitApproval({
      userId: state.userId,
      threadId: state.threadId,
      runId: state.runId,
      toolName: input.policyToolName,
      requiredGrant: input.requiredGrant,
      args: input.args,
      agentGrants: ['read', 'write', 'execute'],
      mode: gateMode,
      permissionMode: currentPermissionMode,
      isGuest: false,
      ...(customPolicy ? { customPolicy } : {}),
      signal: state.abortController.signal,
    });

    if (!gateResult.approved) {
      return fail(gateResult.reason);
    }

    try {
      const outcome = await input.execute({ state, workerId, currentMode: gateMode });
      const isError = outcome.isError === true;
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: input.toolName,
        output: outcome.text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text: outcome.text }],
        ...(isError ? { isError: true } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fail(message);
    }
  }

  async #executeSpawnSubagent(
    conversationId: ConversationId,
    callId: string,
    args: {
      title: string;
      prompt: string;
      mode?: AgentMode;
      model?: string;
      taskType?: string;
      waitForResult?: boolean;
    },
  ): Promise<ToolExecutionResult> {
    return this.#runOwnerTool(
      conversationId,
      callId,
      'cake_spawn_subagent',
      args,
      ['plan', 'build'],
      async (state, currentMode) => {
        const parentThread = await this.#store.getThread(state.userId, state.threadId);
        if (!parentThread) {
          return { text: 'Parent thread not found.', isError: true };
        }

        const childMode: AgentMode = args.mode ?? currentMode;
        if (MODE_RANK[childMode] > MODE_RANK[currentMode]) {
          return {
            text: `Monotonic mode ceiling denied: parent in '${currentMode}' mode cannot spawn '${childMode}' subagent.`,
            isError: true,
          };
        }

        const nextDepth = state.depth + 1;
        if (nextDepth > HARD_MAX_SUBAGENT_DEPTH) {
          return {
            text: `Subagent depth cap (${HARD_MAX_SUBAGENT_DEPTH}) exceeded at depth ${nextDepth}.`,
            isError: true,
          };
        }

        const spawnedSoFar = this.#subagentTreeSpawns.get(state.rootRunId) ?? 0;
        if (spawnedSoFar >= DEFAULT_SUBAGENT_MAX_TREE_SPAWNS) {
          return {
            text: `Subagent tree spawn cap (${DEFAULT_SUBAGENT_MAX_TREE_SPAWNS}) exceeded for root run ${state.rootRunId}.`,
            isError: true,
          };
        }

        const promptText = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        if (!promptText) {
          return { text: 'Subagent prompt must be non-empty.', isError: true };
        }

        this.#subagentTreeSpawns.set(state.rootRunId, spawnedSoFar + 1);

        const childTitle = (typeof args.title === 'string' ? args.title.trim() : '') || 'Subagent';
        const childModel = args.model?.trim() || parentThread.model;
        const childThread = await this.#store.createThread(state.userId, {
          title: childTitle,
          projectId: parentThread.projectId,
          environmentId: parentThread.environmentId,
          environmentLabel: parentThread.environmentLabel,
          worktreePath: parentThread.worktreePath ?? null,
          agentEngine: 'pi',
          model: childModel,
          mode: childMode,
          permissionMode: parentThread.permissionMode,
          status: 'running',
        });

        const childTurn = await this.startTurn({
          userId: state.userId,
          threadId: childThread.id,
          text: promptText,
          mode: childMode,
          model: childModel,
          taskType: args.taskType?.trim() || 'subagent',
          parentRunId: state.runId,
          rootRunId: state.rootRunId,
          depth: nextDepth,
        });

        if (args.waitForResult === false && !childTurn.failedImmediately) {
          return {
            text: JSON.stringify({
              threadId: childThread.id,
              runId: childTurn.runId,
              status: 'running',
            }),
          };
        }

        if (!childTurn.failedImmediately) {
          const childState = this.#findStateByRunId(childTurn.runId);
          if (childState && !childState.settled) {
            const onParentAbort = (): void => {
              const reason = state.abortReason === 'paused' ? 'paused' : 'cancelled';
              void this.abortThread(state.userId, childThread.id, reason).catch(() => undefined);
            };
            if (state.abortController.signal.aborted) {
              onParentAbort();
            } else {
              state.abortController.signal.addEventListener('abort', onParentAbort, { once: true });
            }
            try {
              await childState.settledPromise;
            } finally {
              state.abortController.signal.removeEventListener('abort', onParentAbort);
            }
          }
        }

        const childEvents = await this.#store.listThreadEvents(state.userId, childThread.id);
        let outcome: RunOutcome = childTurn.failedImmediately ? 'fail' : 'pass';
        let summary = '';
        let errorText = '';

        for (const evt of childEvents) {
          if (evt.type === 'assistant_message' && evt.payload.runId === childTurn.runId) {
            summary = evt.payload.text;
          } else if (evt.type === 'run_completed' && evt.payload.runId === childTurn.runId) {
            outcome = evt.payload.outcome;
          } else if (evt.type === 'run_failed' && evt.payload.runId === childTurn.runId) {
            outcome = 'fail';
            errorText = evt.payload.error;
          } else if (evt.type === 'run_paused' && evt.payload.runId === childTurn.runId) {
            outcome = 'paused';
            errorText = evt.payload.reason ?? 'Paused';
          }
        }

        const finalSummary = summary || errorText;
        return {
          text: JSON.stringify({
            threadId: childThread.id,
            runId: childTurn.runId,
            outcome,
            summary: finalSummary,
          }),
          isError: outcome === 'fail',
        };
      },
    );
  }

  async #executeUpsertProject(
    conversationId: ConversationId,
    callId: string,
    args: {
      slug: string;
      name: string;
      status?: 'active' | 'parked' | 'archived';
      priority?: ProjectPriority;
      workspacePath?: string | null;
      goal?: string;
      inScopeNow?: string;
      notNow?: string;
      commitments?: string;
    },
  ): Promise<ToolExecutionResult> {
    return this.#runOwnerTool(
      conversationId,
      callId,
      'cake_upsert_project',
      args,
      ['plan', 'build'],
      async (state) => {
        const cleanSlug = typeof args.slug === 'string' ? args.slug.trim() : '';
        const cleanName = typeof args.name === 'string' ? args.name.trim() : '';
        if (!cleanSlug || !cleanName) {
          return { text: 'slug and name must be non-empty.', isError: true };
        }

        const existing = await this.#store.getProjectBySlug(state.userId, cleanSlug);
        const saved = existing
          ? await this.#store.updateProject(state.userId, existing.id, {
              name: cleanName,
              ...(args.status !== undefined ? { status: args.status } : {}),
              ...(args.priority !== undefined ? { priority: args.priority } : {}),
              ...(args.workspacePath !== undefined ? { workspacePath: args.workspacePath } : {}),
              ...(args.goal !== undefined ? { goal: args.goal } : {}),
              ...(args.inScopeNow !== undefined ? { inScopeNow: args.inScopeNow } : {}),
              ...(args.notNow !== undefined ? { notNow: args.notNow } : {}),
              ...(args.commitments !== undefined ? { commitments: args.commitments } : {}),
            })
          : await this.#store.createProject(state.userId, {
              slug: cleanSlug,
              name: cleanName,
              ...(args.status !== undefined ? { status: args.status } : {}),
              ...(args.priority !== undefined ? { priority: args.priority } : {}),
              ...(args.workspacePath !== undefined ? { workspacePath: args.workspacePath } : {}),
              ...(args.goal !== undefined ? { goal: args.goal } : {}),
              ...(args.inScopeNow !== undefined ? { inScopeNow: args.inScopeNow } : {}),
              ...(args.notNow !== undefined ? { notNow: args.notNow } : {}),
              ...(args.commitments !== undefined ? { commitments: args.commitments } : {}),
            });

        if (!saved) {
          return { text: `Failed to upsert project '${cleanSlug}'.`, isError: true };
        }
        return { text: JSON.stringify(saved) };
      },
    );
  }

  async #executeWriteKnowledge(
    conversationId: ConversationId,
    callId: string,
    args: { relativePath: string; content: string },
  ): Promise<ToolExecutionResult> {
    return this.#runOwnerTool(
      conversationId,
      callId,
      'cake_write_knowledge',
      args,
      ['plan', 'build'],
      async (state) => {
        if (!this.#knowledgeTree) {
          return { text: 'KnowledgeTree is not configured on this Hub.', isError: true };
        }
        const record = await this.#knowledgeTree.writeFile(
          state.userId,
          args.relativePath,
          args.content,
        );
        const warning =
          record.tokenLimit !== null && record.tokenCount > record.tokenLimit
            ? `Token count (${record.tokenCount}) exceeds prompt limit (${record.tokenLimit}); context will be truncated.`
            : undefined;
        return {
          text: JSON.stringify({
            relativePath: record.relativePath,
            scopeKind: record.scopeKind,
            tokenCount: record.tokenCount,
            tokenLimit: record.tokenLimit,
            ...(warning ? { warning } : {}),
          }),
        };
      },
    );
  }

  async #executeProposeLesson(
    conversationId: ConversationId,
    callId: string,
    args: {
      scope: string;
      slug?: string;
      title: string;
      rule: string;
      rationale?: string;
    },
  ): Promise<ToolExecutionResult> {
    return this.#runOwnerTool(
      conversationId,
      callId,
      'cake_propose_lesson',
      args,
      ['plan', 'build'],
      async (state) => {
        if (!this.#knowledgeTree) {
          return { text: 'KnowledgeTree is not configured on this Hub.', isError: true };
        }
        const lesson = await this.#knowledgeTree.proposeLesson(state.userId, {
          scope: args.scope,
          ...(args.slug !== undefined ? { slug: args.slug } : {}),
          title: args.title,
          rule: args.rule,
          createdFromRun: state.runId,
        });
        return {
          text: JSON.stringify({
            lesson,
            ...(args.rationale ? { rationale: args.rationale } : {}),
          }),
        };
      },
    );
  }

  async #executeWebFetch(
    conversationId: ConversationId,
    callId: string,
    args: { url: string; maxChars?: number },
  ): Promise<ToolExecutionResult> {
    return this.#runOwnerTool(
      conversationId,
      callId,
      'cake_web_fetch',
      args,
      ['ask', 'plan', 'build'],
      async (state) => {
        const maxChars = Math.max(
          200,
          Math.min(MAX_WEB_FETCH_CHARS, Math.trunc(args.maxChars ?? DEFAULT_WEB_FETCH_CHARS)),
        );

        let currentUrl = validateWebFetchUrl(args.url).toString();
        const timeoutController = new AbortController();
        const timer = setTimeout(() => {
          timeoutController.abort(new Error(`Web fetch timed out after ${WEB_FETCH_TIMEOUT_MS}ms.`));
        }, WEB_FETCH_TIMEOUT_MS);
        timer.unref();
        const onParentAbort = (): void => {
          timeoutController.abort(state.abortController.signal.reason);
        };
        if (state.abortController.signal.aborted) {
          onParentAbort();
        } else {
          state.abortController.signal.addEventListener('abort', onParentAbort, { once: true });
        }

        try {
          let response: Response | undefined;
          for (let hop = 0; hop <= MAX_WEB_FETCH_REDIRECTS; hop += 1) {
            validateWebFetchUrl(currentUrl);
            response = await this.#webFetchFn(currentUrl, {
              method: 'GET',
              redirect: 'manual',
              signal: timeoutController.signal,
              headers: {
                Accept: 'text/html, text/plain, application/json;q=0.9, */*;q=0.8',
              },
            });

            if (response.status >= 300 && response.status < 400) {
              const location = response.headers.get('location');
              if (!location) {
                break;
              }
              if (hop === MAX_WEB_FETCH_REDIRECTS) {
                return { text: 'Too many redirects while fetching URL.', isError: true };
              }
              currentUrl = validateWebFetchUrl(new URL(location, currentUrl).toString()).toString();
              continue;
            }
            break;
          }

          if (!response) {
            return { text: 'No response received.', isError: true };
          }
          if (!response.ok) {
            return {
              text: `HTTP ${response.status} ${response.statusText || 'Error'} fetching ${currentUrl}`,
              isError: true,
            };
          }

          const rawBody = await response.text();
          const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
          const looksLikeHtml =
            contentType.includes('html') ||
            /<!doctype\s+html|<html\b|<body\b|<script\b/i.test(rawBody);
          const cleaned = looksLikeHtml ? stripHtmlToText(rawBody) : rawBody.trim();
          const truncated =
            cleaned.length > maxChars
              ? `${cleaned.slice(0, maxChars).trimEnd()}\n[truncated at ${maxChars} chars]`
              : cleaned;

          return {
            text: `[UNTRUSTED_WEB_DATA url=${currentUrl} status=${response.status}]\n${truncated}\n[/UNTRUSTED_WEB_DATA]`,
          };
        } finally {
          clearTimeout(timer);
          state.abortController.signal.removeEventListener('abort', onParentAbort);
        }
      },
    );
  }

  async #executeNocaObserve(
    conversationId: ConversationId,
    callId: string,
    args: { lane: 'browser' | 'desktop'; url?: string },
  ): Promise<ToolExecutionResult> {
    return this.#runWorkerCapabilityTool(conversationId, callId, {
      toolName: 'cake_noca_observe',
      policyToolName: `noca.${args.lane}.observe`,
      requiredGrant: 'read',
      capability: args.lane,
      requireApprovalWhenAsk: true,
      args,
      execute: async ({ state, workerId, currentMode }) => {
        const observation = await this.#workerGateway.nocaObserve(
          state.userId,
          workerId,
          args.lane,
          args.url,
          { mode: currentMode, permissionMode: 'yolo' },
        );
        return { text: JSON.stringify(observation) };
      },
    });
  }

  async #executeNocaAction(
    conversationId: ConversationId,
    callId: string,
    args: NocaActionRequest,
  ): Promise<ToolExecutionResult> {
    const requiredGrant: GrantAxis = args.action === 'observe' ? 'read' : 'execute';
    return this.#runWorkerCapabilityTool(conversationId, callId, {
      toolName: 'cake_noca_action',
      policyToolName: `noca.${args.lane}.${args.action}`,
      requiredGrant,
      capability: args.lane,
      requireApprovalWhenAsk: true,
      args,
      execute: async ({ state, workerId, currentMode }) => {
        const result = await this.#workerGateway.nocaAction(state.userId, workerId, args, {
          mode: currentMode,
          permissionMode: 'yolo',
        });
        return { text: JSON.stringify(result), isError: !result.ok };
      },
    });
  }

  async #executeMcpListTools(
    conversationId: ConversationId,
    callId: string,
    args: { serverId?: string },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_mcp_list_tools',
      argsJson: canonicalJson(args),
    });

    const finish = async (text: string, isError: boolean): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_mcp_list_tools',
        output: text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
    };

    if (state.isGuest) {
      return finish("Guest collaborators cannot invoke 'cake_mcp_list_tools'.", true);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    const currentPermissionMode = thread?.permissionMode ?? state.permissionMode;
    const workerId = thread?.environmentId ?? null;

    if (!effectiveGrants(['read', 'write', 'execute'], currentMode).includes('read')) {
      return finish(
        `Mode '${currentMode}' does not grant 'read' for tool 'cake_mcp_list_tools'.`,
        true,
      );
    }

    const allRemoteServers = await this.#store.listRemoteMcpServers(state.userId);
    const enabledRemoteServers = allRemoteServers.filter((s) => s.enabled);

    if (args.serverId) {
      const targetRemote = allRemoteServers.find((s) => s.id === args.serverId);
      if (targetRemote) {
        if (!targetRemote.enabled) {
          return finish(`Remote MCP server '${targetRemote.name}' is disabled.`, true);
        }
        const gateResult = await this.#approvalGate.gateAndAwaitApproval({
          userId: state.userId,
          threadId: state.threadId,
          runId: state.runId,
          toolName: 'cake_mcp_list_tools',
          requiredGrant: 'read',
          args,
          agentGrants: ['read', 'write', 'execute'],
          mode: currentMode,
          permissionMode: currentPermissionMode,
          isGuest: false,
          signal: state.abortController.signal,
        });
        if (!gateResult.approved) {
          return finish(gateResult.reason, true);
        }
        try {
          const withToken = await this.#store.getRemoteMcpServerWithToken(
            state.userId,
            targetRemote.id,
          );
          const authToken = withToken?.encryptedAuthToken
            ? decryptSecret(this.#masterKey, state.userId, withToken.encryptedAuthToken)
            : undefined;
          const remoteTools = await listRemoteMcpTools({
            url: targetRemote.url,
            authToken,
            fetchFn: this.#mcpFetchFn,
            signal: state.abortController.signal,
          });
          const tools = remoteTools.map((t) => ({
            ...t,
            serverId: targetRemote.id,
            serverName: targetRemote.name,
            source: 'remote' as const,
          }));
          return await finish(JSON.stringify({ tools }), false);
        } catch (err) {
          return finish(err instanceof Error ? err.message : String(err), true);
        }
      }
    }

    const workerOnline =
      workerId !== null && this.#workerGateway.isWorkerOnline(state.userId, workerId);
    const worker =
      workerId && workerOnline ? await this.#store.getWorker(state.userId, workerId) : undefined;
    const workerMcpAllowed =
      worker !== undefined &&
      worker.localPolicy.allowLocalMcpBridge &&
      worker.permissions.mcp !== 'off';

    if (enabledRemoteServers.length === 0) {
      if (!workerId || !workerOnline || !worker) {
        return finish('No online worker environment is attached to this thread.', true);
      }
      const gateResult = await this.#approvalGate.gateAndAwaitApproval({
        userId: state.userId,
        threadId: state.threadId,
        runId: state.runId,
        toolName: 'cake_mcp_list_tools',
        requiredGrant: 'read',
        args,
        agentGrants: ['read', 'write', 'execute'],
        mode: currentMode,
        permissionMode: currentPermissionMode,
        isGuest: false,
        ...(!workerMcpAllowed ? { customPolicy: { denyTools: ['cake_mcp_list_tools'] } } : {}),
        signal: state.abortController.signal,
      });
      if (!gateResult.approved) {
        return finish(gateResult.reason, true);
      }
      try {
        const tools = await this.#workerGateway.listMcpTools(
          state.userId,
          workerId,
          args.serverId,
        );
        return await finish(JSON.stringify({ tools }), false);
      } catch (err) {
        return finish(err instanceof Error ? err.message : String(err), true);
      }
    }

    // At least one enabled remote MCP server exists (and optionally an online worker).
    const gateResult = await this.#approvalGate.gateAndAwaitApproval({
      userId: state.userId,
      threadId: state.threadId,
      runId: state.runId,
      toolName: 'cake_mcp_list_tools',
      requiredGrant: 'read',
      args,
      agentGrants: ['read', 'write', 'execute'],
      mode: currentMode,
      permissionMode: currentPermissionMode,
      isGuest: false,
      signal: state.abortController.signal,
    });
    if (!gateResult.approved) {
      return finish(gateResult.reason, true);
    }

    const combinedTools: unknown[] = [];
    const errors: Array<{ readonly serverId: string; readonly serverName: string; readonly error: string }> = [];

    if (!args.serverId) {
      for (const remote of enabledRemoteServers) {
        try {
          const withToken = await this.#store.getRemoteMcpServerWithToken(state.userId, remote.id);
          const authToken = withToken?.encryptedAuthToken
            ? decryptSecret(this.#masterKey, state.userId, withToken.encryptedAuthToken)
            : undefined;
          const remoteTools = await listRemoteMcpTools({
            url: remote.url,
            authToken,
            fetchFn: this.#mcpFetchFn,
            signal: state.abortController.signal,
          });
          for (const t of remoteTools) {
            combinedTools.push({
              ...t,
              serverId: remote.id,
              serverName: remote.name,
              source: 'remote',
            });
          }
        } catch (err) {
          errors.push({
            serverId: remote.id,
            serverName: remote.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    if (workerId && workerOnline && workerMcpAllowed) {
      try {
        const workerTools = await this.#workerGateway.listMcpTools(
          state.userId,
          workerId,
          args.serverId,
        );
        combinedTools.push(...workerTools);
      } catch (err) {
        if (args.serverId) {
          return finish(err instanceof Error ? err.message : String(err), true);
        }
      }
    } else if (args.serverId) {
      return finish(
        workerId && workerOnline
          ? 'Worker MCP bridge is disabled by policy.'
          : `MCP server '${args.serverId}' was not found and no online worker is attached.`,
        true,
      );
    }

    return finish(
      JSON.stringify({
        tools: combinedTools,
        ...(errors.length > 0 ? { errors } : {}),
      }),
      false,
    );
  }

  async #executeMcpCallTool(
    conversationId: ConversationId,
    callId: string,
    args: {
      serverId: string;
      toolName: string;
      args?: Record<string, unknown>;
      opId?: string;
    },
  ): Promise<ToolExecutionResult> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state) {
      return { output: [{ type: 'text', text: 'No active turn for conversation.' }], isError: true };
    }

    const remoteFound = await this.#store.getRemoteMcpServerWithToken(
      state.userId,
      args.serverId,
    );
    if (!remoteFound) {
      return this.#runWorkerCapabilityTool(conversationId, callId, {
        toolName: 'cake_mcp_call_tool',
        policyToolName: `mcp.${args.serverId}.${args.toolName}`,
        requiredGrant: 'execute',
        capability: 'mcp',
        requireApprovalWhenAsk: true,
        args,
        execute: async ({ state: innerState, workerId, currentMode }) => {
          const res = await this.#workerGateway.callMcpTool(innerState.userId, workerId, {
            serverId: args.serverId,
            toolName: args.toolName,
            args: args.args ?? {},
            mode: currentMode,
            permissionMode: 'yolo',
            ...(args.opId !== undefined ? { opId: args.opId } : {}),
          });
          const text =
            typeof res.output === 'string' ? res.output : JSON.stringify(res.output ?? null);
          return { text, isError: res.isError };
        },
      });
    }

    const startedMs = Date.now();
    await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_call', {
      runId: state.runId,
      callId,
      toolName: 'cake_mcp_call_tool',
      argsJson: canonicalJson(args),
    });

    const finish = async (text: string, isError: boolean): Promise<ToolExecutionResult> => {
      await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'tool_result', {
        runId: state.runId,
        callId,
        toolName: 'cake_mcp_call_tool',
        output: text,
        isError,
        durationMs: Date.now() - startedMs,
      });
      return {
        output: [{ type: 'text', text }],
        ...(isError ? { isError: true } : {}),
      };
    };

    if (state.isGuest) {
      return finish("Guest collaborators cannot invoke 'cake_mcp_call_tool'.", true);
    }

    if (!remoteFound.server.enabled) {
      return finish(`Remote MCP server '${remoteFound.server.name}' is disabled.`, true);
    }

    const thread = await this.#store.getThread(state.userId, state.threadId);
    const currentMode = thread?.mode ?? state.mode;
    const currentPermissionMode = thread?.permissionMode ?? state.permissionMode;
    const gateMode: AgentMode =
      state.isVerifyTurn && currentMode === 'plan' ? 'build' : currentMode;

    if (!effectiveGrants(['read', 'write', 'execute'], gateMode).includes('execute')) {
      return finish(
        `Mode '${currentMode}' does not grant 'execute' for tool 'cake_mcp_call_tool'.`,
        true,
      );
    }

    const policyToolName = `mcp.${args.serverId}.${args.toolName}`;
    const gateResult = await this.#approvalGate.gateAndAwaitApproval({
      userId: state.userId,
      threadId: state.threadId,
      runId: state.runId,
      toolName: policyToolName,
      requiredGrant: 'execute',
      args,
      agentGrants: ['read', 'write', 'execute'],
      mode: gateMode,
      permissionMode: currentPermissionMode,
      isGuest: false,
      customPolicy: { askTools: [policyToolName] },
      signal: state.abortController.signal,
    });

    if (!gateResult.approved) {
      return finish(gateResult.reason, true);
    }

    try {
      const authToken = remoteFound.encryptedAuthToken
        ? decryptSecret(this.#masterKey, state.userId, remoteFound.encryptedAuthToken)
        : undefined;
      const res = await callRemoteMcpTool({
        url: remoteFound.server.url,
        authToken,
        toolName: args.toolName,
        args: args.args,
        fetchFn: this.#mcpFetchFn,
        signal: state.abortController.signal,
      });
      return await finish(res.output, res.isError);
    } catch (err) {
      return finish(err instanceof Error ? err.message : String(err), true);
    }
  }

  #findStateByThread(userId: string, threadId: string): ActivePiTurnState | undefined {
    for (const state of this.#activeTurnsByConv.values()) {
      if (state.userId === userId && state.threadId === threadId && !state.settled) {
        return state;
      }
    }
    return undefined;
  }

  #injectKeyOption<TOpts extends { sessionId?: string; apiKey?: string }>(
    model: Model<Api>,
    options: TOpts | undefined,
  ): TOpts | undefined {
    const sessionId = options?.sessionId;
    if (!sessionId || model.provider === MOCK_PROVIDER_ID) {
      return options;
    }
    const apiKey = this.#sessionKeyCache.get(`${sessionId}:${model.provider}`);
    if (apiKey === undefined) {
      return options;
    }
    return { ...(options ?? {}), apiKey } as TOpts;
  }

  async #prepareRequestCredentials(
    conversationId: ConversationId,
    ctx: Context,
    readDoc: (
      doc: typeof ProviderDoc,
      id: ConversationId,
    ) => Promise<{ sessionId: string } | undefined>,
  ): Promise<void> {
    const state = this.#activeTurnsByConv.get(conversationId);
    if (!state || state.provider === MOCK_PROVIDER_ID) {
      return;
    }
    const providerDoc = await readDoc(ProviderDoc, conversationId);
    if (!providerDoc?.sessionId) {
      return;
    }
    state.providerSessionId = providerDoc.sessionId;
    if (state.internalProvider.startsWith('custom:')) {
      if (state.customEndpointEncryptedKey) {
        const plaintext = decryptSecret(
          this.#masterKey,
          state.userId,
          state.customEndpointEncryptedKey,
        );
        this.#sessionKeyCache.set(
          `${providerDoc.sessionId}:${state.internalProvider}`,
          plaintext,
        );
      } else if (state.customEndpointIsLocal) {
        this.#sessionKeyCache.set(
          `${providerDoc.sessionId}:${state.internalProvider}`,
          'local-no-key',
        );
      }
      return;
    }
    const encrypted = await this.#store.getEncryptedApiKey(state.userId, state.provider, ctx);
    if (encrypted) {
      const plaintext = decryptSecret(this.#masterKey, state.userId, encrypted.encryptedKey);
      this.#sessionKeyCache.set(`${providerDoc.sessionId}:${state.internalProvider}`, plaintext);
      return;
    }
    const sharedKey = await this.#store.getHubSharedKeyByProvider(state.provider, ctx);
    if (sharedKey && sharedKey.enabled) {
      const plaintext = decryptSecret(this.#masterKey, 'hub-shared', sharedKey.encryptedValue);
      this.#sessionKeyCache.set(`${providerDoc.sessionId}:${state.internalProvider}`, plaintext);
    }
  }

  async #handleRunEnd(end: RunEnd, api: RunEndApi, ctx: Context): Promise<void> {
    const state = this.#activeTurnsByConv.get(api.conversationId);
    if (!state || state.settled) {
      return;
    }

    const durationMs = Math.max(0, Date.now() - state.startedAtMs);

    let assistantMessage: AssistantMessage | undefined;
    if (end.kind === 'answered') {
      const entry = await api.entry(AssistantEntry, end.answer, ctx);
      const msg = entry?.model?.[0];
      if (msg?.role === 'assistant') {
        assistantMessage = msg;
      }
    } else if (end.last !== undefined) {
      const entry = await api.entry(AssistantEntry, end.last, ctx);
      const msg = entry?.model?.[0];
      if (msg?.role === 'assistant') {
        assistantMessage = msg;
      }
    }

    const tokensIn = assistantMessage?.usage.input ?? 0;
    const tokensCacheRead = assistantMessage?.usage.cacheRead ?? 0;
    const tokensOut = assistantMessage?.usage.output ?? 0;
    const costUsd = assistantMessage?.usage.cost.total ?? 0;

    let outcome: RunOutcome;
    let errorMessage: string | undefined;

    if (end.kind === 'answered') {
      outcome = 'pass';
    } else if (end.reason === 'aborted') {
      outcome = state.abortReason === 'paused' ? 'paused' : 'cancelled';
    } else {
      outcome = 'fail';
      errorMessage = end.detail ?? `Run failed (${end.reason})`;
    }

    await this.#finalizeRun(state, {
      outcome,
      durationMs,
      tokensIn,
      tokensCacheRead,
      tokensOut,
      costUsd,
      assistantMessage,
      errorMessage,
      answerEntryId: end.kind === 'answered' ? end.answer : undefined,
      runEndApi: api,
      ctx,
    });
  }

  async #findFallbackModelRef(
    userId: string,
    failedProvider: string,
  ): Promise<ResolvedModelRef | undefined> {
    const userKeys = await this.#store.listApiKeys(userId);
    const keyByProvider = new Map(userKeys.map((k) => [k.provider, k]));
    const orderedKeys = [
      ...AUTO_PROVIDER_PRIORITY.map((p) => keyByProvider.get(p)).filter(
        (k): k is NonNullable<typeof k> => k !== undefined,
      ),
      ...userKeys.filter(
        (k) => !(AUTO_PROVIDER_PRIORITY as readonly string[]).includes(k.provider),
      ),
    ];

    for (const key of orderedKeys) {
      if (key.provider === failedProvider || key.provider === MOCK_PROVIDER_ID) {
        continue;
      }
      const defaultId = DEFAULT_PROVIDER_MODELS[key.provider];
      if (defaultId && this.#baseModels.getModel(key.provider, defaultId)) {
        return { provider: key.provider, modelId: defaultId };
      }
      const firstModel = this.#baseModels.getModels(key.provider)[0];
      if (firstModel) {
        return { provider: key.provider, modelId: firstModel.id };
      }
    }
    return undefined;
  }

  async #executeFailoverTurn(
    prevState: ActivePiTurnState,
    fallbackModel: string,
  ): Promise<void> {
    const retryRes = await this.#startTurnInternal({
      userId: prevState.userId,
      threadId: prevState.threadId,
      text: prevState.promptText,
      mode: prevState.mode,
      model: fallbackModel,
      taskType: prevState.taskType,
      parentRunId: prevState.parentRunId ?? undefined,
      rootRunId: prevState.rootRunId,
      depth: prevState.depth,
      isGuest: prevState.isGuest,
      failoverAttempted: true,
      isVerifyTurnOverride: prevState.isVerifyTurn,
      fromFailover: true,
      existingUserEvent: {
        seq: 0,
        threadId: prevState.threadId,
        timestamp: new Date().toISOString(),
        type: 'user_message',
        payload: {
          messageId: `msg_${crypto.randomUUID()}`,
          text: prevState.promptText,
        },
      },
    });
    if (!retryRes.failedImmediately) {
      const retryState = this.#findStateByRunId(retryRes.runId);
      if (retryState && !retryState.settled) {
        await retryState.settledPromise;
      }
    }
  }

  async #finalizeRun(
    state: ActivePiTurnState,
    summary: {
      readonly outcome: RunOutcome;
      readonly durationMs: number;
      readonly tokensIn: number;
      readonly tokensCacheRead: number;
      readonly tokensOut: number;
      readonly costUsd: number;
      readonly assistantMessage: AssistantMessage | undefined;
      readonly errorMessage: string | undefined;
      readonly answerEntryId?: EntryId | undefined;
      readonly runEndApi?: RunEndApi | undefined;
      readonly ctx?: Context | undefined;
    },
  ): Promise<void> {
    if (state.settled) {
      return;
    }
    state.settled = true;

    if (state.providerSessionId) {
      this.#sessionKeyCache.delete(`${state.providerSessionId}:${state.internalProvider}`);
    }
    await state.watch?.stop().catch(() => undefined);
    this.#activeTurnsByConv.delete(state.piConvId);

    let willFailover = false;
    let handedOffToSteerRun = false;

    try {
      if (summary.assistantMessage) {
        const thinking = extractThinkingFromAssistant(summary.assistantMessage);
        if (thinking) {
          await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'thought', {
            runId: state.runId,
            text: thinking,
            model: `${state.provider}/${state.modelId}`,
            durationMs: summary.durationMs,
            costUsd: summary.costUsd,
          });
        }

        const text = extractTextFromAssistant(summary.assistantMessage);
        if (text) {
          await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'assistant_message', {
            runId: state.runId,
            messageId: state.assistantMessageId,
            text,
            model: `${state.provider}/${state.modelId}`,
          });
        }
      }

      let finalOutcome: RunOutcome = summary.outcome;
      let verificationTier: VerificationTier = 'unverified';
      let verifiedBy: string | null = null;
      let finalErrorMessage = summary.errorMessage;

      const currentThread = await this.#store.getThread(state.userId, state.threadId);
      const workerId = currentThread?.environmentId ?? null;
      const workspacePath = await this.#resolveWorkspacePath(state.userId, currentThread);
      const workerOnline =
        workerId !== null && this.#workerGateway.isWorkerOnline(state.userId, workerId);

      if (state.mode === 'build' && finalOutcome === 'pass' && workerId && workerOnline) {
        try {
          const hookRes = await this.#workerGateway.runHook(state.userId, workerId, {
            hook: 'stopCheck',
            ...(workspacePath !== undefined ? { workspacePath } : {}),
          });
          if (hookRes.ran && hookRes.result) {
            verificationTier = 'deterministic';
            verifiedBy = `hook:stopCheck:exit-${hookRes.result.exitCode}`;
            if (!hookRes.result.passed) {
              finalOutcome = 'fail';
              const trimmed = hookRes.result.output.trim();
              finalErrorMessage = trimmed
                ? `stopCheck hook failed (exit ${hookRes.result.exitCode}): ${trimmed.slice(0, 500)}`
                : `stopCheck hook failed (exit ${hookRes.result.exitCode}).`;
            }
          }
        } catch {
          // Non-fatal if worker does not configure or support stopCheck hook.
        }
      }

      const logEntry: RunLogEntry = {
        runId: state.runId,
        timestamp: new Date().toISOString(),
        threadId: state.threadId,
        userId: state.userId,
        projectId: state.projectId,
        parentRunId: state.parentRunId,
        depth: state.depth,
        taskType: state.taskType,
        agent: 'pi',
        model: `${state.provider}/${state.modelId}`,
        environment: state.environment,
        mode: state.mode,
        durationMs: summary.durationMs,
        tokensIn: summary.tokensIn,
        tokensCacheRead: summary.tokensCacheRead,
        tokensOut: summary.tokensOut,
        costUsd: summary.costUsd,
        outcome: finalOutcome,
        verificationTier,
        verifiedBy,
        lessonsApplied: state.lessonsApplied,
      };
      // Commit durable run log BEFORE emitting terminal event so subscribers always observe persisted metrics.
      await this.#runsLogger.recordRun(logEntry);

      if (
        finalOutcome === 'fail' &&
        !state.failoverAttempted &&
        state.abortReason === null &&
        !this.#eventHub.isPausedAll(state.userId) &&
        isTransientRateLimitOrOverloadError(finalErrorMessage)
      ) {
        const fallback = await this.#findFallbackModelRef(state.userId, state.provider);
        if (fallback) {
          const fallbackModel = `${fallback.provider}/${fallback.modelId}`;
          await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'thought', {
            runId: state.runId,
            text: `Rate limited on ${state.provider} — falling back to ${fallbackModel}...`,
            model: `${state.provider}/${state.modelId}`,
            durationMs: summary.durationMs,
            costUsd: summary.costUsd,
          });

          willFailover = true;
          this.#startingThreads.add(state.threadId);
          this.#eventHub.removeActiveRun(state.runId);

          setImmediate(() => {
            void this.#executeFailoverTurn(state, fallbackModel)
              .catch(async (err) => {
                const errMsg = err instanceof Error ? err.message : String(err);
                await this.#store
                  .updateThread(state.userId, state.threadId, { status: 'failed' })
                  .catch(() => undefined);
                await this.#eventHub
                  .emitThreadEvent(state.userId, state.threadId, 'run_failed', {
                    runId: state.runId,
                    error: errMsg,
                  })
                  .catch(() => undefined);
              })
              .finally(() => {
                this.#startingThreads.delete(state.threadId);
                if (state.depth === 0) {
                  this.#subagentTreeSpawns.delete(state.rootRunId);
                }
                state.resolveSettled();
              });
          });
          return;
        }
      }

      if (
        !state.isGuest &&
        this.#knowledgeTree &&
        (finalOutcome === 'pass' || finalOutcome === 'fail') &&
        state.lessonsApplied.length > 0
      ) {
        for (const lessonId of state.lessonsApplied) {
          if (lessonId.startsWith('skill:')) {
            continue;
          }
          try {
            const lesson = await this.#knowledgeTree.getLesson(state.userId, lessonId);
            if (lesson && lesson.status === 'testing') {
              await this.#knowledgeTree.mutateLesson(state.userId, lesson.id, {
                action: 'test',
                trial: {
                  arm: 'with_lesson',
                  passed: finalOutcome === 'pass',
                  durationMs: summary.durationMs,
                  costUsd: summary.costUsd,
                },
              });
            }
          } catch {
            // Non-fatal: never fail a run if lesson trial recording fails.
          }
        }
      }

      if (finalOutcome === 'paused') {
        await this.#store.updateThread(state.userId, state.threadId, { status: 'paused' });
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_paused', {
          runId: state.runId,
          reason: 'Paused via Pause All',
        });
      } else if (finalOutcome === 'fail') {
        const errText = finalErrorMessage ?? 'Run failed';
        await this.#store.updateThread(state.userId, state.threadId, { status: 'failed' });
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_failed', {
          runId: state.runId,
          error: errText,
        });
        void this.#webPush
          ?.notify(state.userId, 'run_failed', {
            threadId: state.threadId,
            title: 'Run failed',
            body: errText,
          })
          .catch(() => undefined);
      } else {
        if (state.mode === 'build' && finalOutcome === 'pass' && workerId && workerOnline) {
          try {
            const priorEvents = await this.#store.listThreadEvents(state.userId, state.threadId);
            const turnNumber =
              priorEvents.filter((evt) => evt.type === 'run_completed').length + 1;
            const latestSeq = priorEvents.at(-1)?.seq ?? 0;
            await this.#workerGateway.takeSnapshot(state.userId, workerId, {
              label: `Turn ${turnNumber}`,
              threadId: state.threadId,
              turnNumber,
              eventSeq: latestSeq,
              ...(workspacePath !== undefined ? { workspacePath } : {}),
            });
          } catch {
            // Non-fatal: never fail a build turn if snapshot or git is unavailable.
          }
        }

        const nextStatus =
          state.planProposed && finalOutcome === 'pass' ? 'needs-you' : 'finished';
        await this.#store.updateThread(state.userId, state.threadId, { status: nextStatus });
        await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_completed', {
          runId: state.runId,
          outcome: finalOutcome,
          durationMs: summary.durationMs,
          costUsd: summary.costUsd,
        });
        if (finalOutcome === 'pass' && !state.planProposed) {
          const textPreview = summary.assistantMessage
            ? extractTextFromAssistant(summary.assistantMessage).trim().slice(0, 200)
            : '';
          void this.#webPush
            ?.notify(state.userId, 'run_completed', {
              threadId: state.threadId,
              title: 'Run completed',
              body:
                textPreview ||
                `Completed in ${Math.max(1, Math.round(summary.durationMs / 1000))}s`,
            })
            .catch(() => undefined);
        }
      }

      // Reconcile any mid-turn steer submissions or fallback follow-ups once run 1's events are persisted.
      if (state.abortReason === null && !this.#eventHub.isPausedAll(state.userId)) {
        const steerCtx = summary.ctx ?? BACKGROUND_CONTEXT;
        let activeContinuationRegistered = false;

        for (const steer of state.pendingSteers) {
          try {
            const subStatus = await steer.submission.status(steerCtx);
            if (
              subStatus.status === 'done' &&
              summary.answerEntryId !== undefined &&
              subStatus.answer === summary.answerEntryId
            ) {
              // Already answered inside run 1 (e.g. placed at postTools boundary).
              continue;
            }
            if (subStatus.status === 'unanswered') {
              state.queuedFollowUps.push({
                text: steer.text,
                authorName: steer.authorName,
                userEvent: steer.userEvent,
              });
              continue;
            }
            if (subStatus.status === 'done' && subStatus.answer !== summary.answerEntryId) {
              // pi-durable already completed the steered continuation run; emit its persisted events in order.
              const steerRunId = `run_${crypto.randomUUID()}`;
              const steerMsgId = `msg_${crypto.randomUUID()}`;
              await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_started', {
                runId: steerRunId,
                agentEngine: 'pi',
                model: `${state.provider}/${state.modelId}`,
                mode: state.mode,
              });
              const entry =
                summary.runEndApi && subStatus.answer !== undefined
                  ? await summary.runEndApi.entry(AssistantEntry, subStatus.answer, steerCtx)
                  : undefined;
              const msg = entry?.model?.[0];
              if (msg?.role === 'assistant') {
                const thinking = extractThinkingFromAssistant(msg);
                if (thinking) {
                  await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'thought', {
                    runId: steerRunId,
                    text: thinking,
                    model: `${state.provider}/${state.modelId}`,
                  });
                }
                const txt = extractTextFromAssistant(msg);
                if (txt) {
                  await this.#eventHub.emitThreadEvent(
                    state.userId,
                    state.threadId,
                    'assistant_message',
                    {
                      runId: steerRunId,
                      messageId: steerMsgId,
                      text: txt,
                      model: `${state.provider}/${state.modelId}`,
                    },
                  );
                }
              }
              await this.#runsLogger.recordRun({
                runId: steerRunId,
                timestamp: new Date().toISOString(),
                threadId: state.threadId,
                userId: state.userId,
                projectId: state.projectId,
                parentRunId: state.parentRunId,
                depth: state.depth,
                taskType: state.taskType,
                agent: 'pi',
                model: `${state.provider}/${state.modelId}`,
                environment: state.environment,
                mode: state.mode,
                durationMs: 0,
                tokensIn: msg?.role === 'assistant' ? msg.usage.input : 0,
                tokensCacheRead: msg?.role === 'assistant' ? msg.usage.cacheRead : 0,
                tokensOut: msg?.role === 'assistant' ? msg.usage.output : 0,
                costUsd: msg?.role === 'assistant' ? msg.usage.cost.total : 0,
                outcome: 'pass',
                verificationTier: 'unverified',
                verifiedBy: null,
                lessonsApplied: state.lessonsApplied,
              });
              await this.#store.updateThread(state.userId, state.threadId, { status: 'finished' });
              await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_completed', {
                runId: steerRunId,
                outcome: 'pass',
                durationMs: 0,
                costUsd: msg?.role === 'assistant' ? msg.usage.cost.total : 0,
              });
              continue;
            }

            if (
              !activeContinuationRegistered &&
              (subStatus.status === 'placed' || subStatus.status === 'queued')
            ) {
              const conv = await this.#harness.conversation(state.piConvId, steerCtx);
              if (conv) {
                activeContinuationRegistered = true;
                handedOffToSteerRun = true;
                const steerRunId = `run_${crypto.randomUUID()}`;
                let resolveNext = (): void => {};
                const nextSettledPromise = new Promise<void>((resolve) => {
                  resolveNext = resolve;
                });
                const nextState: ActivePiTurnState = {
                  runId: steerRunId,
                  rootRunId: state.rootRunId,
                  userId: state.userId,
                  threadId: state.threadId,
                  title: state.title,
                  projectId: state.projectId,
                  parentRunId: state.parentRunId,
                  depth: state.depth,
                  taskType: state.taskType,
                  lessonsApplied: state.lessonsApplied,
                  piConvId: state.piConvId,
                  provider: state.provider,
                  internalProvider: state.internalProvider,
                  modelId: state.modelId,
                  customEndpointEncryptedKey: state.customEndpointEncryptedKey,
                  customEndpointIsLocal: state.customEndpointIsLocal,
                  mode: state.mode,
                  permissionMode: state.permissionMode,
                  isGuest: state.isGuest,
                  isVerifyTurn: state.isVerifyTurn,
                  failoverAttempted: false,
                  promptText: steer.text,
                  environment: state.environment,
                  startedAtMs: Date.now(),
                  assistantMessageId: `msg_${crypto.randomUUID()}`,
                  abortController: new AbortController(),
                  doomLoopBreaker: new DoomLoopBreaker(),
                  pendingSteers: [],
                  queuedFollowUps: [],
                  streamedTextLen: 0,
                  lastStreamMsgTimestamp: undefined,
                  emittedEntryIds: state.emittedEntryIds,
                  watch: undefined,
                  abortReason: null,
                  planProposed: false,
                  settled: false,
                  providerSessionId: undefined,
                  resolveSettled: resolveNext,
                  settledPromise: nextSettledPromise,
                };
                this.#activeTurnsByConv.set(state.piConvId, nextState);
                await this.#attachTurnWatch(conv, nextState);
                await this.#store.updateThread(state.userId, state.threadId, { status: 'running' });
                await this.#eventHub.emitThreadEvent(state.userId, state.threadId, 'run_started', {
                  runId: steerRunId,
                  agentEngine: 'pi',
                  model: `${state.provider}/${state.modelId}`,
                  mode: state.mode,
                });
                this.#eventHub.removeActiveRun(state.runId);
                this.#eventHub.registerActiveRun({
                  runId: steerRunId,
                  userId: state.userId,
                  threadId: state.threadId,
                  title: state.title,
                  status: 'running',
                  step: `Streaming ${state.modelId}`,
                  startedAt: new Date(nextState.startedAtMs).toISOString(),
                  pausedAt: null,
                  abortController: nextState.abortController,
                });
                if (state.depth === 0) {
                  this.#subagentTreeSpawns.delete(state.rootRunId);
                }
                state.resolveSettled();
              }
            }
          } catch {
            // Non-fatal; fallback queue handles missed steers.
          }
        }

        if (!handedOffToSteerRun && state.queuedFollowUps.length > 0) {
          const followUps = state.queuedFollowUps.splice(0);
          const firstFollowUp = followUps[0]!;
          const combinedText = followUps.map((f) => f.text).join('\n\n');
          handedOffToSteerRun = true;
          this.#startingThreads.add(state.threadId);
          this.#eventHub.removeActiveRun(state.runId);
          setImmediate(() => {
            void this.#startTurnInternal({
              userId: state.userId,
              threadId: state.threadId,
              text: combinedText,
              authorName: firstFollowUp.authorName,
              mode: state.mode,
              model: `${state.provider}/${state.modelId}`,
              taskType: state.taskType,
              parentRunId: state.parentRunId ?? undefined,
              rootRunId: state.rootRunId,
              depth: state.depth,
              isGuest: state.isGuest,
              fromFailover: true,
              existingUserEvent: firstFollowUp.userEvent,
            })
              .catch(() => undefined)
              .finally(() => {
                this.#startingThreads.delete(state.threadId);
                if (state.depth === 0) {
                  this.#subagentTreeSpawns.delete(state.rootRunId);
                }
                state.resolveSettled();
              });
          });
        }
      }
    } finally {
      if (!willFailover && !handedOffToSteerRun) {
        if (state.depth === 0) {
          this.#subagentTreeSpawns.delete(state.rootRunId);
        }
        this.#eventHub.removeActiveRun(state.runId);
        state.resolveSettled();
      }
    }
  }
}

export type { EntryId };
