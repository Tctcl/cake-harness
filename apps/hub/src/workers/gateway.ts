import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import type {
  AcpAgentId,
  AgentMode,
  BridgedMcpServerSummary,
  BridgedMcpTool,
  CheckRunResult,
  DetectedAcpAgent,
  GitBundleExportResult,
  HookExecutionResult,
  NocaActionRequest,
  NocaActionResult,
  NocaObservation,
  PermissionMode,
  ShadowSnapshotRecord,
  WorkerActivityEntry,
  WorkerCapabilityKey,
  WorkerHubPermissions,
  WorkerLocalPolicySummary,
  WorkerPairingSession,
  WorkerRecord,
  WorkspaceDiffResult,
  WorkspaceWorktreeRecord,
} from '@cake/shared';
import type { HubToWorkerMessage, WorkerToHubMessage } from '@cake/shared';
import {
  Connection as PiEnvConnection,
  RemoteError as PiEnvRemoteError,
  RemoteExecutionEnv,
  type Transport as PiEnvTransport,
  type TransportEvents as PiEnvTransportEvents,
} from '@earendil-works/pi-env';
import WebSocket, { WebSocketServer } from 'ws';
import { StoreConflictError, StoreNotFoundError, type HubStore, type StoredWorkerPairing } from '../db/store.js';
import type { EventStreamHub } from '../events/stream.js';
import { evaluateToolCall, type GrantAxis } from '../security/permissions.js';

const PAIRING_TTL_MS = 5 * 60_000;
const WS_PING_INTERVAL_MS = 10_000;
const MAX_MISSED_PONGS = 3;
const RPC_TIMEOUT_MS = 20_000;
const CHECKS_RPC_TIMEOUT_MS = 120_000;
const ACP_INSTALL_RPC_TIMEOUT_MS = 180_000;
const ACP_LOGIN_RPC_TIMEOUT_MS = 30_000;
const ACP_PROFILE_RPC_TIMEOUT_MS = 10_000;
const PAUSE_ACK_TIMEOUT_MS = 2_000;
const PIENV_OPEN_TIMEOUT_MS = 10_000;

export const DEFAULT_WORKER_PERMISSIONS: WorkerHubPermissions = {
  read: 'allow',
  write: 'ask',
  shell: 'ask',
  browser: 'off',
  desktop: 'off',
  network: 'off',
  mcp: 'ask',
};

export class WorkerPolicyError extends Error {
  readonly statusCode = 403;
  readonly code: 'POLICY_DENIED' | 'APPROVAL_REQUIRED';
  readonly decision: 'ask' | 'deny';
  readonly callHash?: string;

  constructor(
    message: string,
    options: {
      readonly decision: 'ask' | 'deny';
      readonly callHash?: string | undefined;
    },
  ) {
    super(message);
    this.name = 'WorkerPolicyError';
    this.decision = options.decision;
    this.code = options.decision === 'ask' ? 'APPROVAL_REQUIRED' : 'POLICY_DENIED';
    if (options.callHash !== undefined) {
      this.callHash = options.callHash;
    }
  }
}

export class WorkerOfflineError extends Error {
  readonly statusCode = 409;
  readonly code = 'WORKER_OFFLINE';

  constructor(message = 'Worker is not currently connected.') {
    super(message);
    this.name = 'WorkerOfflineError';
  }
}

export class WorkerRpcError extends Error {
  readonly statusCode = 400;
  readonly code = 'WORKER_RPC_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'WorkerRpcError';
  }
}

export type AcpInstallResult = Extract<
  WorkerToHubMessage,
  { type: 'acp_install_result' }
>['result'];
export type AcpLoginChallengeResult = Extract<
  WorkerToHubMessage,
  { type: 'acp_login_result' }
>['result'];

export interface AcpSessionListener {
  onRpc(jsonRpc: unknown): void;
  onClosed(reason: string): void;
}

export interface WorkerGatewayOptions {
  readonly store: HubStore;
  readonly eventHub: EventStreamHub;
  readonly dataDir: string;
  readonly ephemeralIdentity?: boolean | undefined;
}

interface HubIdentity {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
  readonly fingerprint: string;
}

interface PendingPairingSocket {
  readonly ws: WebSocket;
  readonly pairingId: string;
  readonly workerId: string;
  readonly kind: WorkerRecord['kind'];
  readonly localPolicy: WorkerLocalPolicySummary;
  readonly acpAgents: DetectedAcpAgent[];
  readonly mcpServers: BridgedMcpServerSummary[];
}

interface PendingAuthChallenge {
  readonly workerId: string;
  readonly nonce: string;
  readonly workerName: string;
  readonly platform: string;
  readonly rootPath: string;
  readonly localPolicy: WorkerLocalPolicySummary;
  readonly acpAgents: DetectedAcpAgent[];
  readonly mcpServers: BridgedMcpServerSummary[];
}

interface PendingRpc<T> {
  readonly kind: string;
  readonly resolve: (value: T) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface PiEnvBridgeSession {
  readonly sessionId: string;
  readonly token: string;
  readonly events: PiEnvTransportEvents;
  readyResolve?: (() => void) | undefined;
  readyReject?: ((err: Error) => void) | undefined;
  readyTimer?: NodeJS.Timeout | undefined;
  ended: boolean;
}

interface LiveWorkerConnection {
  readonly workerId: string;
  readonly userId: string;
  readonly ws: WebSocket;
  worker: WorkerRecord;
  latencyMs: number | null;
  missedPongs: number;
  readonly pendingPings: Map<string, number>;
  readonly pingTimer: NodeJS.Timeout;
  readonly pendingRpcs: Map<string, PendingRpc<unknown>>;
  readonly piEnvSessions: Map<string, PiEnvBridgeSession>;
  readonly acpSessions: Map<string, AcpSessionListener>;
  replaced: boolean;
}

/**
 * Computes a human-readable Ed25519 fingerprint (`XXXX-XXXX-XXXX-XXXX`) from a SPKI PEM public key.
 */
export function computeEd25519Fingerprint(publicKeyPem: string): string {
  const keyObj = crypto.createPublicKey(publicKeyPem);
  const der = keyObj.export({ type: 'spki', format: 'der' });
  const hex = crypto.createHash('sha256').update(der).digest('hex').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function isLocalCapabilityAllowed(
  localPolicy: WorkerLocalPolicySummary,
  cap: WorkerCapabilityKey,
): boolean {
  switch (cap) {
    case 'read':
      return localPolicy.allowRead;
    case 'write':
      return localPolicy.allowWrite;
    case 'shell':
      return localPolicy.allowShell;
    case 'browser':
      return localPolicy.allowBrowser;
    case 'desktop':
      return localPolicy.allowDesktop;
    case 'network':
      return localPolicy.allowNetwork;
    case 'mcp':
      return localPolicy.allowLocalMcpBridge;
  }
}

/**
 * Clamps Hub-side permissions against worker-local `policy.json` ceilings.
 * Hub can never widen what the worker disabled locally.
 */
export function clampPermissionsToLocalPolicy(
  permissions: WorkerHubPermissions,
  localPolicy: WorkerLocalPolicySummary,
): WorkerHubPermissions {
  return {
    read: localPolicy.allowRead ? permissions.read : 'off',
    write: localPolicy.allowWrite ? permissions.write : 'off',
    shell: localPolicy.allowShell ? permissions.shell : 'off',
    browser: localPolicy.allowBrowser ? permissions.browser : 'off',
    desktop: localPolicy.allowDesktop ? permissions.desktop : 'off',
    network: localPolicy.allowNetwork ? permissions.network : 'off',
    mcp: localPolicy.allowLocalMcpBridge ? permissions.mcp : 'off',
  };
}

function validateEd25519PublicKey(publicKeyPem: string): boolean {
  try {
    const key = crypto.createPublicKey(publicKeyPem);
    return key.asymmetricKeyType === 'ed25519';
  } catch {
    return false;
  }
}

function sendJson(ws: WebSocket, msg: HubToWorkerMessage): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  ws.send(JSON.stringify(msg));
  return true;
}

async function loadOrCreateHubIdentity(
  dataDir: string,
  ephemeral: boolean,
): Promise<HubIdentity> {
  if (ephemeral) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    return {
      publicKeyPem,
      privateKeyPem,
      fingerprint: computeEd25519Fingerprint(publicKeyPem),
    };
  }

