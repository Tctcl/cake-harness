import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { ThemePicker } from './theme-picker.tsx'
import { AccountSection } from './account-section.tsx'
import { CredentialsPage } from './credentials-page.tsx'
import { SshKeysPage } from './ssh-keys-page.tsx'
import { SharedLinksPage } from './shared-links-page.tsx'
import { ApplicationSettings } from './application-settings.tsx'
import type { Section, SectionId } from './sections.ts'
import { SECTIONS, sectionOf } from './sections.ts'

function SectionBody({ section }: { section: Section }) {
  switch (section.id) {
    case 'application':
      return (
        <div className="flex max-w-prose flex-col gap-3 text-sm">
          <div className="flex items-center justify-between gap-4 rounded-md border p-4">
            <div className="flex flex-col gap-1">
              <span className="font-medium">Theme</span>
              <span className="text-muted-foreground">
                Light, dark or follow the system. Stored in this browser, applied before the first paint.
              </span>
            </div>
            <ThemePicker />
          </div>
          <ApplicationSettings />
        </div>
      )
    case 'credentials':
      return <CredentialsPage />
    case 'ssh-keys':
      return <SshKeysPage />
    case 'shared-links':
      return <SharedLinksPage />
    case 'user':
      return <AccountSection />
    default:
      return null
  }
}

/**
 * The settings window's two columns: its sections run down the left, the chosen one fills the right. The window's own
 * chrome — its title and the way out — belongs to the overlay around it.
 *
 * On a phone there is no room for the left column, so it is dropped rather than stacked: the title of the window switches
 * the section instead. The section itself is the caller's state, because that title lives in the window's header.
 *
 * What belongs to a workspace — its MCP servers, skills, environment and providers — is not here. It
 * lives behind the workspace manager, because it means nothing outside the workspace it belongs to.
 */
export function SettingsPage({
  section,
  onSectionChange,
}: {
  /** The section on show. */
  section: SectionId
  onSectionChange: (section: SectionId) => void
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

          <SectionBody section={current} />
        </div>
      </main>
    </div>
  )
}
