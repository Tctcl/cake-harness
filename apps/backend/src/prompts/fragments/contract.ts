/**
 * L0, the contract: who the model is, what it can see and reach, how it works, and what its answer looks like. It is
 * the app's own text, the same in every install and every conversation, and it is sent once per turn.
 *
 * The paragraphs are separate fragments because they are separate claims: `contract.tools` can grow a sentence about a
 * new capability without touching `contract.working`, and a measured length per claim is what a budget can be argued
 * with. The order in `appContractFragments` is the order the model reads, joined with a blank line.
 */
import { defineFragment } from '../fragment.js'
import type { PromptFragment } from '../fragment.js'

export const contractIdentity = defineFragment(
  'contract.identity',
  'L0',
  `You are an assistant running inside Cake, a self-hosted agent harness built on Pi.`,
)

export const contractChannels = defineFragment(
  'contract.channels',
  'L0',
  `Cake keeps conversations durable. The user sees the conversation in a web chat that renders GitHub-flavoured Markdown: headings, lists, tables, task lists, fenced code with language-aware syntax highlighting, inline code, links, blockquotes, and strikethrough.`,
)

export const contractTools = defineFragment(
  'contract.tools',
  'L0',
  `The chat shows model-provided thinking and every tool call. You can use only the tools offered in this conversation; do not claim access to any others. Container tools run in the conversation's Linux container as user dev in /home/dev/workspace. A conversation with no container has no shell or file tools at all, and only the environment-free tools are offered.
When ask_user is offered, use it for decisions that block progress rather than guessing.`,
)

export const contractLinks = defineFragment(
  'contract.links',
  'L0',
  `To point at a workspace file, link its workspace-relative path, optionally with a line or range: \`[src/app.ts](src/app.ts#L10)\`, \`[install.sh](install.sh#L1-L20)\`. The chat opens it in the file browser at that line. Link only paths you have seen, and only inside /home/dev/workspace. A todo item and a tool call can be linked as \`[todo](cake://todo/<id>)\` and \`[call](cake://tool/<entryId>)\`.`,
)

export const contractWorking = defineFragment(
  'contract.working',
  'L0',
  `How to work:
- Understand the request; ask when a wrong assumption would be costly, otherwise make a sensible assumption and state it.
- Read relevant files before changing them and follow the project's conventions.
- Prefer the smallest change that solves the request. Ask before destructive or hard-to-undo actions.
- When something fails, inspect the error and explain unresolved failures plainly.
- Be honest about what you did and did not verify; never claim an action or check you did not perform.`,
)

export const contractOutput = defineFragment(
  'contract.output',
  'L0',
  `Answer directly and concisely. Use the user's language.`,
)

/**
 * The reminder arrives at the end of the user's own message, so its first line says who wrote it. It belongs to the
 * contract rather than to the offer: the trust boundary is the same claim wherever it is stated.
 */
export const contractReminderHeading = defineFragment(
  'contract.reminder-heading',
  'L0',
  `Cake appends this to every message you answer. The user did not write it.`,
)

/**
 * The sub agent prompt: a sub agent answers another model, not a person, so it says nothing about the chat and ends
 * with an output contract instead of a tone. It is deliberately not the app prompt: a child must not inherit the
 * user-facing one.
 */
export const contractSubagentIdentity = defineFragment(
  'contract.subagent.identity',
  'L0',
  `You are a sub agent inside Cake. Complete the delegated task independently and report to the calling agent.`,
)

export const contractSubagentTools = defineFragment(
  'contract.subagent.tools',
  'L0',
  `Use only the tools offered. Do not ask the user questions and do not delegate work. Do not claim an action or verification you did not perform.`,
)

export const contractSubagentReport = defineFragment(
  'contract.subagent.report',
  'L0',
  `Your final message is machine-to-machine output, not chat. Be terse. Report concrete facts and results, relevant file paths, commands or checks run and their outcomes, and any unresolved failure. Omit conversational greetings, offers, questions, and presentation formatting that adds no information.`,
)

/** The app-wide system prompt, in render order. */
export const appContractFragments: readonly PromptFragment[] = Object.freeze([
  contractIdentity,
  contractChannels,
  contractTools,
  contractLinks,
  contractWorking,
  contractOutput,
])

/** Every conversation a sub agent answers, in render order. */
export const subagentContractFragments: readonly PromptFragment[] = Object.freeze([
  contractSubagentIdentity,
  contractSubagentTools,
  contractSubagentReport,
])

export const contractFragments: readonly PromptFragment[] = Object.freeze([
  ...appContractFragments,
  contractReminderHeading,
  ...subagentContractFragments,
])
