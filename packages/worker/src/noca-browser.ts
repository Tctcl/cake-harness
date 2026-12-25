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

export type NocaObserveResponse =
  | { ok: true; observation: NocaObservation }
  | { ok: false; code: 'POLICY_DENIED' | 'CONTROLLER_ERROR'; error: string };

interface CdpPendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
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

  private proc: ChildProcess | null = null;
  private ws: WebSocket | null = null;
  private userDataDir: string | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPendingCall>();
  private generation = 0;
  private currentStateId: string | null = null;
  private lastNodes: NocaObservationNode[] = [];

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    onActivity?: (entry: WorkerLocalActivityEntry) => void,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.onActivity = onActivity;
  }

  get stateId(): string | null {
    return this.currentStateId;
  }

  async observe(url?: string): Promise<NocaObserveResponse> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowBrowser) {
      const error = 'Browser automation is disabled by worker policy (allowBrowser: false)';
      this.recordActivity('policy', `browser observe${url ? ` ${url}` : ''}`, error, 0, false);
      return { ok: false, code: 'POLICY_DENIED', error };
    }

    try {
      await this.ensureConnected();
      if (url) {
        this.validateBrowserUrl(url);
        await this.navigateToUrl(url);
      }
      const observation = await this.captureObservation(start);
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

  async executeAction(req: NocaActionRequest): Promise<NocaActionResult> {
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
      const obs = await this.observe(req.url);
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
      const obs = await this.observe(req.url);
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
      }

      const observation = await this.captureObservation(start);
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

  /**
   * Immediately terminates the browser process and closes CDP connections.
   */
  stop(): number {
    let killed = 0;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(new Error('Browser controller stopped'));
    }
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
    this.currentStateId = null;
    this.lastNodes = [];
    return killed;
  }

  private resolveSelector(req: NocaActionRequest): string {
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
    if (req.action === 'click' || req.action === 'focus') {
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

  private async ensureConnected(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.proc) {
      return;
    }
    this.stop();

    const exe = findBrowserExecutable();
    if (!exe) {
      throw new Error('No Chrome/Edge executable found (set CAKE_BROWSER_PATH to override)');
    }

    const userDataDir = mkdtempSync(join(tmpdir(), 'cake-noca-browser-'));
    this.userDataDir = userDataDir;

    const proc = spawn(
      exe,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu',
        '--disable-background-networking',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      },
    );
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
    const targetsRes = await fetch(`http://${parsed.host}/json/list`);
    const targets = (await targetsRes.json()) as Array<{
      type: string;
      webSocketDebuggerUrl?: string;
    }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    const targetWsUrl = pageTarget?.webSocketDebuggerUrl ?? devtoolsUrl;

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const ws = new WebSocket(targetWsUrl);
      this.ws = ws;
      ws.once('open', () => resolvePromise());
      ws.once('error', (err) => rejectPromise(err));
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as {
            id?: number;
            result?: unknown;
            error?: { message?: string };
          };
          if (typeof msg.id === 'number') {
            const call = this.pending.get(msg.id);
            if (call) {
              this.pending.delete(msg.id);
              if (msg.error) {
                call.reject(new Error(msg.error.message ?? 'CDP error'));
              } else {
                call.resolve(msg.result);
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
          call.reject(new Error('CDP WebSocket closed'));
        }
      });
    });

    await this.cdpCall('Page.enable');
    await this.cdpCall('Runtime.enable');
  }

  private cdpCall(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not connected'));
    }
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      this.ws?.send(JSON.stringify({ id, method, params }));
    });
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
    await this.cdpCall('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 350));
  }

  private async captureObservation(startMs: number): Promise<NocaObservation> {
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
    return {
      lane: 'browser',
      stateId,
      title: extracted.title,
      url: extracted.url,
      capturedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      nodes: extracted.nodes,
    };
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
