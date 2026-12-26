export interface DesktopStatus {
  hubUrl: string;
  workerId: string | null;
  workerFingerprint: string;
  hubFingerprint: string | null;
  paired: boolean;
  connected: boolean;
  pausedAll: boolean;
  stateDir: string;
}

export interface PairLocalWorkerInput {
  code: string;
  hubUrl?: string;
  rootPath?: string;
  workerName?: string;
}

export interface PairLocalWorkerResult {
  workerId: string;
  workerFingerprint: string;
  hubFingerprint: string;
}

export interface PauseAllResult {
  pausedAll: boolean;
  killedCount: number;
  hubSynced: boolean;
}

export interface DesktopUpdateInfo {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl?: string;
  assetName?: string;
  downloadUrl?: string;
  sha256Url?: string;
  releaseNotes?: string;
}

export interface CakeDesktopBridge {
  getDesktopStatus(): Promise<DesktopStatus>;
  pairLocalWorker(input: PairLocalWorkerInput): Promise<PairLocalWorkerResult>;
  pauseAll(paused?: boolean): Promise<PauseAllResult>;
  setHubUrl(hubUrl: string): Promise<{ hubUrl: string }>;
  openExternal(url: string): Promise<void>;
  pickFolder?: (() => Promise<string | null>) | undefined;
  checkForUpdates?: (() => Promise<DesktopUpdateInfo>) | undefined;
  installUpdate?: (() => Promise<{ ok: boolean; error?: string }>) | undefined;
  installCliWorker?: (() => Promise<{ ok: boolean; binDir?: string; error?: string }>) | undefined;
}

export type DesktopBridge = CakeDesktopBridge;

declare global {
  interface Window {
    cakeDesktop?: CakeDesktopBridge;
  }
}
