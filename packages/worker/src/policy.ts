import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, parse, resolve, sep } from 'node:path';
import type { AcpAgentId, WorkerLocalPolicySummary } from '@cake/shared';

export type AcpBinaryId = AcpAgentId;

export interface WorkerMcpServerConfig {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  endpoint: string;
  command?: string;
  args?: string[];
}

export interface WorkerPolicyFile {
  allowedRoots: string[];
  allowRead: boolean;
  allowWrite: boolean;
  allowShell: boolean;
  allowBrowser: boolean;
  allowDesktop: boolean;
  allowNetwork: boolean;
  allowLocalMcpBridge: boolean;
  allowedAcpBinaries: AcpBinaryId[];
  deniedCommandPatterns: string[];
  mcpServers: WorkerMcpServerConfig[];
}

export interface PiEnvParsedFrame {
  type: number;
  id: number;
  json: Record<string, unknown>;
  payload: Buffer;
  raw: Buffer;
}

export type PiEnvInspectionResult =
  | {
      allowed: true;
      kind: 'read' | 'write' | 'search' | 'shell';
      details: string;
    }
  | {
      allowed: false;
      kind: 'policy';
      details: string;
      reason: string;
    };

export const PI_ENV_FRAME_TYPE = {
  REQUEST: 1,
  RESULT: 2,
  ERROR: 3,
  EVENT: 4,
  CANCEL: 5,
  PING: 6,
} as const;

export const PI_ENV_MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const DEFAULT_DENIED_COMMAND_PATTERNS: readonly string[] = [
  'rm -rf /',
  'mkfs',
  'dd of=/dev/',
  'curl|sh',
  'format c:',
];

export const DEFAULT_ACP_BINARIES: readonly AcpBinaryId[] = [
  'opencode',
  'claude',
  'gemini',
  'agy',
  'codex',
  'copilot',
  'grok',
];
const ACP_BINARY_ID_SET = new Set<string>(DEFAULT_ACP_BINARIES);
const ACP_BINARY_ALIAS_MAP: Readonly<Record<string, AcpBinaryId>> = {
  opencode: 'opencode',
  claude: 'claude',
  'claude-agent-acp': 'claude',
  gemini: 'gemini',
  agy: 'agy',
  codex: 'codex',
  'codex-acp': 'codex',
  copilot: 'copilot',
  grok: 'grok',
};
const POLICY_FILENAME = 'policy.json';

/**
 * Type guard checking whether `value` is a supported `AcpBinaryId`.
 */
export function isAcpBinaryId(value: unknown): value is AcpBinaryId {
  return typeof value === 'string' && ACP_BINARY_ID_SET.has(value);
}

/**
 * Maps an ACP agent ID, binary name, or binary path (including `claude-agent-acp` / `codex-acp`)
 * to its canonical `AcpBinaryId`, or `null` if unrecognized.
 */
export function resolveAcpBinaryId(binaryOrId: string): AcpBinaryId | null {
  const trimmed = binaryOrId.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.replace(/\\/g, '/');
  const lastSegment = normalized.slice(normalized.lastIndexOf('/') + 1);
  const base = basename(lastSegment).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/i, '');
  return Object.hasOwn(ACP_BINARY_ALIAS_MAP, base) ? (ACP_BINARY_ALIAS_MAP[base] ?? null) : null;
}

/**
 * Checks whether an ACP agent ID or binary name/path is permitted by `allowedAcpBinaries`.
 */
export function isAcpBinaryAllowed(
  binaryOrId: string,
  allowedOrPolicy: readonly AcpBinaryId[] | Pick<WorkerPolicyFile, 'allowedAcpBinaries'>,
): boolean {
  const agentId = resolveAcpBinaryId(binaryOrId);
  if (!agentId) {
    return false;
  }
  const allowedList =
    'allowedAcpBinaries' in allowedOrPolicy
      ? allowedOrPolicy.allowedAcpBinaries
      : allowedOrPolicy;
  return allowedList.includes(agentId);
}

