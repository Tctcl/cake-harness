# Evidence for the prompt and harness work

Status: **reference**. Nothing in this file is implemented; it is the source table the prompt issues cite.

Every proposal about prompts, context or evaluation in this repository cites `[S-n]` from the table below. The
numbering is stable: a tag is never reused, and a retracted source keeps its row with a note. Cite the tag, link the
row, and do not re-paste the citation into the issue body.

## How to read this table

Most of these are preprints, several are single-study, and three were read in full for the designs they support
(`S-08`, `S-18`, `S-20`) — two of which turned out weaker than their abstracts. The **Confidence** column says how far a
claim should be pushed:

- **strong** — measured on real repositories with execution-based grading, or replicated by an independent group.
- **directional** — one study, sound method, effect might not transfer. Use it to choose what to test, not what to ship.
- **weak** — one study with a narrow setup or a disclaimed causal claim. A hypothesis with a measurement attached.

A proposal that rests only on *directional* evidence has to name the measurement that would confirm it on Cake's own
traffic. That is the point of `docs/harness-telemetry.md`.

## Sources

| Tag | Source | Supports | Confidence |
| --- | --- | --- | --- |
| S-01 | Anthropic, *Effective context engineering for AI agents*, Sep 2025 | context is finite; layered, minimal prompts; just-in-time retrieval | directional (vendor practice) |
| S-02 | Hong, Troynikov, Huber, *Context Rot*, Chroma, Jul 2025 | recall degrades as input grows, across 18 models | strong |
| S-03 | Yang et al., *SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering*, arXiv:2405.15793 | the interface around the model changes capability | strong |
| S-04 | Xia et al., *Agentless*, arXiv:2407.01489 | a simple localise→repair→validate pipeline beat agentic loops of its era | strong |
| S-05 | Agrawal et al., *GEPA*, arXiv:2507.19457 | prompts are optimisable against measurements | strong |
| S-06 | — | reserved | — |
| S-07 | Anthropic, *Writing effective tools for agents*, Sep 2025 | few purpose-built tools beat broad wrappers | directional |
| S-08 | *Don't Blame the LLM: How Agent Harness Evolution Shapes Coding Agent Quality*, arXiv:2607.03691 | harness releases move quality with the model fixed; 87.7% run-to-run agreement | directional (one harness, one model) |
| S-09 | *Evaluating AGENTS.md*, arXiv:2602.11988 | instructions are followed, repository overviews are not useful, cost +20% | strong (two independent studies agree) |
| S-10 | *Do Context Files Help Coding Agents?*, arXiv:2607.27250 | context-injection strategy bounded at ≤10–15pp; failures are implementation skill | strong |
| S-11 | *How Should Agents See Code?*, arXiv:2611.07286 | map-based representations cut tokens 25–39% on localisation, no correctness gain | directional |
| S-12 | *MCP Tool Descriptions Are Smelly!*, arXiv:2602.14878 | 97.1% of 856 descriptions have a defect; augmentation +5.85pp median, +67% steps | strong (large sample) |
| S-13 | *Tool Preferences in Agentic LLMs are Unreliable*, arXiv:2505.18135 | description wording moves tool usage >10× | strong |
| S-14 | *Benchmarks as Software*, arXiv:2611.08417 | resource budgets are part of the measurement spec; a time limit closed a 20pp gap | directional |
| S-15 | *Hack-Verifiable Terminal Bench*, arXiv:2608.22103 | reward hacks are detectable and prompts do not fully prevent "unknown unknown" exploits | directional |
| S-16 | *Auditing Reward Hackability in Code RL Training Environments*, arXiv:2606.16062 | 22.4% of sampled tasks accept a wrong patch; judges wrong on 38% of checkable verdicts | directional (the 22.4% is 11 of 49 tasks) |
| S-17 | *SpecBench*, arXiv:2605.21384 | visible suites saturate; heldout gap grows 28pp per 10× task length | strong |
| S-18 | *Omission Constraints Decay While Commission Constraints Persist*, arXiv:2604.20911 | constraint types decay differently; re-injection is a mitigation | **weak** — formatting proxies, headline not reconstructable, model-specific |
| S-19 | *AGENTIF*, arXiv:2505.16944 | real agent instructions average 1,723 words and 11.9 constraints | strong |
| S-20 | *Benchmarks Are Surprisingly Compaction-Friendly*, arXiv:2610.31778 | no strategy beats self-summarisation; process rules dropped ~6× more than specs; causation disclaimed | directional |
| S-21 | *Wait…what was I doing?*, arXiv:2611.38421 | an earlier decision survives compaction through its explicit statement | directional |
| S-22 | Lindenbauer et al., *The Complexity Trap*, arXiv:2508.21433 | observation masking ≈ summarisation at lower cost | directional |
| S-23 | *When to Use Subagents*, arXiv:2609.19759 | subagents pay at sparse bridge edges; scaling pool/depth does not help | directional |
| S-24 | *Subagents vs Agent Skills*, arXiv:2609.09233 | subagent execution beats in-context skill loading when contracts are clear | directional |
| S-25 | Anthropic, *How we built our multi-agent research system*, Jun 2025 | multi-agent ≈15× chat tokens; token use explains most variance | directional (vendor data) |
| S-26 | Aider, *Repository map* | graph-ranked map, 1k-token default budget, dynamic | practice |
| S-27 | Claude Code prompt corpus (Piebald mirror, v2.1.337) | the composition system: per-rule fragments, per-model description variants | practice |
| S-28 | *The SWE-Bench Illusion*, arXiv:2506.12286 | contamination risk in benchmark-derived claims | strong |
| S-29 | *How Much Do Coding Agents Over-Edit?*, arXiv:2611.34875 | agent code is at least as necessary as developers'; extras are mostly tests; necessity unrelated to resolve rate on SWE-bench Verified, negatively correlated on DeepSWE | strong (7,660 trajectories) |
| S-30 | *The Verification Horizon*, arXiv:2606.26300 | verification is now harder than generation; every verifier is a proxy | directional |
| S-31 | *Plan-and-Act* (arXiv:2503.09572), *Ask-before-Plan* (arXiv:2406.12639) | planning/execution separation; asking before planning | directional (trained planner, web navigation) |
| S-32 | Cursor, *Rules* documentation | scoped rule sets applied per request | practice |
| S-33 | *Inside the Scaffold: A Source-Code Taxonomy of Coding Agent Architectures*, arXiv:2604.03515 | 13 scaffolds compose 5 loop primitives; architectures resist discrete classification | strong |
| S-34 | *Multi-Agent Verification*, arXiv:2502.20379 | scaling independent verifiers improves outcomes | directional |
| S-35 | Anthropic, *Prompt caching* | exact-prefix caching; writes 1.25×/2×, reads 0.1× | documented behaviour |

## Retracted or narrowed claims

| Claim as first stated | Correction |
| --- | --- |
| "Prohibitions decay from 73% to 33% over turns" | The per-constraint tables do not reproduce the figure; constraints were formatting rules; the effect is model-specific (`S-18`). Direction only. |
| "Compaction causes rule violations" | The authors disclaim causation (`S-20`): dropped rules were broken ~2× as often, but events are rare and p≈0.28 on the real-session arm. The usable finding is *what summaries drop*, not *what that costs*. |
| "Harness matters more than the model" | True for one harness/model pair with the model held fixed (`S-08`). Not a general ranking. |
| "Keep diffs minimal" | `S-29` shows minimality is unrelated to correctness and that agents' extra edits are mostly tests. The rule is *no unrequested behaviour change*, not *small patch*. |
