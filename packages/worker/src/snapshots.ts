import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import type {
  CheckRunResult,
  DiffFileStatus,
  DiffFileSummary,
  DiffHunk,
  DiffLine,
  ShadowSnapshotRecord,
  WorkspaceDiffResult,
} from '@cake/shared';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import { isCommandDenied, resolveAndValidatePath, type WorkerPolicyFile } from './policy.js';

export const SHADOW_MAX_FILE_BYTES = 50 * 1024 * 1024; // 52_428_800 bytes
export const MAX_DIFF_BYTES = 256 * 1024; // 262_144 bytes
export const MAX_CHECK_OUTPUT_BYTES = 64 * 1024; // 65_536 bytes

const SHADOW_EXCLUDED_DIRS = new Set([
  '.git',
  '.cake',
  'node_modules',
  '.venv',
  'dist',
  '.turbo',
  '.next',
  'target',
  '__pycache__',
]);

const SHADOW_EXCLUDE_LINES = [
  '.git/',
  '.cake/',
  'node_modules/',
  '.venv/',
  'dist/',
  '.turbo/',
  '.next/',
  'target/',
  '__pycache__/',
  '*.sqlite-wal',
  '*.sqlite-shm',
];

const SHADOW_META_MARKER = '__CAKE_META__=';
export const SHADOW_GIT_IDENTITY_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Cake Snapshot',
  GIT_AUTHOR_EMAIL: 'snapshot@cake.local',
  GIT_COMMITTER_NAME: 'Cake Snapshot',
  GIT_COMMITTER_EMAIL: 'snapshot@cake.local',
  GIT_TERMINAL_PROMPT: '0',
};

export interface ShadowSnapshotManagerOptions {
  stateDir: string;
  getPolicy: () => WorkerPolicyFile;
  activityLog?: ActivityLog;
  onActivity?: (entry: WorkerLocalActivityEntry) => void;
}

export interface TakeSnapshotOptions {
  label: string;
  threadId?: string | null;
  turnNumber?: number | null;
  eventSeq?: number | null;
  allowEmpty?: boolean;
}

export interface ParseUnifiedDiffOptions {
  maxBytes?: number;
  initiallyTruncated?: boolean;
}

export interface ParsedUnifiedDiff {
  files: DiffFileSummary[];
  totalAdded: number;
  totalRemoved: number;
  truncated: boolean;
  usedBytes: number;
}

interface GitExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
}

interface ShadowCommitMetadata {
  label: string;
  threadId: string | null;
  turnNumber: number | null;
  eventSeq?: number | null;
  createdAt: string;
  changedFilesCount: number;
  skippedLargeFiles: string[];
}

function toPosixPath(relPath: string): string {
  return relPath.split(sep).join('/');
}

function escapeGitExcludePattern(posixPath: string): string {
  const escaped = posixPath.replace(/([\\#*?[\]!])/g, '\\$1');
  return `/${escaped}`;
}

export function runGitExec(
  args: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    maxStdoutBytes?: number;
    stdinText?: string;
    timeoutMs?: number;
  } = {},
): Promise<GitExecResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    ...(options.env ?? {}),
  };

  if (options.stdinText !== undefined || options.maxStdoutBytes !== undefined) {
    return new Promise((resolve, reject) => {
      const child = spawn('git', [...args], {
        cwd: options.cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let stdoutTruncated = false;
      const maxOut = options.maxStdoutBytes ?? 8 * 1024 * 1024;
      const maxErr = 256 * 1024;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(new Error(`git ${args[0] ?? ''} timed out`));
      }, options.timeoutMs ?? 60_000);

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutTruncated) return;
        const remaining = maxOut - stdoutLen;
        if (remaining <= 0) {
          stdoutTruncated = true;
          child.kill();
          return;
        }
        if (chunk.length > remaining) {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutLen += remaining;
          stdoutTruncated = true;
          child.kill();
          return;
        }
        stdoutChunks.push(chunk);
        stdoutLen += chunk.length;
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const remaining = maxErr - stderrLen;
        if (remaining <= 0) return;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderrChunks.push(slice);
        stderrLen += slice.length;
      });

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
        resolve({
          exitCode: code ?? (stdoutTruncated ? 0 : 1),
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
          stdoutTruncated,
        });
      });

      if (options.stdinText !== undefined) {
        child.stdin.write(options.stdinText, 'utf8');
      }
      child.stdin.end();
    });
  }

  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd: options.cwd,
        env,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: options.timeoutMs ?? 60_000,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (err) {
          const errObj = err as NodeJS.ErrnoException & { code?: number | string };
          if (typeof errObj.code === 'string' && errObj.code === 'ENOENT') {
            reject(err);
            return;
          }
          const exitCode = typeof errObj.code === 'number' ? errObj.code : 1;
          resolve({
            exitCode,
            stdout: stdout ?? '',
            stderr: stderr ?? err.message,
            stdoutTruncated: false,
          });
          return;
        }
        resolve({
          exitCode: 0,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          stdoutTruncated: false,
        });
      },
    );
  });
}

export async function runGitOrThrow(
  args: readonly string[],
  options: Parameters<typeof runGitExec>[1] = {},
): Promise<GitExecResult> {
  const res = await runGitExec(args, options);
  if (res.exitCode !== 0) {
    const detail = res.stderr.trim() || res.stdout.trim() || `exit code ${res.exitCode}`;
    throw new Error(`git ${args[0] ?? ''} failed: ${detail}`);
  }
  return res;
}

/**
 * Walks a workspace recursively (skipping excluded dirs & symlinks) and returns
 * POSIX relative paths of regular files exceeding `SHADOW_MAX_FILE_BYTES`.
 */
