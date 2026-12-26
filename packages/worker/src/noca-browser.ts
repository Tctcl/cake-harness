import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  NocaActionRequest,
  NocaActionResult,
  NocaObservation,
  NocaObservationNode,
} from '@cake/shared';
import WebSocket from 'ws';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import type { WorkerPolicyFile } from './policy.js';

export const DEFAULT_CDP_CALL_TIMEOUT_MS = 15_000;
export const DEFAULT_NAVIGATE_TIMEOUT_MS = 8_000;
export const NAVIGATE_SETTLE_MS = 150;

export interface BrowserObservation extends NocaObservation {
  screenshotBase64?: string;
}

export interface BrowserObserveOptions {
  url?: string;
  includeScreenshot?: boolean;
  screenshotFormat?: 'jpeg' | 'png';
  screenshotQuality?: number;
}

export type BrowserActionType = NocaActionRequest['action'] | 'scroll' | 'select';

export interface BrowserActionRequest extends Omit<NocaActionRequest, 'action'> {
  action: BrowserActionType;
  deltaY?: number;
  deltaX?: number;
  direction?: 'up' | 'down' | 'left' | 'right';
  value?: string;
  includeScreenshot?: boolean;
}

export type NocaObserveResponse =
  | { ok: true; observation: BrowserObservation }
  | { ok: false; code: 'POLICY_DENIED' | 'CONTROLLER_ERROR'; error: string };

