import { Trash2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'

import type { Credential, CredentialInput, CredentialKind } from '../../lib/credentials-api.ts'
import { createCredential, deleteCredential, listCredentials } from '../../lib/credentials-api.ts'
import type { ProviderDescriptor } from '../../lib/provider-api.ts'
import { listProviders } from '../../lib/provider-api.ts'
import { MasterDetail, NEW_SELECTION } from '../layout/master-detail.tsx'
import { Badge } from '../ui/badge.tsx'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Spinner } from '../ui/spinner.tsx'

const OTHER_KINDS: readonly { readonly id: CredentialKind; readonly label: string; readonly description: string }[] = [
  {
    id: 'mcp',
    label: 'MCP auth keys',
    description: 'Keys for MCP servers. The server id decides which servers a key is offered to.',
  },
  {
    id: 'github-token',
    label: 'GitHub tokens',
    description: 'Tokens delivered to workspace containers for gh and Git HTTPS authentication.',
  },
  {
    id: 'brave-search',
    label: 'Brave Search keys',
    description: 'Keys for the search backend. A key is checked against Brave before it is stored.',
  },
]

const PROVIDER_KIND = { id: 'provider', label: 'Provider keys' } as const

/** The provider a new login starts on: the one every install is set up with, else whatever pi-ai lists first. */
const firstSupported = (providers: readonly ProviderDescriptor[]): ProviderDescriptor | undefined =>
  providers.find((provider) => provider.id === 'opencode-go') ??
  providers.find((provider) => provider.login.kind === 'api-key')

/** What the form says about a kind that asks for nothing else: the hidden ones differ only in where they apply. */
const HINT: Readonly<Record<'github-token' | 'brave-search', string>> = {
  'github-token': 'The newest GitHub token is used by newly started containers.',
  'brave-search': 'The newest Brave key is what web_search spends, once Brave is chosen in Application settings.',
}

/** The hint for a kind the form asks no fields for; a provider and an MCP key describe themselves below. */
const hintOf = (kind: CredentialKind): string =>
  kind === 'github-token' || kind === 'brave-search' ? HINT[kind] : ''

interface Draft {
  readonly kind: CredentialKind
  readonly name: string
  readonly value: string
  readonly provider: string
  /** One entry per provider field, keyed by the field name; empty strings are not sent. */
  readonly config: Readonly<Record<string, string>>
  readonly mcpId: string
  readonly note: string
  /** `yyyy-mm-dd`, as the date input gives it; empty means the key does not expire. */
  readonly expiresOn: string
}

const emptyDraft = (kind: CredentialKind, provider = ''): Draft => ({
  kind,
  name: '',
  value: '',
  provider,
  config: {},
  mcpId: '',
  note: '',
  expiresOn: '',
})

const kindLabel = (kind: CredentialKind): string =>
  kind === 'provider' ? PROVIDER_KIND.label : (OTHER_KINDS.find((entry) => entry.id === kind)?.label ?? kind)

/** A key that expires on a day works through that day, so the date is stored as the end of it, in UTC. */
const expiresAtOf = (expiresOn: string): string | null =>
  expiresOn === '' ? null : new Date(`${expiresOn}T23:59:59.999Z`).toISOString()

const expiryLabel = (credential: Credential): string =>
  credential.expiresAt === null
    ? 'Never expires'
    : `Expires ${new Date(credential.expiresAt).toISOString().slice(0, 10)}`

/** Only what the user typed: an untouched field is not sent, so the provider's defaults stay its own. */
const configOf = (draft: Draft): Record<string, string> => {
  const config: Record<string, string> = {}
  for (const [name, value] of Object.entries(draft.config)) {
    if (value.trim() !== '') config[name] = value.trim()
  }

  return config
}

const toInput = (draft: Draft): CredentialInput => {
  const base = {
    kind: draft.kind,
    name: draft.name.trim(),
    value: draft.value.trim(),
    expiresAt: expiresAtOf(draft.expiresOn),
  }

  if (draft.kind === 'provider') {
    return { ...base, provider: draft.provider, config: configOf(draft) }
  }
  // Neither of these carries a field of its own: a GitHub token serves containers, a Brave key the search backend.
  if (draft.kind === 'github-token' || draft.kind === 'brave-search') return base

  return { ...base, mcpId: draft.mcpId.trim(), note: draft.note.trim() === '' ? null : draft.note.trim() }
}

const isComplete = (draft: Draft, providers: readonly ProviderDescriptor[]): boolean => {
  if (draft.name.trim() === '' || draft.value.trim() === '') return false

  if (draft.kind === 'github-token' || draft.kind === 'brave-search') return true
  if (draft.kind === 'mcp') return draft.mcpId.trim() !== ''

  const provider = providers.find((candidate) => candidate.id === draft.provider)
  if (provider === undefined || provider.login.kind === 'unsupported') return false

  return provider.fields.every((field) => !field.required || (draft.config[field.name] ?? '').trim() !== '')
}