function findLargeWorkspaceFiles(workspacePath: string): string[] {
  const skipped: string[] = [];

  function walk(currentDir: string): void {
    let entries;
    try {
      entries = readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (SHADOW_EXCLUDED_DIRS.has(entry.name)) {
          continue;
        }
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (entry.name.endsWith('.sqlite-wal') || entry.name.endsWith('.sqlite-shm')) {
        continue;
      }
      try {
        const stats = statSync(fullPath);
        if (stats.size > SHADOW_MAX_FILE_BYTES) {
          skipped.push(toPosixPath(relative(workspacePath, fullPath)));
        }
      } catch {
        // Ignore transient/unreadable files
      }
    }
  }

  walk(workspacePath);
  skipped.sort();
  return skipped;
}

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function stripDiffPrefix(headerPath: string): string {
  const unquoted = unquoteGitPath(headerPath);
  if (unquoted.startsWith('a/') || unquoted.startsWith('b/')) {
    return unquoted.slice(2);
  }
  return unquoted;
}

function parseHunkRange(token: string): { start: number; lines: number } {
  const unsigned = token.slice(1);
  const comma = unsigned.indexOf(',');
  if (comma === -1) {
    const start = Number.parseInt(unsigned, 10);
    return { start: Number.isNaN(start) ? 0 : start, lines: 1 };
  }
  const start = Number.parseInt(unsigned.slice(0, comma), 10);
  const lines = Number.parseInt(unsigned.slice(comma + 1), 10);
  return {
    start: Number.isNaN(start) ? 0 : start,
    lines: Number.isNaN(lines) ? 0 : lines,
  };
}

function buildStandaloneHunkPatch(
  oldHeaderPath: string,
  newHeaderPath: string,
  hunkHeader: string,
  rawLines: readonly string[],
): string {
  const body = rawLines.length > 0 ? `${rawLines.join('\n')}\n` : '';
  return `--- ${oldHeaderPath}\n+++ ${newHeaderPath}\n${hunkHeader}\n${body}`;
}

/**
 * Parses a git unified diff into structured `DiffFileSummary[]` + `DiffHunk[]`
 * while enforcing an overall byte cap (default 256 KB).
 */
