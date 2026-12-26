import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { ActiveRunSummary, ThreadEvent } from '@cake/shared';
import type { Terminal } from '@earendil-works/pi-tui';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CakeHubClient,
  CakeTuiApp,
  isEquivalentHubUrl,
  normalizeAgentEngine,
  parseCliArgs,
  parseModelPatchSpec,
  runPrintMode,
  TmuxMultiplexer,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cake-tui-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('TmuxMultiplexer', () => {
  function makeRun(
    threadId: string,
    runId = `run_${threadId}`,
    title = `Task ${threadId}`,
  ): ActiveRunSummary {
    return {
      runId,
      threadId,
      title,
      status: 'running',
      step: 'working',
      startedAt: new Date().toISOString(),
      pausedAt: null,
    };
  }

  it('auto-spawns child pane with main-vertical + resize-pane and skips primary thread', async () => {
    const calls: string[][] = [];
    let nextPane = 1;

    const mux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: { TMUX: '/tmp/tmux-1000/default,123,0', TMUX_PANE: '%0' },
      mainPanePercent: 60,
      minPaneWidth: 45,
      execTmux: async (args) => {
        calls.push(args);
        if (args[0] === 'display-message' && args.at(-1) === '#{window_width}') {
          return { code: 0, stdout: '160\n', stderr: '' };
        }
        if (args[0] === 'split-window') {
          const id = `%${nextPane++}`;
          return { code: 0, stdout: `${id}\n`, stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await mux.reconcileActiveRuns(
      [makeRun('thr_primary'), makeRun('thr_child1')],
      'thr_primary',
    );

    const status = mux.getStatus();
    expect(status.active).toBe(true);
    expect(status.managedPanes).toBe(1);
    expect(status.panes[0]?.threadId).toBe('thr_child1');
    expect(status.panes[0]?.paneId).toBe('%1');

    const splitCall = calls.find((c) => c[0] === 'split-window');
    expect(splitCall).toEqual([
      'split-window',
      '-d',
      '-P',
      '-F',
      '#{pane_id}',
      '-t',
      '%0',
      '--',
      'cake',
      '--mini',
      '--thread',
      'thr_child1',
      '--hub',
      'http://127.0.0.1:3100',
      '--auto-exit',
    ]);

    expect(calls).toContainEqual(['select-layout', '-t', '%0', 'main-vertical']);
    expect(calls).toContainEqual(['resize-pane', '-t', '%0', '-x', '60%']);
  });

  it('skips splitting when window width is narrower than minPaneWidth', async () => {
    const calls: string[][] = [];
    const mux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: { TMUX: '/tmp/tmux-1000/default,123,0', TMUX_PANE: '%0' },
      minPaneWidth: 45,
      execTmux: async (args) => {
        calls.push(args);
        if (args[0] === 'display-message' && args.at(-1) === '#{window_width}') {
          return { code: 0, stdout: '40\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await mux.reconcileActiveRuns([makeRun('thr_child1')], 'thr_primary');

    expect(mux.getStatus().managedPanes).toBe(0);
    expect(calls.some((c) => c[0] === 'split-window')).toBe(false);
  });

  it('auto-closes cleanly completed panes, keeps failed panes open, and closes all on exit', async () => {
    const calls: string[][] = [];
    let nextPane = 1;

    const mux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: { TMUX: '/tmp/tmux-1000/default,123,0', TMUX_PANE: '%0' },
      autoCloseOnDone: true,
      execTmux: async (args) => {
        calls.push(args);
        if (args[0] === 'display-message' && args.at(-1) === '#{window_width}') {
          return { code: 0, stdout: '140\n', stderr: '' };
        }
        if (args[0] === 'split-window') {
          return { code: 0, stdout: `%${nextPane++}\n`, stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await mux.reconcileActiveRuns(
      [makeRun('thr_ok'), makeRun('thr_fail')],
      'thr_primary',
    );
    expect(mux.getStatus().managedPanes).toBe(2);

    mux.markThreadFailed('thr_fail');

    // Both disappear from active runs; only thr_ok should auto-close.
    await mux.reconcileActiveRuns([], 'thr_primary');

    expect(calls).toContainEqual(['kill-pane', '-t', '%1']);
    expect(calls).not.toContainEqual(['kill-pane', '-t', '%2']);
    expect(mux.getStatus().managedPanes).toBe(1);
    expect(mux.getStatus().panes[0]?.threadId).toBe('thr_fail');

    // closeAllPanes kills remaining failed pane on exit.
    await mux.closeAllPanes();
    expect(calls).toContainEqual(['kill-pane', '-t', '%2']);
    expect(mux.getStatus().managedPanes).toBe(0);
  });

  it('is a no-op outside tmux', async () => {
    const calls: string[][] = [];
    const mux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: {},
      execTmux: async (args) => {
        calls.push(args);
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await mux.reconcileActiveRuns([makeRun('thr_child')], 'thr_primary');
    expect(mux.isActive()).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('quotes executable paths with spaces in psmux mode and leaves POSIX tmux argv unquoted', async () => {
    const psmuxCalls: string[][] = [];
    const psmux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: { PSMUX_SESSION: '1', TMUX_PANE: '%0' },
      cakeBin: 'C:\\Program Files\\nodejs\\node.exe',
      cakeArgs: ['C:\\Users\\Alice Smith\\cake\\cli.js'],
      sessionPath: 'C:\\Users\\Alice Smith\\.cake\\tui-session.json',
      execTmux: async (args) => {
        psmuxCalls.push(args);
        if (args[0] === 'display-message' && args.at(-1) === '#{window_width}') {
          return { code: 0, stdout: '160\n', stderr: '' };
        }
        if (args[0] === 'split-window') {
          return { code: 0, stdout: '%1\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await psmux.reconcileActiveRuns([makeRun('thr_child')], 'thr_primary');
    const psmuxSplit = psmuxCalls.find((c) => c[0] === 'split-window');
    expect(psmuxSplit).toBeDefined();
    expect(psmuxSplit).toContain('"C:\\Program Files\\nodejs\\node.exe"');
    expect(psmuxSplit).toContain('"C:\\Users\\Alice Smith\\cake\\cli.js"');
    expect(psmuxSplit).toContain('"C:\\Users\\Alice Smith\\.cake\\tui-session.json"');

    const posixCalls: string[][] = [];
    const posixMux = new TmuxMultiplexer({
      hubUrl: 'http://127.0.0.1:3100',
      env: { TMUX: '/tmp/tmux-1000/default,123,0', TMUX_PANE: '%0' },
      cakeBin: '/opt/my node/bin/node',
      cakeArgs: ['/opt/cake dir/cli.js'],
      execTmux: async (args) => {
        posixCalls.push(args);
        if (args[0] === 'display-message' && args.at(-1) === '#{window_width}') {
          return { code: 0, stdout: '160\n', stderr: '' };
        }
        if (args[0] === 'split-window') {
          return { code: 0, stdout: '%1\n', stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    await posixMux.reconcileActiveRuns([makeRun('thr_child')], 'thr_primary');
    const posixSplit = posixCalls.find((c) => c[0] === 'split-window');
    expect(posixSplit).toBeDefined();
    expect(posixSplit).toContain('/opt/my node/bin/node');
    expect(posixSplit).toContain('/opt/cake dir/cli.js');
  });
});

describe('CakeHubClient + SSE + print runner', () => {
  it('handles login, 0600 session persistence, afterSeq SSE reconnect, approvals, pauseAll, and -p print mode', async () => {
    const dir = makeTempDir();
    const sessionPath = path.join(dir, 'tui-session.json');

    const seenAfterSeqs: number[] = [];
    const resolvedPayloads: Array<{ approvalId: string; body: unknown }> = [];
    const pausePayloads: unknown[] = [];
    let sseConnectionCount = 0;

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

      if (req.method === 'POST' && url.pathname === '/api/auth/login') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': 'cake_session=tok_abc123; Path=/; HttpOnly',
        });
        res.end(
          JSON.stringify({
            user: {
              id: 'usr_1',
              username: 'alice',
              isAdmin: true,
              canUseHubDocker: false,
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }),
        );
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/auth/status') {
        const authed = req.headers.cookie?.includes('cake_session=tok_abc123') ?? false;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            needsBootstrap: false,
            authenticated: authed,
            user: authed
              ? {
                  id: 'usr_1',
                  username: 'alice',
                  isAdmin: true,
                  canUseHubDocker: false,
                  createdAt: '2026-01-01T00:00:00.000Z',
                }
              : null,
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/runs/pause-all') {
        pausePayloads.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pausedAll: Boolean(body.paused) }));
        return;
      }

      if (
        req.method === 'POST' &&
        url.pathname.startsWith('/api/approvals/') &&
        url.pathname.endsWith('/resolve')
      ) {
        const approvalId = url.pathname.split('/')[3] ?? '';
        resolvedPayloads.push({ approvalId, body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            approval: {
              id: approvalId,
              threadId: 'thr_1',
              userId: 'usr_1',
              toolName: 'bash',
              argsJson: '{"cmd":"rm -rf tmp"}',
              callHash: String(body.callHash ?? ''),
              reason: 'destructive',
              status: body.decision,
              denyReason: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              resolvedAt: '2026-01-01T00:00:01.000Z',
            },
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/threads') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            thread: {
              id: 'thr_print',
              userId: 'usr_1',
              projectId: null,
              title: 'Print thread',
              environmentId: null,
              environmentLabel: null,
              agentEngine: 'pi',
              model: 'auto',
              mode: 'ask',
              permissionMode: 'ask',
              status: 'finished',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
            events: [],
          }),
        );
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/threads/thr_print/messages') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, runId: 'run_p1' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/events') {
        const afterSeq = Number.parseInt(url.searchParams.get('afterSeq') ?? '0', 10);
        const threadId = url.searchParams.get('threadId');
        seenAfterSeqs.push(afterSeq);
        sseConnectionCount += 1;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        if (threadId === 'thr_print') {
          const events: ThreadEvent[] = [
            {
              seq: 10,
              threadId: 'thr_print',
              timestamp: '2026-01-01T00:00:00.000Z',
              type: 'assistant_delta',
              payload: { runId: 'run_p1', messageId: 'msg_1', delta: 'Hello ' },
            },
            {
              seq: 11,
              threadId: 'thr_print',
              timestamp: '2026-01-01T00:00:00.100Z',
              type: 'assistant_delta',
              payload: { runId: 'run_p1', messageId: 'msg_1', delta: 'Cake!' },
            },
            {
              seq: 12,
              threadId: 'thr_print',
              timestamp: '2026-01-01T00:00:00.200Z',
              type: 'run_completed',
              payload: {
                runId: 'run_p1',
                outcome: 'pass',
                durationMs: 200,
                costUsd: 0.0012,
              },
            },
          ];
          for (const evt of events) {
            res.write(
              `event: thread_event\nid: ${evt.seq}\ndata: ${JSON.stringify(evt)}\n\n`,
            );
          }
          res.end();
          return;
        }

        if (sseConnectionCount === 1) {
          const evt1: ThreadEvent = {
            seq: 5,
            threadId: 'thr_1',
            timestamp: '2026-01-01T00:00:00.000Z',
            type: 'approval_requested',
            payload: {
              approvalId: 'apr_1',
              runId: 'run_1',
              toolName: 'bash',
              argsJson: '{"cmd":"rm -rf tmp"}',
              callHash: 'hash_xyz_123',
              reason: 'destructive command',
            },
          };
          res.write(
            `event: thread_event\nid: 5\ndata: ${JSON.stringify(evt1)}\n\n`,
          );
          // End stream cleanly to trigger client reconnect with afterSeq=5
          res.end();
          return;
        }

        const evt2: ThreadEvent = {
          seq: 6,
          threadId: 'thr_1',
          timestamp: '2026-01-01T00:00:01.000Z',
          type: 'run_completed',
          payload: {
            runId: 'run_1',
            outcome: 'pass',
            durationMs: 120,
            costUsd: 0.0005,
          },
        };
        res.write(
          `event: thread_event\nid: 6\ndata: ${JSON.stringify(evt2)}\n\n`,
        );
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address');
      }
      const hubUrl = `http://127.0.0.1:${addr.port}`;

      const client = new CakeHubClient({ hubUrl, sessionPath });
      const user = await client.login('alice', 'secret123');
      expect(user.username).toBe('alice');

      // Reload from disk to confirm session persistence.
      const restored = new CakeHubClient({ hubUrl, sessionPath });
      expect(restored.cookie).toContain('cake_session=tok_abc123');
      const authStatus = await restored.getAuthStatus();
      expect(authStatus.authenticated).toBe(true);

      if (process.platform !== 'win32') {
        const mode = fs.statSync(sessionPath).mode & 0o777;
        expect(mode).toBe(0o600);
      }

      // Test pauseAll
      const pauseRes = await restored.pauseAll(true);
      expect(pauseRes.pausedAll).toBe(true);
      expect(pausePayloads).toEqual([{ paused: true }]);

      // Test SSE ?afterSeq=N parsing + reconnect + approval resolution
      const abort = new AbortController();
      const receivedEvents: ThreadEvent[] = [];
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('SSE test timed out')),
          5000,
        );
        void restored.connectEvents({
          afterSeq: 2,
          signal: abort.signal,
          reconnectDelayMs: 25,
          onEvent: (eventName, data) => {
            if (eventName !== 'thread_event') {
              return;
            }
            const evt = data as ThreadEvent;
            receivedEvents.push(evt);
            if (evt.type === 'approval_requested') {
              void restored
                .resolveApproval(
                  evt.payload.approvalId,
                  'allow_once',
                  evt.payload.callHash,
                )
                .catch(reject);
            }
            if (evt.seq === 6) {
              clearTimeout(timeout);
              abort.abort();
              resolve();
            }
          },
        });
      });

      expect(seenAfterSeqs).toEqual([2, 5]);
      expect(receivedEvents.map((e) => e.seq)).toEqual([5, 6]);
      expect(resolvedPayloads).toHaveLength(1);
      expect(resolvedPayloads[0]?.approvalId).toBe('apr_1');
      expect((resolvedPayloads[0]?.body as Record<string, unknown>).callHash).toBe(
        'hash_xyz_123',
      );
      expect((resolvedPayloads[0]?.body as Record<string, unknown>).decision).toBe(
        'allow_once',
      );

      // Test -p headless print mode
      let stdoutText = '';
      let stderrText = '';
      const exitCode = await runPrintMode({
        client: restored,
        prompt: 'Say hi',
        stdout: {
          write: (chunk: string | Uint8Array) => {
            stdoutText += String(chunk);
            return true;
          },
        },
        stderr: {
          write: (chunk: string | Uint8Array) => {
            stderrText += String(chunk);
            return true;
          },
        },
      });

      expect(exitCode).toBe(0);
      expect(stdoutText).toBe('Hello Cake!\n');
      expect(stderrText).toContain('pass');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('CLI argument parser', () => {
  it('parses flags cleanly', () => {
    const parsed = parseCliArgs([
      '--hub',
      'https://hub.example.com',
      '--thread',
      'thr_42',
      '--mini',
      '--auto-exit',
      '--alt-screen',
      '--tmux',
      'tiled',
      '-p',
      'Run tests',
      '--mode',
      'build',
      '--model',
      'anthropic/claude-sonnet-4-5',
    ]);

    expect(parsed.hub).toBe('https://hub.example.com');
    expect(parsed.thread).toBe('thr_42');
    expect(parsed.mini).toBe(true);
    expect(parsed.autoExit).toBe(true);
    expect(parsed.altScreen).toBe(true);
    expect(parsed.tmuxEnabled).toBe(true);
    expect(parsed.tmuxLayout).toBe('tiled');
    expect(parsed.printPrompt).toBe('Run tests');
    expect(parsed.mode).toBe('build');
    expect(parsed.model).toBe('anthropic/claude-sonnet-4-5');
  });

  it('supports --tmux off and rejects invalid flags', () => {
    const off = parseCliArgs(['--tmux', 'off']);
    expect(off.tmuxEnabled).toBe(false);
    expect(off.tmuxLayout).toBeUndefined();

    expect(() => parseCliArgs(['--tmux', 'invalid'])).toThrow(/Invalid --tmux/);
    expect(() => parseCliArgs(['--mode', 'yolo'])).toThrow(/Invalid --mode/);
    expect(() => parseCliArgs(['--agent', 'unknown'])).toThrow(/Invalid agent engine/);
    expect(() => parseCliArgs(['--unknown'])).toThrow(/Unknown flag/);
    expect(() => parseCliArgs(['--hub'])).toThrow(/Missing value/);
  });

  it('parses --agent, normalizes ACP shorthands, and parses /model specs', () => {
    expect(parseCliArgs(['--agent', 'opencode']).agentEngine).toBe('acp:opencode');
    expect(parseCliArgs(['--agent', 'pi']).agentEngine).toBe('pi');
    expect(parseCliArgs(['--agent', 'acp:claude']).agentEngine).toBe('acp:claude');

    expect(normalizeAgentEngine('gemini')).toBe('acp:gemini');
    expect(normalizeAgentEngine('acp:codex')).toBe('acp:codex');
    expect(normalizeAgentEngine('pi')).toBe('pi');

    expect(parseModelPatchSpec('anthropic/claude-sonnet-4-5')).toEqual({
      model: 'anthropic/claude-sonnet-4-5',
    });
    expect(parseModelPatchSpec('opencode/gpt-5')).toEqual({
      agentEngine: 'acp:opencode',
      model: 'gpt-5',
    });
    expect(parseModelPatchSpec('acp:claude')).toEqual({
      agentEngine: 'acp:claude',
      model: 'auto',
    });
    expect(parseModelPatchSpec('pi/gpt-4o')).toEqual({
      agentEngine: 'pi',
      model: 'gpt-4o',
    });
  });
});

describe('Hub URL loopback equivalence, run_paused print mode, and CakeTuiApp fixes', () => {
  it('matches localhost and 127.0.0.1 saved sessions interchangeably', () => {
    const dir = makeTempDir();
    const sessionPath = path.join(dir, 'tui-session.json');

    expect(isEquivalentHubUrl('http://localhost:3100', 'http://127.0.0.1:3100')).toBe(true);
    expect(isEquivalentHubUrl('http://localhost:3100/', 'http://127.0.0.1:3100')).toBe(true);
    expect(isEquivalentHubUrl('http://localhost:3100', 'http://127.0.0.1:3200')).toBe(false);

    const localhostClient = new CakeHubClient({
      hubUrl: 'http://localhost:3100',
      sessionPath,
    });
    localhostClient.setCookie('cake_session=loopback_tok', true);

    const ipClient = new CakeHubClient({
      hubUrl: 'http://127.0.0.1:3100',
      sessionPath,
    });
    expect(ipClient.cookie).toBe('cake_session=loopback_tok');
  });

  it('exits with code 2 in runPrintMode when run_paused arrives', async () => {
    let createdBody: Record<string, unknown> | undefined;
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

      if (req.method === 'POST' && url.pathname === '/api/threads') {
        createdBody = body;
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            thread: {
              id: 'thr_paused',
              userId: 'usr_1',
              projectId: null,
              title: 'Paused thread',
              environmentId: null,
              environmentLabel: null,
              agentEngine: String(body.agentEngine ?? 'pi'),
              model: 'auto',
              mode: 'ask',
              permissionMode: 'ask',
              status: 'paused',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
            events: [],
          }),
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/threads/thr_paused/messages') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, runId: 'run_pause_1' }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        const evt: ThreadEvent = {
          seq: 1,
          threadId: 'thr_paused',
          timestamp: '2026-01-01T00:00:00.000Z',
          type: 'run_paused',
          payload: { runId: 'run_pause_1', reason: 'Pause All' },
        };
        res.write(`event: thread_event\nid: 1\ndata: ${JSON.stringify(evt)}\n\n`);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const client = new CakeHubClient({
        hubUrl: `http://127.0.0.1:${addr.port}`,
        cookie: 'cake_session=ok',
      });
      let stderrText = '';
      const code = await runPrintMode({
        client,
        prompt: 'hello',
        agentEngine: 'acp:opencode',
        stdout: { write: () => true },
        stderr: {
          write: (chunk: string | Uint8Array) => {
            stderrText += String(chunk);
            return true;
          },
        },
      });
      expect(code).toBe(2);
      expect(stderrText).toContain('[cake] run paused');
      expect(createdBody?.agentEngine).toBe('acp:opencode');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('handles Alt+P (not Ctrl+P), /agent, /model engine/model, /diff states, sibling approvals, and workers_updated', async () => {
    const dir = makeTempDir();
    const sessionPath = path.join(dir, 'tui-session.json');

    const patchRequests: Array<Record<string, unknown>> = [];
    const pauseRequests: boolean[] = [];
    let listWorkersCalls = 0;
    let diffCase: 'none' | 'offline' | 'empty' = 'none';
    const openSse = new Set<http.ServerResponse>();
    let currentThread = {
      id: 'thr_main',
      userId: 'usr_1',
      projectId: null,
      title: 'Main thread',
      environmentId: null,
      environmentLabel: null,
      agentEngine: 'pi',
      model: 'auto',
      mode: 'ask' as const,
      permissionMode: 'ask' as const,
      status: 'idle' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

      if (req.method === 'GET' && url.pathname === '/api/threads') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ threads: [currentThread] }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/thr_main') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ thread: currentThread, events: [], approvals: [] }));
        return;
      }
      if (req.method === 'PATCH' && url.pathname === '/api/threads/thr_main') {
        patchRequests.push(body);
        currentThread = {
          ...currentThread,
          ...(typeof body.agentEngine === 'string' ? { agentEngine: body.agentEngine } : {}),
          ...(typeof body.model === 'string' ? { model: body.model } : {}),
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ thread: currentThread }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/workers') {
        listWorkersCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workers: [] }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/runs/active') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ runs: [], pausedAll: false }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/learning/skills') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ skills: [] }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/runs/pause-all') {
        pauseRequests.push(Boolean(body.paused));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pausedAll: Boolean(body.paused) }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/thr_main/changes') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const emptyDiff = {
          files: [],
          totalAdded: 0,
          totalRemoved: 0,
          truncated: false,
          skippedLargeFiles: [],
          isGitRepo: true,
          branch: 'main',
        };
        res.end(
          JSON.stringify({
            threadId: 'thr_main',
            workerId: diffCase === 'none' ? null : 'wrk_1',
            workerName: diffCase === 'none' ? null : 'pc-1',
            online: diffCase === 'empty',
            diff: emptyDiff,
            snapshots: [],
            lastCheck: null,
          }),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        openSse.add(res);
        res.on('close', () => openSse.delete(res));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    let outputLog = '';
    let onInput: ((data: string) => void) | undefined;
    const mockTerminal: Terminal = {
      start: (cb) => {
        onInput = cb;
      },
      stop: () => {},
      drainInput: async () => {},
      write: (data) => {
        outputLog += data;
      },
      get columns() {
        return 120;
      },
      get rows() {
        return 40;
      },
      get kittyProtocolActive() {
        return false;
      },
      moveBy: () => {},
      hideCursor: () => {},
      showCursor: () => {},
      clearLine: () => {},
      clearFromCursor: () => {},
      clearScreen: () => {},
      setTitle: () => {},
      setProgress: () => {},
      setProgramStatus: () => {},
    };

    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const client = new CakeHubClient({
        hubUrl: `http://127.0.0.1:${addr.port}`,
        cookie: 'cake_session=ok',
        sessionPath,
      });

      const app = new CakeTuiApp({
        client,
        tmuxEnabled: false,
        terminal: mockTerminal,
      });

      const runPromise = app.run();
      await new Promise((r) => setTimeout(r, 80));

      const workersCallsBeforeSse = listWorkersCalls;
      // Ctrl+P must NOT trigger pauseAll; Alt+P MUST trigger pauseAll
      onInput?.('\x10');
      await new Promise((r) => setTimeout(r, 30));
      expect(pauseRequests).toHaveLength(0);

      onInput?.('\x1bp');
      await new Promise((r) => setTimeout(r, 50));
      expect(pauseRequests).toEqual([true]);

      // Send /agent opencode, /model claude/sonnet-4, and /diff for each state
      const submitLine = async (line: string) => {
        onInput?.(line);
        onInput?.('\r');
        await new Promise((r) => setTimeout(r, 60));
      };

      await submitLine('/agent opencode');
      await submitLine('/model claude/sonnet-4');
      await submitLine('/model acp:gemini');

      expect(patchRequests).toEqual([
        { agentEngine: 'acp:opencode' },
        { agentEngine: 'acp:claude', model: 'sonnet-4' },
        { agentEngine: 'acp:gemini', model: 'auto' },
      ]);

      diffCase = 'none';
      await submitLine('/diff');
      diffCase = 'offline';
      await submitLine('/diff');
      diffCase = 'empty';
      await submitLine('/diff');

      // Emit sibling approval_requested and workers_updated via SSE
      for (const sse of openSse) {
        sse.write(
          `event: thread_event\nid: 5\ndata: ${JSON.stringify({
            seq: 5,
            threadId: 'thr_child_99',
            timestamp: '2026-01-01T00:00:00.000Z',
            type: 'approval_requested',
            payload: {
              approvalId: 'apr_sub_1',
              runId: 'run_sub_1',
              toolName: 'bash',
              argsJson: '{}',
              callHash: 'hash1',
              reason: 'dangerous',
            },
          })}\n\n`,
        );
        sse.write(`event: workers_updated\ndata: ${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z' })}\n\n`);
      }
      await new Promise((r) => setTimeout(r, 80));

      expect(listWorkersCalls).toBe(workersCallsBeforeSse + 1);

      await app.shutdown(0);
      await runPromise;

      const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
      const plainOutput = stripAnsi(outputLog);
      expect(plainOutput).toContain('Alt+P Pause All');
      expect(plainOutput).not.toContain('Ctrl+P');
      expect(plainOutput).toContain('No worker environment attached to this thread.');
      expect(plainOutput).toContain('Attached worker is currently offline.');
      expect(plainOutput).toContain('No uncommitted changes.');
      expect(plainOutput).toContain(
        'Pending approval on subagent thread thr_child_99 — press Ctrl+T to switch and approve',
      );
    } finally {
      for (const sse of openSse) sse.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
