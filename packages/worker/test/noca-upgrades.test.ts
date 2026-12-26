import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { ActivityLog } from '../src/activity-log.js';
import {
  type CdpTransport,
  DEFAULT_CDP_CALL_TIMEOUT_MS,
  NocaBrowserController,
} from '../src/noca-browser.js';
import {
  escapeSendKeysText,
  NocaDesktopController,
  PERSISTENT_UIA_SCRIPT,
  type UiaHelperResponse,
} from '../src/noca-desktop.js';
import { createDefaultPolicy, type WorkerPolicyFile } from '../src/policy.js';

const tempDirs: string[] = [];
const originalCdpUrl = process.env.CAKE_BROWSER_CDP_URL;
const originalHeaded = process.env.CAKE_BROWSER_HEADED;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makePolicy(root: string, overrides: Partial<WorkerPolicyFile> = {}): WorkerPolicyFile {
  return {
    ...createDefaultPolicy(root),
    ...overrides,
  };
}

class MockCdpTransport extends EventEmitter implements CdpTransport {
  readyState: number = WebSocket.OPEN;
  readonly sentMessages: Array<{ id: number; method: string; params: Record<string, unknown> }> =
    [];
  private readonly handler: (
    msg: { id: number; method: string; params: Record<string, unknown> },
    transport: MockCdpTransport,
  ) => void;

  constructor(
    handler: (
      msg: { id: number; method: string; params: Record<string, unknown> },
      transport: MockCdpTransport,
    ) => void,
  ) {
    super();
    this.handler = handler;
  }

  send(data: string): void {
    const parsed = JSON.parse(data) as {
      id: number;
      method: string;
      params: Record<string, unknown>;
    };
    this.sentMessages.push(parsed);
    queueMicrotask(() => this.handler(parsed, this));
  }

  emitResult(id: number, result: unknown = {}): void {
    this.emit('message', Buffer.from(JSON.stringify({ id, result }), 'utf8'));
  }

  emitEvent(method: string, params: unknown = {}): void {
    this.emit('message', Buffer.from(JSON.stringify({ method, params }), 'utf8'));
  }

