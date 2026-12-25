import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type {
  NocaActionRequest,
  NocaActionResult,
  NocaObservation,
  NocaObservationNode,
} from '@cake/shared';
import type { ActivityLog, WorkerLocalActivityEntry } from './activity-log.js';
import type { NocaObserveResponse } from './noca-browser.js';
import type { WorkerPolicyFile } from './policy.js';

interface UiaPendingCommand {
  resolve: (value: UiaHelperResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface UiaHelperResponse {
  ok: boolean;
  title?: string;
  nodes?: NocaObservationNode[];
  detail?: string;
  error?: string;
}

const PERSISTENT_UIA_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
$root = [System.Windows.Automation.AutomationElement]::RootElement
$winCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window
)
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    if ($req.cmd -eq 'observe') {
      $nodes = New-Object System.Collections.Generic.List[object]
      $focusedTitle = ''
      try {
        $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
        if ($null -ne $focused) { $focusedTitle = [string]$focused.Current.Name }
      } catch {}
      $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
      $idx = 0
      foreach ($w in $windows) {
        if ($idx -ge 60) { break }
        $name = [string]$w.Current.Name
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        $rect = $w.Current.BoundingRectangle
        $bounds = $null
        if (-not $rect.IsEmpty -and -not [double]::IsInfinity($rect.Width)) {
          $bounds = @{ x = [int]$rect.X; y = [int]$rect.Y; width = [int]$rect.Width; height = [int]$rect.Height }
        }
        $nodes.Add(@{ index = $idx; role = 'window'; name = $name; bounds = $bounds })
        $idx++
      }
      $out = @{ ok = $true; title = $focusedTitle; nodes = $nodes } | ConvertTo-Json -Compress -Depth 6
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'focus' -or $req.cmd -eq 'click') {
      $targetName = [string]$req.name
      $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
      $matched = $null
      foreach ($w in $windows) {
        if ([string]$w.Current.Name -eq $targetName) { $matched = $w; break }
      }
      if ($null -eq $matched) {
        $out = @{ ok = $false; error = "Window not found: $targetName" } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($out)
        [Console]::Out.Flush()
        continue
      }
      $matched.SetFocus()
      $out = @{ ok = $true; detail = "Focused $targetName" } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'type') {
      [System.Windows.Forms.SendKeys]::SendWait([string]$req.text)
      $out = @{ ok = $true; detail = 'Typed text' } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'key') {
      [System.Windows.Forms.SendKeys]::SendWait([string]$req.key)
      $out = @{ ok = $true; detail = 'Sent key' } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } else {
      $out = @{ ok = $false; error = "Unknown command: $($req.cmd)" } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    }
  } catch {
    $out = @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
  }
}
`;

function computeDesktopStateId(
  generation: number,
  title: string,
  nodes: readonly NocaObservationNode[],
): string {
  const digest = createHash('sha256')
    .update(JSON.stringify({ title, nodes }))
    .digest('hex')
    .slice(0, 12);
  return `dt-${generation}-${digest}`;
}

/**
 * NVIDIA NOCA-aligned Desktop UIA controller with a persistent warm Windows PowerShell
 * UIAutomation process and monotonic `state_id` validation.
 * Strictly gated by `policy.allowDesktop` (default `false`).
 */
export class NocaDesktopController {
  private readonly getPolicy: () => WorkerPolicyFile;
  private readonly activityLog: ActivityLog;
  private readonly onActivity: ((entry: WorkerLocalActivityEntry) => void) | undefined;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private readonly queue: UiaPendingCommand[] = [];
  private generation = 0;
  private currentStateId: string | null = null;
  private lastNodes: NocaObservationNode[] = [];

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    onActivity?: (entry: WorkerLocalActivityEntry) => void,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.onActivity = onActivity;
  }

  get stateId(): string | null {
    return this.currentStateId;
  }

  async observe(): Promise<NocaObserveResponse> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowDesktop) {
      const error = 'Desktop UIA automation is disabled by worker policy (allowDesktop: false)';
      this.recordActivity('policy', 'desktop observe', error, 0, false);
      return { ok: false, code: 'POLICY_DENIED', error };
    }

    if (process.platform !== 'win32') {
      const error = `Desktop UIA controller is only supported on Windows (current: ${process.platform})`;
      this.recordActivity('desktop', 'observe', error, Date.now() - start, false);
      return { ok: false, code: 'CONTROLLER_ERROR', error };
    }

    try {
      const res = await this.sendCommand({ cmd: 'observe' });
      if (!res.ok) {
        const error = res.error ?? 'UIA observe failed';
        this.recordActivity('desktop', 'observe', error, Date.now() - start, false);
        return { ok: false, code: 'CONTROLLER_ERROR', error };
      }

      const nodes = Array.isArray(res.nodes) ? res.nodes : [];
      const title = res.title ?? '';
      this.generation += 1;
      const stateId = computeDesktopStateId(this.generation, title, nodes);
      this.currentStateId = stateId;
      this.lastNodes = nodes;

      const observation: NocaObservation = {
        lane: 'desktop',
        stateId,
        title,
        capturedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
        nodes,
      };
      this.recordActivity(
        'desktop',
        'observe',
        `stateId=${stateId} (${nodes.length} windows)`,
        observation.durationMs,
        true,
      );
      return { ok: true, observation };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.recordActivity('desktop', 'observe', error, Date.now() - start, false);
      return { ok: false, code: 'CONTROLLER_ERROR', error };
    }
  }

  async executeAction(req: NocaActionRequest): Promise<NocaActionResult> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowDesktop) {
      const detail = 'Desktop UIA automation is disabled by worker policy (allowDesktop: false)';
      this.recordActivity('policy', `desktop ${req.action}`, detail, 0, false, req.opId);
      return {
        ok: false,
        code: 'POLICY_DENIED',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs: Date.now() - start,
      };
    }

    if (process.platform !== 'win32') {
      return {
        ok: false,
        code: 'CONTROLLER_ERROR',
        stateId: this.currentStateId ?? '',
        detail: `Desktop UIA controller is only supported on Windows (current: ${process.platform})`,
        durationMs: Date.now() - start,
      };
    }

    if (req.action === 'observe') {
      const obs = await this.observe();
      if (!obs.ok) {
        return {
          ok: false,
          code: obs.code,
          stateId: this.currentStateId ?? '',
          detail: obs.error,
          durationMs: Date.now() - start,
        };
      }
      return {
        ok: true,
        code: 'OK',
        stateId: obs.observation.stateId,
        detail: `Observed ${obs.observation.nodes.length} windows`,
        durationMs: Date.now() - start,
        observation: obs.observation,
      };
    }

    // Validate monotonic stateId BEFORE touching UIA
    if (!this.currentStateId || req.stateId !== this.currentStateId) {
      const detail = `Stale stateId: expected ${this.currentStateId ?? '<none>'}, got ${req.stateId}`;
      this.recordActivity('desktop', req.action, detail, Date.now() - start, false, req.opId);
      return {
        ok: false,
        code: 'STALE_STATE',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs: Date.now() - start,
      };
    }

    try {
      const cmdPayload: Record<string, unknown> = { cmd: req.action };
      if (req.action === 'focus' || req.action === 'click') {
        const node =
          typeof req.targetIndex === 'number'
            ? this.lastNodes.find((n) => n.index === req.targetIndex)
            : undefined;
        const name = node?.name ?? req.selector ?? '';
        if (!name) {
          throw new Error(`${req.action} requires targetIndex or selector`);
        }
        cmdPayload.name = name;
      } else if (req.action === 'type') {
        cmdPayload.text = req.text ?? '';
      } else if (req.action === 'key') {
        cmdPayload.key = req.key ?? '{ENTER}';
      } else {
        throw new Error(`Unsupported desktop action: ${req.action}`);
      }

      const res = await this.sendCommand(cmdPayload);
      if (!res.ok) {
        const detail = res.error ?? 'Desktop action failed';
        this.recordActivity('desktop', req.action, detail, Date.now() - start, false, req.opId);
        return {
          ok: false,
          code: 'CONTROLLER_ERROR',
          stateId: this.currentStateId,
          detail,
          durationMs: Date.now() - start,
        };
      }

      const obs = await this.observe();
      const durationMs = Date.now() - start;
      if (!obs.ok) {
        return {
          ok: true,
          code: 'OK',
          stateId: this.currentStateId,
          detail: res.detail ?? `${req.action} completed`,
          durationMs,
        };
      }
      return {
        ok: true,
        code: 'OK',
        stateId: obs.observation.stateId,
        detail: res.detail ?? `${req.action} completed`,
        durationMs,
        observation: obs.observation,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.recordActivity('desktop', req.action, detail, Date.now() - start, false, req.opId);
      return {
        ok: false,
        code: 'CONTROLLER_ERROR',
        stateId: this.currentStateId ?? '',
        detail,
        durationMs: Date.now() - start,
      };
    }
  }

  /**
   * Immediately terminates the persistent UIA helper process.
   */
  stop(): number {
    let killed = 0;
    while (this.queue.length > 0) {
      const item = this.queue.shift();
      if (item) {
        clearTimeout(item.timer);
        item.reject(new Error('Desktop controller stopped'));
      }
    }
    if (this.proc) {
      killed = 1;
      try {
        this.proc.stdin.end();
      } catch {
        // Ignore
      }
      try {
        this.proc.kill();
      } catch {
        // Ignore
      }
      this.proc = null;
    }
    this.readyPromise = null;
    this.stdoutBuf = '';
    this.currentStateId = null;
    this.lastNodes = [];
    return killed;
  }

  private async ensurePersistentProcess(): Promise<void> {
    if (this.proc && this.readyPromise) {
      return this.readyPromise;
    }
    this.stop();

    const encodedScript = Buffer.from(PERSISTENT_UIA_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.proc = proc;

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let settled = false;
      const readyTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          rejectReady(new Error('Timed out starting persistent Windows UIA helper'));
        }
      }, 15_000);

      proc.stdout.on('data', (chunk: Buffer) => {
        this.stdoutBuf += chunk.toString('utf8');
        let newlineIdx = this.stdoutBuf.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = this.stdoutBuf.slice(0, newlineIdx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(newlineIdx + 1);
          newlineIdx = this.stdoutBuf.indexOf('\n');
          if (!line) {
            continue;
          }

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (!settled && parsed.ready === true) {
            settled = true;
            clearTimeout(readyTimer);
            resolveReady();
            continue;
          }

          const pending = this.queue.shift();
          if (pending) {
            clearTimeout(pending.timer);
            pending.resolve(parsed as unknown as UiaHelperResponse);
          }
        }
      });

      proc.once('error', (err) => {
        clearTimeout(readyTimer);
        if (!settled) {
          settled = true;
          rejectReady(err);
        }
        this.stop();
      });

      proc.once('exit', (code) => {
        clearTimeout(readyTimer);
        if (!settled) {
          settled = true;
          rejectReady(new Error(`Persistent UIA helper exited (${code ?? 'unknown'})`));
        }
        this.proc = null;
        this.readyPromise = null;
      });
    });

    return this.readyPromise;
  }

  private async sendCommand(payload: Record<string, unknown>): Promise<UiaHelperResponse> {
    await this.ensurePersistentProcess();
    if (!this.proc || this.proc.stdin.destroyed) {
      throw new Error('Persistent UIA process is not available');
    }

    return new Promise<UiaHelperResponse>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        const idx = this.queue.findIndex((item) => item.timer === timer);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
        }
        rejectPromise(new Error('Persistent UIA command timed out'));
      }, 10_000);

      this.queue.push({ resolve: resolvePromise, reject: rejectPromise, timer });
      this.proc?.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  private recordActivity(
    kind: 'desktop' | 'policy',
    details: string,
    result: string,
    durationMs: number,
    allowed: boolean,
    opId?: string,
  ): void {
    const input: Parameters<ActivityLog['append']>[0] = {
      agent: 'noca-desktop',
      kind,
      details,
      result,
      durationMs,
      allowed,
    };
    if (opId !== undefined) {
      input.opId = opId;
    }
    const entry = this.activityLog.append(input);
    this.onActivity?.(entry);
  }
}
