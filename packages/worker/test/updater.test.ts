import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAndApplyWorkerUpdate,
  computeFileSha256,
  installWorkerService,
  resolveWindowsLegacyServicePath,
  resolveWindowsLoopScriptPath,
  resolveWindowsShimPath,
  resolveWorkerServicePath,
  uninstallWorkerService,
  UPDATE_RESTART_EXIT_CODE,
} from '../src/index.js';

const __dirname = resolve(fileURLToPath(import.meta.url), '..');
const bundlePath = join(__dirname, '..', 'dist', 'cake-worker-bundle.mjs');

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex').toLowerCase();
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
});

describe('Worker Self-Updater & Windows 11 Silent Launcher', () => {
  it('skips download when local bundle SHA-256 matches Hub metadata', async () => {
    const sandbox = makeTempDir('cake-upd-skip-');
    const targetScriptPath = join(sandbox, 'cake-worker.mjs');
    const existingBytes = 'console.log("v0.1.0-alpha.1");\n';
    writeFileSync(targetScriptPath, existingBytes, 'utf8');
    const expectedSha = sha256Hex(existingBytes);

    let bundleRequests = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/downloads/cake-worker.meta.json')) {
        return new Response(
          JSON.stringify({
            version: '0.1.0-alpha.1',
            sha256: expectedSha,
            sizeBytes: Buffer.byteLength(existingBytes),
            updatedAt: '2026-12-26T00:00:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      bundleRequests += 1;
      return new Response('unexpected download', { status: 500 });
    };

    const result = await checkAndApplyWorkerUpdate({
      hubUrl: 'https://cake.example.com/',
      targetScriptPath,
      fetchFn: mockFetch,
    });

    expect(result).toEqual({
      updated: false,
      reason: 'up_to_date',
      currentSha256: expectedSha,
      latestSha256: expectedSha,
      version: '0.1.0-alpha.1',
    });
    expect(bundleRequests).toBe(0);
    expect(await computeFileSha256(targetScriptPath)).toBe(expectedSha);
  });

  it('atomically updates target script when SHA-256 differs', async () => {
    const sandbox = makeTempDir('cake-upd-apply-');
    const targetScriptPath = join(sandbox, 'cake-worker.mjs');
    const oldBytes = 'console.log("old");\n';
    const newBytes = 'console.log("new-v0.1.0-alpha.2");\n';
    writeFileSync(targetScriptPath, oldBytes, 'utf8');

    const oldSha = sha256Hex(oldBytes);
    const newSha = sha256Hex(newBytes);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://cake.example.com/downloads/cake-worker.meta.json') {
        return new Response(
          JSON.stringify({
            version: '0.1.0-alpha.2',
            sha256: newSha,
            sizeBytes: Buffer.byteLength(newBytes),
            updatedAt: '2026-12-26T01:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://cake.example.com/downloads/cake-worker.mjs') {
        return new Response(newBytes, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const result = await checkAndApplyWorkerUpdate({
      hubUrl: 'https://cake.example.com',
      targetScriptPath,
      fetchFn: mockFetch,
    });

    expect(result).toEqual({
      updated: true,
      previousSha256: oldSha,
      latestSha256: newSha,
      version: '0.1.0-alpha.2',
    });
    expect(readFileSync(targetScriptPath, 'utf8')).toBe(newBytes);
    expect(existsSync(`${targetScriptPath}.tmp.${process.pid}`)).toBe(false);
  });

  it('fails closed and leaves existing bundle untouched on SHA-256 mismatch', async () => {
    const sandbox = makeTempDir('cake-upd-badsha-');
    const targetScriptPath = join(sandbox, 'cake-worker.mjs');
    const originalBytes = 'console.log("trusted-existing");\n';
    writeFileSync(targetScriptPath, originalBytes, 'utf8');

    const goodNewBytes = 'console.log("trusted-new");\n';
    const tamperedBytes = 'console.log("EVIL-TAMPER");\n';
    // Same byte length check bypassed by picking a tampered string of equal length if desired,
    // or ensure SHA-256 check rejects tampered content.
    expect(Buffer.byteLength(goodNewBytes)).toBe(Buffer.byteLength(tamperedBytes));
    const expectedSha = sha256Hex(goodNewBytes);

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/downloads/cake-worker.meta.json')) {
        return new Response(
          JSON.stringify({
            version: '0.1.0-alpha.3',
            sha256: expectedSha,
            sizeBytes: Buffer.byteLength(goodNewBytes),
            updatedAt: '2026-12-26T02:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      return new Response(tamperedBytes, { status: 200 });
    };

    await expect(
      checkAndApplyWorkerUpdate({
        hubUrl: 'https://cake.example.com',
        targetScriptPath,
        fetchFn: mockFetch,
      }),
    ).rejects.toThrow(/SHA-256 mismatch/i);

    expect(readFileSync(targetScriptPath, 'utf8')).toBe(originalBytes);
    expect(existsSync(`${targetScriptPath}.tmp.${process.pid}`)).toBe(false);
  });

  it('generates Windows 11 silent .vbs launcher, exit-75 restart loop .cmd, and PATH shim', () => {
    const sandbox = makeTempDir('cake-win11-svc-');
    const homeDir = join(sandbox, 'home');
    const stateDir = join(homeDir, '.cake-worker');
    const appDataDir = join(sandbox, 'appdata');

    // Create a legacy Startup cake-worker.cmd to verify upgrade cleans it up
    const legacyCmdPath = resolveWindowsLegacyServicePath({ homeDir, appDataDir });
    mkdirSync(join(appDataDir, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), {
      recursive: true,
    });
    writeFileSync(legacyCmdPath, '@echo off\r\necho legacy\r\n', 'utf8');

    const result = installWorkerService({
      platform: 'win32',
      stateDir,
      homeDir,
      appDataDir,
      hubUrl: 'https://cake.example.com',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      entryPath: join(stateDir, 'cake-worker.mjs'),
      skipActivation: true,
    });

    const expectedVbsPath = resolveWorkerServicePath({ platform: 'win32', homeDir, appDataDir });
    const expectedShimPath = resolveWindowsShimPath({ homeDir });
    const expectedLoopPath = resolveWindowsLoopScriptPath({ homeDir });

    expect(UPDATE_RESTART_EXIT_CODE).toBe(75);
    expect(result.servicePath).toBe(expectedVbsPath);
    expect(result.shimPath).toBe(expectedShimPath);
    expect(result.loopScriptPath).toBe(expectedLoopPath);
    expect(expectedVbsPath).toContain(join('Start Menu', 'Programs', 'Startup', 'cake-worker-silent.vbs'));
    expect(existsSync(legacyCmdPath)).toBe(false);

    const vbsContent = readFileSync(expectedVbsPath, 'utf8');
    expect(vbsContent).toContain('WScript.Shell');
    expect(vbsContent).toContain(expectedLoopPath);
    expect(vbsContent).toContain(', 0, False');

    const loopContent = readFileSync(expectedLoopPath, 'utf8');
    expect(loopContent).toContain('@echo off');
    expect(loopContent).toContain('start --state-dir');
    expect(loopContent).toContain('--hub "https://cake.example.com"');
    expect(loopContent).toContain('"%EXIT_CODE%"=="75"');
    expect(loopContent).toContain('"%EXIT_CODE%"=="0" goto :eof');
    expect(loopContent).toContain('goto :loop');

    const shimContent = readFileSync(expectedShimPath, 'utf8');
    expect(shimContent).toContain('@echo off');
    expect(shimContent).toContain('cake-worker.mjs');
    expect(shimContent).toContain('%*');

    // Re-create legacy .cmd to verify uninstallWorkerService cleans up both .vbs and legacy .cmd
    writeFileSync(legacyCmdPath, '@echo off\r\n', 'utf8');
    const uninstallRes = uninstallWorkerService({
      platform: 'win32',
      homeDir,
      appDataDir,
      skipActivation: true,
    });
    expect(uninstallRes.activated).toBe(true);
    expect(existsSync(expectedVbsPath)).toBe(false);
    expect(existsSync(legacyCmdPath)).toBe(false);
  });

  it('supports `cake-worker update` CLI against a Hub metadata endpoint', async () => {
    expect(existsSync(bundlePath)).toBe(true);
    const sandbox = makeTempDir('cake-cli-upd-');
    const stateDir = join(sandbox, 'state');
    const targetBundle = join(stateDir, 'cake-worker.mjs');
    mkdirSync(stateDir, { recursive: true });
    copyFileSync(bundlePath, targetBundle);

    const updatedBytes = 'console.log("cake-worker-cli-updated");\n';
    const updatedSha = sha256Hex(updatedBytes);

    const server = createServer((req, res) => {
      if (req.url === '/downloads/cake-worker.meta.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            version: '0.1.0-alpha.99',
            sha256: updatedSha,
            sizeBytes: Buffer.byteLength(updatedBytes),
            updatedAt: '2026-12-26T04:00:00.000Z',
          }),
        );
        return;
      }
      if (req.url === '/downloads/cake-worker.mjs') {
        res.writeHead(200, { 'content-type': 'application/javascript' });
        res.end(updatedBytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', () => resolveListen()));
    cleanups.push(() => new Promise<void>((res) => server.close(() => res())));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const runResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolveRun) => {
        const child = spawn(
          process.execPath,
          [targetBundle, 'update', '--hub', `http://127.0.0.1:${port}`, '--state-dir', stateDir],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d: Buffer) => {
          stdout += d.toString('utf8');
        });
        child.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8');
        });
        child.on('close', (code) => resolveRun({ code, stdout, stderr }));
      },
    );

    expect(runResult.code).toBe(0);
    expect(runResult.stdout).toContain(`Updated cake-worker to 0.1.0-alpha.99 (${updatedSha.slice(0, 8)})`);
    expect(readFileSync(targetBundle, 'utf8')).toBe(updatedBytes);
  });
});
