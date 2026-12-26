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
  releaseUrl: string | null;
  assetName: string | null;
  downloadUrl: string | null;
  sha256Url: string | null;
  releaseNotes: string | null;
}

export interface InstallDesktopUpdateResult {
  ok: boolean;
  error?: string;
}

export interface InstallCliWorkerResult {
  ok: boolean;
  binDir?: string;
  error?: string;
}

export interface CakeDesktopBridge {
  getDesktopStatus(): Promise<DesktopStatus>;
  pairLocalWorker(input: PairLocalWorkerInput): Promise<PairLocalWorkerResult>;
  pickFolder(): Promise<string | null>;
  pauseAll(paused?: boolean): Promise<PauseAllResult>;
  setHubUrl(hubUrl: string): Promise<{ hubUrl: string }>;
  openExternal(url: string): Promise<void>;
  checkForUpdates(): Promise<DesktopUpdateInfo>;
  installUpdate(): Promise<InstallDesktopUpdateResult>;
  installCliWorker(): Promise<InstallCliWorkerResult>;
}
