import { useEffect, useState } from 'react'

import type { BudgetKind, WorkspaceUsage } from '../../lib/usage-api.ts'
import { readWorkspaceUsage, setWorkspaceBudget } from '../../lib/usage-api.ts'
import { formatCap, formatCost, formatMeter, formatReset, formatTokens } from '../../lib/usage-format.ts'
import { Button } from '../ui/button.tsx'
import { Spinner } from '../ui/spinner.tsx'

/** How a share of the cap reads: one whole percentage, or `—` when there is no cap to be a share of. */
const shareOf = (share: number | null): string => (share === null ? '—' : `${Math.round(share * 100)}%`)

/** A draft the form edits before it is saved, so a half-typed cap is never written. */
interface BudgetDraft {
  readonly kind: BudgetKind
  readonly limit: string
}

const draftOf = (usage: WorkspaceUsage): BudgetDraft => ({
  kind: usage.budget?.kind ?? 'usd',
  limit: usage.budget === null ? '' : String(usage.budget.limit),
})

/**
 * What a workspace has spent this month: the total, the models and the agents that spent it, and the monthly cap.
 *
 * Everything is read in one request from the ledger (`/workspaces/:id/usage`), not summed from a transcript here: the
 * agent counts calls the chat pane never saw, and the two have to agree. Cost is shown only where the catalog could price
 * a call; a subscription key's tokens are still counted, and the line says how many calls had no price.
 */
