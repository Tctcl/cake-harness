import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CakeWorkerClient } from '@cake/worker';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
  type BrowserWindow as BrowserWindowType,
  type Tray as TrayType,
} from 'electron';
import type {
  DesktopStatus,
  DesktopUpdateInfo,
  InstallCliWorkerResult,
  InstallDesktopUpdateResult,
  PairLocalWorkerInput,
  PauseAllResult,
} from './bridge-types.js';
import { buildRecoveryPageDataUrl } from './recovery-page.js';
import { checkForDesktopUpdate, downloadAndLaunchDesktopUpdate } from './updater.js';
import { isAllowedExternalUrl, isSameHubOrigin, normalizeHubUrl } from './url-utils.js';

const execFileAsync = promisify(execFile);

const DEFAULT_HUB_URL = 'http://127.0.0.1:3100';
const SMOKE_TIMEOUT_MS = 4_000;
const UPDATE_STARTUP_DELAY_MS = 5_000;
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;

interface DesktopConfig {
  hubUrl?: string;
}

async function readDesktopConfig(configPath: string): Promise<DesktopConfig> {
  try {
    const text = await fs.readFile(configPath, 'utf8');
    return JSON.parse(text) as DesktopConfig;
  } catch {
    return {};
  }
}

async function writeDesktopConfig(configPath: string, config: DesktopConfig): Promise<void> {
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

function resolveInitialHubUrl(envUrl: string | undefined, savedUrl: string | undefined): string | undefined {
  for (const candidate of [envUrl, savedUrl]) {
    if (!candidate || candidate.trim() === '') {
      continue;
    }
    try {
      return normalizeHubUrl(candidate);
    } catch {
      // Ignore malformed stored/env override and fall through.
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const isSmokeTest = process.env.CAKE_DESKTOP_SMOKE_TEST === '1';

  const gotSingleInstanceLock = app.requestSingleInstanceLock();
  if (!gotSingleInstanceLock) {
    app.quit();
    return;
  }

  // Keep running in the tray when the user closes the window.
  app.on('window-all-closed', () => {});
  await app.whenReady();

  const configPath = path.join(app.getPath('userData'), 'desktop-config.json');
  const savedConfig = await readDesktopConfig(configPath);
  const configuredHubUrl = resolveInitialHubUrl(process.env.CAKE_HUB_URL, savedConfig.hubUrl);

  const stateDir = process.env.CAKE_WORKER_STATE_DIR ?? path.join(os.homedir(), '.cake-worker');
  const packagedIconPath = path.join(process.resourcesPath, 'cake-icon-512.png');
  const devIconPath = path.resolve(import.meta.dirname, '../../../design/brand/icon/cake-icon-512.png');
  const iconPath = existsSync(packagedIconPath) ? packagedIconPath : devIconPath;

  let mainWindow: BrowserWindowType | null = null;
  let tray: TrayType | null = null;
  let workerConnected = false;
  let smokeSettled = false;
  let availableUpdate: DesktopUpdateInfo | null = null;
  let updateCheckInFlight: Promise<DesktopUpdateInfo> | null = null;
  let updateInstallInFlight = false;

  const workerClient = new CakeWorkerClient({
    stateDir,
    ...(configuredHubUrl ? { hubUrl: configuredHubUrl } : {}),
    kind: 'pc',
    rootPath: os.homedir(),
    onConnected: ({ pausedAll }) => {
      workerConnected = true;
      if (pausedAll) {
        workerClient.setPausedAll(true);
      }
      refreshTrayMenu();
    },
    onDisconnected: () => {
      workerConnected = false;
      refreshTrayMenu();
    },
    onRevoked: () => {
      workerConnected = false;
      refreshTrayMenu();
    },
    onPauseAllChanged: () => {
      refreshTrayMenu();
    },
  });

  const workerSavedHubUrl = resolveInitialHubUrl(workerClient.getIdentity().hubUrl, undefined);
  let hasConfiguredHubUrl = Boolean(configuredHubUrl ?? workerSavedHubUrl);
  let hubUrl = configuredHubUrl ?? workerSavedHubUrl ?? DEFAULT_HUB_URL;

  function getDesktopStatus(): DesktopStatus {
    const id = workerClient.getIdentity();
    return {
      hubUrl,
      workerId: id.workerId ?? null,
      workerFingerprint: id.fingerprint,
      hubFingerprint: id.hubFingerprint ?? null,
      paired: Boolean(id.workerId && id.hubPublicKeyPem),
      connected: workerConnected,
      pausedAll: workerClient.isPausedAll(),
      stateDir,
    };
  }

  function finishSmokeTest(): void {
    if (!isSmokeTest || smokeSettled) {
      return;
    }
    smokeSettled = true;
    const status = getDesktopStatus();
    console.log(`CAKE_DESKTOP_SMOKE_OK ${JSON.stringify(status)}`);
    void workerClient
      .stop()
      .catch(() => undefined)
      .finally(() => {
        tray?.destroy();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
        app.exit(0);
      });
  }

  function showWelcomePage(): void {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const dataUrl = buildRecoveryPageDataUrl({
      currentHubUrl: DEFAULT_HUB_URL,
      mode: 'welcome',
    });
    void mainWindow.loadURL(dataUrl);
  }

  function showRecoveryPage(unreachableUrl?: string, errorDescription?: string): void {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const dataUrl = buildRecoveryPageDataUrl({
      currentHubUrl: hubUrl,
      mode: 'recovery',
      ...(unreachableUrl ? { unreachableUrl } : {}),
      ...(errorDescription ? { errorDescription } : {}),
    });
    void mainWindow.loadURL(dataUrl);
  }

  function openOrFocusWindow(): void {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
      return;
    }

    mainWindow = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 380,
      minHeight: 600,
      show: !isSmokeTest,
      backgroundColor: '#161412',
      title: 'Cake',
      icon: iconPath,
      webPreferences: {
        preload: path.join(import.meta.dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
      if (targetUrl.startsWith('data:text/html')) {
        return;
      }
      if (isSameHubOrigin(targetUrl, hubUrl)) {
        return;
      }
      event.preventDefault();
      if (isAllowedExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    });

    mainWindow.webContents.on('did-finish-load', () => {
      if (isSmokeTest) {
        finishSmokeTest();
      }
    });

    mainWindow.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) {
          return;
        }
        if (isSmokeTest) {
          finishSmokeTest();
          return;
        }
        // ERR_ABORTED (-3) happens on intentional navigation/reload; don't overwrite with recovery.
        if (errorCode === -3 || validatedURL.startsWith('data:')) {
          return;
        }
        showRecoveryPage(validatedURL || hubUrl, errorDescription);
      },
    );

    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    if (!hasConfiguredHubUrl) {
      showWelcomePage();
      return;
    }

    void mainWindow.loadURL(hubUrl).catch(() => undefined);
  }

  async function handlePauseAll(paused: boolean): Promise<PauseAllResult> {
    const killedCount = workerClient.setPausedAll(paused);
    refreshTrayMenu();

    let hubSynced = false;
    try {
      const cookies = await session.defaultSession.cookies.get({ url: hubUrl });
      const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
      const res = await fetch(`${hubUrl}/api/pause-all`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        body: JSON.stringify({ paused }),
      });
      hubSynced = res.ok;
    } catch {
      hubSynced = false;
    }
    return { pausedAll: paused, killedCount, hubSynced };
  }

  function resolveWorkerCliAssets(): { bundlePath: string | null; scriptPath: string | null } {
    const packagedBundle = path.join(process.resourcesPath, 'worker', 'cake-worker.mjs');
    const devBundle = path.resolve(
      import.meta.dirname,
      '../../../packages/worker/dist/cake-worker-bundle.mjs',
    );
    const bundlePath = existsSync(packagedBundle)
      ? packagedBundle
      : existsSync(devBundle)
        ? devBundle
        : null;

    const packagedScript = path.join(process.resourcesPath, 'worker', 'install-worker-cli.ps1');
    const devScript = path.resolve(import.meta.dirname, '../scripts/install-worker-cli.ps1');
    const scriptPath = existsSync(packagedScript)
      ? packagedScript
      : existsSync(devScript)
        ? devScript
        : null;

    return { bundlePath, scriptPath };
  }

  async function installCliWorker(): Promise<InstallCliWorkerResult> {
    const { bundlePath, scriptPath } = resolveWorkerCliAssets();
    if (!bundlePath) {
      return { ok: false, error: 'Bundled cake-worker.mjs not found' };
    }

    const binDir = path.join(os.homedir(), '.cake-worker', 'bin');

    try {
      if (process.platform === 'win32') {
        if (!scriptPath) {
          return { ok: false, error: 'install-worker-cli.ps1 not found' };
        }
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
          ],
          { windowsHide: true },
        );
        return { ok: true, binDir };
      }

      const installRoot = path.join(os.homedir(), '.cake-worker');
      await fs.mkdir(binDir, { recursive: true });
      await fs.copyFile(bundlePath, path.join(installRoot, 'cake-worker.mjs'));
      const posixShim = path.join(binDir, 'cake-worker');
      await fs.writeFile(
        posixShim,
        '#!/usr/bin/env sh\nexec node "$(dirname "$0")/../cake-worker.mjs" "$@"\n',
        'utf8',
      );
      await fs.chmod(posixShim, 0o755);
      return { ok: true, binDir };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function runCheckForUpdates(): Promise<DesktopUpdateInfo> {
    if (updateCheckInFlight) {
      return updateCheckInFlight;
    }
    updateCheckInFlight = checkForDesktopUpdate({
      currentVersion: app.getVersion(),
      platform: process.platform,
    })
      .then((info) => {
        availableUpdate = info.updateAvailable ? info : null;
        refreshTrayMenu();
        return info;
      })
      .finally(() => {
        updateCheckInFlight = null;
      });
    return updateCheckInFlight;
  }

  async function runSilentUpdateCheck(): Promise<void> {
    try {
      await runCheckForUpdates();
    } catch {
      // Silent background update checks never interrupt the user.
    }
  }

  async function installAvailableUpdate(): Promise<InstallDesktopUpdateResult> {
    if (updateInstallInFlight) {
      return { ok: false, error: 'Update installation already in progress' };
    }
    updateInstallInFlight = true;
    try {
      let target = availableUpdate;
      if (!target || !target.updateAvailable || !target.downloadUrl || !target.assetName) {
        target = await runCheckForUpdates();
      }
      if (!target.updateAvailable || !target.downloadUrl || !target.assetName) {
        return { ok: false, error: 'No update available' };
      }

      await downloadAndLaunchDesktopUpdate({
        downloadUrl: target.downloadUrl,
        sha256Url: target.sha256Url,
        assetName: target.assetName,
      });

      setTimeout(() => {
        void workerClient
          .stop()
          .catch(() => undefined)
          .finally(() => {
            tray?.destroy();
            app.quit();
          });
      }, 250);

      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      updateInstallInFlight = false;
    }
  }

  async function handleTrayInstallUpdate(): Promise<void> {
    const res = await installAvailableUpdate();
    if (!res.ok) {
      await dialog.showMessageBox({
        type: 'error',
        title: 'Cake Desktop Update',
        message: 'Could not install desktop update',
        detail: res.error ?? 'Unknown error',
      });
    }
  }

  async function handleTrayCheckForUpdates(): Promise<void> {
    try {
      const info = await runCheckForUpdates();
      if (info.updateAvailable) {
        const { response } = await dialog.showMessageBox({
          type: 'info',
          title: 'Cake Desktop Update Available',
          message: `Cake Desktop v${info.latestVersion} is available (current: v${info.currentVersion}).`,
          ...(info.assetName ? { detail: `Installer: ${info.assetName}` } : {}),
          buttons: [`Install update (v${info.latestVersion})`, 'Later'],
          defaultId: 0,
          cancelId: 1,
        });
        if (response === 0) {
          await handleTrayInstallUpdate();
        }
        return;
      }

      await dialog.showMessageBox({
        type: 'info',
        title: 'Cake Desktop Updates',
        message: `Cake Desktop is up to date (v${info.currentVersion}).`,
      });
    } catch (err) {
      await dialog.showMessageBox({
        type: 'error',
        title: 'Cake Desktop Updates',
        message: 'Failed to check for updates',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleTrayInstallCliWorker(): Promise<void> {
    const res = await installCliWorker();
    if (res.ok) {
      await dialog.showMessageBox({
        type: 'info',
        title: 'cake-worker CLI',
        message: 'Installed cake-worker CLI',
        detail: `Installed to ${res.binDir ?? '~/.cake-worker/bin'}. Open a new terminal to run cake-worker.`,
      });
      return;
    }
    await dialog.showMessageBox({
      type: 'error',
      title: 'cake-worker CLI',
      message: 'Failed to install cake-worker CLI',
      detail: res.error ?? 'Unknown error',
    });
  }

  function refreshTrayMenu(): void {
    if (!tray || tray.isDestroyed()) {
      return;
    }
    const status = getDesktopStatus();
    const workerLabel = !status.paired
      ? 'Worker Status: Unpaired'
      : status.connected
        ? `Worker Status: Connected (${status.workerId?.slice(0, 8) ?? ''})`
        : 'Worker Status: Reconnecting';

    let openAtLogin = false;
    try {
      openAtLogin = app.getLoginItemSettings().openAtLogin;
    } catch {
      openAtLogin = false;
    }

    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Cake', click: () => openOrFocusWindow() },
        {
          label: status.pausedAll ? 'Resume all' : 'Pause All',
          click: () => void handlePauseAll(!workerClient.isPausedAll()),
        },
        { label: workerLabel, click: () => openOrFocusWindow() },
        {
          label: 'Copy Worker Fingerprint',
          click: () => {
            clipboard.writeText(status.workerFingerprint);
          },
        },
        {
          label: 'Switch Hub URL...',
          click: () => {
            openOrFocusWindow();
            showRecoveryPage();
          },
        },
        {
          label: 'Install / Update CLI worker',
          click: () => void handleTrayInstallCliWorker(),
        },
        ...(availableUpdate?.updateAvailable
          ? [
              {
                label: `Install update (v${availableUpdate.latestVersion})`,
                click: () => void handleTrayInstallUpdate(),
              },
            ]
          : []),
        {
          label: 'Check for updates...',
          click: () => void handleTrayCheckForUpdates(),
        },
        {
          label: 'Open at login',
          type: 'checkbox',
          checked: openAtLogin,
          click: (menuItem) => {
            try {
              app.setLoginItemSettings({ openAtLogin: menuItem.checked });
            } catch {
              // Ignore unsupported environments
            }
            refreshTrayMenu();
          },
        },
        { type: 'separator' },
        {
          label: 'Quit',
          click: () => {
            void workerClient.stop().finally(() => {
              tray?.destroy();
              app.quit();
            });
          },
        },
      ]),
    );
  }

  ipcMain.handle('cake:get-desktop-status', () => getDesktopStatus());

  ipcMain.handle('cake:pair-local-worker', async (_event, rawInput) => {
    const input = (rawInput ?? {}) as Partial<PairLocalWorkerInput>;
    if (typeof input.code !== 'string' || input.code.trim() === '') {
      throw new Error('Pairing code is required');
    }
    await workerClient.stop();
    workerConnected = false;
    if (typeof input.hubUrl === 'string' && input.hubUrl.trim() !== '') {
      hubUrl = normalizeHubUrl(input.hubUrl);
      hasConfiguredHubUrl = true;
      workerClient.setHubUrl(hubUrl);
      await writeDesktopConfig(configPath, { hubUrl });
    }
    const rootPath =
      typeof input.rootPath === 'string' && input.rootPath.trim() !== ''
        ? input.rootPath.trim()
        : os.homedir();
    const result = await workerClient.pair({
      hubUrl,
      code: input.code.trim(),
      rootPath,
      kind: 'pc',
      ...(input.workerName ? { workerName: input.workerName } : {}),
    });
    void workerClient.connect().catch(() => undefined);
    refreshTrayMenu();
    return {
      workerId: result.workerId,
      workerFingerprint: result.workerFingerprint,
      hubFingerprint: result.hubFingerprint,
    };
  });

  ipcMain.handle('cake:pick-folder', async () => {
    const dialogOptions = { properties: ['openDirectory'] as Array<'openDirectory'> };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('cake:pause-all', (_event, rawPaused) => {
    const paused = typeof rawPaused === 'boolean' ? rawPaused : true;
    return handlePauseAll(paused);
  });

  ipcMain.handle('cake:set-hub-url', async (_event, rawHubUrl) => {
    if (typeof rawHubUrl !== 'string') {
      throw new Error('Hub URL is required');
    }
    const nextHubUrl = normalizeHubUrl(rawHubUrl);
    await workerClient.stop();
    workerConnected = false;
    hubUrl = nextHubUrl;
    hasConfiguredHubUrl = true;
    workerClient.setHubUrl(hubUrl);
    await writeDesktopConfig(configPath, { hubUrl });
    const id = workerClient.getIdentity();
    if (id.workerId && id.hubPublicKeyPem) {
      void workerClient.connect().catch(() => undefined);
    }
    refreshTrayMenu();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (!hasConfiguredHubUrl) {
      showWelcomePage();
      return;
    }

    void mainWindow.loadURL(hubUrl).catch(() => undefined);
    }
    return { hubUrl };
  });

  ipcMain.handle('cake:open-external', async (_event, rawUrl) => {
    if (typeof rawUrl !== 'string' || !isAllowedExternalUrl(rawUrl)) {
      throw new Error('Only http:// and https:// URLs are allowed');
    }
    await shell.openExternal(rawUrl.trim());
  });

  ipcMain.handle('cake:check-for-updates', () => runCheckForUpdates());

  ipcMain.handle('cake:install-update', () => installAvailableUpdate());

  ipcMain.handle('cake:install-cli-worker', () => installCliWorker());

  if (isSmokeTest) {
    setTimeout(() => {
      finishSmokeTest();
    }, SMOKE_TIMEOUT_MS);
  }

  app.on('second-instance', () => {
    openOrFocusWindow();
  });

  openOrFocusWindow();

  if (!isSmokeTest) {
    const rawIcon = nativeImage.createFromPath(iconPath);
    const trayIcon = rawIcon.isEmpty()
      ? nativeImage.createEmpty()
      : rawIcon.resize({ width: 16, height: 16 });
    tray = new Tray(trayIcon);
    tray.setToolTip('Cake Desktop');
    tray.on('click', () => openOrFocusWindow());
    refreshTrayMenu();

    const id = workerClient.getIdentity();
    if (id.workerId && id.hubPublicKeyPem && (hubUrl || id.hubUrl)) {
      void workerClient.connect().catch(() => undefined);
    }

    if (process.env.CAKE_DESKTOP_NO_AUTO_UPDATE !== '1') {
      setTimeout(() => {
        void runSilentUpdateCheck();
      }, UPDATE_STARTUP_DELAY_MS).unref();
      setInterval(() => {
        void runSilentUpdateCheck();
      }, UPDATE_CHECK_INTERVAL_MS).unref();
    }
  }
}

main().catch((err) => {
  console.error('[cake-desktop] Failed to start:', err);
  process.exit(1);
});