/** The facts about one credential that the page shows; the secret is never among them, because it is never sent. */
function CredentialRow({
  credential,
  providerName,
  busy,
  onDelete,
}: {
  credential: Credential
  providerName: string
  busy: boolean
  onDelete: () => void
}) {
  const settings = Object.entries(credential.config)

  return (
    <div className="flex items-start gap-3 rounded-md border p-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {credential.name}
          {credential.provider === null ? null : (
            <Badge variant="secondary" className="text-[10px] font-normal">
              {providerName}
            </Badge>
          )}
          {credential.mcpId === null ? null : (
            <Badge variant="secondary" className="font-mono text-[10px] font-normal">
              {credential.mcpId}
            </Badge>
          )}
        </span>
        {credential.billing === null ? null : (
          <span className="text-xs text-muted-foreground">
            {credential.billing === 'subscription' ? 'Billed as a subscription' : 'Billed per token'}
          </span>
        )}
        {settings.length === 0 ? null : (
          <span className="text-xs break-words text-muted-foreground">
            {settings.map(([name, value]) => `${name}: ${value}`).join(' · ')}
          </span>
        )}
        {credential.note === null ? null : (
          <span className="text-xs break-words text-muted-foreground">{credential.note}</span>
        )}
        <span className="text-xs text-muted-foreground">{expiryLabel(credential)}</span>
      </div>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="ml-auto shrink-0"
        aria-label={`Delete ${credential.name}`}
        disabled={busy}
        onClick={onDelete}
      >
        <Trash2Icon className="size-4" aria-hidden />
      </Button>
    </div>
  )
}

