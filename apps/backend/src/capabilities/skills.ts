import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import type { Extension } from '@earendil-works/pi-durable'

/** A skill as a run needs it: the two lines the reminder names, and the text the tool hands over on demand. */
export interface GrantedSkill {
  readonly name: string
  readonly description: string
  readonly body: string
}

/** The extension an agent with at least one granted skill selects, and the tool the model calls to read one. */
export const SKILLS_EXTENSION = 'skills'

export const SKILL_TOOL_NAME = 'skill'

const LIMIT = 80

const purpose = (skill: GrantedSkill): string => {
  const text = skill.description.replace(/\s+/g, ' ').trim()
  if (text === '') return ''
  const sentence = text.length > LIMIT ? `${text.slice(0, LIMIT - 1).trimEnd()}…` : text

  return `: ${sentence}`
}

/**
 * A skill is instructions the agent has but has not read: its name and one line ride in the reminder, and the body is
 * loaded by a call. That is the whole of the grant — the tool is built from the rows this agent was granted, so a name
 * that is not in the enum is refused rather than looked up, and nothing here can reach an ungraded skill.
 */
export const createSkillsExtension = (skills: readonly GrantedSkill[]): Extension => {
  const names = [...new Set(skills.map((skill) => skill.name))]
  const byName = new Map(skills.map((skill) => [skill.name, skill]))
  const catalogue = skills.map((skill) => `${skill.name}${purpose(skill)}`).join('; ')

  return defineExtension({
    name: SKILLS_EXTENSION,
    tools: [
      defineTool({
        name: SKILL_TOOL_NAME,
        description: `Read the full instructions of one of this agent's skills. Available: ${catalogue}.`,
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', enum: names, description: 'The skill to load, by name' },
          },
          required: ['name'],
          additionalProperties: false,
        },
        replay: 'safe',
        async execute(args) {
          // The harness validates this plain JSON schema before execute; its static type cannot infer schema properties.
          const input = args as { readonly name?: unknown }
          const name = typeof input.name === 'string' ? input.name : ''
          const skill = byName.get(name)
          if (skill === undefined) {
            return {
              output: [{
                type: 'text' as const,
                text: `This agent has no skill named "${name}". Available: ${names.join(', ')}.`,
              }],
              isError: true,
            }
          }

          const body = skill.body.trim()
          const text = body === ''
            ? `The skill "${skill.name}" has no instructions yet.${skill.description.trim() === '' ? '' : ` ${skill.description.trim()}`}`
            : body

          return { output: [{ type: 'text' as const, text }] }
        },
      }),
    ],
  })
}
