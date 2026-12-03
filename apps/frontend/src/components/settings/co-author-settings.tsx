import { useState } from 'react'

import { updateSettings } from '../../lib/settings-api.ts'
import type { ApplicationSettings } from '../../lib/settings-api.ts'
import { Button } from '../ui/button.tsx'
import { Input } from '../ui/input.tsx'
import { Label } from '../ui/label.tsx'

/** The address a commit carries when the switch is on and no custom pair is stored; the backend holds the same one. */
const DEFAULT_CO_AUTHOR = 'Cake <364573380+Cake-harness@users.noreply.github.com>'

/** The three fields of the setting, as the settings screen reads and writes them. */
export interface CoAuthorValue {
  readonly addCoAuthor: boolean
  readonly coAuthorName: string
  readonly coAuthorEmail: string
}

/**
 * What the fields say before a request is made. The backend validates the same pair with a schema; this check is the
 * one that answers while the person is still typing, and it is deliberately the looser of the two.
 */
const problemOf = (name: string, email: string): string | null => {
  const trimmedName = name.trim()
  const trimmedEmail = email.trim()
  // A trailer value is one line with one address in it: a newline would start a second trailer, and `<>` would split it.
  if (trimmedName !== '' && /[\r\n<>]/.test(trimmedName)) return 'A name cannot contain line breaks, < or >.'
  if (trimmedName === '' || trimmedEmail === '') return 'Enter both a name and an email, or turn the custom co-author off.'
  if (!/^[^\s@]+@[^\s@]+$/.test(trimmedEmail)) return 'Enter a valid email address.'

  return null
}

/**
 * The commit trailer an install adds to the commits its agents make. The agent's shell is the only place the address is
 * ever set, so a commit a person makes in their own terminal never carries it.
 */
export function CoAuthorSettings({
  initial,
  onSaved,
}: {
  readonly initial: CoAuthorValue
  readonly onSaved: (settings: ApplicationSettings) => void
}) {
  const [addCoAuthor, setAddCoAuthor] = useState(initial.addCoAuthor)
  const [custom, setCustom] = useState(initial.coAuthorName !== '' && initial.coAuthorEmail !== '')
  const [name, setName] = useState(initial.coAuthorName)
  const [email, setEmail] = useState(initial.coAuthorEmail)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const save = async (): Promise<void> => {
    setSaved(false)
    const problem = addCoAuthor && custom ? problemOf(name, email) : null
    if (problem !== null) {
      setError(problem)

      return
    }

    setBusy(true)
    setError(null)
    try {
      const updated = await updateSettings(
        addCoAuthor
          ? {
              addCoAuthor: true,
              // Turning the custom box off clears the pair: an empty one is not a co-author, the default answers instead.
              coAuthorName: custom ? name.trim() : '',
              coAuthorEmail: custom ? email.trim() : '',
            }
          : { addCoAuthor: false },
      )
      setAddCoAuthor(updated.addCoAuthor)
      setCustom(updated.coAuthorName !== '' && updated.coAuthorEmail !== '')
      setName(updated.coAuthorName)
      setEmail(updated.coAuthorEmail)
      setSaved(true)
      onSaved(updated)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The co-author setting could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-md border p-4" aria-labelledby="co-author-heading">
      <div className="flex flex-col gap-1">
        <h2 id="co-author-heading" className="font-medium">Co-author on commits</h2>
        <p className="text-muted-foreground">
          Every commit the agent makes carries this line. A commit you make in your own terminal does not: the setting
          reaches the agent&rsquo;s shell alone, so your work stays yours.
        </p>
      </div>
      <label className="flex items-center gap-2" htmlFor="add-co-author">
        <input
          id="add-co-author"
          type="checkbox"
          className="size-4 accent-foreground"
          checked={addCoAuthor}
          onChange={(event) => {
            setAddCoAuthor(event.target.checked)
            setSaved(false)
            setError(null)
          }}
        />
        Add Cake as co-author
      </label>
      {!addCoAuthor ? null : (
        <div className="flex flex-col gap-3 border-l pl-3">
          <label className="flex items-center gap-2" htmlFor="use-custom-co-author">
            <input
              id="use-custom-co-author"
              type="checkbox"
              className="size-4 accent-foreground"
              checked={custom}
              onChange={(event) => {
                setCustom(event.target.checked)
                setSaved(false)
                setError(null)
              }}
            />
            Use a custom co-author
          </label>
          {!custom ? (
            <p className="text-muted-foreground">
              Commits carry <code className="font-mono text-xs break-all">{DEFAULT_CO_AUTHOR}</code>.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <Label htmlFor="co-author-name">Co-author name</Label>
              <Input
                id="co-author-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setSaved(false)
                }}
              />
              <Label htmlFor="co-author-email">Co-author email</Label>
              <Input
                id="co-author-email"
                type="email"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value)
                  setSaved(false)
                }}
              />
            </div>
          )}
        </div>
      )}
      {error === null ? null : <p role="alert" className="text-destructive">{error}</p>}
      {saved ? (
        <output className="text-muted-foreground">
          Saved. It applies to the next command the agent runs, with no container to restart.
        </output>
      ) : null}
      <Button type="button" size="sm" className="w-fit" disabled={busy} onClick={() => void save()}>
        Save co-author
      </Button>
    </section>
  )
}
