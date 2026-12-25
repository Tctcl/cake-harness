import { bool, defineTable, evolveTable, int, num, opt, str, type RowOf } from '@earendil-works/chord';

export const HUB_OWNER = 'hub';

export const UsersColumns = {
  id: str(),
  username: str(),
  passwordHash: str(),
  isAdmin: bool(),
  canUseHubDocker: bool(),
  createdAt: str(),
} as const;

export const UsersTable = defineTable('users', {
  version: 1,
  columns: UsersColumns,
  key: ['id'],
  indexes: {
    by_username: ['username'],
  },
});

export const InvitesColumns = {
  token: str(),
  createdBy: str(),
  canUseHubDocker: bool(),
  expiresAt: str(),
  usedBy: opt(str()),
  usedAt: opt(str()),
  createdAt: str(),
} as const;

export const InvitesTable = defineTable('invites', {
  version: 1,
  columns: InvitesColumns,
  key: ['token'],
  indexes: {
    by_created_at: ['createdAt'],
  },
});

export const SessionsColumns = {
  id: str(),
  userId: str(),
  tokenHash: str(),
  expiresAt: str(),
  createdAt: str(),
} as const;

export const SessionsTable = defineTable('sessions', {
  version: 1,
  columns: SessionsColumns,
  key: ['id'],
  indexes: {
    by_token_hash: ['tokenHash'],
    by_user: ['userId'],
  },
});

export const ApiKeysColumns = {
  id: str(),
  userId: str(),
  provider: str(),
  label: str(),
  encryptedKey: str(),
  last4: str(),
  createdAt: str(),
} as const;

export const ApiKeysTable = defineTable('api_keys', {
  version: 1,
  columns: ApiKeysColumns,
  key: ['id'],
  indexes: {
    by_user_provider: ['userId', 'provider'],
  },
});

const ProjectsColumnsV1 = {
  id: str(),
  userId: str(),
  slug: str(),
  name: str(),
  status: str(),
  goal: str(),
  inScopeNow: str(),
  notNow: str(),
  createdAt: str(),
  updatedAt: str(),
} as const;

export const ProjectsColumns = {
  ...ProjectsColumnsV1,
  workspacePath: opt(str()),
  priority: opt(str()),
  commitments: opt(str()),
} as const;

const ProjectsTableV1 = defineTable('projects', {
  version: 1,
  columns: ProjectsColumnsV1,
  key: ['id'],
  indexes: {
    by_user_updated: ['userId', 'updatedAt'],
    by_user_slug: ['userId', 'slug'],
  },
});

export const ProjectsTable = evolveTable(ProjectsTableV1, (t) =>
  t
    .add('workspacePath', opt(str()))
    .add('priority', opt(str()))
    .add('commitments', opt(str())),
);

export const ProjectMembersColumns = {
  id: str(),
  projectId: str(),
  userId: str(),
  addedBy: str(),
  createdAt: str(),
} as const;

export const ProjectMembersTable = defineTable('project_members', {
  version: 1,
  columns: ProjectMembersColumns,
  key: ['id'],
  indexes: {
    by_project: ['projectId'],
    by_user: ['userId'],
  },
});

const ThreadsColumnsV1 = {
  id: str(),
  userId: str(),
  projectId: opt(str()),
  piConvId: opt(str()),
  title: str(),
  environmentId: str(),
  environmentLabel: str(),
  agentEngine: str(),
  model: str(),
  mode: str(),
  permissionMode: str(),
  status: str(),
  createdAt: str(),
  updatedAt: str(),
} as const;

export const ThreadsColumns = {
  ...ThreadsColumnsV1,
  worktreePath: opt(str()),
} as const;

const ThreadsTableV1 = defineTable('threads', {
  version: 1,
  columns: ThreadsColumnsV1,
  key: ['id'],
  indexes: {
    by_user_updated: ['userId', 'updatedAt'],
  },
});

export const ThreadsTable = evolveTable(ThreadsTableV1, (t) =>
  t.add('worktreePath', opt(str())),
);

export const ThreadDraftsColumns = {
  id: str(),
  userId: str(),
  threadId: str(),
  text: str(),
  lastReadSeq: int(),
  updatedAt: str(),
} as const;

export const ThreadDraftsTable = defineTable('thread_drafts', {
  version: 1,
  columns: ThreadDraftsColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
    by_user_thread: ['userId', 'threadId'],
  },
});

export const PushSubsColumns = {
  id: str(),
  userId: str(),
  endpoint: str(),
  p256dh: str(),
  auth: str(),
  createdAt: str(),
} as const;

