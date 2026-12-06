# The agent model: agent, mode, child

Status: **proposed**. Replaces the inherited Build / Plan / Explore taxonomy and the `work | verify` delegation flag.

## The problem with the current model

An agent is a profile — grants, instructions, model — and Plan and Explore are separate profiles whose *grants* are
also their *role*. Two consequences:

1. Switching to Plan switches the conversation's agent (`threads/agent-switch.ts`). The history stays, but the identity
   changes with it — instructions, model and grants — so "plan this, then build it" is two agents taking turns, and
   going back to Build is a second manual switch rather than the end of a plan.
2. Every new posture — review, operate, research — needs a new seeded agent, because role and grant set are welded
   together.

The taxonomy was inherited from another harness rather than designed; nothing about Build, Plan or Explore is fixed.

## Three concepts, one job each

| Concept | Decides | Lifetime |
| --- | --- | --- |
| agent | identity: grants, charter, feature overrides | the conversation |
| mode | posture: what it may do and must produce this turn | the turn, switchable |
| child | context: a separate conversation with its own window | the delegation |

The rule that decides every case:

> A posture that needs what the agent already knows is a **mode**. A posture whose value is *not knowing* what the
> agent already believes is a **child**.

Planning has that need, so plan is a mode. Independent verification does not, so review and verify are children.

## Modes

| Mode | Grant ceiling | Loop primitive | Output |
| --- | --- | --- | --- |
| answer | none | single call | answer |
| investigate | read, search, git, fetch | ReAct | findings with paths and lines |
| plan | read, search, git, fetch | plan-execute (plan half) | ordered steps, files, checks, open questions |
| build | read, write, shell | generate-test-repair | diff + check result |
| review | read, search, git, fetch | ReAct + verdicts | confirmed / plausible / refuted |
| operate | shell, net | ReAct with approvals | what ran, what it returned, what changed |

Two properties make modes safe:

1. **A mode only narrows.** The effective grants are `agent grants ∩ mode ceiling`. A prompt cannot widen them, and
   neither can a mode change requested by the model. Leaving a mode restores what the agent had, never more.
2. **A mode is visible.** Every turn records its mode, the transcript shows it, and a change is an event.

Plan mode ends in an approval: the plan is produced, the turn ends, and approving continues in `build` **in the same
conversation**. No edits in the turn that produced the plan.

### Not the permission mode

The Ask / YOLO switch (`permissionMode`) is a different axis: it decides whether a granted call needs a person's
approval, not which calls are granted. The two compose — a turn in `plan` under YOLO still cannot edit — and the UI
keeps them apart: the posture is called the agent's *mode*, the switch stays *Ask / YOLO*. No mode is named `ask` for
that reason.

## Roles

Roles are data, not code paths: a grant ceiling, a charter and a loop primitive.

| Role | Default mode | Grants | Typical use |
| --- | --- | --- | --- |
| Assistant | answer | none by default | questions, no repository |
| Investigator | investigate | read | "where is X", "how does Y work" |
| Planner | plan | read | design before implementation |
| Builder | build | read, write, execute | the default coding agent |
| Reviewer | review | read | a second pair of eyes, usually a child |
| Verifier | review | read, execute, **no write** | "does this actually work" |
| Operator | operate | execute, net | deploys, logs, incidents |

The Verifier row is the cell the current model cannot express: it may run a check but not edit anything. Today `verify`
mode removes every writable tool, which also removes the ability to run a test that writes a cache file, so a
verification child cannot always verify.

## Grant axes

Four orthogonal axes replace `allowAll` / `readOnlySelection`:

| Axis | Tools | Notes |
| --- | --- | --- |
| read | read, grep, find, ls, git, web_fetch | never writes |
| write | write, edit, snapshot restore | file mutation |
| execute | bash, check runner | may have side effects |
| spawn | delegate | recursion budget |

## Loop primitives

A taxonomy of 13 open-source coding agents found five composable primitives and 11 agents composing more than one
(`[S-33]`). Build the primitives; do not encode a species taxonomy in code.

| Primitive | Enabled by |
| --- | --- |
| ReAct | always |
| generate-test-repair | check runner + auto-verify |
| plan-execute | plan mode |
| bounded retry | feature, default 2 |
| best-of-n with independent verifiers | feature, off by default (`[S-34]`: real gain, multiplicative cost) |

## Children

A child exists for one of three reasons, each observable in telemetry: **independence** (the judgement must not be
contaminated), **separation** (the work splits at a boundary — `[S-23]`), or **isolation** (a long procedure would flood
the parent's context — `[S-24]`).

A child gets a role, a grant ceiling (role ∩ parent ∩ explicit allowlist), a brief and a report schema. It does not get
the parent's transcript: if it needs a fact, the parent writes it down. Recursion depth defaults to 1; fan-out happens
only when the parent makes parallel calls in one round.

## Migration

| Existing | Becomes | Behaviour on day one |
| --- | --- | --- |
| General | Assistant role | unchanged: it keeps the grants it has today |
| Build | Builder role | gains a charter; grants unchanged |
| Plan | Planner role, **a mode** | grants preserved; approving a plan continues in `build` without an agent switch |
| Explore | Investigator role | unchanged grants; gains the report schema |
| `delegate(mode: 'verify')` | Verifier role | gains execute-without-write |

Agents keep their grants; they gain `role` and `default_mode` columns. An agent's identity does not change when its mode
does — that is the point.

## Risks

| Risk | Mitigation |
| --- | --- |
| modes multiply | six modes, one rule, one table in the UI |
| a mode change confuses the model | one line at the next turn: "mode is now plan; you cannot edit" |
| a narrowed child fails at its task | the brief says what the child cannot do; if it must edit, it is not a verification child |
| roles drift into personas | a role is grants + charter + primitive; personality is a charter override |
