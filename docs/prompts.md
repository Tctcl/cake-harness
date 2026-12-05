# Prompts and context

Status: **proposed**. This describes how the prompt should be built; the current implementation is two prose blobs, a
per-turn reminder and 21 tool descriptions.

## Where it is today

| Surface | Location | Size |
| --- | --- | --- |
| app system prompt | `apps/backend/src/agents/base-prompt.ts` | 1,753 characters |
| sub agent prompt | same file | 553 characters |
| Plan instructions | `agents/defaults.ts` | 350 characters |
| Explore instructions | `agents/global-defaults.ts` | 287 characters |
| Build instructions | `agents/defaults.ts` | 1,304 characters, ≈326 tokens — the Builder charter |
| turn reminder | `agents/turn-reminder.ts` | ≈2.5–3.2k characters for a fully granted agent |
| tool descriptions | `capabilities/*.ts`, `delegations/delegate.ts` | 4,237 across 21 tools; four tools are one sentence each |

Two things are already right and should not be lost: the reminder's stable/volatile split with its digest, and the
harness-run checks behind `todo_complete`.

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
