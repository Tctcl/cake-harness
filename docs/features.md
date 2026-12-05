# Configurable features

Status: **proposed**. Nothing here is implemented; the registry, resolver and `explain` output are the specification
the feature issues build against.

## Why

Cake's value is being pointed at your own work, so a research workspace and an ops workspace should not receive the same
instructions, checks or tools. But a prompt assembled from forty switches produces bugs nobody can reproduce, so the
goal is not "everything configurable" — it is **a prompt that is data with provenance**: every sentence has an owner, a
cost, a test and an off-switch.

Three commitments, in order:

1. **Lead by example.** Every feature ships on a preset, with its text visible and a test. The default configuration is a
   preset you can read, fork and diff.
2. **Nothing is locked that does not have to be.** Including safety rules — the cost is stated rather than prevented.
3. **A switch is a contract.** A feature ships with a mechanism, a telemetry marker and a test, or it is not a feature.

## Scope discipline

`AGENTS.md` says: no speculative configurability, hardcode until there is a second caller. The registry is therefore
built with the features that exist at the time, and grows one issue per feature. The full catalogue below is a roadmap,
not a first migration.

## What a feature is

```
{ id, layer, title, summary,
  fragment, tokens,            // the text, and its measured cost
  defaultOn, scopes,           // install | workspace | project | agent | conversation
  parameters, grants,          // typed knobs; tool or extension contributions
  requires, conflicts, cond,   // coherence and automatic enablement
  telemetry, test,             // how it is measured and how it is proven
  offConsequence, safety }     // what is lost, and how loudly to warn
```

`requires`, `telemetry`, `test` and `offConsequence` are mandatory. A toggle that nobody can measure becomes a bug
report waiting to happen.

## Coherence

A feature may not leave the prompt telling a lie. Turning off the check runner while the Builder charter still says
"prove it with a check" tells the agent to do something the harness will not help with. Two mechanisms:

- **`requires`** — the resolver refuses an impossible state and names the scope that caused it.
- **substitution** — a fragment declares alternatives keyed by what is enabled, so the charter falls back to "run the
  project's test command yourself" when the compiler is off.

The resolver also **prunes**: a section whose feature is off is removed from the render, not left with empty content.

## Resolution and precedence

```
install  <  workspace  <  project  <  agent  <  conversation
```

Most specific wins. Three-state values, because "unset" and "off" differ:

| Stored | Meaning |
| --- | --- |
| absent | inherit from the next scope up |
| `on` / `off` | override anything above |
| `inherit` | forget a value set at this scope, so the parent's applies again |

## Live rendering

The prompt is composed once per turn, not frozen per conversation (`docs/prompts.md`). A feature change therefore applies
to the next turn, which costs one cache re-write — cheap because rare (`[S-35]`). Tool grants are the exception: they
change at a turn boundary, and a schema is not withdrawn while an unresolved call to it is in history.

A change to L0–L2 mid-conversation is announced in one line and recorded as `prompt.changed`.

## Provenance

`explain` prints the resolved prompt with the origin and cost of every section:

```
L1 charter.build     default (Coding preset)       326 tok
L2 practices.repo    AGENTS.md @ workspace/ci      1,204 tok
L4 offer.routing     default                        30 tok
L4 offer.subagents   disabled: agent sets off        —
M  checks.compiler   on: .cake/checks.json found     —
```

Without it, customisation is a support queue: every report is "the agent said something odd" against forty switches.
With it, a screenshot of `explain` is a complete bug report, and `featureSetHash` joins a bug to its telemetry.

## Presets

Presets are data — a named set of overrides over the registry defaults, shipped as examples: Coding, Review, Research,
Ops, Chat, Eval. Applying one writes ordinary settings rows; presets have no runtime existence, so they cannot become a
second invisible configuration layer.

## Safety

| Class | When disabled |
| --- | --- |
| none | turns off silently |
| advised | turns off with a one-line note on what is lost |
| protected | turns off only with an explicit acknowledgement, recorded in telemetry and shown on the agent |

`approvals.gate` is host policy enforced outside the prompt (`approvals/approval-gate.ts`); no prompt toggle can remove
it where the host requires it. The `contract.*` clauses are advisory text: turning them off removes the hint, not the
enforcement. Refusing the switch in self-hosted software does not prevent the behaviour — it moves it into a fork with
no telemetry.

## Storage

```sql
CREATE TABLE feature_settings (
  scope         text NOT NULL CHECK (scope IN ('install','workspace','project','agent','conversation')),
  scope_id      text NOT NULL,
  feature_id    text NOT NULL,
  state         text NOT NULL CHECK (state IN ('on','off','inherit')),
  parameters    jsonb NOT NULL DEFAULT '{}'::jsonb,
  text_override text,
  override_note text,
  updated_by    uuid REFERENCES users (id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, scope_id, feature_id)
);
```

A workspace's configuration exports to one JSON file and imports back, dry-run by default: the import prints the
resolution diff and the token delta before writing anything.

## Risks

| Risk | Mitigation |
| --- | --- |
| combinatorial incoherence | `requires` / `conflicts` / substitution, enforced by the resolver; pairwise tests over declared edges |
| support burden | `explain`; `featureSetHash` in every report; presets are the supported configurations |
| config drift | defaults are versioned; "diff against the preset you started from"; deprecation notices |
| untested text overrides | lint on save; the mechanism runs regardless of the text |
| feature sprawl | a feature with no telemetry use for two releases is a removal candidate |
