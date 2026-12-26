import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  CustomEndpointRecord,
  ThreadEvent,
  ThreadRecord,
  WorkerRecord,
} from '@cake/shared';
import type { Terminal } from '@earendil-works/pi-tui';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildModelPickerOptions,
  CakeHubClient,
  CakeTuiApp,
  CLI_HELP_TEXT,
  parseCliArgs,
  resolveWorkerByNameOrId,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cake-tui-dd-'));
  tempDirs.push(dir);
  return dir;
}

function makeWorker(overrides: Partial<WorkerRecord> & { id: string; name: string }): WorkerRecord {
  return {
    userId: 'usr_1',
    kind: 'pc',
    platform: 'linux',
    rootPath: '/home/luke/projects',
    publicKeyPem: '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----',
    fingerprint: 'fp_test',
    status: 'online',
    latencyMs: 12,
    lastSeenAt: '2026-01-01T00:00:00.000Z',
    localPolicy: {
      allowedRoots: ['/home/luke/projects'],
      allowRead: true,
      allowWrite: true,
      allowShell: true,
      allowBrowser: true,
      allowDesktop: true,
      allowNetwork: true,
      allowLocalMcpBridge: true,
      allowedAcpBinaries: [],
    },
    permissions: {
      read: 'allow',
      write: 'allow',
      shell: 'ask',
      browser: 'ask',
      desktop: 'ask',
      network: 'ask',
      mcp: 'ask',
    },
    acpAgents: [],
    mcpServers: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    revokedAt: null,
    ...overrides,
  };
}

