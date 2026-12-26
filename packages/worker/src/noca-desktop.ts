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

export interface DesktopObservationNode extends NocaObservationNode {
  automationId?: string;
  focused?: boolean;
}

export interface DesktopObservation extends NocaObservation {
  nodes: DesktopObservationNode[];
}

export type DesktopObserveResponse =
  | { ok: true; observation: DesktopObservation }
  | { ok: false; code: 'POLICY_DENIED' | 'CONTROLLER_ERROR'; error: string };

export interface UiaHelperResponse {
  ok: boolean;
  title?: string;
  nodes?: DesktopObservationNode[];
  detail?: string;
  error?: string;
}

export interface NocaDesktopControllerOptions {
  platform?: NodeJS.Platform;
  sendCommand?: (payload: Record<string, unknown>) => Promise<UiaHelperResponse>;
}

interface UiaPendingCommand {
  resolve: (value: UiaHelperResponse) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Escapes Windows Forms `SendKeys` metacharacters (`+`, `^`, `%`, `~`, `(`, `)`, `{`, `}`, `[`, `]`)
 * in a single pass so literal text can be typed safely without triggering modifier chords or key groups.
 */
export function escapeSendKeysText(text: string): string {
  return text.replace(/[+^%~(){}[\]]/g, (ch) => `{${ch}}`);
}

export const PERSISTENT_UIA_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CakeWin32 {
  [DllImport("user32.dll")]
  public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")]
  public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
}
"@

$root = [System.Windows.Automation.AutomationElement]::RootElement
$winCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Window
)
$interactiveTypes = [System.Windows.Automation.Condition[]]@(
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::MenuItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ListItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Hyperlink)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::CheckBox)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::ComboBox))
)
$interactiveCond = New-Object System.Windows.Automation.OrCondition -ArgumentList (, $interactiveTypes)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Get-ForegroundWindowElement {
  try {
    $fgHwnd = [CakeWin32]::GetForegroundWindow()
    if ($fgHwnd -ne [IntPtr]::Zero) {
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($fgHwnd)
      if ($null -ne $el) { return $el }
    }
  } catch {}
  try {
    $cur = [System.Windows.Automation.AutomationElement]::FocusedElement
    while ($null -ne $cur) {
      $parent = $walker.GetParent($cur)
      if ($null -eq $parent -or [System.Windows.Automation.AutomationElement]::Equals($parent, $root)) {
        return $cur
      }
      $cur = $parent
    }
  } catch {}
  return $null
}

function Convert-RectToBounds($rect) {
  if ($null -eq $rect -or $rect.IsEmpty -or [double]::IsInfinity($rect.Width) -or [double]::IsNaN($rect.Width)) {
    return $null
  }
  if ($rect.Width -le 0 -or $rect.Height -le 0) {
    return $null
  }
  return @{
    x = [int]$rect.X
    y = [int]$rect.Y
    width = [int]$rect.Width
    height = [int]$rect.Height
  }
}

