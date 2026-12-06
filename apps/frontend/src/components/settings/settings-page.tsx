import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { AccountSection } from './account-section.tsx'
import { AgentsPromptsSection } from './agents-prompts-section.tsx'
import { AppearanceSection } from './appearance-section.tsx'
import { ApplicationSection } from './application-section.tsx'
import { BackgroundJobsSection } from './background-jobs-section.tsx'
import { CredentialsPage } from './credentials-page.tsx'
import { EnvironmentsSection } from './environments-section.tsx'
import { LibraryPage } from './library-page.tsx'
import { McpPage } from './mcp-page.tsx'
import { ProvidersPage } from './providers-page.tsx'
import { SharedLinksPage } from './shared-links-page.tsx'
import { SshSection } from './ssh-section.tsx'
import type { Section, SectionId } from './sections.ts'
import { SECTIONS, sectionOf } from './sections.ts'

function SectionBody({
  section,
  onSectionChange,
  onOpenSshKeys,
  onOpenTerminal,
  onOpenThread,
}: {
  section: Section
  onSectionChange: (id: SectionId) => void
  onOpenSshKeys: () => void
  onOpenTerminal: (environmentId: string) => void
  onOpenThread: ((threadId: string) => void) | undefined
}) {
  switch (section.id) {
    case 'account':
      return <AccountSection />
    case 'providers':
      return <ProvidersPage />
    case 'credentials':
      return <CredentialsPage />
    case 'mcp':
      return <McpPage />
    case 'environments':
      return <EnvironmentsSection onOpenSshKeys={onOpenSshKeys} onOpenTerminal={onOpenTerminal} />
    case 'ssh':
      return <SshSection />
    case 'agents':
      return <AgentsPromptsSection onOpenProviders={() => onSectionChange('providers')} />
    case 'library':
      return <LibraryPage />
    case 'appearance':
      return <AppearanceSection />
    case 'application':
      return <ApplicationSection />
    case 'background-jobs':
      return <BackgroundJobsSection onOpenThread={onOpenThread} />
    case 'shared-links':
      return <SharedLinksPage />
    default:
      return null
  }
}

/**
 * The settings window's two columns: its sections run down the left, the chosen one fills the right. The window's own
 * chrome — its title and the way out — belongs to the overlay around it.
 *
 * On a phone there is no room for the left column, so it is dropped rather than stacked: the title of the window switches
 * the section instead. The section itself is the caller's state, because both that title and the address bar live there.
 *
 * What belongs to one project — its agents and conversations — stays on that project's page. Environments, MCP servers and
 * provider accounts are here because they are described once for the install: a project only names the environment it
 * runs in, and an agent only names the servers it may reach.
 */
export function SettingsPage({
  section,
  onSectionChange,
  onOpenSshKeys,
  onOpenTerminal,
  onOpenThread,
}: {
  /** The section on show. */
  section: SectionId
  onSectionChange: (section: SectionId) => void
  /** An environment's SSH block links here to authorize a key, because keys are install-wide. */
  onOpenSshKeys: () => void
  /** Close Settings and open a terminal tab pinned to that environment. */
  onOpenTerminal: (environmentId: string) => void
  /** Close Settings and open that conversation: a background run names one, and the name is a way back to it. */
  onOpenThread?: ((threadId: string) => void) | undefined
}) {
  const narrow = useNarrowScreen()
  const current = sectionOf(section)

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden md:flex-row">
      {/* The column of sections from `md` up; on a phone the window's title chooses instead. */}
      {narrow ? null : (
        <nav
          aria-label="Settings sections"
          className="flex shrink-0 flex-col gap-1 border-b bg-sidebar p-2 text-sidebar-foreground md:w-64 md:border-r md:border-b-0"
        >
          {SECTIONS.map((candidate) => {
            const Icon = candidate.icon

            return (
              <button
                key={candidate.id}
                type="button"
                aria-current={candidate.id === section ? 'page' : undefined}
                onClick={() => onSectionChange(candidate.id)}
                className={`flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground ${
                  candidate.id === section ? 'bg-sidebar-accent text-sidebar-accent-foreground' : ''
                }`}
              >
                <Icon className="size-4" />
                {candidate.label}
              </button>
            )
          })}
        </nav>
      )}

      <main className="min-w-0 flex-1 overflow-y-auto" aria-label={current.title}>
        <div className="flex flex-col gap-4 p-4 md:p-6">
          <header className="flex flex-col gap-1">
            <h1 className="text-lg font-semibold">{current.title}</h1>
            <p className="text-sm text-muted-foreground">{current.description}</p>
          </header>

          <SectionBody
            section={current}
            onSectionChange={onSectionChange}
            onOpenSshKeys={onOpenSshKeys}
            onOpenTerminal={onOpenTerminal}
            onOpenThread={onOpenThread}
          />
        </div>
      </main>
    </div>
  )
}
