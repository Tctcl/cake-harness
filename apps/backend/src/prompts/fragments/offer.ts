/**
 * L4, the offer: what this agent can use on this turn. It is the only layer whose text is a skeleton — the reminder
 * names live grants, so every block here is a label with one slot the caller fills from the rows it read. The sections
 * are separate fragments because they are dropped independently: an agent with no skills must not pay for the word.
 *
 * Tool *descriptions* are not here (they travel as tool schemas, see `docs/prompts.md`), and neither is the repository's
 * checks line, which `capabilities/repo-checks.ts` renders from the file it read.
 */
import { defineFragment } from '../fragment.js'
import type { PromptFragment } from '../fragment.js'

export const offerInstructions = defineFragment(
  'offer.instructions',
  'L4',
  `Instructions
{instructions}`,
)

export const offerTool = defineFragment('offer.tool', 'L4', `{name} ({purpose})`)

export const offerTools = defineFragment('offer.tools', 'L4', `Tools: {tools}`)

export const offerSubagent = defineFragment(
  'offer.subagent',
  'L4',
  `{name} ({id}){purpose}
  default model {model}; allowed models {models}`,
)

export const offerSubagents = defineFragment(
  'offer.subagents',
  'L4',
  `Sub agents for delegate (id as subagentId; omit the model unless another is genuinely better):
{subagents}`,
)

/** A skill whose description is empty is named and no more: there is nothing else to say about it. */
export const offerSkill = defineFragment('offer.skill', 'L4', `{name}`)

export const offerSkillDescribed = defineFragment('offer.skill.described', 'L4', `{name} ({description})`)

export const offerSkills = defineFragment('offer.skills', 'L4', `Skills: {skills}`)

/**
 * The container's own account of itself. The agent otherwise learns these by failing — an unreachable network, a
 * `sudo` that silently needs a password, a toolchain someone thought was installed — and each wrong guess costs a turn.
 * Each line is its own fragment because each is dropped on its own when the manifest says nothing about it.
 */
export const offerEnvironment = defineFragment('offer.environment', 'L4', `Environment: {facts}`)

export const offerEnvironmentPresent = defineFragment('offer.environment.present', 'L4', `Installed: {present}`)

export const offerEnvironmentAbsent = defineFragment('offer.environment.absent', 'L4', `Not installed: {absent}`)

/** The one fact that explains a command which worked earlier and is missing now: said before the agent guesses. */
export const offerEnvironmentRestored = defineFragment(
  'offer.environment.restored',
  'L4',
  `Restored since your last message: the container was recreated for its image, so everything installed in /usr is gone. Reinstall what you need; /home/dev survived.`,
)

export const offerEnvironmentPersistence = defineFragment(
  'offer.environment.persistence',
  'L4',
  `Persistence: /home/dev survives a container recreate; packages installed in /usr do not.`,
)

/**
 * The whole offer when nothing it names has changed. The full account is still in the conversation, in the turn that
 * carried it, so repeating it would only re-buy tokens the provider has already charged for.
 */
export const offerUnchanged = defineFragment(
  'offer.unchanged',
  'L4',
  `Unchanged since your last turn: {counts}. The full account is in the turn that carried it.`,
)

export const offerFragments: readonly PromptFragment[] = Object.freeze([
  offerInstructions,
  offerTools,
  offerTool,
  offerSubagents,
  offerSubagent,
  offerSkills,
  offerSkill,
  offerSkillDescribed,
  offerEnvironment,
  offerEnvironmentPresent,
  offerEnvironmentAbsent,
  offerEnvironmentRestored,
  offerEnvironmentPersistence,
  offerUnchanged,
])
