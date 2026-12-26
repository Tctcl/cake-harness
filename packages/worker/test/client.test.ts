import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HubToWorkerMessage, WorkerToHubMessage } from '@cake/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type WebSocket, WebSocketServer } from 'ws';
import {
  CakeWorkerClient,
  encodePiEnvFrame,
  generateEd25519Keypair,
  parsePiEnvFrames,
  PI_ENV_FRAME_TYPE,
  savePolicy,
  verifyChallenge,
} from '../src/index.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function startMockHub(): Promise<{
  port: number;
  wss: WebSocketServer;
  hubKeys: ReturnType<typeof generateEd25519Keypair>;
}> {
  const hubKeys = generateEd25519Keypair();
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    wss.once('listening', () => {
      const addr = wss.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      cleanups.push(
        () =>
          new Promise<void>((res) => {
            wss.close(() => res());
          }),
      );
      resolve({ port, wss, hubKeys });
    });
  });
}

function sendToWorker(ws: WebSocket, msg: HubToWorkerMessage): void {
  ws.send(JSON.stringify(msg));
}

describe('CakeWorkerClient Sacred Zone #4 Flows', () => {
  it('pairs with Hub, pins Hub key, enforces Hub key match, reconciles ops, filters pi-env, and handles pause_all + revoke', async () => {
    const { port, wss, hubKeys } = await startMockHub();
    const stateDir = makeTempDir('cake-client-state-');
    const workspaceDir = makeTempDir('cake-client-ws-');
    mkdirSync(workspaceDir, { recursive: true });

    let pairedWorkerPubKey = '';
    const workerId = 'wrk-test-1';
    const pauseAllEvents: boolean[] = [];

    const client = new CakeWorkerClient({
      stateDir,
      hubUrl: `http://127.0.0.1:${port}`,
      workerName: 'test-pc',
      kind: 'pc',
      rootPath: workspaceDir,
      logger: () => {},
      onPauseAllChanged: (paused) => {
        pauseAllEvents.push(paused);
      },
    });
    cleanups.push(() => client.stop());

    // Configure read-only pi-env policy + in-process MCP tool to test reconcile-not-replay
    const policy = client.getPolicy();
    policy.allowWrite = false;
    policy.allowLocalMcpBridge = true;
    policy.mcpServers = [
      { id: 'gh', name: 'Ghosthands', transport: 'http', endpoint: 'http://127.0.0.1:3847/mcp' },
    ];
    savePolicy(stateDir, policy);
    client.reloadPolicy();

    let mcpExecutions = 0;
    client.getMcpBridge().registerInProcessAdapter('gh', {
      listTools: async () => [{ name: 'tap', description: 'Tap element' }],
      callTool: async (name) => {
        mcpExecutions += 1;
        return { content: { tool: name, count: mcpExecutions } };
      },
    });

    // 1. Pairing flow
    wss.once('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
        if (msg.type === 'pair_hello') {
          pairedWorkerPubKey = msg.publicKeyPem;
          sendToWorker(ws, {
            type: 'pair_pending',
            workerId,
            hubPublicKeyPem: hubKeys.publicKeyPem,
            hubFingerprint: hubKeys.fingerprint,
            workerFingerprint: client.getIdentity().fingerprint,
          });
          sendToWorker(ws, {
            type: 'pair_confirmed',
            workerId,
            hubPublicKeyPem: hubKeys.publicKeyPem,
            hubFingerprint: hubKeys.fingerprint,
          });
        }
      });
    });

    const pairRes = await client.pair({
      hubUrl: `http://127.0.0.1:${port}`,
      code: '123456',
      rootPath: workspaceDir,
    });
    expect(pairRes.workerId).toBe(workerId);
    expect(pairRes.hubFingerprint).toBe(hubKeys.fingerprint);
    expect(client.getIdentity().hubPublicKeyPem).toBe(hubKeys.publicKeyPem);

    // 2. Hub key mismatch MUST fail closed before signing challenge
    const { port: roguePort, wss: rogueWss, hubKeys: rogueKeys } = await startMockHub();
    let receivedSignedResponseFromRogue = false;
    rogueWss.once('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
        if (msg.type === 'auth_hello') {
          sendToWorker(ws, {
            type: 'auth_challenge',
            nonce: 'rogue-nonce',
            hubPublicKeyPem: rogueKeys.publicKeyPem,
            hubFingerprint: rogueKeys.fingerprint,
          });
        } else if (msg.type === 'auth_response') {
          receivedSignedResponseFromRogue = true;
        }
      });
    });

    const rogueClient = new CakeWorkerClient({
      stateDir,
      hubUrl: `http://127.0.0.1:${roguePort}`,
      rootPath: workspaceDir,
      logger: () => {},
    });
    cleanups.push(() => rogueClient.stop());
    await rogueClient.connect(); // Exits immediately on fatal Hub key mismatch
    expect(receivedSignedResponseFromRogue).toBe(false);

    // 3. Authenticated connection: test signed auth, mcp_call_tool + reconcile_op, pi-env policy rejection, pause_all, and revoke
    const nonce = 'fresh-auth-nonce-xyz';
    const scenarioDone = new Promise<void>((resolve, reject) => {
      wss.once('connection', (ws) => {
        const inbox: WorkerToHubMessage[] = [];
        let readyResolve: (() => void) | null = null;
        const waitForMsg = (pred: (m: WorkerToHubMessage) => boolean) =>
          new Promise<WorkerToHubMessage>((res, rej) => {
            const existing = inbox.find(pred);
            if (existing) {
              res(existing);
              return;
            }
            const timer = setTimeout(() => rej(new Error('Timed out waiting for worker message')), 8000);
            const prev = readyResolve;
            readyResolve = () => {
              prev?.();
              const found = inbox.find(pred);
              if (found) {
                clearTimeout(timer);
                res(found);
              }
            };
          });

        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString('utf8')) as WorkerToHubMessage;
          inbox.push(msg);
          readyResolve?.();
        });

        void (async () => {
          const hello = await waitForMsg((m) => m.type === 'auth_hello');
          expect(hello.type).toBe('auth_hello');
          sendToWorker(ws, {
            type: 'auth_challenge',
            nonce,
            hubPublicKeyPem: hubKeys.publicKeyPem,
            hubFingerprint: hubKeys.fingerprint,
          });

          const authResp = await waitForMsg((m) => m.type === 'auth_response');
          if (authResp.type !== 'auth_response') throw new Error('Expected auth_response');
          expect(verifyChallenge(pairedWorkerPubKey, nonce, authResp.signatureBase64)).toBe(true);

          sendToWorker(ws, { type: 'auth_ok', workerId, pausedAll: false });

          // Reconcile-not-replay over MCP call
          sendToWorker(ws, {
            type: 'mcp_call_tool',
            requestId: 'req-mcp-1',
            serverId: 'gh',
            toolName: 'tap',
            args: { x: 10 },
            opId: 'op-tap-1',
          });
          const mcpRes1 = await waitForMsg(
            (m) => m.type === 'mcp_call_result' && m.requestId === 'req-mcp-1',
          );
          expect(mcpRes1.type === 'mcp_call_result' && mcpRes1.ok).toBe(true);
          expect(mcpExecutions).toBe(1);

          // Duplicate opId must NOT replay side effect
          sendToWorker(ws, {
            type: 'mcp_call_tool',
            requestId: 'req-mcp-2',
            serverId: 'gh',
            toolName: 'tap',
            args: { x: 10 },
            opId: 'op-tap-1',
          });
          await waitForMsg((m) => m.type === 'mcp_call_result' && m.requestId === 'req-mcp-2');
          expect(mcpExecutions).toBe(1);

          sendToWorker(ws, { type: 'reconcile_op', requestId: 'rec-1', opId: 'op-tap-1' });
          const recRes = await waitForMsg(
            (m) => m.type === 'reconcile_result' && m.requestId === 'rec-1',
          );
          expect(recRes.type === 'reconcile_result' && recRes.status).toBe('completed');
          expect(recRes.type === 'reconcile_result' && recRes.replayed).toBe(false);

          // Real pi-env serve + worker-side policy rejection on allowWrite: false
          sendToWorker(ws, { type: 'pienv_open', sessionId: 'sess-1', token: 'tok123' });
          await waitForMsg((m) => m.type === 'pienv_ready' && m.sessionId === 'sess-1');

          const writeFrame = encodePiEnvFrame(
            PI_ENV_FRAME_TYPE.REQUEST,
            42,
            { op: 'write', path: join(workspaceDir, 'blocked.txt'), append: false },
            Buffer.from('nope'),
          );
          sendToWorker(ws, {
            type: 'pienv_frame',
            sessionId: 'sess-1',
            dataBase64: writeFrame.toString('base64'),
          });

          const errReply = await waitForMsg(
            (m) => m.type === 'pienv_frame' && m.sessionId === 'sess-1',
          );
          if (errReply.type !== 'pienv_frame') throw new Error('Expected pienv_frame');
          const parsedErr = parsePiEnvFrames(Buffer.from(errReply.dataBase64, 'base64'));
          expect(parsedErr.frames[0]?.type).toBe(PI_ENV_FRAME_TYPE.ERROR);
          expect(parsedErr.frames[0]?.id).toBe(42);
          expect(parsedErr.frames[0]?.json.code).toBe('EACCES');

          // pause_all kills active pi-env session immediately
          sendToWorker(ws, { type: 'pause_all', requestId: 'pause-1', paused: true });
          const pauseAck = await waitForMsg(
            (m) => m.type === 'pause_ack' && m.requestId === 'pause-1',
          );
          expect(pauseAck.type === 'pause_ack' && pauseAck.killedCount).toBeGreaterThanOrEqual(1);

          // revoke permanently terminates connect loop
          sendToWorker(ws, { type: 'revoke', reason: 'Test revoke' });
          resolve();
        })().catch(reject);
      });
    });

    const connectPromise = client.connect();
    await scenarioDone;
    await connectPromise;
    expect(client.isRevoked()).toBe(true);
    expect(pauseAllEvents).toEqual([true]);
  });
});