function DraftForm({
  draft,
  providers,
  busy,
  onChange,
  onSubmit,
  onCancel,
}: {
  draft: Draft
  providers: readonly ProviderDescriptor[]
  busy: boolean
  onChange: (next: Partial<Draft>) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const provider = providers.find((candidate) => candidate.id === draft.provider)
  const unsupported = providers.filter((candidate) => candidate.login.kind === 'unsupported')

  return (
    <form
      className="flex flex-col gap-3 rounded-md border p-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <span className="font-medium">New credential</span>

      <div className="flex flex-col gap-1">
        <label htmlFor="credential-kind" className="font-medium">
          Type
        </label>
        <select
          id="credential-kind"
          className="h-9 w-fit rounded-md border bg-transparent px-2 text-sm"
          value={draft.kind}
          onChange={(event) => {
            const kind = event.target.value
            if (kind === 'mcp' || kind === 'github-token' || kind === 'brave-search') {
              onChange({ kind })

              return
            }
            onChange({ kind: 'provider', provider: draft.provider !== '' ? draft.provider : (firstSupported(providers)?.id ?? '') })
          }}
        >
          <option value={PROVIDER_KIND.id}>{PROVIDER_KIND.label}</option>
          {OTHER_KINDS.map((kind) => (
            <option key={kind.id} value={kind.id}>
              {kind.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted-foreground">
          {draft.kind === 'provider'
            ? 'A model provider key. Every provider pi-ai ships is listed; the ones that cannot be added yet say why.'
            : (OTHER_KINDS.find((entry) => entry.id === draft.kind)?.description ?? '')}
        </span>
      </div>

      {draft.kind === 'provider' ? (
        <div className="flex flex-col gap-1">
          <label htmlFor="credential-provider" className="font-medium">
            Provider
          </label>
          <select
            id="credential-provider"
            className="h-9 w-fit rounded-md border bg-transparent px-2 text-sm"
            value={draft.provider}
            onChange={(event) => onChange({ provider: event.target.value, config: {} })}
          >
            {providers.map((candidate) => (
              <option
                key={candidate.id}
                value={candidate.id}
                disabled={candidate.login.kind === 'unsupported'}
              >
                {candidate.login.kind === 'unsupported' ? `${candidate.name} (not yet supported)` : candidate.name}
              </option>
            ))}
          </select>
          {provider === undefined ? null : (
            <span className="text-xs text-muted-foreground">
              {provider.login.kind === 'unsupported'
                ? provider.login.reason
                : `${provider.modelCount} models · ${provider.billing === 'subscription' ? 'billed as a subscription' : 'billed per token'}`}
            </span>
          )}
          {provider?.oauth === null || provider?.oauth === undefined ? null : (
            <span className="text-xs text-muted-foreground">
              {provider.oauth.name} sign-in is also offered by pi-ai and not started here yet: {provider.oauth.reason}
            </span>
          )}
          {unsupported.length === 0 ? null : (
            <span className="text-xs text-muted-foreground">
              Not yet: {unsupported.map((candidate) => candidate.name).join(', ')}.
            </span>
          )}
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <label htmlFor="credential-name" className="font-medium">
          Key name
        </label>
        <Input
          id="credential-name"
          placeholder={draft.kind === 'provider' ? 'work-account' : 'github-pat'}
          value={draft.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </div>

      {draft.kind === 'provider' && provider !== undefined ? (
        provider.fields.map((field) => (
          <div key={field.name} className="flex flex-col gap-1">
            <label htmlFor={`credential-config-${field.name}`} className="font-medium">
              {field.label}
              {field.required ? '' : ' (optional)'}
            </label>
            <Input
              id={`credential-config-${field.name}`}
              className="font-mono"
              placeholder={field.placeholder ?? ''}
              value={draft.config[field.name] ?? ''}
              onChange={(event) => onChange({ config: { ...draft.config, [field.name]: event.target.value } })}
            />
            <span className="text-xs text-muted-foreground">{field.help}</span>
          </div>
        ))
      ) : draft.kind === 'mcp' ? (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor="credential-mcp" className="font-medium">
              MCP id
            </label>
            <Input
              id="credential-mcp"
              className="font-mono"
              placeholder="github"
              value={draft.mcpId}
              onChange={(event) => onChange({ mcpId: event.target.value })}
            />
            <span className="text-xs text-muted-foreground">
              The server id this key works for. Servers with the same id in the MCP tab are offered this key.
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="credential-note" className="font-medium">
              Note
            </label>
            <Input
              id="credential-note"
              placeholder="Personal token, expires with the org"
              value={draft.note}
              onChange={(event) => onChange({ note: event.target.value })}
            />
          </div>
        </>
      ) : (
        <span className="text-xs text-muted-foreground">{hintOf(draft.kind)}</span>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor="credential-value" className="font-medium">
          {draft.kind === 'provider' && provider?.login.kind === 'api-key' ? provider.login.keyLabel : 'Key'}
        </label>
        <Input
          id="credential-value"
          type="password"
          autoComplete="off"
          className="font-mono"
          value={draft.value}
          onChange={(event) => onChange({ value: event.target.value })}
        />
        <span className="text-xs text-muted-foreground">
          Stored once and never shown again. The key is checked against the provider before it is saved.
        </span>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor="credential-expiry" className="font-medium">
          Expiration date
        </label>
        <div className="flex items-center gap-2">
          <Input
            id="credential-expiry"
            type="date"
            className="w-fit"
            value={draft.expiresOn}
            onChange={(event) => onChange({ expiresOn: event.target.value })}
          />
          <span className="text-xs text-muted-foreground">Leave empty for a key that does not expire.</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || !isComplete(draft, providers)}>
          Add credential
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/**
 * The keys this user owns, in three kinds: a provider key names the provider it reaches and the settings that provider
 * needs, an MCP key names the server it answers for, and a GitHub token is delivered to containers. All are written
 * here and never read back.
 */
export function CredentialsPage() {
  const [credentials, setCredentials] = useState<Credential[] | null>(null)
  const [providers, setProviders] = useState<readonly ProviderDescriptor[]>([])
  const [selection, setSelection] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [nonce, setNonce] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([listCredentials(), listProviders()]).then(
      ([loaded, catalog]) => {
        if (cancelled) return
        setCredentials(loaded)
        setProviders(catalog)
        setError(null)
      },
      (failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'the credentials failed to load')
      },
    )

    return () => {
      cancelled = true
    }
  }, [nonce])

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    try {
      await action()
      setError(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the credential could not be saved')
    } finally {
      setBusy(false)
      setNonce((value) => value + 1)
    }
  }

  const submit = (): void => {
    if (draft === null || !isComplete(draft, providers)) return

    void run(async () => {
      const saved = await createCredential(toInput(draft))
      setDraft(null)
      setSelection(saved.id)
    })
  }

  const select = (id: string | null): void => {
    setSelection(id)
    setDraft(id === NEW_SELECTION ? emptyDraft('provider', firstSupported(providers)?.id ?? '') : null)
  }

  const providerName = (id: string | null): string =>
    providers.find((candidate) => candidate.id === id)?.name ?? id ?? ''

  return (
    <div className="flex flex-col gap-4 text-sm">
      <p className="max-w-3xl text-muted-foreground">
        Provider, MCP and GitHub keys are stored once and never shown again. Add a key on the right, or select one to see its
        metadata.
      </p>
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {credentials === null ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner /> Loading credentials…
        </p>
      ) : (
        <MasterDetail
          listLabel="Credentials"
          newLabel="New credential"
          items={credentials.map((credential) => ({
            id: credential.id,
            name: credential.name,
            detail: `${credential.provider === null ? kindLabel(credential.kind) : providerName(credential.provider)} · ${expiryLabel(credential)}`,
          }))}
          selection={selection}
          onSelect={select}
          emptyText="No credentials yet."
          renderDetail={(item) => {
            const credential = credentials.find((candidate) => candidate.id === item?.id)
            if (draft !== null) {
              return (
                <DraftForm
                  draft={draft}
                  providers={providers}
                  busy={busy}
                  onChange={(next) => setDraft((current) => (current === null ? current : { ...current, ...next }))}
                  onSubmit={submit}
                  onCancel={() => select(null)}
                />
              )
            }
            return credential === undefined ? null : (
              <CredentialRow
                credential={credential}
                providerName={providerName(credential.provider)}
                busy={busy}
                onDelete={() => {
                  setSelection(null)
                  void run(async () => await deleteCredential(credential.id))
                }}
              />
            )
          }}
        />
      )}
    </div>
  )
}