  close(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

afterEach(() => {
  if (originalCdpUrl === undefined) {
    delete process.env.CAKE_BROWSER_CDP_URL;
  } else {
    process.env.CAKE_BROWSER_CDP_URL = originalCdpUrl;
  }
  if (originalHeaded === undefined) {
    delete process.env.CAKE_BROWSER_HEADED;
  } else {
    process.env.CAKE_BROWSER_HEADED = originalHeaded;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('escapeSendKeysText', () => {
  it('leaves plain alphanumeric text, spaces, quotes, and backslashes untouched', () => {
    expect(escapeSendKeysText('')).toBe('');
    expect(escapeSendKeysText('hello world 123')).toBe('hello world 123');
    expect(escapeSendKeysText(`"quoted" and 'single' C:\\Users\\cake`)).toBe(
      `"quoted" and 'single' C:\\Users\\cake`,
    );
  });

  it('escapes all 10 SendKeys metacharacters individually without double-escaping braces', () => {
    expect(escapeSendKeysText('+')).toBe('{+}');
    expect(escapeSendKeysText('^')).toBe('{^}');
    expect(escapeSendKeysText('%')).toBe('{%}');
    expect(escapeSendKeysText('~')).toBe('{~}');
    expect(escapeSendKeysText('(')).toBe('{(}');
    expect(escapeSendKeysText(')')).toBe('{)}');
    expect(escapeSendKeysText('{')).toBe('{{}');
    expect(escapeSendKeysText('}')).toBe('{}}');
    expect(escapeSendKeysText('[')).toBe('{[}');
    expect(escapeSendKeysText(']')).toBe('{]}');
    expect(escapeSendKeysText('+^%~(){}[]')).toBe('{+}{^}{%}{~}{(}{)}{{}{}}{[}{]}');
  });

  it('escapes URLs and code snippets containing braces, parens, brackets, and operators', () => {
    expect(escapeSendKeysText('https://example.com/search?q=a+b&p=50%~home')).toBe(
      'https://example.com/search?q=a{+}b&p=50{%}{~}home',
    );
    expect(escapeSendKeysText('const fn = (a, b) => { return arr[0] + x^2 % y ~ z; };')).toBe(
      'const fn = {(}a, b{)} => {{} return arr{[}0{]} {+} x{^}2 {%} y {~} z; {}};',
    );
    expect(escapeSendKeysText(`say("hi+1") && check({ok: true})`)).toBe(
      `say{(}"hi{+}1"{)} && check{(}{{}ok: true{}}{)}`,
    );
  });
});

describe('NocaDesktopController (UIA upgrade & state_id)', () => {
  it('contains real UIA descendant traversal, Invoke/SelectionItem/Toggle patterns, Win32 click fallback, and ValuePattern in PERSISTENT_UIA_SCRIPT', () => {
    // Top-level windows (up to 15) + foreground descendants (up to 60) skipping offscreen
    expect(PERSISTENT_UIA_SCRIPT).toContain('TreeScope]::Children');
    expect(PERSISTENT_UIA_SCRIPT).toContain('winCount -ge 15');
    expect(PERSISTENT_UIA_SCRIPT).toContain('TreeScope]::Descendants');
    expect(PERSISTENT_UIA_SCRIPT).toContain('descCount -ge 60');
    expect(PERSISTENT_UIA_SCRIPT).toContain('IsOffscreen');
    for (const controlType of [
      'Button',
      'Edit',
      'Document',
      'MenuItem',
      'ListItem',
      'TabItem',
      'Hyperlink',
      'CheckBox',
      'ComboBox',
    ]) {
      expect(PERSISTENT_UIA_SCRIPT).toContain(`ControlType]::${controlType}`);
    }

    // Click patterns + Win32 mouse fallback distinct from focus SetFocus()
    expect(PERSISTENT_UIA_SCRIPT).toContain('InvokePattern]::Pattern');
    expect(PERSISTENT_UIA_SCRIPT).toContain('.Invoke()');
    expect(PERSISTENT_UIA_SCRIPT).toContain('SelectionItemPattern]::Pattern');
    expect(PERSISTENT_UIA_SCRIPT).toContain('.Select()');
    expect(PERSISTENT_UIA_SCRIPT).toContain('TogglePattern]::Pattern');
    expect(PERSISTENT_UIA_SCRIPT).toContain('.Toggle()');
    expect(PERSISTENT_UIA_SCRIPT).toContain('user32.dll');
    expect(PERSISTENT_UIA_SCRIPT).toContain('SetCursorPos');
    expect(PERSISTENT_UIA_SCRIPT).toContain('mouse_event');
    expect(PERSISTENT_UIA_SCRIPT).toContain('.SetFocus()');

    // Type ValuePattern + SendKeys fallback
    expect(PERSISTENT_UIA_SCRIPT).toContain('ValuePattern]::Pattern');
    expect(PERSISTENT_UIA_SCRIPT).toContain('IsReadOnly');
    expect(PERSISTENT_UIA_SCRIPT).toContain('.SetValue(');
    expect(PERSISTENT_UIA_SCRIPT).toContain('SendKeys]::SendWait');
  });

  it('rejects non-Windows platforms with a clear CONTROLLER_ERROR', async () => {
    const dir = makeTempDir('cake-dt-nonwin-');
    const policy = makePolicy(dir, { allowDesktop: true });
    const log = new ActivityLog(dir, () => 'w-dt');
    let commandCalled = false;
    const desktop = new NocaDesktopController(() => policy, log, undefined, {
      platform: 'linux',
      sendCommand: async () => {
        commandCalled = true;
        return { ok: true };
      },
    });

    const obs = await desktop.observe();
    expect(obs.ok).toBe(false);
    if (!obs.ok) {
      expect(obs.code).toBe('CONTROLLER_ERROR');
      expect(obs.error).toContain('only supported on Windows');
      expect(obs.error).toContain('linux');
    }

    const act = await desktop.executeAction({
      lane: 'desktop',
      stateId: 'dt-1-abc',
      action: 'click',
      selector: 'Save',
    });
    expect(act.ok).toBe(false);
    expect(act.code).toBe('CONTROLLER_ERROR');
    expect(act.detail).toContain('only supported on Windows');
    expect(commandCalled).toBe(false);
  });

  it('enforces monotonic state_id before touching UIA and dispatches upgraded click/type payloads', async () => {
    const dir = makeTempDir('cake-dt-state-');
    const policy = makePolicy(dir, { allowDesktop: true });
    const log = new ActivityLog(dir, () => 'w-dt');
    const calls: Array<Record<string, unknown>> = [];

    const desktop = new NocaDesktopController(() => policy, log, undefined, {
      platform: 'win32',
      sendCommand: async (payload): Promise<UiaHelperResponse> => {
        calls.push(payload);
        if (payload.cmd === 'observe') {
          return {
            ok: true,
            title: 'Notepad',
            nodes: [
              {
                index: 0,
                role: 'window',
                name: 'Notepad',
                automationId: '',
                selector: 'Notepad',
                bounds: { x: 10, y: 10, width: 800, height: 600 },
                focused: true,
              },
              {
                index: 1,
                role: 'Button',
                name: 'Save',
                automationId: 'btnSave',
                selector: 'btnSave',
                bounds: { x: 100, y: 80, width: 75, height: 30 },
                focused: false,
              },
              {
                index: 2,
                role: 'Edit',
                name: 'Text Editor',
                automationId: 'RichEditD2DPT',
                selector: 'RichEditD2DPT',
                bounds: { x: 20, y: 120, width: 760, height: 420 },
                focused: true,
              },
            ],
          };
        }
        return { ok: true, detail: `Executed ${String(payload.cmd)}` };
      },
    });

    // Mutating action before any observe must be rejected with STALE_STATE without calling UIA
    const beforeObserve = await desktop.executeAction({
      lane: 'desktop',
      stateId: 'dt-0-missing',
      action: 'click',
      selector: 'Save',
    });
    expect(beforeObserve.ok).toBe(false);
    expect(beforeObserve.code).toBe('STALE_STATE');
    expect(calls).toHaveLength(0);

    // Observe populates stateId and nodes with automationId + focused
    const obs = await desktop.observe();
    expect(obs.ok).toBe(true);
    if (!obs.ok) throw new Error('expected ok');
    const state1 = obs.observation.stateId;
    expect(state1).toMatch(/^dt-1-/);
    expect(obs.observation.nodes).toHaveLength(3);
    expect(obs.observation.nodes[1]).toMatchObject({
      role: 'Button',
      name: 'Save',
      automationId: 'btnSave',
      focused: false,
    });

    // Wrong stateId rejected before touching UIA
    const countBeforeStale = calls.length;
    const stale = await desktop.executeAction({
      lane: 'desktop',
      stateId: 'dt-1-wrong',
      action: 'click',
      targetIndex: 1,
    });
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe('STALE_STATE');
    expect(calls).toHaveLength(countBeforeStale);

    // Valid click resolves automationId + name from targetIndex and advances stateId
    const clickRes = await desktop.executeAction({
      lane: 'desktop',
      stateId: state1,
      action: 'click',
      targetIndex: 1,
    });
    expect(clickRes.ok).toBe(true);
    expect(clickRes.stateId).toMatch(/^dt-2-/);
    const clickCmd = calls.find((c) => c.cmd === 'click');
    expect(clickCmd).toEqual({
      cmd: 'click',
      automationId: 'btnSave',
      name: 'Save',
      selector: 'btnSave',
    });

    // Old stateId is now stale
    const reusedOld = await desktop.executeAction({
      lane: 'desktop',
      stateId: state1,
      action: 'type',
      targetIndex: 2,
      text: 'hello',
    });
    expect(reusedOld.ok).toBe(false);
    expect(reusedOld.code).toBe('STALE_STATE');

    // Valid type sends both raw text (for ValuePattern) and escapedText (for SendKeys)
    const typeRes = await desktop.executeAction({
      lane: 'desktop',
      stateId: clickRes.stateId,
      action: 'type',
      targetIndex: 2,
      text: 'a+b*(c){d}',
    });
    expect(typeRes.ok).toBe(true);
    const typeCmd = calls.find((c) => c.cmd === 'type');
    expect(typeCmd).toEqual({
      cmd: 'type',
      automationId: 'RichEditD2DPT',
      name: 'Text Editor',
      selector: 'RichEditD2DPT',
      text: 'a+b*(c){d}',
      escapedText: 'a{+}b*{(}c{)}{{}d{}}',
    });
  });
});

describe('NocaBrowserController (CDP upgrades, timeout, scroll, select, screenshot)', () => {
  it('exposes DEFAULT_CDP_CALL_TIMEOUT_MS = 15_000 and rejects hung CDP calls on timeout', async () => {
    expect(DEFAULT_CDP_CALL_TIMEOUT_MS).toBe(15_000);

    const dir = makeTempDir('cake-br-timeout-');
    const policy = makePolicy(dir, { allowBrowser: true });
    const log = new ActivityLog(dir, () => 'w-br');
    let evalCount = 0;

    const browser = new NocaBrowserController(() => policy, log, undefined, {
      cdpCallTimeoutMs: 60,
      connectTransport: async () =>
        new MockCdpTransport((msg, transport) => {
          if (msg.method === 'Page.enable' || msg.method === 'Runtime.enable') {
            transport.emitResult(msg.id, {});
            return;
          }
          if (msg.method === 'Runtime.evaluate') {
            evalCount += 1;
            // Intentionally never reply to simulate a hung tab!
            return;
          }
        }),
    });

    const res = await browser.observe();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('CONTROLLER_ERROR');
      expect(res.error).toContain('timed out after 60ms');
    }
    expect(evalCount).toBe(1);
    browser.stop();
  });

  it('enforces state_id, executes scroll and select, captures screenshots, and waits on Page.loadEventFired', async () => {
    const dir = makeTempDir('cake-br-actions-');
    const policy = makePolicy(dir, { allowBrowser: true });
    const log = new ActivityLog(dir, () => 'w-br');
    const evaluatedExpressions: string[] = [];
    let currentUrl = 'https://example.test/start';

    const browser = new NocaBrowserController(() => policy, log, undefined, {
      cdpCallTimeoutMs: 2_000,
      navigateTimeoutMs: 1_500,
      navigateSettleMs: 5,
      connectTransport: async () =>
        new MockCdpTransport((msg, transport) => {
          if (msg.method === 'Page.enable' || msg.method === 'Runtime.enable') {
            transport.emitResult(msg.id, {});
            return;
          }
          if (msg.method === 'Page.navigate') {
            currentUrl = String(msg.params.url ?? currentUrl);
            transport.emitResult(msg.id, { frameId: 'f1', loaderId: 'l1' });
            setTimeout(() => {
              transport.emitEvent('Page.loadEventFired', { timestamp: 123.45 });
            }, 10);
            return;
          }
          if (msg.method === 'Page.captureScreenshot') {
            transport.emitResult(msg.id, { data: 'ZmFrZS1qcGVnLWJhc2U2NA==' });
            return;
          }
          if (msg.method === 'Runtime.evaluate') {
            const expr = String(msg.params.expression ?? '');
            evaluatedExpressions.push(expr);
            if (expr.includes('document.querySelectorAll')) {
              transport.emitResult(msg.id, {
                result: {
                  value: {
                    title: 'Test Page',
                    url: currentUrl,
                    nodes: [
                      {
                        index: 0,
                        role: 'select',
                        name: 'Country',
                        selector: '#country',
                        bounds: { x: 10, y: 20, width: 120, height: 32 },
                      },
                      {
                        index: 1,
                        role: 'div',
                        name: 'Feed',
                        selector: '#feed',
                        bounds: { x: 10, y: 80, width: 300, height: 200 },
                      },
                    ],
                  },
                },
              });
              return;
            }
            transport.emitResult(msg.id, { result: { value: true } });
            return;
          }
          transport.emitResult(msg.id, {});
        }),
    });

    // Mutating scroll/select before observe must fail with STALE_STATE
    const preObsScroll = await browser.executeAction({
      lane: 'browser',
      stateId: 'br-0-none',
      action: 'scroll',
      direction: 'down',
    });
    expect(preObsScroll.ok).toBe(false);
    expect(preObsScroll.code).toBe('STALE_STATE');
    expect(evaluatedExpressions).toHaveLength(0);

    // Observe with navigation + screenshot
    const obs = await browser.observe({
      url: 'https://example.test/form',
      includeScreenshot: true,
    });
    expect(obs.ok).toBe(true);
    if (!obs.ok) throw new Error('expected ok');
    expect(obs.observation.url).toBe('https://example.test/form');
    expect(obs.observation.screenshotBase64).toBe('ZmFrZS1qcGVnLWJhc2U2NA==');
    const state1 = obs.observation.stateId;
    expect(state1).toMatch(/^br-1-/);

    // Wrong stateId rejected before touching DOM
    const evalCountBeforeStale = evaluatedExpressions.length;
    const staleSelect = await browser.executeAction({
      lane: 'browser',
      stateId: 'br-1-wrong',
      action: 'select',
      targetIndex: 0,
      value: 'US',
    });
    expect(staleSelect.ok).toBe(false);
    expect(staleSelect.code).toBe('STALE_STATE');
    expect(evaluatedExpressions).toHaveLength(evalCountBeforeStale);

    // Valid select by targetIndex sets value and dispatches input + change events
    const selectRes = await browser.executeAction({
      lane: 'browser',
      stateId: state1,
      action: 'select',
      targetIndex: 0,
      value: 'US',
    });
    expect(selectRes.ok).toBe(true);
    expect(selectRes.stateId).toMatch(/^br-2-/);
    const selectExpr = evaluatedExpressions.find((e) => e.includes(`el.tagName.toLowerCase() !== 'select'`));
    expect(selectExpr).toBeDefined();
    expect(selectExpr).toContain(`"#country"`);
    expect(selectExpr).toContain(`"US"`);
    expect(selectExpr).toContain(`new Event('input'`);
    expect(selectExpr).toContain(`new Event('change'`);

    // Scroll viewport up with positive deltaY + direction: 'up' -> negative dy
    const scrollViewportRes = await browser.executeAction({
      lane: 'browser',
      stateId: selectRes.stateId,
      action: 'scroll',
      direction: 'up',
      deltaY: 250,
    });
    expect(scrollViewportRes.ok).toBe(true);
    expect(
      evaluatedExpressions.some((e) => e.includes('window.scrollBy(0, -250)')),
    ).toBe(true);

    // Scroll target element by targetIndex down
    const scrollElRes = await browser.executeAction({
      lane: 'browser',
      stateId: scrollViewportRes.stateId,
      action: 'scroll',
      targetIndex: 1,
      direction: 'down',
      deltaY: 320,
    });
    expect(scrollElRes.ok).toBe(true);
    expect(
      evaluatedExpressions.some(
        (e) => e.includes('"#feed"') && e.includes('el.scrollBy({ left: 0, top: 320'),
      ),
    ).toBe(true);

    browser.stop();
  });

  it('attaches to an existing browser via CAKE_BROWSER_CDP_URL and does not kill it on stop()', async () => {
    const dir = makeTempDir('cake-br-attach-');
    const policy = makePolicy(dir, { allowBrowser: true });
    const log = new ActivityLog(dir, () => 'w-br');

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const wsPort = (wss.address() as { port: number }).port;

    wss.on('connection', (socket) => {
      socket.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as {
          id: number;
          method: string;
          params?: { expression?: string };
        };
        if (msg.method === 'Runtime.evaluate') {
          socket.send(
            JSON.stringify({
              id: msg.id,
              result: {
                result: {
                  value: {
                    title: 'Attached Tab',
                    url: 'https://attached.local/',
                    nodes: [],
                  },
                },
              },
            }),
          );
        } else {
          socket.send(JSON.stringify({ id: msg.id, result: {} }));
        }
      });
    });

    const httpServer: Server = createServer((req, res) => {
      if (req.url === '/json/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify([
            {
              type: 'page',
              url: 'https://attached.local/',
              webSocketDebuggerUrl: `ws://127.0.0.1:${wsPort}/devtools/page/1`,
            },
          ]),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const httpPort = (httpServer.address() as { port: number }).port;

    process.env.CAKE_BROWSER_CDP_URL = `http://127.0.0.1:${httpPort}`;
    const browser = new NocaBrowserController(() => policy, log);
    try {
      const obs = await browser.observe();
      expect(obs.ok).toBe(true);
      if (obs.ok) {
        expect(obs.observation.title).toBe('Attached Tab');
        expect(obs.observation.url).toBe('https://attached.local/');
      }
      // Stopping an attached session closes WS only and reports 0 owned processes killed
      expect(browser.stop()).toBe(0);
    } finally {
      browser.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });
});
