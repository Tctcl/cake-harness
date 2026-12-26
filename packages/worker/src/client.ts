import { hostname } from 'node:os';
import type {
  HubToWorkerMessage,
  NocaActionResult,
  WorkerToHubMessage,
} from '@cake/shared';
import WebSocket from 'ws';
import {
  AcpRunner,
  detectLocalAcpAgents,
  installAcpAgent,
  setAcpProfile,
} from './acp-runner.js';
import { ActivityLog, type WorkerLocalActivityEntry } from './activity-log.js';
import {
  computeKeyFingerprint,
  loadOrCreateWorkerIdentity,
  saveWorkerIdentity,
  signChallenge,
  type WorkerIdentity,
} from './identity.js';
import { McpBridge } from './mcp-bridge.js';
import { NocaBrowserController } from './noca-browser.js';
import { NocaDesktopController } from './noca-desktop.js';
import { PiEnvBridge } from './pi-env-bridge.js';
import {
  canonicalizePath,
  isAcpBinaryAllowed,
  loadOrCreatePolicy,
  savePolicy,
  toPolicySummary,
  type WorkerPolicyFile,
} from './policy.js';
import { ShadowSnapshotManager } from './snapshots.js';
import { WorkspaceOpsManager } from './workspace-ops.js';

export interface PairWorkerOptions {
  hubUrl: string;
  code: string;
  workerName?: string;
  kind?: 'pc' | 'remote' | 'docker';
  rootPath: string;
  onPending?: (info: {
    workerId: string;
    workerFingerprint: string;
    hubFingerprint: string;
  }) => void;
}

export interface PairWorkerResult {
  workerId: string;
  workerFingerprint: string;
  hubFingerprint: string;
  hubPublicKeyPem: string;
}

export interface CakeWorkerClientOptions {
  stateDir: string;
  hubUrl?: string;
  workerName?: string;
  kind?: 'pc' | 'remote' | 'docker';
  rootPath?: string;
  piEnvBinaryPath?: string;
  logger?: (message: string) => void;
  onConnected?: (info: { workerId: string; pausedAll: boolean }) => void;
  onDisconnected?: (reason: string) => void;
  onRevoked?: (reason: string) => void;
  onPauseAllChanged?: (paused: boolean) => void;
}

const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 1_000;

/**
 * Converts an HTTP/HTTPS/WS/WSS Hub URL into the worker WebSocket endpoint `ws(s)://<hub>/ws/worker`.
 */
export function toWorkerWsUrl(hubUrl: string): string {
  const trimmed = hubUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(trimmed);
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error(`Unsupported Hub URL protocol: ${parsed.protocol}`);
  }
  if (!parsed.pathname.endsWith('/ws/worker')) {
    parsed.pathname = parsed.pathname === '/' ? '/ws/worker' : `${parsed.pathname}/ws/worker`;
  }
  return parsed.toString();
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function computeJitteredBackoffMs(attempt: number): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.min(attempt, 10)));
  const jitterFactor = 0.8 + Math.random() * 0.4; // ±20% jitter
  return Math.round(exp * jitterFactor);
}

/**
 * Outbound WSS client for `cake-worker` (Sacred Zone #4).
 * Handles one-time pairing, Ed25519 mutual key pinning, signed challenge auth,
 * `pi-env` policy-inspected framing, NOCA Browser/Desktop controllers, ACP runner,
 * local MCP bridge, reconcile-not-replay, `pause_all`, and `revoke`.
 */
export class CakeWorkerClient {
  private readonly stateDir: string;
  private readonly logger: (msg: string) => void;
  private readonly onConnected: ((info: { workerId: string; pausedAll: boolean }) => void) | undefined;
  private readonly onDisconnected: ((reason: string) => void) | undefined;
  private readonly onRevoked: ((reason: string) => void) | undefined;
  private readonly onPauseAllChanged: ((paused: boolean) => void) | undefined;

  private identity: WorkerIdentity;
  private policy: WorkerPolicyFile;
  private hubUrlOverride: string | undefined;
  private workerName: string;
  private kind: 'pc' | 'remote' | 'docker';
  private rootPath: string;

  private readonly activityLog: ActivityLog;
  private readonly piEnvBridge: PiEnvBridge;
  private readonly nocaBrowser: NocaBrowserController;
  private readonly nocaDesktop: NocaDesktopController;
  private readonly acpRunner: AcpRunner;
  private readonly mcpBridge: McpBridge;
  private readonly snapshots: ShadowSnapshotManager;
  private readonly workspaceOps: WorkspaceOpsManager;

  private ws: WebSocket | null = null;
  private stopController: AbortController | null = null;
  private connectLoopPromise: Promise<void> | null = null;
  private revoked = false;
  private pausedAll = false;

