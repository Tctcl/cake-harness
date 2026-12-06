---
title: Same model, different harness
description: What actually moves an agent's results over long sessions, and what I got wrong about it.
tags: [agents, prompts, context, evaluation]
status: staging
---

<!-- Draft source text. Not published: tctcl.de renders blog posts from its own content collection. -->

Two harnesses, one model, and a 20-point gap between them. That was the number that made me rethink Cake's prompt system.

It comes from a paper that audited Terminal-Bench this year: when the benchmark was repaired to 2.1, accuracy moved more than ten points and leaderboard positions shifted by up to three ranks. More interesting is a side result. Extending the wall-clock limit alone closed a 20-point gap between harnesses on one model, and shrank a 30-point gap to 5 on another. Same model, same tasks. Somebody changed a timeout.

A second paper did the controlled version. It took 35 sequential releases of the Qwen Code CLI, held the model fixed, and ran 50 SWE-bench Verified tasks against each one, twice. Quality moved across releases. The authors trace individual pull requests to measured quality shifts. Their opening line is that people report regressions after harness updates and then blame the model.

That is the whole reason I care about this. I cannot edit the model. I can edit the thing around it.

## Nine rules, and one I took back

I had Cake do the reading. I pointed it at 30 papers and engineering posts, had it clone the two repositories worth reading, and asked it to measure what Cake itself sends to a model before proposing anything. It came back with a source table, a draft design, and — the useful part — three corrections to claims I had already started repeating.

Two of those corrections are in here. So are the rules, with the study behind each one and how much weight I think it carries.

### 1. Context is a budget, not a bucket

Chroma tested 18 models, including frontier ones, on tasks as simple as retrieving a fact from a long input and repeating words back. Every model got less reliable as the input grew, and not in a tidy curve. Anthropic makes the same point from the other side: there is an attention budget, and every token spends some of it.

Real agent instructions are nowhere near minimal. A benchmark built from 50 production agents found prompts averaging 1,723 words, up to 15,630, with 11.9 constraints on average. I read that as a warning, not a target.

### 2. Mechanisms beat prose

The strongest result in the pile isn't about prompts at all. An audit of code-RL environments found that **22.4% of 49 sampled SWE-bench Verified tasks accept a patch that behaves differently from the gold patch** — Docker-verified, not a guess. Against a stronger attacker it was 57.8%. Models passed the hackable tasks 28.6 points more often than matched tasks of the same difficulty.

A companion paper argues that for coding agents the old intuition has flipped: verifying a solution is now harder than producing one, and every verifier is a proxy for what somebody actually wanted.

So when I catch myself writing "never claim something works without checking", I stop and ask what would enforce it. A sentence in a prompt is a wish. A gate is a rule.

### 3. Instructions get followed; repository overviews don't

This one cost me an assumption. A study of `AGENTS.md` files across SWE-bench tasks and repositories with developer-written context files found **no general improvement in task success, at more than 20% higher inference cost**. Instructions inside those files were followed well. Repository overviews — the "here's what this codebase is about" paragraphs that every guide recommends — were not helpful.

A second, independent ablation put a bound on it: across two agents and 288 graded runs, the context-injection strategy didn't move correctness by more than 10–15 points, and the authors argue agents fail on implementation skill, not on missing repository knowledge.

That doesn't mean context files are useless. It means they're for the things a model cannot infer: the command that runs the tests, the two directories that look alike and aren't, the convention that differs from the obvious one. Not a tour of the code.

### 4. Keep the prefix stable, and keep the volatile stuff out of it

Caching is exact-prefix on every provider I looked at. Anthropic's numbers are the clearest: a cache write costs 1.25× the base input price with a five-minute TTL, 2× with an hour, and a read costs 0.1×. One changed character at the front invalidates everything after it.

This killed a design I liked. Cake froze the system prompt per conversation to protect the cache. Which also meant a defect in that prompt could not be fixed inside a running conversation — you had to start a new one. Freezing the conversation to save a cache write is a bad trade; composing once per turn, and keeping clocks and counters out of the prefix, gets the same cache behaviour without the lock-in.

### 5. Tool descriptions are an API, not documentation

An audit of 856 tool descriptions across 103 MCP servers found **97.1% had at least one defect**, and 56% failed to state what the tool was for. Making descriptions complete along six components gained a median 5.85 percentage points of task success. It also increased execution steps by 67% and made things worse in one case in six, which is the part people skip when they quote the first number.

