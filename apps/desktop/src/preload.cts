import electron = require('electron');
import type {
  CakeDesktopBridge,
  DesktopStatus,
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
  pauseAll: (paused?: boolean) =>
    ipcRenderer.invoke('cake:pause-all', paused) as Promise<PauseAllResult>,
  setHubUrl: (hubUrl: string) =>
    ipcRenderer.invoke('cake:set-hub-url', hubUrl) as Promise<{ hubUrl: string }>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('cake:open-external', url) as Promise<void>,
};

contextBridge.exposeInMainWorld('cakeDesktop', cakeDesktop);
