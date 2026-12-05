import { readdirSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { compose, render } from './compose.js'
import { APP_SYSTEM_PROMPT_FRAGMENTS, fragment, REGISTRY, SUBAGENT_SYSTEM_PROMPT_FRAGMENTS } from './registry.js'
import { DEFAULT_SUBAGENT_SYSTEM_PROMPT, DEFAULT_SYSTEM_PROMPT } from '../agents/base-prompt.js'

/** The text every captured render contains: the system prompts and the reminders the fixtures hold. */
const captured = (): string =>
  readdirSync(new URL('./fixtures/', import.meta.url))
    .map((name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
    .join('\n')

/** A fragment's text as a pattern: a slot stands for any value the caller filled it with. */
const asPattern = (text: string): RegExp =>
  new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{[a-z][a-z0-9.]*\\\}/g, '[\\s\\S]+?'))

const slotsOf = (text: string): readonly string[] => [...text.matchAll(/\{([a-z][a-z0-9.]*)\}/g)]
  .flatMap((match) => (match[1] === undefined ? [] : [match[1]]))

describe('the registry', () => {
  it('knows every fragment by one unique id', () => {
    const ids = REGISTRY.map((entry) => entry.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(fragment(id).id).toBe(id)
  })

  it('is frozen, so no renderer can edit the text it renders', () => {
    expect(Object.isFrozen(REGISTRY)).toBe(true)
    for (const entry of REGISTRY) {
      expect(Object.isFrozen(entry)).toBe(true)
      expect(Object.isFrozen(entry.requires)).toBe(true)
      expect(Object.isFrozen(entry.substitutes)).toBe(true)
    }
  })

  it('refuses an id it does not have, instead of rendering nothing', () => {
    expect(() => fragment('offer.nonexistent')).toThrow('no prompt fragment is registered as offer.nonexistent')
  })

  it('renders every fragment from its own declared slots and nothing else', () => {
    for (const entry of REGISTRY) {
      const slots = slotsOf(entry.text)
      const values = Object.fromEntries(slots.map((slot) => [slot, `<${slot}>`]))
      const rendered = render(entry, values)
      // The slots are the only braces the text may carry: a stray one would be a sentence the model reads verbatim.
      expect(rendered).not.toMatch(/\{[a-z][a-z0-9.]*\}/)
      for (const slot of slots) expect(rendered).toContain(`<${slot}>`)
    }
  })

  it('ships only text the prompt actually sends', () => {
    // A fragment nothing renders is a paragraph pretending to be part of the prompt: the fixtures are what a turn
    // really carries, so every registered text has to appear in one of them.
    const text = captured()
    for (const entry of REGISTRY) expect(asPattern(entry.text).test(text)).toBe(true)
  })

  it('is what the two shipped system prompts are composed from', () => {
    // The settings row defaults to the registry's own order, not to a copy of the words.
    expect(DEFAULT_SYSTEM_PROMPT).toBe(compose(APP_SYSTEM_PROMPT_FRAGMENTS).text)
    expect(DEFAULT_SUBAGENT_SYSTEM_PROMPT).toBe(compose(SUBAGENT_SYSTEM_PROMPT_FRAGMENTS).text)
  })
})
