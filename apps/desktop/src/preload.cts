import electron = require('electron');
import type {
  CakeDesktopBridge,
  DesktopStatus,
  DesktopUpdateInfo,
  InstallCliWorkerResult,
  InstallDesktopUpdateResult,
  PairLocalWorkerInput,
  PairLocalWorkerResult,
  PauseAllResult,
} from './bridge-types.js';

const { contextBridge, ipcRenderer } = electron;

const cakeDesktop: CakeDesktopBridge = {
  getDesktopStatus: () =>
    ipcRenderer.invoke('cake:get-desktop-status') as Promise<DesktopStatus>,
  pairLocalWorker: (input: PairLocalWorkerInput) =>
    ipcRenderer.invoke('cake:pair-local-worker', input) as Promise<PairLocalWorkerResult>,
  pickFolder: () =>
    ipcRenderer.invoke('cake:pick-folder') as Promise<string | null>,
  pauseAll: (paused?: boolean) =>
    ipcRenderer.invoke('cake:pause-all', paused) as Promise<PauseAllResult>,
  setHubUrl: (hubUrl: string) =>
    ipcRenderer.invoke('cake:set-hub-url', hubUrl) as Promise<{ hubUrl: string }>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('cake:open-external', url) as Promise<void>,
  checkForUpdates: () =>
    ipcRenderer.invoke('cake:check-for-updates') as Promise<DesktopUpdateInfo>,
  installUpdate: () =>
    ipcRenderer.invoke('cake:install-update') as Promise<InstallDesktopUpdateResult>,
  installCliWorker: () =>
    ipcRenderer.invoke('cake:install-cli-worker') as Promise<InstallCliWorkerResult>,
};

contextBridge.exposeInMainWorld('cakeDesktop', cakeDesktop);
