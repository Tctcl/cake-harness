export {
  ACP_INSTALL_SPECS,
  AcpRunner,
  buildAcpProfileEnv,
  detectLocalAcpAgents,
  getAcpProfileDir,
  installAcpAgent,
  listAcpProfiles,
  resolveAcpSpawnArgs,
  setAcpProfile,
  startAcpLogin,
  validateAcpProfileName,
  type AcpInstallSpec,
  type AcpRunnerCallbacks,
  type StartAcpLoginOptions,
} from './acp-runner.js';
export {
  ActivityLog,
  type AppendActivityInput,
  type OpLedgerEntry,
  type WorkerLocalActivityEntry,
} from './activity-log.js';
export {
  createCakeAgentApp,
  startCakeAgentStdio,
  type CakeAgentOptions,
} from './cake-agent-cli.js';
export {
  CakeWorkerClient,
  toWorkerWsUrl,
  type CakeWorkerClientOptions,
  type PairWorkerOptions,
  type PairWorkerResult,
} from './client.js';
export {
  computeKeyFingerprint,
  generateEd25519Keypair,
  loadOrCreateWorkerIdentity,
  saveWorkerIdentity,
  signChallenge,
  verifyChallenge,
  type Ed25519Keypair,
  type WorkerIdentity,
} from './identity.js';
export {
  McpBridge,
  validateLocalMcpEndpoint,
  type InProcessMcpAdapter,
  type McpCallToolResponse,
  type McpListToolsResponse,
} from './mcp-bridge.js';
export { NocaBrowserController, type NocaObserveResponse } from './noca-browser.js';
export { NocaDesktopController } from './noca-desktop.js';
export { PiEnvBridge, resolvePiEnvBinary, type PiEnvBridgeCallbacks } from './pi-env-bridge.js';
export {
  canonicalizePath,
  createDefaultPolicy,
  DEFAULT_ACP_BINARIES,
  DEFAULT_DENIED_COMMAND_PATTERNS,
  encodePiEnvErrorFrame,
  encodePiEnvFrame,
  inspectPiEnvRequest,
  isAcpBinaryAllowed,
  isAcpBinaryId,
  isCommandDenied,
  isLocalhostMcpEndpoint,
  loadOrCreatePolicy,
  parsePiEnvFrames,
  PI_ENV_FRAME_TYPE,
  PI_ENV_MAX_FRAME_BYTES,
  resolveAcpBinaryId,
  resolveAndValidatePath,
  savePolicy,
  toPolicySummary,
  type AcpBinaryId,
  type PiEnvInspectionResult,
  type PiEnvParsedFrame,
  type WorkerMcpServerConfig,
  type WorkerPolicyFile,
} from './policy.js';
export {
  installWorkerService,
  resolveWindowsLegacyServicePath,
  resolveWindowsLoopScriptPath,
  resolveWindowsShimPath,
  resolveWorkerServicePath,
  uninstallWorkerService,
  type WorkerServiceOptions,
  type WorkerServiceResult,
} from './service.js';
export {
  AUTO_UPDATE_INTERVAL_MS,
  checkAndApplyWorkerUpdate,
  computeFileSha256,
  isStandaloneBundlePath,
  UPDATE_RESTART_EXIT_CODE,
  type CheckAndApplyWorkerUpdateOptions,
  type WorkerBundleMeta,
  type WorkerUpdateResult,
} from './updater.js';
export {
  MAX_CHECK_OUTPUT_BYTES,
  MAX_DIFF_BYTES,
  parseUnifiedDiff,
  SHADOW_MAX_FILE_BYTES,
  ShadowSnapshotManager,
  type ParsedUnifiedDiff,
  type ParseUnifiedDiffOptions,
  type ShadowSnapshotManagerOptions,
  type TakeSnapshotOptions,
} from './snapshots.js';
export {
  HOOK_TIMEOUT_MS,
  MAX_GIT_BUNDLE_BYTES,
  WORKTREE_ID_REGEX,
  WorkspaceOpsManager,
  type GitBundleImportResult,
  type RunWorkspaceHookResponse,
  type WorkspaceOpsManagerOptions,
} from './workspace-ops.js';
