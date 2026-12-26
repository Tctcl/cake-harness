import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { buildRecoveryPageDataUrl } from '../src/recovery-page.js';
import {
  checkForDesktopUpdate,
  compareSemver,
  downloadAndLaunchDesktopUpdate,
} from '../src/updater.js';
import { isAllowedExternalUrl, isSameHubOrigin, normalizeHubUrl } from '../src/url-utils.js';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');

describe('@cake/desktop', () => {
  it('builds dist/main.js and CommonJS dist/preload.cjs with expected bridge channels', () => {
    const mainPath = path.join(desktopRoot, 'dist', 'main.js');
    const preloadPath = path.join(desktopRoot, 'dist', 'preload.cjs');

    expect(fs.existsSync(mainPath)).toBe(true);
    expect(fs.existsSync(preloadPath)).toBe(true);

    const preloadSource = fs.readFileSync(preloadPath, 'utf8');
    expect(preloadSource).toContain('contextBridge.exposeInMainWorld');
    expect(preloadSource).toContain("'cakeDesktop'");
    expect(preloadSource).toContain('cake:get-desktop-status');
    expect(preloadSource).toContain('cake:pair-local-worker');
    expect(preloadSource).toContain('cake:pick-folder');
    expect(preloadSource).toContain('cake:pause-all');
    expect(preloadSource).toContain('cake:set-hub-url');
    expect(preloadSource).toContain('cake:open-external');
    expect(preloadSource).toContain('cake:check-for-updates');
    expect(preloadSource).toContain('cake:install-update');
    expect(preloadSource).toContain('cake:install-cli-worker');
    expect(preloadSource).toContain('require("electron")');

    const mainSource = fs.readFileSync(mainPath, 'utf8');
    expect(mainSource).toContain('preload.cjs');
    expect(mainSource).toContain('#161412');
    expect(mainSource).toContain('CAKE_DESKTOP_SMOKE_TEST');
    expect(mainSource).toContain('cake:pick-folder');
    expect(mainSource).toContain('showOpenDialog');
    expect(mainSource).toContain('cake:set-hub-url');
    expect(mainSource).toContain('cake:open-external');
    expect(mainSource).toContain('cake:check-for-updates');
    expect(mainSource).toContain('cake:install-update');
    expect(mainSource).toContain('cake:install-cli-worker');
    expect(mainSource).toContain('Check for updates...');
    expect(mainSource).toContain('Install / Update CLI worker');
    expect(mainSource).toContain('CAKE_DESKTOP_NO_AUTO_UPDATE');
    expect(mainSource).toContain('Copy Worker Fingerprint');
    expect(mainSource).toContain('Switch Hub URL...');
    expect(mainSource).toContain('Open at login');
    expect(mainSource).toContain('setLoginItemSettings');
    expect(mainSource).toContain('requestSingleInstanceLock');
    expect(mainSource.match(/second-instance/g)?.length ?? 0).toBe(1);
    expect(mainSource).toContain('session.defaultSession.cookies.get');
    expect(mainSource).toContain('onPauseAllChanged');
    expect(mainSource).toContain('workerClient.stop');
    expect(mainSource).toContain('setHubUrl');
    expect(mainSource).toContain('resourcesPath');

    const builderYml = fs.readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('extraResources');
    expect(builderYml).toContain('cake-icon-512.png');
    expect(builderYml).toContain('worker/cake-worker.mjs');
    expect(builderYml).toContain('worker/install-worker-cli.ps1');
    expect(builderYml).toContain('include: build/installer.nsh');
    expect(builderYml).toContain('oneClick: false');
    expect(builderYml).toContain('allowToChangeInstallationDirectory: true');
    expect(builderYml).toContain('releaseType: prerelease');
    expect(builderYml).toContain('output: release');

    const installerNshPath = path.join(desktopRoot, 'build', 'installer.nsh');
    const installScriptPath = path.join(desktopRoot, 'scripts', 'install-worker-cli.ps1');
    expect(fs.existsSync(installerNshPath)).toBe(true);
    expect(fs.existsSync(installScriptPath)).toBe(true);

    const installerNsh = fs.readFileSync(installerNshPath, 'utf8');
    expect(installerNsh).toContain('!macro customInstall');
    expect(installerNsh).toContain('nsExec::ExecToLog');
    expect(installerNsh).toContain('install-worker-cli.ps1');
    expect(installerNsh).toContain('cake-worker.mjs');

    const installScript = fs.readFileSync(installScriptPath, 'utf8');
    expect(installScript).toContain('cake-worker.cmd');
    expect(installScript).toContain('HKCU:\\Environment');
  });

  it('resolves the installed Electron binary path on disk', () => {
    const electronPath = require('electron') as unknown as string;
    expect(typeof electronPath).toBe('string');
    expect(electronPath.length).toBeGreaterThan(0);
    expect(fs.existsSync(electronPath)).toBe(true);
  });

  it('compares SemVer tags including alpha prereleases accurately', () => {
    expect(compareSemver('0.1.0-alpha.1', '0.1.0-alpha.2')).toBe(-1);
    expect(compareSemver('0.1.0-alpha.2', '0.1.0')).toBe(-1);
    expect(compareSemver('0.1.0', '0.1.0-alpha.2')).toBe(1);
    expect(compareSemver('v0.1.0-alpha.2', '0.1.0-alpha.2')).toBe(0);
    expect(compareSemver('0.1.0-alpha.2', '0.1.0-alpha.10')).toBe(-1);
    expect(compareSemver('0.2.0-alpha.1', '0.1.0')).toBe(1);
  });

  it('checks GitHub Releases for newer alpha installers and optional .sha256 assets', async () => {
    const mockReleases = [
      {
        tag_name: 'v0.1.0-alpha.3',
        draft: true,
        prerelease: true,
        html_url: 'https://github.com/Tctcl/cake-harness/releases/tag/v0.1.0-alpha.3',
        assets: [
          {
            name: 'Cake-Setup-0.1.0-alpha.3.exe',
            browser_download_url:
              'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.3/Cake-Setup-0.1.0-alpha.3.exe',
          },
        ],
      },
      {
        tag_name: 'v0.1.0-alpha.2',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/Tctcl/cake-harness/releases/tag/v0.1.0-alpha.2',
        body: 'Alpha 2 fixes',
        assets: [
          {
            name: 'Cake-Portable-0.1.0-alpha.2.exe',
            browser_download_url:
              'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.2/Cake-Portable-0.1.0-alpha.2.exe',
          },
          {
            name: 'Cake-Setup-0.1.0-alpha.2.exe',
            browser_download_url:
              'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.2/Cake-Setup-0.1.0-alpha.2.exe',
          },
          {
            name: 'Cake-Setup-0.1.0-alpha.2.exe.sha256',
            browser_download_url:
              'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.2/Cake-Setup-0.1.0-alpha.2.exe.sha256',
          },
        ],
      },
      {
        tag_name: 'v0.1.0-alpha.1',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/Tctcl/cake-harness/releases/tag/v0.1.0-alpha.1',
        assets: [],
      },
    ];

    const fetchMock = vi.fn(async () => new Response(JSON.stringify(mockReleases), { status: 200 }));

    const update = await checkForDesktopUpdate({
      currentVersion: '0.1.0-alpha.1',
      platform: 'win32',
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(update).toEqual({
      updateAvailable: true,
      currentVersion: '0.1.0-alpha.1',
      latestVersion: '0.1.0-alpha.2',
      releaseUrl: 'https://github.com/Tctcl/cake-harness/releases/tag/v0.1.0-alpha.2',
      assetName: 'Cake-Setup-0.1.0-alpha.2.exe',
      downloadUrl:
        'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.2/Cake-Setup-0.1.0-alpha.2.exe',
      sha256Url:
        'https://github.com/Tctcl/cake-harness/releases/download/v0.1.0-alpha.2/Cake-Setup-0.1.0-alpha.2.exe.sha256',
      releaseNotes: 'Alpha 2 fixes',
    });

    const upToDate = await checkForDesktopUpdate({
      currentVersion: '0.1.0-alpha.2',
      platform: 'win32',
      fetchFn: fetchMock as unknown as typeof fetch,
    });
    expect(upToDate.updateAvailable).toBe(false);
    expect(upToDate.latestVersion).toBe('0.1.0-alpha.2');
    expect(upToDate.downloadUrl).toBeNull();
  });

  it('verifies SHA-256 on update download and fails closed on mismatch', async () => {
    const payload = Buffer.from('cake-setup-binary-bytes');
    const validSha = createHash('sha256').update(payload).digest('hex');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cake-updater-test-'));

    try {
      const launchCalls: Array<{ filePath: string; args: string[] }> = [];
      const okFetch = vi.fn(async (url: string) => {
        if (url.endsWith('.sha256')) {
          return new Response(`${validSha}  Cake-Setup-0.1.0-alpha.2.exe\n`, { status: 200 });
        }
        return new Response(payload, { status: 200 });
      });

      const okRes = await downloadAndLaunchDesktopUpdate({
        downloadUrl: 'https://example.com/Cake-Setup-0.1.0-alpha.2.exe',
        sha256Url: 'https://example.com/Cake-Setup-0.1.0-alpha.2.exe.sha256',
        assetName: 'Cake-Setup-0.1.0-alpha.2.exe',
        tempDir,
        fetchFn: okFetch as unknown as typeof fetch,
        launchFn: (filePath, args) => {
          launchCalls.push({ filePath, args });
        },
      });

      expect(okRes.sha256Verified).toBe(true);
      expect(fs.existsSync(okRes.filePath)).toBe(true);
      expect(launchCalls).toEqual([
        {
          filePath: path.join(tempDir, 'Cake-Setup-0.1.0-alpha.2.exe'),
          args: ['/UPDATED'],
        },
      ]);

      const badLaunchCalls: string[] = [];
      const badFetch = vi.fn(async (url: string) => {
        if (url.endsWith('.sha256')) {
          return new Response(`${'0'.repeat(64)}  Cake-Setup-0.1.0-alpha.3.exe\n`, { status: 200 });
        }
        return new Response(payload, { status: 200 });
      });

      await expect(
        downloadAndLaunchDesktopUpdate({
          downloadUrl: 'https://example.com/Cake-Setup-0.1.0-alpha.3.exe',
          sha256Url: 'https://example.com/Cake-Setup-0.1.0-alpha.3.exe.sha256',
          assetName: 'Cake-Setup-0.1.0-alpha.3.exe',
          tempDir,
          fetchFn: badFetch as unknown as typeof fetch,
          launchFn: (filePath) => {
            badLaunchCalls.push(filePath);
          },
        }),
      ).rejects.toThrow(/SHA-256 checksum mismatch/);

      expect(badLaunchCalls).toHaveLength(0);
      expect(fs.existsSync(path.join(tempDir, 'Cake-Setup-0.1.0-alpha.3.exe'))).toBe(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('installs cake-worker CLI shim cleanly via install-worker-cli.ps1', async () => {
    if (process.platform !== 'win32') {
      return;
    }
    const bundlePath = path.resolve(desktopRoot, '../../packages/worker/dist/cake-worker-bundle.mjs');
    if (!fs.existsSync(bundlePath)) {
      return;
    }

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cake-cli-install-test-'));
    try {
      const scriptPath = path.join(desktopRoot, 'scripts', 'install-worker-cli.ps1');
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-SourceBundle',
          bundlePath,
          '-InstallRoot',
          tempRoot,
          '-SkipPathUpdate',
        ],
        { windowsHide: true },
      );

      expect(fs.existsSync(path.join(tempRoot, 'cake-worker.mjs'))).toBe(true);
      const cmdPath = path.join(tempRoot, 'bin', 'cake-worker.cmd');
      expect(fs.existsSync(cmdPath)).toBe(true);
      const cmdBytes = fs.readFileSync(cmdPath);
      // Verify no UTF-8 BOM so cmd.exe runs @echo off cleanly.
      expect(cmdBytes[0]).not.toBe(0xef);
      expect(cmdBytes.toString('utf8')).toContain('cake-worker.mjs');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('validates and normalizes Hub URLs and external URLs safely', () => {
    expect(normalizeHubUrl('  http://127.0.0.1:3100/  ')).toBe('http://127.0.0.1:3100');
    expect(normalizeHubUrl('https://cake.example.com/sub///')).toBe('https://cake.example.com/sub');
    expect(() => normalizeHubUrl('')).toThrow();
    expect(() => normalizeHubUrl('not-a-url')).toThrow();
    expect(() => normalizeHubUrl('javascript:alert(1)')).toThrow();
    expect(() => normalizeHubUrl('file:///etc/passwd')).toThrow();

    expect(isAllowedExternalUrl('https://example.com/docs')).toBe(true);
    expect(isAllowedExternalUrl('http://localhost:3100')).toBe(true);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('file:///C:/Windows')).toBe(false);
    expect(isAllowedExternalUrl('bad-url')).toBe(false);

    expect(isSameHubOrigin('http://127.0.0.1:3100/threads/1', 'http://127.0.0.1:3100')).toBe(true);
    expect(isSameHubOrigin('https://evil.example.com', 'http://127.0.0.1:3100')).toBe(false);
  });

  it('builds a safe data:text/html recovery page with escaped content', () => {
    const dataUrl = buildRecoveryPageDataUrl({
      currentHubUrl: 'http://127.0.0.1:3100',
      unreachableUrl: 'http://127.0.0.1:3100/<script>',
      errorDescription: 'ERR_CONNECTION_REFUSED',
    });

    expect(dataUrl.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    const decoded = decodeURIComponent(dataUrl.slice('data:text/html;charset=utf-8,'.length));
    expect(decoded).toContain('Cannot reach Cake Hub');
    expect(decoded).toContain('&lt;script&gt;');
    expect(decoded).toContain('ERR_CONNECTION_REFUSED');
    expect(decoded).toContain('window.cakeDesktop.setHubUrl');
  });

  it('builds a warm first-run welcome page with quick Local Hub button', () => {
    const dataUrl = buildRecoveryPageDataUrl({
      currentHubUrl: 'http://127.0.0.1:3100',
      mode: 'welcome',
    });

    expect(dataUrl.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    const decoded = decodeURIComponent(dataUrl.slice('data:text/html;charset=utf-8,'.length));
    expect(decoded).toContain('Welcome to Cake');
    expect(decoded).toContain('https://cake.example.com');
    expect(decoded).toContain('Use Local Hub');
    expect(decoded).toContain('http://127.0.0.1:3100');
  });
});