export const PushSubsTable = defineTable('push_subs', {
  version: 1,
  columns: PushSubsColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
    by_user_endpoint: ['userId', 'endpoint'],
  },
});

export const ThreadEventsColumns = {
  id: str(),
  threadId: str(),
  userId: str(),
  seq: int(),
  timestamp: str(),
  type: str(),
  payloadJson: str(),
} as const;

export const ThreadEventsTable = defineTable('thread_events', {
  version: 1,
  columns: ThreadEventsColumns,
  key: ['id'],
  indexes: {
    by_user_seq: ['userId', 'seq'],
    by_thread_seq: ['threadId', 'seq'],
  },
});

export const ApprovalsColumns = {
  id: str(),
  threadId: str(),
  userId: str(),
  toolName: str(),
  argsJson: str(),
  callHash: str(),
  reason: str(),
  status: str(),
  denyReason: opt(str()),
  createdAt: str(),
  resolvedAt: opt(str()),
} as const;

export const ApprovalsTable = defineTable('approvals', {
  version: 1,
  columns: ApprovalsColumns,
  key: ['id'],
  indexes: {
    by_user_thread: ['userId', 'threadId'],
    by_user_status: ['userId', 'status'],
  },
});

export const MutationsColumns = {
  id: str(),
  userId: str(),
  clientMutationId: str(),
  responseJson: str(),
  createdAt: str(),
} as const;

export const MutationsTable = defineTable('mutations', {
  version: 1,
  columns: MutationsColumns,
  key: ['id'],
  indexes: {
    by_user_mutation: ['userId', 'clientMutationId'],
  },
});

const RunsColumnsV1 = {
  runId: str(),
  userId: str(),
  threadId: str(),
  timestamp: str(),
  taskType: str(),
  agent: str(),
  model: str(),
  environment: str(),
  mode: str(),
  durationMs: int(),
  tokensIn: int(),
  tokensCacheRead: int(),
  tokensOut: int(),
  costUsd: num(),
  outcome: str(),
  verificationTier: str(),
  verifiedBy: opt(str()),
  lessonsJson: str(),
} as const;

export const RunsColumns = {
  ...RunsColumnsV1,
  projectId: opt(str()),
  parentRunId: opt(str()),
  depth: opt(int()),
} as const;

const RunsTableV1 = defineTable('runs', {
  version: 1,
  columns: RunsColumnsV1,
  key: ['runId'],
  indexes: {
    by_user_ts: ['userId', 'timestamp'],
    by_user_thread: ['userId', 'threadId'],
  },
});

export const RunsTable = evolveTable(RunsTableV1, (t) =>
  t.add('projectId', opt(str())).add('parentRunId', opt(str())).add('depth', opt(int())),
);

export const TaskRoutesColumns = {
  id: str(),
  userId: str(),
  taskType: str(),
  agentEngine: str(),
  model: str(),
  updatedAt: str(),
} as const;

export const TaskRoutesTable = defineTable('task_routes', {
  version: 1,
  columns: TaskRoutesColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
  },
});

export const SubscriptionsColumns = {
  id: str(),
  userId: str(),
  engineKey: str(),
  label: str(),
  monthlyCostUsd: num(),
  updatedAt: str(),
} as const;

export const SubscriptionsTable = defineTable('subscriptions', {
  version: 1,
  columns: SubscriptionsColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
  },
});

export const CustomEndpointsColumns = {
  id: str(),
  userId: str(),
  name: str(),
  providerId: str(),
  baseUrl: str(),
  modelsJson: str(),
  encryptedKey: opt(str()),
  last4: opt(str()),
  isLocal: bool(),
  createdAt: str(),
} as const;

export const CustomEndpointsTable = defineTable('custom_endpoints', {
  version: 1,
  columns: CustomEndpointsColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
    by_user_provider: ['userId', 'providerId'],
  },
});

export const WorkersColumns = {
  id: str(),
  userId: str(),
  name: str(),
  kind: str(),
  platform: str(),
  rootPath: str(),
  publicKeyPem: str(),
  fingerprint: str(),
  status: str(),
  lastSeenAt: opt(str()),
  localPolicyJson: str(),
  permissionsJson: str(),
  acpAgentsJson: str(),
  mcpServersJson: str(),
  createdAt: str(),
  revokedAt: opt(str()),
} as const;

export const WorkersTable = defineTable('workers', {
  version: 1,
  columns: WorkersColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
    by_user_created: ['userId', 'createdAt'],
  },
});