export function WorkspaceUsagePanel({ workspaceId }: { workspaceId: string }) {
  const [usage, setUsage] = useState<WorkspaceUsage | null>(null)
  const [draft, setDraft] = useState<BudgetDraft>({ kind: 'usd', limit: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void readWorkspaceUsage(workspaceId).then(
      (loaded) => {
        if (cancelled) return
        setUsage(loaded)
        setDraft(draftOf(loaded))
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the usage failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [workspaceId])

  if (usage === null) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        {error === null ? (
          <>
            <Spinner /> Loading usage…
          </>
        ) : (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </p>
    )
  }

  const { totals, assessment } = usage

  async function save(budget: { kind: BudgetKind; limit: number } | null): Promise<void> {
    setBusy(true)
    try {
      const next = await setWorkspaceBudget(workspaceId, budget)
      setUsage(next)
      setDraft(draftOf(next))
      setError(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the budget could not be saved')
    } finally {
      setBusy(false)
    }
  }

  const limit = Number(draft.limit)
  const savable = draft.limit.trim() !== '' && Number.isFinite(limit) && limit > 0

  return (
    <div className="flex max-w-3xl flex-col gap-6 text-sm">
      <section aria-labelledby="usage-month" className="flex flex-col gap-2">
        <h2 id="usage-month" className="font-medium">
          This month
        </h2>
        <p className="text-muted-foreground">
          Since {usage.since.slice(0, 10)}, from every model call the log recorded for this workspace’s agents and their
          sub agents.
        </p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Cost</dt>
            <dd className="text-lg tabular-nums">{formatCost(totals.costUsd)}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Tokens</dt>
            <dd className="text-lg tabular-nums">{formatTokens(totals.billedTokens)}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Calls</dt>
            <dd className="text-lg tabular-nums">{totals.calls.toLocaleString('en-US')}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">In / out</dt>
            <dd className="text-lg tabular-nums">
              {formatTokens(totals.input)} / {formatTokens(totals.output)}
            </dd>
          </div>
        </dl>
        {totals.pricedCalls === totals.calls ? null : (
          <p className="text-xs text-muted-foreground">
            {totals.calls - totals.pricedCalls} of {totals.calls} calls have no catalog price; their tokens are counted
            and their dollars are not.
          </p>
        )}
      </section>

      {usage.allowance.credentials.length === 0 && usage.allowance.unread === 0 ? null : (
        <section aria-labelledby="usage-allowance" className="flex flex-col gap-2">
          <h2 id="usage-allowance" className="font-medium">
            Plan allowances
          </h2>
          <p className="text-muted-foreground">
            Read from each key’s plan just now, not stored. A window is a percentage of the plan, so it proves a limit
            without billing a request; a rate-limited window still serves when Extra Usage is on in the provider’s
            console.
          </p>
          <ul className="flex flex-col gap-1">
            {usage.allowance.credentials.map((credential) => (
              <li key={credential.loginId} className="flex flex-col gap-0.5 rounded-md border px-3 py-2">
                <span className="font-medium">{credential.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {credential.meters.length === 0
                    ? 'this key’s plan meters no windows'
                    : credential.meters
                      .map((meter) => {
                        const reset = formatReset(meter.resetsAt)
                        const state = meter.status === 'ok' ? '' : ` · ${meter.status}`

                        return `${formatMeter(meter.meter, meter.percent)}${state}${reset === null ? '' : ` · ${reset}`}`
                      })
                      .join(' / ')}
                </span>
              </li>
            ))}
          </ul>
          {usage.allowance.unread === 0 ? null : (
            <p className="text-xs text-muted-foreground">
              {usage.allowance.unread} {usage.allowance.unread === 1 ? 'key' : 'keys'} could not be read.
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="usage-budget" className="flex flex-col gap-2">
        <h2 id="usage-budget" className="font-medium">
          Monthly budget
        </h2>
        <p className="text-muted-foreground">
          Optional. The chat warns from 80 % of the cap, and a new turn is refused at 100 %, where it offers to send one
          anyway. A run already going is never stopped.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">Unit</span>
            <select
              aria-label="Budget unit"
              className="rounded-md border bg-transparent px-2 py-1 text-sm"
              value={draft.kind}
              onChange={(event) => setDraft({ ...draft, kind: event.target.value === 'tokens' ? 'tokens' : 'usd' })}
            >
              <option value="usd">Dollars</option>
              <option value="tokens">Tokens</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-muted-foreground">Limit</span>
            <input
              aria-label="Budget limit"
              inputMode="decimal"
              className="w-32 rounded-md border bg-transparent px-2 py-1 text-sm tabular-nums"
              placeholder={draft.kind === 'usd' ? '20' : '2000000'}
              value={draft.limit}
              onChange={(event) => setDraft({ ...draft, limit: event.target.value })}
            />
          </label>
          <Button size="sm" disabled={busy || !savable} onClick={() => void save({ kind: draft.kind, limit })}>
            Save cap
          </Button>
          {usage.budget === null ? null : (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)}>
              Remove cap
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {assessment.kind === null || assessment.limit === null
            ? 'No cap: this workspace spends without a limit.'
            : `Used ${formatCap(assessment.kind, assessment.used, assessment.limit)} (${shareOf(assessment.share)}).`}
        </p>
      </section>

      <section aria-labelledby="usage-agents" className="flex flex-col gap-2">
        <h2 id="usage-agents" className="font-medium">
          By agent
        </h2>
        {usage.agents.length === 0 ? (
          <p className="text-muted-foreground">Nothing has run in this workspace this month.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {usage.agents.map((agent) => (
              <li
                key={agent.agentId ?? 'unknown'}
                className="flex items-baseline justify-between gap-3 rounded-md border px-3 py-2"
              >
                <span className="min-w-0 truncate">{agent.name ?? 'Unknown agent'}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {agent.calls.toLocaleString('en-US')} calls · {formatTokens(agent.billedTokens)} ·{' '}
                  {formatCost(agent.costUsd)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="usage-models" className="flex flex-col gap-2">
        <h2 id="usage-models" className="font-medium">
          By model
        </h2>
        {usage.models.length === 0 ? (
          <p className="text-muted-foreground">No model call yet this month.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {usage.models.map((model) => (
              <li
                key={`${model.provider}/${model.model}`}
                className="flex items-baseline justify-between gap-3 rounded-md border px-3 py-2"
              >
                <span className="min-w-0 truncate">
                  <span className="font-mono text-xs">{model.model}</span>
                  <span className="ml-2 text-xs text-muted-foreground">{model.provider}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {model.calls.toLocaleString('en-US')} calls · {formatTokens(model.billedTokens)} ·{' '}
                  {formatCost(model.costUsd)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
