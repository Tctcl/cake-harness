import { FingerprintIcon, KeyRoundIcon, LinkIcon, SettingsIcon, UserIcon } from 'lucide-react'
import type { ComponentType } from 'react'

export type SectionId = 'application' | 'credentials' | 'ssh-keys' | 'shared-links' | 'user'

export interface Section {
  readonly id: SectionId
  readonly label: string
  readonly icon: ComponentType<{ className?: string }>
  readonly title: string
  readonly description: string
}

/**
 * Every section of the settings window, in the order they are offered. The page renders the chosen one and the window's
 * title switches between them, so both read this one table rather than keeping their own copy.
 */
export const SECTIONS = [
  {
    id: 'application',
    label: 'Application settings',
    icon: SettingsIcon,
    title: 'Application settings',
    description: 'How Cake looks in this browser, the global prompts ordinary agents and sub agents start from, and the web search backend.',
  },
  {
    id: 'credentials',
    label: 'Credentials',
    icon: KeyRoundIcon,
    title: 'Credentials',
    description:
      'Your provider, MCP, GitHub and web search keys. A provider key is checked against its provider, then linked to a workspace on its Providers tab.',
  },
  {
    id: 'ssh-keys',
    label: 'SSH keys',
    icon: FingerprintIcon,
    title: 'SSH keys',
    description: 'Public keys authorize SSH access to your workspace containers.',
  },
  {
    id: 'shared-links',
    label: 'Shared links',
    icon: LinkIcon,
    title: 'Shared links',
    description:
      'Links you handed out. Each one opens exactly what it was created for, without a session, until it expires or you revoke it.',
  },
  {
    id: 'user',
    label: 'Account',
    icon: UserIcon,
    title: 'Account',
    description: 'Who you are signed in as, your password and your second factor.',
  },
] as const satisfies readonly Section[]

/** The section an id names, falling back to the first one so callers never have to handle a missing section. */
export const sectionOf = (id: SectionId): Section => SECTIONS.find((candidate) => candidate.id === id) ?? SECTIONS[0]
