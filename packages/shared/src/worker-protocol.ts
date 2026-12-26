import type {
  AcpAgentId,
  AcpInstallResult,
  AcpLoginChallengeResult,
  BridgedMcpServerSummary,
  BridgedMcpTool,
  CheckRunResult,
  DetectedAcpAgent,
  GitBundleExportResult,
  HookExecutionResult,
  NocaActionRequest,
  NocaActionResult,
  NocaObservation,
  ShadowSnapshotRecord,
  WorkerActivityEntry,
  WorkerLocalPolicySummary,
  WorkspaceDiffResult,
  WorkspaceWorktreeRecord,
} from './types.js';

/**
 * Shared outbound WebSocket protocol between `cake-worker` (PC/VPS/Termux)
 * and `cake-hub` (`/ws/worker`).
 *
 * Security invariants (Sacred Zone #4):
 * - Worker initiates outbound WSS; zero inbound ports on worker.
 * - Pairing exchanges Ed25519 public keys and requires explicit confirmation.
 * - Reconnect authenticates via Ed25519 signature over a fresh Hub nonce.
 * - `pi-env` binary frames are carried base64-encoded inside `pienv_frame` envelopes
 *   and inspected against worker-local policy BEFORE forwarding to `pi-env serve`.
 */

export type WorkerToHubMessage =
  | {
      type: 'pair_hello';
      code: string;
      workerName: string;
      kind: 'pc' | 'remote' | 'docker';
      platform: string;
      rootPath: string;
      publicKeyPem: string;
      localPolicy: WorkerLocalPolicySummary;
      acpAgents: DetectedAcpAgent[];
      mcpServers: BridgedMcpServerSummary[];
    }
  | {
      type: 'auth_hello';
      workerId: string;
      publicKeyPem: string;
      workerName: string;
      platform: string;
      rootPath: string;
      localPolicy: WorkerLocalPolicySummary;
      acpAgents: DetectedAcpAgent[];
      mcpServers: BridgedMcpServerSummary[];
    }
  | {
      type: 'auth_response';
      workerId: string;
      nonce: string;
      signatureBase64: string;
    }
  | {
      type: 'pong';
      pingId: string;
      ts: number;
    }
  | {
      type: 'pienv_ready';
      sessionId: string;
      token: string;
    }
  | {
      type: 'pienv_frame';
      sessionId: string;
      dataBase64: string;
    }
  | {
      type: 'pienv_closed';
      sessionId: string;
      reason: string;
    }
  | {
      type: 'policy_update';
      localPolicy: WorkerLocalPolicySummary;
      acpAgents: DetectedAcpAgent[];
      mcpServers: BridgedMcpServerSummary[];
    }
  | {
      type: 'activity';
      entry: Omit<WorkerActivityEntry, 'userId' | 'workerName'>;
    }
  | {
      type: 'reconcile_result';
      requestId: string;
      opId: string;
      status: 'unknown' | 'running' | 'completed' | 'failed';
      result?: string;
      replayed: false;
    }
  | {
      type: 'noca_observe_result';
      requestId: string;
      ok: boolean;
      observation?: NocaObservation;
      error?: string;
      code?: 'OK' | 'POLICY_DENIED' | 'CONTROLLER_ERROR';
    }
  | {
      type: 'noca_action_result';
      requestId: string;
      result: NocaActionResult;
    }
  | {
      type: 'acp_rpc';
      acpSessionId: string;
      jsonRpc: unknown;
    }
  | {
      type: 'acp_closed';
      acpSessionId: string;
      reason: string;
    }
  | {
      type: 'acp_install_result';
      requestId: string;
      result: AcpInstallResult;
      acpAgents?: DetectedAcpAgent[];
    }
  | {
      type: 'acp_login_result';
      requestId: string;
      result: AcpLoginChallengeResult;
      acpAgents?: DetectedAcpAgent[];
    }
  | {
      type: 'acp_profile_result';
      requestId: string;
      ok: boolean;
      acpAgents?: DetectedAcpAgent[];
      error?: string;
    }
  | {
      type: 'mcp_tools_result';
      requestId: string;
      ok: boolean;
      tools?: BridgedMcpTool[];
      error?: string;
    }
  | {
      type: 'mcp_call_result';
      requestId: string;
      ok: boolean;
      output?: unknown;
      isError?: boolean;
      error?: string;
    }
  | {
      type: 'pause_ack';
      requestId: string;
      killedCount: number;
    }
  | {
      type: 'snapshot_take_result';
      requestId: string;
      ok: boolean;
      snapshot?: ShadowSnapshotRecord;
      error?: string;
    }
  | {
      type: 'snapshot_list_result';
      requestId: string;
      ok: boolean;
      snapshots?: ShadowSnapshotRecord[];
      error?: string;
    }
  | {
      type: 'snapshot_restore_result';
      requestId: string;
      ok: boolean;
      undoSnapshot?: ShadowSnapshotRecord;
      restoredSha?: string;
      error?: string;
    }
  | {
      type: 'changes_diff_result';
      requestId: string;
      ok: boolean;
      diff?: WorkspaceDiffResult;
      error?: string;
    }
  | {
      type: 'changes_revert_result';
      requestId: string;
      ok: boolean;
      undoSnapshot?: ShadowSnapshotRecord;
      error?: string;
    }
  | {
      type: 'changes_checks_result';
      requestId: string;
      ok: boolean;
      check?: CheckRunResult;
      error?: string;
    }
  | {
      type: 'changes_commit_result';
      requestId: string;
      ok: boolean;
      sha?: string;
      summary?: string;
      snapshot?: ShadowSnapshotRecord;
      error?: string;
    }
  | {
      type: 'git_bundle_export_result';
      requestId: string;
      ok: boolean;
      bundle?: GitBundleExportResult;
      error?: string;
    }
  | {
      type: 'git_bundle_import_result';
      requestId: string;
      ok: boolean;
      appliedFilesCount?: number;
      error?: string;
    }
  | {
      type: 'worktree_create_result';
      requestId: string;
      ok: boolean;
      worktree?: WorkspaceWorktreeRecord;
      error?: string;
    }
  | {
      type: 'worktree_list_result';
      requestId: string;
      ok: boolean;
      worktrees?: WorkspaceWorktreeRecord[];
      error?: string;
    }
  | {
      type: 'worktree_remove_result';
      requestId: string;
      ok: boolean;
      error?: string;
    }
  | {
      type: 'hook_run_result';
      requestId: string;
      ok: boolean;
      ran: boolean;
      result?: HookExecutionResult;
      error?: string;
    };

