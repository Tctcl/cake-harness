import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, extname, join } from 'node:path';
import type {
  DetectedAcpAgent,
  WorkerToHubMessage,
} from '@cake/shared';

export type AcpInstallResult = Extract<
  WorkerToHubMessage,
  { type: 'acp_install_result' }
>['result'];
export type AcpLoginChallengeResult = Extract<
  WorkerToHubMessage,
  { type: 'acp_login_result' }
>['result'];
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import {
  type AcpBinaryId,
  isAcpBinaryAllowed,
  isAcpBinaryId,
  resolveAndValidatePath,
  type WorkerPolicyFile,
} from './policy.js';

export interface AcpRunnerCallbacks {
  onRpc: (acpSessionId: string, jsonRpc: unknown) => void;
  onClosed: (acpSessionId: string, reason: string) => void;
  onActivity?: (entry: WorkerLocalActivityEntry) => void;
  onPolicyChanged?: () => void;
}

export interface AcpInstallSpec {
  installable: boolean;
  packageName?: string;
  installUrl?: string;
  note?: string;
  authHint: string;
}

export const ACP_INSTALL_SPECS: Readonly<Record<AcpBinaryId, AcpInstallSpec>> = {
  opencode: {
    installable: true,
    packageName: 'opencode-ai',
    authHint: 'Run OpenCode Auth Login or configure provider credentials',
  },
  claude: {
    installable: true,
    packageName: '@zed-industries/claude-agent-acp',
    authHint: 'Run Claude Login (requires Claude Code CLI) or configure credentials',
  },
  gemini: {
    installable: true,
    packageName: '@google/gemini-cli',
    authHint: 'Sign in with Google via Gemini Login',
  },
  codex: {
    installable: true,
    packageName: '@openai/codex',
    authHint: 'Sign in with OpenAI/ChatGPT via Codex Login',
  },
  agy: {
    installable: false,
    installUrl: 'https://antigravity.google',
    note: 'Install Antigravity CLI from https://antigravity.google',
    authHint: 'Sign in via Antigravity CLI',
  },
  copilot: {
    installable: false,
    installUrl:
      'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-in-the-cli',
    note: 'Install GitHub Copilot CLI from https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-in-the-cli',
    authHint: 'Sign in via GitHub Copilot CLI',
  },
  grok: {
    installable: false,
    installUrl: 'https://x.ai',
    note: 'Install Grok CLI from https://x.ai',
    authHint: 'Sign in via Grok CLI',
  },
};

export interface StartAcpLoginOptions {
  stateDir?: string;
  timeoutMs?: number;
  onPolicyChanged?: () => void;
  onRegisterBackgroundProcess?: (child: ChildProcessWithoutNullStreams) => void;
}

interface AcpProfilesFile {
  activeProfiles: Partial<Record<AcpBinaryId, string>>;
  profiles: Partial<Record<AcpBinaryId, string[]>>;
}

const MAX_STDERR_TAIL_BYTES = 2048;
const MAX_OUTPUT_CHARS = 4096;
const DEFAULT_INSTALL_TIMEOUT_MS = 120_000;
const DEFAULT_LOGIN_TIMEOUT_MS = 12_000;
const LOGIN_URL_GRACE_MS = 400;
const ACP_PROFILES_FILENAME = 'acp-profiles.json';
const ACP_PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

