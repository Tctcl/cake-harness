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

export interface CakeDesktopBridge {
  getDesktopStatus(): Promise<DesktopStatus>;
  pairLocalWorker(input: PairLocalWorkerInput): Promise<PairLocalWorkerResult>;
  pauseAll(paused?: boolean): Promise<PauseAllResult>;
  setHubUrl(hubUrl: string): Promise<{ hubUrl: string }>;
  openExternal(url: string): Promise<void>;
}

declare global {
  interface Window {
    cakeDesktop?: CakeDesktopBridge;
  }
}