  constructor(options: CakeWorkerClientOptions) {
    this.stateDir = options.stateDir;
    this.logger = options.logger ?? ((msg) => console.error(`[cake-worker] ${msg}`));
    this.onConnected = options.onConnected;
    this.onDisconnected = options.onDisconnected;
    this.onRevoked = options.onRevoked;
    this.onPauseAllChanged = options.onPauseAllChanged;

    this.hubUrlOverride = options.hubUrl;
    this.identity = loadOrCreateWorkerIdentity(this.stateDir);
    const defaultRoot = options.rootPath ?? process.cwd();
    this.policy = loadOrCreatePolicy(this.stateDir, defaultRoot);
    this.rootPath = canonicalizePath(options.rootPath ?? this.policy.allowedRoots[0] ?? defaultRoot);
    this.workerName = options.workerName ?? hostname();
    this.kind = options.kind ?? 'pc';

    this.activityLog = new ActivityLog(
      this.stateDir,
      () => this.identity.workerId ?? 'unpaired',
    );

    const emitActivity = (entry: WorkerLocalActivityEntry) => {
      this.sendMessage({ type: 'activity', entry });
    };

    const getEffectivePolicy = () => this.getEffectivePolicy();

    this.piEnvBridge = new PiEnvBridge(
      getEffectivePolicy,
      this.activityLog,
      {
        onReady: (sessionId, token) => {
          this.sendMessage({ type: 'pienv_ready', sessionId, token });
        },
        onFrameData: (sessionId, data) => {
          this.sendMessage({
            type: 'pienv_frame',
            sessionId,
            dataBase64: data.toString('base64'),
          });
        },
        onClosed: (sessionId, reason) => {
          this.sendMessage({ type: 'pienv_closed', sessionId, reason });
        },
        onActivity: emitActivity,
      },
      options.piEnvBinaryPath,
    );

    this.nocaBrowser = new NocaBrowserController(
      getEffectivePolicy,
      this.activityLog,
      emitActivity,
    );
    this.nocaDesktop = new NocaDesktopController(
      getEffectivePolicy,
      this.activityLog,
      emitActivity,
    );
    this.acpRunner = new AcpRunner(
      getEffectivePolicy,
      this.activityLog,
      {
        onRpc: (acpSessionId, jsonRpc) => {
          this.sendMessage({ type: 'acp_rpc', acpSessionId, jsonRpc });
        },
        onClosed: (acpSessionId, reason) => {
          this.sendMessage({ type: 'acp_closed', acpSessionId, reason });
        },
        onActivity: emitActivity,
        onPolicyChanged: () => {
          void this.sendPolicyUpdate();
        },
      },
      this.stateDir,
    );
    this.mcpBridge = new McpBridge(getEffectivePolicy, this.activityLog, emitActivity);
    this.snapshots = new ShadowSnapshotManager({
      stateDir: this.stateDir,
      getPolicy: getEffectivePolicy,
      activityLog: this.activityLog,
      onActivity: emitActivity,
    });
    this.workspaceOps = new WorkspaceOpsManager({
      stateDir: this.stateDir,
      getPolicy: getEffectivePolicy,
      activityLog: this.activityLog,
      onActivity: emitActivity,
    });
  }

  private getEffectivePolicy(): WorkerPolicyFile {
    const extraRoots = this.workspaceOps?.getActiveWorktreeRoots() ?? [];
    if (extraRoots.length === 0) {
      return this.policy;
    }
    return {
      ...this.policy,
      allowedRoots: Array.from(new Set([...this.policy.allowedRoots, ...extraRoots])),
    };
  }

  getIdentity(): WorkerIdentity {
    return { ...this.identity };
  }

  getPolicy(): WorkerPolicyFile {
    const effective = this.getEffectivePolicy();
    return { ...effective, allowedRoots: [...effective.allowedRoots] };
  }

  getMcpBridge(): McpBridge {
    return this.mcpBridge;
  }

  getActivityLog(): ActivityLog {
    return this.activityLog;
  }

  getSnapshots(): ShadowSnapshotManager {
    return this.snapshots;
  }

  getWorkspaceOps(): WorkspaceOpsManager {
    return this.workspaceOps;
  }

  isRevoked(): boolean {
    return this.revoked;
  }

  isPausedAll(): boolean {
    return this.pausedAll;
  }

  /**
   * Updates the target Hub URL override used by subsequent `connect()` calls.
   */
  setHubUrl(hubUrl: string | undefined): void {
    this.hubUrlOverride = hubUrl;
  }

  /**
   * Immediately updates the local pause-all state and kills all running child
   * processes (`pi-env`, NOCA, ACP) when pausing.
   */
  setPausedAll(paused: boolean): number {
    this.pausedAll = paused;
    let killedCount = 0;
    if (paused) {
      killedCount = this.killAllChildren();
    }
    this.activityLog.append({
      agent: 'worker',
      kind: 'policy',
      details: `pause_all paused=${paused}`,
      result: `killed=${killedCount}`,
      durationMs: 0,
      allowed: true,
    });
    return killedCount;
  }

  reloadPolicy(): WorkerPolicyFile {
    this.policy = loadOrCreatePolicy(this.stateDir, this.rootPath);
    return this.getPolicy();
  }

  async sendPolicyUpdate(): Promise<void> {
    this.reloadPolicy();
    const mcpServers = await this.mcpBridge.probeServers();
    this.sendMessage({
      type: 'policy_update',
      localPolicy: toPolicySummary(this.getEffectivePolicy()),
      acpAgents: detectLocalAcpAgents(this.stateDir),
      mcpServers,
    });
  }

