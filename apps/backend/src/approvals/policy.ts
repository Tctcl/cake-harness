import { z } from 'zod'

/** What one tool call may do, once its grant allowed the tool at all. */
export const APPROVAL_DECISIONS = ['allow', 'ask', 'deny'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

/**
 * One dangerous shape a shell command can have. `pattern` is a regular expression source, matched case-insensitively
 * against the command; the rules are tried in order and the first match decides.
 */
export interface CommandRule {
  /** Stable name, so a workspace layer can replace a built-in rule instead of being shadowed by it. */
  readonly id: string
  /** Why the rule matched, as the approval card and the model's refusal read it. */
  readonly label: string
  readonly pattern: string
  readonly decision: ApprovalDecision
}

/**
 * A policy as a person sets it: a layer, not a whole. A tool with no entry inherits, `outsideWorkspace: undefined`
 * inherits, and an empty command list adds nothing to the layers under it.
 */
export interface ApprovalPolicyLayer {
  readonly tools: Readonly<Record<string, ApprovalDecision>>
  readonly commands: readonly CommandRule[]
  readonly outsideWorkspace: ApprovalDecision | undefined
}

/** A policy with every layer resolved: what the gate evaluates. */
export interface ApprovalPolicy {
  readonly tools: Readonly<Record<string, ApprovalDecision>>
  readonly commands: readonly CommandRule[]
  readonly outsideWorkspace: ApprovalDecision
}

export const EMPTY_APPROVAL_POLICY: ApprovalPolicyLayer = {
  tools: {},
  commands: [],
  outsideWorkspace: undefined,
}

/**
 * The list an install starts with. Everything a grant allowed stays allowed — the patterns here are the shapes that
 * destroy work or leave the machine, so they ask first. Recursive `rm` also catches `rm -rf /`; `rm` of one named file
 * does not ask.
 */
export const DEFAULT_COMMAND_RULES: readonly CommandRule[] = [
  {
    id: 'recursive-delete',
    label: 'deletes a tree recursively',
    pattern: String.raw`\brm\s+(?:-\S+\s+)*-\S*[rR]`,
    decision: 'ask',
  },
  {
    id: 'git-push',
    label: 'pushes to a remote',
    pattern: String.raw`\bgit\s+push\b`,
    decision: 'ask',
  },
  {
    id: 'download-to-shell',
    label: 'pipes a download into a shell',
    pattern: String.raw`\b(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:ba|z|k|da)?sh\b`,
    decision: 'ask',
  },
  {
    id: 'sudo',
    label: 'runs as root',
    pattern: String.raw`\bsudo\b`,
    decision: 'ask',
  },
  {
    id: 'discard-changes',
    label: 'discards uncommitted work',
    pattern: String.raw`\bgit\s+reset\b[^|;&]*--hard\b`,
    decision: 'ask',
  },
]

/** The policy a conversation runs under when neither its agent nor its workspace says otherwise. */
export const DEFAULT_APPROVAL_POLICY: ApprovalPolicy = {
  // `trigger_create` asks by default: a trigger keeps firing after the run that made it has ended, so it is not the same
  // kind of act as writing a file. A policy can quiet it, exactly as it can make any other tool always ask.
  tools: { trigger_create: 'ask' },
  commands: DEFAULT_COMMAND_RULES,
  outsideWorkspace: 'ask',
}

/** The tools whose arguments name a file: the ones the workspace-boundary rule applies to. */
const FILE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit'])

const decision = z.enum(APPROVAL_DECISIONS)

const commandRuleSchema = z.object({
  id: z.string().min(1).max(60),
  label: z.string().min(1).max(200),
  pattern: z.string().min(1).max(400),
  decision,
})

/**
 * The wire and storage shape of one layer. Parsing refuses rather than guesses: a policy a person cannot read is not
 * silently turned into a weaker one, and the column only ever holds what this schema accepted.
 */
const approvalPolicySchema = z
  .object({
    tools: z.record(z.string().min(1).max(120), decision).default({}),
    commands: z.array(commandRuleSchema).max(40).default([]),
    outsideWorkspace: decision.optional(),
  })
  // A key this version does not know is a policy its author did not get: refusing beats storing half of it.
  .strict()

const parsePolicy = (value: unknown): ApprovalPolicyLayer | undefined => {
  const parsed = approvalPolicySchema.safeParse(value)
  if (!parsed.success) return undefined

  return {
    tools: parsed.data.tools,
    commands: parsed.data.commands.map((rule) => ({ ...rule })),
    outsideWorkspace: parsed.data.outsideWorkspace,
  }
}

/**
 * A stored policy, or the empty layer when the column holds something this version cannot read. An unreadable policy is
 * reported by the API that validated the write, so arriving here with one means an older or newer row: falling back to
 * the built-in defaults is the only safe answer, because the columns are shared by every version of the process.
 */
export const approvalPolicyOf = (value: unknown): ApprovalPolicyLayer => {
  if (value === null || value === undefined) return EMPTY_APPROVAL_POLICY

  return parsePolicy(value) ?? EMPTY_APPROVAL_POLICY
}

/** The same for a write coming over HTTP: refuses with the reason instead of falling back. */
export const parseApprovalPolicy = (value: unknown): ApprovalPolicyLayer => {
  const parsed = parsePolicy(value)
  if (parsed === undefined) throw new Error('the approval policy is not a policy this version understands')

  return parsed
}

/**
 * Lay one policy over another: the overlay wins per tool, its command rules are tried first and replace a base rule
 * with the same id, and a setting it leaves unset stays as the base had it. Layers apply defaults → agent → workspace,
 * so a workspace is the wider scope that overrides the agents inside it.
 */
export const layerPolicies = (
  base: ApprovalPolicy,
  overlay: ApprovalPolicyLayer | undefined,
): ApprovalPolicy => {
  if (overlay === undefined) return base
  const replaced = new Set(overlay.commands.map((rule) => rule.id))

  return {
    tools: { ...base.tools, ...overlay.tools },
    commands: [...overlay.commands, ...base.commands.filter((rule) => !replaced.has(rule.id))],
    outsideWorkspace: overlay.outsideWorkspace ?? base.outsideWorkspace,
  }
}

/** Every layer that decides one conversation, folded into the policy the gate evaluates. */
export const resolvePolicy = (layers: {
  readonly agent: ApprovalPolicyLayer | undefined
  readonly workspace: ApprovalPolicyLayer | undefined
}): ApprovalPolicy =>
  layerPolicies(layerPolicies(DEFAULT_APPROVAL_POLICY, layers.agent), layers.workspace)

export interface ApprovalCall {
  readonly tool: string
  /** The arguments the harness validated, as the tool would receive them. */
  readonly arguments: unknown
  /** Where the tools work, from the run's environment; `undefined` outside a workspace container. */
  readonly workspacePath: string | undefined
}

export interface ApprovalVerdict {
  readonly decision: ApprovalDecision
  /** Why this verdict stands: the rule that matched, or the setting that names the tool. Never empty. */
  readonly reason: string
}

/** A long command is cut before it meets a pattern, so a pathological line cannot spend the gate's time. */
const COMMAND_LIMIT = 4000

/** A JSON object, as opposed to an array or a scalar: the shape every argument and signal value is read through. */
export const isJsonRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fieldOf = (value: unknown, key: string): string | undefined => {
  if (!isJsonRecord(value)) return undefined
  const field = value[key]

  return typeof field === 'string' ? field : undefined
}

/**
 * Whether a pattern matches. An unreadable pattern counts as a match: a rule somebody wrote is never quietly dropped,
 * and the layer that holds it is refused at the edge anyway.
 */
const matches = (pattern: string, text: string): boolean => {
  try {
    return new RegExp(pattern, 'i').test(text)
  } catch {
    return true
  }
}

const normalise = (path: string): string => {
  const parts: string[] = []
  for (const part of path.replaceAll('\\', '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }

  return `/${parts.join('/')}`
}

/**
 * Whether `path` leaves the directory the tools work in. A relative path is read from that directory, so `../x` and
 * `a/../../x` both leave it; an absolute one has to sit under it. Without a known directory nothing can be said about
 * a relative path, and the boundary rule stays out of the way.
 */
export const escapesWorkspace = (path: string, workspacePath: string | undefined): boolean => {
  // Without a known directory a relative path cannot be judged, and an absolute one is certainly outside it.
  if (workspacePath === undefined) return path.startsWith('/')
  const root = normalise(workspacePath)
  const target = path.startsWith('/') ? normalise(path) : normalise(`${root}/${path}`)

  return target !== root && !target.startsWith(`${root}/`)
}

const commandVerdict = (policy: ApprovalPolicy, command: string): ApprovalVerdict | undefined => {
  const text = command.length > COMMAND_LIMIT ? command.slice(0, COMMAND_LIMIT) : command
  const rule = policy.commands.find((candidate) => matches(candidate.pattern, text))
  if (rule === undefined) return undefined

  return { decision: rule.decision, reason: rule.label }
}

/**
 * What one call may do. An explicit setting for the tool is the whole answer — that is how a person quiets a pattern
 * they trust and how they make one tool always ask — and only the tools a grant already allowed ever get here, so
 * `allow` is the answer for everything nothing names.
 */
export const evaluateApproval = (policy: ApprovalPolicy, call: ApprovalCall): ApprovalVerdict => {
  const named = policy.tools[call.tool]
  if (named !== undefined) return { decision: named, reason: `this agent sets ${call.tool} to ${named}` }

  if (call.tool === 'bash') {
    const command = fieldOf(call.arguments, 'command')
    if (command !== undefined) {
      const matched = commandVerdict(policy, command)
      if (matched !== undefined) return matched
    }
  }

  if (FILE_TOOLS.has(call.tool)) {
    const path = fieldOf(call.arguments, 'path')
    if (path !== undefined && escapesWorkspace(path, call.workspacePath)) {
      return { decision: policy.outsideWorkspace, reason: 'writes outside the workspace' }
    }
  }

  return { decision: 'allow', reason: 'no rule matches this call' }
}