function Find-MatchingElement($elements, [string]$automationId, [string]$name, [string]$selector) {
  if ($null -eq $elements) { return $null }
  $wantedAutoId = if (-not [string]::IsNullOrWhiteSpace($automationId)) { $automationId } else { $selector }
  $wantedName = if (-not [string]::IsNullOrWhiteSpace($name)) { $name } else { $selector }
  if (-not [string]::IsNullOrWhiteSpace($wantedAutoId)) {
    foreach ($el in $elements) {
      try {
        if ([string]$el.Current.AutomationId -eq $wantedAutoId) { return $el }
      } catch {}
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($wantedName)) {
    foreach ($el in $elements) {
      try {
        if ([string]$el.Current.Name -eq $wantedName) { return $el }
      } catch {}
    }
  }
  return $null
}

function Find-UiaTarget([string]$scope, [string]$automationId, [string]$name, [string]$selector) {
  $fgWin = Get-ForegroundWindowElement
  $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
  if ($scope -eq 'focus') {
    $m = Find-MatchingElement $windows $automationId $name $selector
    if ($null -ne $m) { return $m }
    if ($null -ne $fgWin) {
      $desc = $fgWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      $m = Find-MatchingElement $desc $automationId $name $selector
      if ($null -ne $m) { return $m }
    }
    return $null
  }
  if ($null -ne $fgWin) {
    $desc = $fgWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $m = Find-MatchingElement $desc $automationId $name $selector
    if ($null -ne $m) { return $m }
  }
  return (Find-MatchingElement $windows $automationId $name $selector)
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    if ($req.cmd -eq 'observe') {
      $nodes = New-Object System.Collections.Generic.List[object]
      $fgWin = Get-ForegroundWindowElement
      $focusedTitle = ''
      if ($null -ne $fgWin) {
        try { $focusedTitle = [string]$fgWin.Current.Name } catch {}
      }
      if ([string]::IsNullOrWhiteSpace($focusedTitle)) {
        try {
          $focusedEl = [System.Windows.Automation.AutomationElement]::FocusedElement
          if ($null -ne $focusedEl) { $focusedTitle = [string]$focusedEl.Current.Name }
        } catch {}
      }

      $windows = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $winCond)
      $idx = 0
      $winCount = 0
      foreach ($w in $windows) {
        if ($winCount -ge 15) { break }
        try {
          if ($w.Current.IsOffscreen) { continue }
          $name = [string]$w.Current.Name
          if ([string]::IsNullOrWhiteSpace($name)) { continue }
          $bounds = Convert-RectToBounds $w.Current.BoundingRectangle
          $autoId = [string]$w.Current.AutomationId
          $hasFocus = [bool]$w.Current.HasKeyboardFocus
          $node = @{
            index = $idx
            role = 'window'
            name = $name
            automationId = $autoId
            bounds = $bounds
            focused = $hasFocus
          }
          if (-not [string]::IsNullOrWhiteSpace($autoId)) {
            $node.selector = $autoId
          } else {
            $node.selector = $name
          }
          $nodes.Add($node)
          $idx++
          $winCount++
        } catch {}
      }

      if ($null -ne $fgWin) {
        $descendants = $fgWin.FindAll([System.Windows.Automation.TreeScope]::Descendants, $interactiveCond)
        $descCount = 0
        foreach ($el in $descendants) {
          if ($descCount -ge 60) { break }
          try {
            if ($el.Current.IsOffscreen) { continue }
            $bounds = Convert-RectToBounds $el.Current.BoundingRectangle
            if ($null -eq $bounds) { continue }
            $role = ([string]$el.Current.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
            $name = [string]$el.Current.Name
            $autoId = [string]$el.Current.AutomationId
            $hasFocus = [bool]$el.Current.HasKeyboardFocus
            $node = @{
              index = $idx
              role = $role
              name = $name
              automationId = $autoId
              bounds = $bounds
              focused = $hasFocus
            }
            if (-not [string]::IsNullOrWhiteSpace($autoId)) {
              $node.selector = $autoId
            } elseif (-not [string]::IsNullOrWhiteSpace($name)) {
              $node.selector = $name
            }
            $nodes.Add($node)
            $idx++
            $descCount++
          } catch {}
        }
      }

      $out = @{ ok = $true; title = $focusedTitle; nodes = $nodes } | ConvertTo-Json -Compress -Depth 6
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'focus') {
      $automationId = [string]$req.automationId
      $name = [string]$req.name
      $selector = [string]$req.selector
      $matched = Find-UiaTarget 'focus' $automationId $name $selector
      if ($null -eq $matched) {
        $label = if (-not [string]::IsNullOrWhiteSpace($name)) { $name } elseif (-not [string]::IsNullOrWhiteSpace($automationId)) { $automationId } else { $selector }
        $out = @{ ok = $false; error = "Target not found: $label" } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($out)
        [Console]::Out.Flush()
        continue
      }
      $matched.SetFocus()
      $label = [string]$matched.Current.Name
      if ([string]::IsNullOrWhiteSpace($label)) { $label = [string]$matched.Current.AutomationId }
      $out = @{ ok = $true; detail = "Focused $label" } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'click') {
      $automationId = [string]$req.automationId
      $name = [string]$req.name
      $selector = [string]$req.selector
      $matched = Find-UiaTarget 'click' $automationId $name $selector
      if ($null -eq $matched) {
        $label = if (-not [string]::IsNullOrWhiteSpace($name)) { $name } elseif (-not [string]::IsNullOrWhiteSpace($automationId)) { $automationId } else { $selector }
        $out = @{ ok = $false; error = "Target not found: $label" } | ConvertTo-Json -Compress
        [Console]::Out.WriteLine($out)
        [Console]::Out.Flush()
        continue
      }
      $label = [string]$matched.Current.Name
      if ([string]::IsNullOrWhiteSpace($label)) { $label = [string]$matched.Current.AutomationId }
      $patternObj = $null
      $detail = ''
      if ($matched.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$patternObj)) {
        ([System.Windows.Automation.InvokePattern]$patternObj).Invoke()
        $detail = "Invoked $label"
      } elseif ($matched.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$patternObj)) {
        ([System.Windows.Automation.SelectionItemPattern]$patternObj).Select()
        $detail = "Selected $label"
      } elseif ($matched.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$patternObj)) {
        ([System.Windows.Automation.TogglePattern]$patternObj).Toggle()
        $detail = "Toggled $label"
      } else {
        $rect = $matched.Current.BoundingRectangle
        if ($rect.IsEmpty -or [double]::IsInfinity($rect.Width) -or $rect.Width -le 0 -or $rect.Height -le 0) {
          throw "Target element has no clickable bounds: $label"
        }
        $cx = [int]($rect.X + ($rect.Width / 2))
        $cy = [int]($rect.Y + ($rect.Height / 2))
        [void][CakeWin32]::SetCursorPos($cx, $cy)
        [CakeWin32]::mouse_event([CakeWin32]::MOUSEEVENTF_LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 30
        [CakeWin32]::mouse_event([CakeWin32]::MOUSEEVENTF_LEFTUP, 0, 0, 0, [UIntPtr]::Zero)
        $detail = "Clicked $label at ($cx,$cy)"
      }
      $out = @{ ok = $true; detail = $detail } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine($out)
      [Console]::Out.Flush()
    } elseif ($req.cmd -eq 'type') {
      $automationId = [string]$req.automationId
      $name = [string]$req.name
      $selector = [string]$req.selector
      $hasExplicitTarget = (-not [string]::IsNullOrWhiteSpace($automationId)) -or (-not [string]::IsNullOrWhiteSpace($name)) -or (-not [string]::IsNullOrWhiteSpace($selector))
      $target = $null
      if ($hasExplicitTarget) {
        $target = Find-UiaTarget 'click' $automationId $name $selector
        if ($null -eq $target) {
          $label = if (-not [string]::IsNullOrWhiteSpace($name)) { $name } elseif (-not [string]::IsNullOrWhiteSpace($automationId)) { $automationId } else { $selector }
          $out = @{ ok = $false; error = "Target not found: $label" } | ConvertTo-Json -Compress
          [Console]::Out.WriteLine($out)
          [Console]::Out.Flush()
          continue
        }
      } else {
        try { $target = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
      }

      $usedValuePattern = $false
      if ($null -ne $target) {
        $valObj = $null
        if ($target.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$valObj)) {
          $vp = [System.Windows.Automation.ValuePattern]$valObj
          if (-not $vp.Current.IsReadOnly) {
            $vp.SetValue([string]$req.text)
            $usedValuePattern = $true
          }
        }
      }

      if ($usedValuePattern) {
        $out = @{ ok = $true; detail = 'Set value via ValuePattern' } | ConvertTo-Json -Compress
      } else {
        if ($hasExplicitTarget -and $null -ne $target) {
          try { $target.SetFocus() } catch {}
        }
        $sendText = if ($null -ne $req.escapedText) { [string]$req.escapedText } else { [string]$req.text }
        if (-not [string]::IsNullOrEmpty($sendText)) {
          [System.Windows.Forms.SendKeys]::SendWait($sendText)
        }
        $out = @{ ok = $true; detail = 'Typed text via SendKeys' } | ConvertTo-Json -Compress
      }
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
  private readonly options: NocaDesktopControllerOptions | undefined;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private readonly queue: UiaPendingCommand[] = [];
  private generation = 0;
  private currentStateId: string | null = null;
  private lastNodes: DesktopObservationNode[] = [];

  constructor(
    getPolicy: () => WorkerPolicyFile,
    activityLog: ActivityLog,
    onActivity?: (entry: WorkerLocalActivityEntry) => void,
    options?: NocaDesktopControllerOptions,
  ) {
    this.getPolicy = getPolicy;
    this.activityLog = activityLog;
    this.onActivity = onActivity;
    this.options = options;
  }

  get stateId(): string | null {
    return this.currentStateId;
  }

  private get platform(): NodeJS.Platform {
    return this.options?.platform ?? process.platform;
  }

  async observe(): Promise<NocaObserveResponse> {
    const start = Date.now();
    const policy = this.getPolicy();
    if (!policy.allowDesktop) {
      const error = 'Desktop UIA automation is disabled by worker policy (allowDesktop: false)';
      this.recordActivity('policy', 'desktop observe', error, 0, false);
      return { ok: false, code: 'POLICY_DENIED', error };
    }

    if (this.platform !== 'win32') {
      const error = `Desktop UIA controller is only supported on Windows (current: ${this.platform})`;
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

      const observation: DesktopObservation = {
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
        `stateId=${stateId} (${nodes.length} nodes)`,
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

    if (this.platform !== 'win32') {
      return {
        ok: false,
        code: 'CONTROLLER_ERROR',
        stateId: this.currentStateId ?? '',
        detail: `Desktop UIA controller is only supported on Windows (current: ${this.platform})`,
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
        detail: `Observed ${obs.observation.nodes.length} nodes`,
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
        const target = this.resolveTarget(req, true);
        cmdPayload.automationId = target.automationId;
        cmdPayload.name = target.name;
        cmdPayload.selector = target.selector;
      } else if (req.action === 'type') {
        const target = this.resolveTarget(req, false);
        const rawText = req.text ?? '';
        cmdPayload.automationId = target.automationId;
        cmdPayload.name = target.name;
        cmdPayload.selector = target.selector;
        cmdPayload.text = rawText;
        cmdPayload.escapedText = escapeSendKeysText(rawText);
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

  private resolveTarget(
    req: NocaActionRequest,
    required: boolean,
  ): { automationId: string; name: string; selector: string } {
    let node: DesktopObservationNode | undefined;
    if (typeof req.targetIndex === 'number') {
      node = this.lastNodes.find((n) => n.index === req.targetIndex);
      if (!node) {
        throw new Error(`No node found at targetIndex ${req.targetIndex}`);
      }
    }
    const automationId = node?.automationId ?? '';
    const name = node?.name ?? req.selector ?? '';
    const selector = req.selector ?? node?.selector ?? '';
    if (required && !automationId && !name && !selector) {
      throw new Error(`${req.action} requires targetIndex or selector`);
    }
    return { automationId, name, selector };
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
    if (this.options?.sendCommand) {
      return this.options.sendCommand(payload);
    }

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
