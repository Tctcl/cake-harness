import { describe, expect, it } from 'vitest'

import { SKILL_TOOL_NAME, SKILLS_EXTENSION, createSkillsExtension } from './skills.js'
import type { GrantedSkill } from './skills.js'

const RELEASE_NOTES: GrantedSkill = {
  name: 'release-notes',
  description: 'Write the changelog entry for a release. Group by workspace.',
  body: '# Release notes\n\nOne line per user-visible change, scoped by workspace.',
}

const EMPTY: GrantedSkill = { name: 'empty', description: 'Nothing written down yet.', body: '   ' }

const toolOf = (skills: readonly GrantedSkill[]) => {
  const extension = createSkillsExtension(skills)
  const tool = extension.tools?.[0]
  if (tool === undefined) throw new Error('the skills extension offers no tool')

  return tool
}

describe('the skills extension', () => {
  it('is one extension with one tool, named so the reminder and the tool agree', () => {
    const extension = createSkillsExtension([RELEASE_NOTES])

    expect(extension.name).toBe(SKILLS_EXTENSION)
    expect(extension.tools?.map((tool) => tool.name)).toEqual([SKILL_TOOL_NAME])
  })

  it('names the granted skills in the description, so the model knows what it may load', () => {
    const description = toolOf([RELEASE_NOTES, EMPTY]).description ?? ''

    expect(description).toContain('release-notes: Write the changelog entry for a release.')
    expect(description).toContain('empty: Nothing written down yet.')
  })

  it('hands over the body, which is the part the reminder does not carry', async () => {
    const result = await toolOf([RELEASE_NOTES]).execute({ name: 'release-notes' }, {} as never, {} as never)

    expect(result).toEqual({ output: [{ type: 'text', text: RELEASE_NOTES.body }] })
  })

  it('refuses a name this agent was not granted, and says what it has', async () => {
    const result = await toolOf([RELEASE_NOTES]).execute({ name: 'deploy' }, {} as never, {} as never)

    expect(result).toEqual({
      output: [{ type: 'text', text: 'This agent has no skill named "deploy". Available: release-notes.' }],
      isError: true,
    })
  })

  it('only offers the granted names as arguments', () => {
    const parameters = toolOf([RELEASE_NOTES]).parameters as { properties: { name: { enum: string[] } } }

    expect(parameters.properties.name.enum).toEqual(['release-notes'])
  })

  it('answers a skill with no body with its description rather than nothing at all', async () => {
    const result = await toolOf([EMPTY]).execute({ name: 'empty' }, {} as never, {} as never)

    expect(result).toEqual({
      output: [{ type: 'text', text: 'The skill "empty" has no instructions yet. Nothing written down yet.' }],
    })
  })
})