  await fs.mkdir(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, '.hub-ed25519.json');
  try {
    const raw = await fs.readFile(keyPath, 'utf8');
    const parsed = JSON.parse(raw) as { publicKeyPem?: string; privateKeyPem?: string };
    if (parsed.publicKeyPem && parsed.privateKeyPem) {
      return {
        publicKeyPem: parsed.publicKeyPem,
        privateKeyPem: parsed.privateKeyPem,
        fingerprint: computeEd25519Fingerprint(parsed.publicKeyPem),
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  await fs
    .writeFile(
      keyPath,
      JSON.stringify({ publicKeyPem, privateKeyPem }, null, 2),
      { encoding: 'utf8', mode: 0o600, flag: 'wx' },
    )
    .catch(async (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') {
        throw err;
      }
    });
  await fs.chmod(keyPath, 0o600).catch(() => undefined);

  const persisted = JSON.parse(await fs.readFile(keyPath, 'utf8')) as {
    publicKeyPem: string;
    privateKeyPem: string;
  };
  return {
    publicKeyPem: persisted.publicKeyPem,
    privateKeyPem: persisted.privateKeyPem,
    fingerprint: computeEd25519Fingerprint(persisted.publicKeyPem),
  };
}

/**
 * Sacred Zone #4: Hub-side Outbound Worker Gateway.
 * Manages Ed25519 key pinning, challenge-response reconnects, `pi-env` multiplexing,
 * NOCA & Local MCP policy-gated RPCs, ACP process relays, Pause All, and instant Revoke.
 */
export class WorkerGateway {
  readonly #store: HubStore;
  readonly #eventHub: EventStreamHub;
  readonly #identity: HubIdentity;
  readonly #liveWorkers = new Map<string, LiveWorkerConnection>();
  readonly #pendingPairings = new Map<string, PendingPairingSocket>();
  readonly #autoConfirmCloudPairings = new Map<
    string,
    {
      readonly userId: string;
      dockerContainerId?: string | null | undefined;
      dockerContainerState?: WorkerRecord['dockerContainerState'] | undefined;
    }
  >();
  readonly #pendingAuths = new WeakMap<WebSocket, PendingAuthChallenge>();
  readonly #lastChecksByThread = new Map<
    string,
    { readonly userId: string; readonly result: CheckRunResult }
  >();
  #wss: WebSocketServer | undefined;
  #attachedServer: HttpServer | undefined;
  #upgradeHandler:
    | ((request: IncomingMessage, socket: Duplex, head: Buffer) => void)
    | undefined;

  private constructor(store: HubStore, eventHub: EventStreamHub, identity: HubIdentity) {
    this.#store = store;
    this.#eventHub = eventHub;
    this.#identity = identity;
  }

  static async open(options: WorkerGatewayOptions): Promise<WorkerGateway> {
    const identity = await loadOrCreateHubIdentity(
      options.dataDir,
      options.ephemeralIdentity === true,
    );
    return new WorkerGateway(options.store, options.eventHub, identity);
  }

  get hubPublicKeyPem(): string {
    return this.#identity.publicKeyPem;
  }

  get hubFingerprint(): string {
    return this.#identity.fingerprint;
  }

  attachServer(server: HttpServer): void {
    if (this.#wss) {
      return;
    }
    const wss = new WebSocketServer({ noServer: true });
    this.#wss = wss;
    this.#attachedServer = server;

    wss.on('connection', (ws) => {
      this.#handleSocketConnection(ws);
    });

    this.#upgradeHandler = (request, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(request.url ?? '', 'http://localhost').pathname;
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== '/ws/worker') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    };

    server.on('upgrade', this.#upgradeHandler);
  }

  async close(): Promise<void> {
    if (this.#attachedServer && this.#upgradeHandler) {
      this.#attachedServer.off('upgrade', this.#upgradeHandler);
    }
    this.#attachedServer = undefined;
    this.#upgradeHandler = undefined;

    for (const pending of this.#pendingPairings.values()) {
      try {
        pending.ws.close(1001, 'Hub shutting down');
      } catch {
        // Ignore already-closed pairing sockets.
      }
    }
    this.#pendingPairings.clear();

    for (const live of [...this.#liveWorkers.values()]) {
      this.#teardownLiveConnection(live, 'Hub shutting down', false);
      try {
        live.ws.close(1001, 'Hub shutting down');
      } catch {
        // Ignore already-closed sockets.
      }
    }
    this.#liveWorkers.clear();

    if (this.#wss) {
      const wss = this.#wss;
      this.#wss = undefined;
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Pairing & Worker Management (strict userId scoped)
  // ---------------------------------------------------------------------------

  async createPairing(
    userId: string,
    options?: {
      readonly autoConfirmCloud?: boolean | undefined;
      readonly dockerContainerId?: string | null | undefined;
      readonly dockerContainerState?: WorkerRecord['dockerContainerState'] | undefined;
    },
  ): Promise<WorkerPairingSession> {
    const id = `pair_${crypto.randomUUID()}`;
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    const stored = await this.#store.createWorkerPairing(userId, { id, code, expiresAt });
    if (options?.autoConfirmCloud) {
      this.#autoConfirmCloudPairings.set(id, {
        userId,
        ...(options.dockerContainerId !== undefined
          ? { dockerContainerId: options.dockerContainerId }
          : {}),
        ...(options.dockerContainerState !== undefined
          ? { dockerContainerState: options.dockerContainerState }
          : {}),
      });
    }
    return this.#toPairingSession(stored);
  }

  /**
   * Marks a pairing session to auto-confirm when a Hub-spawned Cloud Env container
   * connects with `kind: 'docker'`, and optionally attaches container metadata.
   */
  async autoConfirmCloudPairing(
    userId: string,
    pairingId: string,
    meta?: {
      readonly dockerContainerId?: string | null | undefined;
      readonly dockerContainerState?: WorkerRecord['dockerContainerState'] | undefined;
    },
  ): Promise<void> {
    const stored = await this.#store.getWorkerPairing(userId, pairingId);
    if (!stored) {
      throw new StoreNotFoundError('Pairing session not found.');
    }

    const existing = this.#autoConfirmCloudPairings.get(pairingId);
    const merged = {
      userId,
      dockerContainerId: meta?.dockerContainerId ?? existing?.dockerContainerId,
      dockerContainerState: meta?.dockerContainerState ?? existing?.dockerContainerState,
    };
    this.#autoConfirmCloudPairings.set(pairingId, merged);

    if (stored.status === 'awaiting_confirm') {
      await this.confirmPairing(userId, pairingId, true);
      return;
    }

    if (
      stored.status === 'confirmed' &&
      stored.pendingWorker &&
      (meta?.dockerContainerId !== undefined || meta?.dockerContainerState !== undefined)
    ) {
      const updated = await this.#store.updateWorker(userId, stored.pendingWorker.workerId, {
        ...(meta.dockerContainerId !== undefined
          ? { dockerContainerId: meta.dockerContainerId }
          : {}),
        ...(meta.dockerContainerState !== undefined
          ? { dockerContainerState: meta.dockerContainerState }
          : {}),
      });
      if (updated) {
        const live = this.#liveWorkers.get(updated.id);
        if (live && live.userId === userId) {
          live.worker = updated;
        }
        await this.#eventHub.broadcastWorkersUpdated(
          userId,
          await this.listWorkers(userId, false),
        );
      }
      this.#autoConfirmCloudPairings.delete(pairingId);
    }
  }

  async getPairing(userId: string, pairingId: string): Promise<WorkerPairingSession | undefined> {
    const stored = await this.#store.getWorkerPairing(userId, pairingId);
    if (!stored) {
      return undefined;
    }
    if (
      (stored.status === 'waiting' || stored.status === 'awaiting_confirm') &&
      stored.expiresAt <= new Date().toISOString()
    ) {
      const expired = await this.#store.updateWorkerPairing(stored.id, { status: 'expired' });
      const pendingSocket = this.#pendingPairings.get(stored.id);
      if (pendingSocket) {
        this.#pendingPairings.delete(stored.id);
        sendJson(pendingSocket.ws, { type: 'pair_rejected', reason: 'Pairing code expired.' });
        pendingSocket.ws.close(4002, 'Pairing expired');
      }
      return this.#toPairingSession(expired ?? { ...stored, status: 'expired' });
    }
    return this.#toPairingSession(stored);
  }

  async confirmPairing(
    userId: string,
    pairingId: string,
    confirm: boolean,
  ): Promise<{ pairing: WorkerPairingSession; worker?: WorkerRecord }> {
    const stored = await this.#store.getWorkerPairing(userId, pairingId);
    if (!stored) {
      throw new StoreNotFoundError('Pairing session not found.');
    }

    const now = new Date().toISOString();
    if (
      (stored.status === 'waiting' || stored.status === 'awaiting_confirm') &&
      stored.expiresAt <= now
    ) {
      await this.#store.updateWorkerPairing(stored.id, { status: 'expired' });
      const pending = this.#pendingPairings.get(stored.id);
      if (pending) {
        this.#pendingPairings.delete(stored.id);
        sendJson(pending.ws, { type: 'pair_rejected', reason: 'Pairing session expired.' });
        pending.ws.close(4002, 'Pairing expired');
      }
      throw new StoreConflictError('Pairing session has expired.', 409);
    }

    if (stored.status !== 'awaiting_confirm' || !stored.pendingWorker) {
      throw new StoreConflictError(
        `Pairing session is '${stored.status}', not awaiting confirmation.`,
        409,
      );
    }

    const pendingSocket = this.#pendingPairings.get(stored.id);
    this.#pendingPairings.delete(stored.id);
    const cloudMeta = this.#autoConfirmCloudPairings.get(stored.id);
    this.#autoConfirmCloudPairings.delete(stored.id);

    if (!confirm) {
      const updated = await this.#store.updateWorkerPairing(stored.id, { status: 'rejected' });
      const session = this.#toPairingSession(updated ?? { ...stored, status: 'rejected' });
      if (pendingSocket) {
        sendJson(pendingSocket.ws, { type: 'pair_rejected', reason: 'Rejected by user.' });
        pendingSocket.ws.close(4002, 'Pairing rejected');
      }
      this.#eventHub.broadcastPairingUpdated(userId, session);
      return { pairing: session };
    }

    const pendingWorker = stored.pendingWorker;
    const localPolicy: WorkerLocalPolicySummary = pendingSocket?.localPolicy ?? {
      allowedRoots: [pendingWorker.rootPath],
      allowRead: true,
      allowWrite: false,
      allowShell: false,
      allowBrowser: false,
      allowDesktop: false,
      allowNetwork: false,
      allowLocalMcpBridge: false,
      allowedAcpBinaries: [],
    };
    const permissions = clampPermissionsToLocalPolicy(DEFAULT_WORKER_PERMISSIONS, localPolicy);
    const socketLive = pendingSocket !== undefined && pendingSocket.ws.readyState === WebSocket.OPEN;

    const worker = await this.#store.createWorker(userId, {
      id: pendingWorker.workerId,
      name: pendingWorker.name,
      kind: pendingSocket?.kind ?? 'pc',
      platform: pendingWorker.platform,
      rootPath: pendingWorker.rootPath,
      publicKeyPem: pendingWorker.publicKeyPem,
      fingerprint: pendingWorker.fingerprint,
      status: socketLive ? 'online' : 'offline',
      lastSeenAt: socketLive ? now : null,
      localPolicy,
      permissions,
      acpAgents: pendingSocket?.acpAgents ?? [],
      mcpServers: pendingSocket?.mcpServers ?? [],
      ...(cloudMeta?.dockerContainerId !== undefined
        ? { dockerContainerId: cloudMeta.dockerContainerId }
        : {}),
      ...(cloudMeta?.dockerContainerState !== undefined
        ? { dockerContainerState: cloudMeta.dockerContainerState }
        : {}),
      createdAt: now,
    });

    const updated = await this.#store.updateWorkerPairing(stored.id, { status: 'confirmed' });
    const session = this.#toPairingSession(updated ?? { ...stored, status: 'confirmed' });

    if (pendingSocket && socketLive) {
      this.#registerLiveWorker(pendingSocket.ws, worker);
      sendJson(pendingSocket.ws, {
        type: 'pair_confirmed',
        workerId: worker.id,
        hubPublicKeyPem: this.#identity.publicKeyPem,
        hubFingerprint: this.#identity.fingerprint,
      });
    }

    this.#eventHub.broadcastPairingUpdated(userId, session);
    const workersList = await this.listWorkers(userId, false);
    await this.#eventHub.broadcastWorkersUpdated(userId, workersList);

    return { pairing: session, worker: this.#enrichWorker(worker) };
  }

  async listWorkers(userId: string, includeRevoked = false): Promise<WorkerRecord[]> {
    const workers = await this.#store.listWorkers(userId, includeRevoked);
    return workers.map((w) => this.#enrichWorker(w));
  }

  async getWorker(userId: string, workerId: string): Promise<WorkerRecord | undefined> {
    const worker = await this.#store.getWorker(userId, workerId);
    return worker ? this.#enrichWorker(worker) : undefined;
  }

  countOnlineWorkers(userId: string): number {
    let count = 0;
    for (const live of this.#liveWorkers.values()) {
      if (live.userId === userId && live.ws.readyState === WebSocket.OPEN) {
        count += 1;
      }
    }
    return count;
  }

  isWorkerOnline(userId: string, workerId: string): boolean {
    const live = this.#liveWorkers.get(workerId);
    return (
      live !== undefined &&
      live.userId === userId &&
      live.ws.readyState === WebSocket.OPEN
    );
  }

  async renameWorker(userId: string, workerId: string, name: string): Promise<WorkerRecord> {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 80) {
      throw new StoreConflictError('Worker name must be between 1 and 80 characters.', 400);
    }
    const existing = await this.#store.getWorker(userId, workerId);
    if (!existing) {
      throw new StoreNotFoundError('Worker not found.');
    }
    if (existing.status === 'revoked' || existing.revokedAt !== null) {
      throw new StoreConflictError('Revoked worker cannot be renamed.', 409);
    }
    const updated = await this.#store.updateWorker(userId, workerId, { name: trimmed });
    if (!updated) {
      throw new StoreNotFoundError('Worker not found.');
    }
    const live = this.#liveWorkers.get(workerId);
    if (live && live.userId === userId) {
      live.worker = updated;
    }
    await this.#eventHub.broadcastWorkersUpdated(
      userId,
      await this.listWorkers(userId, false),
    );
    return this.#enrichWorker(updated);
  }

  async updateWorkerPermissions(
    userId: string,
    workerId: string,
    patch: { readonly [K in keyof WorkerHubPermissions]?: WorkerHubPermissions[K] | undefined },
  ): Promise<WorkerRecord> {
    const worker = await this.#store.getWorker(userId, workerId);
    if (!worker) {
      throw new StoreNotFoundError('Worker not found.');
    }
    if (worker.status === 'revoked' || worker.revokedAt !== null) {
      throw new StoreConflictError('Revoked worker permissions cannot be modified.', 409);
    }

    const capabilities = Object.keys(patch) as WorkerCapabilityKey[];
    const cleanedPatch: Partial<WorkerHubPermissions> = {};
    for (const cap of capabilities) {
      const requested = patch[cap];
      if (requested !== undefined) {
        if (requested !== 'off' && !isLocalCapabilityAllowed(worker.localPolicy, cap)) {
          throw new StoreConflictError(
            `Capability '${cap}' is locked off by the worker's local policy.json.`,
            409,
          );
        }
        cleanedPatch[cap] = requested;
      }
    }

    const merged: WorkerHubPermissions = clampPermissionsToLocalPolicy(
      {
        ...worker.permissions,
        ...cleanedPatch,
      },
      worker.localPolicy,
    );

    const updated = await this.#store.updateWorker(userId, workerId, { permissions: merged });
    if (!updated) {
      throw new StoreNotFoundError('Worker not found.');
    }

    const live = this.#liveWorkers.get(workerId);
    if (live && live.userId === userId) {
      live.worker = updated;
    }

    await this.#eventHub.broadcastWorkersUpdated(
      userId,
      await this.listWorkers(userId, false),
    );
    return this.#enrichWorker(updated);
  }

  async revokeWorker(userId: string, workerId: string): Promise<WorkerRecord> {
    const revoked = await this.#store.revokeWorker(userId, workerId);
    if (!revoked) {
      throw new StoreNotFoundError('Worker not found.');
    }

    const live = this.#liveWorkers.get(workerId);
    if (live && live.userId === userId) {
      // Immediately abort all active pi-env, ACP, and RPC calls on revoke (Spike B fix).
      this.#teardownLiveConnection(live, 'worker revoked', false);
      sendJson(live.ws, { type: 'revoke', reason: 'Worker revoked by owner.' });
      try {
        live.ws.close(4003, 'Worker revoked');
      } catch {
        // Ignore close error.
      }
    }

    await this.#eventHub.broadcastWorkersUpdated(
      userId,
      await this.listWorkers(userId, false),
    );
    return this.#enrichWorker(revoked);
  }

  // ---------------------------------------------------------------------------
  // pi-env RemoteExecutionEnv Bridge (Spike B safe)
  // ---------------------------------------------------------------------------

  async openRemoteEnv(
    userId: string,
    workerId: string,
    cwd?: string,
  ): Promise<RemoteExecutionEnv> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const targetCwd = cwd ?? live.worker.rootPath;

    const connection = new PiEnvConnection({
      transport: async (
        token: string,
        events: PiEnvTransportEvents,
        signal: AbortSignal,
      ): Promise<PiEnvTransport> => {
        const currentLive = this.#liveWorkers.get(workerId);
        if (!currentLive || currentLive.userId !== userId || currentLive.ws.readyState !== WebSocket.OPEN) {
          throw new PiEnvRemoteError({
            code: 'connection_lost',
            message: 'Worker is offline',
            lost: true,
          });
        }
        if (signal.aborted) {
          throw new PiEnvRemoteError({
            code: 'aborted',
            message: 'Connection aborted',
            lost: true,
          });
        }

        const sessionId = `penv_${crypto.randomUUID()}`;
        const session: PiEnvBridgeSession = {
          sessionId,
          token,
          events,
          ended: false,
        };

        await new Promise<void>((resolve, reject) => {
          const cleanupWait = (): void => {
            if (session.readyTimer) {
              clearTimeout(session.readyTimer);
              session.readyTimer = undefined;
            }
            signal.removeEventListener('abort', onAbort);
          };

          const onAbort = (): void => {
            cleanupWait();
            currentLive.piEnvSessions.delete(sessionId);
            sendJson(currentLive.ws, {
              type: 'pienv_close',
              sessionId,
              reason: 'aborted',
            });
            reject(
              new PiEnvRemoteError({
                code: 'aborted',
                message: 'pi-env open aborted',
                lost: true,
              }),
            );
          };

          session.readyResolve = () => {
            cleanupWait();
            resolve();
          };
          session.readyReject = (err: Error) => {
            cleanupWait();
            currentLive.piEnvSessions.delete(sessionId);
            reject(err);
          };
          session.readyTimer = setTimeout(() => {
            session.readyReject?.(
              new PiEnvRemoteError({
                code: 'connection_lost',
                message: 'Timed out waiting for worker pienv_ready',
                lost: true,
              }),
            );
          }, PIENV_OPEN_TIMEOUT_MS);
          session.readyTimer.unref();

          signal.addEventListener('abort', onAbort, { once: true });
          currentLive.piEnvSessions.set(sessionId, session);

          const sent = sendJson(currentLive.ws, {
            type: 'pienv_open',
            sessionId,
            token,
          });
          if (!sent) {
            session.readyReject(
              new PiEnvRemoteError({
                code: 'connection_lost',
                message: 'Worker WebSocket is not open',
                lost: true,
              }),
            );
          }
        });

        return {
          write(data: Uint8Array): void {
            if (session.ended) {
              return;
            }
            sendJson(currentLive.ws, {
              type: 'pienv_frame',
              sessionId,
              dataBase64: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString(
                'base64',
              ),
            });
          },
          close(): void {
            if (!session.ended) {
              session.ended = true;
              currentLive.piEnvSessions.delete(sessionId);
              sendJson(currentLive.ws, {
                type: 'pienv_close',
                sessionId,
                reason: 'closed',
              });
            }
          },
        };
      },
    });

    return new RemoteExecutionEnv({
      connection,
      id: `pi-env:${workerId}`,
      cwd: targetCwd,
    });
  }

  // ---------------------------------------------------------------------------
  // Reconcile, NOCA, Local MCP, ACP Relay, Pause All
  // ---------------------------------------------------------------------------

  async reconcileOp(
    userId: string,
    workerId: string,
    opId: string,
  ): Promise<{
    readonly opId: string;
    readonly status: 'unknown' | 'running' | 'completed' | 'failed';
    readonly result?: string;
    readonly replayed: false;
  }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    return this.#sendRpc(live, requestId, 'reconcile_op', {
      type: 'reconcile_op',
      requestId,
      opId,
    });
  }

  async nocaObserve(
    userId: string,
    workerId: string,
    lane: 'browser' | 'desktop',
    url?: string,
    options?: {
      readonly mode?: AgentMode | undefined;
      readonly permissionMode?: PermissionMode | undefined;
    },
  ): Promise<NocaObservation> {
    const live = await this.#requireLiveWorker(userId, workerId);
    this.#enforceNocaPolicy(live.worker, {
      lane,
      toolName: `noca.${lane}.observe`,
      requiredGrant: 'read',
      args: { lane, ...(url ? { url } : {}) },
      mode: options?.mode ?? 'build',
      permissionMode: options?.permissionMode ?? 'ask',
    });

    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      observation?: NocaObservation;
      error?: string;
      code?: 'OK' | 'POLICY_DENIED' | 'CONTROLLER_ERROR';
    }>(live, requestId, 'noca_observe', {
      type: 'noca_observe',
      requestId,
      lane,
      ...(url !== undefined ? { url } : {}),
    });

    if (!res.ok || !res.observation) {
      if (res.code === 'POLICY_DENIED') {
        throw new WorkerPolicyError(res.error ?? 'NOCA observe denied by worker policy.', {
          decision: 'deny',
        });
      }
      throw new Error(res.error ?? 'NOCA observe failed.');
    }
    return res.observation;
  }

  async nocaAction(
    userId: string,
    workerId: string,
    action: NocaActionRequest,
    options?: {
      readonly mode?: AgentMode | undefined;
      readonly permissionMode?: PermissionMode | undefined;
    },
  ): Promise<NocaActionResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requiredGrant: GrantAxis = action.action === 'observe' ? 'read' : 'execute';
    this.#enforceNocaPolicy(live.worker, {
      lane: action.lane,
      toolName: `noca.${action.lane}.${action.action}`,
      requiredGrant,
      args: action,
      mode: options?.mode ?? 'build',
      permissionMode: options?.permissionMode ?? 'ask',
    });

    const requestId = `req_${crypto.randomUUID()}`;
    return this.#sendRpc<NocaActionResult>(live, requestId, 'noca_action', {
      type: 'noca_action',
      requestId,
      action,
    });
  }

  async listMcpTools(
    userId: string,
    workerId: string,
    serverId?: string,
  ): Promise<BridgedMcpTool[]> {
    const live = await this.#requireLiveWorker(userId, workerId);
    if (!live.worker.localPolicy.allowLocalMcpBridge || live.worker.permissions.mcp === 'off') {
      throw new WorkerPolicyError(
        'Local MCP bridge is disabled by worker policy or Hub permissions.',
        { decision: 'deny' },
      );
    }

    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      tools?: BridgedMcpTool[];
      error?: string;
    }>(live, requestId, 'mcp_list_tools', {
      type: 'mcp_list_tools',
      requestId,
      ...(serverId !== undefined ? { serverId } : {}),
    });

    if (!res.ok) {
      throw new Error(res.error ?? 'Failed to list worker MCP tools.');
    }
    return res.tools ?? [];
  }

  async callMcpTool(
    userId: string,
    workerId: string,
    input: {
      readonly serverId: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly mode: AgentMode;
      readonly permissionMode: PermissionMode;
      readonly opId?: string | undefined;
    },
  ): Promise<{ readonly output: unknown; readonly isError: boolean }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const worker = live.worker;

    if (!worker.localPolicy.allowLocalMcpBridge || worker.permissions.mcp === 'off') {
      throw new WorkerPolicyError(
        'Local MCP bridge is disabled by worker policy or Hub permissions.',
        { decision: 'deny' },
      );
    }

    const fullToolName = `mcp.${input.serverId}.${input.toolName}`;
    const evalResult = evaluateToolCall({
      toolName: fullToolName,
      requiredGrant: 'execute',
      args: input.args,
      agentGrants: ['read', 'write', 'execute'],
      mode: input.mode,
      permissionMode: input.permissionMode,
      isGuest: false,
      ...(worker.permissions.mcp === 'ask'
        ? { customPolicy: { askTools: [fullToolName] } }
        : {}),
    });

    if (evalResult.decision === 'deny' || evalResult.decision === 'ask') {
      throw new WorkerPolicyError(evalResult.reason, {
        decision: evalResult.decision,
        callHash: evalResult.callHash,
      });
    }

    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      output?: unknown;
      isError?: boolean;
      error?: string;
    }>(live, requestId, 'mcp_call_tool', {
      type: 'mcp_call_tool',
      requestId,
      serverId: input.serverId,
      toolName: input.toolName,
      args: input.args,
      ...(input.opId !== undefined ? { opId: input.opId } : {}),
    });

    if (!res.ok) {
      throw new Error(res.error ?? 'Worker MCP tool call failed.');
    }
    return {
      output: res.output ?? null,
      isError: res.isError === true,
    };
  }

  async pauseAllForUser(
    userId: string,
    paused: boolean,
  ): Promise<Array<{ workerId: string; ok: boolean; killedCount: number }>> {
    const matching = [...this.#liveWorkers.values()].filter(
      (w) => w.userId === userId && w.ws.readyState === WebSocket.OPEN,
    );
    return Promise.all(
      matching.map(async (live) => {
        const requestId = `req_${crypto.randomUUID()}`;
        try {
          const ack = await this.#sendRpc<{ killedCount: number }>(
            live,
            requestId,
            'pause_all',
            {
              type: 'pause_all',
              requestId,
              paused,
            },
            PAUSE_ACK_TIMEOUT_MS,
          );
          return { workerId: live.workerId, ok: true, killedCount: ack.killedCount };
        } catch {
          return { workerId: live.workerId, ok: false, killedCount: 0 };
        }
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Slice 3: Shadow Git Snapshots, Workspace Diff, Hunk Revert, Checks & Commit
  // ---------------------------------------------------------------------------

  getLastThreadCheck(userId: string, threadId: string): CheckRunResult | null {
    const entry = this.#lastChecksByThread.get(threadId);
    if (!entry || entry.userId !== userId) {
      return null;
    }
    return entry.result;
  }

  setLastThreadCheck(userId: string, threadId: string, result: CheckRunResult): void {
    this.#lastChecksByThread.set(threadId, { userId, result });
  }

  async takeSnapshot(
    userId: string,
    workerId: string,
    opts: {
      readonly label: string;
      readonly threadId?: string | null | undefined;
      readonly turnNumber?: number | null | undefined;
      readonly eventSeq?: number | null | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<ShadowSnapshotRecord> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      snapshot?: ShadowSnapshotRecord;
      error?: string;
    }>(live, requestId, 'snapshot_take', {
      type: 'snapshot_take',
      requestId,
      label: opts.label,
      ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
      ...(opts.turnNumber !== undefined ? { turnNumber: opts.turnNumber } : {}),
      ...(opts.eventSeq !== undefined ? { eventSeq: opts.eventSeq } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok || !res.snapshot) {
      throw new WorkerRpcError(res.error ?? 'Failed to take snapshot.');
    }
    return res.snapshot;
  }

  async listSnapshots(
    userId: string,
    workerId: string,
    opts: {
      readonly workspacePath?: string | undefined;
      readonly limit?: number | undefined;
    } = {},
  ): Promise<ShadowSnapshotRecord[]> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      snapshots?: ShadowSnapshotRecord[];
      error?: string;
    }>(live, requestId, 'snapshot_list', {
      type: 'snapshot_list',
      requestId,
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to list snapshots.');
    }
    return res.snapshots ?? [];
  }

  async restoreSnapshot(
    userId: string,
    workerId: string,
    opts: {
      readonly sha: string;
      readonly threadId?: string | null | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{ readonly undoSnapshot: ShadowSnapshotRecord | undefined; readonly restoredSha: string }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      undoSnapshot?: ShadowSnapshotRecord;
      restoredSha?: string;
      error?: string;
    }>(live, requestId, 'snapshot_restore', {
      type: 'snapshot_restore',
      requestId,
      sha: opts.sha,
      ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to restore snapshot.');
    }
    return {
      undoSnapshot: res.undoSnapshot,
      restoredSha: res.restoredSha ?? opts.sha,
    };
  }

  async getWorkspaceDiff(
    userId: string,
    workerId: string,
    opts: {
      readonly workspacePath?: string | undefined;
      readonly baseSha?: string | undefined;
    } = {},
  ): Promise<WorkspaceDiffResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      diff?: WorkspaceDiffResult;
      error?: string;
    }>(live, requestId, 'changes_diff', {
      type: 'changes_diff',
      requestId,
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
      ...(opts.baseSha !== undefined ? { baseSha: opts.baseSha } : {}),
    });
    if (!res.ok || !res.diff) {
      throw new WorkerRpcError(res.error ?? 'Failed to read workspace diff.');
    }
    return res.diff;
  }

  async revertFile(
    userId: string,
    workerId: string,
    opts: {
      readonly filePath: string;
      readonly threadId?: string | null | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{ readonly undoSnapshot: ShadowSnapshotRecord | undefined }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      undoSnapshot?: ShadowSnapshotRecord;
      error?: string;
    }>(live, requestId, 'changes_revert_file', {
      type: 'changes_revert_file',
      requestId,
      filePath: opts.filePath,
      ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to revert file.');
    }
    return { undoSnapshot: res.undoSnapshot };
  }

  async revertHunk(
    userId: string,
    workerId: string,
    opts: {
      readonly filePath: string;
      readonly patch: string;
      readonly threadId?: string | null | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{ readonly undoSnapshot: ShadowSnapshotRecord | undefined }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      undoSnapshot?: ShadowSnapshotRecord;
      error?: string;
    }>(live, requestId, 'changes_revert_hunk', {
      type: 'changes_revert_hunk',
      requestId,
      filePath: opts.filePath,
      patch: opts.patch,
      ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to revert hunk.');
    }
    return { undoSnapshot: res.undoSnapshot };
  }

  async runChecks(
    userId: string,
    workerId: string,
    opts: {
      readonly command?: string | undefined;
      readonly workspacePath?: string | undefined;
      readonly threadId?: string | undefined;
    } = {},
  ): Promise<CheckRunResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      check?: CheckRunResult;
      error?: string;
    }>(
      live,
      requestId,
      'changes_run_checks',
      {
        type: 'changes_run_checks',
        requestId,
        ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
        ...(opts.command !== undefined ? { command: opts.command } : {}),
      },
      CHECKS_RPC_TIMEOUT_MS,
    );
    if (!res.ok || !res.check) {
      throw new WorkerRpcError(res.error ?? 'Failed to run checks.');
    }
    if (opts.threadId) {
      this.setLastThreadCheck(userId, opts.threadId, res.check);
    }
    return res.check;
  }

  async commitChanges(
    userId: string,
    workerId: string,
    opts: {
      readonly message: string;
      readonly files?: string[] | undefined;
      readonly threadId?: string | null | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{
    readonly sha: string;
    readonly summary: string;
    readonly snapshot: ShadowSnapshotRecord | undefined;
  }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      sha?: string;
      summary?: string;
      snapshot?: ShadowSnapshotRecord;
      error?: string;
    }>(live, requestId, 'changes_commit', {
      type: 'changes_commit',
      requestId,
      message: opts.message,
      ...(opts.files !== undefined ? { files: opts.files } : {}),
      ...(opts.threadId !== undefined ? { threadId: opts.threadId } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok || !res.sha) {
      throw new WorkerRpcError(res.error ?? 'Failed to commit changes.');
    }
    return {
      sha: res.sha,
      summary: res.summary ?? opts.message,
      snapshot: res.snapshot,
    };
  }

  // ---------------------------------------------------------------------------
  // Slice 4: Git Bundle Transfer (Move Chat), Worktrees & Lifecycle Hooks
  // ---------------------------------------------------------------------------

  async exportGitBundle(
    userId: string,
    workerId: string,
    workspacePath?: string,
  ): Promise<GitBundleExportResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      bundle?: GitBundleExportResult;
      error?: string;
    }>(
      live,
      requestId,
      'git_bundle_export',
      {
        type: 'git_bundle_export',
        requestId,
        ...(workspacePath !== undefined ? { workspacePath } : {}),
      },
      CHECKS_RPC_TIMEOUT_MS,
    );
    if (!res.ok || !res.bundle) {
      throw new WorkerRpcError(res.error ?? 'Failed to export git bundle.');
    }
    return res.bundle;
  }

  async importGitBundle(
    userId: string,
    workerId: string,
    opts: {
      readonly baseSha: string;
      readonly bundleBase64: string;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{ readonly appliedFilesCount: number }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      appliedFilesCount?: number;
      error?: string;
    }>(
      live,
      requestId,
      'git_bundle_import',
      {
        type: 'git_bundle_import',
        requestId,
        baseSha: opts.baseSha,
        bundleBase64: opts.bundleBase64,
        ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
      },
      CHECKS_RPC_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to import git bundle.');
    }
    return { appliedFilesCount: res.appliedFilesCount ?? 0 };
  }

  async createWorktree(
    userId: string,
    workerId: string,
    opts: {
      readonly worktreeId: string;
      readonly branch?: string | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<WorkspaceWorktreeRecord> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      worktree?: WorkspaceWorktreeRecord;
      error?: string;
    }>(live, requestId, 'worktree_create', {
      type: 'worktree_create',
      requestId,
      worktreeId: opts.worktreeId,
      ...(opts.branch !== undefined ? { branch: opts.branch } : {}),
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok || !res.worktree) {
      throw new WorkerRpcError(res.error ?? 'Failed to create worktree.');
    }
    return res.worktree;
  }

  async listWorktrees(
    userId: string,
    workerId: string,
    workspacePath?: string,
  ): Promise<WorkspaceWorktreeRecord[]> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      worktrees?: WorkspaceWorktreeRecord[];
      error?: string;
    }>(live, requestId, 'worktree_list', {
      type: 'worktree_list',
      requestId,
      ...(workspacePath !== undefined ? { workspacePath } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to list worktrees.');
    }
    return res.worktrees ?? [];
  }

  async removeWorktree(
    userId: string,
    workerId: string,
    opts: {
      readonly worktreeId: string;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<void> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      error?: string;
    }>(live, requestId, 'worktree_remove', {
      type: 'worktree_remove',
      requestId,
      worktreeId: opts.worktreeId,
      ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
    });
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? 'Failed to remove worktree.');
    }
  }

  async runHook(
    userId: string,
    workerId: string,
    opts: {
      readonly hook: 'postEdit' | 'stopCheck';
      readonly changedPath?: string | undefined;
      readonly workspacePath?: string | undefined;
    },
  ): Promise<{ readonly ran: boolean; readonly result?: HookExecutionResult | undefined }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      ran: boolean;
      result?: HookExecutionResult;
      error?: string;
    }>(
      live,
      requestId,
      'hook_run',
      {
        type: 'hook_run',
        requestId,
        hook: opts.hook,
        ...(opts.changedPath !== undefined ? { changedPath: opts.changedPath } : {}),
        ...(opts.workspacePath !== undefined ? { workspacePath: opts.workspacePath } : {}),
      },
      CHECKS_RPC_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? `Failed to run ${opts.hook} hook.`);
    }
    return {
      ran: res.ran,
      ...(res.result !== undefined ? { result: res.result } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // ACP Session Multiplexing (used by AcpBridge)
  // ---------------------------------------------------------------------------

  async spawnAcpSession(
    userId: string,
    workerId: string,
    acpSessionId: string,
    agentId: AcpAgentId,
    cwd: string,
    listener: AcpSessionListener,
  ): Promise<void> {
    const live = await this.#requireLiveWorker(userId, workerId);
    live.acpSessions.set(acpSessionId, listener);
    const sent = sendJson(live.ws, {
      type: 'acp_spawn',
      acpSessionId,
      agentId,
      cwd,
    });
    if (!sent) {
      live.acpSessions.delete(acpSessionId);
      throw new WorkerOfflineError('Worker WebSocket is not open.');
    }
  }

  sendAcpRpc(workerId: string, acpSessionId: string, jsonRpc: unknown): boolean {
    const live = this.#liveWorkers.get(workerId);
    if (!live || live.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    return sendJson(live.ws, {
      type: 'acp_rpc',
      acpSessionId,
      jsonRpc,
    });
  }

  killAcpSession(workerId: string, acpSessionId: string, reason?: string): void {
    const live = this.#liveWorkers.get(workerId);
    if (!live) {
      return;
    }
    live.acpSessions.delete(acpSessionId);
    sendJson(live.ws, {
      type: 'acp_kill',
      acpSessionId,
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  // ---------------------------------------------------------------------------
  // Managed ACP Agent Install, Login & Profile Management
  // ---------------------------------------------------------------------------

  async installAcpAgent(
    userId: string,
    workerId: string,
    agentId: AcpAgentId,
  ): Promise<AcpInstallResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      result: AcpInstallResult;
      acpAgents?: DetectedAcpAgent[];
    }>(
      live,
      requestId,
      'acp_install',
      {
        type: 'acp_install',
        requestId,
        agentId,
      },
      ACP_INSTALL_RPC_TIMEOUT_MS,
    );
    if (res.acpAgents !== undefined) {
      await this.#applyRefreshedAcpAgents(userId, live, res.acpAgents);
    }
    return res.result;
  }

  async loginAcpAgent(
    userId: string,
    workerId: string,
    agentId: AcpAgentId,
    profile?: string,
  ): Promise<AcpLoginChallengeResult> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      result: AcpLoginChallengeResult;
      acpAgents?: DetectedAcpAgent[];
    }>(
      live,
      requestId,
      'acp_login',
      {
        type: 'acp_login',
        requestId,
        agentId,
        ...(profile !== undefined ? { profile } : {}),
      },
      ACP_LOGIN_RPC_TIMEOUT_MS,
    );
    if (res.acpAgents !== undefined) {
      await this.#applyRefreshedAcpAgents(userId, live, res.acpAgents);
    }
    return res.result;
  }

  async setAcpProfile(
    userId: string,
    workerId: string,
    agentId: AcpAgentId,
    profile: string,
    create?: boolean,
  ): Promise<{ readonly ok: true; readonly acpAgents: DetectedAcpAgent[] }> {
    const live = await this.#requireLiveWorker(userId, workerId);
    const requestId = `req_${crypto.randomUUID()}`;
    const res = await this.#sendRpc<{
      ok: boolean;
      acpAgents?: DetectedAcpAgent[];
      error?: string;
    }>(
      live,
      requestId,
      'acp_profile_set',
      {
        type: 'acp_profile_set',
        requestId,
        agentId,
        profile,
        ...(create !== undefined ? { create } : {}),
      },
      ACP_PROFILE_RPC_TIMEOUT_MS,
    );
    if (res.acpAgents !== undefined) {
      await this.#applyRefreshedAcpAgents(userId, live, res.acpAgents);
    }
    if (!res.ok) {
      throw new WorkerRpcError(res.error ?? `Failed to switch ACP profile for '${agentId}'.`);
    }
    return {
      ok: true,
      acpAgents: res.acpAgents ?? live.worker.acpAgents,
    };
  }

  async #applyRefreshedAcpAgents(
    userId: string,
    live: LiveWorkerConnection,
    acpAgents: DetectedAcpAgent[],
  ): Promise<void> {
    const updated = await this.#store.updateWorker(userId, live.workerId, { acpAgents });
    if (updated) {
      live.worker = updated;
    }
    await this.#eventHub.broadcastWorkersUpdated(
      userId,
      await this.listWorkers(userId, false),
    );
  }

  // ---------------------------------------------------------------------------
  // Internal WebSocket Protocol Handlers
  // ---------------------------------------------------------------------------

  #enforceNocaPolicy(
    worker: WorkerRecord,
    input: {
      readonly lane: 'browser' | 'desktop';
      readonly toolName: string;
      readonly requiredGrant: GrantAxis;
      readonly args: unknown;
      readonly mode: AgentMode;
      readonly permissionMode: PermissionMode;
    },
  ): void {
    const localAllowed =
      input.lane === 'browser'
        ? worker.localPolicy.allowBrowser
        : worker.localPolicy.allowDesktop;
    const hubSetting =
      input.lane === 'browser' ? worker.permissions.browser : worker.permissions.desktop;

    if (!localAllowed || hubSetting === 'off') {
      throw new WorkerPolicyError(
        `NOCA '${input.lane}' lane is disabled by ${!localAllowed ? 'worker local policy' : 'Hub permissions'}.`,
        { decision: 'deny' },
      );
    }

    const evalResult = evaluateToolCall({
      toolName: input.toolName,
      requiredGrant: input.requiredGrant,
      args: input.args,
      agentGrants: ['read', 'write', 'execute'],
      mode: input.mode,
      permissionMode: input.permissionMode,
      isGuest: false,
      ...(hubSetting === 'ask' ? { customPolicy: { askTools: [input.toolName] } } : {}),
    });

    if (evalResult.decision === 'deny' || evalResult.decision === 'ask') {
      throw new WorkerPolicyError(evalResult.reason, {
        decision: evalResult.decision,
        callHash: evalResult.callHash,
      });
    }
  }

  async #requireLiveWorker(userId: string, workerId: string): Promise<LiveWorkerConnection> {
    const worker = await this.#store.getWorker(userId, workerId);
    if (!worker) {
      throw new StoreNotFoundError('Worker not found.');
    }
    if (worker.status === 'revoked' || worker.revokedAt !== null) {
      throw new StoreConflictError('Worker has been revoked.', 409);
    }
    const live = this.#liveWorkers.get(workerId);
    if (!live || live.userId !== userId || live.ws.readyState !== WebSocket.OPEN) {
      throw new WorkerOfflineError('Worker is currently offline.');
    }
    live.worker = worker;
    return live;
  }

  #sendRpc<T>(
    live: LiveWorkerConnection,
    requestId: string,
    kind: string,
    message: HubToWorkerMessage,
    timeoutMs = RPC_TIMEOUT_MS,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        live.pendingRpcs.delete(requestId);
        reject(new Error(`Timed out waiting for worker response (${kind}).`));
      }, timeoutMs);
      timer.unref();

      live.pendingRpcs.set(requestId, {
        kind,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      const sent = sendJson(live.ws, message);
      if (!sent) {
        clearTimeout(timer);
        live.pendingRpcs.delete(requestId);
        reject(new WorkerOfflineError('Worker WebSocket closed while sending request.'));
      }
    });
  }

  #handleSocketConnection(ws: WebSocket): void {
    let boundWorkerId: string | undefined;
    let boundPairingId: string | undefined;

    ws.on('message', (rawData) => {
      let msg: WorkerToHubMessage;
      try {
        const text =
          typeof rawData === 'string'
            ? rawData
            : Buffer.isBuffer(rawData)
              ? rawData.toString('utf8')
              : Array.isArray(rawData)
                ? Buffer.concat(rawData).toString('utf8')
                : Buffer.from(rawData).toString('utf8');
        msg = JSON.parse(text) as WorkerToHubMessage;
      } catch {
        ws.close(4000, 'Invalid JSON frame');
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        ws.close(4000, 'Invalid protocol frame');
        return;
      }

      void this.#dispatchWorkerMessage(ws, msg, {
        getBoundWorkerId: () => boundWorkerId,
        setBoundWorkerId: (id) => {
          boundWorkerId = id;
        },
        getBoundPairingId: () => boundPairingId,
        setBoundPairingId: (id) => {
          boundPairingId = id;
        },
      }).catch(() => {
        try {
          ws.close(1011, 'Gateway message handler error');
        } catch {
          // Ignore close errors.
        }
      });
    });

    ws.on('close', () => {
      if (boundPairingId) {
        const pending = this.#pendingPairings.get(boundPairingId);
        if (pending && pending.ws === ws) {
          this.#pendingPairings.delete(boundPairingId);
        }
      }
      if (boundWorkerId) {
        const live = this.#liveWorkers.get(boundWorkerId);
        if (live && live.ws === ws) {
          this.#teardownLiveConnection(live, 'worker disconnected', true);
        }
      }
    });

    ws.on('error', () => {
      // 'close' event handles teardown.
    });
  }

  async #dispatchWorkerMessage(
    ws: WebSocket,
    msg: WorkerToHubMessage,
    binding: {
      getBoundWorkerId(): string | undefined;
      setBoundWorkerId(id: string): void;
      getBoundPairingId(): string | undefined;
      setBoundPairingId(id: string): void;
    },
  ): Promise<void> {
    if (msg.type === 'pair_hello') {
      const pairing = await this.#store.getPairingByCode(msg.code);
      const now = new Date().toISOString();
      if (!pairing || pairing.status !== 'waiting' || pairing.expiresAt <= now) {
        sendJson(ws, {
          type: 'pair_rejected',
          reason: 'Invalid, expired, or already used pairing code.',
        });
        ws.close(4002, 'Invalid pairing code');
        return;
      }
      if (!validateEd25519PublicKey(msg.publicKeyPem)) {
        sendJson(ws, {
          type: 'pair_rejected',
          reason: 'Invalid Ed25519 public key.',
        });
        ws.close(4002, 'Invalid Ed25519 key');
        return;
      }

      const workerId = `wrk_${crypto.randomUUID()}`;
      const workerFingerprint = computeEd25519Fingerprint(msg.publicKeyPem);
      const pendingWorker: NonNullable<WorkerPairingSession['pendingWorker']> = {
        workerId,
        name: msg.workerName,
        platform: msg.platform,
        rootPath: msg.rootPath,
        fingerprint: workerFingerprint,
        publicKeyPem: msg.publicKeyPem,
      };

      const updated = await this.#store.updateWorkerPairing(pairing.id, {
        status: 'awaiting_confirm',
        pendingWorker,
      });

      this.#pendingPairings.set(pairing.id, {
        ws,
        pairingId: pairing.id,
        workerId,
        kind: msg.kind,
        localPolicy: msg.localPolicy,
        acpAgents: msg.acpAgents,
        mcpServers: msg.mcpServers,
      });
      binding.setBoundPairingId(pairing.id);
      binding.setBoundWorkerId(workerId);

      sendJson(ws, {
        type: 'pair_pending',
        workerId,
        hubPublicKeyPem: this.#identity.publicKeyPem,
        hubFingerprint: this.#identity.fingerprint,
        workerFingerprint,
      });

      const autoConfirmMeta = this.#autoConfirmCloudPairings.get(pairing.id);
      if (autoConfirmMeta && autoConfirmMeta.userId === pairing.userId && msg.kind === 'docker') {
        await this.confirmPairing(pairing.userId, pairing.id, true);
        return;
      }

      if (updated) {
        this.#eventHub.broadcastPairingUpdated(
          pairing.userId,
          this.#toPairingSession(updated),
        );
      }
      return;
    }

    if (msg.type === 'auth_hello') {
      const worker = await this.#store.getWorkerByIdInternal(msg.workerId);
      if (!worker || worker.publicKeyPem !== msg.publicKeyPem) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4001,
          reason: 'Unknown worker or public key mismatch.',
        });
        ws.close(4001, 'Unknown worker or key mismatch');
        return;
      }
      if (worker.status === 'revoked' || worker.revokedAt !== null) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4003,
          reason: 'Worker has been revoked.',
        });
        ws.close(4003, 'Worker revoked');
        return;
      }

      const nonce = crypto.randomBytes(32).toString('base64');
      this.#pendingAuths.set(ws, {
        workerId: worker.id,
        nonce,
        workerName: msg.workerName,
        platform: msg.platform,
        rootPath: msg.rootPath,
        localPolicy: msg.localPolicy,
        acpAgents: msg.acpAgents,
        mcpServers: msg.mcpServers,
      });

      sendJson(ws, {
        type: 'auth_challenge',
        nonce,
        hubPublicKeyPem: this.#identity.publicKeyPem,
        hubFingerprint: this.#identity.fingerprint,
      });
      return;
    }

    if (msg.type === 'auth_response') {
      const challenge = this.#pendingAuths.get(ws);
      this.#pendingAuths.delete(ws);
      if (!challenge || challenge.workerId !== msg.workerId || challenge.nonce !== msg.nonce) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4001,
          reason: 'Missing or mismatched authentication challenge.',
        });
        ws.close(4001, 'Invalid auth challenge');
        return;
      }

      const worker = await this.#store.getWorkerByIdInternal(msg.workerId);
      if (!worker) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4001,
          reason: 'Unknown worker.',
        });
        ws.close(4001, 'Unknown worker');
        return;
      }
      if (worker.status === 'revoked' || worker.revokedAt !== null) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4003,
          reason: 'Worker has been revoked.',
        });
        ws.close(4003, 'Worker revoked');
        return;
      }

      let verified = false;
      try {
        verified = crypto.verify(
          null,
          Buffer.from(challenge.nonce, 'utf8'),
          worker.publicKeyPem,
          Buffer.from(msg.signatureBase64, 'base64'),
        );
      } catch {
        verified = false;
      }

      if (!verified) {
        sendJson(ws, {
          type: 'auth_error',
          code: 4001,
          reason: 'Ed25519 signature verification failed.',
        });
        ws.close(4001, 'Signature verification failed');
        return;
      }

      const clampedPermissions = clampPermissionsToLocalPolicy(
        worker.permissions,
        challenge.localPolicy,
      );
      const updated = await this.#store.updateWorker(worker.userId, worker.id, {
        name: challenge.workerName,
        platform: challenge.platform,
        rootPath: challenge.rootPath,
        status: 'online',
        lastSeenAt: new Date().toISOString(),
        localPolicy: challenge.localPolicy,
        permissions: clampedPermissions,
        acpAgents: challenge.acpAgents,
        mcpServers: challenge.mcpServers,
      });

      const activeWorker = updated ?? worker;
      binding.setBoundWorkerId(activeWorker.id);
      this.#registerLiveWorker(ws, activeWorker);

      sendJson(ws, {
        type: 'auth_ok',
        workerId: activeWorker.id,
        pausedAll: this.#eventHub.isPausedAll(activeWorker.userId),
      });
      await this.#eventHub.broadcastWorkersUpdated(
        activeWorker.userId,
        await this.listWorkers(activeWorker.userId, false),
      );
      return;
    }

    // All remaining frames require an authenticated live worker socket.
    const workerId = binding.getBoundWorkerId();
    if (!workerId) {
      ws.close(4001, 'Unauthenticated worker frame');
      return;
    }
    const live = this.#liveWorkers.get(workerId);
    if (!live || live.ws !== ws) {
      return;
    }

    switch (msg.type) {
      case 'pong': {
        const sentAt = live.pendingPings.get(msg.pingId);
        live.pendingPings.delete(msg.pingId);
        live.missedPongs = 0;
        if (sentAt !== undefined) {
          live.latencyMs = Math.max(0, Date.now() - sentAt);
        }
        return;
      }

      case 'policy_update': {
        const clamped = clampPermissionsToLocalPolicy(live.worker.permissions, msg.localPolicy);
        const updated = await this.#store.updateWorker(live.userId, live.workerId, {
          localPolicy: msg.localPolicy,
          permissions: clamped,
          acpAgents: msg.acpAgents,
          mcpServers: msg.mcpServers,
          lastSeenAt: new Date().toISOString(),
        });
        if (updated) {
          live.worker = updated;
          await this.#eventHub.broadcastWorkersUpdated(
            live.userId,
            await this.listWorkers(live.userId, false),
          );
        }
        return;
      }

      case 'activity': {
        const entry: WorkerActivityEntry = {
          ...msg.entry,
          workerId: live.workerId,
          workerName: live.worker.name,
          userId: live.userId,
        };
        await this.#store.appendWorkerActivity(entry);
        this.#eventHub.broadcastWorkerActivity(live.userId, entry);
        return;
      }

      case 'pienv_ready': {
        const session = live.piEnvSessions.get(msg.sessionId);
        if (session && !session.ended) {
          // PiEnvConnection requires the daemon sync line `PI-ENV <token>\n` on
          // TransportEvents.data before parsing protocol frames; PiEnvBridge
          // consumes it to signal `pienv_ready`, so restore it on the Hub stream.
          session.events.data(Buffer.from(`PI-ENV ${session.token}\n`, 'utf8'));
          session.readyResolve?.();
          session.readyResolve = undefined;
          session.readyReject = undefined;
        }
        return;
      }

      case 'pienv_frame': {
        const session = live.piEnvSessions.get(msg.sessionId);
        if (session && !session.ended) {
          const chunk = Buffer.from(msg.dataBase64, 'base64');
          session.events.data(chunk);
        }
        return;
      }

      case 'pienv_closed': {
        const session = live.piEnvSessions.get(msg.sessionId);
        if (session && !session.ended) {
          session.ended = true;
          live.piEnvSessions.delete(msg.sessionId);
          if (session.readyReject) {
            const rejectFn = session.readyReject;
            session.readyResolve = undefined;
            session.readyReject = undefined;
            rejectFn(
              new PiEnvRemoteError({
                code: 'connection_lost',
                message: msg.reason || 'pi-env closed',
                lost: true,
              }),
            );
          } else {
            session.events.end(msg.reason || 'pi-env closed');
          }
        }
        return;
      }

      case 'reconcile_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            opId: msg.opId,
            status: msg.status,
            ...(msg.result !== undefined ? { result: msg.result } : {}),
            replayed: msg.replayed,
          });
        }
        return;
      }

      case 'noca_observe_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.observation !== undefined ? { observation: msg.observation } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
            ...(msg.code !== undefined ? { code: msg.code } : {}),
          });
        }
        return;
      }

      case 'noca_action_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve(msg.result);
        }
        return;
      }

      case 'mcp_tools_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.tools !== undefined ? { tools: msg.tools } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'mcp_call_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.output !== undefined ? { output: msg.output } : {}),
            ...(msg.isError !== undefined ? { isError: msg.isError } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'pause_ack': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({ killedCount: msg.killedCount });
        }
        return;
      }

      case 'snapshot_take_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.snapshot !== undefined ? { snapshot: msg.snapshot } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'snapshot_list_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.snapshots !== undefined ? { snapshots: msg.snapshots } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'snapshot_restore_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.undoSnapshot !== undefined ? { undoSnapshot: msg.undoSnapshot } : {}),
            ...(msg.restoredSha !== undefined ? { restoredSha: msg.restoredSha } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'changes_diff_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.diff !== undefined ? { diff: msg.diff } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'changes_revert_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.undoSnapshot !== undefined ? { undoSnapshot: msg.undoSnapshot } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'changes_checks_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.check !== undefined ? { check: msg.check } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'changes_commit_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.sha !== undefined ? { sha: msg.sha } : {}),
            ...(msg.summary !== undefined ? { summary: msg.summary } : {}),
            ...(msg.snapshot !== undefined ? { snapshot: msg.snapshot } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'git_bundle_export_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.bundle !== undefined ? { bundle: msg.bundle } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'git_bundle_import_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.appliedFilesCount !== undefined ? { appliedFilesCount: msg.appliedFilesCount } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'worktree_create_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.worktree !== undefined ? { worktree: msg.worktree } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'worktree_list_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.worktrees !== undefined ? { worktrees: msg.worktrees } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'worktree_remove_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'hook_run_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ran: msg.ran,
            ...(msg.result !== undefined ? { result: msg.result } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }

      case 'acp_rpc': {
        const listener = live.acpSessions.get(msg.acpSessionId);
        if (listener) {
          listener.onRpc(msg.jsonRpc);
        }
        return;
      }

      case 'acp_closed': {
        const listener = live.acpSessions.get(msg.acpSessionId);
        if (listener) {
          live.acpSessions.delete(msg.acpSessionId);
          listener.onClosed(msg.reason);
        }
        return;
      }

      case 'acp_install_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            result: msg.result,
            ...(msg.acpAgents !== undefined ? { acpAgents: msg.acpAgents } : {}),
          });
        }
        return;
      }

      case 'acp_login_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            result: msg.result,
            ...(msg.acpAgents !== undefined ? { acpAgents: msg.acpAgents } : {}),
          });
        }
        return;
      }

      case 'acp_profile_result': {
        const pending = live.pendingRpcs.get(msg.requestId);
        if (pending) {
          clearTimeout(pending.timer);
          live.pendingRpcs.delete(msg.requestId);
          pending.resolve({
            ok: msg.ok,
            ...(msg.acpAgents !== undefined ? { acpAgents: msg.acpAgents } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {}),
          });
        }
        return;
      }
    }
  }

  #registerLiveWorker(ws: WebSocket, worker: WorkerRecord): void {
    const existing = this.#liveWorkers.get(worker.id);
    if (existing && existing.ws !== ws) {
      existing.replaced = true;
      this.#teardownLiveConnection(existing, 'worker reconnected', false);
      try {
        existing.ws.close(1000, 'Replaced by new worker connection');
      } catch {
        // Ignore close error.
      }
    }

    const pendingPings = new Map<string, number>();
    const live: LiveWorkerConnection = {
      workerId: worker.id,
      userId: worker.userId,
      ws,
      worker,
      latencyMs: null,
      missedPongs: 0,
      pendingPings,
      pingTimer: setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }
        if (live.pendingPings.size > 0) {
          live.missedPongs += 1;
          if (live.missedPongs >= MAX_MISSED_PONGS) {
            this.#teardownLiveConnection(live, 'ping timeout', true);
            try {
              ws.close(4008, 'Ping timeout');
            } catch {
              // Ignore close error.
            }
            return;
          }
        }
        const pingId = crypto.randomUUID();
        const ts = Date.now();
        live.pendingPings.set(pingId, ts);
        sendJson(ws, { type: 'ping', pingId, ts });
      }, WS_PING_INTERVAL_MS),
      pendingRpcs: new Map(),
      piEnvSessions: new Map(),
      acpSessions: new Map(),
      replaced: false,
    };
    live.pingTimer.unref();

    this.#liveWorkers.set(worker.id, live);
  }

  #teardownLiveConnection(
    live: LiveWorkerConnection,
    reason: string,
    markOfflineInStore: boolean,
  ): void {
    clearInterval(live.pingTimer);
    live.pendingPings.clear();

    if (this.#liveWorkers.get(live.workerId) === live) {
      this.#liveWorkers.delete(live.workerId);
    }

    // CRITICAL Spike B fix: immediately end all pi-env transports so Connection never stalls 30s.
    for (const session of [...live.piEnvSessions.values()]) {
      if (!session.ended) {
        session.ended = true;
        if (session.readyReject) {
          const rejectFn = session.readyReject;
          session.readyResolve = undefined;
          session.readyReject = undefined;
          rejectFn(
            new PiEnvRemoteError({
              code: 'connection_lost',
              message: reason,
              lost: true,
            }),
          );
        } else {
          session.events.end(reason);
        }
      }
    }
    live.piEnvSessions.clear();

    // Reject all in-flight RPC requests immediately.
    for (const [requestId, pending] of live.pendingRpcs.entries()) {
      clearTimeout(pending.timer);
      live.pendingRpcs.delete(requestId);
      pending.reject(new WorkerOfflineError(reason));
    }

    // Notify all active ACP bridge sessions.
    for (const [acpSessionId, listener] of live.acpSessions.entries()) {
      live.acpSessions.delete(acpSessionId);
      listener.onClosed(reason);
    }

    if (markOfflineInStore && !live.replaced) {
      void this.#store
        .getWorkerByIdInternal(live.workerId)
        .then(async (current) => {
          if (current && current.status !== 'revoked' && current.revokedAt === null) {
            await this.#store.updateWorker(live.userId, live.workerId, {
              status: 'offline',
              lastSeenAt: new Date().toISOString(),
            });
            await this.#eventHub.broadcastWorkersUpdated(
              live.userId,
              await this.listWorkers(live.userId, false),
            );
          }
        })
        .catch(() => undefined);
    }
  }

  #enrichWorker(worker: WorkerRecord): WorkerRecord {
    if (worker.status === 'revoked' || worker.revokedAt !== null) {
      return {
        ...worker,
        status: 'revoked',
        latencyMs: null,
      };
    }
    const live = this.#liveWorkers.get(worker.id);
    if (live && live.ws.readyState === WebSocket.OPEN) {
      return {
        ...worker,
        status: 'online',
        latencyMs: live.latencyMs,
      };
    }
    return {
      ...worker,
      status: 'offline',
      latencyMs: null,
    };
  }

  #toPairingSession(stored: StoredWorkerPairing): WorkerPairingSession {
    return {
      id: stored.id,
      code: stored.code,
      hubFingerprint: this.#identity.fingerprint,
      expiresAt: stored.expiresAt,
      status: stored.status,
      ...(stored.pendingWorker !== undefined ? { pendingWorker: stored.pendingWorker } : {}),
    };
  }
}
