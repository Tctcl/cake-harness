import type { Artifact } from '../../lib/artifact-api.ts'
import { formatArtifactSize } from '../../lib/artifact-api.ts'
import type { ScopeChoice } from '../../lib/share-scope.ts'
import { Label } from '../ui/label.tsx'

/** The choices one link carries, as checkboxes: the messages are not among them, because they are always part of a share. */
export function ShareScopeFields({
  choice,
  onChange,
  artifacts,
  prefix,
}: {
  choice: ScopeChoice
  onChange: (next: ScopeChoice) => void
  /** The files this conversation sent; each one can be left out of a link that carries files at all. */
  artifacts: readonly Artifact[]
  /** Distinguishes two editors on one page, so each label points at its own input. */
  prefix: string
}) {
  const setExcluded = (id: string, excluded: boolean): void => {
    const others = choice.excludedArtifactIds.filter((candidate) => candidate !== id)

    onChange({ ...choice, excludedArtifactIds: excluded ? [...others, id] : others })
  }

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">What the link shows</legend>
      <p className="text-xs text-muted-foreground">
        The messages are always included: your lines and the agent's answers, as text. Everything else is your choice,
        and the link can only show what is ticked here.
      </p>

      <div className="flex items-start gap-2">
        <input
          id={`${prefix}-tool-calls`}
          type="checkbox"
          className="mt-0.5 size-4"
          checked={choice.toolCalls}
          onChange={(event) => onChange({ ...choice, toolCalls: event.target.checked })}
        />
        <div className="flex flex-col">
          <Label htmlFor={`${prefix}-tool-calls`}>Tool calls</Label>
          <span className="text-xs text-muted-foreground">
            Each call the agent made, with its arguments and its output.
          </span>
        </div>
      </div>

      <div className="flex items-start gap-2">
        <input
          id={`${prefix}-subagents`}
          type="checkbox"
          className="mt-0.5 size-4"
          checked={choice.subagents}
          onChange={(event) => onChange({ ...choice, subagents: event.target.checked })}
        />
        <div className="flex flex-col">
          <Label htmlFor={`${prefix}-subagents`}>Sub agents and their transcripts</Label>
          <span className="text-xs text-muted-foreground">
            The sub agents this conversation started, and what each of them said.
          </span>
        </div>
      </div>

      <div className="flex items-start gap-2">
        <input
          id={`${prefix}-artifacts`}
          type="checkbox"
          className="mt-0.5 size-4"
          checked={choice.artifacts}
          onChange={(event) => onChange({ ...choice, artifacts: event.target.checked })}
        />
        <div className="flex flex-col">
          <Label htmlFor={`${prefix}-artifacts`}>Artifacts and files</Label>
          <span className="text-xs text-muted-foreground">
            The files this conversation sent, downloadable from the page.
          </span>
        </div>
      </div>

      {choice.artifacts ? (
        <div className="ml-6 flex flex-col gap-1 border-l pl-3">
          {artifacts.length === 0 ? (
            <p className="text-xs text-muted-foreground">This conversation has sent no files.</p>
          ) : (
            artifacts.map((artifact) => {
              const excluded = choice.excludedArtifactIds.includes(artifact.id)

              return (
                <label key={artifact.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={!excluded}
                    onChange={(event) => setExcluded(artifact.id, !event.target.checked)}
                  />
                  <span className="truncate">{artifact.name}</span>
                  <span className="text-xs text-muted-foreground">{formatArtifactSize(artifact.size)}</span>
                </label>
              )
            })
          )}
        </div>
      ) : null}
    </fieldset>
  )
}
