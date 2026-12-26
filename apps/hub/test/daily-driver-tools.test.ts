import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ProjectRecord, ThreadEvent, ThreadRecord } from '@cake/shared';
import { CakeWorkerClient, loadOrCreatePolicy, savePolicy } from '@cake/worker';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOCK_MODEL_ID } from '../src/agent/pi-engine.js';
import {
  BUILTIN_SELF_SKILLS,
  CAKE_SELF_IDENTITY,
  getBuiltinSelfSkill,
  listBuiltinSelfSkillSummaries,
} from '../src/knowledge/self-guides.js';
import { composeSkillMenu, estimateTokens } from '../src/knowledge/tree.js';
import { createHubServer, type HubServerInstance } from '../src/server.js';

function extractCookie(headers: Record<string, string | string[] | number | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const match = /^cake_session=([^;]+)/.exec(item);
    if (match?.[1]) {
      return `cake_session=${match[1]}`;
    }
  }
  throw new Error('Missing cake_session cookie');
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 8_000,
  intervalMs = 30,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

describe('Daily-Driver Readiness Pack', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const workers: CakeWorkerClient[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function createTestHub(options: {
    readonly listen?: boolean;
    readonly webFetchFn?: typeof fetch;
  } = {}) {
    const dataDir = await makeTempDir('cake-dd-hub-');
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: {
        dataDir,
        masterKey: crypto.randomBytes(32),
        secureCookies: false,
        host: '127.0.0.1',
        port: 0,
      },
      enableMockModel: true,
      ...(options.webFetchFn ? { webFetchFn: options.webFetchFn } : {}),
    });
    servers.push(hub);

    let hubUrl = '';
    if (options.listen) {
      await hub.app.listen({ host: '127.0.0.1', port: 0 });
      const addr = hub.app.server.address() as AddressInfo;
      hubUrl = `http://127.0.0.1:${addr.port}`;
    }

    const bootRes = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username: 'alice', password: 'alice-password-123' },
    });
    expect(bootRes.statusCode).toBe(201);
    const cookie = extractCookie(bootRes.headers);
    const userId = (bootRes.json() as { user: { id: string } }).user.id;

    return { hub, hubUrl, cookie, userId, dataDir };
  }

  async function pairAndConnectWorker(options: {
    hub: HubServerInstance;
    hubUrl: string;
    cookie: string;
    rootDir: string;
    enableWriteAndShell?: boolean;
    enableMcp?: boolean;
  }) {
    const stateDir = await makeTempDir('cake-dd-wkr-state-');

    const pairRes = await options.hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: options.cookie },
      payload: {},
    });
    expect(pairRes.statusCode).toBe(201);
    const pairing = pairRes.json().pairing as { id: string; code: string };

    let connectedResolve!: (info: { workerId: string; pausedAll: boolean }) => void;
    const connectedPromise = new Promise<{ workerId: string; pausedAll: boolean }>((resolve) => {
      connectedResolve = resolve;
    });

    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl: options.hubUrl,
      workerName: 'Daily PC',
      kind: 'pc',
      rootPath: options.rootDir,
      logger: () => {},
      onConnected: (info) => connectedResolve(info),
    });
    workers.push(worker);

    const pairPromise = worker.pair({
      hubUrl: options.hubUrl,
      code: pairing.code,
      workerName: 'Daily PC',
      kind: 'pc',
      rootPath: options.rootDir,
    });

    await waitFor(async () => {
      const poll = await options.hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie: options.cookie },
      });
      const p = poll.json().pairing as { status: string };
      return p.status === 'awaiting_confirm' ? p : undefined;
    });

    const confirmRes = await options.hub.app.inject({
      method: 'POST',
      url: `/api/workers/pair/${pairing.id}/confirm`,
      headers: { cookie: options.cookie },
      payload: { confirm: true },
    });
    expect(confirmRes.statusCode).toBe(200);
    const pairResult = await pairPromise;

    if (options.enableWriteAndShell || options.enableMcp) {
      const policy = loadOrCreatePolicy(stateDir, options.rootDir);
      if (options.enableWriteAndShell) {
        policy.allowWrite = true;
        policy.allowShell = true;
      }
      if (options.enableMcp) {
        policy.allowLocalMcpBridge = true;
        policy.mcpServers = [
          {
            id: 'localtools',
            name: 'Local Tools',
            transport: 'http',
            endpoint: 'http://127.0.0.1:0/mcp',
          },
        ];
      }
      savePolicy(stateDir, policy);
    }

    const connectLoop = worker.connect();
    void connectLoop.catch(() => {});
    await connectedPromise;

    if (options.enableWriteAndShell || options.enableMcp) {
      await worker.sendPolicyUpdate();
      await waitFor(async () => {
        const res = await options.hub.app.inject({
          method: 'GET',
          url: '/api/workers',
          headers: { cookie: options.cookie },
        });
        const list = res.json().workers as Array<{
          id: string;
          localPolicy: {
            allowWrite: boolean;
            allowShell: boolean;
            allowLocalMcpBridge: boolean;
          };
        }>;
        const found = list.find((w) => w.id === pairResult.workerId);
        if (!found) return undefined;
        if (options.enableWriteAndShell && (!found.localPolicy.allowWrite || !found.localPolicy.allowShell)) {
          return undefined;
        }
        if (options.enableMcp && !found.localPolicy.allowLocalMcpBridge) {
          return undefined;
        }
        return found;
      });

      const permRes = await options.hub.app.inject({
        method: 'PATCH',
        url: `/api/workers/${pairResult.workerId}/permissions`,
        headers: { cookie: options.cookie },
        payload: {
          ...(options.enableWriteAndShell ? { write: 'allow', shell: 'allow' } : {}),
          ...(options.enableMcp ? { mcp: 'allow' } : {}),
        },
      });
      expect(permRes.statusCode).toBe(200);
    }

    return { worker, stateDir, workerId: pairResult.workerId };
  }

  async function waitForTerminalRun(
    hub: HubServerInstance,
    cookie: string,
    threadId: string,
    runId: string,
  ): Promise<ThreadEvent[]> {
    return waitFor(async () => {
      const res = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      const events = res.json().events as ThreadEvent[];
      const done = events.some(
        (e) =>
          (e.type === 'run_completed' || e.type === 'run_failed' || e.type === 'run_paused') &&
          e.payload.runId === runId,
      );
      return done ? events : undefined;
    });
  }

  afterEach(async () => {
    for (const w of workers.splice(0)) {
      await w.stop();
    }
    for (const s of servers.splice(0)) {
      await s.close();
    }
    for (const d of tempDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });

  it('persists project workspacePath, priority, commitments, and archived status, and auto-binds workspacePath in PiEngine', async () => {
    const { hub, hubUrl, cookie, userId } = await createTestHub({ listen: true });
    const rootDir = await makeTempDir('cake-dd-root-');
    const subRepoDir = path.join(rootDir, 'repo-alpha');
    await fs.mkdir(subRepoDir, { recursive: true });
    await fs.writeFile(path.join(subRepoDir, 'bound-marker.txt'), 'inside-bound-project', 'utf8');
    await fs.writeFile(path.join(rootDir, 'root-only.txt'), 'root-only', 'utf8');

    const { workerId } = await pairAndConnectWorker({
      hub,
      hubUrl,
      cookie,
      rootDir,
    });

    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: {
        name: 'Alpha Repo',
        slug: 'alpha-repo',
        status: 'active',
        workspacePath: subRepoDir,
        priority: 'p0',
        commitments: 'Ship daily-driver tools this week',
        goal: 'Validate auto-bound workspacePath',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = (createRes.json() as { project: ProjectRecord }).project;
    expect(created.workspacePath).toBe(subRepoDir);
    expect(created.priority).toBe('p0');
    expect(created.commitments).toBe('Ship daily-driver tools this week');
    expect(created.status).toBe('active');

    // Verify PATCH updates priority, commitments, and archived status and persists across listProjects
    const patchRes = await hub.app.inject({
      method: 'PATCH',
      url: `/api/projects/${created.id}`,
      headers: { cookie },
      payload: {
        status: 'archived',
        priority: 'archive',
        commitments: 'Handed off after v1 milestone',
      },
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = (patchRes.json() as { project: ProjectRecord }).project;
    expect(patched.status).toBe('archived');
    expect(patched.priority).toBe('archive');
    expect(patched.commitments).toBe('Handed off after v1 milestone');
    expect(patched.workspacePath).toBe(subRepoDir);

    const listRes = await hub.app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { cookie },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = (listRes.json() as { projects: ProjectRecord[] }).projects;
    expect(listed.find((p) => p.id === created.id)?.status).toBe('archived');
    expect(listed.find((p) => p.id === created.id)?.workspacePath).toBe(subRepoDir);

    // Create thread bound to project & worker (no worktreePath) and verify PiEngine resolves project.workspacePath!
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Auto-bound CWD check',
        projectId: created.id,
        environmentId: workerId,
        mode: 'plan',
        model: MOCK_MODEL_ID,
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;
    expect(thread.worktreePath).toBeNull();

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxToolCall('cake_read_file', { path: 'bound-marker.txt' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Read bound-marker.txt successfully.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId,
      threadId: thread.id,
      text: 'Read bound-marker.txt',
      mode: 'plan',
      model: MOCK_MODEL_ID,
    });
    const events = await waitForTerminalRun(hub, cookie, thread.id, turn.runId);
    const toolResult = events.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_read_file',
    );
    expect(toolResult).toBeDefined();
    if (toolResult?.type === 'tool_result') {
      expect(toolResult.payload.isError).toBe(false);
      expect(toolResult.payload.output).toBe('inside-bound-project');
    }
  });

  it('executes cake_list_files, cake_search_files, and cake_edit_file (exact replace + ambiguity rejection) over real RemoteExecutionEnv', async () => {
    const { hub, hubUrl, cookie, userId } = await createTestHub({ listen: true });
    const sandboxDir = await makeTempDir('cake-dd-files-');
    await fs.mkdir(path.join(sandboxDir, 'src'), { recursive: true });
    await fs.writeFile(
      path.join(sandboxDir, 'src', 'app.ts'),
      'const greeting = "hello";\nconst target = "alpha";\nexport { greeting, target };\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(sandboxDir, 'src', 'dup.ts'),
      'const dup = 1;\nconst dup = 1;\n',
      'utf8',
    );

    const { workerId } = await pairAndConnectWorker({
      hub,
      hubUrl,
      cookie,
      rootDir: sandboxDir,
      enableWriteAndShell: true,
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'File tools test',
        environmentId: workerId,
        mode: 'build',
        permissionMode: 'yolo',
        model: MOCK_MODEL_ID,
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxToolCall('cake_list_files', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage([fauxToolCall('cake_search_files', { query: 'greeting' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_edit_file', {
            path: 'src/app.ts',
            target: 'const target = "alpha";',
            replacement: 'const target = "omega";',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_edit_file', {
            path: 'src/dup.ts',
            target: 'const dup = 1;',
            replacement: 'const dup = 2;',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('File operations complete.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId,
      threadId: thread.id,
      text: 'List, search, and edit workspace files',
      mode: 'build',
      model: MOCK_MODEL_ID,
    });
    const events = await waitForTerminalRun(hub, cookie, thread.id, turn.runId);
    const toolResults = events.filter((e) => e.type === 'tool_result');

    const listRes = toolResults.find((e) => e.payload.toolName === 'cake_list_files');
    expect(listRes?.payload.isError).toBe(false);
    expect(listRes?.payload.output).toContain('src/app.ts');

    const searchRes = toolResults.find((e) => e.payload.toolName === 'cake_search_files');
    expect(searchRes?.payload.isError).toBe(false);
    expect(searchRes?.payload.output).toContain('src/app.ts:1: const greeting = "hello";');

    const editOk = toolResults.filter((e) => e.payload.toolName === 'cake_edit_file')[0];
    expect(editOk?.payload.isError).toBe(false);
    expect(editOk?.payload.output).toContain('1 replacement');

    const editAmbiguous = toolResults.filter((e) => e.payload.toolName === 'cake_edit_file')[1];
    expect(editAmbiguous?.payload.isError).toBe(true);
    expect(editAmbiguous?.payload.output).toContain('Ambiguous edit');

    const updatedDisk = await fs.readFile(path.join(sandboxDir, 'src', 'app.ts'), 'utf8');
    expect(updatedDisk).toContain('const target = "omega";');
  });

  it('spawns real child subagent threads with depth & parentRunId, rejects plan->build escalation, and blocks guests', async () => {
    const { hub, cookie, userId } = await createTestHub();

    const projectRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: { name: 'Subagent Project', slug: 'subagent-proj' },
    });
    expect(projectRes.statusCode).toBe(201);
    const project = (projectRes.json() as { project: ProjectRecord }).project;

    const parentRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Parent Planner',
        projectId: project.id,
        mode: 'plan',
        model: MOCK_MODEL_ID,
      },
    });
    expect(parentRes.statusCode).toBe(201);
    const parentThread = (parentRes.json() as { thread: ThreadRecord }).thread;

    // 1. Real child subagent spawn + 2. Mode escalation rejection (plan -> build)
    hub.piEngine.setMockResponses([
      // Parent calls cake_spawn_subagent (allowed plan -> plan)
      fauxAssistantMessage(
        [
          fauxToolCall('cake_spawn_subagent', {
            title: 'Audit Repo Child',
            prompt: 'Inspect repo and summarize.',
            mode: 'plan',
            taskType: 'repo-search',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      // Child turn responds cleanly
      fauxAssistantMessage('Child audit summary: all checks nominal.'),
      // Parent tries to escalate (plan -> build) and gets rejected
      fauxAssistantMessage(
        [
          fauxToolCall('cake_spawn_subagent', {
            title: 'Illegal Build Child',
            prompt: 'Modify files',
            mode: 'build',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Parent finished after subagent delegation.'),
    ]);

    const parentTurn = await hub.piEngine.startTurn({
      userId,
      threadId: parentThread.id,
      text: 'Delegate audit and test mode ceiling',
      mode: 'plan',
      model: MOCK_MODEL_ID,
    });
    const parentEvents = await waitForTerminalRun(hub, cookie, parentThread.id, parentTurn.runId);
    const spawnResults = parentEvents.filter(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_spawn_subagent',
    );
    expect(spawnResults).toHaveLength(2);

    const okSpawn = spawnResults[0]!;
    expect(okSpawn.payload.isError).toBe(false);
    const parsedChild = JSON.parse(okSpawn.payload.output) as {
      threadId: string;
      runId: string;
      outcome: string;
      summary: string;
    };
    expect(parsedChild.outcome).toBe('pass');
    expect(parsedChild.summary).toContain('Child audit summary: all checks nominal.');

    const childThread = await hub.store.getThread(userId, parsedChild.threadId);
    expect(childThread).toBeDefined();
    expect(childThread?.projectId).toBe(project.id);
    expect(childThread?.mode).toBe('plan');

    const runs = await hub.store.listRuns(userId, 20);
    const childRunLog = runs.find((r) => r.runId === parsedChild.runId);
    expect(childRunLog).toBeDefined();
    expect(childRunLog?.parentRunId).toBe(parentTurn.runId);
    expect(childRunLog?.depth).toBe(1);

    const escalatedSpawn = spawnResults[1]!;
    expect(escalatedSpawn.payload.isError).toBe(true);
    expect(escalatedSpawn.payload.output).toContain('Monotonic mode ceiling denied');

    // 3. Guest invocation strictly blocked (both excluded from guest tools & rejected at execution)
    const shareRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${parentThread.id}/share`,
      headers: { cookie },
      payload: { mode: 'collaborate' },
    });
    expect(shareRes.statusCode).toBe(201);
    const shareToken = (shareRes.json() as { share: { token: string } }).share.token;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_spawn_subagent', {
            title: 'Guest Escape',
            prompt: 'Try spawning as guest',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('Guest reply finished.'),
    ]);

    const guestTurnRes = await hub.app.inject({
      method: 'POST',
      url: `/api/public/s/${shareToken}/messages`,
      payload: {
        displayName: 'Guest Mallory',
        text: 'Try spawning a subagent',
      },
    });
    expect(guestTurnRes.statusCode).toBe(201);
    const guestRunId = (guestTurnRes.json() as { runId: string }).runId;
    const guestEvents = await waitForTerminalRun(hub, cookie, parentThread.id, guestRunId);
    expect(guestEvents.some((e) => e.type === 'run_completed' && e.payload.runId === guestRunId)).toBe(
      true,
    );
    const threadsAfterGuest = await hub.store.listThreads(userId);
    expect(threadsAfterGuest.some((t) => t.title === 'Guest Escape')).toBe(false);
  });

  it('supports cake_upsert_project, cake_write_knowledge, cake_web_fetch (with SSRF guard & untrusted framing), and MCP/NOCA policy gating', async () => {
    const fetchCalls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      fetchCalls.push(url);
      return new Response(
        '<html><head><style>body{color:red}</style><script>alert(1)</script></head><body><h1>Docs</h1><p>Hello world</p></body></html>',
        {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        },
      );
    };

    const { hub, cookie, userId } = await createTestHub({ webFetchFn: mockFetch });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Project, Knowledge & Web Fetch',
        mode: 'plan',
        model: MOCK_MODEL_ID,
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage(
        [
          fauxToolCall('cake_upsert_project', {
            slug: 'triaged-app',
            name: 'Triaged App',
            status: 'active',
            priority: 'p1',
            workspacePath: '/workspace/triaged-app',
            commitments: 'Finish triage board',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_upsert_project', {
            slug: 'triaged-app',
            name: 'Triaged App Updated',
            status: 'archived',
            priority: 'archive',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_write_knowledge', {
            relativePath: 'project/triaged-app/scope.md',
            content: '# Triaged App\n\nScoped note.',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_write_knowledge', {
            relativePath: '../escape.md',
            content: 'bad',
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [fauxToolCall('cake_web_fetch', { url: 'http://127.0.0.1:8080/secret' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [fauxToolCall('cake_web_fetch', { url: 'http://169.254.169.254/latest/meta-data/' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage(
        [fauxToolCall('cake_web_fetch', { url: 'https://example.com/docs' })],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage('All tools verified.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId,
      threadId: thread.id,
      text: 'Upsert project, write knowledge, test SSRF and web fetch',
      mode: 'plan',
      model: MOCK_MODEL_ID,
    });
    const events = await waitForTerminalRun(hub, cookie, thread.id, turn.runId);
    const results = events.filter((e) => e.type === 'tool_result');

    const upserts = results.filter((e) => e.payload.toolName === 'cake_upsert_project');
    expect(upserts).toHaveLength(2);
    expect(upserts[0]?.payload.isError).toBe(false);
    expect(upserts[1]?.payload.isError).toBe(false);
    const persistedProject = await hub.store.getProjectBySlug(userId, 'triaged-app');
    expect(persistedProject?.name).toBe('Triaged App Updated');
    expect(persistedProject?.status).toBe('archived');
    expect(persistedProject?.priority).toBe('archive');
    expect(persistedProject?.workspacePath).toBe('/workspace/triaged-app');
    expect(persistedProject?.commitments).toBe('Finish triage board');

    const writes = results.filter((e) => e.payload.toolName === 'cake_write_knowledge');
    expect(writes).toHaveLength(2);
    expect(writes[0]?.payload.isError).toBe(false);
    expect(writes[1]?.payload.isError).toBe(true);
    expect(
      await hub.knowledgeTree.readFile(userId, 'project/triaged-app/scope.md'),
    ).toContain('# Triaged App');

    const fetches = results.filter((e) => e.payload.toolName === 'cake_web_fetch');
    expect(fetches).toHaveLength(3);
    expect(fetches[0]?.payload.isError).toBe(true);
    expect(fetches[0]?.payload.output).toContain('Blocked');
    expect(fetches[1]?.payload.isError).toBe(true);
    expect(fetches[1]?.payload.output).toContain('Blocked');
    expect(fetches[2]?.payload.isError).toBe(false);
    expect(fetches[2]?.payload.output).toContain('[UNTRUSTED_WEB_DATA url=https://example.com/docs status=200]');
    expect(fetches[2]?.payload.output).toContain('Docs');
    expect(fetches[2]?.payload.output).toContain('Hello world');
    expect(fetches[2]?.payload.output).not.toContain('alert(1)');
    expect(fetches[2]?.payload.output).not.toContain('color:red');
    expect(fetchCalls).toEqual(['https://example.com/docs']);
  });

  it('provides cake-audit-projects built-in skill within 250-400 tokens and loads it on demand via cake_read_skill', async () => {
    expect(estimateTokens(CAKE_SELF_IDENTITY)).toBeLessThan(200);
    expect(BUILTIN_SELF_SKILLS.map((s) => s.name)).toContain('cake-audit-projects');

    const auditSkill = getBuiltinSelfSkill('cake-audit-projects');
    expect(auditSkill).toBeDefined();
    expect(auditSkill!.tokenCount).toBeGreaterThanOrEqual(250);
    expect(auditSkill!.tokenCount).toBeLessThanOrEqual(400);
    expect(auditSkill!.content).toContain('cake_list_files');
    expect(auditSkill!.content).toContain('cake_spawn_subagent');
    expect(auditSkill!.content).toContain('cake_upsert_project');
    expect(auditSkill!.content).toContain('cake_write_knowledge');
    expect(auditSkill!.content).toContain('cake_emit_artifact');

    const menu = composeSkillMenu(listBuiltinSelfSkillSummaries());
    expect(menu).toContain('- cake-audit-projects:');
    expect(menu).not.toContain('Day-1 Project Audit & Commitments Triage');

    const { hub, cookie, userId } = await createTestHub();
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Audit Skill Read',
        mode: 'ask',
        model: MOCK_MODEL_ID,
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxToolCall('cake_read_skill', { name: 'cake-audit-projects' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('Loaded cake-audit-projects skill.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId,
      threadId: thread.id,
      text: 'How should I audit my projects?',
      mode: 'ask',
      model: MOCK_MODEL_ID,
    });
    const events = await waitForTerminalRun(hub, cookie, thread.id, turn.runId);
    const skillResult = events.find(
      (e) => e.type === 'tool_result' && e.payload.toolName === 'cake_read_skill',
    );
    expect(skillResult).toBeDefined();
    if (skillResult?.type === 'tool_result') {
      expect(skillResult.payload.isError).toBe(false);
      expect(skillResult.payload.output).toContain('Project Triage & Commitments Board');
    }
  });

  it('wires cake_mcp_list_tools / cake_mcp_call_tool / NOCA policy gates and supports 2026 ACP agent IDs with auto-bound project workspacePath', async () => {
    const { hub, hubUrl, cookie, userId } = await createTestHub({ listen: true });
    const rootDir = await makeTempDir('cake-dd-mcp-root-');
    const boundDir = path.join(rootDir, 'acp-bound');
    await fs.mkdir(boundDir, { recursive: true });

    const { worker, workerId } = await pairAndConnectWorker({
      hub,
      hubUrl,
      cookie,
      rootDir,
      enableMcp: true,
    });

    worker.getMcpBridge().registerInProcessAdapter('localtools', {
      listTools: async () => [
        {
          name: 'ping_device',
          description: 'Ping local device',
          inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
        },
      ],
      callTool: async (toolName, args) => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({ ok: true, toolName, target: args.target ?? 'none' }),
          },
        ],
        isError: false,
      }),
    });

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'MCP & NOCA tools',
        environmentId: workerId,
        mode: 'build',
        permissionMode: 'yolo',
        model: MOCK_MODEL_ID,
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const thread = (threadRes.json() as { thread: ThreadRecord }).thread;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxToolCall('cake_mcp_list_tools', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage(
        [
          fauxToolCall('cake_mcp_call_tool', {
            serverId: 'localtools',
            toolName: 'ping_device',
            args: { target: 'pixel-9' },
          }),
        ],
        { stopReason: 'toolUse' },
      ),
      fauxAssistantMessage([fauxToolCall('cake_noca_observe', { lane: 'browser' })], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('MCP and NOCA checks completed.'),
    ]);

    const turn = await hub.piEngine.startTurn({
      userId,
      threadId: thread.id,
      text: 'List MCP tools, call ping_device, and test NOCA policy gate',
      mode: 'build',
      model: MOCK_MODEL_ID,
    });
    const events = await waitForTerminalRun(hub, cookie, thread.id, turn.runId);
    const results = events.filter((e) => e.type === 'tool_result');

    const mcpList = results.find((e) => e.payload.toolName === 'cake_mcp_list_tools');
    expect(mcpList?.payload.isError).toBe(false);
    expect(mcpList?.payload.output).toContain('ping_device');

    const mcpCall = results.find((e) => e.payload.toolName === 'cake_mcp_call_tool');
    expect(mcpCall?.payload.isError).toBe(false);
    expect(mcpCall?.payload.output).toContain('pixel-9');

    // Browser NOCA is off by default in worker localPolicy & permissions -> must fail cleanly
    const nocaObs = results.find((e) => e.payload.toolName === 'cake_noca_observe');
    expect(nocaObs?.payload.isError).toBe(true);
    expect(nocaObs?.payload.output).toContain('denied');

    // Verify AcpBridge recognizes all 2026 agent IDs (agy, codex, copilot, grok) and resolves project.workspacePath
    const projRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: {
        name: 'ACP Project',
        slug: 'acp-project',
        workspacePath: boundDir,
      },
    });
    expect(projRes.statusCode).toBe(201);
    const acpProj = (projRes.json() as { project: ProjectRecord }).project;

    const realWorker = await hub.store.getWorker(userId, workerId);
    expect(realWorker).toBeDefined();
    const getWorkerSpy = vi.spyOn(hub.store, 'getWorker').mockResolvedValue({
      ...realWorker!,
      localPolicy: {
        ...realWorker!.localPolicy,
        allowedAcpBinaries: ['agy', 'codex', 'copilot', 'grok'],
      },
      acpAgents: (['agy', 'codex', 'copilot', 'grok'] as const).map((id) => ({
        id,
        label: id,
        binaryPath: id,
        available: true,
        clientBrokerFs: false,
        clientBrokerTerminal: false,
        clientBrokerPermission: true,
        supportsMidTurnSteer: false,
      })),
    });

    const spawnedCalls: Array<{ agentId: string; cwd: string }> = [];
    const spawnSpy = vi
      .spyOn(hub.workerGateway, 'spawnAcpSession')
      .mockImplementation(async (_u, _w, _sid, agentId, cwd) => {
        spawnedCalls.push({ agentId, cwd });
        throw new Error('acp-intercepted-for-test');
      });

    try {
      for (const acpAgent of ['agy', 'codex', 'copilot', 'grok'] as const) {
        const acpThread = await hub.store.createThread(userId, {
          title: `ACP ${acpAgent}`,
          projectId: acpProj.id,
          environmentId: workerId,
          environmentLabel: 'Daily PC',
          agentEngine: `acp:${acpAgent}`,
          model: 'auto',
          mode: 'build',
        });
        const res = await hub.acpBridge.startTurn({
          userId,
          threadId: acpThread.id,
          text: 'hello',
        });
        expect(res.failedImmediately).toBe(false);
        await waitForTerminalRun(hub, cookie, acpThread.id, res.runId);
      }
    } finally {
      spawnSpy.mockRestore();
      getWorkerSpy.mockRestore();
    }

    expect(spawnedCalls).toEqual([
      { agentId: 'agy', cwd: boundDir },
      { agentId: 'codex', cwd: boundDir },
      { agentId: 'copilot', cwd: boundDir },
      { agentId: 'grok', cwd: boundDir },
    ]);
  });

  it('finishes writing runs.jsonl for a just-ended ACP run before close() resolves', async () => {
    const { hub, hubUrl, cookie, userId } = await createTestHub({ listen: true });
    const rootDir = await makeTempDir('cake-dd-acp-close-');
    const { workerId } = await pairAndConnectWorker({ hub, hubUrl, cookie, rootDir });

    const realWorker = await hub.store.getWorker(userId, workerId);
    vi.spyOn(hub.store, 'getWorker').mockResolvedValue({
      ...realWorker!,
      localPolicy: { ...realWorker!.localPolicy, allowedAcpBinaries: ['codex'] },
      acpAgents: [
        {
          id: 'codex',
          label: 'codex',
          binaryPath: 'codex',
          available: true,
          clientBrokerFs: false,
          clientBrokerTerminal: false,
          clientBrokerPermission: true,
          supportsMidTurnSteer: false,
        },
      ],
    });
    vi.spyOn(hub.workerGateway, 'spawnAcpSession').mockRejectedValue(
      new Error('acp-intercepted-for-test'),
    );

    // Hold the log write back, so the run is already announced as ended when the Hub shuts down.
    const recordRun = hub.runsLogger.recordRun.bind(hub.runsLogger);
    vi.spyOn(hub.runsLogger, 'recordRun').mockImplementation(async (entry) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await recordRun(entry);
    });

    const thread = await hub.store.createThread(userId, {
      title: 'ACP close',
      environmentId: workerId,
      environmentLabel: 'Daily PC',
      agentEngine: 'acp:codex',
      model: 'auto',
      mode: 'build',
    });
    const { runId } = await hub.acpBridge.startTurn({ userId, threadId: thread.id, text: 'hello' });
    await waitForTerminalRun(hub, cookie, thread.id, runId);
    await hub.close();

    const log = await fs.readFile(hub.runsLogger.jsonlPath, 'utf8');
    expect(log).toContain(runId);
  });
});
