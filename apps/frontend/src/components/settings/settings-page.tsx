import { Suspense, lazy } from 'react'
import type { ComponentType } from 'react'

import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { AccountSection } from './account-section.tsx'
import { AgentsPromptsSection } from './agents-prompts-section.tsx'
import { ApplicationSection } from './application-section.tsx'
import { AppearanceSection } from './appearance-section.tsx'
import { McpPage } from './mcp-page.tsx'
import { SharedLinksPage } from './shared-links-page.tsx'
import { SshSection } from './ssh-section.tsx'
import type { Section, SectionId } from './sections.ts'
import { SECTIONS, sectionOf } from './sections.ts'

type Panel = ComponentType<Record<string, never>>

/**
 * Settings → Providers belongs to the provider-accounts work, which lands on its own branch. This page renders that
 * component when it is present and nothing when it is not, so neither branch has to edit this file to merge: the glob is
 * resolved at build time, and a module that does not exist simply contributes no key.
 */
const providerModules = import.meta.glob('./providers-page.tsx')

const ProvidersPanel: Panel | null = (() => {
  const load = providerModules['./providers-page.tsx']
  if (load === undefined) return null

  return lazy(async () => {
    const module = (await load()) as { default?: unknown }
    const candidate = module.default

    return { default: typeof candidate === 'function' ? (candidate as Panel) : () => null }
  })
})()

function SectionBody({ section }: { section: Section }) {
  switch (section.id) {
    case 'account':
      return <AccountSection />
    case 'providers':
      return ProvidersPanel === null ? null : (
        <Suspense fallback={<p className="text-muted-foreground">Loading providers…</p>}>
          <ProvidersPanel />
        </Suspense>
      )
    case 'mcp':
      return <McpPage />
    case 'ssh':
      return <SshSection />
    case 'agents':
      return <AgentsPromptsSection />
    case 'appearance':
      return <AppearanceSection />
    case 'application':
      return <ApplicationSection />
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
 * What belongs to one workspace — its agents, environment, providers and projects — stays in the workspace window. The
 * MCP servers are here rather than there because they are described once for the install, with a per-workspace enable
 * list on each server.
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
