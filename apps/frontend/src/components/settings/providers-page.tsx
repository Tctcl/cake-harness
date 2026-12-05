import { PencilIcon, PlusIcon, PowerIcon, Trash2Icon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import type {
  AccountSpend,
  OAuthFlow,
  ProviderAccount,
  ProviderDescriptor,
  ProviderLoginMethod,
  ProviderModel,
} from '../../lib/provider-api.ts'
import {
  addProviderKey,
  beginLogin,
  cancelLogin,
  finishLogin,
  listAccounts,
  listAccountSpend,
  listLoginMethods,
  listProviderModels,
  listProviders,
  pollLogin,
  removeAccount,
  renameAccount,
  setModelActive,
} from '../../lib/provider-api.ts'
import { formatCost } from '../../lib/usage-format.ts'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'
import { Spinner } from '../ui/spinner.tsx'
import { ModelRouteSheet } from './model-route-sheet.tsx'

const messageOf = (failure: unknown, fallback: string): string =>
  failure instanceof Error ? failure.message : fallback

const selectClass =
  'h-8 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30'

const quotaSentence = (account: ProviderAccount): string => {
  const quota = account.quota
  if (quota === null) return 'this account does not report its window'
  if (quota.state === 'unknown') return 'window unknown'
  if (quota.state === 'ok') return `within limits${quota.window === null ? '' : ` · ${quota.window}`}`
  if (quota.resetsAt === null) return 'out of allowance'

  return `out of allowance · resets ${new Date(quota.resetsAt).toLocaleString()}`
}

const statusTone = (account: ProviderAccount): string =>
  account.status === 'needs-reauth'
    ? 'border-destructive/40 text-destructive'
    : account.status === 'unverified'
      ? 'border-amber-500/40'
      : 'border-border'

/**
 * What an account was charged this month, said the way the usage panel says it: the total, then how much of it is an
 * estimate rather than a bill. Nothing is shown for an account that has not run yet.
 */
const spendSentence = (spend: AccountSpend | undefined): string | null => {
  if (spend === undefined || spend.calls === 0) return null
  const calls = `${spend.calls} ${spend.calls === 1 ? 'call' : 'calls'}`
  if (spend.pricedCalls === 0) return `${calls} this month, none of them priced`
  const estimated =
    spend.estimatedCostUsd === 0
      ? ''
      : ` · ${formatCost(spend.estimatedCostUsd)} of it estimated`

  return `${formatCost(spend.costUsd)} this month · ${calls}${estimated}`
}

/** One connected account: what it is, how it is billed, what it last reported, and how to remove it. */
function AccountRow({
  account,
  spend,
  busy,
  onRename,
  onRemove,
}: {
  readonly account: ProviderAccount
  readonly spend: AccountSpend | undefined
  readonly busy: boolean
  readonly onRename: (label: string) => Promise<void>
  readonly onRemove: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(account.label)
  const sentence = spendSentence(spend)

  const save = (): void => {
    const label = draft.trim()
    if (label === '' || label === account.label) {
      setRenaming(false)
      return
    }

    void onRename(label).then(
      () => setRenaming(false),
      () => setRenaming(false),
    )
  }

  return (
    <li className={`flex flex-col gap-1 rounded-md border p-3 ${statusTone(account)}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {renaming ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                aria-label={`Rename ${account.label}`}
                className="h-8 max-w-48"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') save()
                  if (event.key === 'Escape') setRenaming(false)
                }}
              />
              <Button type="button" size="sm" disabled={busy} onClick={save}>
                Save
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setDraft(account.label)
                  setRenaming(false)
                }}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <p className="truncate font-medium">
              {account.providerName} · {account.label}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {account.authMethod === 'oauth' ? 'signed in' : 'key'} · {account.billing} ·{' '}
            {account.costClass === 'exact' ? 'exact cost' : 'cost estimated'} · {account.modelCount} models ·{' '}
            {quotaSentence(account)}
          </p>
          {sentence === null ? null : <p className="mt-1 text-xs text-muted-foreground">{sentence}</p>}
          {account.status === 'needs-reauth' ? (
            <p className="mt-1 text-xs">
              This sign-in is no longer accepted{account.statusReason === null ? '' : `: ${account.statusReason}`}. Add it
              again to keep using it.
            </p>
          ) : null}
          {account.status === 'unverified' ? (
            <p className="mt-1 text-xs text-muted-foreground">
              Its provider has no endpoint to prove a key against, so nothing has confirmed it works.
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={`Rename ${account.label}`}
          disabled={busy}
          onClick={() => {
            setDraft(account.label)
            setRenaming(true)
          }}
        >
          <PencilIcon className="size-4" aria-hidden />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={`Remove ${account.label}`}
          disabled={busy}
          onClick={onRemove}
        >
          <Trash2Icon className="size-4" aria-hidden />
        </Button>
      </div>
    </li>
  )
}

/** The paste/device half of adding an account: whatever the provider's flow needs, in one place. */
function LoginPanel({
  descriptor,
  method,
  onDone,
  onCancel,
}: {
  readonly descriptor: ProviderDescriptor
  readonly method: ProviderLoginMethod
  readonly onDone: () => void
  readonly onCancel: () => void
}) {
  const [flow, setFlow] = useState<OAuthFlow | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void beginLogin(descriptor.id).then(
      (started) => {
        if (!cancelled) setFlow(started)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the sign-in could not be started'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [descriptor.id])

  // A device flow is polled by this page, once every interval, until the provider answers or the flow expires.
  useEffect(() => {
    if (flow === null || flow.kind !== 'device' || flow.status !== 'pending') return

    const timer = setInterval(() => {
      void pollLogin(flow.id).then(
        (next) => {
          setFlow(next)
          if (next.status === 'complete') onDone()
        },
        (failure: unknown) => setError(messageOf(failure, 'the sign-in could not be polled')),
      )
    }, 5_000)

    return () => clearInterval(timer)
  }, [flow, onDone])

  const submit = async (): Promise<void> => {
    if (flow === null) return
    setBusy(true)
    setError(null)
    try {
      const next = await finishLogin(flow.id, code)
      setFlow(next)
      if (next.status === 'complete') onDone()
      else setError(next.detail ?? 'the provider did not accept that code')
    } catch (failure) {
      setError(messageOf(failure, 'the code could not be exchanged'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      <p className="font-medium">Sign in with {descriptor.oauth?.name ?? descriptor.name}</p>
      {flow === null ? (
        <Spinner />
      ) : (
        <>
          <a className="w-fit break-all text-xs underline" href={flow.url} target="_blank" rel="noreferrer">
            {flow.url}
          </a>
          {method.shape === 'device' ? (
            <p className="text-xs">
              Enter <span className="font-mono font-medium">{flow.userCode}</span> there, then leave this open: it finishes
              by itself.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="provider-login-code">Paste the code the provider shows</Label>
              <Input
                id="provider-login-code"
                value={code}
                placeholder="code#state"
                onChange={(event) => setCode(event.target.value)}
              />
              <Button type="button" size="sm" disabled={busy || code.trim() === ''} onClick={() => void submit()}>
                Finish sign-in
              </Button>
            </div>
          )}
        </>
      )}
      {error === null ? null : <p role="alert" className="text-xs text-destructive">{error}</p>}
      <Button
        type="button"
        size="xs"
        variant="ghost"
        onClick={() => {
          if (flow !== null) void cancelLogin(flow.id).catch(() => undefined)
          onCancel()
        }}
      >
        Cancel
      </Button>
    </div>
  )
}

/** The add form: a provider, then either its key and config fields or its sign-in. */
function AddAccount({ onAdded }: { readonly onAdded: () => void }) {
  const [descriptors, setDescriptors] = useState<ProviderDescriptor[]>([])
  const [methods, setMethods] = useState<ProviderLoginMethod[]>([])
  const [provider, setProvider] = useState('')
  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [config, setConfig] = useState<Record<string, string>>({})
  const [signIn, setSignIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void Promise.all([listProviders(), listLoginMethods()]).then(
      ([catalog, loginMethods]) => {
        setDescriptors(catalog.filter((descriptor) => descriptor.login.kind === 'api-key'))
        setMethods(loginMethods)
      },
      (failure: unknown) => setError(messageOf(failure, 'the provider catalog could not be loaded')),
    )
  }, [])

  const descriptor = descriptors.find((candidate) => candidate.id === provider)
  const method = methods.find((candidate) => candidate.provider === provider)

  const add = async (): Promise<void> => {
    if (descriptor === undefined) return
    setBusy(true)
    setError(null)
    try {
      await addProviderKey({
        provider: descriptor.id,
        label: label.trim() === '' ? descriptor.name : label.trim(),
        key,
        config,
      })
      setKey('')
      setLabel('')
      setConfig({})
      onAdded()
    } catch (failure) {
      setError(messageOf(failure, 'the key could not be added'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-md border p-3" aria-labelledby="add-provider-heading">
      <h2 id="add-provider-heading" className="font-medium">
        Add a provider
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provider-kind">Provider</Label>
          <select
            id="provider-kind"
            className={selectClass}
            value={provider}
            onChange={(event) => {
              setProvider(event.target.value)
              setConfig({})
              setSignIn(false)
            }}
          >
            <option value="">Choose one…</option>
            {descriptors.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provider-label">Name</Label>
          <Input
            id="provider-label"
            value={label}
            placeholder={descriptor?.name ?? 'Work key'}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
      </div>

      {descriptor === undefined ? null : (
        <>
          {descriptor.fields.map((field) => (
            <div key={field.name} className="flex flex-col gap-1.5">
              <Label htmlFor={`provider-config-${field.name}`}>
                {field.label}
                {field.required ? '' : ' (optional)'}
              </Label>
              <Input
                id={`provider-config-${field.name}`}
                value={config[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={(event) => setConfig((current) => ({ ...current, [field.name]: event.target.value }))}
              />
              <p className="text-xs text-muted-foreground">{field.help}</p>
            </div>
          ))}

          {signIn && method !== undefined ? (
            <LoginPanel descriptor={descriptor} method={method} onDone={onAdded} onCancel={() => setSignIn(false)} />
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="provider-key">{descriptor.login.kind === 'api-key' ? descriptor.login.keyLabel : 'Key'}</Label>
              <Input
                id="provider-key"
                type="password"
                autoComplete="off"
                value={key}
                onChange={(event) => setKey(event.target.value)}
              />
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={busy || key.trim() === ''} onClick={() => void add()}>
                  <PlusIcon className="size-4" aria-hidden /> Add key
                </Button>
                {method === undefined ? null : (
                  <Button type="button" size="sm" variant="outline" onClick={() => setSignIn(true)}>
                    Sign in instead
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                A key is checked against its provider before it is stored, and never read back.
              </p>
            </div>
          )}
        </>
      )}

      {error === null ? null : <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  )
}

/** One row of the merged model list: who offers it, how it routes, and the two icons the list promised. */
function ModelRow({
  model,
  busy,
  onEdit,
  onToggle,
}: {
  readonly model: ProviderModel
  readonly busy: boolean
  readonly onEdit: () => void
  readonly onToggle: () => void
}) {
  const policy =
    model.route.tiers.length === 0
      ? `${model.offerings.length === 1 ? 'this account only' : `every account, in order (${model.offerings.length})`}`
      : model.route.tiers
          .map((tier) => `${tier.strategy}: ${tier.accounts.map((account) => account.label).join(', ')}`)
          .join(' → ')

  return (
    <li className="flex items-start gap-3 rounded-md border p-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{model.name}</p>
        <p className="truncate text-xs text-muted-foreground">{policy}</p>
        <p className="text-xs text-muted-foreground">
          {model.offerings.map((offering) => offering.label).join(' · ')} ·{' '}
          {model.costClass === 'exact' ? 'exact cost' : 'cost estimated'}
        </p>
      </div>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit the route of ${model.name}`} onClick={onEdit}>
        <PencilIcon className="size-4" aria-hidden />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={`${model.active ? 'Deactivate' : 'Activate'} ${model.name}`}
        disabled={busy}
        onClick={onToggle}
      >
        <PowerIcon className="size-4" aria-hidden />
      </Button>
    </li>
  )
}

/**
 * Settings → Providers: the accounts that can pay for a call, and the one model list they add up to. Two tabs, because they
 * answer two questions — who is connected, and what can run — and the second is where the routing is edited.
 */
export function ProvidersPage() {
  const [tab, setTab] = useState<'accounts' | 'models'>('accounts')
  const [accounts, setAccounts] = useState<ProviderAccount[] | null>(null)
  const [spend, setSpend] = useState<readonly AccountSpend[]>([])
  const [models, setModels] = useState<ProviderModel[] | null>(null)
  const [editing, setEditing] = useState<ProviderModel | null>(null)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** Reads both lists; the caller decides when the answer reaches state, so an effect is not a cascade. */
  const load = async (): Promise<[ProviderAccount[], ProviderModel[], AccountSpend[]]> =>
    await Promise.all([listAccounts(), listProviderModels(), listAccountSpend()])

  const reload = async (): Promise<void> => {
    setError(null)
    await load().then(
      ([loadedAccounts, loadedModels, loadedSpend]) => {
        setAccounts(loadedAccounts)
        setModels(loadedModels)
        setSpend(loadedSpend)
      },
      (failure: unknown) => setError(messageOf(failure, 'the providers could not be loaded')),
    )
  }

  useEffect(() => {
    let cancelled = false
    void load().then(
      ([loadedAccounts, loadedModels, loadedSpend]) => {
        if (cancelled) return
        setAccounts(loadedAccounts)
        setModels(loadedModels)
        setSpend(loadedSpend)
      },
      (failure: unknown) => {
        if (!cancelled) setError(messageOf(failure, 'the providers could not be loaded'))
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const visible = useMemo(() => {
    if (models === null) return []
    const needle = filter.trim().toLowerCase()

    return needle === '' ? models : models.filter((model) => model.name.toLowerCase().includes(needle))
  }, [models, filter])
  const active = visible.filter((model) => model.active)
  const inactive = visible.filter((model) => !model.active)
  const needsReauth = (accounts ?? []).filter((account) => account.status === 'needs-reauth')

  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex gap-1" role="tablist" aria-label="Providers">
        {(['accounts', 'models'] as const).map((id) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant={tab === id ? 'secondary' : 'ghost'}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {id === 'accounts' ? `Accounts${accounts === null ? '' : ` (${accounts.length})`}` : `Models${models === null ? '' : ` (${active.length})`}`}
          </Button>
        ))}
      </div>

      {needsReauth.length > 0 ? (
        <p role="alert" className="rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive">
          {needsReauth.length === 1
            ? `${needsReauth[0]?.label} needs to be connected again.`
            : `${needsReauth.length} accounts need to be connected again.`}{' '}
          Their provider stopped accepting the stored sign-in.
        </p>
      ) : null}

      {error === null ? null : <p role="alert" className="text-sm text-destructive">{error}</p>}

      {tab === 'accounts' ? (
        <>
          {accounts === null ? (
            <Spinner />
          ) : accounts.length === 0 ? (
            <p className="text-muted-foreground">No provider is connected yet, so no model can run.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {accounts.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  spend={spend.find((row) => row.accountId === account.id)}
                  busy={busy}
                  onRename={async (label) => {
                    setBusy(true)
                    try {
                      await renameAccount(account.id, label)
                      await reload()
                    } catch (failure: unknown) {
                      setError(messageOf(failure, 'the account could not be renamed'))
                    } finally {
                      setBusy(false)
                    }
                  }}
                  onRemove={() => {
                    setBusy(true)
                    void removeAccount(account.id).then(
                      () => reload().finally(() => setBusy(false)),
                      (failure: unknown) => {
                        setError(messageOf(failure, 'the account could not be removed'))
                        setBusy(false)
                      },
                    )
                  }}
                />
              ))}
            </ul>
          )}
          <AddAccount onAdded={() => void reload()} />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Filter models"
              className="h-8 max-w-xs"
              placeholder="Filter models"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <Badge variant="outline">{active.length} active</Badge>
            <span className="text-xs text-muted-foreground">Every account above serves them; a route says which one pays.</span>
          </div>

          {models === null ? (
            <Spinner />
          ) : active.length === 0 ? (
            <p className="text-muted-foreground">No model is on offer.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {active.map((model) => (
                <ModelRow
                  key={model.key}
                  model={model}
                  busy={busy}
                  onEdit={() => setEditing(model)}
                  onToggle={() => {
                    setBusy(true)
                    void setModelActive(model.key, false).then(
                      () => reload().finally(() => setBusy(false)),
                      (failure: unknown) => {
                        setError(messageOf(failure, 'the model could not be turned off'))
                        setBusy(false)
                      },
                    )
                  }}
                />
              ))}
            </ul>
          )}

          {inactive.length === 0 ? null : (
            <details className="flex flex-col gap-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {inactive.length} deactivated — conversations already using them keep running
              </summary>
              <ul className="mt-2 flex flex-col gap-2 opacity-70">
                {inactive.map((model) => (
                  <ModelRow
                    key={model.key}
                    model={model}
                    busy={busy}
                    onEdit={() => setEditing(model)}
                    onToggle={() => {
                      setBusy(true)
                      void setModelActive(model.key, true).then(
                        () => reload().finally(() => setBusy(false)),
                        (failure: unknown) => {
                          setError(messageOf(failure, 'the model could not be turned on'))
                          setBusy(false)
                        },
                      )
                    }}
                  />
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {editing === null ? null : (
        <ModelRouteSheet
          model={editing}
          onClose={() => setEditing(null)}
          onSaved={() => void reload()}
        />
      )}
    </div>
  )
}