export const WorkerPairingsColumns = {
  id: str(),
  userId: str(),
  code: str(),
  status: str(),
  expiresAt: str(),
  pendingWorkerJson: opt(str()),
  createdAt: str(),
} as const;

export const WorkerPairingsTable = defineTable('worker_pairings', {
  version: 1,
  columns: WorkerPairingsColumns,
  key: ['id'],
  indexes: {
    by_code: ['code'],
    by_user: ['userId'],
  },
});

export const WorkerActivityColumns = {
  id: str(),
  workerId: str(),
  workerName: str(),
  userId: str(),
  timestamp: str(),
  agent: str(),
  kind: str(),
  details: str(),
  result: str(),
  durationMs: opt(int()),
  allowed: bool(),
  opId: opt(str()),
} as const;

export const WorkerActivityTable = defineTable('worker_activity', {
  version: 1,
  columns: WorkerActivityColumns,
  key: ['id'],
  indexes: {
    by_user_ts: ['userId', 'timestamp'],
    by_worker_ts: ['workerId', 'timestamp'],
  },
});

export const ArtifactsColumns = {
  id: str(),
  threadId: str(),
  userId: str(),
  title: str(),
  kind: str(),
  sourceLabel: str(),
  mcpAppUri: opt(str()),
  latestVersion: int(),
  versionsJson: str(),
  createdAt: str(),
  updatedAt: str(),
} as const;

export const ArtifactsTable = defineTable('artifacts', {
  version: 1,
  columns: ArtifactsColumns,
  key: ['id'],
  indexes: {
    by_user_thread: ['userId', 'threadId'],
    by_thread: ['threadId'],
  },
});

export const ShareLinksColumns = {
  token: str(),
  targetType: str(),
  threadId: str(),
  artifactId: opt(str()),
  ownerUserId: str(),
  mode: str(),
  scopeJson: str(),
  expiresAt: opt(str()),
  revokedAt: opt(str()),
  createdAt: str(),
  updatedAt: str(),
} as const;

export const ShareLinksTable = defineTable('share_links', {
  version: 1,
  columns: ShareLinksColumns,
  key: ['token'],
  indexes: {
    by_owner: ['ownerUserId'],
    by_owner_thread: ['ownerUserId', 'threadId'],
  },
});

export const RemoteMcpServersColumns = {
  id: str(),
  userId: str(),
  name: str(),
  url: str(),
  enabled: bool(),
  encryptedAuthToken: opt(str()),
  last4: opt(str()),
  lastStatus: str(),
  lastError: opt(str()),
  toolCount: int(),
  createdAt: str(),
  updatedAt: str(),
} as const;

export const RemoteMcpServersTable = defineTable('remote_mcp_servers', {
  version: 1,
  columns: RemoteMcpServersColumns,
  key: ['id'],
  indexes: {
    by_user: ['userId'],
    by_user_updated: ['userId', 'updatedAt'],
  },
});

export type UserRow = RowOf<typeof UsersColumns>;
export type InviteRow = RowOf<typeof InvitesColumns>;
export type SessionRow = RowOf<typeof SessionsColumns>;
export type ApiKeyRow = RowOf<typeof ApiKeysColumns>;
export type ProjectRow = RowOf<typeof ProjectsColumns>;
export type ProjectMemberRow = RowOf<typeof ProjectMembersColumns>;
export type ThreadRow = RowOf<typeof ThreadsColumns>;
export type ThreadDraftRow = RowOf<typeof ThreadDraftsColumns>;
export type PushSubRow = RowOf<typeof PushSubsColumns>;
export type ThreadEventRow = RowOf<typeof ThreadEventsColumns>;
export type ApprovalRow = RowOf<typeof ApprovalsColumns>;
export type MutationRow = RowOf<typeof MutationsColumns>;
export type RunRow = RowOf<typeof RunsColumns>;
export type TaskRouteRow = RowOf<typeof TaskRoutesColumns>;
export type SubscriptionRow = RowOf<typeof SubscriptionsColumns>;
export type CustomEndpointRow = RowOf<typeof CustomEndpointsColumns>;
export type WorkerRow = RowOf<typeof WorkersColumns>;
export type WorkerPairingRow = RowOf<typeof WorkerPairingsColumns>;
export type WorkerActivityRow = RowOf<typeof WorkerActivityColumns>;
export type ArtifactRow = RowOf<typeof ArtifactsColumns>;
export type ShareLinkRow = RowOf<typeof ShareLinksColumns>;
export type RemoteMcpServerRow = RowOf<typeof RemoteMcpServersColumns>;
