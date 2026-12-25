import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CakeWorkerClient } from '@cake/worker';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
  type BrowserWindow as BrowserWindowType,
  type Tray as TrayType,
} from 'electron';
import type { DesktopStatus, PairLocalWorkerInput, PauseAllResult } from './bridge-types.js';
import { buildRecoveryPageDataUrl } from './recovery-page.js';
import { isAllowedExternalUrl, isSameHubOrigin, normalizeHubUrl } from './url-utils.js';

const DEFAULT_HUB_URL = 'http://127.0.0.1:3100';
const SMOKE_TIMEOUT_MS = 4_000;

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

  let hubUrl =
    configuredHubUrl ??
    resolveInitialHubUrl(workerClient.getIdentity().hubUrl, undefined) ??
    DEFAULT_HUB_URL;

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

  function showRecoveryPage(unreachableUrl?: string, errorDescription?: string): void {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    const dataUrl = buildRecoveryPageDataUrl({
      currentHubUrl: hubUrl,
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
            app.on('second-instance', () => {
    openOrFocusWindow();
  });

  openOrFocusWindow();
            showRecoveryPage();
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
      workerClient.setHubUrl(hubUrl);
      await writeDesktopConfig(configPath, { hubUrl });
    }
    const result = await workerClient.pair({
      hubUrl,
      code: input.code.trim(),
      rootPath: input.rootPath ?? os.homedir(),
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
    workerClient.setHubUrl(hubUrl);
    await writeDesktopConfig(configPath, { hubUrl });
    const id = workerClient.getIdentity();
    if (id.workerId && id.hubPublicKeyPem) {
      void workerClient.connect().catch(() => undefined);
    }
    refreshTrayMenu();
    if (mainWindow && !mainWindow.isDestroyed()) {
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
  }
}

main().catch((err) => {
  console.error('[cake-desktop] Failed to start:', err);
  process.exit(1);
});
