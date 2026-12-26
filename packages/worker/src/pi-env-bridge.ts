import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localDaemon } from '@earendil-works/pi-env';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import {
  encodePiEnvErrorFrame,
  inspectPiEnvRequest,
  parsePiEnvFrames,
  PI_ENV_FRAME_TYPE,
  type WorkerPolicyFile,
} from './policy.js';

export interface PiEnvBridgeCallbacks {
  onReady: (sessionId: string, token: string) => void;
  onFrameData: (sessionId: string, data: Buffer) => void;
  onClosed: (sessionId: string, reason: string) => void;
  onActivity?: (entry: WorkerLocalActivityEntry) => void;
}

interface PiEnvSessionState {
  sessionId: string;
  token: string;
  child: ChildProcessWithoutNullStreams;
  synced: boolean;
  stdoutBuffer: Buffer;
  inboundBuffer: Buffer;
  closed: boolean;
}

/**
 * Resolves the prebuilt `pi-env` daemon binary from `@earendil-works/pi-env`,
 * environment overrides, bundled worker node_modules, `~/.cake-worker/bin`, or PATH.
 */
export function resolvePiEnvBinary(): string {
  const envOverride = process.env.CAKE_PI_ENV_BINARY ?? process.env.PI_ENV_BINARY;
  if (envOverride && existsSync(envOverride)) {
    return envOverride;
  }

  try {
    const binaryPath = localDaemon();
    if (existsSync(binaryPath)) {
      return binaryPath;
    }
  } catch {
    // Ignore when running from a single-file bundle without adjacent @earendil-works/pi-env/bin
  }

  const plat = process.platform === 'win32' ? 'windows' : process.platform;
  const exeName = process.platform === 'win32' ? 'pi-env.exe' : 'pi-env';
  const pkgPlatformDir = `pi-env-${plat}-${process.arch}`;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(moduleDir, '..', 'node_modules', '@earendil-works', 'pi-env', 'bin', pkgPlatformDir, exeName),
    join(moduleDir, '..', '..', 'node_modules', '@earendil-works', 'pi-env', 'bin', pkgPlatformDir, exeName),
    join(homedir(), '.cake-worker', 'bin', exeName),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = join(dir, exeName);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `pi-env binary not found (checked @earendil-works/pi-env, ~/.cake-worker/bin/${exeName}, and PATH)`,
  );
}

/**
 * Bridges `pi-env serve` child processes over Hub WebSocket frames while enforcing
 * worker-local policy on every incoming Hub->Worker request frame BEFORE forwarding
 * to `pi-env` stdin.
 */