export function parseUnifiedDiff(
  diffText: string,
  options: ParseUnifiedDiffOptions = {},
): ParsedUnifiedDiff {
  const maxBytes = options.maxBytes ?? MAX_DIFF_BYTES;
  let truncated = options.initiallyTruncated ?? false;

  if (!diffText) {
    return {
      files: [],
      totalAdded: 0,
      totalRemoved: 0,
      truncated,
      usedBytes: 0,
    };
  }

  const lines = diffText.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  interface RawHunkBuilder {
    index: number;
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    header: string;
    rawLines: string[];
    diffLines: DiffLine[];
    added: number;
    removed: number;
  }

  interface RawFileBuilder {
    path: string;
    oldPath: string;
    status: DiffFileStatus;
    oldHeaderPath: string;
    newHeaderPath: string;
    binary: boolean;
    hunks: RawHunkBuilder[];
  }

  const parsedFiles: RawFileBuilder[] = [];
  let currentFile: RawFileBuilder | null = null;
  let currentHunk: RawHunkBuilder | null = null;
  let oldLineCursor = 0;
  let newLineCursor = 0;

  const flushHunk = () => {
    if (currentFile && currentHunk) {
      currentFile.hunks.push(currentHunk);
    }
    currentHunk = null;
  };

  const flushFile = () => {
    flushHunk();
    if (currentFile) {
      parsedFiles.push(currentFile);
    }
    currentFile = null;
  };

  for (const rawLine of lines) {
    if (rawLine.startsWith('diff --git ')) {
      flushFile();
      const rest = rawLine.slice('diff --git '.length);
      let oldPath = '';
      let newPath = '';
      const match = /^("a\/.+?"|a\/\S+)\s+("b\/.+?"|b\/\S+)$/.exec(rest);
      if (match && match[1] && match[2]) {
        oldPath = stripDiffPrefix(match[1]);
        newPath = stripDiffPrefix(match[2]);
      } else {
        const bMarker = rest.indexOf(' b/');
        if (rest.startsWith('a/') && bMarker !== -1) {
          oldPath = rest.slice(2, bMarker);
          newPath = rest.slice(bMarker + 3);
        }
      }
      currentFile = {
        path: newPath || oldPath,
        oldPath,
        status: 'M',
        oldHeaderPath: `a/${oldPath || newPath}`,
        newHeaderPath: `b/${newPath || oldPath}`,
        binary: false,
        hunks: [],
      };
      continue;
    }

    if (!currentFile) {
      continue;
    }

    if (!currentHunk) {
      if (rawLine.startsWith('new file mode ')) {
        currentFile.status = 'A';
        currentFile.oldHeaderPath = '/dev/null';
        continue;
      }
      if (rawLine.startsWith('deleted file mode ')) {
        currentFile.status = 'D';
        currentFile.newHeaderPath = '/dev/null';
        continue;
      }
      if (rawLine.startsWith('rename from ')) {
        currentFile.status = 'R';
        currentFile.oldPath = unquoteGitPath(rawLine.slice('rename from '.length));
        currentFile.oldHeaderPath = `a/${currentFile.oldPath}`;
        continue;
      }
      if (rawLine.startsWith('rename to ')) {
        currentFile.status = 'R';
        currentFile.path = unquoteGitPath(rawLine.slice('rename to '.length));
        currentFile.newHeaderPath = `b/${currentFile.path}`;
        continue;
      }
      if (rawLine.startsWith('Binary files ') || rawLine === 'GIT binary patch') {
        currentFile.binary = true;
        continue;
      }
      if (rawLine.startsWith('--- ')) {
        const rawOld = unquoteGitPath(rawLine.slice(4));
        if (rawOld === '/dev/null') {
          currentFile.status = 'A';
          currentFile.oldHeaderPath = '/dev/null';
        } else {
          const clean = stripDiffPrefix(rawOld);
          currentFile.oldPath = clean;
          currentFile.oldHeaderPath = `a/${clean}`;
        }
        continue;
      }
      if (rawLine.startsWith('+++ ')) {
        const rawNew = unquoteGitPath(rawLine.slice(4));
        if (rawNew === '/dev/null') {
          currentFile.status = 'D';
          currentFile.newHeaderPath = '/dev/null';
          if (currentFile.oldPath) {
            currentFile.path = currentFile.oldPath;
          }
        } else {
          const clean = stripDiffPrefix(rawNew);
          currentFile.path = clean;
          currentFile.newHeaderPath = `b/${clean}`;
        }
        continue;
      }
    }

    const hunkMatch = /^(@@\s+(-\d+(?:,\d+)?)\s+(\+\d+(?:,\d+)?)\s+@@.*)$/.exec(rawLine);
    if (hunkMatch && hunkMatch[1] && hunkMatch[2] && hunkMatch[3]) {
      flushHunk();
      const oldRange = parseHunkRange(hunkMatch[2]);
      const newRange = parseHunkRange(hunkMatch[3]);
      oldLineCursor = oldRange.start;
      newLineCursor = newRange.start;
      currentHunk = {
        index: currentFile.hunks.length,
        oldStart: oldRange.start,
        oldLines: oldRange.lines,
        newStart: newRange.start,
        newLines: newRange.lines,
        header: hunkMatch[1],
        rawLines: [],
        diffLines: [],
        added: 0,
        removed: 0,
      };
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (rawLine.startsWith('\\')) {
      currentHunk.rawLines.push(rawLine);
      continue;
    }

    const displayText = rawLine.endsWith('\r') ? rawLine.slice(1, -1) : rawLine.slice(1);
    if (rawLine.startsWith('+')) {
      currentHunk.rawLines.push(rawLine);
      currentHunk.diffLines.push({
        kind: 'add',
        oldLine: null,
        newLine: newLineCursor,
        text: displayText,
      });
      newLineCursor += 1;
      currentHunk.added += 1;
    } else if (rawLine.startsWith('-')) {
      currentHunk.rawLines.push(rawLine);
      currentHunk.diffLines.push({
        kind: 'del',
        oldLine: oldLineCursor,
        newLine: null,
        text: displayText,
      });
      oldLineCursor += 1;
      currentHunk.removed += 1;
    } else if (rawLine.startsWith(' ')) {
      currentHunk.rawLines.push(rawLine);
      currentHunk.diffLines.push({
        kind: 'context',
        oldLine: oldLineCursor,
        newLine: newLineCursor,
        text: displayText,
      });
      oldLineCursor += 1;
      newLineCursor += 1;
    }
  }

  flushFile();

  // Enforce the overall 256 KB budget across files & hunks
  const files: DiffFileSummary[] = [];
  let usedBytes = 0;
  let totalAdded = 0;
  let totalRemoved = 0;

  for (const rawFile of parsedFiles) {
    if (usedBytes >= maxBytes) {
      truncated = true;
      break;
    }

    if (rawFile.binary) {
      const headerBytes = Buffer.byteLength(rawFile.path, 'utf8') + 32;
      usedBytes += headerBytes;
      files.push({
        path: rawFile.path,
        status: rawFile.status,
        added: 0,
        removed: 0,
        binary: true,
        truncated: false,
        hunks: [],
      });
      continue;
    }

    const hunks: DiffHunk[] = [];
    let fileAdded = 0;
    let fileRemoved = 0;
    let fileTruncated = false;

    for (const rawHunk of rawFile.hunks) {
      const patch = buildStandaloneHunkPatch(
        rawFile.oldHeaderPath,
        rawFile.newHeaderPath,
        rawHunk.header,
        rawHunk.rawLines,
      );
      const patchBytes = Buffer.byteLength(patch, 'utf8');

      if (usedBytes + patchBytes <= maxBytes) {
        usedBytes += patchBytes;
        fileAdded += rawHunk.added;
        fileRemoved += rawHunk.removed;
        hunks.push({
          index: hunks.length,
          oldStart: rawHunk.oldStart,
          oldLines: rawHunk.oldLines,
          newStart: rawHunk.newStart,
          newLines: rawHunk.newLines,
          header: rawHunk.header,
          patch,
          lines: rawHunk.diffLines,
        });
        continue;
      }

      // If no hunks added yet for this file, fit as many lines as budget allows
      const remaining = maxBytes - usedBytes;
      if (hunks.length === 0 && remaining > 128) {
        const headerStub = `--- ${rawFile.oldHeaderPath}\n+++ ${rawFile.newHeaderPath}\n${rawHunk.header}\n`;
        let budget = remaining - Buffer.byteLength(headerStub, 'utf8');
        const keptRawLines: string[] = [];
        const keptDiffLines: DiffLine[] = [];
        let keptAdded = 0;
        let keptRemoved = 0;

        for (let i = 0; i < rawHunk.rawLines.length; i += 1) {
          const rLine = rawHunk.rawLines[i] ?? '';
          const lineBytes = Buffer.byteLength(`${rLine}\n`, 'utf8');
          if (lineBytes > budget) {
            break;
          }
          budget -= lineBytes;
          keptRawLines.push(rLine);
          const dLine = rawHunk.diffLines[i];
          if (dLine) {
            keptDiffLines.push(dLine);
            if (dLine.kind === 'add') keptAdded += 1;
            if (dLine.kind === 'del') keptRemoved += 1;
          }
        }

        const partialPatch = buildStandaloneHunkPatch(
          rawFile.oldHeaderPath,
          rawFile.newHeaderPath,
          rawHunk.header,
          keptRawLines,
        );
        usedBytes = maxBytes;
        fileAdded += keptAdded;
        fileRemoved += keptRemoved;
        hunks.push({
          index: 0,
          oldStart: rawHunk.oldStart,
          oldLines: rawHunk.oldLines,
          newStart: rawHunk.newStart,
          newLines: rawHunk.newLines,
          header: rawHunk.header,
          patch: partialPatch,
          lines: keptDiffLines,
        });
      }

      fileTruncated = true;
      truncated = true;
      break;
    }

    totalAdded += fileAdded;
    totalRemoved += fileRemoved;
    files.push({
      path: rawFile.path,
      status: rawFile.status,
      added: fileAdded,
      removed: fileRemoved,
      binary: false,
      truncated: fileTruncated,
      hunks,
    });

    if (fileTruncated) {
      break;
    }
  }

  return {
    files,
    totalAdded,
    totalRemoved,
    truncated,
    usedBytes,
  };
}

function buildUntrackedFileDiff(
  workspacePath: string,
  posixRelPath: string,
  remainingBytes: number,
): { file: DiffFileSummary; bytesUsed: number; truncated: boolean } | null {
  const fullPath = join(workspacePath, ...posixRelPath.split('/'));
  let size: number;
  try {
    const st = statSync(fullPath);
    if (!st.isFile()) {
      return null;
    }
    size = st.size;
  } catch {
    return null;
  }

  if (size > SHADOW_MAX_FILE_BYTES) {
    return null;
  }

  const probeSize = Math.min(size, Math.max(8192, Math.min(remainingBytes + 1024, MAX_DIFF_BYTES)));
  const buf = Buffer.allocUnsafe(probeSize);
  let bytesRead = 0;
  let fd: number | null = null;
  try {
    fd = openSync(fullPath, 'r');
    bytesRead = readSync(fd, buf, 0, probeSize, 0);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }

  const slice = buf.subarray(0, bytesRead);
  const sampleEnd = Math.min(bytesRead, 8192);
  const isBinary = slice.subarray(0, sampleEnd).includes(0);
  if (isBinary) {
    return {
      file: {
        path: posixRelPath,
        status: 'A',
        added: 0,
        removed: 0,
        binary: true,
        truncated: false,
        hunks: [],
      },
      bytesUsed: Buffer.byteLength(posixRelPath, 'utf8') + 32,
      truncated: false,
    };
  }

  const text = slice.toString('utf8');
  const rawLines = text.length === 0 ? [] : text.split('\n');
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const truncatedBySize = bytesRead < size;
  const headerStub = `--- /dev/null\n+++ b/${posixRelPath}\n`;
  let budget = remainingBytes - Buffer.byteLength(headerStub, 'utf8') - 64;
  const keptRawLines: string[] = [];
  const diffLines: DiffLine[] = [];
  let truncatedByBudget = truncatedBySize;

  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i] ?? '';
    const lineForPatch = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const patchLine = `+${lineForPatch}`;
    const lineBytes = Buffer.byteLength(`${patchLine}\n`, 'utf8');
    if (lineBytes > budget) {
      truncatedByBudget = true;
      break;
    }
    budget -= lineBytes;
    keptRawLines.push(patchLine);
    diffLines.push({
      kind: 'add',
      oldLine: null,
      newLine: i + 1,
      text: lineForPatch,
    });
  }

  const hunkHeader = `@@ -0,0 +1,${keptRawLines.length} @@`;
  const patch = buildStandaloneHunkPatch('/dev/null', `b/${posixRelPath}`, hunkHeader, keptRawLines);
  const bytesUsed = Buffer.byteLength(patch, 'utf8');

  const hunks: DiffHunk[] =
    keptRawLines.length > 0
      ? [
          {
            index: 0,
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: keptRawLines.length,
            header: hunkHeader,
            patch,
            lines: diffLines,
          },
        ]
      : [];

  return {
    file: {
      path: posixRelPath,
      status: 'A',
      added: keptRawLines.length,
      removed: 0,
      binary: false,
      truncated: truncatedByBudget,
      hunks,
    },
    bytesUsed,
    truncated: truncatedByBudget,
  };
}

