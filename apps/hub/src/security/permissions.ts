import type { AgentMode, PermissionMode } from '@cake/shared';
import { sha256Hex } from './crypto.js';

export type GrantAxis = 'read' | 'write' | 'execute' | 'spawn';

export type PolicyDecision = 'allow' | 'ask' | 'deny';

export interface CustomToolPolicy {
  readonly denyTools?: readonly string[];
  readonly askTools?: readonly string[];
  readonly rules?: Readonly<Record<string, PolicyDecision>>;
}

export interface EvaluateToolCallInput {
  readonly toolName: string;
  readonly requiredGrant: GrantAxis | null;
  readonly args: unknown;
  readonly agentGrants: readonly GrantAxis[];
  readonly mode: AgentMode;
  readonly permissionMode: PermissionMode;
  readonly isGuest: boolean;
  readonly sessionAllowedTools?: ReadonlySet<string>;
  readonly customPolicy?: CustomToolPolicy;
}

export interface ToolEvaluationResult {
  readonly decision: PolicyDecision;
  readonly reason: string;
  readonly callHash: string;
  readonly autoApprovedByYolo?: true;
}

/**
 * Mode ceilings strictly narrow what an agent may attempt regardless of YOLO/permissions.
 */
export const MODE_CEILINGS: Readonly<Record<AgentMode, readonly GrantAxis[]>> = {
  ask: [],
  plan: ['read'],
  build: ['read', 'write', 'execute'],
};

/**
 * Returns the strict intersection of `agentGrants` and `MODE_CEILINGS[mode]`.
 */
export function effectiveGrants(
  agentGrants: readonly GrantAxis[],
  mode: AgentMode,
): GrantAxis[] {
  const ceiling = new Set<GrantAxis>(MODE_CEILINGS[mode]);
  const seen = new Set<GrantAxis>();
  const result: GrantAxis[] = [];
  for (const grant of agentGrants) {
    if (ceiling.has(grant) && !seen.has(grant)) {
      seen.add(grant);
      result.push(grant);
    }
  }
  return result;
}

function canonicalizeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return 'null';
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) =>
      item === undefined || typeof item === 'function' || typeof item === 'symbol'
        ? 'null'
        : canonicalizeValue(item),
    );
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const entry = record[key];
      if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') {
        continue;
      }
      parts.push(`${JSON.stringify(key)}:${canonicalizeValue(entry)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

/**
 * Deterministic canonical JSON serialization with sorted object keys at all depths.
 */
export function canonicalJson(value: unknown): string {
  return canonicalizeValue(value);
}

/**
 * Computes an exact-call SHA-256 hash invariant to object key ordering.
 */
export function computeCallHash(toolName: string, args: unknown): string {
  return sha256Hex(`${toolName}\n${canonicalJson(args)}`);
}

/**
 * Verifies that an approved record binds identically to the tool name and canonical arguments.
 */
export function verifyApprovalBinding(
  approval: { readonly toolName: string; readonly callHash: string },
  toolName: string,
  args: unknown,
): boolean {
  if (approval.toolName !== toolName) {
    return false;
  }
  return computeCallHash(toolName, args) === approval.callHash;
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 8 || value === null || value === undefined) {
    return;
  }
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out, depth + 1);
    }
  }
}

interface RiskPattern {
  readonly regex: RegExp;
  readonly decision: 'ask' | 'deny';
  readonly reason: string;
}

const DESTRUCTIVE_AND_EGRESS_PATTERNS: readonly RiskPattern[] = [
  {
    regex: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*[rf]\s+\/(\s|$|\*)/i,
    decision: 'deny',
    reason: 'Catastrophic root filesystem deletion blocked by built-in policy',
  },
  {
    regex: /\b(mkfs(\.[a-z0-9]+)?|dd\s+if=.*\bof=\/dev\/)/i,
    decision: 'deny',
    reason: 'Raw block device overwrite blocked by built-in policy',
  },
  {
    regex: /\b(curl|wget)\b[^|\n]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|pwsh|powershell)\b/i,
    decision: 'deny',
    reason: 'Piping remote download directly to shell is blocked by built-in policy',
  },
  {
    regex: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive)\b/i,
    decision: 'ask',
    reason: 'Recursive force delete requires approval',
  },
  {
    regex: /\bRemove-Item\b.*-Recurse.*-Force|\bRemove-Item\b.*-Force.*-Recurse/i,
    decision: 'ask',
    reason: 'Recursive force delete requires approval',
  },
  {
    regex: /\bgit\s+push\b/i,
    decision: 'ask',
    reason: 'Remote git push requires approval',
  },
  {
    regex: /\bgit\s+reset\s+--hard\b/i,
    decision: 'ask',
    reason: 'Destructive git reset --hard requires approval',
  },
  {
    regex: /\bgit\s+clean\s+-[a-zA-Z]*f/i,
    decision: 'ask',
    reason: 'Destructive git clean requires approval',
  },
  {
    regex: /(^|\s|;|&|\|)sudo(\s|$)/i,
    decision: 'ask',
    reason: 'Privilege escalation via sudo requires approval',
  },
  {
    regex: /\bchmod\s+-R\s+777\b/i,
    decision: 'ask',
    reason: 'World-writable recursive chmod requires approval',
  },
];

/**
 * Built-in destructive & egress risk classifier for tool invocations.
 */
export function classifyToolRisk(
  toolName: string,
  args: unknown,
): { readonly decision: PolicyDecision; readonly reason: string } {
  const strings: string[] = [toolName];
  collectStrings(args, strings);
  const combined = strings.join('\n');

  let worstAsk: string | undefined;
  for (const pattern of DESTRUCTIVE_AND_EGRESS_PATTERNS) {
    if (pattern.regex.test(combined)) {
      if (pattern.decision === 'deny') {
        return { decision: 'deny', reason: pattern.reason };
      }
      if (worstAsk === undefined) {
        worstAsk = pattern.reason;
      }
    }
  }

  if (worstAsk !== undefined) {
    return { decision: 'ask', reason: worstAsk };
  }
  return { decision: 'allow', reason: 'Allowed by built-in policy' };
}

/**
 * Unified permission evaluator enforcing:
 * 1. Mode ceilings (Ask / Plan / Build) BEFORE YOLO
 * 2. Explicit deny rules (custom or built-in) BEFORE YOLO
 * 3. Guest untrusted-input isolation (guests can NEVER auto-approve)
 * 4. Session allowlist & YOLO auto-approval for `ask` rules
 */
export function evaluateToolCall(input: EvaluateToolCallInput): ToolEvaluationResult {
  const callHash = computeCallHash(input.toolName, input.args);

  // 1. Mode ceiling & agent grant axis check FIRST (even under YOLO).
  if (input.requiredGrant !== null) {
    const allowed = effectiveGrants(input.agentGrants, input.mode);
    if (!allowed.includes(input.requiredGrant)) {
      return {
        decision: 'deny',
        reason: `Mode '${input.mode}' does not grant '${input.requiredGrant}' for tool '${input.toolName}'`,
        callHash,
      };
    }
  }

  // 2. Custom deny & built-in deny BEFORE YOLO.
  const customRule = input.customPolicy?.rules?.[input.toolName];
  if (customRule === 'deny' || input.customPolicy?.denyTools?.includes(input.toolName)) {
    return {
      decision: 'deny',
      reason: `Tool '${input.toolName}' is denied by policy`,
      callHash,
    };
  }

  const risk = classifyToolRisk(input.toolName, input.args);
  if (risk.decision === 'deny') {
    return {
      decision: 'deny',
      reason: risk.reason,
      callHash,
    };
  }

  // Determine whether policy requires interactive approval ('ask') or allows ('allow').
  let needsAsk = false;
  let askReason = 'Approval required by policy';

  if (risk.decision === 'ask') {
    needsAsk = true;
    askReason = risk.reason;
  } else if (customRule === 'ask' || input.customPolicy?.askTools?.includes(input.toolName)) {
    needsAsk = true;
    askReason = `Tool '${input.toolName}' requires approval by policy`;
  }

  // 3. Guest untrusted-input rule: guests can NEVER auto-approve any side-effecting or gated call.
  if (input.isGuest) {
    return {
      decision: 'ask',
      reason: needsAsk
        ? `${askReason} (guest cannot auto-approve)`
        : 'Guest-triggered tool calls require owner approval',
      callHash,
    };
  }

  // 4. Session allowlist & YOLO auto-approval (only for non-denied, non-guest calls within mode ceiling).
  if (needsAsk) {
    if (input.sessionAllowedTools?.has(input.toolName)) {
      return {
        decision: 'allow',
        reason: `Allowed for session (${askReason})`,
        callHash,
      };
    }
    if (input.permissionMode === 'yolo') {
      return {
        decision: 'allow',
        reason: `Auto-approved by YOLO (${askReason})`,
        callHash,
        autoApprovedByYolo: true,
      };
    }
    return {
      decision: 'ask',
      reason: askReason,
      callHash,
    };
  }

  return {
    decision: 'allow',
    reason: 'Allowed by policy',
    callHash,
  };
}
