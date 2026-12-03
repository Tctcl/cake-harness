import { ChevronDownIcon } from 'lucide-react'

import { useNarrowScreen } from '../../lib/use-narrow-screen.ts'
import { Button } from '../ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx'
import type { SectionId } from './sections.ts'
import { SECTIONS, sectionOf } from './sections.ts'

/**
 * What the settings window calls itself.
 *
 * On a wide screen the sections are a column beside the content, so the title is just the word. On a phone that column is
 * gone and there is no space for a row of buttons either, so the title becomes the way to switch: the section's name with
 * its icon, opening the list of the others.
 */
export function SettingsSectionMenu({
  section,
  onSelect,
}: {
  /** The section on show. */
  section: SectionId
  onSelect: (section: SectionId) => void
}) {
  const narrow = useNarrowScreen()
  const current = sectionOf(section)
  const Icon = current.icon

  if (!narrow) return <>Settings</>

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="-ml-2">
          <Icon aria-hidden />
          {current.label}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuRadioGroup
          value={section}
          onValueChange={(value) => {
            // The menu only ever offers ids from the table, so an unknown value is not a section to switch to.
            const chosen = SECTIONS.find((candidate) => candidate.id === value)
            if (chosen !== undefined) onSelect(chosen.id)
          }}
        >
          {SECTIONS.map((candidate) => (
            <DropdownMenuRadioItem key={candidate.id} value={candidate.id}>
              <candidate.icon aria-hidden />
              {candidate.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