interface AcpSessionState {
  acpSessionId: string;
  agentId: AcpBinaryId;
  child: ChildProcessWithoutNullStreams;
  stdoutBuf: string;
  stderrTail: Buffer;
  closed: boolean;
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      return false;
    }
    if (process.platform !== 'win32') {
      accessSync(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function getExtraCliDirs(): string[] {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const npmBinDir = join(appData, 'npm');
  const pnpmHome = process.env.PNPM_HOME;
  const localBinDir = join(home, '.local', 'bin');
  const dirs = [npmBinDir, localBinDir];
  if (pnpmHome) {
    dirs.unshift(pnpmHome);
  }
  if (process.platform === 'win32') {
    dirs.push(join(localAppData, 'pnpm'));
  } else {
    dirs.push(join(home, '.npm-global', 'bin'));
  }
  return dirs;
}

function resolveOnPath(names: readonly string[], extraDirs: readonly string[] = []): string | null {
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const dirs = [...pathDirs, ...extraDirs];

  const extensions =
    process.platform === 'win32'
      ? ['.exe', '.cmd', '.bat', '.ps1', '']
      : [''];

  // First pass on Windows: prefer real `.exe` binaries over `.cmd`/`.ps1` shims (Spike A)
  if (process.platform === 'win32') {
    for (const dir of dirs) {
      for (const name of names) {
        const exeCandidate = join(dir, name.endsWith('.exe') ? name : `${name}.exe`);
        if (isExecutableFile(exeCandidate)) {
          return exeCandidate;
        }
      }
    }
  }

  for (const dir of dirs) {
    for (const name of names) {
      for (const ext of extensions) {
        const candidate = ext && !name.endsWith(ext) ? join(dir, `${name}${ext}`) : join(dir, name);
        if (isExecutableFile(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

function spawnShimmedProcess(
  binaryPath: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
  } = {},
): ChildProcessWithoutNullStreams {
  const ext = extname(binaryPath).toLowerCase();
  const isPs1 = process.platform === 'win32' && ext === '.ps1';
  const spawnCommand = isPs1 ? 'powershell.exe' : binaryPath;
  const spawnArgs = isPs1
    ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', binaryPath, ...args]
    : [...args];
  const useShell = process.platform === 'win32' && (ext === '.cmd' || ext === '.bat');

  return spawn(spawnCommand, spawnArgs, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.env ? { env: options.env } : {}),
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: useShell,
    windowsHide: true,
  });
}

function terminateChildProcess(child: ChildProcessWithoutNullStreams): void {
  try {
    child.stdin.end();
  } catch {
    // Ignore
  }
  try {
    if (process.platform === 'win32') {
      child.kill();
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    // Ignore already exited
  }
}

export function validateAcpProfileName(profile: string): string {
  if (!ACP_PROFILE_NAME_RE.test(profile) || profile.includes('..')) {
    throw new Error(
      `Invalid ACP profile name '${profile}': use 1-64 alphanumeric, '.', '_', or '-' characters`,
    );
  }
  return profile;
}

export function getAcpProfileDir(stateDir: string, agentId: AcpBinaryId, profile: string): string {
  validateAcpProfileName(profile);
  return join(stateDir, 'acp-profiles', agentId, profile);
}

function ensureAcpProfileDir(stateDir: string, agentId: AcpBinaryId, profile: string): string {
  const profileDir = getAcpProfileDir(stateDir, agentId, profile);
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  if (agentId === 'opencode') {
    mkdirSync(join(profileDir, 'config'), { recursive: true, mode: 0o700 });
    mkdirSync(join(profileDir, 'data'), { recursive: true, mode: 0o700 });
  }
  return profileDir;
}

function readProfilesFile(stateDir: string): AcpProfilesFile {
  const filePath = join(stateDir, ACP_PROFILES_FILENAME);
  if (!existsSync(filePath)) {
    return { activeProfiles: {}, profiles: {} };
  }
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<AcpProfilesFile>;
    const activeProfiles: Partial<Record<AcpBinaryId, string>> = {};
    const profiles: Partial<Record<AcpBinaryId, string[]>> = {};

    if (parsed.activeProfiles && typeof parsed.activeProfiles === 'object') {
      for (const [k, v] of Object.entries(parsed.activeProfiles)) {
        if (isAcpBinaryId(k) && typeof v === 'string' && ACP_PROFILE_NAME_RE.test(v) && !v.includes('..')) {
          activeProfiles[k] = v;
        }
      }
    }
    if (parsed.profiles && typeof parsed.profiles === 'object') {
      for (const [k, v] of Object.entries(parsed.profiles)) {
        if (isAcpBinaryId(k) && Array.isArray(v)) {
          profiles[k] = v.filter(
            (p): p is string => typeof p === 'string' && ACP_PROFILE_NAME_RE.test(p) && !p.includes('..'),
          );
        }
      }
    }
    return { activeProfiles, profiles };
  } catch {
    return { activeProfiles: {}, profiles: {} };
  }
}

function writeProfilesFile(stateDir: string, data: AcpProfilesFile): void {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const filePath = join(stateDir, ACP_PROFILES_FILENAME);
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function listAcpProfiles(
  stateDir: string | undefined,
  agentId: AcpBinaryId,
): { profiles: string[]; activeProfile: string } {
  if (!stateDir) {
    return { profiles: ['default'], activeProfile: 'default' };
  }

  const data = readProfilesFile(stateDir);
  const discovered = new Set<string>(['default']);
  for (const name of data.profiles[agentId] ?? []) {
    discovered.add(name);
  }

  const agentProfilesDir = join(stateDir, 'acp-profiles', agentId);
  if (existsSync(agentProfilesDir)) {
    try {
      for (const entry of readdirSync(agentProfilesDir, { withFileTypes: true })) {
        if (entry.isDirectory() && ACP_PROFILE_NAME_RE.test(entry.name) && !entry.name.includes('..')) {
          discovered.add(entry.name);
        }
      }
    } catch {
      // Ignore unreadable directory
    }
  }

  const others = Array.from(discovered)
    .filter((name) => name !== 'default')
    .sort();
  const profiles = ['default', ...others];
  const candidateActive = data.activeProfiles[agentId] ?? 'default';
  const activeProfile = discovered.has(candidateActive) ? candidateActive : 'default';
  return { profiles, activeProfile };
}

/**
 * Sets (and optionally creates) the active isolated CLI auth profile for `agentId`.
 */
export function setAcpProfile(
  stateDir: string,
  agentId: AcpBinaryId,
  profile: string,
  create = false,
): DetectedAcpAgent[] {
  if (!isAcpBinaryId(agentId)) {
    throw new Error(`Unsupported ACP agent '${String(agentId)}'`);
  }
  const cleanProfile = validateAcpProfileName(profile);
  const data = readProfilesFile(stateDir);
  const current = listAcpProfiles(stateDir, agentId);

  if (cleanProfile !== 'default' && !current.profiles.includes(cleanProfile)) {
    if (!create) {
      throw new Error(`ACP profile '${cleanProfile}' does not exist for '${agentId}'`);
    }
    ensureAcpProfileDir(stateDir, agentId, cleanProfile);
    const nextList = Array.from(new Set([...(data.profiles[agentId] ?? []), cleanProfile]));
    data.profiles[agentId] = nextList;
  } else if (cleanProfile !== 'default' && create) {
    ensureAcpProfileDir(stateDir, agentId, cleanProfile);
  }

  data.activeProfiles[agentId] = cleanProfile;
  writeProfilesFile(stateDir, data);
  return detectLocalAcpAgents(stateDir);
}

/**
 * Builds isolated environment variables when `profile !== 'default'` and `stateDir` is provided.
 */
export function buildAcpProfileEnv(
  stateDir: string | undefined,
  agentId: AcpBinaryId,
  profile: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const cleanProfile = validateAcpProfileName(profile);
  if (!stateDir || cleanProfile === 'default') {
    return { ...baseEnv };
  }
  const profileDir = ensureAcpProfileDir(stateDir, agentId, cleanProfile);
  switch (agentId) {
    case 'claude':
      return {
        ...baseEnv,
        CLAUDE_CONFIG_DIR: profileDir,
      };
    case 'gemini':
      return {
        ...baseEnv,
        GEMINI_CLI_HOME: profileDir,
      };
    case 'opencode':
      return {
        ...baseEnv,
        XDG_CONFIG_HOME: join(profileDir, 'config'),
        XDG_DATA_HOME: join(profileDir, 'data'),
      };
    case 'codex':
      return {
        ...baseEnv,
        CODEX_HOME: profileDir,
      };
    default:
      return { ...baseEnv };
  }
}

/**
 * Checks existence of credential/auth config files without reading or logging secret values.
 */
function detectAcpAuthStatus(
  agentId: AcpBinaryId,
  stateDir: string | undefined,
  activeProfile: string,
): 'authenticated' | 'unauthenticated' | 'unknown' {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');

  if (stateDir && activeProfile !== 'default') {
    const profileDir = getAcpProfileDir(stateDir, agentId, activeProfile);
    const candidates: string[] = [];
    switch (agentId) {
      case 'claude':
        candidates.push(
          join(profileDir, '.credentials.json'),
          join(profileDir, 'credentials.json'),
          join(profileDir, '.claude.json'),
          join(profileDir, 'auth.json'),
        );
        break;
      case 'gemini':
        candidates.push(
          join(profileDir, '.gemini', 'oauth_creds.json'),
          join(profileDir, '.gemini', 'google_accounts.json'),
          join(profileDir, 'oauth_creds.json'),
        );
        break;
      case 'opencode':
        candidates.push(
          join(profileDir, 'data', 'opencode', 'auth.json'),
          join(profileDir, 'config', 'opencode', 'auth.json'),
          join(profileDir, 'config', 'opencode', 'opencode.json'),
        );
        break;
      case 'codex':
        candidates.push(
          join(profileDir, 'auth.json'),
          join(profileDir, 'credentials.json'),
        );
        break;
      default:
        return 'unknown';
    }
    return candidates.some((p) => existsSync(p)) ? 'authenticated' : 'unauthenticated';
  }

  switch (agentId) {
    case 'claude': {
      const claudeDir = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
      const candidates = [
        join(claudeDir, '.credentials.json'),
        join(claudeDir, 'credentials.json'),
        join(claudeDir, '.claude.json'),
        join(home, '.claude.json'),
        join(home, '.config', 'claude-code', 'auth.json'),
      ];
      return candidates.some((p) => existsSync(p)) ? 'authenticated' : 'unauthenticated';
    }
    case 'gemini': {
      const geminiHome = process.env.GEMINI_CLI_HOME || home;
      const candidates = [
        join(geminiHome, '.gemini', 'oauth_creds.json'),
        join(geminiHome, '.gemini', 'google_accounts.json'),
      ];
      return candidates.some((p) => existsSync(p)) ? 'authenticated' : 'unauthenticated';
    }
    case 'opencode': {
      const xdgData = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
      const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, '.config');
      const candidates = [
        join(xdgData, 'opencode', 'auth.json'),
        join(localAppData, 'opencode', 'auth.json'),
        join(xdgConfig, 'opencode', 'auth.json'),
        join(xdgConfig, 'opencode', 'opencode.json'),
      ];
      return candidates.some((p) => existsSync(p)) ? 'authenticated' : 'unauthenticated';
    }
    case 'codex': {
      const codexHome = process.env.CODEX_HOME || join(home, '.codex');
      const candidates = [
        join(codexHome, 'auth.json'),
        join(codexHome, 'credentials.json'),
      ];
      return candidates.some((p) => existsSync(p)) ? 'authenticated' : 'unauthenticated';
    }
    default:
      return 'unknown';
  }
}

/**
 * Detects local external ACP agent CLIs (`opencode`, `claude`, `gemini`, `agy`, `codex`,
 * `copilot`, `grok`) with honest capability, auth, and isolated profile metadata.
 */
export function detectLocalAcpAgents(stateDir?: string): DetectedAcpAgent[] {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const extraDirs = getExtraCliDirs();

  const opencodePath = resolveOnPath(['opencode'], [
    join(home, '.opencode', 'bin'),
    join(localAppData, 'Programs', 'opencode'),
    join(localAppData, 'opencode'),
    ...extraDirs,
  ]);

  const claudeAcpPath = resolveOnPath(['claude-agent-acp'], extraDirs);
  const vanillaClaudePath = claudeAcpPath ? null : resolveOnPath(['claude'], extraDirs);

  const geminiPath = resolveOnPath(['gemini'], extraDirs);

  const agyPath = resolveOnPath(['agy'], [
    join(localAppData, 'Programs', 'Antigravity', 'bin'),
    join(localAppData, 'Programs', 'antigravity', 'bin'),
    join(home, '.antigravity', 'bin'),
    ...extraDirs,
  ]);

  const codexPath = resolveOnPath(['codex-acp', 'codex'], [
    ...extraDirs,
    join(home, '.cargo', 'bin'),
  ]);

  const copilotPath = resolveOnPath(['copilot'], [
    ...extraDirs,
    join(localAppData, 'Programs', 'copilot'),
  ]);

  const grokPath = resolveOnPath(['grok'], [
    ...extraDirs,
    join(home, '.grok', 'bin'),
  ]);

  const enrich = (agent: DetectedAcpAgent): DetectedAcpAgent => {
    const spec = ACP_INSTALL_SPECS[agent.id];
    const { profiles, activeProfile } = listAcpProfiles(stateDir, agent.id);
    const authStatus = detectAcpAuthStatus(agent.id, stateDir, activeProfile);
    return {
      ...agent,
      installable: spec.installable,
      authStatus,
      authHint: spec.authHint,
      profiles,
      activeProfile,
    };
  };

  return [
    enrich({
      id: 'opencode',
      label: 'OpenCode ACP',
      binaryPath: opencodePath ?? 'opencode',
      available: opencodePath !== null,
      clientBrokerFs: false,
      clientBrokerTerminal: false,
      clientBrokerPermission: false,
      supportsMidTurnSteer: true,
      note: 'Runs local FS and shell directly (workspace guarded by worker allowedRoots)',
    }),
    enrich({
      id: 'claude',
      label: 'Claude Agent ACP',
      binaryPath: claudeAcpPath ?? vanillaClaudePath ?? 'claude-agent-acp',
      available: claudeAcpPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: false,
      clientBrokerPermission: true,
      supportsMidTurnSteer: true,
      note: vanillaClaudePath
        ? 'Found Claude CLI, but ACP requires @zed-industries/claude-agent-acp (run: pnpm add -g @zed-industries/claude-agent-acp)'
        : 'Supports client-brokered FS & permission prompts (requires local Claude auth)',
    }),
    enrich({
      id: 'gemini',
      label: 'Gemini ACP',
      binaryPath: geminiPath ?? 'gemini',
      available: geminiPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'Gemini CLI ACP mode (--acp)',
    }),
    enrich({
      id: 'agy',
      label: 'Antigravity ACP',
      binaryPath: agyPath ?? 'agy',
      available: agyPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: agyPath
        ? 'Antigravity CLI ACP mode (agy acp)'
        : (ACP_INSTALL_SPECS.agy.note ?? 'Antigravity CLI ACP mode (agy acp)'),
    }),
    enrich({
      id: 'codex',
      label: 'OpenAI Codex ACP',
      binaryPath: codexPath ?? 'codex-acp',
      available: codexPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'OpenAI Codex ACP (codex-acp / codex app-server)',
    }),
    enrich({
      id: 'copilot',
      label: 'GitHub Copilot ACP',
      binaryPath: copilotPath ?? 'copilot',
      available: copilotPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: copilotPath
        ? 'GitHub Copilot CLI ACP mode (--acp --stdio)'
        : (ACP_INSTALL_SPECS.copilot.note ?? 'GitHub Copilot CLI ACP mode (--acp --stdio)'),
    }),
    enrich({
      id: 'grok',
      label: 'Grok Build ACP',
      binaryPath: grokPath ?? 'grok',
      available: grokPath !== null,
      clientBrokerFs: false,
      clientBrokerTerminal: false,
      clientBrokerPermission: false,
      supportsMidTurnSteer: false,
      note: grokPath
        ? 'Grok Build CLI ACP mode (grok agent stdio)'
        : (ACP_INSTALL_SPECS.grok.note ?? 'Grok Build CLI ACP mode (grok agent stdio)'),
    }),
  ];
}

/**
 * Installs an allowlisted official ACP package globally via `pnpm add -g` or `npm install -g`.
 * Never executes arbitrary shell commands from Hub (Sacred Zone #4).
 */
export async function installAcpAgent(
  agentId: AcpBinaryId,
  options?: { stateDir?: string; timeoutMs?: number },
): Promise<AcpInstallResult> {
  if (!isAcpBinaryId(agentId)) {
    return {
      ok: false,
      agentId,
      error: `Unknown ACP agent '${String(agentId)}'`,
    };
  }

  const spec = ACP_INSTALL_SPECS[agentId];
  if (!spec.installable || !spec.packageName) {
    return {
      ok: false,
      agentId,
      error: spec.note ?? `Agent '${agentId}' is not auto-installable`,
    };
  }

  const extraDirs = getExtraCliDirs();
  const pnpmPath = resolveOnPath(['pnpm'], extraDirs);
  const npmPath = pnpmPath ? null : resolveOnPath(['npm'], extraDirs);
  const pkgManager = pnpmPath ?? npmPath;
  if (!pkgManager) {
    return {
      ok: false,
      agentId,
      error: 'Neither pnpm nor npm was found on PATH to install ACP package',
    };
  }

  const args = pnpmPath ? ['add', '-g', spec.packageName] : ['install', '-g', spec.packageName];
  const timeoutMs = options?.timeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;

  return new Promise<AcpInstallResult>((resolve) => {
    const child = spawnShimmedProcess(pkgManager, args);
    let outputBuf = '';
    let settled = false;

    const appendOutput = (chunk: Buffer) => {
      outputBuf += chunk.toString('utf8');
      if (outputBuf.length > MAX_OUTPUT_CHARS * 2) {
        outputBuf = outputBuf.slice(-MAX_OUTPUT_CHARS);
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      terminateChildProcess(child);
      const output = outputBuf.trim().slice(-MAX_OUTPUT_CHARS);
      const res: AcpInstallResult = {
        ok: false,
        agentId,
        error: `Install timed out after ${timeoutMs}ms`,
      };
      if (output) res.output = output;
      resolve(res);
    }, timeoutMs);

    child.stdout.on('data', appendOutput);
    child.stderr.on('data', appendOutput);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const output = outputBuf.trim().slice(-MAX_OUTPUT_CHARS);
      const res: AcpInstallResult = {
        ok: false,
        agentId,
        error: `Install failed to start: ${err.message}`,
      };
      if (output) res.output = output;
      resolve(res);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const output = outputBuf.trim().slice(-MAX_OUTPUT_CHARS);
      if (code === 0) {
        const detected = detectLocalAcpAgents(options?.stateDir).find((a) => a.id === agentId);
        const res: AcpInstallResult = {
          ok: true,
          agentId,
        };
        if (detected?.available) res.installedPath = detected.binaryPath;
        if (output) res.output = output;
        resolve(res);
      } else {
        const res: AcpInstallResult = {
          ok: false,
          agentId,
          error: `Install exited with code ${code ?? 'unknown'}`,
        };
        if (output) res.output = output;
        resolve(res);
      }
    });
  });
}

function extractAuthChallenge(text: string): { authUrl?: string; deviceCode?: string } {
  const clean = text.replace(ANSI_ESCAPE_RE, '');
  const urlMatch = clean.match(/https:\/\/[^\s"'<>)\]]+/i);
  const authUrl = urlMatch?.[0]?.replace(/[.,;:!?]+$/, '');

  const labeledCodeMatch = clean.match(
    /(?:device\s+code|one[- ]time\s+code|enter\s+code|verification\s+code|user\s+code|code)\s*[:=]\s*([A-Z0-9]{4,}(?:-[A-Z0-9]{4,})+)/i,
  );
  const bareCodeMatch = clean.match(/\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/);
  const deviceCode = labeledCodeMatch?.[1] ?? bareCodeMatch?.[1];

  const out: { authUrl?: string; deviceCode?: string } = {};
  if (authUrl) out.authUrl = authUrl;
  if (deviceCode) out.deviceCode = deviceCode;
  return out;
}

function resolveLoginCommand(agentId: AcpBinaryId): {
  ok: true;
  binaryPath: string;
  args: string[];
} | {
  ok: false;
  error: string;
} {
  const extraDirs = getExtraCliDirs();
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');

  switch (agentId) {
    case 'claude': {
      const bin = resolveOnPath(['claude'], extraDirs);
      if (!bin) {
        return {
          ok: false,
          error: 'Claude Code CLI (`claude`) is not installed on PATH for `claude login`',
        };
      }
      return { ok: true, binaryPath: bin, args: ['login'] };
    }
    case 'opencode': {
      const bin = resolveOnPath(['opencode'], [
        join(home, '.opencode', 'bin'),
        join(localAppData, 'Programs', 'opencode'),
        join(localAppData, 'opencode'),
        ...extraDirs,
      ]);
      if (!bin) {
        return { ok: false, error: 'OpenCode CLI (`opencode`) is not installed' };
      }
      return { ok: true, binaryPath: bin, args: ['auth', 'login'] };
    }
    case 'gemini': {
      const bin = resolveOnPath(['gemini'], extraDirs);
      if (!bin) {
        return { ok: false, error: 'Gemini CLI (`gemini`) is not installed' };
      }
      return { ok: true, binaryPath: bin, args: [] };
    }
    case 'codex': {
      const bin = resolveOnPath(['codex', 'codex-acp'], [
        ...extraDirs,
        join(home, '.cargo', 'bin'),
      ]);
      if (!bin) {
        return { ok: false, error: 'Codex CLI (`codex`) is not installed' };
      }
      return { ok: true, binaryPath: bin, args: ['login'] };
    }
    default:
      return {
        ok: false,
        error: `Managed login is not supported for '${agentId}'. ${ACP_INSTALL_SPECS[agentId].note ?? ''}`.trim(),
      };
  }
}

/**
 * Spawns an official ACP CLI login command with isolated profile env vars, captures any
 * `https://...` login URL and device code within 12s, and lets the login finish in the
 * background while triggering `onPolicyChanged` upon completion.
 */
export async function startAcpLogin(
  agentId: AcpBinaryId,
  profile = 'default',
  options?: StartAcpLoginOptions,
): Promise<AcpLoginChallengeResult> {
  if (!isAcpBinaryId(agentId)) {
    return {
      ok: false,
      agentId,
      profile,
      status: 'failed',
      error: `Unknown ACP agent '${String(agentId)}'`,
    };
  }

  let cleanProfile: string;
  try {
    cleanProfile = validateAcpProfileName(profile);
  } catch (err) {
    return {
      ok: false,
      agentId,
      profile,
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const cmd = resolveLoginCommand(agentId);
  if (!cmd.ok) {
    return {
      ok: false,
      agentId,
      profile: cleanProfile,
      status: 'failed',
      error: cmd.error,
    };
  }

  const env = buildAcpProfileEnv(options?.stateDir, agentId, cleanProfile);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const child = spawnShimmedProcess(cmd.binaryPath, cmd.args, { env });
  options?.onRegisterBackgroundProcess?.(child);

  return new Promise<AcpLoginChallengeResult>((resolve) => {
    let outputBuf = '';
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAllTimers = () => {
      clearTimeout(timeoutTimer);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
    };

    const buildResult = (
      status: AcpLoginChallengeResult['status'],
      ok: boolean,
      error?: string,
    ): AcpLoginChallengeResult => {
      const challenge = extractAuthChallenge(outputBuf);
      const output = outputBuf.replace(ANSI_ESCAPE_RE, '').trim().slice(-MAX_OUTPUT_CHARS);
      const result: AcpLoginChallengeResult = {
        ok,
        agentId,
        profile: cleanProfile,
        status,
      };
      if (challenge.authUrl) result.authUrl = challenge.authUrl;
      if (challenge.deviceCode) result.deviceCode = challenge.deviceCode;
      if (output) result.output = output;
      if (error) result.error = error;
      return result;
    };

    const settle = (result: AcpLoginChallengeResult) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      resolve(result);
    };

    const onChunk = (chunk: Buffer) => {
      outputBuf += chunk.toString('utf8');
      if (outputBuf.length > MAX_OUTPUT_CHARS * 2) {
        outputBuf = outputBuf.slice(-MAX_OUTPUT_CHARS);
      }
      if (settled) {
        return;
      }
      const { authUrl, deviceCode } = extractAuthChallenge(outputBuf);
      if (authUrl && deviceCode) {
        if (graceTimer) clearTimeout(graceTimer);
        graceTimer = setTimeout(() => {
          settle(buildResult('awaiting_browser', true));
        }, 50);
      } else if (authUrl && !graceTimer) {
        graceTimer = setTimeout(() => {
          settle(buildResult('awaiting_browser', true));
        }, Math.min(LOGIN_URL_GRACE_MS, timeoutMs));
      }
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      const { authUrl } = extractAuthChallenge(outputBuf);
      if (authUrl) {
        settle(buildResult('awaiting_browser', true));
      } else {
        terminateChildProcess(child);
        settle(
          buildResult(
            'failed',
            false,
            `Timed out waiting for login URL or completion after ${timeoutMs}ms`,
          ),
        );
      }
    }, timeoutMs);

    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    child.on('error', (err) => {
      if (!settled) {
        settle(buildResult('failed', false, `Login process error: ${err.message}`));
      }
      options?.onPolicyChanged?.();
    });

    child.on('close', (code) => {
      if (!settled) {
        if (code === 0) {
          settle(buildResult('authenticated', true));
        } else {
          settle(
            buildResult(
              'failed',
              false,
              `Login command exited with code ${code ?? 'unknown'}`,
            ),
          );
        }
      }
      options?.onPolicyChanged?.();
    });
  });
}

/**
 * Resolves exact CLI flags for spawning each supported ACP agent binary.
 */
export function resolveAcpSpawnArgs(agentId: AcpBinaryId, binaryPath: string): string[] {
  const base = basename(binaryPath).toLowerCase();
  switch (agentId) {
    case 'opencode':
      return ['acp'];
    case 'claude':
      return base.includes('claude-agent-acp') ? [] : ['--acp'];
    case 'gemini':
      return ['--acp'];
    case 'agy':
      return ['acp'];
    case 'codex':
      return base.includes('codex-acp') ? [] : ['app-server'];
    case 'copilot':
      return ['--acp', '--stdio'];
    case 'grok':
      return ['agent', 'stdio'];
  }
}

/**
 * Spawns and bridges NDJSON JSON-RPC lines for local ACP agents (`opencode`, `claude`, `gemini`,
 * `agy`, `codex`, `copilot`, `grok`) strictly gated by `policy.allowedAcpBinaries` and
 * `policy.allowedRoots`, with isolated CLI auth profiles and managed login support.
 */
export class AcpRunner {
  private readonly sessions = new Map<string, AcpSessionState>();
  private readonly activeLoginProcesses = new Set<ChildProcessWithoutNullStreams>();
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly callbacks: AcpRunnerCallbacks;
  private readonly stateDir: string | undefined;

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    callbacks: AcpRunnerCallbacks,
    stateDir?: string,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.callbacks = callbacks;
    this.stateDir = stateDir;
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  spawnSession(
    acpSessionId: string,
    agentId: AcpBinaryId,
    cwd: string,
    profile?: string,
  ): void {
    const policy = this.getPolicy();

    if (!isAcpBinaryAllowed(agentId, policy)) {
      const reason = `ACP agent '${agentId}' is not permitted by worker policy allowedAcpBinaries`;
      this.recordActivity('policy', `acp_spawn ${agentId}`, reason, false);
      this.callbacks.onClosed(acpSessionId, reason);
      return;
    }

    const cwdCheck = resolveAndValidatePath(cwd, policy.allowedRoots, policy.allowedRoots[0]);
    if (!cwdCheck.ok) {
      this.recordActivity('policy', `acp_spawn ${agentId} cwd=${cwd}`, cwdCheck.reason, false);
      this.callbacks.onClosed(acpSessionId, cwdCheck.reason);
      return;
    }

    const detected = detectLocalAcpAgents(this.stateDir).find((a) => a.id === agentId);
    if (!detected || !detected.available) {
      const reason =
        detected &&
        detected.id === 'claude' &&
        detected.binaryPath !== 'claude-agent-acp' &&
        detected.note
          ? detected.note
          : `ACP binary for '${agentId}' is not installed on this worker`;
      this.recordActivity('acp', `acp_spawn ${agentId}`, reason, false);
      this.callbacks.onClosed(acpSessionId, reason);
      return;
    }

    if (!isAcpBinaryAllowed(detected.binaryPath, policy)) {
      const reason = `Resolved ACP binary '${detected.binaryPath}' is not permitted by worker policy`;
      this.recordActivity('policy', `acp_spawn ${agentId}`, reason, false);
      this.callbacks.onClosed(acpSessionId, reason);
      return;
    }

    let resolvedProfile: string;
    try {
      resolvedProfile = profile
        ? validateAcpProfileName(profile)
        : (detected.activeProfile ?? 'default');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.recordActivity('policy', `acp_spawn ${agentId}`, reason, false);
      this.callbacks.onClosed(acpSessionId, reason);
      return;
    }

    if (this.sessions.has(acpSessionId)) {
      this.killSession(acpSessionId, 'Replaced by new ACP session');
    }

    const args = resolveAcpSpawnArgs(agentId, detected.binaryPath);
    const env = buildAcpProfileEnv(this.stateDir, agentId, resolvedProfile);
    const child = spawnShimmedProcess(detected.binaryPath, args, {
      cwd: cwdCheck.resolvedPath,
      env,
    });

    const state: AcpSessionState = {
      acpSessionId,
      agentId,
      child,
      stdoutBuf: '',
      stderrTail: Buffer.alloc(0),
      closed: false,
    };
    this.sessions.set(acpSessionId, state);
    this.recordActivity(
      'acp',
      `spawn ${agentId} profile=${resolvedProfile} (${cwdCheck.resolvedPath})`,
      'started',
      true,
    );

    child.stdout.on('data', (chunk: Buffer) => {
      if (state.closed) {
        return;
      }
      state.stdoutBuf += chunk.toString('utf8');
      let nl = state.stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = state.stdoutBuf.slice(0, nl).trim();
        state.stdoutBuf = state.stdoutBuf.slice(nl + 1);
        nl = state.stdoutBuf.indexOf('\n');
        if (!line) {
          continue;
        }
        try {
          const parsed = JSON.parse(line) as unknown;
          this.callbacks.onRpc(acpSessionId, parsed);
        } catch {
          // Ignore non-JSON diagnostic lines emitted before JSON-RPC
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (state.closed || chunk.length === 0) {
        return;
      }
      const combined =
        state.stderrTail.length === 0 ? chunk : Buffer.concat([state.stderrTail, chunk]);
      state.stderrTail =
        combined.length > MAX_STDERR_TAIL_BYTES
          ? combined.subarray(combined.length - MAX_STDERR_TAIL_BYTES)
          : combined;
    });

    child.on('error', (err) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(acpSessionId);
      const stderrText = state.stderrTail.toString('utf8').trim();
      const suffix = stderrText.length > 0 ? `: ${stderrText}` : '';
      this.callbacks.onClosed(acpSessionId, `ACP process error: ${err.message}${suffix}`);
    });

    child.on('close', (code, signal) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(acpSessionId);
      const baseReason = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
      const stderrText = state.stderrTail.toString('utf8').trim();
      const details =
        code !== 0 && stderrText.length > 0
          ? `ACP exited (${baseReason}): ${stderrText}`
          : `ACP exited (${baseReason})`;
      this.callbacks.onClosed(acpSessionId, details);
    });
  }

  async startLogin(
    agentId: AcpBinaryId,
    profile?: string,
    timeoutMs?: number,
  ): Promise<AcpLoginChallengeResult> {
    const resolvedProfile =
      profile ?? listAcpProfiles(this.stateDir, agentId).activeProfile;
    const loginOptions: StartAcpLoginOptions = {
      onRegisterBackgroundProcess: (child) => {
        this.activeLoginProcesses.add(child);
        child.once('close', () => {
          this.activeLoginProcesses.delete(child);
        });
      },
    };
    if (this.stateDir !== undefined) loginOptions.stateDir = this.stateDir;
    if (timeoutMs !== undefined) loginOptions.timeoutMs = timeoutMs;
    if (this.callbacks.onPolicyChanged !== undefined) {
      loginOptions.onPolicyChanged = this.callbacks.onPolicyChanged;
    }
    return startAcpLogin(agentId, resolvedProfile, loginOptions);
  }

  sendRpc(acpSessionId: string, jsonRpc: unknown): void {
    const state = this.sessions.get(acpSessionId);
    if (!state || state.closed || state.child.stdin.destroyed) {
      return;
    }
    state.child.stdin.write(`${JSON.stringify(jsonRpc)}\n`);
  }

  killSession(acpSessionId: string, reason = 'Killed by request'): void {
    const state = this.sessions.get(acpSessionId);
    if (!state) {
      return;
    }
    this.sessions.delete(acpSessionId);
    if (!state.closed) {
      state.closed = true;
      terminateChildProcess(state.child);
      this.callbacks.onClosed(acpSessionId, reason);
    }
  }

  killAll(): number {
    let count = this.sessions.size;
    for (const [acpSessionId, state] of this.sessions) {
      this.sessions.delete(acpSessionId);
      if (!state.closed) {
        state.closed = true;
        terminateChildProcess(state.child);
        this.callbacks.onClosed(acpSessionId, 'Killed by Pause All / Revoke');
      }
    }
    for (const loginChild of this.activeLoginProcesses) {
      this.activeLoginProcesses.delete(loginChild);
      terminateChildProcess(loginChild);
      count += 1;
    }
    return count;
  }

  private recordActivity(
    kind: 'acp' | 'policy',
    details: string,
    result: string,
    allowed: boolean,
  ): void {
    const entry = this.activityLog.append({
      agent: 'acp-runner',
      kind,
      details,
      result,
      durationMs: null,
      allowed,
    });
    this.callbacks.onActivity?.(entry);
  }
}