export class PolicyViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyViolationError';
  }
}

/**
 * Sacred Zone #1 & #4: Cross-platform out-of-tree shadow git snapshots,
 * 256 KB-capped diff/hunk parser, undo-safe restore/revert, checks, and direct-argv commit.
 */
export class ShadowSnapshotManager {
  private readonly snapshotsRootDir: string;
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog | undefined;
  private readonly onActivity: ((entry: WorkerLocalActivityEntry) => void) | undefined;

  constructor(options: ShadowSnapshotManagerOptions) {
    this.snapshotsRootDir = join(options.stateDir, 'snapshots');
    mkdirSync(this.snapshotsRootDir, { recursive: true, mode: 0o700 });
    this.getPolicy = options.getPolicy;
    this.activityLog = options.activityLog;
    this.onActivity = options.onActivity;
  }

  getShadowRepoDir(workspacePath: string): string {
    const canonical = this.validateWorkspace(workspacePath);
    const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 16);
    return join(this.snapshotsRootDir, `${hash}.git`);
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
      this.recordErrorActivity(agent, kind, details, err, started);
      throw err;
    }
  }

  private recordErrorActivity(
    agent: string,
    fallbackKind: WorkerLocalActivityEntry['kind'],
    details: string,
    err: unknown,
    started: number,
  ): void {
    const message = err instanceof Error ? err.message : String(err);
    const kind: WorkerLocalActivityEntry['kind'] =
      err instanceof PolicyViolationError ? 'policy' : fallbackKind;
    this.recordActivity(agent, kind, details, `Error: ${message}`, Date.now() - started, false);
  }

  private validateWorkspace(workspacePath: string): string {
    const policy = this.getPolicy();
    const check = resolveAndValidatePath(workspacePath, policy.allowedRoots);
    if (!check.ok) {
      throw new PolicyViolationError(check.reason);
    }
    if (!existsSync(check.resolvedPath)) {
      throw new Error(`Workspace does not exist: ${check.resolvedPath}`);
    }
    return check.resolvedPath;
  }

  private validateFileInWorkspace(canonicalWorkspace: string, filePath: string): {
    resolvedFile: string;
    posixRelPath: string;
  } {
    const policy = this.getPolicy();
    const check = resolveAndValidatePath(filePath, policy.allowedRoots, canonicalWorkspace);
    if (!check.ok) {
      throw new PolicyViolationError(check.reason);
    }
    const rel = relative(canonicalWorkspace, check.resolvedPath);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new PolicyViolationError(
        `File '${check.resolvedPath}' is outside workspace '${canonicalWorkspace}'`,
      );
    }
    return {
      resolvedFile: check.resolvedPath,
      posixRelPath: toPosixPath(rel),
    };
  }

  private writeShadowExcludeFile(shadowGitDir: string, skippedLargeFiles: readonly string[]): void {
    const infoDir = join(shadowGitDir, 'info');
    mkdirSync(infoDir, { recursive: true, mode: 0o700 });
    const lines = [
      ...SHADOW_EXCLUDE_LINES,
      ...skippedLargeFiles.map((relPath) => escapeGitExcludePattern(relPath)),
    ];
    writeFileSync(join(infoDir, 'exclude'), `${lines.join('\n')}\n`, 'utf8');
  }

  private async ensureShadowRepo(
    shadowGitDir: string,
    skippedLargeFiles: readonly string[],
  ): Promise<void> {
    if (!existsSync(join(shadowGitDir, 'HEAD'))) {
      mkdirSync(shadowGitDir, { recursive: true, mode: 0o700 });
      await runGitOrThrow(['init', '--bare', shadowGitDir]);
      await runGitOrThrow(['--git-dir', shadowGitDir, 'config', 'core.autocrlf', 'false']);
      await runGitOrThrow(['--git-dir', shadowGitDir, 'config', 'core.quotepath', 'false']);
    }
    this.writeShadowExcludeFile(shadowGitDir, skippedLargeFiles);
  }

  private async hasShadowHead(shadowGitDir: string): Promise<boolean> {
    if (!existsSync(join(shadowGitDir, 'HEAD'))) {
      return false;
    }
    const res = await runGitExec(['--git-dir', shadowGitDir, 'rev-parse', '--verify', 'HEAD']);
    return res.exitCode === 0;
  }

  private async inspectRealGitRepo(canonicalWorkspace: string): Promise<{
    isGitRepo: boolean;
    hasHead: boolean;
    branch: string | null;
  }> {
    const inside = await runGitExec(['-C', canonicalWorkspace, 'rev-parse', '--is-inside-work-tree']);
    if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') {
      return { isGitRepo: false, hasHead: false, branch: null };
    }

    const headCheck = await runGitExec(['-C', canonicalWorkspace, 'rev-parse', '--verify', 'HEAD']);
    const hasHead = headCheck.exitCode === 0;
    let branch: string | null = null;
    if (hasHead) {
      const br = await runGitExec(['-C', canonicalWorkspace, 'rev-parse', '--abbrev-ref', 'HEAD']);
      if (br.exitCode === 0 && br.stdout.trim()) {
        branch = br.stdout.trim();
      }
    } else {
      const sym = await runGitExec(['-C', canonicalWorkspace, 'symbolic-ref', '--short', 'HEAD']);
      if (sym.exitCode === 0 && sym.stdout.trim()) {
        branch = sym.stdout.trim();
      }
    }

    return { isGitRepo: true, hasHead, branch };
  }

  async takeSnapshot(
    workspacePath: string,
    opts: TakeSnapshotOptions,
  ): Promise<ShadowSnapshotRecord> {
    return this.withActivity(
      'snapshot',
      'write',
      `takeSnapshot ${opts.label}`,
      (rec) => `sha=${rec.sha.slice(0, 8)} changed=${rec.changedFilesCount}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowRead) {
          throw new PolicyViolationError(
            'Read operations are disabled by worker policy (allowRead: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const shadowGitDir = this.getShadowRepoDir(canonicalWorkspace);
        const skippedLargeFiles = findLargeWorkspaceFiles(canonicalWorkspace);

        await this.ensureShadowRepo(shadowGitDir, skippedLargeFiles);
        const hasHead = await this.hasShadowHead(shadowGitDir);

        await runGitOrThrow([
          '--git-dir',
          shadowGitDir,
          '--work-tree',
          canonicalWorkspace,
          'add',
          '-A',
        ]);

        let changedFilesCount = 0;
        if (hasHead) {
          const diffNames = await runGitOrThrow([
            '--git-dir',
            shadowGitDir,
            'diff',
            '--cached',
            '--name-only',
          ]);
          changedFilesCount = diffNames.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0).length;
        } else {
          const lsCached = await runGitOrThrow(['--git-dir', shadowGitDir, 'ls-files', '--cached']);
          changedFilesCount = lsCached.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0).length;
        }

        if (hasHead && changedFilesCount === 0 && opts.allowEmpty === false) {
          const existing = await this.listSnapshots(canonicalWorkspace, 1);
          if (existing[0]) {
            return existing[0];
          }
        }

        const createdAt = new Date().toISOString();
        const meta: ShadowCommitMetadata = {
          label: opts.label,
          threadId: opts.threadId ?? null,
          turnNumber: opts.turnNumber ?? null,
          eventSeq: opts.eventSeq ?? null,
          createdAt,
          changedFilesCount,
          skippedLargeFiles,
        };
        const commitMsg = `${opts.label}\n\n${SHADOW_META_MARKER}${JSON.stringify(meta)}`;

        const commitArgs = [
          '--git-dir',
          shadowGitDir,
          '--work-tree',
          canonicalWorkspace,
          'commit',
        ];
        if (!hasHead || changedFilesCount === 0) {
          commitArgs.push('--allow-empty');
        }
        commitArgs.push('-m', commitMsg);

        await runGitOrThrow(commitArgs, { env: SHADOW_GIT_IDENTITY_ENV });
        const shaRes = await runGitOrThrow(['--git-dir', shadowGitDir, 'rev-parse', 'HEAD']);
        const sha = shaRes.stdout.trim();

        return {
          sha,
          label: meta.label,
          threadId: meta.threadId,
          turnNumber: meta.turnNumber,
          eventSeq: meta.eventSeq ?? null,
          createdAt: meta.createdAt,
          changedFilesCount: meta.changedFilesCount,
          skippedLargeFiles: meta.skippedLargeFiles,
        };
      },
    );
  }

  async listSnapshots(workspacePath: string, limit = 30): Promise<ShadowSnapshotRecord[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    return this.withActivity(
      'snapshot',
      'read',
      `listSnapshots limit=${safeLimit}`,
      (records) => `${records.length} snapshots`,
      async () => {
        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const shadowGitDir = this.getShadowRepoDir(canonicalWorkspace);

        if (!(await this.hasShadowHead(shadowGitDir))) {
          return [];
        }

        const logRes = await runGitOrThrow([
          '--git-dir',
          shadowGitDir,
          'log',
          '-n',
          String(safeLimit),
          '--format=%H%x1f%aI%x1f%B%x1e',
        ]);

        const records: ShadowSnapshotRecord[] = [];
        const entries = logRes.stdout.split('\x1e');
        for (const rawEntry of entries) {
          const entry = rawEntry.trim();
          if (!entry) continue;
          const parts = entry.split('\x1f');
          const sha = (parts[0] ?? '').trim();
          const authorDate = (parts[1] ?? '').trim();
          const body = parts.slice(2).join('\x1f').trim();
          if (!sha) continue;

          const markerIdx = body.lastIndexOf(SHADOW_META_MARKER);
          if (markerIdx !== -1) {
            const jsonPart = body.slice(markerIdx + SHADOW_META_MARKER.length).trim();
            try {
              const parsed = JSON.parse(jsonPart) as Partial<ShadowCommitMetadata>;
              records.push({
                sha,
                label:
                  typeof parsed.label === 'string'
                    ? parsed.label
                    : (body.split(/\r?\n/)[0] ?? 'Snapshot'),
                threadId: typeof parsed.threadId === 'string' ? parsed.threadId : null,
                turnNumber: typeof parsed.turnNumber === 'number' ? parsed.turnNumber : null,
                eventSeq: typeof parsed.eventSeq === 'number' ? parsed.eventSeq : null,
                createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : authorDate,
                changedFilesCount:
                  typeof parsed.changedFilesCount === 'number' ? parsed.changedFilesCount : 0,
                skippedLargeFiles: Array.isArray(parsed.skippedLargeFiles)
                  ? parsed.skippedLargeFiles.filter((f): f is string => typeof f === 'string')
                  : [],
              });
              continue;
            } catch {
              // Fall through to plain commit parsing
            }
          }

          records.push({
            sha,
            label: body.split(/\r?\n/)[0] ?? 'Snapshot',
            threadId: null,
            turnNumber: null,
            eventSeq: null,
            createdAt: authorDate,
            changedFilesCount: 0,
            skippedLargeFiles: [],
          });
        }

        return records;
      },
    );
  }

  async restoreSnapshot(
    workspacePath: string,
    sha: string,
    threadId?: string | null,
  ): Promise<{ undoSnapshot: ShadowSnapshotRecord; restoredSha: string }> {
    return this.withActivity(
      'snapshot',
      'write',
      `restoreSnapshot ${sha.slice(0, 8)}`,
      (res) => `undo=${res.undoSnapshot.sha.slice(0, 8)}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const shadowGitDir = this.getShadowRepoDir(canonicalWorkspace);
        const trimmedSha = sha.trim();
        if (!trimmedSha || !/^[0-9a-fA-F]{4,64}$/.test(trimmedSha)) {
          throw new Error(`Invalid snapshot SHA: ${sha}`);
        }

        const verifyRes = await runGitExec([
          '--git-dir',
          shadowGitDir,
          'rev-parse',
          '--verify',
          `${trimmedSha}^{commit}`,
        ]);
        if (verifyRes.exitCode !== 0) {
          throw new Error(`Snapshot not found: ${trimmedSha}`);
        }
        const resolvedSha = verifyRes.stdout.trim();

        // Zero one-way door invariant: ALWAYS snapshot current state first
        const undoSnapshot = await this.takeSnapshot(canonicalWorkspace, {
          label: 'Before restore',
          threadId: threadId ?? null,
        });

        const skippedLargeFiles = findLargeWorkspaceFiles(canonicalWorkspace);
        this.writeShadowExcludeFile(shadowGitDir, skippedLargeFiles);

        await runGitOrThrow([
          '--git-dir',
          shadowGitDir,
          '--work-tree',
          canonicalWorkspace,
          'read-tree',
          '--reset',
          '-u',
          resolvedSha,
        ]);

        await runGitOrThrow([
          '--git-dir',
          shadowGitDir,
          '--work-tree',
          canonicalWorkspace,
          'clean',
          '-fd',
        ]);

        return {
          undoSnapshot,
          restoredSha: resolvedSha,
        };
      },
    );
  }

  async getWorkspaceDiff(workspacePath: string, baseSha?: string): Promise<WorkspaceDiffResult> {
    return this.withActivity(
      'changes',
      'read',
      'getWorkspaceDiff',
      (res) =>
        `files=${res.files.length} +${res.totalAdded} -${res.totalRemoved} truncated=${res.truncated}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowRead) {
          throw new PolicyViolationError(
            'Read operations are disabled by worker policy (allowRead: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const skippedLargeFiles = findLargeWorkspaceFiles(canonicalWorkspace);
        const skippedSet = new Set(skippedLargeFiles);
        const repoInfo = await this.inspectRealGitRepo(canonicalWorkspace);

        let diffRes: GitExecResult;
        let untrackedPaths: string[] = [];

        if (repoInfo.isGitRepo && repoInfo.hasHead && !baseSha) {
          diffRes = await runGitExec(
            [
              '-C',
              canonicalWorkspace,
              '-c',
              'core.quotepath=false',
              'diff',
              'HEAD',
              '--unified=3',
              '--no-color',
            ],
            { maxStdoutBytes: MAX_DIFF_BYTES + 65_536 },
          );

          const lsRes = await runGitExec([
            '-C',
            canonicalWorkspace,
            '-c',
            'core.quotepath=false',
            'ls-files',
            '--others',
            '--exclude-standard',
            '-z',
          ]);
          if (lsRes.exitCode === 0 && lsRes.stdout.length > 0) {
            untrackedPaths = lsRes.stdout.split('\0').filter((p) => p.length > 0);
          }
        } else {
          const shadowGitDir = this.getShadowRepoDir(canonicalWorkspace);
          const hasShadow = await this.hasShadowHead(shadowGitDir);
          if (!hasShadow) {
            if (baseSha) {
              throw new Error(`Base snapshot not found: ${baseSha}`);
            }
            return {
              files: [],
              totalAdded: 0,
              totalRemoved: 0,
              truncated: false,
              skippedLargeFiles,
              isGitRepo: repoInfo.isGitRepo,
              branch: repoInfo.branch,
            };
          }

          this.writeShadowExcludeFile(shadowGitDir, skippedLargeFiles);

          let targetRef: string;
          if (baseSha) {
            const trimmed = baseSha.trim();
            const check = await runGitExec([
              '--git-dir',
              shadowGitDir,
              'rev-parse',
              '--verify',
              `${trimmed}^{commit}`,
            ]);
            if (check.exitCode !== 0) {
              throw new Error(`Base snapshot not found: ${baseSha}`);
            }
            targetRef = check.stdout.trim();
          } else {
            const rootRes = await runGitOrThrow([
              '--git-dir',
              shadowGitDir,
              'rev-list',
              '--max-parents=0',
              'HEAD',
            ]);
            const firstRoot = rootRes.stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
            if (!firstRoot) {
              return {
                files: [],
                totalAdded: 0,
                totalRemoved: 0,
                truncated: false,
                skippedLargeFiles,
                isGitRepo: repoInfo.isGitRepo,
                branch: repoInfo.branch,
              };
            }
            targetRef = firstRoot.trim();
          }

          diffRes = await runGitExec(
            [
              '--git-dir',
              shadowGitDir,
              '--work-tree',
              canonicalWorkspace,
              '-c',
              'core.quotepath=false',
              'diff',
              targetRef,
              '--unified=3',
              '--no-color',
            ],
            { maxStdoutBytes: MAX_DIFF_BYTES + 65_536 },
          );

          const lsRes = await runGitExec([
            '--git-dir',
            shadowGitDir,
            '--work-tree',
            canonicalWorkspace,
            '-c',
            'core.quotepath=false',
            'ls-files',
            '--others',
            '--exclude-standard',
            '-z',
          ]);
          if (lsRes.exitCode === 0 && lsRes.stdout.length > 0) {
            untrackedPaths = lsRes.stdout.split('\0').filter((p) => p.length > 0);
          }
        }

        const parsed = parseUnifiedDiff(diffRes.stdout, {
          maxBytes: MAX_DIFF_BYTES,
          initiallyTruncated: diffRes.stdoutTruncated,
        });

        const seenPaths = new Set(parsed.files.map((f) => f.path));
        let usedBytes = parsed.usedBytes;
        let totalAdded = parsed.totalAdded;
        let totalRemoved = parsed.totalRemoved;
        let truncated = parsed.truncated;

        for (const rawUntracked of untrackedPaths) {
          const posixRel = toPosixPath(rawUntracked);
          if (seenPaths.has(posixRel) || skippedSet.has(posixRel)) {
            continue;
          }
          if (usedBytes >= MAX_DIFF_BYTES) {
            truncated = true;
            break;
          }
          const built = buildUntrackedFileDiff(
            canonicalWorkspace,
            posixRel,
            MAX_DIFF_BYTES - usedBytes,
          );
          if (!built) {
            continue;
          }
          seenPaths.add(posixRel);
          parsed.files.push(built.file);
          usedBytes += built.bytesUsed;
          totalAdded += built.file.added;
          totalRemoved += built.file.removed;
          if (built.truncated) {
            truncated = true;
            break;
          }
        }

        return {
          files: parsed.files,
          totalAdded,
          totalRemoved,
          truncated,
          skippedLargeFiles,
          isGitRepo: repoInfo.isGitRepo,
          branch: repoInfo.branch,
        };
      },
    );
  }

  async revertFile(
    workspacePath: string,
    filePath: string,
    threadId?: string | null,
  ): Promise<{ undoSnapshot: ShadowSnapshotRecord }> {
    return this.withActivity(
      'changes',
      'write',
      `revertFile ${filePath}`,
      (res) => `undo=${res.undoSnapshot.sha.slice(0, 8)}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const { resolvedFile, posixRelPath } = this.validateFileInWorkspace(
          canonicalWorkspace,
          filePath,
        );

        const undoSnapshot = await this.takeSnapshot(canonicalWorkspace, {
          label: `Before reverting ${basename(resolvedFile)}`,
          threadId: threadId ?? null,
        });

        const repoInfo = await this.inspectRealGitRepo(canonicalWorkspace);
        if (repoInfo.isGitRepo && repoInfo.hasHead) {
          const inHead = await runGitExec([
            '-C',
            canonicalWorkspace,
            'cat-file',
            '-e',
            `HEAD:${posixRelPath}`,
          ]);
          if (inHead.exitCode === 0) {
            await runGitOrThrow([
              '-C',
              canonicalWorkspace,
              'checkout',
              'HEAD',
              '--',
              posixRelPath,
            ]);
          } else if (existsSync(resolvedFile)) {
            rmSync(resolvedFile, { force: true });
          }
        } else {
          const shadowGitDir = this.getShadowRepoDir(canonicalWorkspace);
          const rootRes = await runGitOrThrow([
            '--git-dir',
            shadowGitDir,
            'rev-list',
            '--max-parents=0',
            'HEAD',
          ]);
          const baselineSha = rootRes.stdout
            .split(/\r?\n/)
            .find((l) => l.trim().length > 0)
            ?.trim();

          if (baselineSha) {
            const inBaseline = await runGitExec([
              '--git-dir',
              shadowGitDir,
              'cat-file',
              '-e',
              `${baselineSha}:${posixRelPath}`,
            ]);
            if (inBaseline.exitCode === 0) {
              await runGitOrThrow([
                '--git-dir',
                shadowGitDir,
                '--work-tree',
                canonicalWorkspace,
                'checkout',
                baselineSha,
                '--',
                posixRelPath,
              ]);
            } else if (existsSync(resolvedFile)) {
              rmSync(resolvedFile, { force: true });
            }
          } else if (existsSync(resolvedFile)) {
            rmSync(resolvedFile, { force: true });
          }
        }

        return { undoSnapshot };
      },
    );
  }

  async revertHunk(
    workspacePath: string,
    filePath: string,
    patch: string,
    threadId?: string | null,
  ): Promise<{ undoSnapshot: ShadowSnapshotRecord }> {
    return this.withActivity(
      'changes',
      'write',
      `revertHunk ${filePath}`,
      (res) => `undo=${res.undoSnapshot.sha.slice(0, 8)}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        if (!patch || !patch.trim()) {
          throw new Error('Patch is empty');
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const { resolvedFile } = this.validateFileInWorkspace(canonicalWorkspace, filePath);

        const undoSnapshot = await this.takeSnapshot(canonicalWorkspace, {
          label: `Before reverting hunk in ${basename(resolvedFile)}`,
          threadId: threadId ?? null,
        });

        const normalizedPatch = patch.endsWith('\n') ? patch : `${patch}\n`;
        await runGitOrThrow(
          ['-C', canonicalWorkspace, 'apply', '--reverse', '--whitespace=nowarn', '-'],
          { stdinText: normalizedPatch },
        );

        return { undoSnapshot };
      },
    );
  }

  private detectCheckCommand(canonicalWorkspace: string): string {
    const pkgPath = join(canonicalWorkspace, 'package.json');
    if (!existsSync(pkgPath)) {
      throw new Error('No check command specified and no package.json found in workspace');
    }

    let pkg: { scripts?: Record<string, unknown>; packageManager?: unknown };
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, unknown>;
        packageManager?: unknown;
      };
    } catch {
      throw new Error('Failed to parse package.json to detect check script');
    }

    const scripts = pkg.scripts ?? {};
    const testScript = typeof scripts.test === 'string' ? scripts.test.trim() : '';
    const typecheckScript = typeof scripts.typecheck === 'string' ? scripts.typecheck.trim() : '';
    const hasRealTest = testScript.length > 0 && !testScript.includes('no test specified');

    const usePnpm =
      existsSync(join(canonicalWorkspace, 'pnpm-lock.yaml')) ||
      (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('pnpm'));

    if (hasRealTest) {
      return usePnpm ? 'pnpm test' : 'npm test';
    }
    if (typecheckScript.length > 0) {
      return usePnpm ? 'pnpm typecheck' : 'npm run typecheck';
    }

    throw new Error('No check command specified and no test/typecheck script found in package.json');
  }

  async runChecks(workspacePath: string, command?: string): Promise<CheckRunResult> {
    return this.withActivity(
      'changes',
      'shell',
      `runChecks ${command ?? '<auto>'}`,
      (res) => `exit=${res.exitCode} passed=${res.passed}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowShell) {
          throw new PolicyViolationError(
            'Shell execution is disabled by worker policy (allowShell: false)',
          );
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const cmd =
          command && command.trim().length > 0
            ? command.trim()
            : this.detectCheckCommand(canonicalWorkspace);

        const denied = isCommandDenied(cmd, policy.deniedCommandPatterns);
        if (denied !== null) {
          throw new PolicyViolationError(`Command blocked by deniedCommandPatterns (${denied})`);
        }

        const started = Date.now();
        return new Promise<CheckRunResult>((resolve, reject) => {
          const child = spawn(cmd, {
            cwd: canonicalWorkspace,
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
            const text = `${Buffer.concat(chunks).toString('utf8')}\n[timed out after 120000ms]`;
            resolve({
              command: cmd,
              exitCode: 124,
              passed: false,
              durationMs,
              output: text,
              ranAt: new Date().toISOString(),
            });
          }, 120_000);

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
            resolve({
              command: cmd,
              exitCode,
              passed: exitCode === 0,
              durationMs,
              output,
              ranAt: new Date().toISOString(),
            });
          });
        });
      },
    );
  }

  async commitChanges(
    workspacePath: string,
    message: string,
    files?: string[],
    threadId?: string | null,
  ): Promise<{ sha: string; summary: string; snapshot: ShadowSnapshotRecord }> {
    return this.withActivity(
      'changes',
      'write',
      'commitChanges',
      (res) => `${res.sha.slice(0, 8)} ${res.summary}`,
      async () => {
        const policy = this.getPolicy();
        if (!policy.allowWrite) {
          throw new PolicyViolationError(
            'Write operations are disabled by worker policy (allowWrite: false)',
          );
        }

        const trimmedMsg = message.trim();
        if (!trimmedMsg) {
          throw new Error('Commit message must not be empty');
        }

        const canonicalWorkspace = this.validateWorkspace(workspacePath);
        const repoInfo = await this.inspectRealGitRepo(canonicalWorkspace);
        if (!repoInfo.isGitRepo) {
          throw new Error(`Workspace is not a git repository: ${canonicalWorkspace}`);
        }

        if (files && files.length > 0) {
          const relFiles = files.map(
            (file) => this.validateFileInWorkspace(canonicalWorkspace, file).posixRelPath,
          );
          await runGitOrThrow(['-C', canonicalWorkspace, 'add', '--', ...relFiles]);
        } else {
          await runGitOrThrow(['-C', canonicalWorkspace, 'add', '-A']);
        }

        await runGitOrThrow(['-C', canonicalWorkspace, 'commit', '-m', trimmedMsg]);

        const shaRes = await runGitOrThrow(['-C', canonicalWorkspace, 'rev-parse', 'HEAD']);
        const sha = shaRes.stdout.trim();
        const logRes = await runGitOrThrow([
          '-C',
          canonicalWorkspace,
          'log',
          '-1',
          '--format=%h %s',
        ]);
        const summary =
          logRes.stdout.trim() || `${sha.slice(0, 7)} ${trimmedMsg.split(/\r?\n/)[0] ?? ''}`;

        const firstLine = trimmedMsg.split(/\r?\n/)[0] ?? 'Commit';
        const snapshot = await this.takeSnapshot(canonicalWorkspace, {
          label: `Committed: ${firstLine.slice(0, 60)}`,
          threadId: threadId ?? null,
        });

        return {
          sha,
          summary,
          snapshot,
        };
      },
    );
  }
}
