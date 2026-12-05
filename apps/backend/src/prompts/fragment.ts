/**
 * One piece of prompt text, named. A fragment is the unit the registry measures and the feature work will toggle, so it
 * is deliberately small: one paragraph, one label, one block skeleton, never a whole prompt. The text itself may carry
 * `{slot}`s (see `compose.ts`), which is how a fragment stays text-only while an instruction body, a tool list or a
 * measured uptime arrives from the caller.
 */

/**
 * The layer a fragment belongs to, as `docs/prompts.md` numbers them. A layer is one cadence and one budget, so it is
 * what a measured length is compared against. Only L0 (contract), L3 (memory) and L4 (offer) carry shipped text today.
 */
export type PromptLayer = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6' | 'L7' | 'L8'

export interface PromptFragment {
  /** Stable key, `area.name`, unique across the registry; `explain` and the feature rows will cite it. */
  readonly id: string
  readonly layer: PromptLayer
  /** The text. Pure text: no clock, no counter, no randomness — anything that moves arrives as a slot value. */
  readonly text: string
  /**
   * Feature ids that must be on for this fragment to be rendered. Empty for every fragment this issue ships; it is part
   * of the type now so a feature does not have to reshape the registry, `compose` and every call site later.
   */
  readonly requires: readonly string[]
  /** Alternative fragment ids keyed by feature state, so a feature can swap text instead of duplicating a paragraph. */
  readonly substitutes: Readonly<Record<string, string>>
}

/** The id shape: an area, then what it says. Regex-checked when the fragment is defined, so a typo fails at import. */
const ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+$/

/**
 * Build one frozen fragment. `requires` and `substitutes` default to "always, as written", which is every fragment
 * shipped today, so a text file stays a list of texts and a paragraph never re-declares the empty case.
 */
export const defineFragment = (
  id: string,
  layer: PromptLayer,
  text: string,
  extras: {
    readonly requires?: readonly string[]
    readonly substitutes?: Readonly<Record<string, string>>
  } = {},
): PromptFragment => {
  if (!ID_PATTERN.test(id)) throw new Error(`the prompt fragment id ${id} is not area.name`)
  if (text.trim() === '') throw new Error(`the prompt fragment ${id} is empty`)

  return Object.freeze({
    id,
    layer,
    text,
    requires: Object.freeze([...(extras.requires ?? [])]),
    substitutes: Object.freeze({ ...extras.substitutes }),
  })
}