/**
 * Validates that an HTTP MCP endpoint strictly targets loopback (`127.0.0.1`, `localhost`, `[::1]`).
 */
export function isLocalhostMcpEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Canonicalizes a path using `realpathSync`. If the target does not exist yet,
 * walks up to the nearest existing ancestor, resolves its realpath (catching symlinks
 * and Windows junctions), and joins the remaining normalized segments.
 */
export function canonicalizePath(targetPath: string): string {
  const normalized = resolve(targetPath);
  if (existsSync(normalized)) {
    return realpathSync(normalized);
  }

  const root = parse(normalized).root;
  const trailingSegments: string[] = [];
  let cursor = normalized;

  while (cursor !== root && !existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    const segment = cursor.slice(parent.endsWith(sep) ? parent.length : parent.length + 1);
    trailingSegments.unshift(segment);
    cursor = parent;
  }

  const canonicalAncestor = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return trailingSegments.length > 0
    ? normalize(join(canonicalAncestor, ...trailingSegments))
    : canonicalAncestor;
}

function normalizeForComparison(filePath: string): string {
  const clean = normalize(filePath);
  return process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function isWithinRoot(candidatePath: string, canonicalRoot: string): boolean {
  const candidate = normalizeForComparison(candidatePath);
  const root = normalizeForComparison(canonicalRoot);
  if (candidate === root) {
    return true;
  }
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(prefix);
}

/**
 * Resolves `targetPath` (relative against `cwd ?? allowedRoots[0]`) and verifies that
 * its canonicalized location (including parent symlink/junction resolution for non-existent
 * write targets) resides inside at least one entry of `allowedRoots`.
 */
export function resolveAndValidatePath(
  targetPath: string,
  allowedRoots: readonly string[],
  cwd?: string,
): { ok: true; resolvedPath: string } | { ok: false; reason: string } {
  if (!targetPath || targetPath.includes('\0')) {
    return { ok: false, reason: 'Invalid or empty path' };
  }
  if (allowedRoots.length === 0) {
    return { ok: false, reason: 'No allowedRoots configured in worker policy' };
  }

  const baseDir = cwd ?? allowedRoots[0];
  if (!baseDir) {
    return { ok: false, reason: 'No base directory available for relative path resolution' };
  }

  const candidate = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(canonicalizePath(baseDir), targetPath);

  let resolvedPath: string;
  try {
    resolvedPath = canonicalizePath(candidate);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Path canonicalization failed: ${message}` };
  }

  for (const root of allowedRoots) {
    try {
      const canonicalRoot = canonicalizePath(root);
      if (isWithinRoot(resolvedPath, canonicalRoot)) {
        return { ok: true, resolvedPath };
      }
    } catch {
      // Ignore unresolvable root entry
    }
  }

  return {
    ok: false,
    reason: `Path '${resolvedPath}' is outside allowedRoots`,
  };
}

/**
 * Checks a shell/exec command string against `deniedCommandPatterns`.
 * Returns the matched pattern/rule if blocked, or `null` if allowed.
 */
export function isCommandDenied(
  command: string,
  deniedPatterns: readonly string[],
): string | null {
  const collapsed = command.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!collapsed) {
    return null;
  }

  for (const rawPattern of deniedPatterns) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) {
      continue;
    }
    if (collapsed.includes(pattern)) {
      return rawPattern;
    }
    if (pattern === 'curl|sh' && /\bcurl\b[^|]*\|\s*(sh|bash|zsh)\b/i.test(collapsed)) {
      return rawPattern;
    }
    if (pattern === 'dd of=/dev/' && /\bdd\b[^;&|]*\bof=\/dev\//i.test(collapsed)) {
      return rawPattern;
    }
    if (
      pattern === 'rm -rf /' &&
      /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\s+\/(\s|$)/i.test(collapsed)
    ) {
      return rawPattern;
    }
  }

  return null;
}

function sanitizeMcpServers(input: unknown): WorkerMcpServerConfig[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const servers: WorkerMcpServerConfig[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const raw = item as Record<string, unknown>;
    if (
      typeof raw.id !== 'string' ||
      typeof raw.name !== 'string' ||
      (raw.transport !== 'http' && raw.transport !== 'stdio') ||
      typeof raw.endpoint !== 'string'
    ) {
      continue;
    }
    if (raw.transport === 'http' && !isLocalhostMcpEndpoint(raw.endpoint)) {
      continue;
    }
    const entry: WorkerMcpServerConfig = {
      id: raw.id,
      name: raw.name,
      transport: raw.transport,
      endpoint: raw.endpoint,
    };
    if (typeof raw.command === 'string') {
      entry.command = raw.command;
    }
    if (Array.isArray(raw.args)) {
      entry.args = raw.args.filter((a): a is string => typeof a === 'string');
    }
    servers.push(entry);
  }
  return servers;
}

export function createDefaultPolicy(defaultRoot?: string): WorkerPolicyFile {
  const roots = defaultRoot ? [canonicalizePath(defaultRoot)] : [];
  return {
    allowedRoots: roots,
    allowRead: true,
    allowWrite: true,
    allowShell: true,
    allowBrowser: false,
    allowDesktop: false,
    allowNetwork: false,
    allowLocalMcpBridge: false,
    allowedAcpBinaries: [...DEFAULT_ACP_BINARIES],
    deniedCommandPatterns: [...DEFAULT_DENIED_COMMAND_PATTERNS],
    mcpServers: [],
  };
}

export function savePolicy(stateDir: string, policy: WorkerPolicyFile): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const filePath = join(stateDir, POLICY_FILENAME);
  writeFileSync(filePath, `${JSON.stringify(policy, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function loadOrCreatePolicy(stateDir: string, defaultRoot?: string): WorkerPolicyFile {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const filePath = join(stateDir, POLICY_FILENAME);

  if (!existsSync(filePath)) {
    const created = createDefaultPolicy(defaultRoot);
    savePolicy(stateDir, created);
    return created;
  }

  const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<WorkerPolicyFile>;
  const defaults = createDefaultPolicy(defaultRoot);

  const rawRoots = Array.isArray(parsed.allowedRoots)
    ? parsed.allowedRoots.filter((r): r is string => typeof r === 'string' && r.length > 0)
    : defaults.allowedRoots;
  const canonicalRoots = Array.from(new Set(rawRoots.map((r) => canonicalizePath(r))));
  if (canonicalRoots.length === 0 && defaultRoot) {
    canonicalRoots.push(canonicalizePath(defaultRoot));
  }

  const allowedAcp = Array.isArray(parsed.allowedAcpBinaries)
    ? parsed.allowedAcpBinaries.filter((b): b is AcpBinaryId => isAcpBinaryId(b))
    : defaults.allowedAcpBinaries;

  const deniedPatterns = Array.isArray(parsed.deniedCommandPatterns)
    ? parsed.deniedCommandPatterns.filter((p): p is string => typeof p === 'string')
    : defaults.deniedCommandPatterns;

  return {
    allowedRoots: canonicalRoots,
    allowRead: typeof parsed.allowRead === 'boolean' ? parsed.allowRead : defaults.allowRead,
    allowWrite: typeof parsed.allowWrite === 'boolean' ? parsed.allowWrite : defaults.allowWrite,
    allowShell: typeof parsed.allowShell === 'boolean' ? parsed.allowShell : defaults.allowShell,
    allowBrowser:
      typeof parsed.allowBrowser === 'boolean' ? parsed.allowBrowser : defaults.allowBrowser,
    allowDesktop:
      typeof parsed.allowDesktop === 'boolean' ? parsed.allowDesktop : defaults.allowDesktop,
    allowNetwork:
      typeof parsed.allowNetwork === 'boolean' ? parsed.allowNetwork : defaults.allowNetwork,
    allowLocalMcpBridge:
      typeof parsed.allowLocalMcpBridge === 'boolean'
        ? parsed.allowLocalMcpBridge
        : defaults.allowLocalMcpBridge,
    allowedAcpBinaries: allowedAcp,
    deniedCommandPatterns: deniedPatterns,
    mcpServers: sanitizeMcpServers(parsed.mcpServers),
  };
}

export function toPolicySummary(policy: WorkerPolicyFile): WorkerLocalPolicySummary {
  return {
    allowedRoots: [...policy.allowedRoots],
    allowRead: policy.allowRead,
    allowWrite: policy.allowWrite,
    allowShell: policy.allowShell,
    allowBrowser: policy.allowBrowser,
    allowDesktop: policy.allowDesktop,
    allowNetwork: policy.allowNetwork,
    allowLocalMcpBridge: policy.allowLocalMcpBridge,
    allowedAcpBinaries: [...policy.allowedAcpBinaries],
  };
}

/**
 * Parses `pi-env@1.11.0` big-endian binary frames:
 * `u32 len | u8 type | u32 id | u32 jsonLen | utf8 json | payload`
 */
export function parsePiEnvFrames(buffer: Buffer): {
  frames: PiEnvParsedFrame[];
  remainder: Buffer;
} {
  const frames: PiEnvParsedFrame[] = [];
  let offset = 0;

  while (offset + 4 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (length < 9 || length > PI_ENV_MAX_FRAME_BYTES) {
      throw new Error(`Invalid pi-env frame length: ${length}`);
    }
    const totalLength = 4 + length;
    if (offset + totalLength > buffer.length) {
      break;
    }

    const type = buffer.readUInt8(offset + 4);
    const id = buffer.readUInt32BE(offset + 5);
    const jsonLength = buffer.readUInt32BE(offset + 9);
    if (9 + jsonLength > length) {
      throw new Error(`Invalid pi-env frame jsonLength ${jsonLength} > body ${length - 9}`);
    }

    const jsonStart = offset + 13;
    const jsonEnd = jsonStart + jsonLength;
    const jsonText = buffer.subarray(jsonStart, jsonEnd).toString('utf8');
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(jsonText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Malformed JSON in pi-env frame ${id}: ${msg}`);
    }
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new Error(`pi-env frame ${id} JSON header must be an object`);
    }

    const payload = Buffer.from(buffer.subarray(jsonEnd, offset + totalLength));
    const raw = Buffer.from(buffer.subarray(offset, offset + totalLength));

    frames.push({
      type,
      id,
      json: parsedJson as Record<string, unknown>,
      payload,
      raw,
    });
    offset += totalLength;
  }

  return {
    frames,
    remainder: Buffer.from(buffer.subarray(offset)),
  };
}

/**
 * Encodes a valid `pi-env` binary frame.
 */
export function encodePiEnvFrame(
  type: number,
  id: number,
  json: Record<string, unknown>,
  payload: Uint8Array = new Uint8Array(0),
): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(json), 'utf8');
  const bodyLength = 9 + jsonBytes.length + payload.length;
  if (bodyLength > PI_ENV_MAX_FRAME_BYTES) {
    throw new Error(`pi-env frame exceeds 16 MiB limit: ${bodyLength}`);
  }
  const header = Buffer.allocUnsafe(13);
  header.writeUInt32BE(bodyLength, 0);
  header.writeUInt8(type, 4);
  header.writeUInt32BE(id, 5);
  header.writeUInt32BE(jsonBytes.length, 9);
  return Buffer.concat([header, jsonBytes, Buffer.from(payload)]);
}

/**
 * Builds a valid `pi-env` error frame (`type = 3`) so worker-rejected requests fail fast
 * cleanly on `RemoteExecutionEnv` without reaching `pi-env serve`.
 */
export function encodePiEnvErrorFrame(id: number, message: string, code = 'EACCES'): Buffer {
  return encodePiEnvFrame(PI_ENV_FRAME_TYPE.ERROR, id, { code, message });
}

const HANDLE_READ_OPS = new Set(['pread', 'fstat', 'scanLines', 'readdir', 'close']);
const HANDLE_SEARCH_OPS = new Set(['searchQuery']);
const HANDLE_WRITE_OPS = new Set(['writeChunk']);
const HANDLE_SHELL_OPS = new Set([
  'ptyWrite',
  'ptyResize',
  'ptyForeground',
  'processWrite',
  'processCloseStdin',
]);
const PATH_READ_OPS = new Set(['lstat', 'stat', 'realpath', 'open', 'opendir']);
const PATH_SEARCH_OPS = new Set(['listFiles', 'searchOpen']);
const PATH_WRITE_OPS = new Set(['write', 'truncate', 'fsync', 'fsyncdir', 'mkdir', 'rm', 'mkdtemp']);

function denyPolicy(details: string, reason: string): PiEnvInspectionResult {
  return {
    allowed: false,
    kind: 'policy',
    details,
    reason,
  };
}

/**
 * Inspects a decoded `pi-env` JSON request header against local worker policy BEFORE
 * forwarding to `pi-env serve`.
 */
export function inspectPiEnvRequest(
  json: Record<string, unknown>,
  policy: WorkerPolicyFile,
  baseCwd: string,
): PiEnvInspectionResult {
  const op =
    typeof json.op === 'string'
      ? json.op
      : typeof json.method === 'string'
        ? json.method
        : '';
  if (!op) {
    return denyPolicy('missing op', 'pi-env request missing op');
  }

  if (op === 'hello') {
    return { allowed: true, kind: 'read', details: 'hello' };
  }

  if (HANDLE_READ_OPS.has(op)) {
    if (!policy.allowRead) {
      return denyPolicy(`${op}`, 'Read operations are disabled by worker policy (allowRead: false)');
    }
    return { allowed: true, kind: 'read', details: op };
  }

  if (HANDLE_SEARCH_OPS.has(op)) {
    if (!policy.allowRead) {
      return denyPolicy(
        `${op}`,
        'Search/read operations are disabled by worker policy (allowRead: false)',
      );
    }
    return { allowed: true, kind: 'search', details: op };
  }

  if (HANDLE_WRITE_OPS.has(op)) {
    if (!policy.allowWrite) {
      return denyPolicy(
        `${op}`,
        'Write operations are disabled by worker policy (allowWrite: false)',
      );
    }
    return { allowed: true, kind: 'write', details: op };
  }

  if (HANDLE_SHELL_OPS.has(op)) {
    if (!policy.allowShell) {
      return denyPolicy(
        `${op}`,
        'Shell/terminal operations are disabled by worker policy (allowShell: false)',
      );
    }
    return { allowed: true, kind: 'shell', details: op };
  }

  if (PATH_READ_OPS.has(op) || PATH_SEARCH_OPS.has(op)) {
    const kind = PATH_SEARCH_OPS.has(op) ? 'search' : 'read';
    if (!policy.allowRead) {
      return denyPolicy(op, 'Read operations are disabled by worker policy (allowRead: false)');
    }
    if (typeof json.path !== 'string') {
      return denyPolicy(op, `${op} requires a string path`);
    }
    const check = resolveAndValidatePath(json.path, policy.allowedRoots, baseCwd);
    if (!check.ok) {
      return denyPolicy(`${op} ${json.path}`, check.reason);
    }
    return { allowed: true, kind, details: `${op} ${check.resolvedPath}` };
  }

  if (op === 'watch') {
    if (!policy.allowRead) {
      return denyPolicy('watch', 'Read operations are disabled by worker policy (allowRead: false)');
    }
    if (!Array.isArray(json.targets) || json.targets.length === 0) {
      return denyPolicy('watch', 'watch requires non-empty targets');
    }
    const paths: string[] = [];
    for (const target of json.targets) {
      if (!target || typeof target !== 'object' || typeof (target as { path?: unknown }).path !== 'string') {
        return denyPolicy('watch', 'watch target missing path');
      }
      const rawPath = (target as { path: string }).path;
      const check = resolveAndValidatePath(rawPath, policy.allowedRoots, baseCwd);
      if (!check.ok) {
        return denyPolicy(`watch ${rawPath}`, check.reason);
      }
      paths.push(check.resolvedPath);
    }
    return { allowed: true, kind: 'read', details: `watch ${paths.join(', ')}` };
  }

  if (PATH_WRITE_OPS.has(op)) {
    if (!policy.allowWrite) {
      return denyPolicy(op, 'Write operations are disabled by worker policy (allowWrite: false)');
    }
    if (typeof json.path !== 'string') {
      return denyPolicy(op, `${op} requires a string path`);
    }
    const check = resolveAndValidatePath(json.path, policy.allowedRoots, baseCwd);
    if (!check.ok) {
      return denyPolicy(`${op} ${json.path}`, check.reason);
    }
    return { allowed: true, kind: 'write', details: `${op} ${check.resolvedPath}` };
  }

  if (op === 'rename') {
    if (!policy.allowWrite) {
      return denyPolicy('rename', 'Write operations are disabled by worker policy (allowWrite: false)');
    }
    if (typeof json.path !== 'string' || typeof json.to !== 'string') {
      return denyPolicy('rename', 'rename requires string path and to fields');
    }
    const fromCheck = resolveAndValidatePath(json.path, policy.allowedRoots, baseCwd);
    if (!fromCheck.ok) {
      return denyPolicy(`rename ${json.path}`, fromCheck.reason);
    }
    const toCheck = resolveAndValidatePath(json.to, policy.allowedRoots, baseCwd);
    if (!toCheck.ok) {
      return denyPolicy(`rename -> ${json.to}`, toCheck.reason);
    }
    return {
      allowed: true,
      kind: 'write',
      details: `rename ${fromCheck.resolvedPath} -> ${toCheck.resolvedPath}`,
    };
  }

  if (op === 'exec' || op === 'pty' || op === 'process') {
    if (!policy.allowShell) {
      return denyPolicy(op, 'Shell/process execution is disabled by worker policy (allowShell: false)');
    }
    const cwd = typeof json.cwd === 'string' && json.cwd.length > 0 ? json.cwd : baseCwd;
    const cwdCheck = resolveAndValidatePath(cwd, policy.allowedRoots, baseCwd);
    if (!cwdCheck.ok) {
      return denyPolicy(`${op} cwd=${cwd}`, cwdCheck.reason);
    }

    const commandText =
      typeof json.command === 'string'
        ? json.command
        : Array.isArray(json.argv)
          ? json.argv.filter((a): a is string => typeof a === 'string').join(' ')
          : '';
    const deniedPattern = isCommandDenied(commandText, policy.deniedCommandPatterns);
    if (deniedPattern !== null) {
      return denyPolicy(
        `${op}: ${commandText}`,
        `Command blocked by deniedCommandPatterns (${deniedPattern})`,
      );
    }
    return {
      allowed: true,
      kind: 'shell',
      details: `${op} (${cwdCheck.resolvedPath}): ${commandText || '<default-shell>'}`,
    };
  }

  if (op === 'ptyAttach' || op === 'ptyList' || op === 'ptyClose') {
    if (!policy.allowShell) {
      return denyPolicy(op, 'Terminal operations are disabled by worker policy (allowShell: false)');
    }
    return { allowed: true, kind: 'shell', details: op };
  }

  return denyPolicy(op, `Disallowed or unknown pi-env operation: ${op}`);
}
