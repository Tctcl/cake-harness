/**
 * Rendering: fragments in, text out. Two functions and no state — `render` fills one fragment's slots, `compose` joins a
 * list of them and reports what each one cost. Nothing here reads a clock, a counter or a random id, so the same inputs
 * are the same bytes on every turn of every process, which is what lets a provider cache the prompt's prefix.
 */
import type { PromptFragment, PromptLayer } from './fragment.js'

/** What a fragment's `{slot}`s are filled with. A slot is a value, never text: the sentence around it is the fragment. */
export type PromptValues = Readonly<Record<string, string>>

/** The blank line between two fragments: a fragment is a paragraph or a block, and blocks are read apart. */
const SEPARATOR = '\n\n'

/** `{tools}`, `{environment.present}`: lowercase words and dots, so a stray brace in prose is not mistaken for a slot. */
const SLOT = /\{([a-z][a-z0-9.]*)\}/g

/**
 * One fragment as text, with every slot filled. Throws rather than leaving a `{slot}` in the prompt: a value the caller
 * forgot is a bug in the caller, and the model must not be the one to discover it.
 */
export const render = (fragment: PromptFragment, values: PromptValues = {}): string =>
  fragment.text.replace(SLOT, (_slot, name: string) => {
    const value = values[name]
    if (value === undefined) throw new Error(`the prompt fragment ${fragment.id} has no value for {${name}}`)

    return value
  })

/** Where a fragment's rendered text came from. Only the shipped registry exists today; overrides will add members. */
export type FragmentOrigin = 'registry'

/** What one fragment contributed: which paragraph, from which layer, how long, and from where. */
export interface FragmentProvenance {
  readonly id: string
  readonly layer: PromptLayer
  /** The rendered length in characters, measured here rather than declared beside the text. */
  readonly chars: number
  readonly origin: FragmentOrigin
}

export interface ComposedPrompt {
  /** The layers the text touches, in the order they first appear. */
  readonly layers: readonly PromptLayer[]
  readonly text: string
  readonly provenance: readonly FragmentProvenance[]
}

/**
 * A list of fragments as one text, plus the account of what made it. `explain` needs the second half and cannot
 * reconstruct it afterwards, so the render that knows the fragments reports them.
 */
export const compose = (
  fragments: readonly PromptFragment[],
  settings: { readonly values?: PromptValues } = {},
): ComposedPrompt => {
  const blocks = fragments.map((fragment) => ({ fragment, text: render(fragment, settings.values) }))
  const layers: PromptLayer[] = []
  for (const { fragment } of blocks) {
    if (!layers.includes(fragment.layer)) layers.push(fragment.layer)
  }

  return {
    layers,
    text: blocks.map((block) => block.text).join(SEPARATOR),
    provenance: blocks.map(({ fragment, text }) => ({
      id: fragment.id,
      layer: fragment.layer,
      chars: text.length,
      origin: 'registry',
    })),
  }
}
