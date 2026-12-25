import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ActiveRunSummary } from '@cake/shared';

const execFileAsync = promisify(execFile);

export const TMUX_LAYOUTS = [
  'main-vertical',
  'main-horizontal',
  'tiled',
  'even-horizontal',
  'even-vertical',
] as const;

export type TmuxLayout = (typeof TMUX_LAYOUTS)[number];

export interface TrackedTmuxPane {
  paneId: string;
  runId: string;
  threadId: string;
  title: string;
  failed: boolean;
}

export interface TmuxExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type TmuxExecutor = (args: string[]) => Promise<TmuxExecResult>;

export interface TmuxMultiplexerConfig {
  enabled?: boolean | undefined;
  layout?: TmuxLayout | undefined;
  mainPanePercent?: number | undefined;
  minPaneWidth?: number | undefined;
  autoCloseOnDone?: boolean | undefined;
  hubUrl: string;
  sessionPath?: string | undefined;
  cakeBin?: string | undefined;
  cakeArgs?: readonly string[] | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  execTmux?: TmuxExecutor | undefined;
}

export interface TmuxStatus {
  active: boolean;
  enabled: boolean;
  inTmux: boolean;
  layout: TmuxLayout;
  managedPanes: number;
  panes: readonly TrackedTmuxPane[];
}

export function isTmuxLayout(value: string): value is TmuxLayout {
  return (TMUX_LAYOUTS as readonly string[]).includes(value);
}

/**
 * Quotes a command argument when passed through `psmux split-window` on Windows,
 * where trailing arguments are parsed as a command string rather than raw POSIX `execvp` argv.
 */
export function quoteCommandArgForPsmux(arg: string): string {
  if (!/[\s"]/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/"/g, '\\"')}"`;
}