export type HubToWorkerMessage =
  | {
      type: 'pair_pending';
      workerId: string;
      hubPublicKeyPem: string;
      hubFingerprint: string;
      workerFingerprint: string;
    }
  | {
      type: 'pair_confirmed';
      workerId: string;
      hubPublicKeyPem: string;
      hubFingerprint: string;
    }
  | {
      type: 'pair_rejected';
      reason: string;
    }
  | {
      type: 'auth_challenge';
      nonce: string;
      hubPublicKeyPem: string;
      hubFingerprint: string;
    }
  | {
      type: 'auth_ok';
      workerId: string;
      pausedAll: boolean;
    }
  | {
      type: 'auth_error';
      code: number;
      reason: string;
    }
  | {
      type: 'ping';
      pingId: string;
      ts: number;
    }
  | {
      type: 'pienv_open';
      sessionId: string;
      token: string;
    }
  | {
      type: 'pienv_frame';
      sessionId: string;
      dataBase64: string;
    }
  | {
      type: 'pienv_close';
      sessionId: string;
      reason?: string;
    }
  | {
      type: 'reconcile_op';
      requestId: string;
      opId: string;
    }
  | {
      type: 'noca_observe';
      requestId: string;
      lane: 'browser' | 'desktop';
      url?: string;
    }
  | {
      type: 'noca_action';
      requestId: string;
      action: NocaActionRequest;
    }
  | {
      type: 'acp_spawn';
      acpSessionId: string;
      agentId: AcpAgentId;
      cwd: string;
      profile?: string;
    }
  | {
      type: 'acp_rpc';
      acpSessionId: string;
      jsonRpc: unknown;
    }
  | {
      type: 'acp_kill';
      acpSessionId: string;
      reason?: string;
    }
  | {
      type: 'mcp_list_tools';
      requestId: string;
      serverId?: string;
    }
  | {
      type: 'mcp_call_tool';
      requestId: string;
      serverId: string;
      toolName: string;
      args: Record<string, unknown>;
      opId?: string;
    }
  | {
      type: 'pause_all';
      requestId: string;
      paused: boolean;
    }
  | {
      type: 'revoke';
      reason: string;
    }
  | {
      type: 'snapshot_take';
      requestId: string;
      workspacePath?: string;
      label: string;
      threadId?: string | null;
      turnNumber?: number | null;
      eventSeq?: number | null;
    }
  | {
      type: 'snapshot_list';
      requestId: string;
      workspacePath?: string;
      limit?: number;
    }
  | {
      type: 'snapshot_restore';
      requestId: string;
      workspacePath?: string;
      sha: string;
      threadId?: string | null;
    }
  | {
      type: 'changes_diff';
      requestId: string;
      workspacePath?: string;
      baseSha?: string;
    }
  | {
      type: 'changes_revert_file';
      requestId: string;
      workspacePath?: string;
      filePath: string;
      threadId?: string | null;
    }
  | {
      type: 'changes_revert_hunk';
      requestId: string;
      workspacePath?: string;
      filePath: string;
      patch: string;
      threadId?: string | null;
    }
  | {
      type: 'changes_run_checks';
      requestId: string;
      workspacePath?: string;
      command?: string;
    }
  | {
      type: 'changes_commit';
      requestId: string;
      workspacePath?: string;
      message: string;
      files?: string[];
      threadId?: string | null;
    }
  | {
      type: 'git_bundle_export';
      requestId: string;
      workspacePath?: string;
    }
  | {
      type: 'git_bundle_import';
      requestId: string;
      workspacePath?: string;
      baseSha: string;
      bundleBase64: string;
    }
  | {
      type: 'worktree_create';
      requestId: string;
      workspacePath?: string;
      worktreeId: string;
      branch?: string;
    }
  | {
      type: 'worktree_list';
      requestId: string;
      workspacePath?: string;
    }
  | {
      type: 'worktree_remove';
      requestId: string;
      workspacePath?: string;
      worktreeId: string;
    }
  | {
      type: 'hook_run';
      requestId: string;
      workspacePath?: string;
      hook: 'postEdit' | 'stopCheck';
      changedPath?: string;
    }
  | {
      type: 'acp_install';
      requestId: string;
      agentId: AcpAgentId;
    }
  | {
      type: 'acp_login';
      requestId: string;
      agentId: AcpAgentId;
      profile?: string;
    }
  | {
      type: 'acp_profile_set';
      requestId: string;
      agentId: AcpAgentId;
      profile: string;
      create?: boolean;
    };
