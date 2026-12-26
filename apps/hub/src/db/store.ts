import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  and,
  eq,
  gt,
  openStore,
  OwnerTable,
  query,
  sqliteBackend,
  StoreOwnerTables,
  type ChordStore,
  type DecodedRow,
  type StagedWrite,
  type Step,
} from '@earendil-works/chord';
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context';
import { openNodeSqliteDatabase } from '@earendil-works/chord/sqlite/node';
import { openPostgresStore } from 'chord-postgres';
import type {
  AdminAuditEntry,
  AgentMode,
  ApiKeySummary,
  ApprovalRecord,
  ApprovalStatus,
  ArtifactKind,
  ArtifactRecord,
  ArtifactVersionRecord,
  BridgedMcpServerSummary,
  CustomEndpointRecord,
  DetectedAcpAgent,
  HubSharedKeySummary,
  InvitePublic,
  PermissionMode,
  ProjectMemberRecord,
  ProjectPriority,
  ProjectRecord,
  PushSubscriptionInput,
  PushSubscriptionSummary,
  RemoteMcpServerRecord,
  RunLogEntry,
  RunOutcome,
  ShareLinkRecord,
  ShareMode,
  ShareScope,
  StatusKind,
  ThreadDraftState,
  ThreadEvent,
  ThreadRecord,
  UserPublic,
  VerificationTier,
  WorkerActivityEntry,
  WorkerConnectionState,
  WorkerHubPermissions,
  WorkerLocalPolicySummary,
  WorkerPairingSession,
  WorkerRecord,
} from '@cake/shared';
import {
  AdminAuditTable,
  ApiKeysTable,
  ApprovalsTable,
  ArtifactsTable,
  CustomEndpointsTable,
  HUB_OWNER,
  HubSharedKeysTable,
  InvitesTable,
  MutationsTable,
  PasswordResetsTable,
  ProjectMembersTable,
  ProjectsTable,
  PushSubsTable,
  RemoteMcpServersTable,
  RunsTable,
  SessionsTable,
  ShareLinksTable,
  SubscriptionsTable,
  TaskRoutesTable,
  ThreadDraftsTable,
  ThreadEventsTable,
  ThreadsTable,
  UsersTable,
  WorkerActivityTable,
  WorkerPairingsTable,
  WorkersTable,
  type AdminAuditRow,
  type ApiKeyRow,
  type ApprovalRow,
  type ArtifactRow,
  type CustomEndpointRow,
  type HubSharedKeyRow,
  type InviteRow,
  type MutationRow,
  type PasswordResetRow,
  type ProjectMemberRow,
  type ProjectRow,
  type PushSubRow,
  type RemoteMcpServerRow,
  type RunRow,
  type SessionRow,
  type ShareLinkRow,
  type SubscriptionRow,
  type TaskRouteRow,
  type ThreadDraftRow,
  type ThreadEventRow,
  type ThreadRow,
  type UserRow,
  type WorkerActivityRow,
  type WorkerPairingRow,
  type WorkerRow,
} from './tables.js';

export class StoreConflictError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 409) {
    super(message);
    this.name = 'StoreConflictError';
    this.statusCode = statusCode;
  }
}

export class StoreNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'StoreNotFoundError';
  }
}

export interface OpenHubStoreOptions {
  readonly databaseUrl?: string | undefined;
  readonly sqlitePath?: string | undefined;
  readonly dataDir?: string | undefined;
}

interface HubTables {
  readonly users: OwnerTable;
  readonly invites: OwnerTable;
  readonly sessions: OwnerTable;
  readonly apiKeys: OwnerTable;
  readonly projects: OwnerTable;
  readonly projectMembers: OwnerTable;
  readonly threads: OwnerTable;
  readonly threadDrafts: OwnerTable;
  readonly threadEvents: OwnerTable;
  readonly approvals: OwnerTable;
  readonly mutations: OwnerTable;
  readonly runs: OwnerTable;
  readonly taskRoutes: OwnerTable;
  readonly subscriptions: OwnerTable;
  readonly customEndpoints: OwnerTable;
  readonly pushSubs: OwnerTable;
  readonly workers: OwnerTable;
  readonly workerPairings: OwnerTable;
  readonly workerActivity: OwnerTable;
  readonly artifacts: OwnerTable;
  readonly shareLinks: OwnerTable;
  readonly remoteMcpServers: OwnerTable;
  readonly passwordResets: OwnerTable;
  readonly adminAudit: OwnerTable;
  readonly hubSharedKeys: OwnerTable;
}

const NOOP_FENCE = {
  admit: () => true,
  adopt: () => {},
};

function putWrite(table: OwnerTable, row: object): StagedWrite {
  const encoded = table.encode(row);
  return {
    order: 'write',
    apply: async (step: Step) => [await table.put(step, encoded)],
  };
}

function deleteByKeyWrite(
  table: OwnerTable,
  key: Record<string, string | number>,
): StagedWrite {
  const encodedKey = table.definition.rows.key(key, 'delete');
  return {
    order: 'write',
    apply: async (step: Step) => {
      const count = await step.runCounted(table.sql.delete, ...encodedKey.params);
      step.rows += count;
      return [{ kind: 'delete', table: table.sql.table, key: encodedKey.key, count }];
    },
  };
}

function toUserPublic(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    isAdmin: row.isAdmin,
    canUseHubDocker: row.canUseHubDocker,
    disabled: Boolean(row.disabled),
    monthlyBudgetUsd: row.monthlyBudgetUsd ?? null,
    createdAt: row.createdAt,
  };
}

function toInvitePublic(row: InviteRow): InvitePublic {
  return {
    token: row.token,
    createdBy: row.createdBy,
    canUseHubDocker: row.canUseHubDocker,
    monthlyBudgetUsd: row.monthlyBudgetUsd ?? null,
    note: row.note ?? null,
    expiresAt: row.expiresAt,
    usedBy: row.usedBy ?? null,
    usedAt: row.usedAt ?? null,
    createdAt: row.createdAt,
  };
}

function toAdminAuditEntry(row: AdminAuditRow): AdminAuditEntry {
  return {
    id: row.id,
    actorUserId: row.actorUserId,
    actorUsername: row.actorUsername,
    targetUserId: row.targetUserId ?? null,
    targetUsername: row.targetUsername ?? null,
    action: row.action,
    detail: row.detail,
    createdAt: row.createdAt,
  };
}

function toHubSharedKeySummary(row: HubSharedKeyRow): HubSharedKeySummary {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    last4: row.last4,
    enabled: row.enabled,
    defaultMonthlyCapUsd: row.defaultMonthlyCapUsd ?? null,
    createdAt: row.createdAt,
  };
}

function toApiKeySummary(row: ApiKeyRow): ApiKeySummary {
  return {
    id: row.id,
    provider: row.provider,
    label: row.label,
    last4: row.last4,
    createdAt: row.createdAt,
  };
}

