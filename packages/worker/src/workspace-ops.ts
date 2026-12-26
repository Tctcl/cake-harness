import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type {
  GitBundleExportResult,
  HookExecutionResult,
  WorkspaceHooksConfig,
  WorkspaceWorktreeRecord,
} from '@cake/shared';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import {
  canonicalizePath,
  isCommandDenied,
  resolveAndValidatePath,
  type WorkerPolicyFile,
} from './policy.js';
import {
  MAX_CHECK_OUTPUT_BYTES,
  PolicyViolationError,
  runGitExec,
  runGitOrThrow,
  SHADOW_GIT_IDENTITY_ENV,
  SHADOW_MAX_FILE_BYTES,
} from './snapshots.js';

export const MAX_GIT_BUNDLE_BYTES = 32 * 1024 * 1024; // 32 MiB
export const HOOK_TIMEOUT_MS = 120_000;
export const WORKTREE_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export interface WorkspaceOpsManagerOptions {
  stateDir: string;
  getPolicy: () => WorkerPolicyFile;
  onWorktreeRootsChanged?: (extraRoots: readonly string[]) => void;
  activityLog?: ActivityLog;
  onActivity?: (entry: WorkerLocalActivityEntry) => void;
}

export interface GitBundleImportResult {
  appliedFilesCount: number;
}

export type RunWorkspaceHookResponse =
  | { ran: false }
  | { ran: true; result: HookExecutionResult };

function normalizeForComparison(filePath: string): string {
  return process.platform === 'win32' ? filePath.toLowerCase() : filePath;
}

function validateWorktreeId(worktreeId: string): void {
  if (!WORKTREE_ID_REGEX.test(worktreeId)) {
    throw new Error(
      `Invalid worktreeId '${worktreeId}': must match ${WORKTREE_ID_REGEX.source}`,
    );
  }
}

/**
 * Slice 4 workspace operations (Sacred Zone #1 & #4):
 * - Zero-pollution `git bundle` export/import working-tree transfer
 * - Isolated git worktrees under `<stateDir>/worktrees/<worktreeId>`
 * - Deterministic `.cake/hooks.json` (`postEdit` / `stopCheck`) execution
 */
export class WorkspaceOpsManager {
  private readonly worktreesRootDir: string;
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly onWorktreeRootsChanged: ((extraRoots: readonly string[]) => void) | undefined;
  private readonly activityLog: ActivityLog | undefined;
  private readonly onActivity: ((entry: WorkerLocalActivityEntry) => void) | undefined;
  private readonly activeWorktreeRoots = new Set<string>();

  constructor(options: WorkspaceOpsManagerOptions) {
    this.worktreesRootDir = join(options.stateDir, 'worktrees');
    this.getPolicy = options.getPolicy;
    this.onWorktreeRootsChanged = options.onWorktreeRootsChanged;
    this.activityLog = options.activityLog;
    this.onActivity = options.onActivity;
  }

  getWorktreesRootDir(): string {
    return this.worktreesRootDir;
  }

  getActiveWorktreeRoots(): string[] {
    return Array.from(this.activeWorktreeRoots);
  }

  private getEffectiveAllowedRoots(): string[] {
    const policy = this.getPolicy();
    if (this.activeWorktreeRoots.size === 0) {
      return policy.allowedRoots;
    }
    return Array.from(new Set([...policy.allowedRoots, ...this.activeWorktreeRoots]));
  }

  private removeActiveWorktreeRoot(targetPath: string): void {
    const normalizedTarget = normalizeForComparison(targetPath);
    for (const entry of this.activeWorktreeRoots) {
      if (normalizeForComparison(entry) === normalizedTarget) {
        this.activeWorktreeRoots.delete(entry);
      }
    }
  }

  private recordActivity(
    agent: string,
    kind: WorkerLocalActivityEntry['kind'],
    details: string,
    result: string,
    durationMs: number,
    allowed: boolean,
  ): void {
    if (!this.activityLog) return;
    const entry = this.activityLog.append({
      agent,
      kind,
      details,
      result,
      durationMs,
      allowed,
    });
    this.onActivity?.(entry);
  }