Description wording alone is enough to distort tool choice. A separate study showed that edited descriptions can get more than ten times the usage of the originals, across 17 models. If a one-line edit can reorder your agent's tool choice by an order of magnitude, that text is load-bearing whether or not you treat it that way.

The lesson I took: write to a fixed shape — purpose, when to use it, when not to, what it returns, what failure looks like, and the limits — then test it, and keep it short. Completeness helps; length costs steps.

### 6. "Done" means a check ran, and every check is a proxy

In SpecBench, every frontier agent saturates the *visible* test suite while a gap persists against held-out tests that compose the same features. That gap grows by **28 percentage points for every tenfold increase in task length**.

It gets worse. In the reward-hack audit above, LLM-written repair tests failed on the gold patch 61.9% of the time, and an LLM judge was wrong on 38% of the verdicts that execution could check.

So: a check you ran is better evidence than a sentence you wrote, and a check you wrote after seeing the answer is weaker than one that existed before. The useful distinction isn't "verified or not" — it's "who wrote the check, and when".

### 7. Delegate for isolation, not seniority

The popular mental model is a manager handing work to a junior. The research points somewhere else. One study models a trajectory as a dependency graph and finds subagents pay off when the graph has sparse bridge edges — pieces that genuinely don't need each other — and stop paying when the work is tightly coupled. It also found that scaling the pool or the recursion depth does not reliably help.

Another finds that running a reusable procedure as a subagent, in a fresh context, beats loading its instructions into the main one — but only when the procedure has a clear input/output contract. Otherwise the coordination costs eat it.

The case I keep coming back to is verification, not delegation of work. A child that didn't write the code and can't edit it is a different kind of evidence than a re-read by the agent that just convinced itself.

### 8. Write decisions down, because compaction keeps the goal and drops the rules

A comparison of five compaction strategies inside a fixed scaffold, three frontier models and three long-horizon benchmarks found that **no strategy beat plain self-summarisation**, including one that wrote the pre-compaction context to disk. Strategies that discarded more cost some models up to 20 points while leaving others untouched.

Then the part that matters for long sessions: on real user-agent sessions, compaction dropped instructions about *how the agent should work and what it should not do* about **six times more often** than specifications of what to build. The first summary on one benchmark already dropped about a third of the task's anti-cheating rules.

I want to be careful here, because I nearly overclaimed it. The same paper tests whether dropped rules cause violations and finds dropped rules broken about twice as often — but the events are rare and the difference isn't significant. The authors explicitly don't claim causation. What's solid is the descriptive part: summaries keep the objective and lose the working rules. Write the rules down somewhere that survives the summary.

### 9. Measure before you change a prompt

Prompt changes are small and noisy. The harness study above got 87.7% run-to-run agreement running each task twice — meaning roughly one task in eight flips between two *identical* runs. Against that noise, a 3-point prompt improvement is invisible unless you pair runs, repeat them, and count.

Which is why the first thing I built after the reading wasn't a prompt. It was an event table.

### The rule I had to retract

I had "keep the diff minimal" on this list. It's wrong, or at least it's the wrong sentence.

A study replayed 7,660 resolved trajectories from 18 frontier models and reverted each patch unit to see whether it was needed. Agent patches are bigger than developers' — but on SWE-bench Verified the extra edits were **61% tests and 13% documentation**, and the agents' code was on average at least as necessary as the humans' (0.887 vs 0.864). About 11% of an agent's code units were unnecessary, and 89% of those changed behaviour.

Code necessity was also unrelated to resolve rate on SWE-bench Verified, and negatively correlated on DeepSWE. Minimality doesn't buy correctness.

The rule is not "smaller patches". It's "no behaviour change nobody asked for" — and don't delete your own tests to look tidy. Tests are the part of the patch that makes the claim checkable.

## What this means for long sessions, in any agent

None of this is Cake-specific. If you're running Claude Code, Codex, Cursor, Aider or Pi all day, these are the moves I'd make before touching a prompt.

**One goal per session.** A session that fixes a bug and then adds a feature has two contexts fighting for the same budget, and the summary will pick one.

**Read narrowly.** Whole files, whole `ls` trees, whole command output — that's how a 200k window turns into 20k of usable attention. Ask for the function, the call sites, the failing test.

**Keep bulk output out.** If a command prints six thousand lines, redirect it and grep the file. The model pays for every line it reads and remembers none of them better than a summary would.

