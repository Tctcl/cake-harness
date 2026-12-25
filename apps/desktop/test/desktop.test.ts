import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildRecoveryPageDataUrl } from '../src/recovery-page.js';
import { isAllowedExternalUrl, isSameHubOrigin, normalizeHubUrl } from '../src/url-utils.js';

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
    expect(preloadSource).toContain('cake:pause-all');
    expect(preloadSource).toContain('cake:set-hub-url');
    expect(preloadSource).toContain('cake:open-external');
    expect(preloadSource).toContain('require("electron")');

    const mainSource = fs.readFileSync(mainPath, 'utf8');
    expect(mainSource).toContain('preload.cjs');
    expect(mainSource).toContain('#161412');
    expect(mainSource).toContain('CAKE_DESKTOP_SMOKE_TEST');
    expect(mainSource).toContain('cake:set-hub-url');
    expect(mainSource).toContain('cake:open-external');
    expect(mainSource).toContain('Copy Worker Fingerprint');
    expect(mainSource).toContain('Switch Hub URL...');
    expect(mainSource).toContain('requestSingleInstanceLock');
    expect(mainSource).toContain('second-instance');
    expect(mainSource).toContain('session.defaultSession.cookies.get');
    expect(mainSource).toContain('onPauseAllChanged');
    expect(mainSource).toContain('workerClient.stop');
    expect(mainSource).toContain('setHubUrl');
    expect(mainSource).toContain('resourcesPath');

    const builderYml = fs.readFileSync(path.join(desktopRoot, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('extraResources');
    expect(builderYml).toContain('cake-icon-512.png');
  });

  it('resolves the installed Electron binary path on disk', () => {
    const electronPath = require('electron') as unknown as string;
    expect(typeof electronPath).toBe('string');
    expect(electronPath.length).toBeGreaterThan(0);
    expect(fs.existsSync(electronPath)).toBe(true);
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
});
