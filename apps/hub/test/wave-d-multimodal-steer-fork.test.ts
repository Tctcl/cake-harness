import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CakeWorkerClient } from '@cake/worker';
import type { ThreadEvent } from '@cake/shared';
import { fauxAssistantMessage, fauxText, fauxThinking } from '@earendil-works/pi-ai/providers/faux';
import { afterEach, describe, expect, it } from 'vitest';
import { createHubServer, type HubServerInstance } from '../src/server.js';

const execFileAsync = promisify(execFile);

function extractCookie(headers: Record<string, string | string[] | number | undefined>): string {
  const raw = headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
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
  timeoutMs = 10_000,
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

describe('Wave D1: Multimodal Attachments, Mid-Turn Steer, Thread Fork, File Read & Commit Message', () => {
  const tempDirs: string[] = [];
  const servers: HubServerInstance[] = [];
  const workers: CakeWorkerClient[] = [];

  async function makeTempDir(prefix = 'cake-waved-'): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function bootHubWithUser(username = 'alice') {
    const dataDir = await makeTempDir('cake-waved-hub-');
    const hub = await createHubServer({
      sqlitePath: ':memory:',
      config: { dataDir, masterKey: 'd'.repeat(64), host: '127.0.0.1', port: 0 },
      enableMockModel: true,
    });
    servers.push(hub);

    await hub.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = hub.app.server.address() as AddressInfo;
    const hubUrl = `http://127.0.0.1:${addr.port}`;

    const boot = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/bootstrap',
      payload: { username, password: `${username}-password-123` },
    });
    expect(boot.statusCode).toBe(201);
    const cookie = extractCookie(boot.headers);
    const userId = boot.json().user.id as string;
    return { hub, hubUrl, cookie, userId, dataDir };
  }

  async function pairWorker(options: {
    hub: HubServerInstance;
    hubUrl: string;
    cookie: string;
    rootPath?: string;
    workerName?: string;
  }) {
    const stateDir = await makeTempDir('cake-waved-wkr-state-');
    const sandboxDir = options.rootPath ?? (await makeTempDir('cake-waved-sandbox-'));

    const pairCreate = await options.hub.app.inject({
      method: 'POST',
      url: '/api/workers/pair',
      headers: { cookie: options.cookie },
      payload: {},
    });
    expect(pairCreate.statusCode).toBe(201);
    const pairing = pairCreate.json().pairing as { id: string; code: string };

    let connectedResolve!: (info: { workerId: string }) => void;
    const connectedPromise = new Promise<{ workerId: string }>((resolve) => {
      connectedResolve = resolve;
    });

    const worker = new CakeWorkerClient({
      stateDir,
      hubUrl: options.hubUrl,
      workerName: options.workerName ?? 'WaveD PC',
      kind: 'pc',
      rootPath: sandboxDir,
      logger: () => {},
      onConnected: (info) => connectedResolve(info),
    });
    workers.push(worker);

    const pairPromise = worker.pair({
      hubUrl: options.hubUrl,
      code: pairing.code,
      workerName: options.workerName ?? 'WaveD PC',
      kind: 'pc',
      rootPath: sandboxDir,
    });

    await waitFor(async () => {
      const poll = await options.hub.app.inject({
        method: 'GET',
        url: `/api/workers/pair/${pairing.id}`,
        headers: { cookie: options.cookie },
      });
      if (poll.statusCode !== 200) {
        return undefined;
      }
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
    await pairPromise;

    const connectLoop = worker.connect();
    void connectLoop.catch(() => {});
    const connected = await connectedPromise;

    return { worker, sandboxDir, workerId: connected.workerId };
  }

  afterEach(async () => {
    for (const w of workers.splice(0)) {
      await w.stop();
    }
    for (const srv of servers.splice(0)) {
      await srv.close();
    }
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    }
  });

  it('validates and submits multimodal image attachments without leaking base64 into timeline events', async () => {
    const { hub, cookie, userId } = await bootHubWithUser('imguser');

    // Custom OpenAI-compatible model definitions must declare image input capability.
    const epRes = await hub.app.inject({
      method: 'POST',
      url: '/api/endpoints',
      headers: { cookie },
      payload: {
        providerId: 'local-vision',
        name: 'Local Vision',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen-vl'],
        isLocal: true,
      },
    });
    expect(epRes.statusCode).toBe(201);
    const resolvedCustom = await hub.piEngine.resolveModelRef(userId, 'local-vision/qwen-vl');
    expect(resolvedCustom.customModel?.input).toEqual(['text', 'image']);

    const capturedUserContents: unknown[] = [];
    hub.piEngine.setMockResponses([
      async (context) => {
        const lastUser = [...context.messages].reverse().find((m) => m.role === 'user');
        capturedUserContents.push(lastUser?.content);
        return fauxAssistantMessage([fauxText('Saw screenshot.png clearly.')]);
      },
      async (context) => {
        const lastUser = [...context.messages].reverse().find((m) => m.role === 'user');
        capturedUserContents.push(lastUser?.content);
        return fauxAssistantMessage([fauxText('Analyzed second image.')]);
      },
    ]);

    // Reject invalid mimeType.
    const badMime = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Bad mime',
        model: 'cake-mock/mock-1',
        initialMessage: 'Inspect',
        attachments: [
          { name: 'bad.svg', mimeType: 'image/svg+xml', dataBase64: 'PHN2Zz48L3N2Zz4=' },
        ],
      },
    });
    expect(badMime.statusCode).toBe(400);

    // Reject > 4 attachments.
    const tooMany = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Too many',
        model: 'cake-mock/mock-1',
        initialMessage: 'Inspect',
        attachments: Array.from({ length: 5 }, (_, idx) => ({
          name: `img-${idx}.png`,
          mimeType: 'image/png',
          dataBase64: 'aGVsbG8=',
        })),
      },
    });
    expect(tooMany.statusCode).toBe(400);

    // Reject > 4 MiB base64 payload.
    const oversized = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Oversized',
        model: 'cake-mock/mock-1',
        initialMessage: 'Inspect',
        attachments: [
          {
            name: 'huge.png',
            mimeType: 'image/png',
            dataBase64: 'A'.repeat(4 * 1024 * 1024 + 1),
          },
        ],
      },
    });
    expect(oversized.statusCode).toBe(400);

    // Valid multimodal submission on POST /api/threads.
    const sampleBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'UI Screenshot',
        model: 'cake-mock/mock-1',
        mode: 'ask',
        initialMessage: 'What is in this screenshot?',
        attachments: [
          { name: 'screenshot.png', mimeType: 'image/png', dataBase64: sampleBase64 },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const threadId = createRes.json().thread.id as string;

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.some((e) => e.type === 'run_completed') ? events : undefined;
    });

    // Reject bad attachment on POST /api/threads/:id/messages.
    const badMsgAttach = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: {
        text: 'Follow up',
        attachments: [{ name: 'doc.pdf', mimeType: 'application/pdf', dataBase64: 'JVBERi0=' }],
      },
    });
    expect(badMsgAttach.statusCode).toBe(400);

    // Valid attachment on POST /api/threads/:id/messages.
    const msgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: {
        text: 'Check this webp too',
        attachments: [{ name: 'diagram.webp', mimeType: 'image/webp', dataBase64: 'UklGRg==' }],
      },
    });
    expect(msgRes.statusCode).toBe(200);

    const finalEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.filter((e) => e.type === 'run_completed').length >= 2 ? events : undefined;
    });

    // Model received multimodal content arrays with text + image blocks.
    expect(capturedUserContents.length).toBe(2);
    expect(capturedUserContents[0]).toEqual([
      { type: 'text', text: 'What is in this screenshot?' },
      { type: 'image', data: sampleBase64, mimeType: 'image/png' },
    ]);
    expect(capturedUserContents[1]).toEqual([
      { type: 'text', text: 'Check this webp too' },
      { type: 'image', data: 'UklGRg==', mimeType: 'image/webp' },
    ]);

    // Persisted user_message events carry lean metadata (name + mimeType) and NO raw dataBase64.
    const userEvents = finalEvents.filter((e) => e.type === 'user_message');
    expect(userEvents.length).toBe(2);
    const firstPayload = userEvents[0]!.payload as Record<string, unknown>;
    expect(firstPayload.attachments).toEqual([
      { name: 'screenshot.png', mimeType: 'image/png' },
    ]);
    expect(JSON.stringify(userEvents)).not.toContain(sampleBase64);
    expect(JSON.stringify(userEvents)).not.toContain('UklGRg==');
  });

  it('supports mid-turn steering (202 { steered: true }) and falls back to normal turn when idle', async () => {
    const { hub, cookie } = await bootHubWithUser('steeruser');

    // Create thread without starting a run yet.
    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Steer test',
        model: 'cake-mock/mock-1',
        mode: 'ask',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    // 404 on missing thread.
    const missingRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads/thr_missing/steer',
      headers: { cookie },
      payload: { text: 'Hello' },
    });
    expect(missingRes.statusCode).toBe(404);

    // Non-running thread fallback: calling /steer starts a normal turn cleanly instead of 409.
    hub.piEngine.setMockResponses([fauxAssistantMessage([fauxText('Idle fallback answer.')])]);
    const idleSteerRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/steer`,
      headers: { cookie },
      payload: { text: 'Start via steer endpoint' },
    });
    expect(idleSteerRes.statusCode).toBe(200);
    expect(idleSteerRes.json().steered).toBe(false);
    expect(idleSteerRes.json().ok).toBe(true);

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.some((e) => e.type === 'run_completed') ? events : undefined;
    });

    // Now test active mid-turn steering: hold turn 1 open until steer request arrives.
    let releaseFirstTurn!: () => void;
    const firstTurnGate = new Promise<void>((resolve) => {
      releaseFirstTurn = resolve;
    });
    let firstTurnEnteredResolve!: () => void;
    const firstTurnEntered = new Promise<void>((resolve) => {
      firstTurnEnteredResolve = resolve;
    });

    hub.piEngine.setMockResponses([
      async () => {
        firstTurnEnteredResolve();
        await firstTurnGate;
        return fauxAssistantMessage([fauxText('Initial turn response.')]);
      },
      async (context) => {
        const lastUser = [...context.messages].reverse().find((m) => m.role === 'user');
        const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
        return fauxAssistantMessage([fauxText(`Steered response for: ${userText}`)]);
      },
    ]);

    const startRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/messages`,
      headers: { cookie },
      payload: { text: 'Begin long task' },
    });
    expect(startRes.statusCode).toBe(200);

    await firstTurnEntered;

    const activeSteerRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/steer`,
      headers: { cookie },
      payload: { text: 'Focus on edge cases' },
    });
    expect(activeSteerRes.statusCode).toBe(202);
    expect(activeSteerRes.json().steered).toBe(true);
    expect(activeSteerRes.json().event?.type).toBe('user_message');

    // Release turn 1 so the steered turn executes.
    releaseFirstTurn();

    const allEvents = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${threadId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.filter((e) => e.type === 'run_completed').length >= 3 ? events : undefined;
    });

    const assistantTexts = allEvents
      .filter((e): e is Extract<ThreadEvent, { type: 'assistant_message' }> => e.type === 'assistant_message')
      .map((e) => e.payload.text);
    expect(assistantTexts).toContain('Initial turn response.');
    expect(assistantTexts).toContain('Steered response for: Focus on edge cases');
  });

  it('forks threads at upToSeq preserving settings and enforcing tenant isolation', async () => {
    const { hub, cookie } = await bootHubWithUser('forkowner');

    // Create a second user to verify tenant isolation.
    const inviteRes = await hub.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: { cookie },
      payload: {},
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = inviteRes.json().invite.token as string;

    const secondReg = await hub.app.inject({
      method: 'POST',
      url: '/api/auth/join',
      payload: { username: 'bob', password: 'bob-password-123', token: inviteToken },
    });
    expect(secondReg.statusCode).toBe(201);
    const bobCookie = extractCookie(secondReg.headers);

    const projectRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: { name: 'ForkProj', workspacePath: '/tmp/fork-proj' },
    });
    expect(projectRes.statusCode).toBe(201);
    const projectId = projectRes.json().project.id as string;

    hub.piEngine.setMockResponses([
      fauxAssistantMessage([fauxThinking('First thought'), fauxText('Turn 1 answer')]),
      fauxAssistantMessage([fauxText('Turn 2 answer')]),
    ]);

    const createRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Main Branch',
        projectId,
        model: 'cake-mock/mock-1',
        mode: 'plan',
        permissionMode: 'yolo',
        initialMessage: 'Turn 1 question',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const sourceId = createRes.json().thread.id as string;

    const afterTurn1 = await waitFor<ThreadEvent[]>(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${sourceId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.some((e) => e.type === 'run_completed') ? events : undefined;
    });
    const turn1AssistantSeq = afterTurn1.find((e) => e.type === 'assistant_message')!.seq;

    // Run turn 2 so source thread has events beyond upToSeq.
    const msg2Res = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${sourceId}/messages`,
      headers: { cookie },
      payload: { text: 'Turn 2 question' },
    });
    expect(msg2Res.statusCode).toBe(200);

    await waitFor(async () => {
      const detail = await hub.app.inject({
        method: 'GET',
        url: `/api/threads/${sourceId}`,
        headers: { cookie },
      });
      const events = detail.json().events as ThreadEvent[];
      return events.filter((e) => e.type === 'run_completed').length >= 2 ? events : undefined;
    });

    // Tenant isolation: Bob cannot fork Alice's thread.
    const crossTenantFork = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${sourceId}/fork`,
      headers: { cookie: bobCookie },
      payload: { upToSeq: turn1AssistantSeq },
    });
    expect(crossTenantFork.statusCode).toBe(404);

    // Fork at turn 1 assistant_message seq.
    const forkRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${sourceId}/fork`,
      headers: { cookie },
      payload: { upToSeq: turn1AssistantSeq, title: 'Experiment Fork' },
    });
    expect(forkRes.statusCode).toBe(201);
    const forkedThread = forkRes.json().thread as {
      id: string;
      title: string;
      projectId: string | null;
      model: string;
      mode: string;
      permissionMode: string;
      agentEngine: string;
    };
    const copiedEvents = forkRes.json().copiedEvents as ThreadEvent[];

    expect(forkedThread.id).not.toBe(sourceId);
    expect(forkedThread.title).toBe('Experiment Fork');
    expect(forkedThread.projectId).toBe(projectId);
    expect(forkedThread.model).toBe('cake-mock/mock-1');
    expect(forkedThread.mode).toBe('plan');
    expect(forkedThread.permissionMode).toBe('yolo');
    expect(forkedThread.agentEngine).toBe('pi');

    // Only turn 1 forkable events were copied (no run_started/run_completed, no turn 2 events).
    expect(copiedEvents.map((e) => e.type)).toEqual([
      'user_message',
      'thought',
      'assistant_message',
    ]);
    for (let i = 1; i < copiedEvents.length; i += 1) {
      expect(copiedEvents[i]!.seq).toBeGreaterThan(copiedEvents[i - 1]!.seq);
    }
    expect(JSON.stringify(copiedEvents)).not.toContain('Turn 2');

    // Default title when omitted.
    const defaultFork = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${sourceId}/fork`,
      headers: { cookie },
      payload: {},
    });
    expect(defaultFork.statusCode).toBe(201);
    expect(defaultFork.json().thread.title).toBe('Main Branch (branch)');
  });

  it('reads workspace files capped at 256 KB via pi-env respecting allowedRoots and generates Conventional Commit messages', async () => {
    const { hub, hubUrl, cookie } = await bootHubWithUser('filesuser');

    const workspaceDir = await makeTempDir('cake-waved-repo-');
    const outsideDir = await makeTempDir('cake-waved-outside-');
    await fs.mkdir(path.join(workspaceDir, 'apps', 'hub', 'src'), { recursive: true });
    await fs.writeFile(
      path.join(workspaceDir, 'apps', 'hub', 'src', 'hello.ts'),
      'export const a = 1;\nexport const b = 2;\nexport const c = a + b;\n',
      'utf8',
    );
    // File > 256 KB to test truncation.
    const largeContent = `${'x'.repeat(270 * 1024)}\nend\n`;
    await fs.writeFile(path.join(workspaceDir, 'large.txt'), largeContent, 'utf8');
    // File outside allowedRoots to test Sacred Zone #4 enforcement.
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

    // Initialize git repository for commit-message generation tests.
    await execFileAsync('git', ['init'], { cwd: workspaceDir });
    await execFileAsync('git', ['config', 'user.email', 'dev@cake.local'], { cwd: workspaceDir });
    await execFileAsync('git', ['config', 'user.name', 'Cake Dev'], { cwd: workspaceDir });
    await execFileAsync('git', ['add', '.'], { cwd: workspaceDir });
    await execFileAsync('git', ['commit', '-m', 'chore: initial'], { cwd: workspaceDir });

    // Thread without environmentId -> 400 on /file.
    const noEnvThreadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: { title: 'No Env', model: 'cake-mock/mock-1' },
    });
    expect(noEnvThreadRes.statusCode).toBe(201);
    const noEnvThreadId = noEnvThreadRes.json().thread.id as string;

    const noEnvFileRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${noEnvThreadId}/file?path=apps/hub/src/hello.ts`,
      headers: { cookie },
    });
    expect(noEnvFileRes.statusCode).toBe(400);

    // Pair real CakeWorkerClient scoped strictly to workspaceDir.
    const { workerId } = await pairWorker({
      hub,
      hubUrl,
      cookie,
      rootPath: workspaceDir,
    });

    const projectRes = await hub.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie },
      payload: { name: 'RepoProj', workspacePath: workspaceDir },
    });
    expect(projectRes.statusCode).toBe(201);
    const projectId = projectRes.json().project.id as string;

    const threadRes = await hub.app.inject({
      method: 'POST',
      url: '/api/threads',
      headers: { cookie },
      payload: {
        title: 'Workspace Thread',
        projectId,
        environmentId: workerId,
        model: 'cake-mock/mock-1',
      },
    });
    expect(threadRes.statusCode).toBe(201);
    const threadId = threadRes.json().thread.id as string;

    // Read normal file.
    const readRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/file?path=${encodeURIComponent('apps/hub/src/hello.ts')}`,
      headers: { cookie },
    });
    expect(readRes.statusCode).toBe(200);
    expect(readRes.json()).toEqual({
      path: 'apps/hub/src/hello.ts',
      content: 'export const a = 1;\nexport const b = 2;\nexport const c = a + b;\n',
      truncated: false,
      lineCount: 4,
    });

    // Read > 256 KB file (capped & truncated).
    const largeRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/file?path=${encodeURIComponent('large.txt')}`,
      headers: { cookie },
    });
    expect(largeRes.statusCode).toBe(200);
    expect(largeRes.json().truncated).toBe(true);
    expect(Buffer.byteLength(largeRes.json().content as string, 'utf8')).toBeLessThanOrEqual(
      256 * 1024,
    );

    // Path outside allowedRoots is blocked.
    const escapePath = path.join(outsideDir, 'secret.txt');
    const escapedRes = await hub.app.inject({
      method: 'GET',
      url: `/api/threads/${threadId}/file?path=${encodeURIComponent(escapePath)}`,
      headers: { cookie },
    });
    expect(escapedRes.statusCode).toBe(403);
    expect(JSON.stringify(escapedRes.json())).not.toContain('TOP_SECRET');

    // Commit message with clean workspace -> 0 files, chore(...)
    const emptyMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/commit-message`,
      headers: { cookie },
      payload: {},
    });
    expect(emptyMsgRes.statusCode).toBe(200);
    expect(emptyMsgRes.json().filesCount).toBe(0);
    expect(emptyMsgRes.json().message).toMatch(/^chore\(/);

    // Add a new feature file -> feat(...)
    await fs.writeFile(
      path.join(workspaceDir, 'apps', 'hub', 'src', 'feature.ts'),
      'export function newFeature(): string {\n  return "ok";\n}\n',
      'utf8',
    );
    const featMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/commit-message`,
      headers: { cookie },
      payload: {},
    });
    expect(featMsgRes.statusCode).toBe(200);
    expect(featMsgRes.json().filesCount).toBe(1);
    expect(featMsgRes.json().message).toMatch(/^feat\(hub\): add feature\.ts$/);

    // Stage and commit feature.ts, then introduce a bugfix modification -> fix(...)
    await execFileAsync('git', ['add', '.'], { cwd: workspaceDir });
    await execFileAsync('git', ['commit', '-m', featMsgRes.json().message as string], {
      cwd: workspaceDir,
    });
    await fs.writeFile(
      path.join(workspaceDir, 'apps', 'hub', 'src', 'hello.ts'),
      'export const a = 1;\n// fix null guard error\nexport const b = 2;\nexport const c = (a ?? 0) + b;\n',
      'utf8',
    );
    const fixMsgRes = await hub.app.inject({
      method: 'POST',
      url: `/api/threads/${threadId}/changes/commit-message`,
      headers: { cookie },
      payload: {},
    });
    expect(fixMsgRes.statusCode).toBe(200);
    expect(fixMsgRes.json().filesCount).toBe(1);
    expect(fixMsgRes.json().message).toMatch(/^fix\(hub\): /);
  });
});