  /**
   * Pairs this worker with a Hub using a one-time 6-digit pairing code and pins the Hub's Ed25519 key.
   */
  async pair(options: PairWorkerOptions): Promise<PairWorkerResult> {
    const canonicalRoot = canonicalizePath(options.rootPath);
    this.rootPath = canonicalRoot;
    this.kind = options.kind ?? this.kind;
    this.workerName = options.workerName ?? this.workerName;
    this.hubUrlOverride = options.hubUrl;

    if (!this.policy.allowedRoots.includes(canonicalRoot)) {
      this.policy.allowedRoots.push(canonicalRoot);
      savePolicy(this.stateDir, this.policy);
    }

    const wsUrl = toWorkerWsUrl(options.hubUrl);
    const mcpServers = await this.mcpBridge.probeServers();
    const acpAgents = detectLocalAcpAgents(this.stateDir);

    return new Promise<PairWorkerResult>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      let settled = false;
      let pendingInfo:
        | { workerId: string; hubPublicKeyPem: string; hubFingerprint: string; workerFingerprint: string }
        | undefined;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // Ignore
        }
        reject(err);
      };

      ws.once('error', (err) => fail(err instanceof Error ? err : new Error(String(err))));

      ws.once('open', () => {
        const hello: WorkerToHubMessage = {
          type: 'pair_hello',
          code: options.code,
          workerName: this.workerName,
          kind: this.kind,
          platform: process.platform,
          rootPath: this.rootPath,
          publicKeyPem: this.identity.publicKeyPem,
          localPolicy: toPolicySummary(this.policy),
          acpAgents,
          mcpServers,
        };
        ws.send(JSON.stringify(hello));
      });

      ws.on('message', (raw) => {
        let msg: HubToWorkerMessage;
        try {
          msg = JSON.parse(raw.toString('utf8')) as HubToWorkerMessage;
        } catch {
          return;
        }

        if (msg.type === 'pair_pending') {
          pendingInfo = {
            workerId: msg.workerId,
            hubPublicKeyPem: msg.hubPublicKeyPem,
            hubFingerprint: msg.hubFingerprint,
            workerFingerprint: msg.workerFingerprint,
          };
          this.logger(
            `Pairing pending — Worker fingerprint: ${msg.workerFingerprint} | Hub fingerprint: ${msg.hubFingerprint}`,
          );
          options.onPending?.({
            workerId: msg.workerId,
            workerFingerprint: msg.workerFingerprint,
            hubFingerprint: msg.hubFingerprint,
          });
          return;
        }

        if (msg.type === 'pair_rejected') {
          fail(new Error(`Pairing rejected: ${msg.reason}`));
          return;
        }

        if (msg.type === 'pair_confirmed') {
          if (pendingInfo && pendingInfo.hubPublicKeyPem !== msg.hubPublicKeyPem) {
            fail(new Error('Hub public key changed between pair_pending and pair_confirmed'));
            return;
          }
          const computedHubFp = computeKeyFingerprint(msg.hubPublicKeyPem);
          if (computedHubFp !== msg.hubFingerprint) {
            fail(new Error('Hub fingerprint mismatch during pairing'));
            return;
          }

          this.identity = {
            ...this.identity,
            workerId: msg.workerId,
            hubUrl: options.hubUrl,
            hubPublicKeyPem: msg.hubPublicKeyPem,
            hubFingerprint: msg.hubFingerprint,
          };
          saveWorkerIdentity(this.stateDir, this.identity);
          this.revoked = false;

          settled = true;
          try {
            ws.close(1000, 'paired');
          } catch {
            // Ignore
          }
          resolve({
            workerId: msg.workerId,
            workerFingerprint: this.identity.fingerprint,
            hubFingerprint: msg.hubFingerprint,
            hubPublicKeyPem: msg.hubPublicKeyPem,
          });
        }
      });

      ws.once('close', (code, reasonBuf) => {
        if (!settled) {
          const reason = reasonBuf.toString('utf8') || `code ${code}`;
          fail(new Error(`Pairing WebSocket closed before confirmation (${reason})`));
        }
      });
    });
  }

  /**
   * Starts the outbound WSS connection loop with Ed25519 challenge auth and
   * exponential backoff (capped at 30s with ±20% jitter).
   */
  connect(): Promise<void> {
    if (this.connectLoopPromise) {
      return this.connectLoopPromise;
    }
    if (!this.identity.workerId || !this.identity.hubPublicKeyPem) {
      return Promise.reject(new Error('Worker is not paired yet (missing workerId or pinned Hub key)'));
    }
    const targetHubUrl = this.hubUrlOverride ?? this.identity.hubUrl;
    if (!targetHubUrl) {
      return Promise.reject(new Error('Missing hubUrl for worker connection'));
    }

    this.revoked = false;
    const stopController = new AbortController();
    this.stopController = stopController;

    const loopPromise = this.runConnectLoop(targetHubUrl, stopController.signal).finally(() => {
      if (this.connectLoopPromise === loopPromise) {
        this.connectLoopPromise = null;
      }
      if (this.stopController === stopController) {
        this.stopController = null;
      }
    });
    this.connectLoopPromise = loopPromise;
    return loopPromise;
  }

  /**
   * Immediately stops the worker, aborts any pending reconnect timers, kills all child
   * processes (`pi-env`, NOCA, ACP), and closes the WebSocket.
   */
  async stop(): Promise<void> {
    this.stopController?.abort();
    this.killAllChildren();
    if (this.ws) {
      try {
        this.ws.close(1000, 'worker stopped');
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    const pendingLoop = this.connectLoopPromise;
    this.connectLoopPromise = null;
    this.stopController = null;
    if (pendingLoop) {
      await pendingLoop.catch(() => {});
    }
  }

  private async runConnectLoop(hubUrl: string, signal: AbortSignal): Promise<void> {
    let attempt = 0;

    while (!signal.aborted && !this.revoked) {
      const outcome = await this.connectOnce(hubUrl, signal);
      if (signal.aborted || this.revoked || outcome.fatal) {
        break;
      }
      if (outcome.wasAuthenticated) {
        attempt = 0;
      }
      const delayMs = computeJitteredBackoffMs(attempt);
      attempt += 1;
      this.logger(`Disconnected (${outcome.reason}); reconnecting in ${delayMs}ms`);
      const shouldContinue = await sleepWithAbort(delayMs, signal);
      if (!shouldContinue) {
        break;
      }
    }
  }

  private async connectOnce(
    hubUrl: string,
    signal: AbortSignal,
  ): Promise<{ wasAuthenticated: boolean; fatal: boolean; reason: string }> {
    if (signal.aborted || this.revoked) {
      return { wasAuthenticated: false, fatal: true, reason: 'stopped' };
    }

    const wsUrl = toWorkerWsUrl(hubUrl);
    const mcpServers = await this.mcpBridge.probeServers();
    const acpAgents = detectLocalAcpAgents(this.stateDir);

    return new Promise((resolve) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      let authenticated = false;
      let fatal = false;
      let settled = false;

      const finish = (reason: string) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        if (this.ws === ws) {
          this.ws = null;
        }
        if (authenticated) {
          this.onDisconnected?.(reason);
        }
        resolve({ wasAuthenticated: authenticated, fatal, reason });
      };

      const onAbort = () => {
        try {
          ws.close(1000, 'stopped');
        } catch {
          // Ignore
        }
        finish('aborted');
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }

      ws.once('open', () => {
        if (signal.aborted || this.revoked) {
          ws.close();
          return;
        }
        const hello: WorkerToHubMessage = {
          type: 'auth_hello',
          workerId: this.identity.workerId ?? '',
          publicKeyPem: this.identity.publicKeyPem,
          workerName: this.workerName,
          platform: process.platform,
          rootPath: this.rootPath,
          localPolicy: toPolicySummary(this.getEffectivePolicy()),
          acpAgents,
          mcpServers,
        };
        ws.send(JSON.stringify(hello));
      });

      ws.on('message', (raw) => {
        let msg: HubToWorkerMessage;
        try {
          msg = JSON.parse(raw.toString('utf8')) as HubToWorkerMessage;
        } catch {
          return;
        }

        if (msg.type === 'auth_challenge') {
          const pinnedKey = this.identity.hubPublicKeyPem;
          if (!pinnedKey || msg.hubPublicKeyPem !== pinnedKey) {
            fatal = true;
            this.logger('SECURITY ERROR: Hub public key mismatch; refusing to sign auth challenge');
            this.activityLog.append({
              agent: 'worker-auth',
              kind: 'policy',
              details: 'Hub public key verification',
              result: 'Hub public key mismatch — fail-closed',
              durationMs: 0,
              allowed: false,
            });
            ws.close(4002, 'Hub key mismatch');
            return;
          }

          const signatureBase64 = signChallenge(this.identity.privateKeyPem, msg.nonce);
          this.sendMessage({
            type: 'auth_response',
            workerId: this.identity.workerId ?? '',
            nonce: msg.nonce,
            signatureBase64,
          });
          return;
        }

        if (msg.type === 'auth_ok') {
          authenticated = true;
          this.pausedAll = msg.pausedAll;
          if (msg.pausedAll) {
            this.killAllChildren();
          }
          this.onConnected?.({ workerId: msg.workerId, pausedAll: msg.pausedAll });
          return;
        }

        if (msg.type === 'auth_error') {
          if (msg.code === 4003) {
            fatal = true;
            this.revoked = true;
            this.killAllChildren();
            this.onRevoked?.(msg.reason);
          }
          ws.close(msg.code, msg.reason);
          return;
        }

        if (!authenticated) {
          return;
        }

        void this.handleHubMessage(msg);
      });

      ws.once('error', (err) => {
        finish(err instanceof Error ? err.message : String(err));
      });

      ws.once('close', (code, reasonBuf) => {
        const text = reasonBuf.toString('utf8');
        if (code === 4003) {
          fatal = true;
          this.revoked = true;
          this.killAllChildren();
          this.onRevoked?.(text || 'Worker revoked');
        }
        finish(text ? `${code}: ${text}` : `code ${code}`);
      });
    });
  }

  private async handleHubMessage(msg: HubToWorkerMessage): Promise<void> {
    switch (msg.type) {
      case 'ping': {
        this.sendMessage({ type: 'pong', pingId: msg.pingId, ts: msg.ts });
        return;
      }

      case 'pienv_open': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'pienv_closed',
            sessionId: msg.sessionId,
            reason: 'Worker is paused or revoked',
          });
          return;
        }
        this.piEnvBridge.openSession(msg.sessionId, msg.token);
        return;
      }

      case 'pienv_frame': {
        const data = Buffer.from(msg.dataBase64, 'base64');
        this.piEnvBridge.handleIncomingFrameData(msg.sessionId, data);
        return;
      }

      case 'pienv_close': {
        this.piEnvBridge.closeSession(msg.sessionId, msg.reason ?? 'Closed by Hub');
        return;
      }

      case 'reconcile_op': {
        const opStatus = this.activityLog.getOpStatus(msg.opId);
        const reply: WorkerToHubMessage = {
          type: 'reconcile_result',
          requestId: msg.requestId,
          opId: msg.opId,
          status: opStatus.status,
          replayed: false,
        };
        if (opStatus.result !== undefined) {
          reply.result = opStatus.result;
        }
        this.sendMessage(reply);
        return;
      }

      case 'noca_observe': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'noca_observe_result',
            requestId: msg.requestId,
            ok: false,
            code: 'POLICY_DENIED',
            error: 'Worker is paused or revoked',
          });
          return;
        }
        const res =
          msg.lane === 'browser'
            ? await this.nocaBrowser.observe(msg.url)
            : await this.nocaDesktop.observe();
        if (res.ok) {
          this.sendMessage({
            type: 'noca_observe_result',
            requestId: msg.requestId,
            ok: true,
            code: 'OK',
            observation: res.observation,
          });
        } else {
          this.sendMessage({
            type: 'noca_observe_result',
            requestId: msg.requestId,
            ok: false,
            code: res.code,
            error: res.error,
          });
        }
        return;
      }

      case 'noca_action': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'noca_action_result',
            requestId: msg.requestId,
            result: {
              ok: false,
              code: 'POLICY_DENIED',
              stateId: '',
              detail: 'Worker is paused or revoked',
              durationMs: 0,
            },
          });
          return;
        }

        const opId = msg.action.opId;
        if (opId && !this.activityLog.startOp(opId)) {
          const existing = this.activityLog.getOpStatus(opId);
          this.sendMessage({
            type: 'noca_action_result',
            requestId: msg.requestId,
            result: {
              ok: existing.status === 'completed',
              code: existing.status === 'completed' ? 'OK' : 'CONTROLLER_ERROR',
              stateId:
                msg.action.lane === 'browser'
                  ? (this.nocaBrowser.stateId ?? '')
                  : (this.nocaDesktop.stateId ?? ''),
              detail: `Reconciled existing op (${existing.status}) without replay`,
              durationMs: 0,
            },
          });
          return;
        }

        const result: NocaActionResult =
          msg.action.lane === 'browser'
            ? await this.nocaBrowser.executeAction(msg.action)
            : await this.nocaDesktop.executeAction(msg.action);

        if (opId) {
          if (result.ok) {
            this.activityLog.completeOp(opId, result.detail);
          } else {
            this.activityLog.failOp(opId, result.detail);
          }
        }

        this.sendMessage({
          type: 'noca_action_result',
          requestId: msg.requestId,
          result,
        });
        return;
      }

      case 'acp_spawn': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'acp_closed',
            acpSessionId: msg.acpSessionId,
            reason: 'Worker is paused or revoked',
          });
          return;
        }
        this.acpRunner.spawnSession(msg.acpSessionId, msg.agentId, msg.cwd, msg.profile);
        return;
      }

      case 'acp_rpc': {
        this.acpRunner.sendRpc(msg.acpSessionId, msg.jsonRpc);
        return;
      }

      case 'acp_kill': {
        this.acpRunner.killSession(msg.acpSessionId, msg.reason ?? 'Killed by Hub');
        return;
      }

      case 'acp_install': {
        if (this.isBlockedByPauseOrRevoke('acp-runner', `acp_install ${msg.agentId}`)) {
          this.sendMessage({
            type: 'acp_install_result',
            requestId: msg.requestId,
            result: {
              ok: false,
              agentId: msg.agentId,
              error: 'Worker is paused or revoked',
            },
          });
          return;
        }

        const effectivePolicy = this.getEffectivePolicy();
        if (!isAcpBinaryAllowed(msg.agentId, effectivePolicy)) {
          const reason = `ACP agent '${msg.agentId}' is not permitted by worker policy allowedAcpBinaries`;
          this.recordWorkerActivity('policy', `acp_install ${msg.agentId}`, reason, false);
          this.sendMessage({
            type: 'acp_install_result',
            requestId: msg.requestId,
            result: { ok: false, agentId: msg.agentId, error: reason },
          });
          return;
        }
        if (!effectivePolicy.allowShell) {
          const reason = 'ACP install is disabled by worker policy (allowShell: false)';
          this.recordWorkerActivity('policy', `acp_install ${msg.agentId}`, reason, false);
          this.sendMessage({
            type: 'acp_install_result',
            requestId: msg.requestId,
            result: { ok: false, agentId: msg.agentId, error: reason },
          });
          return;
        }

        const startedAt = Date.now();
        const result = await installAcpAgent(msg.agentId, { stateDir: this.stateDir });
        this.recordWorkerActivity(
          'acp',
          `acp_install ${msg.agentId}`,
          result.ok ? `installed ${result.installedPath ?? ''}`.trim() : (result.error ?? 'failed'),
          result.ok,
          Date.now() - startedAt,
        );
        const acpAgents = detectLocalAcpAgents(this.stateDir);
        this.sendMessage({
          type: 'acp_install_result',
          requestId: msg.requestId,
          result,
          acpAgents,
        });
        if (result.ok) {
          void this.sendPolicyUpdate();
        }
        return;
      }

      case 'acp_login': {
        const targetProfile = msg.profile ?? 'default';
        if (this.isBlockedByPauseOrRevoke('acp-runner', `acp_login ${msg.agentId}`)) {
          this.sendMessage({
            type: 'acp_login_result',
            requestId: msg.requestId,
            result: {
              ok: false,
              agentId: msg.agentId,
              profile: targetProfile,
              status: 'failed',
              error: 'Worker is paused or revoked',
            },
          });
          return;
        }

        const effectivePolicy = this.getEffectivePolicy();
        if (!isAcpBinaryAllowed(msg.agentId, effectivePolicy)) {
          const reason = `ACP agent '${msg.agentId}' is not permitted by worker policy allowedAcpBinaries`;
          this.recordWorkerActivity('policy', `acp_login ${msg.agentId}`, reason, false);
          this.sendMessage({
            type: 'acp_login_result',
            requestId: msg.requestId,
            result: {
              ok: false,
              agentId: msg.agentId,
              profile: targetProfile,
              status: 'failed',
              error: reason,
            },
          });
          return;
        }

        const startedAt = Date.now();
        const result = await this.acpRunner.startLogin(msg.agentId, msg.profile);
        this.recordWorkerActivity(
          'acp',
          `acp_login ${msg.agentId} profile=${result.profile}`,
          result.ok ? result.status : (result.error ?? 'failed'),
          result.ok,
          Date.now() - startedAt,
        );
        this.sendMessage({
          type: 'acp_login_result',
          requestId: msg.requestId,
          result,
          acpAgents: detectLocalAcpAgents(this.stateDir),
        });
        return;
      }

      case 'acp_profile_set': {
        if (
          this.isBlockedByPauseOrRevoke(
            'acp-runner',
            `acp_profile_set ${msg.agentId} ${msg.profile}`,
          )
        ) {
          this.sendMessage({
            type: 'acp_profile_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }

        const effectivePolicy = this.getEffectivePolicy();
        if (!isAcpBinaryAllowed(msg.agentId, effectivePolicy)) {
          const reason = `ACP agent '${msg.agentId}' is not permitted by worker policy allowedAcpBinaries`;
          this.recordWorkerActivity(
            'policy',
            `acp_profile_set ${msg.agentId} ${msg.profile}`,
            reason,
            false,
          );
          this.sendMessage({
            type: 'acp_profile_result',
            requestId: msg.requestId,
            ok: false,
            error: reason,
          });
          return;
        }

        try {
          const acpAgents = setAcpProfile(
            this.stateDir,
            msg.agentId,
            msg.profile,
            msg.create ?? false,
          );
          this.recordWorkerActivity(
            'acp',
            `acp_profile_set ${msg.agentId} profile=${msg.profile} create=${Boolean(msg.create)}`,
            'updated',
            true,
          );
          this.sendMessage({
            type: 'acp_profile_result',
            requestId: msg.requestId,
            ok: true,
            acpAgents,
          });
          void this.sendPolicyUpdate();
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          this.recordWorkerActivity(
            'acp',
            `acp_profile_set ${msg.agentId} profile=${msg.profile}`,
            error,
            false,
          );
          this.sendMessage({
            type: 'acp_profile_result',
            requestId: msg.requestId,
            ok: false,
            error,
          });
        }
        return;
      }

      case 'mcp_list_tools': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'mcp_tools_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        const res = await this.mcpBridge.listTools(msg.serverId);
        const reply: WorkerToHubMessage = {
          type: 'mcp_tools_result',
          requestId: msg.requestId,
          ok: res.ok,
        };
        if (res.tools !== undefined) reply.tools = res.tools;
        if (res.error !== undefined) reply.error = res.error;
        this.sendMessage(reply);
        return;
      }

      case 'mcp_call_tool': {
        if (this.pausedAll || this.revoked) {
          this.sendMessage({
            type: 'mcp_call_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }

        if (msg.opId && !this.activityLog.startOp(msg.opId)) {
          const existing = this.activityLog.getOpStatus(msg.opId);
          this.sendMessage({
            type: 'mcp_call_result',
            requestId: msg.requestId,
            ok: existing.status === 'completed',
            output: existing.result,
            isError: existing.status !== 'completed',
          });
          return;
        }

        const res = await this.mcpBridge.callTool(
          msg.serverId,
          msg.toolName,
          msg.args,
          msg.opId,
        );
        if (msg.opId) {
          if (res.ok && !res.isError) {
            this.activityLog.completeOp(msg.opId, JSON.stringify(res.output ?? 'ok'));
          } else {
            this.activityLog.failOp(msg.opId, res.error ?? 'tool error');
          }
        }
        const reply: WorkerToHubMessage = {
          type: 'mcp_call_result',
          requestId: msg.requestId,
          ok: res.ok,
        };
        if (res.output !== undefined) reply.output = res.output;
        if (res.isError !== undefined) reply.isError = res.isError;
        if (res.error !== undefined) reply.error = res.error;
        this.sendMessage(reply);
        return;
      }

      case 'pause_all': {
        const killedCount = this.setPausedAll(msg.paused);
        this.onPauseAllChanged?.(msg.paused);
        this.sendMessage({
          type: 'pause_ack',
          requestId: msg.requestId,
          killedCount,
        });
        return;
      }

      case 'revoke': {
        this.revoked = true;
        this.pausedAll = true;
        const killed = this.killAllChildren();
        this.activityLog.append({
          agent: 'worker',
          kind: 'policy',
          details: 'Worker revoked by Hub',
          result: `${msg.reason} (killed=${killed})`,
          durationMs: 0,
          allowed: true,
        });
        const clearedIdentity: WorkerIdentity = {
          publicKeyPem: this.identity.publicKeyPem,
          privateKeyPem: this.identity.privateKeyPem,
          fingerprint: this.identity.fingerprint,
        };
        this.identity = clearedIdentity;
        saveWorkerIdentity(this.stateDir, clearedIdentity);
        this.stopController?.abort();
        this.onRevoked?.(msg.reason);
        this.ws?.close(4003, 'Worker revoked');
        return;
      }

      case 'snapshot_take': {
        if (this.isBlockedByPauseOrRevoke('snapshot', 'snapshot_take')) {
          this.sendMessage({
            type: 'snapshot_take_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const snapshot = await this.snapshots.takeSnapshot(
            msg.workspacePath ?? this.rootPath,
            {
              label: msg.label,
              threadId: msg.threadId ?? null,
              turnNumber: msg.turnNumber ?? null,
              eventSeq: msg.eventSeq ?? null,
            },
          );
          this.sendMessage({
            type: 'snapshot_take_result',
            requestId: msg.requestId,
            ok: true,
            snapshot,
          });
        } catch (err) {
          this.sendMessage({
            type: 'snapshot_take_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'snapshot_list': {
        if (this.isBlockedByPauseOrRevoke('snapshot', 'snapshot_list')) {
          this.sendMessage({
            type: 'snapshot_list_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const snapshots = await this.snapshots.listSnapshots(
            msg.workspacePath ?? this.rootPath,
            msg.limit,
          );
          this.sendMessage({
            type: 'snapshot_list_result',
            requestId: msg.requestId,
            ok: true,
            snapshots,
          });
        } catch (err) {
          this.sendMessage({
            type: 'snapshot_list_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'snapshot_restore': {
        if (this.isBlockedByPauseOrRevoke('snapshot', 'snapshot_restore')) {
          this.sendMessage({
            type: 'snapshot_restore_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.snapshots.restoreSnapshot(
            msg.workspacePath ?? this.rootPath,
            msg.sha,
            msg.threadId ?? null,
          );
          this.sendMessage({
            type: 'snapshot_restore_result',
            requestId: msg.requestId,
            ok: true,
            undoSnapshot: res.undoSnapshot,
            restoredSha: res.restoredSha,
          });
        } catch (err) {
          this.sendMessage({
            type: 'snapshot_restore_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'changes_diff': {
        if (this.isBlockedByPauseOrRevoke('changes', 'changes_diff')) {
          this.sendMessage({
            type: 'changes_diff_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const diff = await this.snapshots.getWorkspaceDiff(
            msg.workspacePath ?? this.rootPath,
            msg.baseSha,
          );
          this.sendMessage({
            type: 'changes_diff_result',
            requestId: msg.requestId,
            ok: true,
            diff,
          });
        } catch (err) {
          this.sendMessage({
            type: 'changes_diff_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'changes_revert_file': {
        if (this.isBlockedByPauseOrRevoke('changes', 'changes_revert_file')) {
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.snapshots.revertFile(
            msg.workspacePath ?? this.rootPath,
            msg.filePath,
            msg.threadId ?? null,
          );
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: true,
            undoSnapshot: res.undoSnapshot,
          });
        } catch (err) {
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'changes_revert_hunk': {
        if (this.isBlockedByPauseOrRevoke('changes', 'changes_revert_hunk')) {
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.snapshots.revertHunk(
            msg.workspacePath ?? this.rootPath,
            msg.filePath,
            msg.patch,
            msg.threadId ?? null,
          );
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: true,
            undoSnapshot: res.undoSnapshot,
          });
        } catch (err) {
          this.sendMessage({
            type: 'changes_revert_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'changes_run_checks': {
        if (this.isBlockedByPauseOrRevoke('changes', 'changes_run_checks')) {
          this.sendMessage({
            type: 'changes_checks_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const check = await this.snapshots.runChecks(
            msg.workspacePath ?? this.rootPath,
            msg.command,
          );
          this.sendMessage({
            type: 'changes_checks_result',
            requestId: msg.requestId,
            ok: true,
            check,
          });
        } catch (err) {
          this.sendMessage({
            type: 'changes_checks_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'changes_commit': {
        if (this.isBlockedByPauseOrRevoke('changes', 'changes_commit')) {
          this.sendMessage({
            type: 'changes_commit_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.snapshots.commitChanges(
            msg.workspacePath ?? this.rootPath,
            msg.message,
            msg.files,
            msg.threadId ?? null,
          );
          this.sendMessage({
            type: 'changes_commit_result',
            requestId: msg.requestId,
            ok: true,
            sha: res.sha,
            summary: res.summary,
            snapshot: res.snapshot,
          });
        } catch (err) {
          this.sendMessage({
            type: 'changes_commit_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'git_bundle_export': {
        if (this.isBlockedByPauseOrRevoke('workspace', 'git_bundle_export')) {
          this.sendMessage({
            type: 'git_bundle_export_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const bundle = await this.workspaceOps.exportGitBundle(
            msg.workspacePath ?? this.rootPath,
          );
          this.sendMessage({
            type: 'git_bundle_export_result',
            requestId: msg.requestId,
            ok: true,
            bundle,
          });
        } catch (err) {
          this.sendMessage({
            type: 'git_bundle_export_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'git_bundle_import': {
        if (this.isBlockedByPauseOrRevoke('workspace', 'git_bundle_import')) {
          this.sendMessage({
            type: 'git_bundle_import_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.workspaceOps.importGitBundle(
            msg.workspacePath ?? this.rootPath,
            msg.baseSha,
            msg.bundleBase64,
          );
          this.sendMessage({
            type: 'git_bundle_import_result',
            requestId: msg.requestId,
            ok: true,
            appliedFilesCount: res.appliedFilesCount,
          });
        } catch (err) {
          this.sendMessage({
            type: 'git_bundle_import_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'worktree_create': {
        if (this.isBlockedByPauseOrRevoke('workspace', 'worktree_create')) {
          this.sendMessage({
            type: 'worktree_create_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const worktree = await this.workspaceOps.createWorktree(
            msg.workspacePath ?? this.rootPath,
            msg.worktreeId,
            msg.branch,
          );
          this.sendMessage({
            type: 'worktree_create_result',
            requestId: msg.requestId,
            ok: true,
            worktree,
          });
        } catch (err) {
          this.sendMessage({
            type: 'worktree_create_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'worktree_list': {
        if (this.isBlockedByPauseOrRevoke('workspace', 'worktree_list')) {
          this.sendMessage({
            type: 'worktree_list_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const worktrees = await this.workspaceOps.listWorktrees(
            msg.workspacePath ?? this.rootPath,
          );
          this.sendMessage({
            type: 'worktree_list_result',
            requestId: msg.requestId,
            ok: true,
            worktrees,
          });
        } catch (err) {
          this.sendMessage({
            type: 'worktree_list_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'worktree_remove': {
        if (this.isBlockedByPauseOrRevoke('workspace', 'worktree_remove')) {
          this.sendMessage({
            type: 'worktree_remove_result',
            requestId: msg.requestId,
            ok: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          await this.workspaceOps.removeWorktree(
            msg.workspacePath ?? this.rootPath,
            msg.worktreeId,
          );
          this.sendMessage({
            type: 'worktree_remove_result',
            requestId: msg.requestId,
            ok: true,
          });
        } catch (err) {
          this.sendMessage({
            type: 'worktree_remove_result',
            requestId: msg.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case 'hook_run': {
        if (this.isBlockedByPauseOrRevoke('hooks', 'hook_run')) {
          this.sendMessage({
            type: 'hook_run_result',
            requestId: msg.requestId,
            ok: false,
            ran: false,
            error: 'Worker is paused or revoked',
          });
          return;
        }
        try {
          const res = await this.workspaceOps.runWorkspaceHook(
            msg.workspacePath ?? this.rootPath,
            msg.hook,
            msg.changedPath,
          );
          const reply: WorkerToHubMessage = {
            type: 'hook_run_result',
            requestId: msg.requestId,
            ok: true,
            ran: res.ran,
          };
          if (res.ran) {
            reply.result = res.result;
          }
          this.sendMessage(reply);
        } catch (err) {
          this.sendMessage({
            type: 'hook_run_result',
            requestId: msg.requestId,
            ok: false,
            ran: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
    }
  }

  private recordWorkerActivity(
    kind: WorkerLocalActivityEntry['kind'],
    details: string,
    result: string,
    allowed: boolean,
    durationMs: number | null = 0,
  ): void {
    const entry = this.activityLog.append({
      agent: 'acp-runner',
      kind,
      details,
      result,
      durationMs,
      allowed,
    });
    this.sendMessage({ type: 'activity', entry });
  }

  private isBlockedByPauseOrRevoke(agent: string, action: string): boolean {
    if (!this.pausedAll && !this.revoked) {
      return false;
    }
    const entry = this.activityLog.append({
      agent,
      kind: 'policy',
      details: action,
      result: 'Denied: worker is paused or revoked',
      durationMs: 0,
      allowed: false,
    });
    this.sendMessage({ type: 'activity', entry });
    return true;
  }

  private killAllChildren(): number {
    return (
      this.piEnvBridge.killAll() +
      this.nocaBrowser.stop() +
      this.nocaDesktop.stop() +
      this.acpRunner.killAll()
    );
  }

  private sendMessage(message: WorkerToHubMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.ws.send(JSON.stringify(message));
  }
}
