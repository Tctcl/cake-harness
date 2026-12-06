import {
  BlocksIcon,
  BoxesIcon,
  FingerprintIcon,
  HistoryIcon,
  KeyRoundIcon,
  LibraryBigIcon,
  LinkIcon,
  MessageSquareTextIcon,
  PaletteIcon,
  PlugIcon,
  SettingsIcon,
  UserIcon,
} from 'lucide-react'
import type { ComponentType } from 'react'

export type SectionId =
  | 'account'
  | 'providers'
  | 'credentials'
  | 'mcp'
  | 'environments'
  | 'ssh'
  | 'agents'
  | 'appearance'
  | 'application'
  | 'background-jobs'
  | 'shared-links'
  | 'library'

export interface Section {
  readonly id: SectionId
  readonly label: string
  readonly icon: ComponentType<{ className?: string }>
  readonly title: string
  readonly description: string
}

/**
 * Every section of the settings window, in the order they are offered. The page renders the chosen one, the window's
 * title switches it, and the address bar says which one is open — all three read this one table rather than keeping
 * their own copy.
 */
export const SECTIONS = [
  {
    id: 'account',
    label: 'Account',
    icon: UserIcon,
    title: 'Account',
    description: 'Who you are signed in as, your password and your second factor.',
  },
  {
    id: 'providers',
    label: 'Providers',
    icon: PlugIcon,
    title: 'Providers',
    description:
      'The accounts that pay for model calls, and the one list of models they add up to. An account can be a key or a sign-in; a model routes across the accounts that offer it.',
  },
  {
    id: 'credentials',
    label: 'Keys',
    icon: KeyRoundIcon,
    title: 'Keys',
    description: 'Your MCP, GitHub and web search keys. A provider key is not here: it is an account under Providers.',
  },
  {
    id: 'mcp',
    label: 'MCP',
    icon: BlocksIcon,
    title: 'MCP',
    description:
      'Model Context Protocol servers, how each one authenticates, and which projects and agents may use it.',
  },
  {
    id: 'environments',
    label: 'Environments',
    icon: BoxesIcon,
    title: 'Environments',
    description:
      'The containers a conversation runs in, and the folder each one works from. A project names one; a conversation with no project picks one when it starts.',
  },
  {
    id: 'ssh',
    label: 'SSH',
    icon: FingerprintIcon,
    title: 'SSH',
    description: 'The public keys that authorize SSH access, and the address containers are reached at.',
  },
  {
    id: 'agents',
    label: 'Agents & prompts',
    icon: MessageSquareTextIcon,
    title: 'Agents & prompts',
    description:
      'The profiles every project shares, the prompts every agent starts from, and the commit trailer agents write.',
  },
  {
    id: 'library',
    label: 'Library',
    icon: LibraryBigIcon,
    title: 'Library',
    description:
      'Agents, sub agents, skills and MCP servers published by the pantry. Installing one makes it a Cake object of your own; the Library keeps track of what it installed and when a newer version is out.',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    icon: PaletteIcon,
    title: 'Appearance',
    description: 'How Cake looks in this browser.',
  },
  {
    id: 'application',
    label: 'Application',
    icon: SettingsIcon,
    title: 'Application',
    description: 'Which web search backend agents may spend, and what runs when they do not need to think.',
  },
  {
    id: 'background-jobs',
    label: 'Background jobs',
    icon: HistoryIcon,
    title: 'Background jobs',
    description:
      'What Cake ran on its own, newest first: an automatic conversation title, the model it used, and how it ended. Rows are kept for 30 days.',
  },
  {
    id: 'shared-links',
    label: 'Shared links',
    icon: LinkIcon,
    title: 'Shared links',
    description:
      'Links you handed out. Each one opens exactly what it was created for, without a session, until it expires or you revoke it.',
  },
] as const satisfies readonly Section[]

/** The section an id names, falling back to the first one so callers never have to handle a missing section. */
export const sectionOf = (id: SectionId): Section => SECTIONS.find((candidate) => candidate.id === id) ?? SECTIONS[0]
