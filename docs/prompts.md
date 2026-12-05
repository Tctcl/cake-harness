# Prompts and context

Status: **partly implemented**. The text now lives in a fragment registry (`apps/backend/src/prompts/`, see "Where the
text lives"); the layer budgets, the feature switches and `explain` are still proposed.

## Where it is today

| Surface | Location | Size |
| --- | --- | --- |
| app system prompt | `apps/backend/src/prompts/fragments/contract.ts` | 1,753 characters |
| sub agent prompt | same file | 553 characters |
| Plan instructions | `agents/defaults.ts` | 350 characters |
| Explore instructions | `agents/global-defaults.ts` | 287 characters |
| Build instructions | `agents/defaults.ts` | 1,307 characters, ≈327 tokens — the Builder charter |
| turn reminder | `agents/turn-reminder.ts`, text in `prompts/fragments/offer.ts` | 2,755 characters for a fully granted agent |
| tool descriptions | `capabilities/*.ts`, `delegations/delegate.ts` | 4,237 across 21 tools; four tools are one sentence each |

Two things are already right and should not be lost: the reminder's stable/volatile split with its digest, and the
harness-run checks behind `todo_complete`.

## Where the text lives

The words are not in the modules that render them. Everything Cake composes at runtime is a named fragment under
`apps/backend/src/prompts/`:

```text
apps/backend/src/prompts/
  fragment.ts      the PromptFragment type and defineFragment, which freezes an entry
  registry.ts      every fragment by id, and the two shipped system prompts in render order
  compose.ts       render (one fragment, slots filled) and compose (a list -> text + provenance)
  fragments/       one file per layer, text only
    contract.ts    L0: identity, channels, tools, links, working rules, output, the reminder's
                   heading, and a sub agent's own three paragraphs
    memory.ts      L3: the label around the block the agent pinned for itself
    offer.ts       L4: the reminder's labels, block skeletons and environment lines
  fixtures/        the committed prompt text every change is diffed against
```

A fragment is `{ id, layer, text, requires, substitutes }`, frozen when it is defined. `id` is `area.name` and unique
across the registry, `layer` is one of the L-numbers in the table above, and `requires`/`substitutes` are the hooks the
feature registry (`docs/features.md`) needs; both are empty until a feature uses them, and they are in the type now so a
feature does not have to reshape every call site. `text` is the whole fragment, and it may carry `{slot}`s:

```ts
defineFragment('offer.tools', 'L4', 'Tools: {tools}')      // the caller fills it from the tools on offer
defineFragment('contract.identity', 'L0', 'You are an assistant running inside Cake…')  // no slots: the sentence is it
```

A slot is how a label stays in one place while its value — an instruction body the owner wrote, a live tool list, a
measured uptime — arrives from the code that read the rows. `render` throws on a slot it was given no value for, so a
forgotten value fails the first turn instead of reaching the model as `{tools}`. A fragment carries sentences: a
delimiter, a plural suffix, a count and the truncation of a long list (`git, node and 2 more`) stay in the code that
formats the value.

`compose` joins rendered fragments with one blank line and is a pure function of its inputs — no clock, no counter, no
random id — so the same fragments are the same bytes on every turn of every process, which is what keeps the provider's
cached prefix warm. It also returns provenance, `{ id, layer, chars, origin }` per fragment, with `chars` measured from
the rendered text rather than declared beside it. That is the account `explain` prints (`docs/features.md`).

Three things are deliberately not in the registry:

- **agent instructions** (`agents/defaults.ts`, `agents/global-defaults.ts`) are rows the owner edits, seeded per
  install. The Plan and Explore text is what those seeds write, not what the prompt renderer decides.
- **tool descriptions** (`capabilities/*.ts`, `delegations/delegate.ts`) travel with the tool's schema, which is where
  the model needs them.
- **the per-conversation freeze** (`agents/prompt-snapshot.ts`) stores whatever the registry produced; it owns no text.

`agents/base-prompt.ts` keeps its three exports — `DEFAULT_SYSTEM_PROMPT`, `DEFAULT_SUBAGENT_SYSTEM_PROMPT` and
`composeSystemAppend` — because they are what the settings row defaults to, and it now composes the first two from the
registry. `agents/turn-reminder.ts` still decides which sections exist, in what order, and whether the turn gets the
digest instead of the whole offer; every word of them comes from the registry.

The text is tested by what it says rather than by what the code does. `prompts/prompt-text.test.ts` renders the General,
Build, Plan and Explore profiles, a fully granted agent and a no-tools agent, and compares each against the committed
files in `prompts/fixtures/`. A moved word, comma or blank line is a diff in a fixture — which makes a refactor of the
prompt checkable, and makes a deliberate text change update the fixture with it. `prompts/compose.test.ts` and
`prompts/registry.test.ts` cover the renderer itself: purity, provenance, ids, and that every registered fragment is
text the prompt really sends.

## What the evidence says

- Context is finite and degrades with length (`[S-01]`, `[S-02]`). Real agent instructions average 1,723 words and
  11.9 constraints (`[S-19]`), which is the failure mode to avoid, not the target to hit.
- Context files are followed for instructions and wasted on repository overviews, at +20% cost (`[S-09]`);
  context-injection strategy moved correctness by at most 10–15 points in an equivalence-tested ablation (`[S-10]`).
  Prose is a weak lever. Mechanisms are stronger (`[S-08]`, `[S-14]`).
- Tool descriptions are load-bearing and fragile: 97.1% of 856 real descriptions have a defect (`[S-12]`), and wording
  can move a tool's usage more than tenfold (`[S-13]`).
- Verification, not knowledge, is the bottleneck (`[S-30]`): agents saturate visible tests while failing held-out ones
  (`[S-17]`), and 22.4% of sampled tasks accept a wrong patch (`[S-16]`).

Conclusion: spend complexity on mechanisms, keep standing prose small, and put a rule where the decision is made — in
a tool description or a check, rather than in a preamble.

## Layers

Each layer has one cadence and one budget. "Cadence" decides cost, so it is the first column.

| Layer | Content | Cadence | Budget |
| --- | --- | --- | --- |
| L0 contract | identity, channels, trust boundary, output contract, verification claim | once per turn, composed once | ~425 tokens |
| L1 charter | one per role/mode: Builder, Planner, Investigator, Reviewer, Verifier, Operator | once per turn | 60–330 tokens |
| L2 practices | `AGENTS.md` / `CLAUDE.md`, `.cake/instructions.md` | each turn, re-read on change | ≤ 2,000 tokens |
| L3 memory | pinned state: constraints, decisions, dead ends, next | every turn | ≤ 300 tokens |
| L4 offer | routing line, sub agents, skills, repo checks, environment, todos | every turn, digestible | ≤ 550 full / ≤ 130 digest |
| L5 carousel | re-stated prohibitions — **conditional**, see below | every turn | ~40 tokens |
| L6 tool contracts | per tool: purpose, when, when not, returns, failure, limits | every request | 25–60 each |
| L7 playbooks | skills with input/output contracts, loaded on demand | on demand | ≤ 1,500 tokens |
| L8 delegation | brief shape, report schema, verify duty | per delegation | ≤ 250 tokens |

Standing cost for a Builder conversation: ≈1,100 tokens with no practices file, up to ≈3,100 with a full one, plus
≈900 of tool descriptions.

## Principles

1. **Mechanisms before prose.** A rule that matters is a gate, a grant, a check or a budget first.
2. **Small and queryable.** Everything not needed on most turns loads on demand or is enforced outside the prompt.
3. **One rule, one place, one owner.** A sentence duplicated in two layers cannot be ablated, so it cannot be improved.
4. **Prohibitions belong in mechanisms**; where they must stay as text, re-anchor them (`[S-18]`, weak evidence — see
   the carousel note).
5. **Every "done" is a check, and every check is a proxy** (`[S-16]`, `[S-30]`).
6. **Tool descriptions are an API**: fixed shape, short, tested (`[S-12]`, `[S-13]`).
7. **Delegate across separation, not across seniority** (`[S-23]`, `[S-24]`).
8. **Change prompts against measurements** (`[S-05]`, `[S-08]`).

## Composition

The prompt is composed **once per turn** from the resolved feature set (`docs/features.md`) and reused byte-identically
across every step of that turn. Nothing volatile — a clock, a counter, a turn number, a random id — goes in L0–L2;
volatile content belongs in the reminder, which rides at the end of the user message. When L0–L2 change mid-conversation
the next turn carries one line saying so.

That replaces the per-conversation freeze in `agents/prompt-snapshot.ts`. The freeze protected the provider cache, which
caches on an exact prefix match (`[S-35]`), but it also meant a prompt could not be fixed inside a running conversation.
Composing per turn keeps the cache warm because the bytes only change when the configuration does, and a change costs
one re-write.

**Tool schemas are the exception**: a grant change takes effect at a turn boundary, and a tool is not removed while an
unresolved call to it is in the history, because some providers reject a history that references an unknown tool.

## Charters

A charter is the role's paragraph: what it may do, what it must produce, and what it must not do. Charters live in the
feature registry so they can be overridden (`docs/features.md`); the initial text ships with the role.

- **Builder** — read before write, change only what was asked, prove it with the check, git rules, report shape.
- **Planner** — investigate, ask only when the answer changes the plan, produce ordered steps naming files and checks,
  never claim to have changed a file.
- **Investigator** — read-only, findings with paths and lines, say what could not be determined.
- **Verifier** — run the check, do not fix it; may execute, may not edit; report the command, exit code and output.
- **Reviewer** — three verdicts per finding: confirmed with a quote, plausible with what would confirm it, refuted.
- **Operator** — shell and network, approvals surfaced, no repository edits by default.

## Tool descriptions

A fixed six-field shape, ordered, with a length target per tool class:

```
<purpose, one line>. Use it when <trigger>. Do not use it <anti-trigger>; <other tool> does that better.
Returns <shape>. On failure <what to do>. Limits: <numbers>.
```

The four one-line tools (`grep`, `find`, `ls`, `git`) carry no parameter descriptions today and no statement of what
they filter, which is where wrong-tool and wrong-flag calls come from. `bash` omits the routing rule (prefer `read`,
`grep`, `find`, `ls`, `edit`) and what to do while a background job runs.

## The carousel is conditional

`[S-18]` reports that omission-type constraints decay with conversation depth and that re-injecting them restores
compliance. Read in full, it is weaker than its abstract: the constraints are formatting rules, the effect is
model-specific, and the policy in that study was delivered once and never repeated — which is not how Cake works. The
carousel costs ~40 tokens per turn and is worth building only if the reminder's digest form is common in practice.
`docs/harness-telemetry.md` defines the gate: under ~10% digest turns, do not build it.

## Open questions

1. Does a five-line charter move `verification_rate` at all, or is the mechanism alone responsible? (`[S-09]` suggests
   prose is followed but buys little.)
2. Does the digest actually fire in real traffic?
3. How much of the 900 tokens of tool descriptions earns its place? `L6` is per request, so it is the most expensive prose
   in the system.
4. Does a repository-relative symbol map pay at Cake's project sizes? (`[S-11]` shows token savings on localisation,
   no correctness gain.)
