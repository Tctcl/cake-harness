import { useState } from 'react'

import {
  APPROVAL_DECISIONS,
  commandRuleId,
  withCommandRule,
  withOutsideWorkspace,
  withToolDecision,
  withoutCommandRule,
} from '../../lib/approval-policy.ts'
import type { ApprovalDecision, ApprovalPolicyLayer } from '../../lib/approval-policy.ts'
import { Button } from '../ui/button.tsx'
import { Label } from '../ui/label.tsx'

/** What each decision is called where a person chooses it, rather than where the backend stores it. */
const DECISION_LABELS: Readonly<Record<ApprovalDecision, string>> = {
  allow: 'Allow',
  ask: 'Ask me',
  deny: 'Deny',
}

const selectClass =
  'h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

const INHERIT = ''

/**
 * The approval policy of one profile, as the person sets it. A grant decides which tools an agent may use at all; this
 * decides what happens to a single call — run it, stop and ask, or refuse it — and the shell patterns that are worth
 * stopping whatever the tool's own setting says. Everything left on "inherit" is decided by the layer under this one.
 */
export function ApprovalPolicySection({
  idPrefix,
  policy,
  toolNames,
  disabled = false,
  onChange,
}: {
  idPrefix: string
  policy: ApprovalPolicyLayer
  /** The tools worth a row: the ones this profile can reach, plus anything it already decided. */
  readonly toolNames: readonly string[]
  readonly disabled?: boolean
  onChange: (policy: ApprovalPolicyLayer) => void
}) {
  const [label, setLabel] = useState('')
  const [pattern, setPattern] = useState('')
  const [decision, setDecision] = useState<ApprovalDecision>('ask')
  const rows = [...new Set([...toolNames, ...Object.keys(policy.tools)])].sort()

  return (
    <section className="flex flex-col gap-3 rounded-md border p-4" aria-labelledby={`${idPrefix}-approvals-heading`}>
      <h3 id={`${idPrefix}-approvals-heading`} className="font-medium">
        Approvals
      </h3>
      <p className="text-xs text-muted-foreground">
        A tool grant says what this agent may use. An approval decides what happens to one call: run it, stop and ask
        you first, or refuse it outright. A call that asks holds still — a restart does not answer it for you.
      </p>

      <div className="flex flex-col gap-2">
        {rows.length === 0 ? <p className="text-muted-foreground">No tools to decide yet.</p> : null}
        {rows.map((name) => (
          <div key={name} className="flex items-center justify-between gap-3">
            <span className="font-mono text-xs">{name}</span>
            <select
              className={selectClass}
              aria-label={`Approval for ${name}`}
              disabled={disabled}
              value={policy.tools[name] ?? INHERIT}
              onChange={(event) => {
                const chosen = APPROVAL_DECISIONS.find((candidate) => candidate === event.target.value)
                onChange(withToolDecision(policy, name, chosen))
              }}
            >
              <option value={INHERIT}>Inherit</option>
              {APPROVAL_DECISIONS.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {DECISION_LABELS[candidate]}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`${idPrefix}-outside`}>Writes outside the environment folder</Label>
        <select
          id={`${idPrefix}-outside`}
          className={selectClass}
          disabled={disabled}
          value={policy.outsideWorkspace ?? INHERIT}
          onChange={(event) => {
            const chosen = APPROVAL_DECISIONS.find((candidate) => candidate === event.target.value)
            onChange(withOutsideWorkspace(policy, chosen))
          }}
        >
          <option value={INHERIT}>Inherit</option>
          {APPROVAL_DECISIONS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {DECISION_LABELS[candidate]}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Shell patterns</legend>
        <p className="text-xs text-muted-foreground">
          Matched against a <span className="font-mono">bash</span> command, in order, as regular expressions. Cake
          already asks about recursive <span className="font-mono">rm</span>, <span className="font-mono">git push</span>,
          a download piped into a shell, <span className="font-mono">sudo</span> and{' '}
          <span className="font-mono">git reset --hard</span>; a rule added here is tried first, and naming{' '}
          <span className="font-mono">bash</span> above replaces the list for it.
        </p>
        {policy.commands.length === 0 ? (
          <p className="text-xs text-muted-foreground">No rules of this profile&rsquo;s own.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {policy.commands.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium">{rule.label}</span>
                <code className="text-xs text-muted-foreground">{rule.pattern}</code>
                <select
                  className={selectClass}
                  aria-label={`Decision for ${rule.label}`}
                  disabled={disabled}
                  value={rule.decision}
                  onChange={(event) => {
                    const chosen = APPROVAL_DECISIONS.find((candidate) => candidate === event.target.value)
                    if (chosen !== undefined) onChange(withCommandRule(policy, { ...rule, decision: chosen }))
                  }}
                >
                  {APPROVAL_DECISIONS.map((candidate) => (
                    <option key={candidate} value={candidate}>
                      {DECISION_LABELS[candidate]}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`Remove rule ${rule.label}`}
                  onClick={() => onChange(withoutCommandRule(policy, rule.id))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex min-w-40 flex-col gap-1">
            <Label htmlFor={`${idPrefix}-rule-label`}>Rule name</Label>
            <input
              id={`${idPrefix}-rule-label`}
              className="rounded-sm border border-input bg-background px-3 py-2 text-sm"
              disabled={disabled}
              placeholder="publishes a package"
              value={label}
              onChange={(event) => setLabel(event.currentTarget.value)}
            />
          </div>
          <div className="flex min-w-40 flex-1 flex-col gap-1">
            <Label htmlFor={`${idPrefix}-rule-pattern`}>Command pattern</Label>
            <input
              id={`${idPrefix}-rule-pattern`}
              className="rounded-sm border border-input bg-background px-3 py-2 font-mono text-xs"
              disabled={disabled}
              placeholder="\\bnpm\\s+publish\\b"
              value={pattern}
              onChange={(event) => setPattern(event.currentTarget.value)}
            />
          </div>
          <select
            className={selectClass}
            aria-label="Decision for the new rule"
            disabled={disabled}
            value={decision}
            onChange={(event) => {
              const chosen = APPROVAL_DECISIONS.find((candidate) => candidate === event.target.value)
              if (chosen !== undefined) setDecision(chosen)
            }}
          >
            {APPROVAL_DECISIONS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {DECISION_LABELS[candidate]}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            disabled={disabled || label.trim() === '' || pattern.trim() === ''}
            onClick={() => {
              onChange(withCommandRule(policy, {
                id: commandRuleId(label, policy.commands),
                label: label.trim(),
                pattern: pattern.trim(),
                decision,
              }))
              setLabel('')
              setPattern('')
            }}
          >
            Add rule
          </Button>
        </div>
      </fieldset>
    </section>
  )
}
