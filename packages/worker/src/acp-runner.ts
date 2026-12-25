import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, extname, join } from 'node:path';
import type { DetectedAcpAgent } from '@cake/shared';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import {
  type AcpBinaryId,
  isAcpBinaryAllowed,
  resolveAndValidatePath,
  type WorkerPolicyFile,
} from './policy.js';

export interface AcpRunnerCallbacks {
  onRpc: (acpSessionId: string, jsonRpc: unknown) => void;
  onClosed: (acpSessionId: string, reason: string) => void;
  onActivity?: (entry: WorkerLocalActivityEntry) => void;
}

interface AcpSessionState {
  acpSessionId: string;
  agentId: AcpBinaryId;
  child: ChildProcessWithoutNullStreams;
  stdoutBuf: string;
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

/**
 * Detects local external ACP agent CLIs (`opencode`, `claude`, `gemini`, `agy`, `codex`,
 * `copilot`, `grok`) with honest capability metadata.
 */
export function detectLocalAcpAgents(): DetectedAcpAgent[] {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const npmBinDir = join(appData, 'npm');
  const localBinDir = join(home, '.local', 'bin');

  const opencodePath = resolveOnPath(['opencode'], [
    join(home, '.opencode', 'bin'),
    join(localAppData, 'Programs', 'opencode'),
    join(localAppData, 'opencode'),
    localBinDir,
  ]);

  const claudePath = resolveOnPath(['claude-agent-acp', 'claude'], [npmBinDir, localBinDir]);

  const geminiPath = resolveOnPath(['gemini'], [npmBinDir, localBinDir]);

  const agyPath = resolveOnPath(['agy'], [
    join(localAppData, 'Programs', 'Antigravity', 'bin'),
    join(localAppData, 'Programs', 'antigravity', 'bin'),
    join(home, '.antigravity', 'bin'),
    npmBinDir,
    localBinDir,
  ]);

  const codexPath = resolveOnPath(['codex-acp', 'codex'], [
    npmBinDir,
    join(home, '.cargo', 'bin'),
    localBinDir,
  ]);

  const copilotPath = resolveOnPath(['copilot'], [
    npmBinDir,
    join(localAppData, 'Programs', 'copilot'),
    localBinDir,
  ]);

  const grokPath = resolveOnPath(['grok'], [
    npmBinDir,
    join(home, '.grok', 'bin'),
    localBinDir,
  ]);

  return [
    {
      id: 'opencode',
      label: 'OpenCode ACP',
      binaryPath: opencodePath ?? 'opencode',
      available: opencodePath !== null,
      clientBrokerFs: false,
      clientBrokerTerminal: false,
      clientBrokerPermission: false,
      supportsMidTurnSteer: true,
      note: 'Runs local FS and shell directly (workspace guarded by worker allowedRoots)',
    },
    {
      id: 'claude',
      label: 'Claude Agent ACP',
      binaryPath: claudePath ?? 'claude-agent-acp',
      available: claudePath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: false,
      clientBrokerPermission: true,
      supportsMidTurnSteer: true,
      note: 'Supports client-brokered FS & permission prompts (requires local Claude auth)',
    },
    {
      id: 'gemini',
      label: 'Gemini ACP',
      binaryPath: geminiPath ?? 'gemini',
      available: geminiPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'Gemini CLI ACP mode (--acp)',
    },
    {
      id: 'agy',
      label: 'Antigravity ACP',
      binaryPath: agyPath ?? 'agy',
      available: agyPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'Antigravity CLI ACP mode (agy acp)',
    },
    {
      id: 'codex',
      label: 'OpenAI Codex ACP',
      binaryPath: codexPath ?? 'codex-acp',
      available: codexPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'OpenAI Codex ACP (codex-acp / codex app-server)',
    },
    {
      id: 'copilot',
      label: 'GitHub Copilot ACP',
      binaryPath: copilotPath ?? 'copilot',
      available: copilotPath !== null,
      clientBrokerFs: true,
      clientBrokerTerminal: true,
      clientBrokerPermission: true,
      supportsMidTurnSteer: false,
      note: 'GitHub Copilot CLI ACP mode (--acp --stdio)',
    },
    {
      id: 'grok',
      label: 'Grok Build ACP',
      binaryPath: grokPath ?? 'grok',
      available: grokPath !== null,
      clientBrokerFs: false,
      clientBrokerTerminal: false,
      clientBrokerPermission: false,
      supportsMidTurnSteer: false,
      note: 'Grok Build CLI ACP mode (grok agent stdio)',
    },
  ];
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
 * `policy.allowedRoots`.
 */
export class AcpRunner {
  private readonly sessions = new Map<string, AcpSessionState>();
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly callbacks: AcpRunnerCallbacks;

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    callbacks: AcpRunnerCallbacks,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.callbacks = callbacks;
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  spawnSession(acpSessionId: string, agentId: AcpBinaryId, cwd: string): void {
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

    const detected = detectLocalAcpAgents().find((a) => a.id === agentId);
    if (!detected || !detected.available) {
      const reason = `ACP binary for '${agentId}' is not installed on this worker`;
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

    if (this.sessions.has(acpSessionId)) {
      this.killSession(acpSessionId, 'Replaced by new ACP session');
    }

    const args = resolveAcpSpawnArgs(agentId, detected.binaryPath);
    const ext = extname(detected.binaryPath).toLowerCase();
    const isPs1 = process.platform === 'win32' && ext === '.ps1';
    const spawnCommand = isPs1 ? 'powershell.exe' : detected.binaryPath;
    const spawnArgs = isPs1
      ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', detected.binaryPath, ...args]
      : args;
    const useShell = process.platform === 'win32' && (ext === '.cmd' || ext === '.bat');

    const child = spawn(spawnCommand, spawnArgs, {
      cwd: cwdCheck.resolvedPath,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: useShell,
      windowsHide: true,
    });

    const state: AcpSessionState = {
      acpSessionId,
      agentId,
      child,
      stdoutBuf: '',
      closed: false,
    };
    this.sessions.set(acpSessionId, state);
    this.recordActivity(
      'acp',
      `spawn ${agentId} (${cwdCheck.resolvedPath})`,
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

    child.stderr.on('data', () => {
      // Keep stderr out of JSON-RPC stream
    });

    child.on('error', (err) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(acpSessionId);
      this.callbacks.onClosed(acpSessionId, `ACP process error: ${err.message}`);
    });

    child.on('close', (code, signal) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(acpSessionId);
      const reason = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
      this.callbacks.onClosed(acpSessionId, `ACP exited (${reason})`);
    });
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
      this.terminateChild(state.child);
      this.callbacks.onClosed(acpSessionId, reason);
    }
  }

  killAll(): number {
    const count = this.sessions.size;
    for (const [acpSessionId, state] of this.sessions) {
      this.sessions.delete(acpSessionId);
      if (!state.closed) {
        state.closed = true;
        this.terminateChild(state.child);
        this.callbacks.onClosed(acpSessionId, 'Killed by Pause All / Revoke');
      }
    }
    return count;
  }

  private terminateChild(child: ChildProcessWithoutNullStreams): void {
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
