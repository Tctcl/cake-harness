/**
 * What a tool call may do once its grant allowed the tool, as the settings screens edit it.
 *
 * A policy is a *layer*: a field it leaves out leaves the layer under it alone. The backend folds the layers — the
 * built-in defaults, the agent's, the workspace's — so "inherit" is an absent entry rather than a fourth decision.
 */

export const APPROVAL_DECISIONS = ['allow', 'ask', 'deny'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

/** One shape a shell command can have, and what a call matching it does. The pattern is a regular expression source. */
export interface ApprovalCommandRule {
  readonly id: string
  readonly label: string
  readonly pattern: string
  readonly decision: ApprovalDecision
}

export interface ApprovalPolicyLayer {
  /** Decisions by tool name; a tool with no entry inherits. */
  readonly tools: Readonly<Record<string, ApprovalDecision>>
  /** Tried in order against a `bash` command; the first match decides. */
  readonly commands: readonly ApprovalCommandRule[]
  /** What `write` and `edit` do outside the workspace directory; absent inherits. */
  readonly outsideWorkspace?: ApprovalDecision | undefined
}

/** The layer of a profile that has never been edited: it says nothing and every layer below it decides. */
export const EMPTY_APPROVAL_POLICY: ApprovalPolicyLayer = { tools: {}, commands: [] }

/** The layer the backend answers with when the field is missing from a frame, which an older server does. */
export const approvalPolicyOf = (policy: ApprovalPolicyLayer | undefined): ApprovalPolicyLayer =>
  policy ?? EMPTY_APPROVAL_POLICY

/** Set one tool's decision, or drop it so the layer below decides again. */
export const withToolDecision = (
  policy: ApprovalPolicyLayer,
  tool: string,
  decision: ApprovalDecision | undefined,
): ApprovalPolicyLayer => {
  const tools = { ...policy.tools }
  if (decision === undefined) delete tools[tool]

  return { ...policy, tools: decision === undefined ? tools : { ...tools, [tool]: decision } }
}

export const withOutsideWorkspace = (
  policy: ApprovalPolicyLayer,
  decision: ApprovalDecision | undefined,
): ApprovalPolicyLayer => {
  const { outsideWorkspace: _previous, ...rest } = policy

  return decision === undefined ? rest : { ...rest, outsideWorkspace: decision }
}

/** Add a rule, or replace the one with the same id: an edited pattern is the same rule. */
export const withCommandRule = (
  policy: ApprovalPolicyLayer,
  rule: ApprovalCommandRule,
): ApprovalPolicyLayer => ({
  ...policy,
  commands: [...policy.commands.filter((candidate) => candidate.id !== rule.id), rule],
})

export const withoutCommandRule = (policy: ApprovalPolicyLayer, id: string): ApprovalPolicyLayer => ({
  ...policy,
  commands: policy.commands.filter((candidate) => candidate.id !== id),
})

/** A name for a rule the person adds: derived from its label, and made unique within the layer. */
export const commandRuleId = (label: string, taken: readonly ApprovalCommandRule[]): string => {
  const base = label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40)
  const stem = base === '' ? 'rule' : base
  const used = new Set(taken.map((rule) => rule.id))
  if (!used.has(stem)) return stem
  let index = 2
  while (used.has(`${stem}-${String(index)}`)) index += 1

  return `${stem}-${String(index)}`
}