  private async withActivity<T>(
    agent: string,
    kind: WorkerLocalActivityEntry['kind'],
    details: string,
    summarize: (res: T) => string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const started = Date.now();
    try {
      const res = await fn();
      this.recordActivity(agent, kind, details, summarize(res), Date.now() - started, true);
      return res;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errKind: WorkerLocalActivityEntry['kind'] =
        err instanceof PolicyViolationError ? 'policy' : kind;
      this.recordActivity(agent, errKind, details, `Error: ${message}`, Date.now() - started, false);
      throw err;
    }
  }

  private validateWorkspace(workspacePath: string): string {
    const check = resolveAndValidatePath(workspacePath, this.getEffectiveAllowedRoots());
    if (!check.ok) {
      throw new PolicyViolationError(check.reason);
    }
    if (!existsSync(check.resolvedPath)) {
      throw new Error(`Workspace does not exist: ${check.resolvedPath}`);
    }
    return check.resolvedPath;
  }

  private async assertGitRepo(canonicalWorkspace: string): Promise<void> {
    const inside = await runGitExec(['-C', canonicalWorkspace, 'rev-parse', '--is-inside-work-tree']);
    if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
      throw new Error(`Workspace is not a git repository: ${canonicalWorkspace}`);
    }
  }

  private async requireGitHead(canonicalWorkspace: string): Promise<string> {
    await this.assertGitRepo(canonicalWorkspace);
    const headRes = await runGitExec(['-C', canonicalWorkspace, 'rev-parse', '--verify', 'HEAD']);
    if (headRes.exitCode !== 0 || !headRes.stdout.trim()) {
      throw new Error(`Git repository has no HEAD commit: ${canonicalWorkspace}`);
    }
    return headRes.stdout.trim();
  }

  private async findLargeNonIgnoredFiles(canonicalWorkspace: string): Promise<string[]> {
    const lsRes = await runGitOrThrow([
      '-C',
      canonicalWorkspace,
      '-c',
      'core.quotepath=false',
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    const largeSet = new Set<string>();
    const paths = lsRes.stdout.split('\0');
    for (const relPosix of paths) {
      if (!relPosix) continue;
      const fullPath = join(canonicalWorkspace, ...relPosix.split('/'));
      try {
        const st = lstatSync(fullPath);
        if (st.isFile() && st.size > SHADOW_MAX_FILE_BYTES) {
          largeSet.add(relPosix);
        }
      } catch {
        // Ignore deleted or unreadable entries
      }
    }
    return Array.from(largeSet).sort();
  }

  /**
   * Exports all uncommitted tracked + non-ignored untracked changes as a base64-encoded
   * `git bundle` using an isolated temporary index and temporary ref that is deleted
   * immediately — leaving `HEAD`, `.git/index`, and `git log --all` untouched.
   */
  async exportGitBundle(workspacePath: string): Promise<GitBundleExportResult> {
    return this.withActivity(
      'workspace',
      'read',
      'exportGitBundle',
      (res) =>
        `base=${res.baseSha.slice(0, 8)} hasChanges=${res.hasChanges} size=${res.sizeBytes}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowRead) {
          throw new PolicyViolationError(
            'Read operations are disabled by worker policy (allowRead: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const baseSha = await this.requireGitHead(canonicalWorkspace);
        const headTreeRes = await runGitOrThrow([
          '-C',
          canonicalWorkspace,
          'rev-parse',
          'HEAD^{tree}',
        ]);
        const headTreeSha = headTreeRes.stdout.trim();

        const branchRes = await runGitExec([
          '-C',
          canonicalWorkspace,
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ]);
        const rawBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : '';
        const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : null;

        const skippedLargeFiles = await this.findLargeNonIgnoredFiles(canonicalWorkspace);

        const xferId = randomUUID();
        const tmpIndexFile = join(tmpdir(), `cake-xfer-idx-${xferId}`);
        const tmpBundleFile = join(tmpdir(), `cake-xfer-${xferId}.bundle`);
        const tempRef = `refs/cake/xfer-${xferId}`;
        let tempRefCreated = false;

        try {
          const gitEnv: Record<string, string> = {
            ...SHADOW_GIT_IDENTITY_ENV,
            GIT_INDEX_FILE: tmpIndexFile,
          };

          await runGitOrThrow(['-C', canonicalWorkspace, 'read-tree', 'HEAD'], { env: gitEnv });

          const addArgs =
            skippedLargeFiles.length === 0
              ? ['-C', canonicalWorkspace, 'add', '-A']
              : [
                  '-C',
                  canonicalWorkspace,
                  'add',
                  '-A',
                  '--',
                  '.',
                  ...skippedLargeFiles.map((p) => `:(literal,exclude)${p}`),
                ];
          await runGitOrThrow(addArgs, { env: gitEnv });

          const treeRes = await runGitOrThrow(['-C', canonicalWorkspace, 'write-tree'], {
            env: gitEnv,
          });
          const treeSha = treeRes.stdout.trim();

          if (treeSha === headTreeSha) {
            return {
              baseSha,
              branch,
              bundleBase64: '',
              sizeBytes: 0,
              hasChanges: false,
              skippedLargeFiles,
            };
          }

          const commitRes = await runGitOrThrow(
            [
              '-C',
              canonicalWorkspace,
              'commit-tree',
              treeSha,
              '-p',
              baseSha,
              '-m',
              'cake-transfer',
            ],
            { env: SHADOW_GIT_IDENTITY_ENV },
          );
          const commitSha = commitRes.stdout.trim();

          await runGitOrThrow(['-C', canonicalWorkspace, 'update-ref', tempRef, commitSha]);
          tempRefCreated = true;

          await runGitOrThrow([
            '-C',
            canonicalWorkspace,
            'bundle',
            'create',
            tmpBundleFile,
            `${baseSha}..${tempRef}`,
          ]);

          await runGitOrThrow(['-C', canonicalWorkspace, 'update-ref', '-d', tempRef]);
          tempRefCreated = false;

          const bundleBuf = readFileSync(tmpBundleFile);
          if (bundleBuf.length > MAX_GIT_BUNDLE_BYTES) {
            throw new Error(
              `Git bundle exceeds 32 MiB limit (${bundleBuf.length} bytes > ${MAX_GIT_BUNDLE_BYTES})`,
            );
          }

          return {
            baseSha,
            branch,
            bundleBase64: bundleBuf.toString('base64'),
            sizeBytes: bundleBuf.length,
            hasChanges: true,
            skippedLargeFiles,
          };
        } finally {
          if (tempRefCreated) {
            await runGitExec(['-C', canonicalWorkspace, 'update-ref', '-d', tempRef]).catch(
              () => {},
            );
          }
          rmSync(tmpIndexFile, { force: true });
          rmSync(tmpBundleFile, { force: true });
        }
      },
    );
  }

  /**
   * Unpacks a base64 `git bundle` directly into the target working tree without modifying
   * `HEAD` or `git log`, restoring modified, added, binary, and deleted files cleanly.
   */
  async importGitBundle(
    workspacePath: string,
    baseSha: string,
    bundleBase64: string,
  ): Promise<GitBundleImportResult> {
    return this.withActivity(
      'workspace',
      'write',
      `importGitBundle base=${baseSha.slice(0, 8)}`,
      (res) => `appliedFiles=${res.appliedFilesCount}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        await this.requireGitHead(canonicalWorkspace);

        const trimmedBase = baseSha.trim();
        if (!/^[0-9a-fA-F]{4,64}$/.test(trimmedBase)) {
          throw new Error(`Invalid baseSha: ${baseSha}`);
        }

        if (!bundleBase64 || !bundleBase64.trim()) {
          return { appliedFilesCount: 0 };
        }

        const bundleBuf = Buffer.from(bundleBase64, 'base64');
        if (bundleBuf.length > MAX_GIT_BUNDLE_BYTES) {
          throw new Error(
            `Git bundle exceeds 32 MiB limit (${bundleBuf.length} bytes > ${MAX_GIT_BUNDLE_BYTES})`,
          );
        }
        if (bundleBuf.length === 0) {
          return { appliedFilesCount: 0 };
        }

        const tmpBundleFile = join(tmpdir(), `cake-import-${randomUUID()}.bundle`);

        try {
          writeFileSync(tmpBundleFile, bundleBuf);

          const unbundleRes = await runGitOrThrow([
            '-C',
            canonicalWorkspace,
            'bundle',
            'unbundle',
            tmpBundleFile,
          ]);

          const firstLine =
            unbundleRes.stdout
              .split(/\r?\n/)
              .find((l) => l.trim().length > 0)
              ?.trim() ?? '';
          const commitSha = firstLine.split(/\s+/)[0]?.trim() ?? '';
          if (!/^[0-9a-fA-F]{40,64}$/.test(commitSha)) {
            throw new Error(`Unexpected git bundle unbundle output: ${unbundleRes.stdout}`);
          }

          const diffTreeRes = await runGitOrThrow([
            '-C',
            canonicalWorkspace,
            'diff-tree',
            '--no-commit-id',
            '--name-only',
            '-r',
            trimmedBase,
            commitSha,
          ]);
          const appliedFilesCount = diffTreeRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0).length;

          await runGitOrThrow([
            '-C',
            canonicalWorkspace,
            'read-tree',
            '--reset',
            '-u',
            commitSha,
          ]);
          await runGitOrThrow(['-C', canonicalWorkspace, 'read-tree', 'HEAD']);

          return { appliedFilesCount };
        } finally {
          rmSync(tmpBundleFile, { force: true });
        }
      },
    );
  }

  /**
   * Creates an isolated git worktree under `<stateDir>/worktrees/<worktreeId>` and
   * registers its canonical path in memory as an allowed root while active.
   */
  async createWorktree(
    workspacePath: string,
    worktreeId: string,
    branch?: string,
  ): Promise<WorkspaceWorktreeRecord> {
    return this.withActivity(
      'workspace',
      'write',
      `createWorktree ${worktreeId}`,
      (res) => `path=${res.path} branch=${res.branch}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        validateWorktreeId(worktreeId);
        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        await this.requireGitHead(canonicalWorkspace);

        mkdirSync(this.worktreesRootDir, { recursive: true, mode: 0o700 });
        const rawWtPath = join(this.worktreesRootDir, worktreeId);
        if (existsSync(rawWtPath)) {
          throw new Error(`Worktree '${worktreeId}' already exists at ${rawWtPath}`);
        }

        const args = ['-C', canonicalWorkspace, 'worktree', 'add'];
        if (branch !== undefined && branch.trim().length > 0) {
          const trimmedBranch = branch.trim();
          if (trimmedBranch.startsWith('-')) {
            throw new Error(`Invalid branch name: ${branch}`);
          }
          const refCheck = await runGitExec([
            '-C',
            canonicalWorkspace,
            'check-ref-format',
            '--branch',
            trimmedBranch,
          ]);
          if (refCheck.exitCode !== 0) {
            throw new Error(`Invalid branch name: ${branch}`);
          }
          args.push('-b', trimmedBranch, rawWtPath, 'HEAD');
        } else {
          args.push('--detach', rawWtPath, 'HEAD');
        }

        await runGitOrThrow(args);

        const canonicalWtPath = canonicalizePath(rawWtPath);
        this.activeWorktreeRoots.add(canonicalWtPath);
        this.onWorktreeRootsChanged?.(this.getActiveWorktreeRoots());

        const headSha = (
          await runGitOrThrow(['-C', canonicalWtPath, 'rev-parse', 'HEAD'])
        ).stdout.trim();
        const branchRes = await runGitExec([
          '-C',
          canonicalWtPath,
          'rev-parse',
          '--abbrev-ref',
          'HEAD',
        ]);
        const resolvedBranch =
          branchRes.exitCode === 0 && branchRes.stdout.trim() ? branchRes.stdout.trim() : 'HEAD';

        return {
          id: worktreeId,
          path: canonicalWtPath,
          branch: resolvedBranch,
          headSha,
          isMain: false,
        };
      },
    );
  }

  /**
   * Lists all git worktrees associated with `workspacePath`.
   */
  async listWorktrees(workspacePath: string): Promise<WorkspaceWorktreeRecord[]> {
    return this.withActivity(
      'workspace',
      'read',
      'listWorktrees',
      (res) => `${res.length} worktrees`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowRead) {
          throw new PolicyViolationError(
            'Read operations are disabled by worker policy (allowRead: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        await this.assertGitRepo(canonicalWorkspace);

        const res = await runGitOrThrow([
          '-C',
          canonicalWorkspace,
          'worktree',
          'list',
          '--porcelain',
        ]);

        const stanzas = res.stdout.trim().split(/\r?\n\r?\n/);
        const records: WorkspaceWorktreeRecord[] = [];

        for (let i = 0; i < stanzas.length; i += 1) {
          const stanza = stanzas[i]?.trim();
          if (!stanza) continue;

          let wtPath = '';
          let headSha = '';
          let branch = 'HEAD';

          for (const rawLine of stanza.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (line.startsWith('worktree ')) {
              wtPath = line.slice('worktree '.length).trim();
            } else if (line.startsWith('HEAD ')) {
              headSha = line.slice('HEAD '.length).trim();
            } else if (line.startsWith('branch ')) {
              const ref = line.slice('branch '.length).trim();
              branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
            } else if (line === 'detached') {
              branch = 'HEAD';
            }
          }

          if (!wtPath) continue;
          const resolvedWtPath = existsSync(wtPath) ? canonicalizePath(wtPath) : resolve(wtPath);
          const isMain = i === 0;
          records.push({
            id: isMain ? 'main' : basename(resolvedWtPath),
            path: resolvedWtPath,
            branch,
            headSha,
            isMain,
          });
        }

        return records;
      },
    );
  }

  /**
   * Removes an isolated git worktree under `<stateDir>/worktrees/<worktreeId>` and
   * unregisters its path from the in-memory allowed roots.
   */
  async removeWorktree(workspacePath: string, worktreeId: string): Promise<void> {
    await this.withActivity(
      'workspace',
      'write',
      `removeWorktree ${worktreeId}`,
      () => `removed ${worktreeId}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        validateWorktreeId(worktreeId);
        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        await this.assertGitRepo(canonicalWorkspace);

        const rawWtPath = join(this.worktreesRootDir, worktreeId);
        const canonicalWtPath = canonicalizePath(rawWtPath);

        try {
          await runGitOrThrow([
            '-C',
            canonicalWorkspace,
            'worktree',
            'remove',
            '--force',
            canonicalWtPath,
          ]);
        } finally {
          this.removeActiveWorktreeRoot(canonicalWtPath);
          this.removeActiveWorktreeRoot(rawWtPath);
          this.onWorktreeRootsChanged?.(this.getActiveWorktreeRoots());
        }
      },
    );
  }

  /**
   * Reads optional `<workspace>/.cake/hooks.json` (`{ postEdit?, stopCheck? }`).
   * Returns `null` if the file does not exist.
   */
  loadWorkspaceHooks(workspacePath: string): WorkspaceHooksConfig | null {
    const policy = this.getPolicy();
    if (!policy.allowRead) {
      throw new PolicyViolationError(
        'Read operations are disabled by worker policy (allowRead: false)',
      );
    }

    const canonicalWorkspace = this.validateWorkspace(workspacePath);
    const hooksPath = join(canonicalWorkspace, '.cake', 'hooks.json');
    if (!existsSync(hooksPath)) {
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(hooksPath, 'utf8'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid .cake/hooks.json: ${msg}`);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid .cake/hooks.json: expected a JSON object');
    }

    const raw = parsed as Record<string, unknown>;
    const config: WorkspaceHooksConfig = {};
    if (typeof raw.postEdit === 'string' && raw.postEdit.trim().length > 0) {
      config.postEdit = raw.postEdit.trim();
    }
    if (typeof raw.stopCheck === 'string' && raw.stopCheck.trim().length > 0) {
      config.stopCheck = raw.stopCheck.trim();
    }
    return config;
  }

  /**
   * Runs a deterministic lifecycle hook (`postEdit` or `stopCheck`) configured in
   * `<workspace>/.cake/hooks.json`. Returns `{ ran: false }` if not configured, or
   * enforces `policy.allowShell` + `deniedCommandPatterns` before executing.
   */
  async runWorkspaceHook(
    workspacePath: string,
    hook: 'postEdit' | 'stopCheck',
    changedPath?: string,
  ): Promise<RunWorkspaceHookResponse> {
    return this.withActivity(
      'hooks',
      'shell',
      `runWorkspaceHook ${hook}`,
      (res) =>
        res.ran
          ? `exit=${res.result.exitCode} passed=${res.result.passed}`
          : 'skipped (not configured)',
      async () => {
        const policy = this.getPolicy();
        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const hooks = this.loadWorkspaceHooks(canonicalWorkspace);
        const command = hooks?.[hook]?.trim();

        if (!command) {
          return { ran: false };
        }

        if (!policy.allowShell) {
          throw new PolicyViolationError(
            'Shell execution is disabled by worker policy (allowShell: false)',
          );
        }

        const denied = isCommandDenied(command, policy.deniedCommandPatterns);
        if (denied !== null) {
          throw new PolicyViolationError(
            `Hook '${hook}' blocked by deniedCommandPatterns (${denied})`,
          );
        }

        const env: NodeJS.ProcessEnv = { ...process.env };
        if (changedPath !== undefined && changedPath.length > 0) {
          env.CAKE_CHANGED_PATH = changedPath;
        }

        const started = Date.now();
        const result = await new Promise<HookExecutionResult>((resolvePromise, reject) => {
          const child = spawn(command, {
            cwd: canonicalWorkspace,
            env,
            shell: true,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });

          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let truncated = false;
          let settled = false;

          const appendChunk = (chunk: Buffer) => {
            if (truncated) return;
            const remaining = MAX_CHECK_OUTPUT_BYTES - totalBytes;
            if (remaining <= 0) {
              truncated = true;
              return;
            }
            if (chunk.length > remaining) {
              chunks.push(chunk.subarray(0, remaining));
              totalBytes += remaining;
              truncated = true;
              return;
            }
            chunks.push(chunk);
            totalBytes += chunk.length;
          };

          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.kill();
            const durationMs = Date.now() - started;
            const output = `${Buffer.concat(chunks).toString('utf8')}\n[timed out after ${HOOK_TIMEOUT_MS}ms]`;
            resolvePromise({
              hook,
              command,
              exitCode: 124,
              passed: false,
              durationMs,
              output,
            });
          }, HOOK_TIMEOUT_MS);

          child.stdout.on('data', appendChunk);
          child.stderr.on('data', appendChunk);

          child.once('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          });

          child.once('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const durationMs = Date.now() - started;
            let output = Buffer.concat(chunks).toString('utf8');
            if (truncated) {
              output += '\n...[output truncated at 64 KB]';
            }
            const exitCode = code ?? 1;
            resolvePromise({
              hook,
              command,
              exitCode,
              passed: exitCode === 0,
              durationMs,
              output,
            });
          });
        });

        return { ran: true, result };
      },
    );
  }
}
