import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CombinedAutocompleteProvider,
  Container,
  Editor,
  Key,
  Loader,
  Markdown,
  matchesKey,
  ProcessTerminal,
  SelectList,
  Spacer,
  Text,
  TruncatedText,
  TuiAltScreen,
  TuiMainScreen,
  type Component,
  type OverlayHandle,
  type SelectItem,
  type SlashCommand,
  type Terminal,
  type TUI,
} from '@earendil-works/pi-tui';
import type {
  ActiveRunSummary,
  AgentMode,
  ApprovalRecord,
  CustomEndpointRecord,
  SkillSummary,
  ThreadEvent,
  ThreadRecord,
  WorkerRecord,
} from '@cake/shared';
import {
  normalizeAgentEngine,
  parseModelPatchSpec,
  resolveWorkerByNameOrId,
  type CakeHubClient,
} from './client.js';
import {
  ansi,
  buildEditorTheme,
  buildMarkdownTheme,
  buildSelectListTheme,
  copyToClipboardOsc52,
  formatUnifiedDiff,
} from './theme.js';
import { isTmuxLayout, TmuxMultiplexer, type TmuxLayout } from './tmux.js';

const MODE_ORDER: readonly AgentMode[] = ['ask', 'plan', 'build'];

function nextAgentMode(current: AgentMode): AgentMode {
  const idx = MODE_ORDER.indexOf(current);
  return MODE_ORDER[(idx + 1) % MODE_ORDER.length] ?? 'ask';
}

function formatModeBadge(mode: AgentMode): string {
  switch (mode) {
    case 'ask':
      return ansi.cyan(ansi.bold('Ask'));
    case 'plan':
      return ansi.yellow(ansi.bold('Plan'));
    case 'build':
      return ansi.green(ansi.bold('Build'));
  }
}

function compactText(raw: string, maxLen = 72): string {
  const single = raw.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) {
    return single;
  }
  return `${single.slice(0, Math.max(1, maxLen - 1))}…`;
}

function prettyJsonOrRaw(raw: string, maxLen = 2000): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const formatted = JSON.stringify(parsed, null, 2);
    return formatted.length > maxLen ? `${formatted.slice(0, maxLen)}…` : formatted;
  } catch {
    return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
  }
}

interface PendingApprovalItem {
  id: string;
  threadId: string;
  toolName: string;
  argsJson: string;
  callHash: string;
  reason: string;
}

type TranscriptEntry =
  | { kind: 'event'; event: ThreadEvent }
  | { kind: 'notice'; title: string; body: string; isMarkdown?: boolean; isError?: boolean };

export interface ModelPickerOption {
  id: string;
  label: string;
  agentEngine: string;
  model: string;
  description: string;
}

export const DEFAULT_TUI_MODEL_OPTIONS: readonly ModelPickerOption[] = [
  {
    id: 'pi:auto',
    label: 'Pi · Auto',
    agentEngine: 'pi',
    model: 'auto',
    description: 'pi / auto',
  },
  {
    id: 'opencode-go:deepseek-v4.1-flash',
    label: 'OpenCode Go · DeepSeek V4.1 Flash',
    agentEngine: 'pi',
    model: 'opencode-go/deepseek-v4.1-flash',
    description: 'opencode-go/deepseek-v4.1-flash',
  },
  {
    id: 'pi:claude-sonnet-5-6',
    label: 'Pi · Claude Sonnet 5.6',
    agentEngine: 'pi',
    model: 'anthropic/claude-sonnet-5-6',
    description: 'anthropic/claude-sonnet-5-6',
  },
  {
    id: 'pi:claude-opus-5-6',
    label: 'Pi · Claude Opus 5.6',
    agentEngine: 'pi',
    model: 'anthropic/claude-opus-5-6',
    description: 'anthropic/claude-opus-5-6',
  },
  {
    id: 'pi:gpt-5.4',
    label: 'Pi · GPT-5.4',
    agentEngine: 'pi',
    model: 'openai/gpt-5.4',
    description: 'openai/gpt-5.4',
  },
  {
    id: 'pi:gemini-3.6-flash',
    label: 'Pi · Gemini 3.6 Flash',
    agentEngine: 'pi',
    model: 'google/gemini-3.6-flash',
    description: 'google/gemini-3.6-flash',
  },
  {
    id: 'pi:deepseek-flash',
    label: 'Pi · DeepSeek Flash',
    agentEngine: 'pi',
    model: 'deepseek/deepseek-flash',
    description: 'deepseek/deepseek-flash',
  },
];

/**
 * Builds combined `/models` picker options from default Pi/OpenCode Go models,
 * configured custom endpoints, and detected ACP CLIs on the selected worker.
 */
export function buildModelPickerOptions(opts: {
  endpoints?: readonly CustomEndpointRecord[] | undefined;
  worker?: WorkerRecord | null | undefined;
} = {}): ModelPickerOption[] {
  const options: ModelPickerOption[] = [...DEFAULT_TUI_MODEL_OPTIONS];

  for (const ep of opts.endpoints ?? []) {
    const prefix = ep.isLocal ? 'Local' : ep.name;
    for (const model of ep.models) {
      const trimmed = model.trim();
      if (!trimmed) {
        continue;
      }
      options.push({
        id: `endpoint:${ep.id}:${trimmed}`,
        label: `${prefix} · ${trimmed}`,
        agentEngine: ep.providerId,
        model: trimmed,
        description: `${ep.providerId}/${trimmed}`,
      });
    }
  }

  if (opts.worker) {
    for (const acp of opts.worker.acpAgents) {
      if (!acp.available) {
        continue;
      }
      options.push({
        id: `acp:${acp.id}`,
        label: `${acp.label || acp.id} (Local CLI)`,
        agentEngine: `acp:${acp.id}`,
        model: 'auto',
        description: `acp:${acp.id} · ${opts.worker.name} [${opts.worker.status}]`,
      });
    }
  }

  return options;
}

export interface PrintModeOptions {
  client: CakeHubClient;
  prompt: string;
  threadId?: string | undefined;
  env?: string | undefined;
  worktree?: boolean | undefined;
  mode?: AgentMode | undefined;
  agentEngine?: string | undefined;
  model?: string | undefined;
  stdout?: Pick<NodeJS.WriteStream, 'write'> | undefined;
  stderr?: Pick<NodeJS.WriteStream, 'write'> | undefined;
  signal?: AbortSignal | undefined;
}

/**
 * Runs headless `-p / --print` mode: sends one prompt, streams `assistant_delta` to stdout,
 * writes completion/error metadata to stderr, and returns exit code 0 (pass), 1 (fail), or 2 (paused).
 */