export interface CdpTransport {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  on(event: 'message', listener: (data: WebSocket.RawData) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  once(event: 'open', listener: () => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
}

export interface NocaBrowserControllerOptions {
  cdpCallTimeoutMs?: number;
  navigateTimeoutMs?: number;
  navigateSettleMs?: number;
  connectTransport?: () => Promise<CdpTransport>;
}

interface CdpPendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

function findBrowserExecutable(): string | null {
  const fromEnv = process.env.CAKE_BROWSER_PATH ?? process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
    const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    candidates.push(
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function computeBrowserStateId(
  generation: number,
  url: string,
  title: string,
  nodes: readonly NocaObservationNode[],
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({ url, title, nodes }))
    .digest('hex')
    .slice(0, 12);
  return `br-${generation}-${digest}`;
}

function computeScrollDeltas(req: BrowserActionRequest): { dx: number; dy: number } {
  const DEFAULT_STEP = 400;
  let dx = typeof req.deltaX === 'number' && Number.isFinite(req.deltaX) ? req.deltaX : 0;
  let dy = typeof req.deltaY === 'number' && Number.isFinite(req.deltaY) ? req.deltaY : 0;

  if (req.direction === 'up') {
    dy = typeof req.deltaY === 'number' ? -Math.abs(req.deltaY) : -DEFAULT_STEP;
  } else if (req.direction === 'down') {
    dy = typeof req.deltaY === 'number' ? Math.abs(req.deltaY) : DEFAULT_STEP;
  } else if (req.direction === 'left') {
    dx = typeof req.deltaX === 'number' ? -Math.abs(req.deltaX) : -DEFAULT_STEP;
  } else if (req.direction === 'right') {
    dx = typeof req.deltaX === 'number' ? Math.abs(req.deltaX) : DEFAULT_STEP;
  } else if (dx === 0 && dy === 0) {
    dy = DEFAULT_STEP;
  }

  return { dx, dy };
}

async function resolveExternalCdpWsUrl(cdpUrl: string): Promise<string> {
  const parsed = new URL(cdpUrl);
  if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
    return cdpUrl;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported CAKE_BROWSER_CDP_URL protocol: ${parsed.protocol}`);
  }

  const base = cdpUrl.replace(/\/+$/, '');
  const listRes = await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(5_000) });
  if (listRes.ok) {
    const targets = (await listRes.json()) as Array<{
      type?: string;
      url?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget =
      targets.find(
        (t) =>
          t.type === 'page' &&
          typeof t.webSocketDebuggerUrl === 'string' &&
          !t.url?.startsWith('devtools://'),
      ) ?? targets.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string');
    if (pageTarget?.webSocketDebuggerUrl) {
      return pageTarget.webSocketDebuggerUrl;
    }
  }

  try {
    const newRes = await fetch(`${base}/json/new?about:blank`, {
      method: 'PUT',
      signal: AbortSignal.timeout(5_000),
    });
    if (newRes.ok) {
      const created = (await newRes.json()) as { webSocketDebuggerUrl?: string };
      if (created.webSocketDebuggerUrl) {
        return created.webSocketDebuggerUrl;
      }
    }
  } catch {
    // Fallback to /json/version below
  }

  const versionRes = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(5_000) });
  if (versionRes.ok) {
    const info = (await versionRes.json()) as { webSocketDebuggerUrl?: string };
    if (info.webSocketDebuggerUrl) {
      return info.webSocketDebuggerUrl;
    }
  }

  throw new Error(`No debuggable CDP page target found at ${base}`);
}

const EXTRACT_DOM_SCRIPT = `(() => {
  const selectorFor = (el) => {
    if (el.id) return '#' + CSS.escape(el.id);
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute('name');
    if (name) return tag + '[name="' + name.replace(/"/g, '\\"') + '"]';
    const aria = el.getAttribute('aria-label');
    if (aria) return tag + '[aria-label="' + aria.replace(/"/g, '\\"') + '"]';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== 'html') {
      const t = cur.tagName.toLowerCase();
      let idx = 1;
      let sib = cur.previousElementSibling;
      while (sib) { if (sib.tagName === cur.tagName) idx++; sib = sib.previousElementSibling; }
      parts.unshift(t + ':nth-of-type(' + idx + ')');
      cur = cur.parentElement;
      if (parts.length >= 4) break;
    }
    return parts.join(' > ');
  };
  const candidates = Array.from(document.querySelectorAll(
    'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [tabindex]:not([tabindex="-1"])'
  ));
  const nodes = [];
  for (const el of candidates) {
    if (nodes.length >= 100) break;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    const role = el.getAttribute('role') || el.tagName.toLowerCase();
    const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.innerText || el.value || '').trim().slice(0, 80);
    const text = (el.innerText || el.value || '').trim().slice(0, 120);
    nodes.push({
      index: nodes.length,
      role,
      name,
      text: text || undefined,
      selector: selectorFor(el),
      bounds: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    });
  }
  return {
    title: document.title || '',
    url: window.location.href || '',
    nodes,
  };
})()`;

/**
 * NVIDIA NOCA-aligned Browser CDP controller with cryptographic `state_id` verification.
 * Strictly gated by `policy.allowBrowser` (default `false`).
 */
export class NocaBrowserController {
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly onActivity: ((entry: WorkerLocalActivityEntry) => void) | undefined;
  private readonly options: NocaBrowserControllerOptions | undefined;

  private proc: ChildProcess | null = null;
  private ws: CdpTransport | null = null;
  private attachedExternal = false;
  private userDataDir: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPendingCall>();
  private readonly eventListeners = new Map<string, Set<(params: unknown) => void>>();
  private generation = 0;
  private currentStateId: string | null = null;
  private lastNodes: NocaObservationNode[] = [];

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    onActivity?: (entry: WorkerLocalActivityEntry) => void,
    options?: NocaBrowserControllerOptions,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.onActivity = onActivity;
    this.options = options;
  }

  get stateId(): string | null {
    return this.currentStateId;
  }

  private get cdpCallTimeoutMs(): number {
    return this.options?.cdpCallTimeoutMs ?? DEFAULT_CDP_CALL_TIMEOUT_MS;
  }

  private get navigateTimeoutMs(): number {
    return this.options?.navigateTimeoutMs ?? DEFAULT_NAVIGATE_TIMEOUT_MS;
  }

  private get navigateSettleMs(): number {
    return this.options?.navigateSettleMs ?? NAVIGATE_SETTLE_MS;
  }

  async observe(urlOrOptions?: string | BrowserObserveOptions): Promise<NocaObserveResponse> {
    const start = Date.now();
    const opts: BrowserObserveOptions =
      typeof urlOrOptions === 'string' ? { url: urlOrOptions } : (urlOrOptions ?? {});
    const policy = this.getPolicy();
    if (!policy.allowBrowser) {
      const error = 'Browser automation is disabled by worker policy (allowBrowser: false)';
      this.recordActivity(
        'policy',
        `browser observe${opts.url ? ` ${opts.url}` : ''}`,
        error,
        0,
        false,
      );
      return { ok: false, code: 'POLICY_DENIED', error };
    }

    try {
      await this.ensureConnected();
      if (opts.url) {
        this.validateBrowserUrl(opts.url);
        await this.navigateToUrl(opts.url);
      }
      const observation = await this.captureObservation(start, opts);
      this.recordActivity(
        'browser',
        `observe ${observation.url ?? ''}`.trim(),
        `stateId=${observation.stateId} (${observation.nodes.length} nodes)`,
        observation.durationMs,
        true,
      );
      return { ok: true, observation };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - start;
      this.recordActivity('browser', 'observe', message, durationMs, false);
      return { ok: false, code: 'CONTROLLER_ERROR', error: message };
    }
  }

  async executeAction(req: BrowserActionRequest): Promise<NocaActionResult> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowBrowser) {
      const detail = 'Browser automation is disabled by worker policy (allowBrowser: false)';
      this.recordActivity('policy', `browser ${req.action}`, detail, 0, false, req.opId);
      return {
        ok: false,
        code: 'POLICY_DENIED',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs: Date.now() - start,
      };
    }

    if (req.action === 'observe') {
      const obsOpts: BrowserObserveOptions = {};
      if (req.url !== undefined) {
        obsOpts.url = req.url;
      }
      if (req.includeScreenshot !== undefined) {
        obsOpts.includeScreenshot = req.includeScreenshot;
      }
      const obs = await this.observe(obsOpts);
      if (!obs.ok) {
        return {
          ok: false,
          code: obs.code,
          stateId: this.currentStateId ?? '',
          detail: obs.error,
          durationMs: Date.now() - start,
        };
      }
      return {
        ok: true,
        code: 'OK',
        stateId: obs.observation.stateId,
        detail: `Observed ${obs.observation.nodes.length} nodes`,
        durationMs: Date.now() - start,
        observation: obs.observation,
      };
    }

    // `navigate` is allowed without prior state; if a prior state exists and a non-empty stateId is supplied, enforce it.
    if (req.action === 'navigate') {
      if (this.currentStateId !== null && req.stateId && req.stateId !== this.currentStateId) {
        const detail = `Stale stateId: expected ${this.currentStateId}, got ${req.stateId}`;
        this.recordActivity('browser', 'navigate', detail, Date.now() - start, false, req.opId);
        return {
          ok: false,
          code: 'STALE_STATE',
          stateId: this.currentStateId,
          detail,
          durationMs: Date.now() - start,
        };
      }
      if (!req.url) {
        return {
          ok: false,
          code: 'CONTROLLER_ERROR',
          stateId: this.currentStateId ?? '',
          detail: 'navigate action requires url',
          durationMs: Date.now() - start,
        };
      }
      const obsOpts: BrowserObserveOptions = { url: req.url };
      if (req.includeScreenshot !== undefined) {
        obsOpts.includeScreenshot = req.includeScreenshot;
      }
      const obs = await this.observe(obsOpts);
      if (!obs.ok) {
        return {
          ok: false,
          code: obs.code,
          stateId: this.currentStateId ?? '',
          detail: obs.error,
          durationMs: Date.now() - start,
        };
      }
      return {
        ok: true,
        code: 'OK',
        stateId: obs.observation.stateId,
        detail: `Navigated to ${req.url}`,
        durationMs: Date.now() - start,
        observation: obs.observation,
      };
    }

    // All mutating interactive actions require exact state_id match BEFORE touching the browser.
    if (!this.currentStateId || req.stateId !== this.currentStateId) {
      const detail = `Stale stateId: expected ${this.currentStateId ?? '<none>'}, got ${req.stateId}`;
      this.recordActivity('browser', `${req.action}`, detail, Date.now() - start, false, req.opId);
      return {
        ok: false,
        code: 'STALE_STATE',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs: Date.now() - start,
      };
    }

    try {
      await this.ensureConnected();
      const targetSelector = this.resolveSelector(req);

      if (req.action === 'click') {
        await this.evalJs(
          `(() => { const el = document.querySelector(${JSON.stringify(targetSelector)}); if (!el) throw new Error('Element not found'); el.scrollIntoView({ block: 'center' }); el.click(); return true; })()`,
        );
      } else if (req.action === 'focus') {
        await this.evalJs(
          `(() => { const el = document.querySelector(${JSON.stringify(targetSelector)}); if (!el) throw new Error('Element not found'); el.focus(); return true; })()`,
        );
      } else if (req.action === 'type') {
        if (targetSelector) {
          await this.evalJs(
            `(() => { const el = document.querySelector(${JSON.stringify(targetSelector)}); if (!el) throw new Error('Element not found'); el.focus(); return true; })()`,
          );
        }
        await this.cdpCall('Input.insertText', { text: req.text ?? '' });
      } else if (req.action === 'key') {
        const key = req.key ?? 'Enter';
        await this.cdpCall('Input.dispatchKeyEvent', { type: 'keyDown', key });
        await this.cdpCall('Input.dispatchKeyEvent', { type: 'keyUp', key });
      } else if (req.action === 'scroll') {
        const { dx, dy } = computeScrollDeltas(req);
        if (targetSelector) {
          await this.evalJs(
            `(() => { const el = document.querySelector(${JSON.stringify(targetSelector)}); if (!el) throw new Error('Element not found'); if (typeof el.scrollBy === 'function') { el.scrollBy({ left: ${dx}, top: ${dy}, behavior: 'instant' }); } else { el.scrollLeft += ${dx}; el.scrollTop += ${dy}; } return true; })()`,
          );
        } else {
          await this.evalJs(`(() => { window.scrollBy(${dx}, ${dy}); return true; })()`);
        }
      } else if (req.action === 'select') {
        const selectValue = req.value ?? req.text;
        if (selectValue === undefined) {
          throw new Error('select action requires value or text');
        }
        await this.evalJs(
          `(() => {
            const el = document.querySelector(${JSON.stringify(targetSelector)});
            if (!el) throw new Error('Element not found');
            if (el.tagName.toLowerCase() !== 'select') throw new Error('Target element is not a <select>');
            const val = ${JSON.stringify(selectValue)};
            el.value = val;
            if (el.value !== val) {
              const opt = Array.from(el.options).find((o) => o.value === val || o.text.trim() === val);
              if (!opt) throw new Error('Option not found: ' + val);
              opt.selected = true;
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          })()`,
        );
      } else {
        throw new Error(`Unsupported browser action: ${String(req.action)}`);
      }

      const captureOpts: BrowserObserveOptions = {};
      if (req.includeScreenshot !== undefined) {
        captureOpts.includeScreenshot = req.includeScreenshot;
      }
      const observation = await this.captureObservation(start, captureOpts);
      const durationMs = Date.now() - start;
      this.recordActivity(
        'browser',
        `${req.action} ${targetSelector || req.key || ''}`.trim(),
        `ok -> ${observation.stateId}`,
        durationMs,
        true,
        req.opId,
      );
      return {
        ok: true,
        code: 'OK',
        stateId: observation.stateId,
        detail: `${req.action} completed`,
        durationMs,
        observation,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - start;
      this.recordActivity('browser', req.action, detail, durationMs, false, req.opId);
      return {
        ok: false,
        code: 'CONTROLLER_ERROR',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs,
      };
    }
  }

  async captureScreenshot(
    format: 'jpeg' | 'png' = 'jpeg',
    quality = 75,
  ): Promise<string> {
    const params: Record<string, unknown> = { format };
    if (format === 'jpeg') {
      params.quality = quality;
    }
    const res = (await this.cdpCall('Page.captureScreenshot', params)) as {
      data?: string;
    };
    if (typeof res?.data !== 'string' || res.data.length === 0) {
      throw new Error('CDP Page.captureScreenshot returned empty image data');
    }
    return res.data;
  }

  /**
   * Immediately terminates the owned browser process (if launched by Cake) and closes CDP connections.
   * When attached to an external browser via `CAKE_BROWSER_CDP_URL`, only the CDP WebSocket is closed.
   */
  stop(): number {
    let killed = 0;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error('Browser controller stopped'));
    }
    this.eventListeners.clear();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    if (this.proc) {
      killed = 1;
      try {
        this.proc.kill('SIGKILL');
      } catch {
        try {
          this.proc.kill();
        } catch {
          // Ignore
        }
      }
      this.proc = null;
    }
    if (this.userDataDir) {
      try {
        rmSync(this.userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure on locked files
      }
      this.userDataDir = null;
    }
    this.attachedExternal = false;
    this.currentStateId = null;
    this.lastNodes = [];
    return killed;
  }

  private resolveSelector(req: BrowserActionRequest): string {
    if (req.selector) {
      return req.selector;
    }
    if (typeof req.targetIndex === 'number') {
      const node = this.lastNodes.find((n) => n.index === req.targetIndex);
      if (node?.selector) {
        return node.selector;
      }
      throw new Error(`No node found at targetIndex ${req.targetIndex}`);
    }
    if (req.action === 'click' || req.action === 'focus' || req.action === 'select') {
      throw new Error(`${req.action} requires selector or targetIndex`);
    }
    return '';
  }

  private validateBrowserUrl(url: string): void {
    const parsed = new URL(url);
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'about:' &&
      parsed.protocol !== 'data:'
    ) {
      throw new Error(`Unsupported or disallowed browser URL protocol: ${parsed.protocol}`);
    }
  }

  private attachTransportListeners(ws: CdpTransport): void {
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          id?: number;
          method?: string;
          params?: unknown;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number') {
          const call = this.pending.get(msg.id);
          if (call) {
            this.pending.delete(msg.id);
            clearTimeout(call.timer);
            if (msg.error) {
              call.reject(new Error(msg.error.message ?? 'CDP error'));
            } else {
              call.resolve(msg.result);
            }
          }
        } else if (typeof msg.method === 'string') {
          const listeners = this.eventListeners.get(msg.method);
          if (listeners) {
            for (const listener of [...listeners]) {
              listener(msg.params);
            }
          }
        }
      } catch {
        // Ignore unparseable CDP events
      }
    });

    ws.on('close', () => {
      for (const [id, call] of this.pending) {
        this.pending.delete(id);
        clearTimeout(call.timer);
        call.reject(new Error('CDP WebSocket closed'));
      }
      this.eventListeners.clear();
    });
  }

  private async connectWebSocket(targetWsUrl: string): Promise<void> {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const ws = new WebSocket(targetWsUrl);
      this.ws = ws;
      ws.once('open', () => resolvePromise());
      ws.once('error', (err) => rejectPromise(err));
      this.attachTransportListeners(ws);
    });
  }

  private async ensureConnected(): Promise<void> {
    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      (this.proc !== null || this.attachedExternal)
    ) {
      return;
    }
    this.stop();

    if (this.options?.connectTransport) {
      const transport = await this.options.connectTransport();
      this.ws = transport;
      this.attachedExternal = true;
      this.attachTransportListeners(transport);
      await this.cdpCall('Page.enable');
      await this.cdpCall('Runtime.enable');
      return;
    }

    const externalCdpUrl = process.env.CAKE_BROWSER_CDP_URL?.trim();
    if (externalCdpUrl) {
      const targetWsUrl = await resolveExternalCdpWsUrl(externalCdpUrl);
      this.attachedExternal = true;
      await this.connectWebSocket(targetWsUrl);
      await this.cdpCall('Page.enable');
      await this.cdpCall('Runtime.enable');
      return;
    }

    const exe = findBrowserExecutable();
    if (!exe) {
      throw new Error('No Chrome/Edge executable found (set CAKE_BROWSER_PATH to override)');
    }

    const userDataDir = mkdtempSync(join(tmpdir(), 'cake-noca-browser-'));
    this.userDataDir = userDataDir;
    const headed =
      process.env.CAKE_BROWSER_HEADED === '1' || process.env.CAKE_BROWSER_HEADED === 'true';

    const launchArgs = [
      ...(headed ? [] : ['--headless=new', '--disable-gpu']),
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ];

    const proc = spawn(exe, launchArgs, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: !headed,
    });
    this.proc = proc;

    const devtoolsUrl = await new Promise<string>((resolvePromise, rejectPromise) => {
      let stderrBuf = '';
      const timer = setTimeout(() => {
        rejectPromise(new Error('Timed out waiting for browser DevTools WebSocket URL'));
      }, 10_000);

      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8');
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match?.[1]) {
          clearTimeout(timer);
          resolvePromise(match[1]);
        }
      });

      proc.once('exit', (code) => {
        clearTimeout(timer);
        rejectPromise(new Error(`Browser exited early with code ${code ?? 'unknown'}`));
      });
      proc.once('error', (err) => {
        clearTimeout(timer);
        rejectPromise(err);
      });
    });

    const parsed = new URL(devtoolsUrl);
    const targetsRes = await fetch(`http://${parsed.host}/json/list`, {
      signal: AbortSignal.timeout(5_000),
    });
    const targets = (await targetsRes.json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    const targetWsUrl = pageTarget?.webSocketDebuggerUrl ?? devtoolsUrl;

    await this.connectWebSocket(targetWsUrl);
    await this.cdpCall('Page.enable');
    await this.cdpCall('Runtime.enable');
  }

  private cdpCall(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not connected'));
    }
    const id = this.nextId++;
    const timeoutMs = this.cdpCallTimeoutMs;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          rejectPromise(new Error(`CDP call ${method} timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);

      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.ws?.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private addCdpEventListener(method: string, listener: (params: unknown) => void): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.eventListeners.delete(method);
      }
    };
  }

  private async evalJs<T = unknown>(expression: string): Promise<T> {
    const res = (await this.cdpCall('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })) as {
      result?: { value?: T };
      exceptionDetails?: { text?: string; exception?: { description?: string } };
    };
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ??
          res.exceptionDetails.text ??
          'Browser JS evaluation error',
      );
    }
    return res.result?.value as T;
  }

  private async navigateToUrl(url: string): Promise<void> {
    let loadFired = false;
    let resolveLoad: (() => void) | null = null;
    const loadPromise = new Promise<void>((resolve) => {
      resolveLoad = resolve;
    });
    const removeListener = this.addCdpEventListener('Page.loadEventFired', () => {
      loadFired = true;
      resolveLoad?.();
    });

    try {
      const navResult = (await this.cdpCall('Page.navigate', { url })) as
        | { frameId?: string; loaderId?: string; errorText?: string }
        | undefined;
      if (navResult?.errorText) {
        throw new Error(`Navigation failed: ${navResult.errorText}`);
      }

      const timeoutMs = this.navigateTimeoutMs;
      let stopped = false;
      let maxTimer: NodeJS.Timeout | undefined;
      let pollTimer: NodeJS.Timeout | undefined;

      const waitCompletion = new Promise<void>((resolve) => {
        if (loadFired) {
          resolve();
          return;
        }
        maxTimer = setTimeout(() => {
          stopped = true;
          resolve();
        }, timeoutMs);

        const checkReadyState = async () => {
          if (stopped || loadFired) {
            return;
          }
          try {
            const state = await this.evalJs<string>('document.readyState');
            if (state === 'complete') {
              stopped = true;
              resolve();
              return;
            }
          } catch {
            // Context may be mid-navigation; retry on next poll tick
          }
          if (!stopped && !loadFired) {
            pollTimer = setTimeout(() => {
              void checkReadyState();
            }, 100);
          }
        };

        // Same-document navigations omit loaderId; otherwise give Page.loadEventFired a short head start.
        const initialPollDelayMs = navResult?.loaderId ? 200 : 0;
        pollTimer = setTimeout(() => {
          void checkReadyState();
        }, initialPollDelayMs);

        void loadPromise.then(() => {
          stopped = true;
          resolve();
        });
      });

      try {
        await waitCompletion;
      } finally {
        stopped = true;
        if (maxTimer) {
          clearTimeout(maxTimer);
        }
        if (pollTimer) {
          clearTimeout(pollTimer);
        }
      }

      if (this.navigateSettleMs > 0) {
        await new Promise((r) => setTimeout(r, this.navigateSettleMs));
      }
    } finally {
      removeListener();
    }
  }

  private async captureObservation(
    startMs: number,
    options?: BrowserObserveOptions,
  ): Promise<BrowserObservation> {
    const extracted = await this.evalJs<{
      title: string;
      url: string;
      nodes: NocaObservationNode[];
    }>(EXTRACT_DOM_SCRIPT);
    this.generation += 1;
    const stateId = computeBrowserStateId(
      this.generation,
      extracted.url,
      extracted.title,
      extracted.nodes,
    );
    this.currentStateId = stateId;
    this.lastNodes = extracted.nodes;

    const observation: BrowserObservation = {
      lane: 'browser',
      stateId,
      title: extracted.title,
      url: extracted.url,
      capturedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      nodes: extracted.nodes,
    };

    if (options?.includeScreenshot) {
      observation.screenshotBase64 = await this.captureScreenshot(
        options.screenshotFormat ?? 'jpeg',
        options.screenshotQuality ?? 75,
      );
      observation.durationMs = Date.now() - startMs;
    }

    return observation;
  }

  private recordActivity(
    kind: 'browser' | 'policy',
    details: string,
    result: string,
    durationMs: number,
    allowed: boolean,
    opId?: string,
  ): void {
    const input: Parameters<ActivityLog['append']>[0] = {
      agent: 'noca-browser',
      kind,
      details,
      result,
      durationMs,
      allowed,
    };
    if (opId !== undefined) {
      input.opId = opId;
    }
    const entry = this.activityLog.append(input);
    this.onActivity?.(entry);
  }
}