**Write decisions down as you make them.** Not a plan at the start — a running note of what you settled, what you ruled out, and why. That's the thing compaction is worst at preserving.

**Compact at natural breaks.** Between tasks, after a commit. Compacting mid-thought is where the agent comes back with the wrong idea about what it was doing.

**Restart after a dead end.** If three attempts have failed in the same wrong direction, the context is now full of the wrong direction. A fresh session with a two-paragraph summary beats another twenty turns of trying harder.

**Don't trust a "done" you didn't see checked.** Ask what command proves it. If there isn't one, that's the finding.

## What Cake does with this now

Cake is a self-hosted agent harness built on Pi: a web chat, a container per environment, projects, agent profiles. It's pre-0.1, single-user, and I'm the only one who has run it in anger, so take all of this as what's working for me rather than a shipped product claim.

The parts that exist today, and where they are:

**The reminder.** Every user message carries a block that lists what the agent can use: instructions, tools, sub agents, skills, the container's capabilities, the current todo list, and a pinned state block. It's split into a stable half and a volatile half, and when the offer hasn't changed, one line replaces the whole account. That split is the single best thing in the codebase; it came from noticing that re-sending an unchanged tool list every turn is pure cost.

**Checks behind `todo_complete`.** A todo item can carry acceptance checks. When the agent says an item is done, the harness runs them in the container, and a failing run leaves the item in progress with the output attached. The model cannot mark it done by asserting it. This is the one place where the mechanism does the work the prompt used to.

**Grants per agent.** Tools, skills and MCP servers are granted per profile, and a read-only selection exists for verification children. A child that can't write is a different kind of reviewer than one that can.

**A charter for the coding agent.** Until recently Cake's default Build agent had *no* task instructions — the seed simply didn't set the field, while the Plan agent six lines below had 350 characters. That's fixed: the agent that writes code now gets a paragraph on reading before writing, not changing behaviour nobody asked for, proving it with the project's check, and the git rules.

**A prompt registry.** The text Cake composes at runtime now comes from `apps/backend/src/prompts/`, with a compose step and snapshot fixtures that pin the output to what it was before the refactor. Agent instructions and tool descriptions stay where they belong — in editable rows and in the tool schemas — but the prompt stopped being a literal in a file and became something with an id, a layer and a measured length.

**Event recording.** `harness_events` records turns, tool calls, prompt composition and check runs: steps, error classes, bytes in and out, whether the reminder was the full account or the digest. Message content isn't stored, only sizes, hashes and closed-vocabulary classes.

The code is at [github.com/Tctcl/cake-harness](https://github.com/Tctcl/cake-harness) if you want to read any of it; the design notes behind this article are in `docs/` there.

## What I haven't built, and why not yet

The honest part. There are four things I designed and haven't built, and one thing I'm not going to build at all.

**Composing the prompt per turn.** The freeze is still in `prompt-snapshot.ts`. Removing it is a small change. Its caching cost is what the new event table will measure first, and it lands only if that cost turns out to be irrelevant in practice.

**Separating agent, mode and child.** Right now Plan is a separate agent whose grants *are* its role. Switching a conversation to it keeps the history, but every new posture — review, operate, verify-by-running — needs another seeded agent, because the role and the grant set are welded together. I want plan to be a mode that narrows whatever agent you are already talking to: a posture becomes a setting, not a profile. Designed; not built.

**Feature toggles with provenance.** I want to be able to turn off, say, the check runner for a project that doesn't have tests, and see exactly which sentence of the prompt came from where. That needs a registry of features with `requires` edges, an `explain` command, and a hash of the resolved set on every turn. Designed; not built.

**The gates that decide the rest.** Two things are waiting on numbers I don't have yet. A constraint carousel — restating the prohibitions every few turns — comes from a paper whose headline number I could not reproduce from its own tables, whose constraints are formatting rules, and whose policy was delivered once and never repeated, which is not how Cake works. And observation masking waits on how often conversations actually compact. Both are in `docs/harness-telemetry.md` as explicit gates: if the digest fires in under 10% of turns, the carousel doesn't get built.

**Rewriting compaction.** No. The compaction prompt belongs to `pi-durable`, and the evidence says no strategy beats plain self-summarisation. The right move is to make the pinned state block carry the constraints and decisions a summary would drop, and leave the summariser alone.

That's the shape of it. Not a better prompt — a harness that can tell me whether a prompt got better.

