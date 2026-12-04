import type { WorkspaceSummary } from '../../lib/chat-api.ts'
import { WorkspaceProfiles } from './workspace-profiles.tsx'

/** The delegation-only profiles of one workspace. */
export function WorkspaceSubagents({
  workspace,
  onOpenProviders,
  onOpenAgents,
}: {
  workspace: WorkspaceSummary
  onOpenProviders: () => void
  onOpenAgents: () => void
}) {
  return (
    <WorkspaceProfiles
      kind="subagent"
      workspace={workspace}
      onOpenProviders={onOpenProviders}
      onOpenAgents={onOpenAgents}
    />
  )
}