async function defaultExecTmux(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<TmuxExecResult> {
  const candidates = env.PSMUX_SESSION ? ['psmux', 'tmux'] : ['tmux', 'psmux'];
  let lastError: TmuxExecResult = { code: 1, stdout: '', stderr: 'tmux/psmux command failed' };

  for (const bin of candidates) {
    try {
      const res = await execFileAsync(bin, args, { encoding: 'utf8', env });
      return {
        code: 0,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
      };
    } catch (err) {
      const error = err as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      if (error.code === 'ENOENT') {
        lastError = { code: 1, stdout: '', stderr: `${bin} not found` };
        continue;
      }
      return {
        code: typeof error.code === 'number' ? error.code : 1,
        stdout: typeof error.stdout === 'string' ? error.stdout : '',
        stderr:
          typeof error.stderr === 'string'
            ? error.stderr
            : (error.message ?? `${bin} command failed`),
      };
    }
  }
  return lastError;
}

/**
 * Manages `oh-my-opencode-slim`-style `tmux` split panes for Cake parallel subagent runs.
 */
export class TmuxMultiplexer {
  #enabled: boolean;
  #layout: TmuxLayout;
  readonly #mainPanePercent: number;
  readonly #minPaneWidth: number;
  readonly #autoCloseOnDone: boolean;
  readonly #hubUrl: string;
  readonly #sessionPath: string | undefined;
  readonly #cakeBin: string;
  readonly #cakeArgs: readonly string[];
  readonly #env: NodeJS.ProcessEnv;
  readonly #execTmux: TmuxExecutor;
  readonly #panes = new Map<string, TrackedTmuxPane>();
  #anchorPane: string | null = null;
  #reconcileQueue: Promise<void> = Promise.resolve();

  constructor(config: TmuxMultiplexerConfig) {
    this.#env = config.env ?? process.env;
    this.#enabled = config.enabled ?? true;
    this.#layout = config.layout ?? 'main-vertical';
    this.#mainPanePercent = config.mainPanePercent ?? 60;
    this.#minPaneWidth = config.minPaneWidth ?? 45;
    this.#autoCloseOnDone = config.autoCloseOnDone ?? true;
    this.#hubUrl = config.hubUrl;
    this.#sessionPath = config.sessionPath;
    this.#cakeBin = config.cakeBin ?? 'cake';
    this.#cakeArgs = config.cakeArgs ?? [];
    this.#execTmux = config.execTmux ?? ((args) => defaultExecTmux(args, this.#env));
  }

  isInTmux(): boolean {
    return Boolean(
      (this.#env.TMUX && this.#env.TMUX.trim() !== '') ||
        (this.#env.PSMUX_SESSION && this.#env.PSMUX_SESSION.trim() !== ''),
    );
  }

  isPsmux(): boolean {
    return Boolean(this.#env.PSMUX_SESSION && this.#env.PSMUX_SESSION.trim() !== '');
  }

  isActive(): boolean {
    return this.#enabled && this.isInTmux();
  }

  getStatus(): TmuxStatus {
    return {
      active: this.isActive(),
      enabled: this.#enabled,
      inTmux: this.isInTmux(),
      layout: this.#layout,
      managedPanes: this.#panes.size,
      panes: [...this.#panes.values()].map((pane) => ({ ...pane })),
    };
  }

  async setLayout(layout: TmuxLayout): Promise<void> {
    this.#layout = layout;
    if (this.isActive() && this.#panes.size > 0) {
      await this.#applyLayout();
    }
  }

  async setEnabled(enabled: boolean): Promise<void> {
    this.#enabled = enabled;
    if (!enabled) {
      await this.closeAllPanes();
    }
  }

  markThreadFailed(threadId: string): void {
    const pane = this.#panes.get(threadId);
    if (pane) {
      pane.failed = true;
    }
  }

  async reconcileActiveRuns(
    activeRuns: readonly ActiveRunSummary[],
    primaryThreadId: string | null,
  ): Promise<void> {
    const task = this.#reconcileQueue.then(() =>
      this.#reconcileInternal(activeRuns, primaryThreadId),
    );
    this.#reconcileQueue = task.catch(() => undefined);
    return task;
  }

  async closeAllPanes(): Promise<void> {
    const entries = [...this.#panes.values()];
    this.#panes.clear();
    for (const pane of entries) {
      await this.#execTmux(['kill-pane', '-t', pane.paneId]);
    }
  }

  async #reconcileInternal(
    activeRuns: readonly ActiveRunSummary[],
    primaryThreadId: string | null,
  ): Promise<void> {
    if (!this.isActive()) {
      return;
    }

    let layoutDirty = false;
    const anchor = await this.#resolveAnchorPane();

    for (const run of activeRuns) {
      if (run.threadId === primaryThreadId || this.#panes.has(run.threadId)) {
        continue;
      }

      const windowWidth = await this.#getWindowWidth(anchor);
      if (windowWidth !== null && windowWidth < this.#minPaneWidth) {
        continue;
      }

      const rawChildArgs = [
        this.#cakeBin,
        ...this.#cakeArgs,
        '--mini',
        '--thread',
        run.threadId,
        '--hub',
        this.#hubUrl,
        '--auto-exit',
        ...(this.#sessionPath ? ['--session', this.#sessionPath] : []),
      ];
      const childArgs = this.isPsmux()
        ? rawChildArgs.map(quoteCommandArgForPsmux)
        : rawChildArgs;

      const splitArgs = [
        'split-window',
        '-d',
        '-P',
        '-F',
        '#{pane_id}',
        ...(anchor ? ['-t', anchor] : []),
        '--',
        ...childArgs,
      ];

      const splitRes = await this.#execTmux(splitArgs);
      const paneId = splitRes.stdout.trim();
      if (splitRes.code === 0 && paneId !== '') {
        this.#panes.set(run.threadId, {
          paneId,
          runId: run.runId,
          threadId: run.threadId,
          title: run.title,
          failed: false,
        });
        layoutDirty = true;
      }
    }

    const activeThreadIds = new Set(activeRuns.map((run) => run.threadId));
    for (const [threadId, pane] of [...this.#panes.entries()]) {
      if (activeThreadIds.has(threadId)) {
        continue;
      }
      if (this.#autoCloseOnDone && !pane.failed) {
        await this.#execTmux(['kill-pane', '-t', pane.paneId]);
        this.#panes.delete(threadId);
        layoutDirty = true;
      }
    }

    if (layoutDirty && this.#panes.size > 0) {
      await this.#applyLayout(anchor);
    }
  }

  async #resolveAnchorPane(): Promise<string | null> {
    const envPane = this.#env.TMUX_PANE?.trim();
    if (envPane) {
      this.#anchorPane = envPane;
      return envPane;
    }
    if (this.#anchorPane) {
      return this.#anchorPane;
    }
    const res = await this.#execTmux(['display-message', '-p', '#{pane_id}']);
    const paneId = res.stdout.trim();
    if (res.code === 0 && paneId !== '') {
      this.#anchorPane = paneId;
      return paneId;
    }
    return null;
  }

  async #getWindowWidth(anchor: string | null): Promise<number | null> {
    const args = [
      'display-message',
      '-p',
      ...(anchor ? ['-t', anchor] : []),
      '#{window_width}',
    ];
    const res = await this.#execTmux(args);
    if (res.code !== 0) {
      return null;
    }
    const parsed = Number.parseInt(res.stdout.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  async #applyLayout(anchorOverride?: string | null): Promise<void> {
    const anchor = anchorOverride ?? (await this.#resolveAnchorPane());
    await this.#execTmux([
      'select-layout',
      ...(anchor ? ['-t', anchor] : []),
      this.#layout,
    ]);

    if (anchor && this.#layout === 'main-vertical') {
      await this.#execTmux([
        'resize-pane',
        '-t',
        anchor,
        '-x',
        `${this.#mainPanePercent}%`,
      ]);
    } else if (anchor && this.#layout === 'main-horizontal') {
      await this.#execTmux([
        'resize-pane',
        '-t',
        anchor,
        '-y',
        `${this.#mainPanePercent}%`,
      ]);
    }
  }
}