function createMockTerminal() {
  let outputLog = '';
  let onInput: ((data: string) => void) | undefined;
  const terminal: Terminal = {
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

  const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  return {
    terminal,
    send: (data: string) => onInput?.(data),
    getPlainOutput: () => stripAnsi(outputLog),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('CLI --env and --worktree parsing', () => {
  it('parses --env and --worktree flags and documents them in CLI_HELP_TEXT', () => {
    const parsed = parseCliArgs(['--env', 'Laptop', '--worktree', 'Implement feature']);
    expect(parsed.env).toBe('Laptop');
    expect(parsed.worktree).toBe(true);
    expect(parsed.prompt).toBe('Implement feature');

    const defaults = parseCliArgs([]);
    expect(defaults.env).toBeUndefined();
    expect(defaults.worktree).toBe(false);

    expect(() => parseCliArgs(['--env'])).toThrow(/Missing value/);
    expect(CLI_HELP_TEXT).toContain('--env');
    expect(CLI_HELP_TEXT).toContain('--worktree');
  });
});

describe('resolveWorkerByNameOrId', () => {
  const workers: WorkerRecord[] = [
    makeWorker({ id: 'wrk_revoked', name: 'Laptop-Old', status: 'revoked' }),
    makeWorker({ id: 'wrk_off', name: 'Laptop-Linux', status: 'offline' }),
    makeWorker({ id: 'wrk_on', name: 'Laptop-Win', status: 'online' }),
    makeWorker({ id: 'wrk_box', name: 'DevBox', status: 'online' }),
  ];

  it('matches exact ID, exact case-insensitive name, and case-insensitive name prefix while skipping revoked', () => {
    expect(resolveWorkerByNameOrId(workers, 'wrk_off')?.id).toBe('wrk_off');
    expect(resolveWorkerByNameOrId(workers, 'devbox')?.id).toBe('wrk_box');
    expect(resolveWorkerByNameOrId(workers, 'lap')?.id).toBe('wrk_on');
    expect(resolveWorkerByNameOrId(workers, 'laptop-l')?.id).toBe('wrk_off');
    expect(resolveWorkerByNameOrId(workers, 'laptop-old')).toBeNull();
    expect(resolveWorkerByNameOrId(workers, 'wrk_revoked')).toBeNull();
    expect(resolveWorkerByNameOrId(workers, 'missing')).toBeNull();
  });
});

describe('buildModelPickerOptions', () => {
  it('combines default Pi/OpenCode Go models, custom endpoints, and available worker ACP agents', () => {
    const endpoints: CustomEndpointRecord[] = [
      {
        id: 'ep_1',
        name: 'Home Ollama',
        providerId: 'local-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3:32b', 'deepseek-r1:14b'],
        hasApiKey: false,
        last4: null,
        isLocal: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const worker = makeWorker({
      id: 'wrk_pc',
      name: 'MyPC',
      status: 'online',
      acpAgents: [
        {
          id: 'opencode',
          label: 'OpenCode',
          binaryPath: '/usr/local/bin/opencode',
          available: true,
          clientBrokerFs: true,
          clientBrokerTerminal: true,
          clientBrokerPermission: true,
          supportsMidTurnSteer: true,
        },
        {
          id: 'claude',
          label: 'Claude Code',
          binaryPath: '',
          available: false,
          clientBrokerFs: false,
          clientBrokerTerminal: false,
          clientBrokerPermission: false,
          supportsMidTurnSteer: false,
        },
      ],
    });

    const options = buildModelPickerOptions({ endpoints, worker });
    expect(options.some((o) => o.model === 'opencode-go/deepseek-v4.1-flash')).toBe(true);
    expect(options.some((o) => o.agentEngine === 'local-ollama' && o.model === 'qwen3:32b')).toBe(true);
    expect(options.some((o) => o.agentEngine === 'acp:opencode' && o.model === 'auto')).toBe(true);
    expect(options.some((o) => o.agentEngine === 'acp:claude')).toBe(false);
  });
});

describe('CakeTuiApp daily-driver parity (/env, /approve, /models, --env, --worktree)', () => {
  it('supports --env + --worktree startup, /env overlay & arg resolution, plan hint + /approve, /models overlay, and /help', async () => {
    const dir = makeTempDir();
    const sessionPath = path.join(dir, 'tui-session.json');

    const workers: WorkerRecord[] = [
      makeWorker({
        id: 'wrk_pc1',
        name: 'Luke-PC',
        platform: 'win32',
        rootPath: 'C:\\Users\\luke\\repo',
        status: 'online',
        acpAgents: [
          {
            id: 'opencode',
            label: 'OpenCode',
            binaryPath: 'opencode.exe',
            available: true,
            clientBrokerFs: true,
            clientBrokerTerminal: true,
            clientBrokerPermission: true,
            supportsMidTurnSteer: true,
          },
        ],
      }),
      makeWorker({
        id: 'wrk_vps2',
        name: 'Staging-VPS',
        platform: 'linux',
        rootPath: '/srv/app',
        status: 'offline',
        acpAgents: [],
      }),
    ];

    const customEndpoints: CustomEndpointRecord[] = [
      {
        id: 'ep_local',
        name: 'Ollama',
        providerId: 'local-ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3-coder:30b'],
        hasApiKey: false,
        last4: null,
        isLocal: true,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const createdPayloads: Array<Record<string, unknown>> = [];
    const patchPayloads: Array<Record<string, unknown>> = [];
    const approveCalls: Array<{ threadId: string; planId: string; body: Record<string, unknown> }> = [];
    const openSse = new Set<http.ServerResponse>();
    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    let activeThread: ThreadRecord = {
      id: 'thr_existing',
      userId: 'usr_1',
      projectId: null,
      title: 'Existing thread',
      environmentId: null,
      environmentLabel: null,
      agentEngine: 'pi',
      model: 'auto',
      mode: 'plan',
      permissionMode: 'ask',
      status: 'idle',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const planEvent: ThreadEvent = {
      seq: 1,
      threadId: 'thr_new_env',
      timestamp: '2026-01-01T00:00:00.000Z',
      type: 'plan_proposed',
      payload: {
        runId: 'run_plan_1',
        planId: 'plan_abc_42',
        summary: 'Upgrade TUI daily driver',
        steps: [{ title: 'Add /env, /approve, /models' }],
        targetFiles: ['apps/tui/src/app.ts'],
        checks: ['pnpm --filter @cake/tui test'],
        openQuestions: [],
      },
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
        res.end(JSON.stringify({ threads: [activeThread] }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/threads') {
        createdPayloads.push(body);
        activeThread = {
          id: 'thr_new_env',
          userId: 'usr_1',
          projectId: null,
          title: 'New env thread',
          environmentId: (body.environmentId as string | null) ?? null,
          environmentLabel: (body.environmentLabel as string | null) ?? null,
          worktreePath: body.useWorktree ? 'C:\\Users\\luke\\repo\\.cake-wt' : null,
          agentEngine: String(body.agentEngine ?? 'pi'),
          model: String(body.model ?? 'auto'),
          mode: (body.mode as ThreadRecord['mode']) ?? 'plan',
          permissionMode: 'ask',
          status: 'idle',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        };
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ thread: activeThread, events: [planEvent], approvals: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/api/threads/${activeThread.id}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ thread: activeThread, events: [planEvent], approvals: [] }));
        return;
      }

      if (req.method === 'PATCH' && url.pathname === `/api/threads/${activeThread.id}`) {
        patchPayloads.push(body);
        activeThread = {
          ...activeThread,
          ...('environmentId' in body
            ? { environmentId: (body.environmentId as string | null) ?? null }
            : {}),
          ...('environmentLabel' in body
            ? { environmentLabel: (body.environmentLabel as string | null) ?? null }
            : {}),
          ...(typeof body.agentEngine === 'string' ? { agentEngine: body.agentEngine } : {}),
          ...(typeof body.model === 'string' ? { model: body.model } : {}),
          ...(typeof body.mode === 'string' ? { mode: body.mode as ThreadRecord['mode'] } : {}),
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ thread: activeThread }));
        return;
      }

      if (
        req.method === 'POST' &&
        url.pathname === `/api/threads/${activeThread.id}/plans/plan_abc_42/approve`
      ) {
        approveCalls.push({
          threadId: activeThread.id,
          planId: 'plan_abc_42',
          body,
        });
        activeThread = { ...activeThread, mode: 'build' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ mode: 'build', runId: 'run_build_99' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/workers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workers }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/endpoints') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ endpoints: customEndpoints }));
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

      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        openSse.add(res);
        res.on('close', () => openSse.delete(res));
        resolveReady?.();
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    let app: CakeTuiApp | undefined;
    let runPromise: Promise<number> | undefined;
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address');
      }

      const client = new CakeHubClient({
        hubUrl: `http://127.0.0.1:${addr.port}`,
        cookie: 'cake_session=ok',
        sessionPath,
      });

      const mockTerm = createMockTerminal();
      app = new CakeTuiApp({
        client,
        initialEnv: 'luke',
        initialWorktree: true,
        initialMode: 'plan',
        tmuxEnabled: false,
        terminal: mockTerm.terminal,
      });

      runPromise = app.run();
      await Promise.race([
        readyPromise,
        runPromise.then((code) => {
          throw new Error(`TUI exited prematurely with code ${code}`);
        }),
      ]);

      const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
        const deadline = Date.now() + 3000;
        while (!predicate()) {
          if (Date.now() > deadline) {
            throw new Error(`Timed out waiting for: ${label}`);
          }
          await new Promise((r) => setTimeout(r, 20));
        }
      };

      // Verify --env + --worktree created a new thread attached to Luke-PC with useWorktree: true
      expect(createdPayloads).toHaveLength(1);
      expect(createdPayloads[0]).toMatchObject({
        environmentId: 'wrk_pc1',
        environmentLabel: 'Luke-PC',
        useWorktree: true,
        mode: 'plan',
      });

      const submitLine = async (line: string) => {
        mockTerm.send(line);
        mockTerm.send('\r');
        await new Promise((r) => setTimeout(r, 40));
      };

      // Verify /approve hits POST /api/threads/:id/plans/:planId/approve
      await submitLine('/approve');
      await waitFor(() => approveCalls.length === 1, 'approveCalls === 1');
      expect(approveCalls[0]?.threadId).toBe('thr_new_env');
      expect(approveCalls[0]?.planId).toBe('plan_abc_42');

      // Verify /env <worker> resolves prefix and detaches via /env none
      await submitLine('/env staging');
      await waitFor(() => patchPayloads.length >= 1, 'patch /env staging');
      expect(patchPayloads).toContainEqual({
        environmentId: 'wrk_vps2',
        environmentLabel: 'Staging-VPS',
      });

      await submitLine('/env none');
      await waitFor(() => patchPayloads.length >= 2, 'patch /env none');
      expect(patchPayloads).toContainEqual({
        environmentId: null,
        environmentLabel: null,
      });

      // Open interactive /env overlay, move down once to Luke-PC, press Enter
      const patchesBeforeEnvOverlay = patchPayloads.length;
      await submitLine('/env');
      await waitFor(
        () => mockTerm.getPlainOutput().includes('Select Environment'),
        'Select Environment overlay',
      );
      mockTerm.send('\x1b[B'); // Down arrow (skip Hub only -> Luke-PC)
      await new Promise((r) => setTimeout(r, 20));
      mockTerm.send('\r');
      await waitFor(
        () => patchPayloads.length > patchesBeforeEnvOverlay,
        'env overlay selection patch',
      );
      expect(patchPayloads.at(-1)).toEqual({
        environmentId: 'wrk_pc1',
        environmentLabel: 'Luke-PC',
      });

      // Open interactive /models overlay, verify options render & select OpenCode Go (2nd item)
      const patchesBeforeModelsOverlay = patchPayloads.length;
      await submitLine('/models');
      await waitFor(
        () => mockTerm.getPlainOutput().includes('Select Model / Engine'),
        'Select Model overlay',
      );
      mockTerm.send('\x1b[B'); // Down arrow to OpenCode Go · DeepSeek V4.1 Flash
      await new Promise((r) => setTimeout(r, 20));
      mockTerm.send('\r');
      await waitFor(
        () => patchPayloads.length > patchesBeforeModelsOverlay,
        'models overlay selection patch',
      );
      expect(patchPayloads.at(-1)).toEqual({
        agentEngine: 'pi',
        model: 'opencode-go/deepseek-v4.1-flash',
      });

      // Verify /help lists /env, /approve, and /models
      await submitLine('/help');
      await waitFor(
        () => mockTerm.getPlainOutput().includes('Cake TUI Commands & Shortcuts'),
        '/help output',
      );

      await app.shutdown(0);
      await runPromise;

      const output = mockTerm.getPlainOutput();
      expect(output).toContain('Run /approve to switch to Build and start');
      expect(output).toContain('No environment (Hub only)');
      expect(output).toContain('Luke-PC [online]');
      expect(output).toContain('Staging-VPS [offline]');
      expect(output).toContain('OpenCode Go · DeepSeek');
      expect(output).toContain('opencode-go/deepseek-v4.1-flash');
      expect(output).toContain('Local · qwen3-coder:30b');
      expect(output).toContain('OpenCode (Local CLI)');
      expect(output).toContain('/env [worker]');
      expect(output).toContain('/approve');
      expect(output).toContain('/models');
    } finally {
      if (app) {
        await app.shutdown(0).catch(() => {});
      }
      if (runPromise) {
        await runPromise.catch(() => {});
      }
      for (const sse of openSse) {
        sse.end();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