function toProjectRecord(row: ProjectRow): ProjectRecord {
  const status: ProjectRecord['status'] =
    row.status === 'parked' || row.status === 'archived' ? row.status : 'active';
  return {
    id: row.id,
    userId: row.userId,
    slug: row.slug,
    name: row.name,
    status,
    goal: row.goal,
    inScopeNow: row.inScopeNow,
    notNow: row.notNow,
    workspacePath: row.workspacePath ?? null,
    ...(row.priority !== undefined ? { priority: row.priority as ProjectPriority } : {}),
    ...(row.commitments !== undefined ? { commitments: row.commitments } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toThreadRecord(row: ThreadRow): ThreadRecord {
  const kickstartStep: 1 | 2 | undefined =
    row.kickstartStep === 1 || row.kickstartStep === 2 ? row.kickstartStep : undefined;
  return {
    id: row.id,
    userId: row.userId,
    projectId: row.projectId ?? null,
    title: row.title,
    environmentId: row.environmentId === '' ? null : row.environmentId,
    environmentLabel: row.environmentLabel === '' ? null : row.environmentLabel,
    worktreePath: row.worktreePath ?? null,
    agentEngine: row.agentEngine,
    model: row.model,
    mode: row.mode as AgentMode,
    permissionMode: row.permissionMode as PermissionMode,
    status: row.status as StatusKind,
    ...(kickstartStep !== undefined ? { kickstartStep } : {}),
    ...(row.kickstartStep2Engine !== undefined
      ? { kickstartStep2Engine: row.kickstartStep2Engine }
      : {}),
    ...(row.kickstartStep2Model !== undefined
      ? { kickstartStep2Model: row.kickstartStep2Model }
      : {}),
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
  };
}

function toThreadDraftState(row: ThreadDraftRow): ThreadDraftState {
  return {
    threadId: row.threadId,
    text: row.text,
    lastReadSeq: row.lastReadSeq,
    updatedAt: row.updatedAt,
  };
}

export interface StoredPushSubscription extends PushSubscriptionSummary {
  readonly keys: {
    readonly p256dh: string;
    readonly auth: string;
  };
}

function toStoredPushSubscription(row: PushSubRow): StoredPushSubscription {
  return {
    id: row.id,
    endpoint: row.endpoint,
    createdAt: row.createdAt,
    keys: {
      p256dh: row.p256dh,
      auth: row.auth,
    },
  };
}

function toThreadEvent(row: ThreadEventRow): ThreadEvent {
  return {
    seq: row.seq,
    threadId: row.threadId,
    timestamp: row.timestamp,
    type: row.type,
    payload: JSON.parse(row.payloadJson) as unknown,
  } as ThreadEvent;
}

function toApprovalRecord(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    threadId: row.threadId,
    userId: row.userId,
    toolName: row.toolName,
    argsJson: row.argsJson,
    callHash: row.callHash,
    reason: row.reason,
    status: row.status as ApprovalStatus,
    denyReason: row.denyReason ?? null,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt ?? null,
  };
}

function toRunLogEntry(row: RunRow): RunLogEntry {
  return {
    runId: row.runId,
    timestamp: row.timestamp,
    threadId: row.threadId,
    userId: row.userId,
    ...(row.projectId !== undefined ? { projectId: row.projectId } : {}),
    ...(row.parentRunId !== undefined ? { parentRunId: row.parentRunId } : {}),
    ...(row.depth !== undefined ? { depth: row.depth } : {}),
    taskType: row.taskType,
    agent: row.agent,
    model: row.model,
    environment: row.environment,
    mode: row.mode as AgentMode,
    durationMs: row.durationMs,
    tokensIn: row.tokensIn,
    tokensCacheRead: row.tokensCacheRead,
    tokensOut: row.tokensOut,
    costUsd: row.costUsd,
    outcome: row.outcome as RunOutcome,
    verificationTier: row.verificationTier as VerificationTier,
    verifiedBy: row.verifiedBy ?? null,
    lessonsApplied: JSON.parse(row.lessonsJson) as string[],
  };
}

export interface StoredTaskRoute {
  readonly id: string;
  readonly userId: string;
  readonly taskType: string;
  readonly agentEngine: string;
  readonly model: string;
  readonly updatedAt: string;
}

function toStoredTaskRoute(row: TaskRouteRow): StoredTaskRoute {
  return {
    id: row.id,
    userId: row.userId,
    taskType: row.taskType,
    agentEngine: row.agentEngine,
    model: row.model,
    updatedAt: row.updatedAt,
  };
}

export interface StoredSubscription {
  readonly id: string;
  readonly userId: string;
  readonly engineKey: string;
  readonly label: string;
  readonly monthlyCostUsd: number;
  readonly updatedAt: string;
}

function toStoredSubscription(row: SubscriptionRow): StoredSubscription {
  return {
    id: row.id,
    userId: row.userId,
    engineKey: row.engineKey,
    label: row.label,
    monthlyCostUsd: row.monthlyCostUsd,
    updatedAt: row.updatedAt,
  };
}

function toCustomEndpointRecord(row: CustomEndpointRow): CustomEndpointRecord {
  return {
    id: row.id,
    name: row.name,
    providerId: row.providerId,
    baseUrl: row.baseUrl,
    models: JSON.parse(row.modelsJson) as string[],
    hasApiKey: row.encryptedKey !== undefined && row.encryptedKey.length > 0,
    last4: row.last4 ?? null,
    isLocal: row.isLocal,
    createdAt: row.createdAt,
  };
}

export interface StoredWorkerPairing {
  readonly id: string;
  readonly userId: string;
  readonly code: string;
  readonly status: WorkerPairingSession['status'];
  readonly expiresAt: string;
  readonly pendingWorker?: WorkerPairingSession['pendingWorker'];
  readonly createdAt: string;
}

function toWorkerRecord(row: WorkerRow): WorkerRecord {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    kind: row.kind as WorkerRecord['kind'],
    platform: row.platform,
    rootPath: row.rootPath,
    publicKeyPem: row.publicKeyPem,
    fingerprint: row.fingerprint,
    status: row.status as WorkerConnectionState,
    latencyMs: null,
    lastSeenAt: row.lastSeenAt ?? null,
    localPolicy: JSON.parse(row.localPolicyJson) as WorkerLocalPolicySummary,
    permissions: JSON.parse(row.permissionsJson) as WorkerHubPermissions,
    acpAgents: JSON.parse(row.acpAgentsJson) as DetectedAcpAgent[],
    mcpServers: JSON.parse(row.mcpServersJson) as BridgedMcpServerSummary[],
    ...(row.dockerContainerId !== undefined
      ? { dockerContainerId: row.dockerContainerId }
      : {}),
    ...(row.dockerContainerState !== undefined
      ? {
          dockerContainerState:
            row.dockerContainerState as NonNullable<WorkerRecord['dockerContainerState']>,
        }
      : {}),
    createdAt: row.createdAt,
    revokedAt: row.revokedAt ?? null,
  };
}

function toStoredWorkerPairing(row: WorkerPairingRow): StoredWorkerPairing {
  const pendingWorker = row.pendingWorkerJson
    ? (JSON.parse(row.pendingWorkerJson) as NonNullable<WorkerPairingSession['pendingWorker']>)
    : undefined;
  return {
    id: row.id,
    userId: row.userId,
    code: row.code,
    status: row.status as WorkerPairingSession['status'],
    expiresAt: row.expiresAt,
    ...(pendingWorker !== undefined ? { pendingWorker } : {}),
    createdAt: row.createdAt,
  };
}

function toWorkerActivityEntry(row: WorkerActivityRow): WorkerActivityEntry {
  return {
    id: row.id,
    workerId: row.workerId,
    workerName: row.workerName,
    userId: row.userId,
    timestamp: row.timestamp,
    agent: row.agent,
    kind: row.kind as WorkerActivityEntry['kind'],
    details: row.details,
    result: row.result,
    durationMs: row.durationMs ?? null,
    allowed: row.allowed,
    ...(row.opId !== undefined ? { opId: row.opId } : {}),
  };
}

function defaultMimeTypeForKind(kind: ArtifactKind): string {
  switch (kind) {
    case 'html':
    case 'mcp-app':
      return 'text/html';
    case 'svg':
      return 'image/svg+xml';
    case 'markdown':
    case 'mermaid':
      return 'text/markdown';
  }
}

function toArtifactRecord(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id,
    threadId: row.threadId,
    userId: row.userId,
    title: row.title,
    kind: row.kind as ArtifactKind,
    sourceLabel: row.sourceLabel,
    mcpAppUri: row.mcpAppUri ?? null,
    latestVersion: row.latestVersion,
    versions: JSON.parse(row.versionsJson) as ArtifactVersionRecord[],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeShareScope(raw: Partial<ShareScope> | undefined): ShareScope {
  return {
    artifacts: raw?.artifacts === true,
    toolCalls: raw?.toolCalls === true,
    subagents: raw?.subagents === true,
  };
}

async function deleteRowInStep(
  step: Step,
  table: OwnerTable,
  key: Record<string, string | number>,
) {
  const encodedKey = table.definition.rows.key(key, 'delete');
  const count = await step.runCounted(table.sql.delete, ...encodedKey.params);
  step.rows += count;
  return {
    kind: 'delete' as const,
    table: table.sql.table,
    key: encodedKey.key,
    count,
  };
}

function toShareLinkRecord(row: ShareLinkRow): ShareLinkRecord {
  const parsedScope = JSON.parse(row.scopeJson) as Partial<ShareScope>;
  return {
    token: row.token,
    targetType: row.targetType === 'artifact' ? 'artifact' : 'thread',
    threadId: row.threadId,
    artifactId: row.artifactId ?? null,
    ownerUserId: row.ownerUserId,
    mode: row.mode === 'collaborate' ? 'collaborate' : 'view',
    scope: normalizeShareScope(parsedScope),
    expiresAt: row.expiresAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    participants: [],
  };
}

function toRemoteMcpServerRecord(row: RemoteMcpServerRow): RemoteMcpServerRecord {
  const lastStatus: RemoteMcpServerRecord['lastStatus'] =
    row.lastStatus === 'online' || row.lastStatus === 'error' ? row.lastStatus : 'unknown';
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    hasAuthToken: Boolean(row.encryptedAuthToken),
    last4: row.last4 ?? null,
    lastStatus,
    lastError: row.lastError ?? null,
    toolCount: row.toolCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `project-${crypto.randomBytes(3).toString('hex')}`;
}

/**
 * Multi-tenant repository backed by a single ChordStore (Postgres in production, SQLite in dev/tests).
 * Every user-owned method explicitly accepts and filters by `userId`.
 */
export class HubStore {
  readonly chord: ChordStore;
  readonly #tables: HubTables;

  private constructor(chord: ChordStore, tables: HubTables) {
    this.chord = chord;
    this.#tables = tables;
  }

  static async open(
    options: OpenHubStoreOptions = {},
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<HubStore> {
    const sqlitePath =
      options.sqlitePath ??
      (options.dataDir ? path.join(options.dataDir, 'hub.sqlite') : ':memory:');

    if (!options.databaseUrl && sqlitePath !== ':memory:') {
      await fs.mkdir(path.dirname(sqlitePath), { recursive: true });
    }

    // 5-line ChordStore backend switch (Postgres on VPS Hub, node:sqlite for dev/tests).
    const chord = options.databaseUrl
      ? await openPostgresStore({ connection: options.databaseUrl }, context)
      : await openStore(
          sqliteBackend(await openNodeSqliteDatabase(sqlitePath)),
          context,
        );

    const declared = new StoreOwnerTables(chord, HUB_OWNER, { label: 'hub-repo' });
    const tables: HubTables = {
      users: declared.declare(UsersTable),
      invites: declared.declare(InvitesTable),
      sessions: declared.declare(SessionsTable),
      apiKeys: declared.declare(ApiKeysTable),
      projects: declared.declare(ProjectsTable),
      projectMembers: declared.declare(ProjectMembersTable),
      threads: declared.declare(ThreadsTable),
      threadDrafts: declared.declare(ThreadDraftsTable),
      threadEvents: declared.declare(ThreadEventsTable),
      approvals: declared.declare(ApprovalsTable),
      mutations: declared.declare(MutationsTable),
      runs: declared.declare(RunsTable),
      taskRoutes: declared.declare(TaskRoutesTable),
      subscriptions: declared.declare(SubscriptionsTable),
      customEndpoints: declared.declare(CustomEndpointsTable),
      pushSubs: declared.declare(PushSubsTable),
      workers: declared.declare(WorkersTable),
      workerPairings: declared.declare(WorkerPairingsTable),
      workerActivity: declared.declare(WorkerActivityTable),
      artifacts: declared.declare(ArtifactsTable),
      shareLinks: declared.declare(ShareLinksTable),
      remoteMcpServers: declared.declare(RemoteMcpServersTable),
      passwordResets: declared.declare(PasswordResetsTable),
      adminAudit: declared.declare(AdminAuditTable),
      hubSharedKeys: declared.declare(HubSharedKeysTable),
    };
    await declared.prepare(context);

    return new HubStore(chord, tables);
  }

  async close(context: Context = BACKGROUND_CONTEXT): Promise<void> {
    await this.chord.close(context);
  }

  // ---------------------------------------------------------------------------
  // Users, Invites & Sessions
  // ---------------------------------------------------------------------------

  async countUsers(context: Context = BACKGROUND_CONTEXT): Promise<number> {
    const q = query(UsersTable);
    const rows = await this.chord.read(
      (exec) => this.#tables.users.select(exec, q.condition, q.order, 1000, context),
      context,
    );
    return rows.length;
  }

  async bootstrapAdmin(
    input: {
      username: string;
      passwordHash: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserPublic> {
    const user: UserRow = {
      id: `usr_${crypto.randomUUID()}`,
      username: input.username,
      passwordHash: input.passwordHash,
      isAdmin: true,
      canUseHubDocker: true,
      createdAt: new Date().toISOString(),
    };
    const encoded = this.#tables.users.encode(user);
    const q = query(UsersTable);

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const existing = await this.#tables.users.select(
              step,
              q.condition,
              q.order,
              1,
              context,
            );
            if (existing.length > 0) {
              throw new StoreConflictError('Hub is already bootstrapped.', 409);
            }
            return [await this.#tables.users.put(step, encoded)];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return toUserPublic(user);
  }

  async getUserByUsername(
    username: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserRow | undefined> {
    const q = query(UsersTable).where((t) => eq(t.username, username));
    const rows = await this.chord.read(
      (exec) => this.#tables.users.select(exec, q.condition, q.order, 1, context),
      context,
    );
    return rows[0] as UserRow | undefined;
  }

  async getUserById(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserPublic | undefined> {
    const row = await this.chord.read(
      (exec) => this.#tables.users.get(exec, [userId], context),
      context,
    );
    return row ? toUserPublic(row as UserRow) : undefined;
  }

  async getUserRowById(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserRow | undefined> {
    const row = await this.chord.read(
      (exec) => this.#tables.users.get(exec, [userId], context),
      context,
    );
    return row as UserRow | undefined;
  }

  async listAllUsers(context: Context = BACKGROUND_CONTEXT): Promise<UserPublic[]> {
    const q = query(UsersTable);
    const rows = await this.chord.read(
      (exec) => this.#tables.users.select(exec, q.condition, q.order, 1000, context),
      context,
    );
    return (rows as UserRow[])
      .map(toUserPublic)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateUserAdmin(
    userId: string,
    patch: {
      readonly isAdmin?: boolean | undefined;
      readonly canUseHubDocker?: boolean | undefined;
      readonly disabled?: boolean | undefined;
      readonly monthlyBudgetUsd?: number | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserPublic | undefined> {
    let updated: UserPublic | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.users.get(step, [userId], context);
            const existing = raw as UserRow | undefined;
            if (!existing) {
              return [];
            }
            const nextMonthlyBudget =
              patch.monthlyBudgetUsd === undefined
                ? existing.monthlyBudgetUsd
                : patch.monthlyBudgetUsd === null
                  ? undefined
                  : patch.monthlyBudgetUsd;
            const nextDisabled =
              patch.disabled === undefined ? existing.disabled : patch.disabled;
            const next: UserRow = {
              id: existing.id,
              username: existing.username,
              passwordHash: existing.passwordHash,
              isAdmin: patch.isAdmin ?? existing.isAdmin,
              canUseHubDocker: patch.canUseHubDocker ?? existing.canUseHubDocker,
              ...(nextDisabled !== undefined ? { disabled: nextDisabled } : {}),
              ...(nextMonthlyBudget !== undefined ? { monthlyBudgetUsd: nextMonthlyBudget } : {}),
              createdAt: existing.createdAt,
            };
            updated = toUserPublic(next);
            return [await this.#tables.users.put(step, this.#tables.users.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async updateUserPassword(
    userId: string,
    passwordHash: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let updated = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.users.get(step, [userId], context);
            const existing = raw as UserRow | undefined;
            if (!existing) {
              return [];
            }
            const next: UserRow = {
              ...existing,
              passwordHash,
            };
            updated = true;
            return [await this.#tables.users.put(step, this.#tables.users.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async deleteSessionsForUser(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<number> {
    const q = query(SessionsTable).where((t) => eq(t.userId, userId));
    let deletedCount = 0;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rows = (await this.#tables.sessions.select(
              step,
              q.condition,
              q.order,
              500,
              context,
            )) as SessionRow[];
            const writes = [];
            for (const row of rows) {
              const del = await deleteRowInStep(step, this.#tables.sessions, { id: row.id });
              deletedCount += del.count;
              writes.push(del);
            }
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deletedCount;
  }

  async setSessionAssist(
    sessionId: string,
    actingAsUserId: string | null,
    startedAt?: string | null,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<SessionRow | undefined> {
    let updated: SessionRow | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.sessions.get(step, [sessionId], context);
            const existing = raw as SessionRow | undefined;
            if (!existing) {
              return [];
            }
            const next: SessionRow =
              actingAsUserId === null
                ? {
                    id: existing.id,
                    userId: existing.userId,
                    tokenHash: existing.tokenHash,
                    expiresAt: existing.expiresAt,
                    createdAt: existing.createdAt,
                  }
                : {
                    id: existing.id,
                    userId: existing.userId,
                    tokenHash: existing.tokenHash,
                    expiresAt: existing.expiresAt,
                    createdAt: existing.createdAt,
                    actingAsUserId,
                    assistStartedAt: startedAt ?? new Date().toISOString(),
                  };
            updated = next;
            return [await this.#tables.sessions.put(step, this.#tables.sessions.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async deleteUserAndCleanup(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.users.get(step, [userId], context);
            if (!raw) {
              return [];
            }
            const writes = [];
            const deleteWhere = async <TRow extends Record<string, unknown>>(
              table: OwnerTable,
              q: { condition: Parameters<OwnerTable['select']>[1]; order: Parameters<OwnerTable['select']>[2] },
              keyField: keyof TRow & string,
            ) => {
              for (;;) {
                const rows = (await table.select(
                  step,
                  q.condition,
                  q.order,
                  500,
                  context,
                )) as TRow[];
                if (rows.length === 0) {
                  break;
                }
                for (const row of rows) {
                  const keyVal = row[keyField];
                  if (typeof keyVal === 'string' || typeof keyVal === 'number') {
                    writes.push(await deleteRowInStep(step, table, { [keyField]: keyVal }));
                  }
                }
                if (rows.length < 500) {
                  break;
                }
              }
            };

            await deleteWhere<SessionRow>(
              this.#tables.sessions,
              query(SessionsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<PasswordResetRow>(
              this.#tables.passwordResets,
              query(PasswordResetsTable).where((t) => eq(t.userId, userId)),
              'token',
            );
            await deleteWhere<ApiKeyRow>(
              this.#tables.apiKeys,
              query(ApiKeysTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<CustomEndpointRow>(
              this.#tables.customEndpoints,
              query(CustomEndpointsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<TaskRouteRow>(
              this.#tables.taskRoutes,
              query(TaskRoutesTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<SubscriptionRow>(
              this.#tables.subscriptions,
              query(SubscriptionsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<PushSubRow>(
              this.#tables.pushSubs,
              query(PushSubsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<RemoteMcpServerRow>(
              this.#tables.remoteMcpServers,
              query(RemoteMcpServersTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ProjectMemberRow>(
              this.#tables.projectMembers,
              query(ProjectMembersTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<WorkerPairingRow>(
              this.#tables.workerPairings,
              query(WorkerPairingsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<WorkerRow>(
              this.#tables.workers,
              query(WorkersTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ThreadDraftRow>(
              this.#tables.threadDrafts,
              query(ThreadDraftsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ApprovalRow>(
              this.#tables.approvals,
              query(ApprovalsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<MutationRow>(
              this.#tables.mutations,
              query(MutationsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ShareLinkRow>(
              this.#tables.shareLinks,
              query(ShareLinksTable).where((t) => eq(t.ownerUserId, userId)),
              'token',
            );
            await deleteWhere<ArtifactRow>(
              this.#tables.artifacts,
              query(ArtifactsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ThreadEventRow>(
              this.#tables.threadEvents,
              query(ThreadEventsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ThreadRow>(
              this.#tables.threads,
              query(ThreadsTable).where((t) => eq(t.userId, userId)),
              'id',
            );
            await deleteWhere<ProjectRow>(
              this.#tables.projects,
              query(ProjectsTable).where((t) => eq(t.userId, userId)),
              'id',
            );

            const userDel = await deleteRowInStep(step, this.#tables.users, { id: userId });
            writes.push(userDel);
            deleted = userDel.count > 0;
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  async createSession(
    input: {
      userId: string;
      tokenHash: string;
      expiresAt: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<SessionRow> {
    const session: SessionRow = {
      id: `ses_${crypto.randomUUID()}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.sessions, session)], NOOP_FENCE, context);
    return session;
  }

  async getSessionUser(
    tokenHash: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<{ session: SessionRow; user: UserPublic } | undefined> {
    const q = query(SessionsTable).where((t) => eq(t.tokenHash, tokenHash));
    const rows = await this.chord.read(
      (exec) => this.#tables.sessions.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const session = rows[0] as SessionRow | undefined;
    if (!session) {
      return undefined;
    }
    if (session.expiresAt <= new Date().toISOString()) {
      await this.deleteSession(session.id, context).catch(() => undefined);
      return undefined;
    }
    const user = await this.getUserById(session.userId, context);
    if (!user) {
      return undefined;
    }
    return { session, user };
  }

  async deleteSession(sessionId: string, context: Context = BACKGROUND_CONTEXT): Promise<void> {
    await this.chord.commit(
      [deleteByKeyWrite(this.#tables.sessions, { id: sessionId })],
      NOOP_FENCE,
      context,
    );
  }

  async listInvites(context: Context = BACKGROUND_CONTEXT): Promise<InvitePublic[]> {
    const q = query(InvitesTable).orderBy((t) => t.createdAt, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.invites.select(exec, q.condition, q.order, 200, context),
      context,
    );
    return (rows as InviteRow[]).map(toInvitePublic);
  }

  async createInvite(
    input: {
      token: string;
      createdBy: string;
      canUseHubDocker: boolean;
      monthlyBudgetUsd?: number | null | undefined;
      note?: string | null | undefined;
      expiresAt: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<InvitePublic> {
    const cleanNote = input.note?.trim() || undefined;
    const row: InviteRow = {
      token: input.token,
      createdBy: input.createdBy,
      canUseHubDocker: input.canUseHubDocker,
      ...(input.monthlyBudgetUsd !== undefined && input.monthlyBudgetUsd !== null
        ? { monthlyBudgetUsd: input.monthlyBudgetUsd }
        : {}),
      ...(cleanNote !== undefined ? { note: cleanNote } : {}),
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.invites, row)], NOOP_FENCE, context);
    return toInvitePublic(row);
  }

  async deleteInvite(token: string, context: Context = BACKGROUND_CONTEXT): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const existing = await this.#tables.invites.get(step, [token], context);
            if (!existing) {
              return [];
            }
            const encodedKey = this.#tables.invites.definition.rows.key({ token }, 'delete');
            const count = await step.runCounted(this.#tables.invites.sql.delete, ...encodedKey.params);
            step.rows += count;
            deleted = count > 0;
            return [{ kind: 'delete', table: this.#tables.invites.sql.table, key: encodedKey.key, count }];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  async redeemInviteAndCreateUser(
    input: {
      token: string;
      username: string;
      passwordHash: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserPublic> {
    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomUUID()}`;
    const byUsername = query(UsersTable).where((t) => eq(t.username, input.username));
    let createdUser: UserPublic | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const inviteRaw = await this.#tables.invites.get(step, [input.token], context);
            const invite = inviteRaw as InviteRow | undefined;
            if (!invite || invite.usedBy !== undefined || invite.expiresAt <= now) {
              throw new StoreConflictError('Invalid or expired invite token.', 400);
            }

            const existingUsers = await this.#tables.users.select(
              step,
              byUsername.condition,
              byUsername.order,
              1,
              context,
            );
            if (existingUsers.length > 0) {
              throw new StoreConflictError('Username is already taken.', 409);
            }

            const updatedInvite: InviteRow = {
              ...invite,
              usedBy: userId,
              usedAt: now,
            };
            const user: UserRow = {
              id: userId,
              username: input.username,
              passwordHash: input.passwordHash,
              isAdmin: false,
              canUseHubDocker: invite.canUseHubDocker,
              ...(invite.monthlyBudgetUsd !== undefined
                ? { monthlyBudgetUsd: invite.monthlyBudgetUsd }
                : {}),
              createdAt: now,
            };
            const w1 = await this.#tables.invites.put(step, this.#tables.invites.encode(updatedInvite));
            const w2 = await this.#tables.users.put(step, this.#tables.users.encode(user));
            createdUser = toUserPublic(user);
            return [w1, w2];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!createdUser) {
      throw new Error('Failed to create user from invite.');
    }
    return createdUser;
  }

  // ---------------------------------------------------------------------------
  // API Keys (Sacred Zone #2: strict userId isolation, encryptedKey never leaked)
  // ---------------------------------------------------------------------------

  async listApiKeys(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApiKeySummary[]> {
    const q = query(ApiKeysTable).where((t) => eq(t.userId, userId));
    const rows = await this.chord.read(
      (exec) => this.#tables.apiKeys.select(exec, q.condition, q.order, 200, context),
      context,
    );
    return (rows as ApiKeyRow[]).map(toApiKeySummary);
  }

  async getEncryptedApiKey(
    userId: string,
    provider: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<{ id: string; encryptedKey: string } | undefined> {
    const q = query(ApiKeysTable).where((t) =>
      and(eq(t.userId, userId), eq(t.provider, provider)),
    );
    const rows = await this.chord.read(
      (exec) => this.#tables.apiKeys.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const row = rows[0] as ApiKeyRow | undefined;
    return row ? { id: row.id, encryptedKey: row.encryptedKey } : undefined;
  }

  async createApiKey(
    userId: string,
    input: {
      provider: string;
      label: string;
      encryptedKey: string;
      last4: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApiKeySummary> {
    const row: ApiKeyRow = {
      id: `key_${crypto.randomUUID()}`,
      userId,
      provider: input.provider,
      label: input.label,
      encryptedKey: input.encryptedKey,
      last4: input.last4,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.apiKeys, row)], NOOP_FENCE, context);
    return toApiKeySummary(row);
  }

  async deleteApiKey(
    userId: string,
    keyId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.apiKeys.get(step, [keyId], context);
            const row = raw as ApiKeyRow | undefined;
            if (!row || row.userId !== userId) {
              return [];
            }
            const encodedKey = this.#tables.apiKeys.definition.rows.key({ id: keyId }, 'delete');
            const count = await step.runCounted(this.#tables.apiKeys.sql.delete, ...encodedKey.params);
            step.rows += count;
            deleted = count > 0;
            return [{ kind: 'delete', table: this.#tables.apiKeys.sql.table, key: encodedKey.key, count }];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  // ---------------------------------------------------------------------------
  // Projects (strict userId + project_members isolation)
  // ---------------------------------------------------------------------------

  async listProjects(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectRecord[]> {
    const ownedQ = query(ProjectsTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.updatedAt, 'desc');
    const memberQ = query(ProjectMembersTable).where((t) => eq(t.userId, userId));

    const { owned, memberships } = await this.chord.readTransaction(async (exec) => {
      const ownedRows = await this.#tables.projects.select(
        exec,
        ownedQ.condition,
        ownedQ.order,
        200,
        context,
      );
      const memberRows = await this.#tables.projectMembers.select(
        exec,
        memberQ.condition,
        memberQ.order,
        200,
        context,
      );
      return {
        owned: ownedRows as ProjectRow[],
        memberships: memberRows as ProjectMemberRow[],
      };
    }, context);

    const byId = new Map<string, ProjectRecord>();
    for (const row of owned) {
      byId.set(row.id, toProjectRecord(row));
    }
    for (const member of memberships) {
      if (!byId.has(member.projectId)) {
        const raw = await this.chord.read(
          (exec) => this.#tables.projects.get(exec, [member.projectId], context),
          context,
        );
        if (raw) {
          byId.set(member.projectId, toProjectRecord(raw as ProjectRow));
        }
      }
    }

    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getProject(
    userId: string,
    projectId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.projects.get(exec, [projectId], context),
      context,
    );
    const project = raw as ProjectRow | undefined;
    if (!project) {
      return undefined;
    }
    if (project.userId === userId) {
      return toProjectRecord(project);
    }
    const memberQ = query(ProjectMembersTable).where((t) =>
      and(eq(t.projectId, projectId), eq(t.userId, userId)),
    );
    const members = await this.chord.read(
      (exec) => this.#tables.projectMembers.select(exec, memberQ.condition, memberQ.order, 1, context),
      context,
    );
    return members.length > 0 ? toProjectRecord(project) : undefined;
  }

  async getProjectBySlug(
    userId: string,
    slug: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectRecord | undefined> {
    const cleanSlug = slug.trim();
    if (!cleanSlug) {
      return undefined;
    }
    const q = query(ProjectsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.slug, cleanSlug)),
    );
    const rows = await this.chord.read(
      (exec) => this.#tables.projects.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const row = rows[0] as ProjectRow | undefined;
    return row ? toProjectRecord(row) : undefined;
  }

  async createProject(
    userId: string,
    input: {
      name: string;
      slug?: string | undefined;
      status?: 'active' | 'parked' | 'archived' | undefined;
      goal?: string | undefined;
      inScopeNow?: string | undefined;
      notNow?: string | undefined;
      workspacePath?: string | null | undefined;
      priority?: ProjectPriority | undefined;
      commitments?: string | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectRecord> {
    const now = new Date().toISOString();
    const cleanWorkspacePath = input.workspacePath?.trim() || undefined;
    const row: ProjectRow = {
      id: `prj_${crypto.randomUUID()}`,
      userId,
      slug: input.slug?.trim() || slugify(input.name),
      name: input.name,
      status: input.status ?? 'active',
      goal: input.goal ?? '',
      inScopeNow: input.inScopeNow ?? '',
      notNow: input.notNow ?? '',
      ...(cleanWorkspacePath !== undefined ? { workspacePath: cleanWorkspacePath } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.commitments !== undefined ? { commitments: input.commitments } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.chord.commit([putWrite(this.#tables.projects, row)], NOOP_FENCE, context);
    return toProjectRecord(row);
  }

  async updateProject(
    userId: string,
    projectId: string,
    patch: {
      name?: string | undefined;
      status?: 'active' | 'parked' | 'archived' | undefined;
      goal?: string | undefined;
      inScopeNow?: string | undefined;
      notNow?: string | undefined;
      workspacePath?: string | null | undefined;
      priority?: ProjectPriority | undefined;
      commitments?: string | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectRecord | undefined> {
    let updated: ProjectRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.projects.get(step, [projectId], context);
            const existing = raw as ProjectRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }
            const nextWorkspacePath =
              patch.workspacePath === undefined
                ? existing.workspacePath
                : patch.workspacePath === null
                  ? undefined
                  : patch.workspacePath.trim() || undefined;
            const nextPriority = patch.priority ?? existing.priority;
            const nextCommitments = patch.commitments ?? existing.commitments;
            const next: ProjectRow = {
              id: existing.id,
              userId: existing.userId,
              slug: existing.slug,
              name: patch.name ?? existing.name,
              status: patch.status ?? existing.status,
              goal: patch.goal ?? existing.goal,
              inScopeNow: patch.inScopeNow ?? existing.inScopeNow,
              notNow: patch.notNow ?? existing.notNow,
              ...(nextWorkspacePath !== undefined ? { workspacePath: nextWorkspacePath } : {}),
              ...(nextPriority !== undefined ? { priority: nextPriority } : {}),
              ...(nextCommitments !== undefined ? { commitments: nextCommitments } : {}),
              createdAt: existing.createdAt,
              updatedAt: new Date().toISOString(),
            };
            updated = toProjectRecord(next);
            return [await this.#tables.projects.put(step, this.#tables.projects.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async listProjectMembers(
    userId: string,
    projectId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectMemberRecord[]> {
    const project = await this.getProject(userId, projectId, context);
    if (!project) {
      throw new StoreNotFoundError('Project not found.');
    }
    const q = query(ProjectMembersTable).where((t) => eq(t.projectId, projectId));
    const rows = (await this.chord.read(
      (exec) => this.#tables.projectMembers.select(exec, q.condition, q.order, 200, context),
      context,
    )) as ProjectMemberRow[];

    const out: ProjectMemberRecord[] = [];
    for (const row of rows) {
      const user = await this.getUserById(row.userId, context);
      if (!user) {
        continue;
      }
      out.push({
        id: row.id,
        projectId: row.projectId,
        userId: row.userId,
        username: user.username,
        addedBy: row.addedBy,
        createdAt: row.createdAt,
      });
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async addProjectMember(
    ownerUserId: string,
    projectId: string,
    targetUserId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ProjectMemberRecord> {
    const targetUser = await this.getUserById(targetUserId, context);
    if (!targetUser) {
      throw new StoreNotFoundError('Target user not found.');
    }

    const q = query(ProjectMembersTable).where((t) =>
      and(eq(t.projectId, projectId), eq(t.userId, targetUserId)),
    );
    const now = new Date().toISOString();
    let created: ProjectMemberRecord | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawProj = await this.#tables.projects.get(step, [projectId], context);
            const project = rawProj as ProjectRow | undefined;
            if (!project) {
              throw new StoreNotFoundError('Project not found.');
            }
            if (project.userId !== ownerUserId) {
              const callerMemberQ = query(ProjectMembersTable).where((t) =>
                and(eq(t.projectId, projectId), eq(t.userId, ownerUserId)),
              );
              const callerMembers = await this.#tables.projectMembers.select(
                step,
                callerMemberQ.condition,
                callerMemberQ.order,
                1,
                context,
              );
              if (callerMembers.length === 0) {
                throw new StoreNotFoundError('Project not found.');
              }
              throw new StoreConflictError('Only the project owner can manage members.', 403);
            }
            if (project.userId === targetUserId) {
              throw new StoreConflictError('Project owner already has full access.', 409);
            }
            const existing = (await this.#tables.projectMembers.select(
              step,
              q.condition,
              q.order,
              1,
              context,
            )) as ProjectMemberRow[];
            if (existing[0]) {
              created = {
                id: existing[0].id,
                projectId: existing[0].projectId,
                userId: existing[0].userId,
                username: targetUser.username,
                addedBy: existing[0].addedBy,
                createdAt: existing[0].createdAt,
              };
              return [];
            }

            const row: ProjectMemberRow = {
              id: `pm_${crypto.randomUUID()}`,
              projectId,
              userId: targetUserId,
              addedBy: ownerUserId,
              createdAt: now,
            };
            created = {
              id: row.id,
              projectId: row.projectId,
              userId: row.userId,
              username: targetUser.username,
              addedBy: row.addedBy,
              createdAt: row.createdAt,
            };
            return [
              await this.#tables.projectMembers.put(
                step,
                this.#tables.projectMembers.encode(row),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!created) {
      throw new Error('Failed to add project member.');
    }
    return created;
  }

  async removeProjectMember(
    ownerUserId: string,
    projectId: string,
    targetUserId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    const q = query(ProjectMembersTable).where((t) =>
      and(eq(t.projectId, projectId), eq(t.userId, targetUserId)),
    );
    let deletedTotal = 0;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawProj = await this.#tables.projects.get(step, [projectId], context);
            const project = rawProj as ProjectRow | undefined;
            if (!project) {
              throw new StoreNotFoundError('Project not found.');
            }
            if (project.userId !== ownerUserId) {
              const callerMemberQ = query(ProjectMembersTable).where((t) =>
                and(eq(t.projectId, projectId), eq(t.userId, ownerUserId)),
              );
              const callerMembers = await this.#tables.projectMembers.select(
                step,
                callerMemberQ.condition,
                callerMemberQ.order,
                1,
                context,
              );
              if (callerMembers.length === 0) {
                throw new StoreNotFoundError('Project not found.');
              }
              throw new StoreConflictError('Only the project owner can manage members.', 403);
            }
            const rows = (await this.#tables.projectMembers.select(
              step,
              q.condition,
              q.order,
              50,
              context,
            )) as ProjectMemberRow[];
            const writes = [];
            for (const row of rows) {
              const encodedKey = this.#tables.projectMembers.definition.rows.key(
                { id: row.id },
                'delete',
              );
              const count = await step.runCounted(
                this.#tables.projectMembers.sql.delete,
                ...encodedKey.params,
              );
              step.rows += count;
              deletedTotal += count;
              writes.push({
                kind: 'delete' as const,
                table: this.#tables.projectMembers.sql.table,
                key: encodedKey.key,
                count,
              });
            }
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return deletedTotal > 0;
  }

  /**
   * Owner-only project delete: deletes the project and all project_members rows,
   * and detaches any threads (setting projectId = null) so chats are preserved.
   */
  async deleteProject(
    userId: string,
    projectId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    const membersQ = query(ProjectMembersTable).where((t) => eq(t.projectId, projectId));
    const threadsQ = query(ThreadsTable).where((t) => eq(t.projectId, projectId));
    const now = new Date().toISOString();
    let deleted = false;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawProj = await this.#tables.projects.get(step, [projectId], context);
            const project = rawProj as ProjectRow | undefined;
            if (!project) {
              return [];
            }
            if (project.userId !== userId) {
              const callerMemberQ = query(ProjectMembersTable).where((t) =>
                and(eq(t.projectId, projectId), eq(t.userId, userId)),
              );
              const callerMembers = await this.#tables.projectMembers.select(
                step,
                callerMemberQ.condition,
                callerMemberQ.order,
                1,
                context,
              );
              if (callerMembers.length === 0) {
                return [];
              }
              throw new StoreConflictError('Only the project owner can delete this project.', 403);
            }

            const writes = [];

            for (;;) {
              const threadRows = (await this.#tables.threads.select(
                step,
                threadsQ.condition,
                threadsQ.order,
                500,
                context,
              )) as ThreadRow[];
              if (threadRows.length === 0) {
                break;
              }
              for (const threadRow of threadRows) {
                const { projectId: _removed, ...rest } = threadRow;
                const detached: ThreadRow = {
                  ...rest,
                  updatedAt: now,
                };
                writes.push(
                  await this.#tables.threads.put(step, this.#tables.threads.encode(detached)),
                );
              }
            }

            for (;;) {
              const memberRows = (await this.#tables.projectMembers.select(
                step,
                membersQ.condition,
                membersQ.order,
                200,
                context,
              )) as ProjectMemberRow[];
              if (memberRows.length === 0) {
                break;
              }
              for (const memberRow of memberRows) {
                writes.push(
                  await deleteRowInStep(step, this.#tables.projectMembers, { id: memberRow.id }),
                );
              }
            }

            const projDel = await deleteRowInStep(step, this.#tables.projects, { id: projectId });
            writes.push(projDel);
            deleted = projDel.count > 0;
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return deleted;
  }

  // ---------------------------------------------------------------------------
  // Threads & ThreadEvents (strict userId isolation + atomic monotonic seq)
  // ---------------------------------------------------------------------------

  async listThreads(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadRecord[]> {
    const ownedQ = query(ThreadsTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.updatedAt, 'desc');
    const memberQ = query(ProjectMembersTable).where((t) => eq(t.userId, userId));
    const ownedProjectsQ = query(ProjectsTable).where((t) => eq(t.userId, userId));

    const { ownedThreads, memberships, ownedProjects } = await this.chord.readTransaction(
      async (exec) => {
        const threadRows = await this.#tables.threads.select(
          exec,
          ownedQ.condition,
          ownedQ.order,
          200,
          context,
        );
        const memberRows = await this.#tables.projectMembers.select(
          exec,
          memberQ.condition,
          memberQ.order,
          200,
          context,
        );
        const projectRows = await this.#tables.projects.select(
          exec,
          ownedProjectsQ.condition,
          ownedProjectsQ.order,
          200,
          context,
        );
        return {
          ownedThreads: threadRows as ThreadRow[],
          memberships: memberRows as ProjectMemberRow[],
          ownedProjects: projectRows as ProjectRow[],
        };
      },
      context,
    );

    const byId = new Map<string, ThreadRecord>();
    for (const row of ownedThreads) {
      byId.set(row.id, toThreadRecord(row));
    }

    const accessibleProjectIds = new Set<string>([
      ...memberships.map((m) => m.projectId),
      ...ownedProjects.map((p) => p.id),
    ]);

    for (const projectId of accessibleProjectIds) {
      const projThreadsQ = query(ThreadsTable).where((t) => eq(t.projectId, projectId));
      const projThreads = (await this.chord.read(
        (exec) =>
          this.#tables.threads.select(
            exec,
            projThreadsQ.condition,
            projThreadsQ.order,
            200,
            context,
          ),
        context,
      )) as ThreadRow[];
      for (const row of projThreads) {
        if (!byId.has(row.id)) {
          byId.set(row.id, toThreadRecord(row));
        }
      }
    }

    return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getThread(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.threads.get(exec, [threadId], context),
      context,
    );
    const row = raw as ThreadRow | undefined;
    if (!row) {
      return undefined;
    }
    if (row.userId === userId) {
      return toThreadRecord(row);
    }
    if (row.projectId) {
      const project = await this.getProject(userId, row.projectId, context);
      if (project) {
        return toThreadRecord(row);
      }
    }
    return undefined;
  }

  async getThreadWithInternal(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<{ thread: ThreadRecord; piConvId: string | undefined } | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.threads.get(exec, [threadId], context),
      context,
    );
    const row = raw as ThreadRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return { thread: toThreadRecord(row), piConvId: row.piConvId };
  }

  async createThread(
    userId: string,
    input: {
      id?: string | undefined;
      projectId?: string | null | undefined;
      piConvId?: string | undefined;
      title?: string | undefined;
      environmentId?: string | null | undefined;
      environmentLabel?: string | null | undefined;
      worktreePath?: string | null | undefined;
      agentEngine?: string | undefined;
      model?: string | undefined;
      mode?: AgentMode | undefined;
      permissionMode?: PermissionMode | undefined;
      status?: StatusKind | undefined;
      kickstartStep?: 1 | 2 | null | undefined;
      kickstartStep2Engine?: string | null | undefined;
      kickstartStep2Model?: string | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadRecord> {
    const now = new Date().toISOString();
    const row: ThreadRow = {
      id: input.id ?? `thr_${crypto.randomUUID()}`,
      userId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.piConvId ? { piConvId: input.piConvId } : {}),
      title: input.title ?? 'New chat',
      environmentId: input.environmentId ?? '',
      environmentLabel: input.environmentLabel ?? (input.environmentId ? input.environmentId : 'No Environment'),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
      agentEngine: input.agentEngine ?? 'pi',
      model: input.model ?? 'auto',
      mode: input.mode ?? 'ask',
      permissionMode: input.permissionMode ?? 'ask',
      status: input.status ?? 'finished',
      ...(input.kickstartStep === 1 || input.kickstartStep === 2
        ? { kickstartStep: input.kickstartStep }
        : {}),
      ...(input.kickstartStep2Engine ? { kickstartStep2Engine: input.kickstartStep2Engine } : {}),
      ...(input.kickstartStep2Model ? { kickstartStep2Model: input.kickstartStep2Model } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await this.chord.commit([putWrite(this.#tables.threads, row)], NOOP_FENCE, context);
    return toThreadRecord(row);
  }

  async updateThread(
    userId: string,
    threadId: string,
    patch: {
      title?: string | undefined;
      projectId?: string | null | undefined;
      piConvId?: string | undefined;
      environmentId?: string | null | undefined;
      environmentLabel?: string | null | undefined;
      worktreePath?: string | null | undefined;
      agentEngine?: string | undefined;
      model?: string | undefined;
      mode?: AgentMode | undefined;
      permissionMode?: PermissionMode | undefined;
      status?: StatusKind | undefined;
      kickstartStep?: 1 | 2 | null | undefined;
      kickstartStep2Engine?: string | null | undefined;
      kickstartStep2Model?: string | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadRecord | undefined> {
    let updated: ThreadRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.threads.get(step, [threadId], context);
            const existing = raw as ThreadRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }

            const nextProjectId =
              patch.projectId === undefined
                ? existing.projectId
                : patch.projectId === null
                  ? undefined
                  : patch.projectId;
            const nextPiConvId = patch.piConvId ?? existing.piConvId;
            const nextWorktreePath =
              patch.worktreePath === undefined
                ? existing.worktreePath
                : patch.worktreePath === null
                  ? undefined
                  : patch.worktreePath;
            const nextKickstartStep =
              patch.kickstartStep === undefined
                ? existing.kickstartStep
                : patch.kickstartStep === null
                  ? undefined
                  : patch.kickstartStep;
            const nextKickstartStep2Engine =
              patch.kickstartStep2Engine === undefined
                ? existing.kickstartStep2Engine
                : patch.kickstartStep2Engine === null
                  ? undefined
                  : patch.kickstartStep2Engine;
            const nextKickstartStep2Model =
              patch.kickstartStep2Model === undefined
                ? existing.kickstartStep2Model
                : patch.kickstartStep2Model === null
                  ? undefined
                  : patch.kickstartStep2Model;

            const next: ThreadRow = {
              id: existing.id,
              userId: existing.userId,
              ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
              ...(nextPiConvId !== undefined ? { piConvId: nextPiConvId } : {}),
              title: patch.title ?? existing.title,
              environmentId:
                patch.environmentId === undefined
                  ? existing.environmentId
                  : (patch.environmentId ?? ''),
              environmentLabel:
                patch.environmentLabel === undefined
                  ? existing.environmentLabel
                  : (patch.environmentLabel ?? ''),
              ...(nextWorktreePath !== undefined ? { worktreePath: nextWorktreePath } : {}),
              agentEngine: patch.agentEngine ?? existing.agentEngine,
              model: patch.model ?? existing.model,
              mode: patch.mode ?? existing.mode,
              permissionMode: patch.permissionMode ?? existing.permissionMode,
              status: patch.status ?? existing.status,
              ...(nextKickstartStep !== undefined ? { kickstartStep: nextKickstartStep } : {}),
              ...(nextKickstartStep2Engine !== undefined
                ? { kickstartStep2Engine: nextKickstartStep2Engine }
                : {}),
              ...(nextKickstartStep2Model !== undefined
                ? { kickstartStep2Model: nextKickstartStep2Model }
                : {}),
              createdAt: existing.createdAt,
              updatedAt: new Date().toISOString(),
            };
            updated = toThreadRecord(next);
            return [await this.#tables.threads.put(step, this.#tables.threads.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  /**
   * Permanently deletes a user-owned thread and all associated events, drafts,
   * approvals, artifacts, and share links.
   */
  async deleteThread(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    const eventsQ = query(ThreadEventsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const draftsQ = query(ThreadDraftsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const approvalsQ = query(ApprovalsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const artifactsQ = query(ArtifactsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const sharesQ = query(ShareLinksTable).where((t) =>
      and(eq(t.ownerUserId, userId), eq(t.threadId, threadId)),
    );

    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(step, [threadId], context);
            const threadRow = rawThread as ThreadRow | undefined;
            if (!threadRow || threadRow.userId !== userId) {
              return [];
            }

            const writes = [];

            for (;;) {
              const eventRows = (await this.#tables.threadEvents.select(
                step,
                eventsQ.condition,
                eventsQ.order,
                500,
                context,
              )) as ThreadEventRow[];
              if (eventRows.length === 0) {
                break;
              }
              for (const row of eventRows) {
                writes.push(await deleteRowInStep(step, this.#tables.threadEvents, { id: row.id }));
              }
            }

            const draftRows = (await this.#tables.threadDrafts.select(
              step,
              draftsQ.condition,
              draftsQ.order,
              50,
              context,
            )) as ThreadDraftRow[];
            for (const row of draftRows) {
              writes.push(await deleteRowInStep(step, this.#tables.threadDrafts, { id: row.id }));
            }

            const approvalRows = (await this.#tables.approvals.select(
              step,
              approvalsQ.condition,
              approvalsQ.order,
              500,
              context,
            )) as ApprovalRow[];
            for (const row of approvalRows) {
              writes.push(await deleteRowInStep(step, this.#tables.approvals, { id: row.id }));
            }

            const artifactRows = (await this.#tables.artifacts.select(
              step,
              artifactsQ.condition,
              artifactsQ.order,
              500,
              context,
            )) as ArtifactRow[];
            for (const row of artifactRows) {
              writes.push(await deleteRowInStep(step, this.#tables.artifacts, { id: row.id }));
            }

            const shareRows = (await this.#tables.shareLinks.select(
              step,
              sharesQ.condition,
              sharesQ.order,
              200,
              context,
            )) as ShareLinkRow[];
            for (const row of shareRows) {
              writes.push(
                await deleteRowInStep(step, this.#tables.shareLinks, { token: row.token }),
              );
            }

            const threadDel = await deleteRowInStep(step, this.#tables.threads, { id: threadId });
            writes.push(threadDel);
            deleted = threadDel.count > 0;
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return deleted;
  }

  async appendThreadEvent<TType extends ThreadEvent['type']>(
    userId: string,
    threadId: string,
    type: TType,
    payload: Extract<ThreadEvent, { type: TType }>['payload'],
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<Extract<ThreadEvent, { type: TType }>> {
    const now = new Date().toISOString();
    const maxQ = query(ThreadEventsTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.seq, 'desc');

    let appended: ThreadEvent | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(step, [threadId], context);
            const threadRow = rawThread as ThreadRow | undefined;
            if (!threadRow || threadRow.userId !== userId) {
              throw new StoreNotFoundError('Thread not found.');
            }
            const latest = await this.#tables.threadEvents.select(
              step,
              maxQ.condition,
              maxQ.order,
              1,
              context,
            );
            const latestSeq = (latest[0] as ThreadEventRow | undefined)?.seq ?? 0;
            const nextSeq = latestSeq + 1;

            const eventRow: ThreadEventRow = {
              id: `evt_${crypto.randomUUID()}`,
              threadId,
              userId,
              seq: nextSeq,
              timestamp: now,
              type,
              payloadJson: JSON.stringify(payload),
            };
            const w = await this.#tables.threadEvents.put(
              step,
              this.#tables.threadEvents.encode(eventRow),
            );
            appended = toThreadEvent(eventRow);
            return [w];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!appended) {
      throw new Error('Failed to append thread event.');
    }
    return appended as Extract<ThreadEvent, { type: TType }>;
  }

  async listThreadEvents(
    userId: string,
    threadId: string,
    afterSeq = 0,
    limit = 1000,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadEvent[]> {
    const thread = await this.getThread(userId, threadId, context);
    if (!thread) {
      return [];
    }
    const ownerUserId = thread.userId;
    const q = query(ThreadEventsTable)
      .where((t) =>
        afterSeq > 0
          ? and(eq(t.userId, ownerUserId), eq(t.threadId, threadId), gt(t.seq, afterSeq))
          : and(eq(t.userId, ownerUserId), eq(t.threadId, threadId)),
      )
      .orderBy((t) => t.seq, 'asc');
    const rows = await this.chord.read(
      (exec) => this.#tables.threadEvents.select(exec, q.condition, q.order, limit, context),
      context,
    );
    return (rows as ThreadEventRow[]).map(toThreadEvent);
  }

  async listUserEventsAfterSeq(
    userId: string,
    afterSeq: number,
    threadId: string | null = null,
    limit = 1000,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadEvent[]> {
    if (threadId !== null) {
      return this.listThreadEvents(userId, threadId, afterSeq, limit, context);
    }
    const q = query(ThreadEventsTable)
      .where((t) =>
        afterSeq > 0 ? and(eq(t.userId, userId), gt(t.seq, afterSeq)) : eq(t.userId, userId),
      )
      .orderBy((t) => t.seq, 'asc');
    const rows = await this.chord.read(
      (exec) => this.#tables.threadEvents.select(exec, q.condition, q.order, limit, context),
      context,
    );
    return (rows as ThreadEventRow[]).map(toThreadEvent);
  }

  async getLatestUserEventSeq(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<number> {
    const q = query(ThreadEventsTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.seq, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.threadEvents.select(exec, q.condition, q.order, 1, context),
      context,
    );
    return (rows[0] as ThreadEventRow | undefined)?.seq ?? 0;
  }

  /**
   * Deletes all thread events with `seq > maxSeq` for a user's thread (Paired Snapshot + Chat Rollback).
   */
  async deleteThreadEventsAfterSeq(
    userId: string,
    threadId: string,
    maxSeq: number,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<number> {
    const q = query(ThreadEventsTable)
      .where((t) =>
        and(eq(t.userId, userId), eq(t.threadId, threadId), gt(t.seq, maxSeq)),
      )
      .orderBy((t) => t.seq, 'asc');

    let deletedTotal = 0;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(step, [threadId], context);
            const threadRow = rawThread as ThreadRow | undefined;
            if (!threadRow || threadRow.userId !== userId) {
              throw new StoreNotFoundError('Thread not found.');
            }
            const writes = [];
            for (;;) {
              const rows = (await this.#tables.threadEvents.select(
                step,
                q.condition,
                q.order,
                500,
                context,
              )) as ThreadEventRow[];
              if (rows.length === 0) {
                break;
              }
              for (const row of rows) {
                const encodedKey = this.#tables.threadEvents.definition.rows.key(
                  { id: row.id },
                  'delete',
                );
                const count = await step.runCounted(
                  this.#tables.threadEvents.sql.delete,
                  ...encodedKey.params,
                );
                step.rows += count;
                deletedTotal += count;
                writes.push({
                  kind: 'delete' as const,
                  table: this.#tables.threadEvents.sql.table,
                  key: encodedKey.key,
                  count,
                });
              }
            }
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deletedTotal;
  }

  // ---------------------------------------------------------------------------
  // Thread Drafts (strict userId isolation, cross-device composer sync)
  // ---------------------------------------------------------------------------

  async getThreadDraft(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadDraftState | undefined> {
    const id = `${userId}:${threadId}`;
    const raw = await this.chord.read(
      (exec) => this.#tables.threadDrafts.get(exec, [id], context),
      context,
    );
    const row = raw as ThreadDraftRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return toThreadDraftState(row);
  }

  async saveThreadDraft(
    userId: string,
    threadId: string,
    input: { readonly text: string; readonly lastReadSeq?: number | undefined },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ThreadDraftState> {
    const id = `${userId}:${threadId}`;
    const now = new Date().toISOString();
    let saved: ThreadDraftState | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(step, [threadId], context);
            const threadRow = rawThread as ThreadRow | undefined;
            if (!threadRow || threadRow.userId !== userId) {
              throw new StoreNotFoundError('Thread not found.');
            }
            const existingRaw = await this.#tables.threadDrafts.get(step, [id], context);
            const existing = existingRaw as ThreadDraftRow | undefined;
            const nextRow: ThreadDraftRow = {
              id,
              userId,
              threadId,
              text: input.text,
              lastReadSeq: input.lastReadSeq ?? existing?.lastReadSeq ?? 0,
              updatedAt: now,
            };
            saved = toThreadDraftState(nextRow);
            return [
              await this.#tables.threadDrafts.put(
                step,
                this.#tables.threadDrafts.encode(nextRow),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!saved) {
      throw new Error('Failed to save thread draft.');
    }
    return saved;
  }

  // ---------------------------------------------------------------------------
  // VAPID Push Subscriptions (strict userId isolation)
  // ---------------------------------------------------------------------------

  async savePushSubscription(
    userId: string,
    sub: PushSubscriptionInput,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<PushSubscriptionSummary> {
    const q = query(PushSubsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.endpoint, sub.endpoint)),
    );
    const now = new Date().toISOString();
    let saved: PushSubscriptionSummary | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const existingRows = (await this.#tables.pushSubs.select(
              step,
              q.condition,
              q.order,
              1,
              context,
            )) as PushSubRow[];
            const existing = existingRows[0];
            const row: PushSubRow = {
              id: existing?.id ?? `psh_${crypto.randomUUID()}`,
              userId,
              endpoint: sub.endpoint,
              p256dh: sub.keys.p256dh,
              auth: sub.keys.auth,
              createdAt: existing?.createdAt ?? now,
            };
            saved = {
              id: row.id,
              endpoint: row.endpoint,
              createdAt: row.createdAt,
            };
            return [
              await this.#tables.pushSubs.put(step, this.#tables.pushSubs.encode(row)),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!saved) {
      throw new Error('Failed to save push subscription.');
    }
    return saved;
  }

  async listPushSubscriptions(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredPushSubscription[]> {
    const q = query(PushSubsTable).where((t) => eq(t.userId, userId));
    const rows = await this.chord.read(
      (exec) => this.#tables.pushSubs.select(exec, q.condition, q.order, 100, context),
      context,
    );
    return (rows as PushSubRow[]).map(toStoredPushSubscription);
  }

  async deletePushSubscription(
    userId: string,
    endpoint: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    const q = query(PushSubsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.endpoint, endpoint)),
    );
    let deletedTotal = 0;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rows = (await this.#tables.pushSubs.select(
              step,
              q.condition,
              q.order,
              50,
              context,
            )) as PushSubRow[];
            const writes = [];
            for (const row of rows) {
              if (row.userId !== userId) {
                continue;
              }
              const encodedKey = this.#tables.pushSubs.definition.rows.key(
                { id: row.id },
                'delete',
              );
              const count = await step.runCounted(
                this.#tables.pushSubs.sql.delete,
                ...encodedKey.params,
              );
              step.rows += count;
              deletedTotal += count;
              writes.push({
                kind: 'delete' as const,
                table: this.#tables.pushSubs.sql.table,
                key: encodedKey.key,
                count,
              });
            }
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return deletedTotal > 0;
  }

  // ---------------------------------------------------------------------------
  // Approvals (strict userId isolation + exact-call callHash binding)
  // ---------------------------------------------------------------------------

  async createApproval(
    userId: string,
    input: {
      id?: string | undefined;
      threadId: string;
      toolName: string;
      argsJson: string;
      callHash: string;
      reason: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApprovalRecord> {
    const row: ApprovalRow = {
      id: input.id ?? `apr_${crypto.randomUUID()}`,
      threadId: input.threadId,
      userId,
      toolName: input.toolName,
      argsJson: input.argsJson,
      callHash: input.callHash,
      reason: input.reason,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.approvals, row)], NOOP_FENCE, context);
    return toApprovalRecord(row);
  }

  async getApproval(
    userId: string,
    approvalId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApprovalRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.approvals.get(exec, [approvalId], context),
      context,
    );
    const row = raw as ApprovalRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return toApprovalRecord(row);
  }

  async listThreadApprovals(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApprovalRecord[]> {
    const q = query(ApprovalsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const rows = await this.chord.read(
      (exec) => this.#tables.approvals.select(exec, q.condition, q.order, 200, context),
      context,
    );
    return (rows as ApprovalRow[]).map(toApprovalRecord);
  }

  async resolveApproval(
    userId: string,
    approvalId: string,
    input: {
      decision: 'allow_once' | 'allow_session' | 'denied';
      denyReason?: string | undefined;
      expectedCallHash?: string | undefined;
      threadId?: string | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ApprovalRecord | undefined> {
    let resolved: ApprovalRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.approvals.get(step, [approvalId], context);
            const existing = raw as ApprovalRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }
            if (input.threadId && existing.threadId !== input.threadId) {
              return [];
            }
            if (
              input.expectedCallHash !== undefined &&
              input.expectedCallHash !== existing.callHash
            ) {
              throw new StoreConflictError('Approval callHash mismatch (arguments altered).', 409);
            }
            if (existing.status !== 'pending') {
              resolved = toApprovalRecord(existing);
              return [];
            }
            const next: ApprovalRow = {
              id: existing.id,
              threadId: existing.threadId,
              userId: existing.userId,
              toolName: existing.toolName,
              argsJson: existing.argsJson,
              callHash: existing.callHash,
              reason: existing.reason,
              status: input.decision,
              ...(input.denyReason !== undefined ? { denyReason: input.denyReason } : {}),
              createdAt: existing.createdAt,
              resolvedAt: new Date().toISOString(),
            };
            resolved = toApprovalRecord(next);
            return [await this.#tables.approvals.put(step, this.#tables.approvals.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return resolved;
  }

  // ---------------------------------------------------------------------------
  // Idempotent Mutations (per-user clientMutationId)
  // ---------------------------------------------------------------------------

  async getMutationResponse<T>(
    userId: string,
    clientMutationId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<T | undefined> {
    const q = query(MutationsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.clientMutationId, clientMutationId)),
    );
    const rows = await this.chord.read(
      (exec) => this.#tables.mutations.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const row = rows[0] as MutationRow | undefined;
    return row ? (JSON.parse(row.responseJson) as T) : undefined;
  }

  async saveMutationResponse(
    userId: string,
    clientMutationId: string,
    response: unknown,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    const row: MutationRow = {
      id: `mut_${crypto.randomUUID()}`,
      userId,
      clientMutationId,
      responseJson: JSON.stringify(response),
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.mutations, row)], NOOP_FENCE, context);
  }

  // ---------------------------------------------------------------------------
  // Runs Index (Sacred Zone #1: strictly userId scoped)
  // ---------------------------------------------------------------------------

  async insertRun(
    userId: string,
    entry: RunLogEntry,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    if (entry.userId !== userId) {
      throw new Error('RunLogEntry userId mismatch.');
    }
    const row: RunRow = {
      runId: entry.runId,
      userId,
      threadId: entry.threadId,
      timestamp: entry.timestamp,
      taskType: entry.taskType,
      agent: entry.agent,
      model: entry.model,
      environment: entry.environment,
      mode: entry.mode,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      tokensIn: Math.max(0, Math.round(entry.tokensIn)),
      tokensCacheRead: Math.max(0, Math.round(entry.tokensCacheRead)),
      tokensOut: Math.max(0, Math.round(entry.tokensOut)),
      costUsd: entry.costUsd,
      outcome: entry.outcome,
      verificationTier: entry.verificationTier,
      ...(entry.verifiedBy !== null ? { verifiedBy: entry.verifiedBy } : {}),
      lessonsJson: JSON.stringify(entry.lessonsApplied),
      ...(entry.projectId ? { projectId: entry.projectId } : {}),
      ...(entry.parentRunId ? { parentRunId: entry.parentRunId } : {}),
      ...(entry.depth !== undefined ? { depth: Math.max(0, Math.trunc(entry.depth)) } : {}),
    };
    await this.chord.commit([putWrite(this.#tables.runs, row)], NOOP_FENCE, context);
  }

  async recordRun(
    userId: string,
    entry: RunLogEntry,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    return this.insertRun(userId, entry, context);
  }

  async updateRunVerification(
    userId: string,
    runId: string,
    patch: {
      readonly outcome?: RunOutcome | undefined;
      readonly verificationTier: VerificationTier;
      readonly verifiedBy: string | null;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RunLogEntry | undefined> {
    let updated: RunLogEntry | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.runs.get(step, [runId], context);
            const existing = raw as RunRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }
            const next: RunRow = {
              runId: existing.runId,
              userId: existing.userId,
              threadId: existing.threadId,
              timestamp: existing.timestamp,
              taskType: existing.taskType,
              agent: existing.agent,
              model: existing.model,
              environment: existing.environment,
              mode: existing.mode,
              durationMs: existing.durationMs,
              tokensIn: existing.tokensIn,
              tokensCacheRead: existing.tokensCacheRead,
              tokensOut: existing.tokensOut,
              costUsd: existing.costUsd,
              outcome: patch.outcome ?? existing.outcome,
              verificationTier: patch.verificationTier,
              ...(patch.verifiedBy !== null ? { verifiedBy: patch.verifiedBy } : {}),
              lessonsJson: existing.lessonsJson,
              ...(existing.projectId !== undefined ? { projectId: existing.projectId } : {}),
              ...(existing.parentRunId !== undefined ? { parentRunId: existing.parentRunId } : {}),
              ...(existing.depth !== undefined ? { depth: existing.depth } : {}),
            };
            updated = toRunLogEntry(next);
            return [await this.#tables.runs.put(step, this.#tables.runs.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  // ---------------------------------------------------------------------------
  // Task Routes, Subscriptions & Custom Endpoints (strictly userId scoped)
  // ---------------------------------------------------------------------------

  async listTaskRoutes(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredTaskRoute[]> {
    const q = query(TaskRoutesTable).where((t) => eq(t.userId, userId));
    const rows = await this.chord.read(
      (exec) => this.#tables.taskRoutes.select(exec, q.condition, q.order, 200, context),
      context,
    );
    return (rows as TaskRouteRow[]).map(toStoredTaskRoute);
  }

  async upsertTaskRoute(
    userId: string,
    input: { readonly taskType: string; readonly agentEngine: string; readonly model: string },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredTaskRoute> {
    const row: TaskRouteRow = {
      id: `${userId}:${input.taskType}`,
      userId,
      taskType: input.taskType,
      agentEngine: input.agentEngine,
      model: input.model,
      updatedAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.taskRoutes, row)], NOOP_FENCE, context);
    return toStoredTaskRoute(row);
  }

  async listSubscriptions(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredSubscription[]> {
    const q = query(SubscriptionsTable).where((t) => eq(t.userId, userId));
    const rows = await this.chord.read(
      (exec) => this.#tables.subscriptions.select(exec, q.condition, q.order, 100, context),
      context,
    );
    return (rows as SubscriptionRow[]).map(toStoredSubscription);
  }

  async upsertSubscription(
    userId: string,
    input: {
      readonly engineKey: string;
      readonly label: string;
      readonly monthlyCostUsd: number;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredSubscription> {
    const row: SubscriptionRow = {
      id: `${userId}:${input.engineKey}`,
      userId,
      engineKey: input.engineKey,
      label: input.label,
      monthlyCostUsd: Math.max(0, input.monthlyCostUsd),
      updatedAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.subscriptions, row)], NOOP_FENCE, context);
    return toStoredSubscription(row);
  }

  async replaceSubscriptions(
    userId: string,
    items: readonly {
      readonly engineKey: string;
      readonly label: string;
      readonly monthlyCostUsd: number;
    }[],
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredSubscription[]> {
    const now = new Date().toISOString();
    const q = query(SubscriptionsTable).where((t) => eq(t.userId, userId));
    const nextRows: SubscriptionRow[] = items.map((item) => ({
      id: `${userId}:${item.engineKey}`,
      userId,
      engineKey: item.engineKey,
      label: item.label,
      monthlyCostUsd: Math.max(0, item.monthlyCostUsd),
      updatedAt: now,
    }));

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const existing = (await this.#tables.subscriptions.select(
              step,
              q.condition,
              q.order,
              200,
              context,
            )) as SubscriptionRow[];
            const writes = [];
            for (const row of existing) {
              const encodedKey = this.#tables.subscriptions.definition.rows.key(
                { id: row.id },
                'delete',
              );
              const count = await step.runCounted(
                this.#tables.subscriptions.sql.delete,
                ...encodedKey.params,
              );
              step.rows += count;
              writes.push({
                kind: 'delete' as const,
                table: this.#tables.subscriptions.sql.table,
                key: encodedKey.key,
                count,
              });
            }
            for (const row of nextRows) {
              writes.push(
                await this.#tables.subscriptions.put(
                  step,
                  this.#tables.subscriptions.encode(row),
                ),
              );
            }
            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    return nextRows.map(toStoredSubscription);
  }

  async listCustomEndpoints(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<CustomEndpointRecord[]> {
    const q = query(CustomEndpointsTable).where((t) => eq(t.userId, userId));
    const rows = await this.chord.read(
      (exec) => this.#tables.customEndpoints.select(exec, q.condition, q.order, 100, context),
      context,
    );
    return (rows as CustomEndpointRow[]).map(toCustomEndpointRecord);
  }

  async createCustomEndpoint(
    userId: string,
    input: {
      readonly name: string;
      readonly providerId: string;
      readonly baseUrl: string;
      readonly models: readonly string[];
      readonly encryptedKey?: string | undefined;
      readonly last4?: string | undefined;
      readonly isLocal: boolean;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<CustomEndpointRecord> {
    const existingQ = query(CustomEndpointsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.providerId, input.providerId)),
    );
    const now = new Date().toISOString();
    let created: CustomEndpointRecord | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const existing = await this.#tables.customEndpoints.select(
              step,
              existingQ.condition,
              existingQ.order,
              1,
              context,
            );
            if (existing.length > 0) {
              throw new StoreConflictError(
                `Custom endpoint with providerId '${input.providerId}' already exists.`,
                409,
              );
            }
            const row: CustomEndpointRow = {
              id: `end_${crypto.randomUUID()}`,
              userId,
              name: input.name,
              providerId: input.providerId,
              baseUrl: input.baseUrl,
              modelsJson: JSON.stringify(input.models),
              ...(input.encryptedKey !== undefined ? { encryptedKey: input.encryptedKey } : {}),
              ...(input.last4 !== undefined ? { last4: input.last4 } : {}),
              isLocal: input.isLocal,
              createdAt: now,
            };
            created = toCustomEndpointRecord(row);
            return [
              await this.#tables.customEndpoints.put(
                step,
                this.#tables.customEndpoints.encode(row),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!created) {
      throw new Error('Failed to create custom endpoint.');
    }
    return created;
  }

  async getCustomEndpointWithKey(
    userId: string,
    providerId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<{ endpoint: CustomEndpointRecord; encryptedKey: string | undefined } | undefined> {
    const q = query(CustomEndpointsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.providerId, providerId)),
    );
    const rows = await this.chord.read(
      (exec) => this.#tables.customEndpoints.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const row = rows[0] as CustomEndpointRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return {
      endpoint: toCustomEndpointRecord(row),
      encryptedKey: row.encryptedKey,
    };
  }

  async deleteCustomEndpoint(
    userId: string,
    endpointId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.customEndpoints.get(step, [endpointId], context);
            const row = raw as CustomEndpointRow | undefined;
            if (!row || row.userId !== userId) {
              return [];
            }
            const encodedKey = this.#tables.customEndpoints.definition.rows.key(
              { id: endpointId },
              'delete',
            );
            const count = await step.runCounted(
              this.#tables.customEndpoints.sql.delete,
              ...encodedKey.params,
            );
            step.rows += count;
            deleted = count > 0;
            return [
              {
                kind: 'delete',
                table: this.#tables.customEndpoints.sql.table,
                key: encodedKey.key,
                count,
              },
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  async listRuns(
    userId: string,
    limit = 50,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RunLogEntry[]> {
    const q = query(RunsTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.timestamp, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.runs.select(exec, q.condition, q.order, limit, context),
      context,
    );
    return (rows as RunRow[]).map(toRunLogEntry);
  }

  async listRunsSince(
    userId: string,
    sinceIso: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RunLogEntry[]> {
    const q = query(RunsTable)
      .where((t) => and(eq(t.userId, userId), gt(t.timestamp, sinceIso)))
      .orderBy((t) => t.timestamp, 'asc');
    const rows = await this.chord.read(
      (exec) => this.#tables.runs.select(exec, q.condition, q.order, 1000, context),
      context,
    );
    return (rows as RunRow[]).map(toRunLogEntry);
  }

  // ---------------------------------------------------------------------------
  // Outbound Workers, Pairings & Activity (Sacred Zone #4: strict userId isolation)
  // ---------------------------------------------------------------------------

  async createWorkerPairing(
    userId: string,
    input: { readonly id: string; readonly code: string; readonly expiresAt: string },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredWorkerPairing> {
    const row: WorkerPairingRow = {
      id: input.id,
      userId,
      code: input.code,
      status: 'waiting',
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.workerPairings, row)], NOOP_FENCE, context);
    return toStoredWorkerPairing(row);
  }

  async getPairingByCode(
    code: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredWorkerPairing | undefined> {
    const q = query(WorkerPairingsTable).where((t) => eq(t.code, code));
    const rows = await this.chord.read(
      (exec) => this.#tables.workerPairings.select(exec, q.condition, q.order, 1, context),
      context,
    );
    const row = rows[0] as WorkerPairingRow | undefined;
    return row ? toStoredWorkerPairing(row) : undefined;
  }

  async getWorkerPairing(
    userId: string,
    id: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredWorkerPairing | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.workerPairings.get(exec, [id], context),
      context,
    );
    const row = raw as WorkerPairingRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return toStoredWorkerPairing(row);
  }

  async updateWorkerPairing(
    id: string,
    patch: {
      readonly status?: WorkerPairingSession['status'] | undefined;
      readonly pendingWorker?: WorkerPairingSession['pendingWorker'] | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<StoredWorkerPairing | undefined> {
    let updated: StoredWorkerPairing | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.workerPairings.get(step, [id], context);
            const existing = raw as WorkerPairingRow | undefined;
            if (!existing) {
              return [];
            }
            const nextPendingJson =
              patch.pendingWorker === undefined
                ? existing.pendingWorkerJson
                : patch.pendingWorker === null
                  ? undefined
                  : JSON.stringify(patch.pendingWorker);
            const next: WorkerPairingRow = {
              id: existing.id,
              userId: existing.userId,
              code: existing.code,
              status: patch.status ?? existing.status,
              expiresAt: existing.expiresAt,
              ...(nextPendingJson !== undefined ? { pendingWorkerJson: nextPendingJson } : {}),
              createdAt: existing.createdAt,
            };
            updated = toStoredWorkerPairing(next);
            return [
              await this.#tables.workerPairings.put(
                step,
                this.#tables.workerPairings.encode(next),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async createWorker(
    userId: string,
    worker: {
      readonly id: string;
      readonly name: string;
      readonly kind: WorkerRecord['kind'];
      readonly platform: string;
      readonly rootPath: string;
      readonly publicKeyPem: string;
      readonly fingerprint: string;
      readonly status: WorkerConnectionState;
      readonly lastSeenAt?: string | null | undefined;
      readonly localPolicy: WorkerLocalPolicySummary;
      readonly permissions: WorkerHubPermissions;
      readonly acpAgents: DetectedAcpAgent[];
      readonly mcpServers: BridgedMcpServerSummary[];
      readonly dockerContainerId?: string | null | undefined;
      readonly dockerContainerState?: WorkerRecord['dockerContainerState'] | undefined;
      readonly createdAt?: string | undefined;
      readonly revokedAt?: string | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord> {
    const now = worker.createdAt ?? new Date().toISOString();
    const row: WorkerRow = {
      id: worker.id,
      userId,
      name: worker.name,
      kind: worker.kind,
      platform: worker.platform,
      rootPath: worker.rootPath,
      publicKeyPem: worker.publicKeyPem,
      fingerprint: worker.fingerprint,
      status: worker.status,
      ...(worker.lastSeenAt ? { lastSeenAt: worker.lastSeenAt } : {}),
      localPolicyJson: JSON.stringify(worker.localPolicy),
      permissionsJson: JSON.stringify(worker.permissions),
      acpAgentsJson: JSON.stringify(worker.acpAgents),
      mcpServersJson: JSON.stringify(worker.mcpServers),
      ...(worker.dockerContainerId ? { dockerContainerId: worker.dockerContainerId } : {}),
      ...(worker.dockerContainerState
        ? { dockerContainerState: worker.dockerContainerState }
        : {}),
      createdAt: now,
      ...(worker.revokedAt ? { revokedAt: worker.revokedAt } : {}),
    };
    await this.chord.commit([putWrite(this.#tables.workers, row)], NOOP_FENCE, context);
    return toWorkerRecord(row);
  }

  async listWorkers(
    userId: string,
    includeRevoked = false,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord[]> {
    const q = query(WorkersTable)
      .where((t) => eq(t.userId, userId))
      .orderBy((t) => t.createdAt, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.workers.select(exec, q.condition, q.order, 200, context),
      context,
    );
    const records = (rows as WorkerRow[]).map(toWorkerRecord);
    return includeRevoked ? records : records.filter((w) => w.status !== 'revoked' && w.revokedAt === null);
  }

  async getWorker(
    userId: string,
    workerId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.workers.get(exec, [workerId], context),
      context,
    );
    const row = raw as WorkerRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return toWorkerRecord(row);
  }

  /**
   * Internal lookup used ONLY during `/ws/worker` Ed25519 challenge-response auth
   * before `userId` is authenticated via pinned public key signature verification.
   */
  async getWorkerByIdInternal(
    workerId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.workers.get(exec, [workerId], context),
      context,
    );
    const row = raw as WorkerRow | undefined;
    return row ? toWorkerRecord(row) : undefined;
  }

  async updateWorker(
    userId: string,
    workerId: string,
    patch: {
      readonly name?: string | undefined;
      readonly kind?: WorkerRecord['kind'] | undefined;
      readonly platform?: string | undefined;
      readonly rootPath?: string | undefined;
      readonly status?: WorkerConnectionState | undefined;
      readonly lastSeenAt?: string | null | undefined;
      readonly localPolicy?: WorkerLocalPolicySummary | undefined;
      readonly permissions?: WorkerHubPermissions | undefined;
      readonly acpAgents?: DetectedAcpAgent[] | undefined;
      readonly mcpServers?: BridgedMcpServerSummary[] | undefined;
      readonly dockerContainerId?: string | null | undefined;
      readonly dockerContainerState?: WorkerRecord['dockerContainerState'] | undefined;
      readonly revokedAt?: string | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord | undefined> {
    let updated: WorkerRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.workers.get(step, [workerId], context);
            const existing = raw as WorkerRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }
            const nextLastSeenAt =
              patch.lastSeenAt === undefined
                ? existing.lastSeenAt
                : patch.lastSeenAt === null
                  ? undefined
                  : patch.lastSeenAt;
            const nextRevokedAt =
              patch.revokedAt === undefined
                ? existing.revokedAt
                : patch.revokedAt === null
                  ? undefined
                  : patch.revokedAt;
            const nextDockerContainerId =
              patch.dockerContainerId === undefined
                ? existing.dockerContainerId
                : patch.dockerContainerId === null
                  ? undefined
                  : patch.dockerContainerId;
            const nextDockerContainerState =
              patch.dockerContainerState === undefined
                ? existing.dockerContainerState
                : patch.dockerContainerState === null
                  ? undefined
                  : patch.dockerContainerState;

            const next: WorkerRow = {
              id: existing.id,
              userId: existing.userId,
              name: patch.name ?? existing.name,
              kind: patch.kind ?? existing.kind,
              platform: patch.platform ?? existing.platform,
              rootPath: patch.rootPath ?? existing.rootPath,
              publicKeyPem: existing.publicKeyPem,
              fingerprint: existing.fingerprint,
              status: patch.status ?? existing.status,
              ...(nextLastSeenAt !== undefined ? { lastSeenAt: nextLastSeenAt } : {}),
              localPolicyJson:
                patch.localPolicy !== undefined
                  ? JSON.stringify(patch.localPolicy)
                  : existing.localPolicyJson,
              permissionsJson:
                patch.permissions !== undefined
                  ? JSON.stringify(patch.permissions)
                  : existing.permissionsJson,
              acpAgentsJson:
                patch.acpAgents !== undefined
                  ? JSON.stringify(patch.acpAgents)
                  : existing.acpAgentsJson,
              mcpServersJson:
                patch.mcpServers !== undefined
                  ? JSON.stringify(patch.mcpServers)
                  : existing.mcpServersJson,
              ...(nextDockerContainerId !== undefined
                ? { dockerContainerId: nextDockerContainerId }
                : {}),
              ...(nextDockerContainerState !== undefined
                ? { dockerContainerState: nextDockerContainerState }
                : {}),
              createdAt: existing.createdAt,
              ...(nextRevokedAt !== undefined ? { revokedAt: nextRevokedAt } : {}),
            };
            updated = toWorkerRecord(next);
            return [await this.#tables.workers.put(step, this.#tables.workers.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async revokeWorker(
    userId: string,
    workerId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerRecord | undefined> {
    const now = new Date().toISOString();
    let updated: WorkerRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.workers.get(step, [workerId], context);
            const existing = raw as WorkerRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }
            const next: WorkerRow = {
              ...existing,
              status: 'revoked',
              revokedAt: existing.revokedAt ?? now,
            };
            updated = toWorkerRecord(next);
            return [await this.#tables.workers.put(step, this.#tables.workers.encode(next))];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async appendWorkerActivity(
    entry: WorkerActivityEntry,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<void> {
    const row: WorkerActivityRow = {
      id: entry.id,
      workerId: entry.workerId,
      workerName: entry.workerName,
      userId: entry.userId,
      timestamp: entry.timestamp,
      agent: entry.agent,
      kind: entry.kind,
      details: entry.details,
      result: entry.result,
      ...(entry.durationMs !== null ? { durationMs: Math.max(0, Math.round(entry.durationMs)) } : {}),
      allowed: entry.allowed,
      ...(entry.opId !== undefined ? { opId: entry.opId } : {}),
    };
    await this.chord.commit([putWrite(this.#tables.workerActivity, row)], NOOP_FENCE, context);
  }

  async listWorkerActivity(
    userId: string,
    options: { readonly workerId?: string | undefined; readonly limit?: number | undefined } = {},
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<WorkerActivityEntry[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
    const q = query(WorkerActivityTable)
      .where((t) =>
        options.workerId
          ? and(eq(t.userId, userId), eq(t.workerId, options.workerId))
          : eq(t.userId, userId),
      )
      .orderBy((t) => t.timestamp, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.workerActivity.select(exec, q.condition, q.order, limit, context),
      context,
    );
    return (rows as WorkerActivityRow[]).map(toWorkerActivityEntry);
  }

  // ---------------------------------------------------------------------------
  // Artifacts & MCP Apps (strict userId isolation + immutable version history)
  // ---------------------------------------------------------------------------

  async upsertArtifact(
    userId: string,
    threadId: string,
    input: {
      readonly artifactId?: string | undefined;
      readonly title: string;
      readonly kind: ArtifactKind;
      readonly content: string;
      readonly mimeType?: string | undefined;
      readonly sourceLabel?: string | undefined;
      readonly mcpAppUri?: string | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ArtifactRecord> {
    const now = new Date().toISOString();
    const effectiveMime = input.mimeType?.trim() || defaultMimeTypeForKind(input.kind);
    const effectiveSource = input.sourceLabel?.trim() || 'Cake';
    let saved: ArtifactRecord | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(step, [threadId], context);
            const thread = rawThread as ThreadRow | undefined;
            if (!thread || thread.userId !== userId) {
              throw new StoreNotFoundError('Thread not found.');
            }

            let existing: ArtifactRow | undefined;
            if (input.artifactId) {
              const rawArt = await this.#tables.artifacts.get(
                step,
                [input.artifactId],
                context,
              );
              const candidate = rawArt as ArtifactRow | undefined;
              if (candidate) {
                if (candidate.userId !== userId || candidate.threadId !== threadId) {
                  throw new StoreNotFoundError('Artifact not found.');
                }
                existing = candidate;
              }
            }

            if (existing) {
              const prevVersions = JSON.parse(
                existing.versionsJson,
              ) as ArtifactVersionRecord[];
              const nextVersion = existing.latestVersion + 1;
              const nextVersions: ArtifactVersionRecord[] = [
                ...prevVersions,
                {
                  version: nextVersion,
                  content: input.content,
                  mimeType: effectiveMime,
                  createdAt: now,
                },
              ];
              const nextMcpAppUri =
                input.mcpAppUri !== undefined ? input.mcpAppUri : existing.mcpAppUri;
              const nextRow: ArtifactRow = {
                id: existing.id,
                threadId: existing.threadId,
                userId: existing.userId,
                title: input.title,
                kind: input.kind,
                sourceLabel: effectiveSource,
                ...(nextMcpAppUri !== undefined ? { mcpAppUri: nextMcpAppUri } : {}),
                latestVersion: nextVersion,
                versionsJson: JSON.stringify(nextVersions),
                createdAt: existing.createdAt,
                updatedAt: now,
              };
              saved = toArtifactRecord(nextRow);
              return [
                await this.#tables.artifacts.put(
                  step,
                  this.#tables.artifacts.encode(nextRow),
                ),
              ];
            }

            const newId = input.artifactId?.trim() || `art_${crypto.randomUUID()}`;
            const initialVersions: ArtifactVersionRecord[] = [
              {
                version: 1,
                content: input.content,
                mimeType: effectiveMime,
                createdAt: now,
              },
            ];
            const row: ArtifactRow = {
              id: newId,
              threadId,
              userId,
              title: input.title,
              kind: input.kind,
              sourceLabel: effectiveSource,
              ...(input.mcpAppUri !== undefined ? { mcpAppUri: input.mcpAppUri } : {}),
              latestVersion: 1,
              versionsJson: JSON.stringify(initialVersions),
              createdAt: now,
              updatedAt: now,
            };
            saved = toArtifactRecord(row);
            return [
              await this.#tables.artifacts.put(step, this.#tables.artifacts.encode(row)),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!saved) {
      throw new Error('Failed to upsert artifact.');
    }
    return saved;
  }

  async listThreadArtifacts(
    userId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ArtifactRecord[]> {
    const q = query(ArtifactsTable).where((t) =>
      and(eq(t.userId, userId), eq(t.threadId, threadId)),
    );
    const rows = (await this.chord.read(
      (exec) => this.#tables.artifacts.select(exec, q.condition, q.order, 200, context),
      context,
    )) as ArtifactRow[];
    return rows
      .map(toArtifactRecord)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getArtifact(
    userId: string,
    artifactId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ArtifactRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.artifacts.get(exec, [artifactId], context),
      context,
    );
    const row = raw as ArtifactRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return toArtifactRecord(row);
  }

  // ---------------------------------------------------------------------------
  // Public Share Links (Sacred Zones #2 & #3: strict ownerUserId isolation)
  // ---------------------------------------------------------------------------

  async createShareLink(
    ownerUserId: string,
    input: {
      readonly token: string;
      readonly targetType: 'thread' | 'artifact';
      readonly threadId: string;
      readonly artifactId?: string | null | undefined;
      readonly mode: ShareMode;
      readonly scope: ShareScope;
      readonly expiresAt?: string | null | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord> {
    const now = new Date().toISOString();
    let created: ShareLinkRecord | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawThread = await this.#tables.threads.get(
              step,
              [input.threadId],
              context,
            );
            const thread = rawThread as ThreadRow | undefined;
            if (!thread || thread.userId !== ownerUserId) {
              throw new StoreNotFoundError('Thread not found.');
            }
            if (input.artifactId) {
              const rawArt = await this.#tables.artifacts.get(
                step,
                [input.artifactId],
                context,
              );
              const artifact = rawArt as ArtifactRow | undefined;
              if (
                !artifact ||
                artifact.userId !== ownerUserId ||
                artifact.threadId !== input.threadId
              ) {
                throw new StoreNotFoundError('Artifact not found.');
              }
            }

            const row: ShareLinkRow = {
              token: input.token,
              targetType: input.targetType,
              threadId: input.threadId,
              ...(input.artifactId ? { artifactId: input.artifactId } : {}),
              ownerUserId,
              mode: input.mode,
              scopeJson: JSON.stringify(normalizeShareScope(input.scope)),
              ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
              createdAt: now,
              updatedAt: now,
            };
            created = toShareLinkRecord(row);
            return [
              await this.#tables.shareLinks.put(step, this.#tables.shareLinks.encode(row)),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!created) {
      throw new Error('Failed to create share link.');
    }
    return created;
  }

  async listOwnerShareLinks(
    ownerUserId: string,
    includeRevoked = false,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord[]> {
    const q = query(ShareLinksTable).where((t) => eq(t.ownerUserId, ownerUserId));
    const rows = (await this.chord.read(
      (exec) => this.#tables.shareLinks.select(exec, q.condition, q.order, 200, context),
      context,
    )) as ShareLinkRow[];
    const records = rows
      .map(toShareLinkRecord)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return includeRevoked ? records : records.filter((r) => r.revokedAt === null);
  }

  async getThreadShareLink(
    ownerUserId: string,
    threadId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord | undefined> {
    const q = query(ShareLinksTable).where((t) =>
      and(eq(t.ownerUserId, ownerUserId), eq(t.threadId, threadId)),
    );
    const rows = (await this.chord.read(
      (exec) => this.#tables.shareLinks.select(exec, q.condition, q.order, 50, context),
      context,
    )) as ShareLinkRow[];
    const now = new Date().toISOString();
    const active = rows
      .map(toShareLinkRecord)
      .filter((r) => r.revokedAt === null && (r.expiresAt === null || r.expiresAt > now))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return active[0];
  }

  /**
   * Internal token lookup used ONLY for public `/s/:token` and `/api/public/s/:token` routes.
   * Callers MUST verify `revokedAt === null` and `expiresAt` and return identical 404 on failure.
   */
  async getShareLinkByTokenInternal(
    token: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.shareLinks.get(exec, [token], context),
      context,
    );
    const row = raw as ShareLinkRow | undefined;
    return row ? toShareLinkRecord(row) : undefined;
  }

  async updateShareLink(
    ownerUserId: string,
    token: string,
    patch: {
      readonly mode?: ShareMode | undefined;
      readonly scope?:
        | {
            readonly artifacts?: boolean | undefined;
            readonly toolCalls?: boolean | undefined;
            readonly subagents?: boolean | undefined;
          }
        | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord | undefined> {
    let updated: ShareLinkRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.shareLinks.get(step, [token], context);
            const existing = raw as ShareLinkRow | undefined;
            if (!existing || existing.ownerUserId !== ownerUserId || existing.revokedAt !== undefined) {
              return [];
            }
            const currentScope = JSON.parse(existing.scopeJson) as Partial<ShareScope>;
            const nextScope: ShareScope = {
              artifacts: patch.scope?.artifacts ?? currentScope.artifacts === true,
              toolCalls: patch.scope?.toolCalls ?? currentScope.toolCalls === true,
              subagents: patch.scope?.subagents ?? currentScope.subagents === true,
            };
            const next: ShareLinkRow = {
              ...existing,
              mode: patch.mode ?? existing.mode,
              scopeJson: JSON.stringify(nextScope),
              updatedAt: new Date().toISOString(),
            };
            updated = toShareLinkRecord(next);
            return [
              await this.#tables.shareLinks.put(
                step,
                this.#tables.shareLinks.encode(next),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async revokeShareLink(
    ownerUserId: string,
    token: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<ShareLinkRecord | undefined> {
    const now = new Date().toISOString();
    let revoked: ShareLinkRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.shareLinks.get(step, [token], context);
            const existing = raw as ShareLinkRow | undefined;
            if (!existing || existing.ownerUserId !== ownerUserId) {
              return [];
            }
            const next: ShareLinkRow = {
              ...existing,
              revokedAt: existing.revokedAt ?? now,
              updatedAt: now,
            };
            revoked = toShareLinkRecord(next);
            return [
              await this.#tables.shareLinks.put(
                step,
                this.#tables.shareLinks.encode(next),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return revoked;
  }
  // ---------------------------------------------------------------------------
  // Remote HTTP MCP Servers (strict userId isolation, encrypted bearer token)
  // ---------------------------------------------------------------------------

  async listRemoteMcpServers(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RemoteMcpServerRecord[]> {
    const q = query(RemoteMcpServersTable).where((t) => eq(t.userId, userId));
    const rows = (await this.chord.read(
      (exec) => this.#tables.remoteMcpServers.select(exec, q.condition, q.order, 100, context),
      context,
    )) as RemoteMcpServerRow[];
    return rows
      .map(toRemoteMcpServerRecord)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getRemoteMcpServerWithToken(
    userId: string,
    serverId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<{ server: RemoteMcpServerRecord; encryptedAuthToken: string | undefined } | undefined> {
    const raw = await this.chord.read(
      (exec) => this.#tables.remoteMcpServers.get(exec, [serverId], context),
      context,
    );
    const row = raw as RemoteMcpServerRow | undefined;
    if (!row || row.userId !== userId) {
      return undefined;
    }
    return {
      server: toRemoteMcpServerRecord(row),
      encryptedAuthToken: row.encryptedAuthToken,
    };
  }

  async createRemoteMcpServer(
    userId: string,
    input: {
      readonly name: string;
      readonly url: string;
      readonly enabled?: boolean | undefined;
      readonly encryptedAuthToken?: string | undefined;
      readonly last4?: string | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RemoteMcpServerRecord> {
    const now = new Date().toISOString();
    const row: RemoteMcpServerRow = {
      id: `mcp_${crypto.randomUUID()}`,
      userId,
      name: input.name,
      url: input.url,
      enabled: input.enabled ?? true,
      ...(input.encryptedAuthToken !== undefined
        ? { encryptedAuthToken: input.encryptedAuthToken }
        : {}),
      ...(input.last4 !== undefined ? { last4: input.last4 } : {}),
      lastStatus: 'unknown',
      toolCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.chord.commit([putWrite(this.#tables.remoteMcpServers, row)], NOOP_FENCE, context);
    return toRemoteMcpServerRecord(row);
  }

  async updateRemoteMcpServer(
    userId: string,
    serverId: string,
    patch: {
      readonly name?: string | undefined;
      readonly url?: string | undefined;
      readonly enabled?: boolean | undefined;
      readonly encryptedAuthToken?: string | null | undefined;
      readonly last4?: string | null | undefined;
      readonly lastStatus?: 'unknown' | 'online' | 'error' | undefined;
      readonly lastError?: string | null | undefined;
      readonly toolCount?: number | undefined;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<RemoteMcpServerRecord | undefined> {
    let updated: RemoteMcpServerRecord | undefined;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.remoteMcpServers.get(step, [serverId], context);
            const existing = raw as RemoteMcpServerRow | undefined;
            if (!existing || existing.userId !== userId) {
              return [];
            }

            const nextToken =
              patch.encryptedAuthToken === undefined
                ? existing.encryptedAuthToken
                : patch.encryptedAuthToken === null
                  ? undefined
                  : patch.encryptedAuthToken;
            const nextLast4 =
              patch.last4 === undefined
                ? existing.last4
                : patch.last4 === null
                  ? undefined
                  : patch.last4;
            const nextLastError =
              patch.lastError === undefined
                ? existing.lastError
                : patch.lastError === null
                  ? undefined
                  : patch.lastError;

            const next: RemoteMcpServerRow = {
              id: existing.id,
              userId: existing.userId,
              name: patch.name ?? existing.name,
              url: patch.url ?? existing.url,
              enabled: patch.enabled ?? existing.enabled,
              ...(nextToken !== undefined ? { encryptedAuthToken: nextToken } : {}),
              ...(nextLast4 !== undefined ? { last4: nextLast4 } : {}),
              lastStatus: patch.lastStatus ?? existing.lastStatus,
              ...(nextLastError !== undefined ? { lastError: nextLastError } : {}),
              toolCount: patch.toolCount ?? existing.toolCount,
              createdAt: existing.createdAt,
              updatedAt: new Date().toISOString(),
            };
            updated = toRemoteMcpServerRecord(next);
            return [
              await this.#tables.remoteMcpServers.put(
                step,
                this.#tables.remoteMcpServers.encode(next),
              ),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return updated;
  }

  async deleteRemoteMcpServer(
    userId: string,
    serverId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.remoteMcpServers.get(step, [serverId], context);
            const row = raw as RemoteMcpServerRow | undefined;
            if (!row || row.userId !== userId) {
              return [];
            }
            const res = await deleteRowInStep(step, this.#tables.remoteMcpServers, {
              id: serverId,
            });
            deleted = res.count > 0;
            return [res];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  // ---------------------------------------------------------------------------
  // Admin Control Plane: Password Resets, Audit Log, Hub Shared Keys & Spend
  // ---------------------------------------------------------------------------

  async createPasswordReset(
    input: {
      readonly token: string;
      readonly userId: string;
      readonly createdBy: string;
      readonly expiresAt: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<PasswordResetRow> {
    const row: PasswordResetRow = {
      token: input.token,
      userId: input.userId,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.passwordResets, row)], NOOP_FENCE, context);
    return row;
  }

  async redeemPasswordReset(
    token: string,
    newPasswordHash: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<UserPublic> {
    const now = new Date().toISOString();
    let updatedUser: UserPublic | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const rawReset = await this.#tables.passwordResets.get(step, [token], context);
            const reset = rawReset as PasswordResetRow | undefined;
            if (!reset || reset.usedAt !== undefined || reset.expiresAt <= now) {
              throw new StoreConflictError('Invalid or expired password reset token.', 400);
            }

            const rawUser = await this.#tables.users.get(step, [reset.userId], context);
            const user = rawUser as UserRow | undefined;
            if (!user) {
              throw new StoreConflictError('User account no longer exists.', 404);
            }
            if (user.disabled) {
              throw new StoreConflictError('This account has been disabled by an administrator.', 403);
            }

            const nextReset: PasswordResetRow = { ...reset, usedAt: now };
            const nextUser: UserRow = { ...user, passwordHash: newPasswordHash };
            updatedUser = toUserPublic(nextUser);

            const writes = [
              await this.#tables.passwordResets.put(
                step,
                this.#tables.passwordResets.encode(nextReset),
              ),
              await this.#tables.users.put(step, this.#tables.users.encode(nextUser)),
            ];

            const sessionsQ = query(SessionsTable).where((t) => eq(t.userId, user.id));
            const sessions = (await this.#tables.sessions.select(
              step,
              sessionsQ.condition,
              sessionsQ.order,
              500,
              context,
            )) as SessionRow[];
            for (const s of sessions) {
              writes.push(await deleteRowInStep(step, this.#tables.sessions, { id: s.id }));
            }

            return writes;
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!updatedUser) {
      throw new Error('Failed to redeem password reset.');
    }
    return updatedUser;
  }

  async recordAdminAudit(
    input: {
      readonly actorUserId: string;
      readonly actorUsername: string;
      readonly targetUserId?: string | null | undefined;
      readonly targetUsername?: string | null | undefined;
      readonly action: string;
      readonly detail: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<AdminAuditEntry> {
    const row: AdminAuditRow = {
      id: `aud_${crypto.randomUUID()}`,
      actorUserId: input.actorUserId,
      actorUsername: input.actorUsername,
      ...(input.targetUserId ? { targetUserId: input.targetUserId } : {}),
      ...(input.targetUsername ? { targetUsername: input.targetUsername } : {}),
      action: input.action,
      detail: input.detail,
      createdAt: new Date().toISOString(),
    };
    await this.chord.commit([putWrite(this.#tables.adminAudit, row)], NOOP_FENCE, context);
    return toAdminAuditEntry(row);
  }

  async listAdminAudit(
    limit = 100,
    targetUserId?: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<AdminAuditEntry[]> {
    const capped = Math.max(1, Math.min(limit, 500));
    const q = targetUserId
      ? query(AdminAuditTable)
          .where((t) => eq(t.targetUserId, targetUserId))
          .orderBy((t) => t.createdAt, 'desc')
      : query(AdminAuditTable).orderBy((t) => t.createdAt, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.adminAudit.select(exec, q.condition, q.order, capped, context),
      context,
    );
    return (rows as AdminAuditRow[]).map(toAdminAuditEntry);
  }

  async listHubSharedKeys(context: Context = BACKGROUND_CONTEXT): Promise<HubSharedKeySummary[]> {
    const q = query(HubSharedKeysTable).orderBy((t) => t.createdAt, 'desc');
    const rows = await this.chord.read(
      (exec) => this.#tables.hubSharedKeys.select(exec, q.condition, q.order, 200, context),
      context,
    );
    return (rows as HubSharedKeyRow[]).map(toHubSharedKeySummary);
  }

  async upsertHubSharedKey(
    input: {
      readonly id?: string | undefined;
      readonly provider: string;
      readonly label: string;
      readonly encryptedValue: string;
      readonly last4: string;
      readonly enabled?: boolean | undefined;
      readonly defaultMonthlyCapUsd?: number | null | undefined;
      readonly createdBy: string;
    },
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<HubSharedKeySummary> {
    const normalizedProvider = input.provider.trim().toLowerCase();
    const now = new Date().toISOString();
    let result: HubSharedKeySummary | undefined;

    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            let existing: HubSharedKeyRow | undefined;
            if (input.id) {
              const raw = await this.#tables.hubSharedKeys.get(step, [input.id], context);
              existing = raw as HubSharedKeyRow | undefined;
            } else {
              const byProvider = query(HubSharedKeysTable).where((t) =>
                eq(t.provider, normalizedProvider),
              );
              const rows = (await this.#tables.hubSharedKeys.select(
                step,
                byProvider.condition,
                byProvider.order,
                1,
                context,
              )) as HubSharedKeyRow[];
              existing = rows[0];
            }

            const nextCap =
              input.defaultMonthlyCapUsd === undefined
                ? existing?.defaultMonthlyCapUsd
                : input.defaultMonthlyCapUsd === null
                  ? undefined
                  : input.defaultMonthlyCapUsd;

            const row: HubSharedKeyRow = {
              id: existing?.id ?? input.id ?? `hsk_${crypto.randomUUID()}`,
              provider: normalizedProvider,
              label: input.label,
              encryptedValue: input.encryptedValue,
              last4: input.last4,
              enabled: input.enabled ?? existing?.enabled ?? true,
              ...(nextCap !== undefined ? { defaultMonthlyCapUsd: nextCap } : {}),
              createdBy: input.createdBy,
              createdAt: existing?.createdAt ?? now,
            };
            result = toHubSharedKeySummary(row);
            return [
              await this.#tables.hubSharedKeys.put(step, this.#tables.hubSharedKeys.encode(row)),
            ];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );

    if (!result) {
      throw new Error('Failed to upsert Hub shared key.');
    }
    return result;
  }

  async deleteHubSharedKey(
    id: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<boolean> {
    let deleted = false;
    await this.chord.commit(
      [
        {
          order: 'write',
          apply: async (step) => {
            const raw = await this.#tables.hubSharedKeys.get(step, [id], context);
            if (!raw) {
              return [];
            }
            const res = await deleteRowInStep(step, this.#tables.hubSharedKeys, { id });
            deleted = res.count > 0;
            return [res];
          },
        },
      ],
      NOOP_FENCE,
      context,
    );
    return deleted;
  }

  async getHubSharedKeyByProvider(
    provider: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<
    | {
        readonly id: string;
        readonly provider: string;
        readonly label: string;
        readonly encryptedValue: string;
        readonly last4: string;
        readonly enabled: boolean;
        readonly defaultMonthlyCapUsd: number | null;
        readonly createdBy: string;
        readonly createdAt: string;
      }
    | undefined
  > {
    const normalizedProvider = provider.trim().toLowerCase();
    const q = query(HubSharedKeysTable).where((t) => eq(t.provider, normalizedProvider));
    const rows = (await this.chord.read(
      (exec) => this.#tables.hubSharedKeys.select(exec, q.condition, q.order, 10, context),
      context,
    )) as HubSharedKeyRow[];
    const match = rows.find((r) => r.enabled) ?? rows[0];
    if (!match) {
      return undefined;
    }
    return {
      id: match.id,
      provider: match.provider,
      label: match.label,
      encryptedValue: match.encryptedValue,
      last4: match.last4,
      enabled: match.enabled,
      defaultMonthlyCapUsd: match.defaultMonthlyCapUsd ?? null,
      createdBy: match.createdBy,
      createdAt: match.createdAt,
    };
  }

  async getUserMonthSpendUsd(
    userId: string,
    context: Context = BACKGROUND_CONTEXT,
  ): Promise<number> {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
    const sinceIso = new Date(monthStart.getTime() - 1).toISOString();
    const runs = await this.listRunsSince(userId, sinceIso, context);
    let total = 0;
    for (const run of runs) {
      total += run.costUsd;
    }
    return Number(total.toFixed(6));
  }
}

export type { DecodedRow };