export class PiEnvBridge {
  private readonly sessions = new Map<string, PiEnvSessionState>();
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly callbacks: PiEnvBridgeCallbacks;
  private readonly explicitBinaryPath: string | undefined;
  private resolvedBinaryPath: string | undefined;

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    callbacks: PiEnvBridgeCallbacks,
    binaryPath?: string,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.callbacks = callbacks;
    this.explicitBinaryPath = binaryPath;
    this.resolvedBinaryPath = binaryPath;
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  openSession(sessionId: string, token: string): void {
    if (this.sessions.has(sessionId)) {
      this.closeSession(sessionId, 'Replaced by new session');
    }

    let binaryPath = this.explicitBinaryPath ?? this.resolvedBinaryPath;
    if (!binaryPath) {
      try {
        binaryPath = resolvePiEnvBinary();
        this.resolvedBinaryPath = binaryPath;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.recordActivity({
          agent: 'pi-env',
          kind: 'policy',
          details: `pienv_open ${sessionId}`,
          result: message,
          durationMs: 0,
          allowed: false,
        });
        this.callbacks.onClosed(sessionId, message);
        return;
      }
    }

    const policy = this.getPolicy();
    const baseCwd = policy.allowedRoots[0] ?? process.cwd();
    const child = spawn(binaryPath, ['serve', '--token', token], {
      cwd: existsSync(baseCwd) ? baseCwd : process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const state: PiEnvSessionState = {
      sessionId,
      token,
      child,
      synced: false,
      stdoutBuffer: Buffer.alloc(0),
      inboundBuffer: Buffer.alloc(0),
      closed: false,
    };
    this.sessions.set(sessionId, state);

    const expectedSync = `PI-ENV ${token}`;

    child.stdout.on('data', (chunk: Buffer) => {
      if (state.closed) {
        return;
      }
      if (!state.synced) {
        state.stdoutBuffer = Buffer.concat([state.stdoutBuffer, chunk]);
        const newlineIdx = state.stdoutBuffer.indexOf('\n');
        if (newlineIdx === -1) {
          return;
        }
        const line = state.stdoutBuffer
          .subarray(0, newlineIdx)
          .toString('utf8')
          .replace(/\r$/, '');
        if (!line.includes(expectedSync)) {
          // Discard any pre-sync noise until expectedSync line is found
          state.stdoutBuffer = state.stdoutBuffer.subarray(newlineIdx + 1);
          return;
        }
        state.synced = true;
        const trailing = Buffer.from(state.stdoutBuffer.subarray(newlineIdx + 1));
        state.stdoutBuffer = Buffer.alloc(0);
        this.callbacks.onReady(sessionId, token);
        if (trailing.length > 0) {
          this.callbacks.onFrameData(sessionId, trailing);
        }
        return;
      }

      this.callbacks.onFrameData(sessionId, chunk);
    });

    child.stderr.on('data', () => {
      // Diagnostic stderr intentionally not forwarded over protocol frames
    });

    child.on('error', (err) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(sessionId);
      this.callbacks.onClosed(sessionId, `pi-env process error: ${err.message}`);
    });

    child.on('close', (code, signal) => {
      if (state.closed) {
        return;
      }
      state.closed = true;
      this.sessions.delete(sessionId);
      const reason = signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`;
      this.callbacks.onClosed(sessionId, `pi-env exited (${reason})`);
    });
  }

  handleIncomingFrameData(sessionId: string, data: Buffer): void {
    const state = this.sessions.get(sessionId);
    if (!state || state.closed) {
      return;
    }

    state.inboundBuffer = Buffer.concat([state.inboundBuffer, data]);
    let parsed: ReturnType<typeof parsePiEnvFrames>;
    try {
      parsed = parsePiEnvFrames(state.inboundBuffer);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.recordActivity({
        agent: 'pi-env',
        kind: 'policy',
        details: `Malformed pi-env frame in session ${sessionId}`,
        result: reason,
        durationMs: null,
        allowed: false,
      });
      this.closeSession(sessionId, `Malformed frame: ${reason}`);
      return;
    }

    state.inboundBuffer = parsed.remainder;
    const policy = this.getPolicy();
    const baseCwd = policy.allowedRoots[0] ?? process.cwd();

    for (const frame of parsed.frames) {
      if (state.closed) {
        break;
      }
      if (frame.type === PI_ENV_FRAME_TYPE.REQUEST) {
        const decision = inspectPiEnvRequest(frame.json, policy, baseCwd);
        if (!decision.allowed) {
          this.recordActivity({
            agent: 'pi-env',
            kind: 'policy',
            details: decision.details,
            result: decision.reason,
            durationMs: 0,
            allowed: false,
          });
          const errFrame = encodePiEnvErrorFrame(frame.id, decision.reason, 'EACCES');
          this.callbacks.onFrameData(sessionId, errFrame);
          continue;
        }

        if (frame.json.op !== 'hello') {
          this.recordActivity({
            agent: 'pi-env',
            kind: decision.kind,
            details: decision.details,
            result: 'dispatched',
            durationMs: null,
            allowed: true,
          });
        }
      }

      if (!state.child.stdin.destroyed) {
        state.child.stdin.write(frame.raw);
      }
    }
  }

  closeSession(sessionId: string, reason = 'Closed by request'): void {
    const state = this.sessions.get(sessionId);
    if (!state) {
      return;
    }
    this.sessions.delete(sessionId);
    if (!state.closed) {
      state.closed = true;
      this.terminateChild(state.child);
      this.callbacks.onClosed(sessionId, reason);
    }
  }

  /**
   * Immediately kills all active `pi-env` child processes (on Windows, closing
   * their Job Objects and terminating all descendant processes).
   */
  killAll(): number {
    const count = this.sessions.size;
    for (const [sessionId, state] of this.sessions) {
      this.sessions.delete(sessionId);
      if (!state.closed) {
        state.closed = true;
        this.terminateChild(state.child);
        this.callbacks.onClosed(sessionId, 'Killed by Pause All / Revoke');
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

  private recordActivity(input: Parameters<ActivityLog['append']>[0]): void {
    const entry = this.activityLog.append(input);
    this.callbacks.onActivity?.(entry);
  }
}
