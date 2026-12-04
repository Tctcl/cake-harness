import { ChevronDownIcon, ChevronUpIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'

import type { ModelOffering, ProviderModel, RouteStrategy, RouteTier } from '../../lib/provider-api.ts'
import { resetModelRoute, setModelRoute } from '../../lib/provider-api.ts'
import { Button } from '../ui/button.tsx'
import { Label } from '../ui/label.tsx'

const STRATEGIES: readonly { readonly value: RouteStrategy; readonly label: string }[] = [
  { value: 'single', label: 'single (this account only)' },
  { value: 'failover', label: 'fail over in order' },
  { value: 'round-robin', label: 'round robin' },
]

const selectClass =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

interface DraftTier {
  readonly strategy: RouteStrategy
  readonly accountIds: readonly string[]
}

const draftOf = (model: ProviderModel): DraftTier[] =>
  model.route.tiers.map((tier: RouteTier) => ({
    strategy: tier.strategy,
    accountIds: tier.accounts.map((account) => account.accountId),
  }))

const messageOf = (failure: unknown): string =>
  failure instanceof Error ? failure.message : 'the route could not be saved'

/**
 * The tier editor behind a model's pencil: ordered tiers, each a strategy over the accounts that offer the model. A tier
 * later in the list is consulted only when every account of the earlier one is out, so the order is the policy.
 */
export function ModelRouteSheet({
  model,
  onClose,
  onSaved,
}: {
  readonly model: ProviderModel
  readonly onClose: () => void
  readonly onSaved: (models: readonly ProviderModel[]) => void
}) {
  const [tiers, setTiers] = useState<DraftTier[]>(() => draftOf(model))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const offerings: readonly ModelOffering[] = model.offerings
  const used = (tier: number): ReadonlySet<string> => new Set(tiers[tier]?.accountIds ?? [])

  const update = (tier: number, next: DraftTier): void =>
    setTiers((current) => current.map((entry, index) => (index === tier ? next : entry)))

  const moveTier = (tier: number, offset: -1 | 1): void =>
    setTiers((current) => {
      const destination = tier + offset
      if (destination < 0 || destination >= current.length) return current
      const next = [...current]
      const entry = next[tier]
      const displaced = next[destination]
      if (entry === undefined || displaced === undefined) return current
      next[tier] = displaced
      next[destination] = entry

      return next
    })

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await setModelRoute(model.key, tiers.map((tier) => ({ strategy: tier.strategy, accountIds: tier.accountIds })))
      onSaved([])
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  const reset = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await resetModelRoute(model.key)
      onSaved([])
      onClose()
    } catch (failure) {
      setError(messageOf(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-label={`Route ${model.name}`}
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col gap-3 overflow-y-auto border-l bg-background p-4 text-sm shadow-lg"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{model.name}</h2>
          <p className="text-xs text-muted-foreground">
            {model.costClass === 'exact' ? 'Exact — the provider’s own price' : 'Estimated — the equivalent API price'}
          </p>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>

      {tiers.length === 0 ? (
        <p className="text-muted-foreground">Every account that offers this model is tried in the order they were added.</p>
      ) : null}

      <ol className="flex flex-col gap-3">
        {tiers.map((tier, index) => (
          <li key={index} className="flex flex-col gap-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">Tier {index + 1}</span>
              <span className="flex gap-1">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Move tier ${index + 1} up`}
                  disabled={index === 0}
                  onClick={() => moveTier(index, -1)}
                >
                  <ChevronUpIcon className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Move tier ${index + 1} down`}
                  disabled={index === tiers.length - 1}
                  onClick={() => moveTier(index, 1)}
                >
                  <ChevronDownIcon className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove tier ${index + 1}`}
                  onClick={() => setTiers((current) => current.filter((_entry, position) => position !== index))}
                >
                  <Trash2Icon className="size-4" aria-hidden />
                </Button>
              </span>
            </div>

            <Label htmlFor={`route-strategy-${index}`}>Strategy</Label>
            <select
              id={`route-strategy-${index}`}
              className={selectClass}
              value={tier.strategy}
              onChange={(event) => {
                const strategy = STRATEGIES.find((candidate) => candidate.value === event.target.value)?.value ?? 'failover'
                // `single` is one account, so switching to it keeps the first and drops the rest.
                update(index, { strategy, accountIds: strategy === 'single' ? tier.accountIds.slice(0, 1) : tier.accountIds })
              }}
            >
              {STRATEGIES.map((strategy) => (
                <option key={strategy.value} value={strategy.value}>
                  {strategy.label}
                </option>
              ))}
            </select>

            <div className="flex flex-col gap-1">
              {offerings.map((offering) => {
                const elsewhere = tiers.some(
                  (other, position) => position !== index && other.accountIds.includes(offering.accountId),
                )
                const checked = tier.accountIds.includes(offering.accountId)
                const disabled =
                  elsewhere || (!checked && tier.strategy === 'single')

                return (
                  <label key={offering.accountId} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={(event) =>
                        update(index, {
                          strategy: tier.strategy,
                          accountIds: event.target.checked
                            ? [...tier.accountIds, offering.accountId]
                            : tier.accountIds.filter((id) => id !== offering.accountId),
                        })
                      }
                    />
                    <span className="truncate">
                      {offering.label} · {offering.provider}
                    </span>
                    {elsewhere ? <span className="text-xs text-muted-foreground">in another tier</span> : null}
                  </label>
                )
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              {used(index).size === 0
                ? 'Pick at least one account, or this tier cannot run.'
                : tier.strategy === 'round-robin'
                  ? 'The next call starts after the account that served the last one.'
                  : 'Tried in the order shown here, top to bottom.'}
            </p>
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() =>
            setTiers((current) => [...current, { strategy: 'failover', accountIds: [] }])
          }
        >
          <PlusIcon className="size-4" aria-hidden /> Add tier
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy || tiers.some((tier) => tier.accountIds.length === 0)}
          onClick={() => void save()}
        >
          Save
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void reset()}>
          Reset to default
        </Button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