export async function runPrintMode(options: PrintModeOptions): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;

  let threadId = options.threadId;
  let afterSeq = 0;

  if (threadId) {
    const detail = await options.client.getThread(threadId);
    for (const evt of detail.events) {
      if (evt.seq > afterSeq) {
        afterSeq = evt.seq;
      }
    }
    if (options.agentEngine !== undefined && detail.thread.agentEngine !== options.agentEngine) {
      await options.client.updateThread(threadId, { agentEngine: options.agentEngine });
    }
  } else {
    let environmentId: string | undefined;
    let environmentLabel: string | undefined;
    if (options.env !== undefined) {
      const workers = await options.client.listWorkers();
      const matched = resolveWorkerByNameOrId(workers, options.env);
      if (!matched) {
        stderr.write(`[cake] No paired worker matched "${options.env}".\n`);
        return 1;
      }
      environmentId = matched.id;
      environmentLabel = matched.name;
    } else if (options.worktree) {
      stderr.write('[cake] --worktree requires --env <worker>.\n');
      return 1;
    }

    const created = await options.client.createThread({
      ...(environmentId !== undefined ? { environmentId, environmentLabel } : {}),
      ...(options.worktree ? { useWorktree: true } : {}),
      ...(options.mode !== undefined ? { mode: options.mode } : {}),
      ...(options.agentEngine !== undefined ? { agentEngine: options.agentEngine } : {}),
      ...(options.model !== undefined ? { model: options.model } : {}),
    });
    threadId = created.thread.id;
  }

  const abortController = new AbortController();
  const onExternalAbort = (): void => {
    abortController.abort();
  };
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  let targetRunId: string | undefined;
  let streamedAnyDelta = false;
  let wroteOutput = false;
  let settled = false;

  const donePromise = new Promise<number>((resolve) => {
    const finish = (code: number): void => {
      if (settled) {
        return;
      }
      settled = true;
      abortController.abort();
      resolve(code);
    };

    void options.client
      .connectEvents({
        afterSeq,
        threadId,
        signal: abortController.signal,
        reconnectDelayMs: 250,
        onError: (err) => {
          if (!abortController.signal.aborted && !settled) {
            stderr.write(`[cake] stream warning: ${err.message}\n`);
          }
        },
        onEvent: (eventName, data) => {
          if (eventName !== 'thread_event' || typeof data !== 'object' || data === null) {
            return;
          }
          const event = data as ThreadEvent;
          if (event.threadId !== threadId || event.seq <= afterSeq) {
            return;
          }

          switch (event.type) {
            case 'assistant_delta': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              streamedAnyDelta = true;
              wroteOutput = true;
              stdout.write(event.payload.delta);
              break;
            }
            case 'assistant_message': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              if (!streamedAnyDelta && event.payload.text) {
                wroteOutput = true;
                stdout.write(event.payload.text);
              }
              break;
            }
            case 'approval_requested': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              stderr.write(
                `\n[cake] approval required for ${event.payload.toolName}: ${event.payload.reason}\n`,
              );
              finish(1);
              break;
            }
            case 'run_paused': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              if (wroteOutput) {
                stdout.write('\n');
              }
              stderr.write('[cake] run paused\n');
              finish(2);
              break;
            }
            case 'run_completed': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              if (wroteOutput) {
                stdout.write('\n');
              }
              stderr.write(
                `[cake] ${event.payload.outcome} (${event.payload.durationMs}ms, $${event.payload.costUsd.toFixed(4)})\n`,
              );
              finish(event.payload.outcome === 'pass' ? 0 : 1);
              break;
            }
            case 'run_failed': {
              if (targetRunId && event.payload.runId !== targetRunId) {
                return;
              }
              if (wroteOutput) {
                stdout.write('\n');
              }
              stderr.write(`[cake] failed: ${event.payload.error}\n`);
              finish(1);
              break;
            }
            default:
              break;
          }
        },
      })
      .catch((err: unknown) => {
        if (!settled) {
          const message = err instanceof Error ? err.message : String(err);
          stderr.write(`[cake] stream error: ${message}\n`);
          finish(1);
        }
      });

    void options.client
      .sendMessage(threadId, options.prompt, {
        ...(options.mode !== undefined ? { mode: options.mode } : {}),
        ...(options.model !== undefined ? { model: options.model } : {}),
      })
      .then((res) => {
        if (res.runId) {
          targetRunId = res.runId;
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        stderr.write(`[cake] send failed: ${message}\n`);
        finish(1);
      });
  });

  try {
    return await donePromise;
  } finally {
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export interface CakeTuiAppOptions {
  client: CakeHubClient;
  initialThreadId?: string | undefined;
  initialEnv?: string | undefined;
  initialWorktree?: boolean | undefined;
  initialMode?: AgentMode | undefined;
  initialAgentEngine?: string | undefined;
  initialModel?: string | undefined;
  initialPrompt?: string | undefined;
  mini?: boolean | undefined;
  autoExit?: boolean | undefined;
  altScreen?: boolean | undefined;
  tmuxEnabled?: boolean | undefined;
  tmuxLayout?: TmuxLayout | undefined;
  terminal?: Terminal | undefined;
}

/**
 * Interactive Cake v2 Terminal UI built on `@earendil-works/pi-tui`.
 * Supports full workspace mode and lightweight `--mini` tmux pane mode.
 */
export class CakeTuiApp {
  readonly #client: CakeHubClient;
  readonly #mini: boolean;
  readonly #autoExit: boolean;
  readonly #altScreen: boolean;
  readonly #terminal: Terminal;
  readonly #tui: TUI;
  readonly #tmux: TmuxMultiplexer;
  readonly #markdownTheme = buildMarkdownTheme();
  readonly #selectListTheme = buildSelectListTheme();

  readonly #headerContainer = new Container();
  readonly #transcriptContainer = new Container();
  readonly #loaderRow = new Container();
  readonly #approvalContainer = new Container();
  readonly #subagentsContainer = new Container();
  readonly #footerContainer = new Container();
  readonly #loader: Loader;
  readonly #editor: Editor | null;

  #threads: ThreadRecord[] = [];
  #workers: WorkerRecord[] = [];
  #customEndpoints: CustomEndpointRecord[] = [];
  #skills: SkillSummary[] = [];
  #activeRuns: ActiveRunSummary[] = [];
  #pausedAll = false;
  #selectedEnvironment: { id: string | null; label: string | null } | null = null;

  #currentThread: ThreadRecord | null = null;
  #entries: TranscriptEntry[] = [];
  #pendingApprovals: PendingApprovalItem[] = [];
  #siblingApprovalThreads = new Map<string, Set<string>>();
  #approvalDetailsExpanded = false;
  #verboseDetails = false;
  #lastAssistantText = '';
  #sessionCostUsd = 0;
  #afterSeq = 0;

  #streamingMarkdown = new Map<string, { component: Markdown; text: string }>();
  #overlayHandle: OverlayHandle | null = null;
  #sseAbort: AbortController | null = null;
  #inputUnsub: (() => void) | null = null;
  #stopped = false;
  #exitCode = 0;
  #resolveDone: ((code: number) => void) | null = null;
  readonly #initialEnv: string | undefined;
  readonly #initialWorktree: boolean;
  readonly #initialMode: AgentMode | undefined;
  readonly #initialAgentEngine: string | undefined;
  readonly #initialModel: string | undefined;
  readonly #initialPrompt: string | undefined;
  readonly #initialThreadId: string | undefined;

  constructor(options: CakeTuiAppOptions) {
    this.#client = options.client;
    this.#mini = options.mini ?? false;
    this.#autoExit = options.autoExit ?? false;
    this.#altScreen = options.altScreen ?? false;
    this.#initialThreadId = options.initialThreadId;
    this.#initialEnv = options.initialEnv;
    this.#initialWorktree = options.initialWorktree ?? false;
    this.#initialMode = options.initialMode;
    this.#initialAgentEngine = options.initialAgentEngine;
    this.#initialModel = options.initialModel;
    this.#initialPrompt = options.initialPrompt;

    this.#terminal = options.terminal ?? new ProcessTerminal();
    this.#tui = this.#altScreen
      ? new TuiAltScreen(this.#terminal, true)
      : new TuiMainScreen(this.#terminal, true);

    const localCliPath = fileURLToPath(new URL('./cli.js', import.meta.url));
    const hasLocalCli = fs.existsSync(localCliPath);

    this.#tmux = new TmuxMultiplexer({
      enabled: this.#mini ? false : (options.tmuxEnabled ?? true),
      layout: options.tmuxLayout ?? 'main-vertical',
      hubUrl: this.#client.hubUrl,
      sessionPath: this.#client.sessionPath,
      ...(hasLocalCli ? { cakeBin: process.execPath, cakeArgs: [localCliPath] } : {}),
    });

    this.#loader = new Loader(
      this.#tui,
      (s) => ansi.cyan(s),
      (s) => ansi.dim(s),
      'Working…',
    );
    this.#loader.stop();

    if (this.#mini) {
      this.#editor = null;
    } else {
      this.#editor = new Editor(this.#tui, buildEditorTheme(), {
        paddingX: 1,
        autocompleteMaxVisible: 8,
      });
      this.#editor.onSubmit = (text) => {
        void this.#handleEditorSubmit(text);
      };
      this.#refreshAutocomplete();
    }

    this.#tui.addChild(this.#headerContainer);
    this.#tui.addChild(this.#transcriptContainer);
    this.#tui.addChild(this.#loaderRow);
    this.#tui.addChild(this.#approvalContainer);
    if (!this.#mini) {
      this.#tui.addChild(this.#subagentsContainer);
      if (this.#editor) {
        this.#tui.addChild(this.#editor);
      }
    }
    this.#tui.addChild(this.#footerContainer);
  }

  async run(): Promise<number> {
    const done = new Promise<number>((resolve) => {
      this.#resolveDone = resolve;
    });

    this.#terminal.setTitle(this.#mini ? 'Cake Mini' : 'Cake');
    this.#tui.start();
    if (this.#editor) {
      this.#tui.setFocus(this.#editor);
    }

    this.#inputUnsub = this.#tui.addInputListener((data) => this.#handleGlobalInput(data));

    const onSignal = (): void => {
      void this.shutdown(0);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    try {
      await this.#bootstrapState();
      this.#startEventStream();

      if (this.#initialPrompt && this.#currentThread) {
        await this.#sendUserMessage(this.#initialPrompt);
      }

      return await done;
    } catch (err) {
      this.#loader.stop();
      this.#sseAbort?.abort();
      this.#inputUnsub?.();
      this.#inputUnsub = null;
      this.#tui.stop();
      throw err;
    } finally {
      process.removeListener('SIGINT', onSignal);
      process.removeListener('SIGTERM', onSignal);
    }
  }

  async shutdown(exitCode = 0): Promise<void> {
    if (this.#stopped) {
      return;
    }
    this.#stopped = true;
    this.#exitCode = exitCode;
    this.#loader.stop();
    this.#sseAbort?.abort();
    this.#inputUnsub?.();
    this.#inputUnsub = null;
    if (this.#overlayHandle) {
      this.#overlayHandle.hide();
      this.#overlayHandle = null;
    }
    await this.#tmux.closeAllPanes();
    this.#tui.stop();
    this.#resolveDone?.(this.#exitCode);
  }

  async #bootstrapState(): Promise<void> {
    const [threads, workers, active, skills, customEndpoints] = await Promise.all([
      this.#client.listThreads().catch(() => [] as ThreadRecord[]),
      this.#client.listWorkers().catch(() => [] as WorkerRecord[]),
      this.#client.getActiveRuns().catch(() => ({ runs: [], pausedAll: false })),
      this.#mini
        ? Promise.resolve([] as SkillSummary[])
        : this.#client.listSkills().catch(() => [] as SkillSummary[]),
      this.#mini
        ? Promise.resolve([] as CustomEndpointRecord[])
        : this.#client.listCustomEndpoints().catch(() => [] as CustomEndpointRecord[]),
    ]);

    this.#threads = threads;
    this.#workers = workers;
    this.#activeRuns = active.runs;
    this.#pausedAll = active.pausedAll;
    this.#skills = skills;
    this.#customEndpoints = customEndpoints;
    this.#refreshAutocomplete();

    let resolvedInitialWorker: WorkerRecord | null = null;
    if (this.#initialEnv !== undefined) {
      resolvedInitialWorker = resolveWorkerByNameOrId(workers, this.#initialEnv);
      if (!resolvedInitialWorker) {
        throw new Error(`No paired worker matched "${this.#initialEnv}".`);
      }
      this.#selectedEnvironment = {
        id: resolvedInitialWorker.id,
        label: resolvedInitialWorker.name,
      };
    }

    let targetThreadId = this.#initialThreadId;
    if (!targetThreadId && resolvedInitialWorker) {
      const created = await this.#client.createThread({
        environmentId: resolvedInitialWorker.id,
        environmentLabel: resolvedInitialWorker.name,
        ...(this.#initialWorktree ? { useWorktree: true } : {}),
        ...(this.#initialMode !== undefined ? { mode: this.#initialMode } : {}),
        ...(this.#initialAgentEngine !== undefined
          ? { agentEngine: this.#initialAgentEngine }
          : {}),
        ...(this.#initialModel !== undefined ? { model: this.#initialModel } : {}),
      });
      targetThreadId = created.thread.id;
      this.#threads = [created.thread, ...this.#threads];
    } else if (!targetThreadId) {
      targetThreadId = threads[0]?.id;
      if (!targetThreadId) {
        if (this.#initialWorktree) {
          throw new Error('--worktree requires --env <worker>.');
        }
        const created = await this.#client.createThread({
          ...(this.#initialMode !== undefined ? { mode: this.#initialMode } : {}),
          ...(this.#initialAgentEngine !== undefined
            ? { agentEngine: this.#initialAgentEngine }
            : {}),
          ...(this.#initialModel !== undefined ? { model: this.#initialModel } : {}),
        });
        targetThreadId = created.thread.id;
        this.#threads = [created.thread];
      }
    }

    await this.#loadThread(targetThreadId);

    if (this.#currentThread) {
      const patch: {
        environmentId?: string | null;
        environmentLabel?: string | null;
        mode?: AgentMode;
        agentEngine?: string;
        model?: string;
      } = {};
      if (
        resolvedInitialWorker &&
        this.#currentThread.environmentId !== resolvedInitialWorker.id
      ) {
        patch.environmentId = resolvedInitialWorker.id;
        patch.environmentLabel = resolvedInitialWorker.name;
      }
      if (this.#initialMode && this.#currentThread.mode !== this.#initialMode) {
        patch.mode = this.#initialMode;
      }
      if (
        this.#initialAgentEngine &&
        this.#currentThread.agentEngine !== this.#initialAgentEngine
      ) {
        patch.agentEngine = this.#initialAgentEngine;
      }
      if (this.#initialModel && this.#currentThread.model !== this.#initialModel) {
        patch.model = this.#initialModel;
      }
      if (Object.keys(patch).length > 0) {
        this.#currentThread = await this.#client.updateThread(
          this.#currentThread.id,
          patch,
        );
      }
    }

    await this.#reconcileTmux();
    this.#renderChrome();
  }

  async #loadThread(threadId: string): Promise<void> {
    const detail = await this.#client.getThread(threadId);
    this.#currentThread = detail.thread;
    this.#siblingApprovalThreads.delete(threadId);
    this.#entries = detail.events.map((event) => ({ kind: 'event', event }));
    this.#streamingMarkdown.clear();
    this.#sessionCostUsd = 0;

    for (const evt of detail.events) {
      if (evt.seq > this.#afterSeq) {
        this.#afterSeq = evt.seq;
      }
      if (evt.type === 'assistant_message') {
        this.#lastAssistantText = evt.payload.text;
      } else if (evt.type === 'run_completed') {
        this.#sessionCostUsd += evt.payload.costUsd;
      }
    }

    this.#pendingApprovals = (detail.approvals ?? [])
      .filter((a) => a.status === 'pending')
      .map((a) => ({
        id: a.id,
        threadId: a.threadId,
        toolName: a.toolName,
        argsJson: a.argsJson,
        callHash: a.callHash,
        reason: a.reason,
      }));

    this.#rebuildTranscript();
    this.#renderChrome();
  }

  #startEventStream(): void {
    this.#sseAbort?.abort();
    const controller = new AbortController();
    this.#sseAbort = controller;

    void this.#client.connectEvents({
      afterSeq: this.#afterSeq,
      ...(this.#mini && this.#currentThread
        ? { threadId: this.#currentThread.id }
        : {}),
      signal: controller.signal,
      onError: (err) => {
        if (!this.#stopped) {
          this.#appendNotice('Stream warning', err.message, false, true);
        }
      },
      onEvent: (eventName, data) => {
        this.#handleSseEvent(eventName, data);
      },
    });
  }

  #handleSseEvent(eventName: string, data: unknown): void {
    if (eventName === 'ping') {
      return;
    }

    if (eventName === 'pause_all' && typeof data === 'object' && data !== null) {
      const payload = data as { pausedAll?: unknown };
      if (typeof payload.pausedAll === 'boolean') {
        this.#pausedAll = payload.pausedAll;
        this.#renderChrome();
      }
      return;
    }

    if (eventName === 'runs_updated' && typeof data === 'object' && data !== null) {
      const payload = data as { runs?: unknown; pausedAll?: unknown };
      if (Array.isArray(payload.runs)) {
        this.#activeRuns = payload.runs as ActiveRunSummary[];
      }
      if (typeof payload.pausedAll === 'boolean') {
        this.#pausedAll = payload.pausedAll;
      }
      void this.#reconcileTmux();
      this.#renderChrome();
      return;
    }

    if (eventName === 'workers_updated') {
      if (
        typeof data === 'object' &&
        data !== null &&
        Array.isArray((data as { workers?: unknown }).workers)
      ) {
        this.#workers = (data as { workers: WorkerRecord[] }).workers;
        this.#renderChrome();
        return;
      }
      void this.#client
        .listWorkers()
        .then((workers) => {
          this.#workers = workers;
          this.#renderChrome();
        })
        .catch(() => undefined);
      return;
    }

    if (eventName !== 'thread_event' || typeof data !== 'object' || data === null) {
      return;
    }

    const event = data as ThreadEvent;
    if (event.seq > this.#afterSeq) {
      this.#afterSeq = event.seq;
    }

    if (!this.#currentThread || event.threadId !== this.#currentThread.id) {
      if (event.type === 'run_failed') {
        this.#tmux.markThreadFailed(event.threadId);
      } else if (event.type === 'approval_requested') {
        let ids = this.#siblingApprovalThreads.get(event.threadId);
        if (!ids) {
          ids = new Set<string>();
          this.#siblingApprovalThreads.set(event.threadId, ids);
        }
        ids.add(event.payload.approvalId);
        this.#appendNotice(
          'Subagent Approval Required',
          `Pending approval on subagent thread ${event.threadId} — press Ctrl+T to switch and approve`,
        );
        this.#renderChrome();
      } else if (event.type === 'approval_resolved') {
        const ids = this.#siblingApprovalThreads.get(event.threadId);
        if (ids) {
          ids.delete(event.payload.approvalId);
          if (ids.size === 0) {
            this.#siblingApprovalThreads.delete(event.threadId);
          }
          this.#renderChrome();
        }
      }
      return;
    }

    this.#applyThreadEvent(event);
  }

  #applyThreadEvent(event: ThreadEvent): void {
    if (event.type === 'assistant_delta') {
      const key = `${event.payload.runId}:${event.payload.messageId}`;
      const existing = this.#streamingMarkdown.get(key);
      if (existing) {
        existing.text += event.payload.delta;
        existing.component.setText(existing.text);
        this.#lastAssistantText = existing.text;
        this.#tui.requestRender();
        return;
      }

      const md = new Markdown(event.payload.delta, 0, 0, this.#markdownTheme);
      this.#streamingMarkdown.set(key, {
        component: md,
        text: event.payload.delta,
      });
      this.#lastAssistantText = event.payload.delta;
      this.#entries.push({ kind: 'event', event });
      this.#transcriptContainer.addChild(new Text(ansi.bold(ansi.green('Cake')), 0, 0));
      this.#transcriptContainer.addChild(md);
      this.#transcriptContainer.addChild(new Spacer(1));
      this.#tui.requestRender();
      return;
    }

    if (event.type === 'assistant_message') {
      this.#lastAssistantText = event.payload.text;
      const key = `${event.payload.runId}:${event.payload.messageId}`;
      const existing = this.#streamingMarkdown.get(key);
      if (existing) {
        existing.text = event.payload.text;
        existing.component.setText(event.payload.text);
        this.#streamingMarkdown.delete(key);
        this.#entries.push({ kind: 'event', event });
        this.#tui.requestRender();
        return;
      }
    }

    if (event.type === 'approval_requested') {
      const already = this.#pendingApprovals.some(
        (a) => a.id === event.payload.approvalId,
      );
      if (!already) {
        this.#pendingApprovals.push({
          id: event.payload.approvalId,
          threadId: event.threadId,
          toolName: event.payload.toolName,
          argsJson: event.payload.argsJson,
          callHash: event.payload.callHash,
          reason: event.payload.reason,
        });
      }
    } else if (event.type === 'approval_resolved') {
      this.#pendingApprovals = this.#pendingApprovals.filter(
        (a) => a.id !== event.payload.approvalId,
      );
    } else if (event.type === 'mode_changed' && this.#currentThread) {
      this.#currentThread = {
        ...this.#currentThread,
        mode: event.payload.mode,
        permissionMode: event.payload.permissionMode,
      };
    } else if (event.type === 'plan_approved' && this.#currentThread) {
      this.#currentThread = {
        ...this.#currentThread,
        mode: event.payload.nextMode,
      };
    } else if (event.type === 'run_completed') {
      this.#sessionCostUsd += event.payload.costUsd;
      this.#streamingMarkdown.clear();
      if (this.#mini && this.#autoExit) {
        const code = event.payload.outcome === 'pass' ? 0 : 1;
        setTimeout(() => {
          void this.shutdown(code);
        }, 50);
      }
    } else if (event.type === 'run_failed') {
      this.#streamingMarkdown.clear();
      if (this.#mini && this.#autoExit) {
        setTimeout(() => {
          void this.shutdown(1);
        }, 50);
      }
    }

    this.#entries.push({ kind: 'event', event });
    this.#appendEventComponent(event);
    this.#renderChrome();
  }

  #rebuildTranscript(): void {
    this.#transcriptContainer.clear();
    this.#streamingMarkdown.clear();

    const streamedKeys = new Set<string>();
    for (const entry of this.#entries) {
      if (entry.kind === 'notice') {
        this.#appendNoticeComponents(entry);
        continue;
      }
      const event = entry.event;
      if (event.type === 'assistant_delta') {
        const key = `${event.payload.runId}:${event.payload.messageId}`;
        if (streamedKeys.has(key)) {
          const existing = this.#streamingMarkdown.get(key);
          if (existing) {
            existing.text += event.payload.delta;
            existing.component.setText(existing.text);
          }
          continue;
        }
        streamedKeys.add(key);
        const md = new Markdown(event.payload.delta, 0, 0, this.#markdownTheme);
        this.#streamingMarkdown.set(key, {
          component: md,
          text: event.payload.delta,
        });
        this.#transcriptContainer.addChild(new Text(ansi.bold(ansi.green('Cake')), 0, 0));
        this.#transcriptContainer.addChild(md);
        this.#transcriptContainer.addChild(new Spacer(1));
        continue;
      }

      if (event.type === 'assistant_message') {
        const key = `${event.payload.runId}:${event.payload.messageId}`;
        const existing = this.#streamingMarkdown.get(key);
        if (existing) {
          existing.text = event.payload.text;
          existing.component.setText(event.payload.text);
          this.#streamingMarkdown.delete(key);
          continue;
        }
      }

      this.#appendEventComponent(event);
    }

    this.#tui.requestRender();
  }

  #appendEventComponent(event: ThreadEvent): void {
    switch (event.type) {
      case 'user_message': {
        const author = event.payload.authorName ? ` (${event.payload.authorName})` : '';
        this.#transcriptContainer.addChild(
          new Text(ansi.bold(ansi.blue(`You${author}`)), 0, 0),
        );
        this.#transcriptContainer.addChild(new Text(event.payload.text, 0, 0));
        this.#transcriptContainer.addChild(new Spacer(1));
        break;
      }
      case 'assistant_message': {
        this.#transcriptContainer.addChild(
          new Text(ansi.bold(ansi.green('Cake')), 0, 0),
        );
        this.#transcriptContainer.addChild(
          new Markdown(event.payload.text, 0, 0, this.#markdownTheme),
        );
        this.#transcriptContainer.addChild(new Spacer(1));
        break;
      }
      case 'thought': {
        if (this.#verboseDetails) {
          this.#transcriptContainer.addChild(
            new Text(ansi.dim(`💭 Thought:\n${event.payload.text}`), 0, 0),
          );
        } else {
          const duration =
            event.payload.durationMs !== undefined
              ? ` (${event.payload.durationMs}ms)`
              : '';
          this.#transcriptContainer.addChild(
            new TruncatedText(
              ansi.dim(`💭 Thought${duration}: ${compactText(event.payload.text, 56)}`),
              0,
              0,
            ),
          );
        }
        break;
      }
      case 'tool_call': {
        if (this.#verboseDetails) {
          this.#transcriptContainer.addChild(
            new Text(
              `${ansi.cyan(`⚙ ${event.payload.toolName}`)}\n${ansi.dim(prettyJsonOrRaw(event.payload.argsJson))}`,
              0,
              0,
            ),
          );
        } else {
          this.#transcriptContainer.addChild(
            new TruncatedText(
              `${ansi.cyan(`⚙ ${event.payload.toolName}`)} ${ansi.dim(compactText(event.payload.argsJson, 64))}`,
              0,
              0,
            ),
          );
        }
        break;
      }
      case 'tool_result': {
        const icon = event.payload.isError ? ansi.red('✗') : ansi.green('✓');
        const duration =
          event.payload.durationMs !== undefined
            ? ` ${ansi.dim(`(${event.payload.durationMs}ms)`)}`
            : '';
        if (this.#verboseDetails) {
          this.#transcriptContainer.addChild(
            new Text(
              `${icon} ${ansi.bold(event.payload.toolName)}${duration}\n${ansi.dim(event.payload.output.slice(0, 4000))}`,
              0,
              0,
            ),
          );
        } else {
          this.#transcriptContainer.addChild(
            new TruncatedText(
              `${icon} ${event.payload.toolName}${duration} ${ansi.dim(compactText(event.payload.output, 56))}`,
              0,
              0,
            ),
          );
        }
        break;
      }
      case 'plan_proposed': {
        const lines = [
          ansi.bold(ansi.yellow(`Plan proposed: ${event.payload.summary}`)),
          ...event.payload.steps.map((s, i) => `  ${i + 1}. ${s.title}`),
          ansi.dim('Run /approve to switch to Build and start'),
        ];
        this.#transcriptContainer.addChild(new Text(lines.join('\n'), 0, 0));
        this.#transcriptContainer.addChild(new Spacer(1));
        break;
      }
      case 'plan_approved': {
        this.#transcriptContainer.addChild(
          new TruncatedText(
            ansi.green(`✓ Plan approved — switched to ${event.payload.nextMode}`),
            0,
            0,
          ),
        );
        break;
      }
      case 'approval_requested': {
        this.#transcriptContainer.addChild(
          new TruncatedText(
            ansi.yellow(`⚠ Approval needed: ${event.payload.toolName} — ${event.payload.reason}`),
            0,
            0,
          ),
        );
        break;
      }
      case 'approval_resolved': {
        const label =
          event.payload.decision === 'denied'
            ? ansi.red(`✗ Approval denied${event.payload.denyReason ? `: ${event.payload.denyReason}` : ''}`)
            : ansi.green(`✓ Approval ${event.payload.decision}`);
        this.#transcriptContainer.addChild(new TruncatedText(label, 0, 0));
        break;
      }
      case 'artifact_emitted': {
        this.#transcriptContainer.addChild(
          new TruncatedText(
            ansi.magenta(`◆ Artifact v${event.payload.version}: ${event.payload.title} (${event.payload.kind})`),
            0,
            0,
          ),
        );
        break;
      }
      case 'run_completed': {
        const badge =
          event.payload.outcome === 'pass'
            ? ansi.green(`● Completed (${event.payload.outcome})`)
            : ansi.yellow(`● Completed (${event.payload.outcome})`);
        this.#transcriptContainer.addChild(
          new TruncatedText(
            `${badge} ${ansi.dim(`${event.payload.durationMs}ms · $${event.payload.costUsd.toFixed(4)}`)}`,
            0,
            0,
          ),
        );
        this.#transcriptContainer.addChild(new Spacer(1));
        break;
      }
      case 'run_failed': {
        this.#transcriptContainer.addChild(
          new Text(ansi.red(`✗ Run failed: ${event.payload.error}`), 0, 0),
        );
        this.#transcriptContainer.addChild(new Spacer(1));
        break;
      }
      default:
        break;
    }
  }

  #appendNotice(title: string, body: string, isMarkdown = false, isError = false): void {
    const entry: TranscriptEntry = {
      kind: 'notice',
      title,
      body,
      isMarkdown,
      isError,
    };
    this.#entries.push(entry);
    this.#appendNoticeComponents(entry);
    this.#tui.requestRender();
  }

  #appendNoticeComponents(entry: Extract<TranscriptEntry, { kind: 'notice' }>): void {
    const titleStr = entry.isError
      ? ansi.red(ansi.bold(entry.title))
      : ansi.cyan(ansi.bold(entry.title));
    this.#transcriptContainer.addChild(new Text(titleStr, 0, 0));
    if (entry.isMarkdown) {
      this.#transcriptContainer.addChild(
        new Markdown(entry.body, 0, 0, this.#markdownTheme),
      );
    } else {
      this.#transcriptContainer.addChild(new Text(entry.body, 0, 0));
    }
    this.#transcriptContainer.addChild(new Spacer(1));
  }

  #renderChrome(): void {
    this.#renderHeader();
    this.#renderLoader();
    this.#renderApprovals();
    this.#renderSubagentsStrip();
    this.#renderFooter();
    this.#tui.requestRender();
  }

  #renderHeader(): void {
    this.#headerContainer.clear();
    const title = this.#currentThread?.title ?? 'No thread';
    const envLabel = this.#resolveEnvironmentLabel();
    const tmuxStatus = this.#tmux.getStatus();
    const tmuxBadge = tmuxStatus.active
      ? `tmux: ${tmuxStatus.layout} (${tmuxStatus.managedPanes} panes)`
      : 'standalone';

    const text = this.#mini
      ? `${ansi.bold(ansi.cyan('Cake Mini'))} · ${title} · ${ansi.dim(this.#currentThread?.status ?? 'idle')}`
      : `${ansi.bold(ansi.cyan('Cake'))} · ${title} · ${ansi.dim(envLabel)} · ${ansi.dim(`[${tmuxBadge}]`)}`;

    this.#headerContainer.addChild(new TruncatedText(text, 0, 0));
    this.#headerContainer.addChild(new Text(ansi.dim('─'.repeat(Math.max(20, this.#terminal.columns))), 0, 0));
  }

  #renderLoader(): void {
    this.#loaderRow.clear();
    const active = this.#activeRuns.find(
      (r) => r.threadId === this.#currentThread?.id,
    );
    if (active && active.status === 'running' && !this.#pausedAll) {
      this.#loader.setMessage(active.step || 'Running…');
      this.#loader.start();
      this.#loaderRow.addChild(this.#loader);
    } else {
      this.#loader.stop();
    }
  }

  #renderApprovals(): void {
    this.#approvalContainer.clear();
    const pending = this.#pendingApprovals[0];
    if (!pending) {
      return;
    }

    const lines: string[] = [
      ansi.yellow(ansi.bold(`⚠ Approval Required: ${pending.toolName}`)) +
        (this.#pendingApprovals.length > 1
          ? ansi.dim(` (+${this.#pendingApprovals.length - 1} more)`)
          : ''),
      ansi.dim(`Reason: ${pending.reason}`),
      this.#approvalDetailsExpanded
        ? ansi.dim(prettyJsonOrRaw(pending.argsJson))
        : ansi.dim(`Args: ${compactText(pending.argsJson, 80)}`),
      `${ansi.green('[y]')} Allow once  ${ansi.cyan('[s]')} Allow session  ${ansi.red('[n]')} Deny  ${ansi.dim('[d] Toggle details')}`,
    ];
    this.#approvalContainer.addChild(new Text(lines.join('\n'), 1, 0));
  }

  #renderSubagentsStrip(): void {
    this.#subagentsContainer.clear();
    if (this.#mini) {
      return;
    }
    for (const threadId of this.#siblingApprovalThreads.keys()) {
      this.#subagentsContainer.addChild(
        new TruncatedText(
          ansi.yellow(
            ansi.bold(
              `⚠ Pending approval on subagent thread ${threadId} — press Ctrl+T to switch and approve`,
            ),
          ),
          0,
          0,
        ),
      );
    }
    const siblings = this.#activeRuns.filter(
      (r) => r.threadId !== this.#currentThread?.id,
    );
    if (siblings.length === 0) {
      return;
    }
    const summary = siblings
      .slice(0, 4)
      .map((r) => `${r.title} (${r.status})`)
      .join(', ');
    this.#subagentsContainer.addChild(
      new TruncatedText(
        ansi.magenta(`⚡ ${siblings.length} sibling active: ${summary} · Ctrl+T switch`),
        0,
        0,
      ),
    );
  }

  #renderFooter(): void {
    this.#footerContainer.clear();
    const thread = this.#currentThread;
    if (this.#mini) {
      const miniModel = thread
        ? thread.agentEngine !== 'pi'
          ? `${thread.agentEngine}/${thread.model}`
          : thread.model
        : 'auto';
      const miniText = `${ansi.dim(miniModel)} · ${ansi.dim(`$${this.#sessionCostUsd.toFixed(4)}`)} · ${ansi.dim('[q] quit')}`;
      this.#footerContainer.addChild(new TruncatedText(miniText, 0, 0));
      return;
    }

    const modeStr = thread ? formatModeBadge(thread.mode) : formatModeBadge('ask');
    const modelStr = thread
      ? thread.agentEngine !== 'pi'
        ? `${thread.agentEngine}/${thread.model}`
        : thread.model
      : 'auto';
    const envStr = this.#resolveEnvironmentLabel();
    const costStr = `$${this.#sessionCostUsd.toFixed(4)}`;
    const runningCount = this.#activeRuns.length;
    const pauseBadge = this.#pausedAll
      ? ` · ${ansi.red(ansi.bold('PAUSED ALL'))}`
      : '';
    const currentActive = this.#activeRuns.some(
      (r) => r.threadId === thread?.id,
    );
    const escHint = currentActive ? ' · Esc stop' : '';

    const statusLine = `${modeStr} · ${modelStr} · ${envStr} · ${costStr} · ${runningCount} running${pauseBadge} · ${ansi.dim(`Shift+Tab/Alt+M mode · Alt+P Pause All${escHint}`)}`;
    this.#footerContainer.addChild(new TruncatedText(statusLine, 0, 0));
  }

  #resolveEnvironmentLabel(): string {
    if (!this.#currentThread) {
      return 'Hub';
    }
    if (this.#currentThread.environmentLabel) {
      return this.#currentThread.environmentLabel;
    }
    if (this.#currentThread.environmentId) {
      const worker = this.#workers.find(
        (w) => w.id === this.#currentThread?.environmentId,
      );
      if (worker) {
        return worker.name;
      }
    }
    return 'Hub';
  }

  #refreshAutocomplete(): void {
    if (!this.#editor) {
      return;
    }
    const baseCommands: SlashCommand[] = [
      { name: 'ask', description: 'Switch mode to Ask' },
      { name: 'plan', description: 'Switch mode to Plan' },
      { name: 'build', description: 'Switch mode to Build' },
      { name: 'new', description: 'Create a new thread', argumentHint: '[title]' },
      { name: 'threads', description: 'Switch active thread' },
      { name: 'env', description: 'Select or attach paired worker environment', argumentHint: '[worker]' },
      { name: 'approve', description: 'Approve latest proposed plan & switch to Build' },
      { name: 'agent', description: 'Set thread agent engine', argumentHint: '<engine>' },
      { name: 'model', description: 'Set thread model or engine/model', argumentHint: '<modelId|engine/model|acp:id>' },
      { name: 'models', description: 'Pick model, custom endpoint, or worker ACP agent' },
      { name: 'diff', description: 'Show workspace unified diff' },
      { name: 'checks', description: 'Run thread workspace checks', argumentHint: '[command]' },
      { name: 'review', description: 'Request second-opinion code review' },
      { name: 'pause', description: 'Pause All active runs globally' },
      { name: 'resume', description: 'Resume global Pause All' },
      {
        name: 'tmux',
        description: 'Control tmux subagent split panes',
        argumentHint: '<on|off|layout>',
      },
      { name: 'market', description: 'Show model & subscription market snapshot', argumentHint: '[refresh]' },
      { name: 'copy', description: 'Copy last assistant reply via OSC 52' },
      { name: 'clear', description: 'Clear visible transcript buffer' },
      { name: 'help', description: 'Show slash commands & keybindings' },
      { name: 'quit', description: 'Exit Cake TUI' },
    ];

    const skillCommands: SlashCommand[] = this.#skills.map((skill) => ({
      name: skill.name,
      description: `Skill: ${skill.description}`,
    }));

    const provider = new CombinedAutocompleteProvider(
      [...baseCommands, ...skillCommands],
      process.cwd(),
    );
    this.#editor.setAutocompleteProvider(provider);
  }

  #handleGlobalInput(data: string): { consume?: boolean; data?: string } | undefined {
    if (matchesKey(data, Key.ctrl('c'))) {
      void this.shutdown(0);
      return { consume: true };
    }

    if (matchesKey(data, Key.alt('p'))) {
      void this.#togglePauseAll();
      return { consume: true };
    }

    if (matchesKey(data, Key.ctrl('o'))) {
      this.#verboseDetails = !this.#verboseDetails;
      this.#rebuildTranscript();
      return { consume: true };
    }

    if (matchesKey(data, Key.ctrl('t')) && !this.#mini) {
      void this.#openThreadSwitcher();
      return { consume: true };
    }

    if (
      (matchesKey(data, Key.shift('tab')) || matchesKey(data, Key.alt('m'))) &&
      !this.#mini
    ) {
      void this.#cycleMode();
      return { consume: true };
    }

    if (matchesKey(data, Key.escape)) {
      if (this.#overlayHandle) {
        this.#closeOverlay();
        return { consume: true };
      }
      if (this.#currentThread) {
        const running = this.#activeRuns.some(
          (r) => r.threadId === this.#currentThread?.id,
        );
        if (running) {
          void this.#client.stopThread(this.#currentThread.id).catch((err: unknown) => {
            this.#appendNotice('Stop failed', err instanceof Error ? err.message : String(err), false, true);
          });
          return { consume: true };
        }
      }
    }

    if (this.#pendingApprovals.length > 0 && !this.#overlayHandle) {
      const editorEmpty = this.#editor === null || this.#editor.getText() === '';
      if (editorEmpty) {
        const lower = data.toLowerCase();
        if (lower === 'y' || lower === 's' || lower === 'n' || lower === 'd') {
          void this.#handleApprovalShortcut(lower);
          return { consume: true };
        }
      }
    }

    if (this.#mini && !this.#overlayHandle && data.toLowerCase() === 'q') {
      void this.shutdown(0);
      return { consume: true };
    }

    return undefined;
  }

  async #handleApprovalShortcut(key: string): Promise<void> {
    const pending = this.#pendingApprovals[0];
    if (!pending) {
      return;
    }
    if (key === 'd') {
      this.#approvalDetailsExpanded = !this.#approvalDetailsExpanded;
      this.#renderApprovals();
      this.#tui.requestRender();
      return;
    }
    const decision =
      key === 'y' ? 'allow_once' : key === 's' ? 'allow_session' : 'denied';
    try {
      await this.#client.resolveApproval(
        pending.id,
        decision,
        pending.callHash,
        decision === 'denied' ? 'Denied from Cake TUI' : undefined,
        { threadId: pending.threadId },
      );
      this.#pendingApprovals = this.#pendingApprovals.filter(
        (a) => a.id !== pending.id,
      );
      this.#renderChrome();
    } catch (err) {
      this.#appendNotice(
        'Approval error',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #handleEditorSubmit(rawText: string): Promise<void> {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return;
    }
    this.#editor?.addToHistory(trimmed);
    this.#editor?.setText('');

    if (trimmed.startsWith('/')) {
      await this.#handleSlashCommand(trimmed);
      return;
    }

    await this.#sendUserMessage(trimmed);
  }

  async #sendUserMessage(text: string): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    try {
      await this.#client.sendMessage(this.#currentThread.id, text);
    } catch (err) {
      this.#appendNotice(
        'Send failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #handleSlashCommand(raw: string): Promise<void> {
    const [cmdToken, ...rest] = raw.slice(1).split(/\s+/);
    const cmd = (cmdToken ?? '').toLowerCase();
    const arg = rest.join(' ').trim();

    switch (cmd) {
      case 'ask':
      case 'plan':
      case 'build': {
        await this.#setMode(cmd);
        return;
      }
      case 'new': {
        const envId =
          this.#selectedEnvironment?.id ?? this.#currentThread?.environmentId ?? null;
        const envLabel =
          this.#selectedEnvironment !== null
            ? this.#selectedEnvironment.label
            : (this.#currentThread?.environmentLabel ?? null);
        const created = await this.#client.createThread({
          ...(arg ? { title: arg } : {}),
          ...(envId !== null ? { environmentId: envId, environmentLabel: envLabel } : {}),
          ...(this.#currentThread
            ? {
                mode: this.#currentThread.mode,
                agentEngine: this.#currentThread.agentEngine,
                model: this.#currentThread.model,
              }
            : {}),
        });
        this.#threads = [created.thread, ...this.#threads];
        await this.#loadThread(created.thread.id);
        return;
      }
      case 'threads': {
        await this.#openThreadSwitcher();
        return;
      }
      case 'env': {
        await this.#handleEnvCommand(arg);
        return;
      }
      case 'approve': {
        await this.#approveLatestPlan();
        return;
      }
      case 'models': {
        await this.#openModelsPicker();
        return;
      }
      case 'agent': {
        if (!arg || !this.#currentThread) {
          this.#appendNotice(
            'Agent Engine',
            `Current engine: ${this.#currentThread?.agentEngine ?? 'pi'}\nUsage: /agent <pi|opencode|claude|gemini|agy|codex|copilot|grok|acp:<id>>`,
          );
          return;
        }
        try {
          const agentEngine = normalizeAgentEngine(arg);
          this.#currentThread = await this.#client.updateThread(
            this.#currentThread.id,
            { agentEngine },
          );
          this.#renderChrome();
          this.#appendNotice(
            'Agent engine updated',
            `Active engine set to ${this.#currentThread.agentEngine}`,
          );
        } catch (err) {
          this.#appendNotice(
            'Agent engine update failed',
            err instanceof Error ? err.message : String(err),
            false,
            true,
          );
        }
        return;
      }
      case 'model': {
        if (!arg || !this.#currentThread) {
          this.#appendNotice(
            'Model',
            `Current engine: ${this.#currentThread?.agentEngine ?? 'pi'} · model: ${this.#currentThread?.model ?? 'auto'}\nUsage: /model <modelId|engine/model|acp:<id>>`,
          );
          return;
        }
        try {
          const patch = parseModelPatchSpec(arg);
          this.#currentThread = await this.#client.updateThread(
            this.#currentThread.id,
            patch,
          );
          this.#renderChrome();
          this.#appendNotice(
            'Model updated',
            patch.agentEngine
              ? `Active engine set to ${this.#currentThread.agentEngine}, model set to ${this.#currentThread.model}`
              : `Active model set to ${this.#currentThread.model}`,
          );
        } catch (err) {
          this.#appendNotice(
            'Model update failed',
            err instanceof Error ? err.message : String(err),
            false,
            true,
          );
        }
        return;
      }
      case 'diff': {
        await this.#showDiff();
        return;
      }
      case 'checks': {
        await this.#runChecks(arg || undefined);
        return;
      }
      case 'review': {
        await this.#runSecondOpinion();
        return;
      }
      case 'pause': {
        await this.#setPauseAll(true);
        return;
      }
      case 'resume': {
        await this.#setPauseAll(false);
        return;
      }
      case 'tmux': {
        await this.#handleTmuxCommand(arg);
        return;
      }
      case 'market': {
        await this.#showMarket(arg.toLowerCase() === 'refresh');
        return;
      }
      case 'copy': {
        const target = this.#lastAssistantText.trim();
        if (!target) {
          this.#appendNotice('Copy', 'No assistant reply available to copy yet.');
          return;
        }
        copyToClipboardOsc52(
          target,
          (seq) => this.#terminal.write(seq),
          this.#tmux.isInTmux(),
        );
        this.#appendNotice('Copied', `Copied ${target.length} chars to clipboard via OSC 52.`);
        return;
      }
      case 'clear': {
        this.#entries = [];
        this.#streamingMarkdown.clear();
        this.#transcriptContainer.clear();
        this.#tui.requestRender();
        return;
      }
      case 'help': {
        this.#appendNotice(
          'Cake TUI Commands & Shortcuts',
          [
            '**Commands:** `/ask`, `/plan`, `/build`, `/approve`, `/new [title]`, `/threads`, `/env [worker]`, `/agent <engine>`, `/model <id|engine/model|acp:id>`, `/models`, `/diff`, `/checks [cmd]`, `/review`, `/pause`, `/resume`, `/tmux <on|off|layout>`, `/market [refresh]`, `/copy`, `/clear`, `/help`, `/quit`',
            '**Shortcuts:** `Shift+Tab` / `Alt+M` cycle mode · `Alt+P` Pause All · `Ctrl+O` toggle tool/thought details · `Ctrl+T` thread switcher · `Esc` stop active run · `Ctrl+C` quit',
            '**Approvals:** `y` allow once · `s` allow session · `n` deny · `d` toggle details',
          ].join('\n\n'),
          true,
        );
        return;
      }
      case 'quit':
      case 'exit': {
        await this.shutdown(0);
        return;
      }
      default: {
        const matchedSkill = this.#skills.find(
          (s) => s.name.toLowerCase() === cmd,
        );
        if (matchedSkill) {
          await this.#sendUserMessage(raw);
          return;
        }
        this.#appendNotice('Unknown command', `Unknown command "/${cmd}". Try /help.`, false, true);
      }
    }
  }

  async #cycleMode(): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    await this.#setMode(nextAgentMode(this.#currentThread.mode));
  }

  async #setMode(mode: AgentMode): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    try {
      this.#currentThread = await this.#client.updateThreadMode(
        this.#currentThread.id,
        mode,
      );
      this.#renderChrome();
    } catch (err) {
      this.#appendNotice(
        'Mode change failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #togglePauseAll(): Promise<void> {
    await this.#setPauseAll(!this.#pausedAll);
  }

  async #setPauseAll(paused: boolean): Promise<void> {
    try {
      const res = await this.#client.pauseAll(paused);
      this.#pausedAll = res.pausedAll;
      this.#renderChrome();
    } catch (err) {
      this.#appendNotice(
        'Pause All failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #openThreadSwitcher(): Promise<void> {
    if (this.#overlayHandle) {
      this.#closeOverlay();
      return;
    }
    try {
      this.#threads = await this.#client.listThreads();
    } catch {
      // Fall back to cached threads list.
    }

    const items: SelectItem[] = this.#threads.map((t) => {
      const active = this.#activeRuns.some((r) => r.threadId === t.id);
      return {
        value: t.id,
        label: `${active ? '⚡ ' : ''}${t.title}`,
        description: `${t.mode} · ${t.model} · ${t.status}`,
      };
    });

    const list = new SelectList(items, 10, this.#selectListTheme);
    list.onSelect = (item) => {
      this.#closeOverlay();
      void this.#loadThread(item.value).then(() => this.#reconcileTmux());
    };
    list.onCancel = () => {
      this.#closeOverlay();
    };

    const wrapper: Component = {
      render: (w) => [
        ansi.bold(ansi.cyan('Switch Thread (Enter select, Esc cancel)')),
        ...list.render(w),
      ],
      handleInput: (d) => list.handleInput(d),
      invalidate: () => list.invalidate(),
    };

    this.#overlayHandle = this.#tui.showOverlay(wrapper, {
      anchor: 'center',
      width: '70%',
      minWidth: 40,
      maxHeight: 14,
    });
    this.#tui.setFocus(wrapper);
    this.#tui.requestRender();
  }

  async #handleEnvCommand(arg: string): Promise<void> {
    try {
      this.#workers = await this.#client.listWorkers();
    } catch {
      // Fall back to cached workers list.
    }

    const pairedWorkers = this.#workers.filter((w) => w.status !== 'revoked');
    const trimmed = arg.trim();
    if (trimmed) {
      const lower = trimmed.toLowerCase();
      if (lower === 'none' || lower === 'hub') {
        await this.#applyEnvironmentSelection(null);
        return;
      }
      const matched = resolveWorkerByNameOrId(pairedWorkers, trimmed);
      if (!matched) {
        const names = pairedWorkers.map((w) => `${w.name} (${w.id})`).join(', ');
        this.#appendNotice(
          'Environment not found',
          `No paired worker matched "${trimmed}".${names ? `\nAvailable: ${names}` : '\nNo paired workers available.'}`,
          false,
          true,
        );
        return;
      }
      await this.#applyEnvironmentSelection(matched);
      return;
    }

    if (this.#overlayHandle) {
      this.#closeOverlay();
      return;
    }

    const activeEnvId =
      this.#currentThread?.environmentId ?? this.#selectedEnvironment?.id ?? null;

    const items: SelectItem[] = [
      {
        value: '__none__',
        label: `${activeEnvId === null ? '● ' : ''}No environment (Hub only)`,
        description: 'Run on Hub without a paired worker',
      },
      ...pairedWorkers.map((w) => {
        const acps = w.acpAgents.filter((a) => a.available).map((a) => a.id);
        const acpSummary = acps.length > 0 ? `ACP: ${acps.join(', ')}` : 'ACP: none';
        return {
          value: w.id,
          label: `${activeEnvId === w.id ? '● ' : ''}${w.name} [${w.status}]`,
          description: `${w.platform} · ${w.rootPath} · ${acpSummary}`,
        };
      }),
    ];

    const list = new SelectList(
      items,
      Math.min(12, Math.max(3, items.length)),
      this.#selectListTheme,
    );
    list.onSelect = (item) => {
      this.#closeOverlay();
      if (item.value === '__none__') {
        void this.#applyEnvironmentSelection(null);
        return;
      }
      const worker = pairedWorkers.find((w) => w.id === item.value) ?? null;
      void this.#applyEnvironmentSelection(worker);
    };
    list.onCancel = () => {
      this.#closeOverlay();
    };

    const wrapper: Component = {
      render: (w) => [
        ansi.bold(ansi.cyan('Select Environment (Enter select, Esc cancel)')),
        ...list.render(w),
      ],
      handleInput: (d) => list.handleInput(d),
      invalidate: () => list.invalidate(),
    };

    this.#overlayHandle = this.#tui.showOverlay(wrapper, {
      anchor: 'center',
      width: '80%',
      minWidth: 48,
      maxHeight: 16,
    });
    this.#tui.setFocus(wrapper);
    this.#tui.requestRender();
  }

  async #applyEnvironmentSelection(worker: WorkerRecord | null): Promise<void> {
    const nextId = worker ? worker.id : null;
    const nextLabel = worker ? worker.name : null;
    this.#selectedEnvironment = { id: nextId, label: nextLabel };

    if (this.#currentThread) {
      try {
        this.#currentThread = await this.#client.updateThread(this.#currentThread.id, {
          environmentId: nextId,
          environmentLabel: nextLabel,
        });
      } catch (err) {
        this.#appendNotice(
          'Environment update failed',
          err instanceof Error ? err.message : String(err),
          false,
          true,
        );
        return;
      }
    }

    this.#renderChrome();
    if (worker) {
      const acps = worker.acpAgents.filter((a) => a.available).map((a) => a.id);
      const acpInfo = acps.length > 0 ? ` · ACP: ${acps.join(', ')}` : '';
      this.#appendNotice(
        'Environment updated',
        `Attached to ${worker.name} [${worker.status}] (${worker.platform} · ${worker.rootPath}${acpInfo})`,
      );
    } else {
      this.#appendNotice('Environment updated', 'Set environment to No environment (Hub only).');
    }
  }

  async #approveLatestPlan(): Promise<void> {
    if (!this.#currentThread) {
      return;
    }

    const approvedPlanIds = new Set<string>();
    let latestPendingPlanId: string | null = null;
    for (let i = this.#entries.length - 1; i >= 0; i -= 1) {
      const entry = this.#entries[i];
      if (!entry || entry.kind !== 'event') {
        continue;
      }
      if (entry.event.type === 'plan_approved') {
        approvedPlanIds.add(entry.event.payload.planId);
      } else if (entry.event.type === 'plan_proposed') {
        if (!approvedPlanIds.has(entry.event.payload.planId)) {
          latestPendingPlanId = entry.event.payload.planId;
        }
        break;
      }
    }

    if (!latestPendingPlanId) {
      this.#appendNotice('Approve Plan', 'No pending proposed plan found in this thread.');
      return;
    }

    try {
      const res = await this.#client.approvePlan(
        this.#currentThread.id,
        latestPendingPlanId,
      );
      this.#currentThread = {
        ...this.#currentThread,
        mode: res.mode,
      };
      this.#renderChrome();
      this.#appendNotice(
        'Plan Approved',
        `Switched to ${res.mode} mode${res.runId ? ` and started run ${res.runId}` : ''}.`,
      );
    } catch (err) {
      this.#appendNotice(
        'Plan approval failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #openModelsPicker(): Promise<void> {
    if (this.#overlayHandle) {
      this.#closeOverlay();
      return;
    }

    const [endpoints, workers] = await Promise.all([
      this.#client.listCustomEndpoints().catch(() => this.#customEndpoints),
      this.#client.listWorkers().catch(() => this.#workers),
    ]);
    this.#customEndpoints = endpoints;
    this.#workers = workers;

    const selectedWorkerId =
      this.#currentThread?.environmentId ?? this.#selectedEnvironment?.id ?? null;
    const selectedWorker = selectedWorkerId
      ? (this.#workers.find((w) => w.id === selectedWorkerId && w.status !== 'revoked') ?? null)
      : null;

    const options = buildModelPickerOptions({
      endpoints: this.#customEndpoints,
      worker: selectedWorker,
    });

    const currentEngine = this.#currentThread?.agentEngine ?? 'pi';
    const currentModel = this.#currentThread?.model ?? 'auto';
    const items: SelectItem[] = options.map((opt) => {
      const isCurrent =
        opt.agentEngine === currentEngine && opt.model === currentModel;
      return {
        value: opt.id,
        label: `${isCurrent ? '● ' : ''}${opt.label}`,
        description: opt.description,
      };
    });

    const optionById = new Map(options.map((o) => [o.id, o]));
    const list = new SelectList(
      items,
      Math.min(12, Math.max(3, items.length)),
      this.#selectListTheme,
    );
    list.onSelect = (item) => {
      this.#closeOverlay();
      const chosen = optionById.get(item.value);
      if (!chosen || !this.#currentThread) {
        return;
      }
      void this.#client
        .updateThread(this.#currentThread.id, {
          agentEngine: chosen.agentEngine,
          model: chosen.model,
        })
        .then((updated) => {
          this.#currentThread = updated;
          this.#renderChrome();
          this.#appendNotice(
            'Model updated',
            `Active engine set to ${updated.agentEngine}, model set to ${updated.model}`,
          );
        })
        .catch((err: unknown) => {
          this.#appendNotice(
            'Model update failed',
            err instanceof Error ? err.message : String(err),
            false,
            true,
          );
        });
    };
    list.onCancel = () => {
      this.#closeOverlay();
    };

    const wrapper: Component = {
      render: (w) => [
        ansi.bold(ansi.cyan('Select Model / Engine (Enter select, Esc cancel)')),
        ...list.render(w),
      ],
      handleInput: (d) => list.handleInput(d),
      invalidate: () => list.invalidate(),
    };

    this.#overlayHandle = this.#tui.showOverlay(wrapper, {
      anchor: 'center',
      width: '80%',
      minWidth: 48,
      maxHeight: 16,
    });
    this.#tui.setFocus(wrapper);
    this.#tui.requestRender();
  }

  #closeOverlay(): void {
    if (!this.#overlayHandle) {
      return;
    }
    this.#overlayHandle.hide();
    this.#overlayHandle = null;
    if (this.#editor) {
      this.#tui.setFocus(this.#editor);
    }
    this.#tui.requestRender();
  }

  async #showDiff(): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    try {
      const changes = await this.#client.getChanges(this.#currentThread.id);
      if (changes.workerId === null) {
        this.#appendNotice('Workspace Diff', 'No worker environment attached to this thread.');
        return;
      }
      if (!changes.online) {
        this.#appendNotice('Workspace Diff', 'Attached worker is currently offline.');
        return;
      }
      if (changes.diff.files.length === 0) {
        this.#appendNotice('Workspace Diff', 'No uncommitted changes.');
        return;
      }
      const chunks: string[] = [
        `${changes.diff.files.length} file(s) changed (+${changes.diff.totalAdded}/-${changes.diff.totalRemoved})`,
      ];
      const maxWidth = Math.max(40, this.#terminal.columns - 2);
      for (const file of changes.diff.files.slice(0, 12)) {
        chunks.push(ansi.bold(`${file.status} ${file.path} (+${file.added}/-${file.removed})`));
        for (const hunk of file.hunks.slice(0, 4)) {
          chunks.push(formatUnifiedDiff(hunk.patch, maxWidth));
        }
      }
      this.#appendNotice('Workspace Diff', chunks.join('\n'));
    } catch (err) {
      this.#appendNotice(
        'Diff failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #runChecks(command?: string): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    try {
      const res = await this.#client.runChecks(this.#currentThread.id, command);
      const header = res.check.passed
        ? `Checks PASSED (${res.check.durationMs}ms): ${res.check.command}`
        : `Checks FAILED (exit ${res.check.exitCode}): ${res.check.command}`;
      this.#appendNotice(header, res.check.output.slice(0, 3000), false, !res.check.passed);
    } catch (err) {
      this.#appendNotice(
        'Checks failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #runSecondOpinion(): Promise<void> {
    if (!this.#currentThread) {
      return;
    }
    try {
      const review = await this.#client.secondOpinion(this.#currentThread.id);
      const lines = [
        `Reviewer: ${review.reviewerEngine} (${review.reviewerModel})`,
        `Verdict: ${review.passed === true ? 'PASS' : review.passed === false ? 'FAIL' : 'ADVISORY'}`,
        '',
        review.summary,
        ...review.findings.map((f) => `- ${f}`),
      ];
      this.#appendNotice('Second Opinion Review', lines.join('\n'), true);
    } catch (err) {
      this.#appendNotice(
        'Second Opinion failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #handleTmuxCommand(arg: string): Promise<void> {
    const val = arg.trim().toLowerCase();
    if (!val) {
      const s = this.#tmux.getStatus();
      this.#appendNotice(
        'tmux status',
        `active=${s.active} enabled=${s.enabled} inTmux=${s.inTmux} layout=${s.layout} panes=${s.managedPanes}`,
      );
      return;
    }
    if (val === 'on') {
      await this.#tmux.setEnabled(true);
      await this.#reconcileTmux();
      this.#renderChrome();
      return;
    }
    if (val === 'off') {
      await this.#tmux.setEnabled(false);
      this.#renderChrome();
      return;
    }
    if (isTmuxLayout(val)) {
      await this.#tmux.setLayout(val);
      this.#renderChrome();
      return;
    }
    this.#appendNotice(
      'tmux',
      'Usage: /tmux [on|off|main-vertical|main-horizontal|tiled|even-horizontal|even-vertical]',
      false,
      true,
    );
  }

  async #showMarket(refresh: boolean): Promise<void> {
    try {
      const snap = refresh
        ? await this.#client.refreshMarket()
        : await this.#client.getMarket();
      const lines: string[] = [
        `Indexed models: ${snap.totalModelsIndexed} · Catalog verified: ${snap.catalogVerifiedAt}`,
        '',
        '**Top Models:**',
        ...snap.topModels.slice(0, 6).map(
          (m) =>
            `- **${m.id}** — in $${m.inputUsdPer1M ?? '?'} / out $${m.outputUsdPer1M ?? '?'} per 1M` +
            (m.sweBenchVerified !== null ? ` · SWE ${m.sweBenchVerified}%` : ''),
        ),
      ];
      if (snap.recommendations.length > 0) {
        lines.push('', '**Recommendations:**');
        for (const rec of snap.recommendations.slice(0, 4)) {
          lines.push(`- **${rec.provider} ${rec.planName}** ($${rec.monthlyCostUsd}/mo): ${rec.reason}`);
        }
      }
      this.#appendNotice(
        refresh ? 'Market Snapshot (Refreshed)' : 'Market Snapshot',
        lines.join('\n'),
        true,
      );
    } catch (err) {
      this.#appendNotice(
        'Market lookup failed',
        err instanceof Error ? err.message : String(err),
        false,
        true,
      );
    }
  }

  async #reconcileTmux(): Promise<void> {
    if (this.#mini) {
      return;
    }
    await this.#tmux.reconcileActiveRuns(
      this.#activeRuns,
      this.#currentThread?.id ?? null,
    );
  }
}
