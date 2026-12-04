import type { EnvironmentListing } from '../../lib/environment-api.ts'
import { Button } from '../ui/button.tsx'

/**
 * Where a conversation with no project runs. A project decides for its own conversations, so this is asked only when the
 * user started one outside a project, and "nowhere" is a real answer: the conversation works, it just has no shell or
 * files, because it runs on no container at all.
 */
export function RunInPicker({
  environments,
  loading,
  onPick,
  onCancel,
}: {
  environments: readonly EnvironmentListing[]
  loading: boolean
  /** `null` is Nowhere. */
  onPick: (environmentId: string | null) => void
  onCancel: () => void
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" role="presentation">
      <dialog
        open
        aria-label="Where the conversation runs"
        className="static m-0 flex w-full max-w-sm flex-col gap-3 rounded-lg border bg-background p-4 text-foreground shadow-lg"
      >
        <div className="flex flex-col gap-1">
          <h2 className="font-medium">Run in</h2>
          <p className="text-sm text-muted-foreground">
            This conversation has no project, so it needs a place of its own. Pick one, or run it with no environment.
          </p>
        </div>

        {loading ? <p className="text-sm text-muted-foreground">Loading environments…</p> : null}
        <ul className="flex flex-col gap-1">
          {environments.map((environment) => (
            <li key={environment.id}>
              <button
                type="button"
                onClick={() => onPick(environment.id)}
                className="flex w-full flex-col items-start gap-0.5 rounded-md border p-3 text-left text-sm hover:bg-muted/50"
              >
                <span className="font-medium">{environment.name}</span>
                <span className="text-xs text-muted-foreground">{environment.folder}</span>
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              onClick={() => onPick(null)}
              className="flex w-full flex-col items-start gap-0.5 rounded-md border border-dashed p-3 text-left text-sm hover:bg-muted/50"
            >
              <span className="font-medium">Nowhere</span>
              <span className="text-xs text-muted-foreground">
                Only the tools that need no container: web, todo, projects.
              </span>
            </button>
          </li>
        </ul>

        <div className="flex justify-end">
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </dialog>
    </div>
  )
}
