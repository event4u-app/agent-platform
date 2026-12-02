---
complexity: structural
status: open
tree_pin: 8b75cc0b1
---

# Roadmap: a solved task at the bare price

> **Source:** `agents/tmp.old/inbox-2026-12-b/m1/` (owner transcript of
> 2026-12-01/02 with three supplied plans: a competitor roadmap "v3", a
> claim-check annex, and the proposal "a solved task at the bare price").
> Owner, 2026-12-01: "Können die etwas was wir mit agent platform nicht
> können? … Was lassen die sich bezahlen?"; "Loope dort auch wieder 3 mal, bis
> zur finalen Roadmap"; "das erwähnte intent repo … gehört aber nicht zu
> augment, wie es aussieht". 2026-12-02: "Können wir noch andere Dinge von
> github.com/augmentcode für uns nutzen?"
>
> **Pins:** `event4u-app/agent-platform` `main@8b75cc0b1`. `PL:` prefixes
> `file:line` at that pin; `AC:` prefixes paths under `PL:apps/agent-config/`.

## Goal

The question the competitor answers with a number — what a solved task costs —
gets a pre-registered answer in this tree, and every competing idea from the
analysis (context engine, model router, harness, factory, pricing) is either
decided by a reading or put to the owner by name. Nothing is built because a
vendor advertises it.

Most measurement work lives in agent-config. Until the cutover
(`road-to-agent-config-in-the-platform.md` 6.2) the AC repository is the only
writer of `apps/agent-config/`; those steps are filed there and arrive here by
catch-up (`PL:scripts/sync-line.mjs`). This file tracks them and owns only the
Nexus-side and owner-side steps.

## What the tree says (verified 2026-12-02)

| # | Finding | Evidence |
|---|---|---|
| F1 | A code-graph engine ships: 24,510 lines, one `ask` entry point, a graph of 274,338 edges. | `wc -l AC:src/scripts/code_graph/*.ts`; `AC:src/scripts/code_graph/ask.ts:1-11`; `AC:internal/bench/reports/code-graph-index-crossover-2026-11-05.md:11` |
| F2 | Against grep it reads TIE or NULL in every class. | `AC:internal/bench/reports/code-graph-v3-2026-11-05-scored.md:22-28` |
| F3 | As a review aid recall rises 6.7 % → 38.0 %, precision bar fails (38 vs 3), checks stay advisory; a restricted read list is an untested hypothesis. | `AC:internal/bench/reports/code-graph-counterfactual-review-2026-11-06.md:9`, `:26-28`, `:48-52` |
| F4 | The end-to-end retrieval suite is GATED: 48 dispatches, the claim needs 50. | `AC:internal/bench/reports/code-graph-v3-suite-f-2026-11-05.md:9`, `:19-22` |
| F5 | The package beats no rules on quality (+0.039 J, 504 pairs) and costs 1.85× per solved task ($0.057 vs $0.031; 274,094 vs 77,833 input tokens per run). | `AC:agents/evidence/metrics/five-arm-confirmation-result-20261112.md:10-12`, `:76-80` |
| F6 | Cost has no registered endpoint ("descriptive, decides nothing"). | `AC:agents/evidence/metrics/five-arm-comparison-result-20261110.md:80`; `AC:agents/roadmaps/road-to-a-package-measured-against-no-rules.md:16` |
| F7 | Static baseline ~40k tokens, paid again in every subagent. | `AC:agents/roadmaps/road-to-a-static-context-under-budget.md:49`, `:51` |
| F8 | Tier downshift: 60 pairs, lite ~12× cheaper per verified slice, but **both** quality and cost read `underpowered`. | `AC:internal/bench/tier-downshift/verdict-2026-10-23.json:3-24` |
| F9 | Request-level routing, MITM and login brokering are permanent Nexus non-goals. | `PL:apps/agent-nexus/NON-GOALS.md:18`, `:41`, `:65` |
| F10 | Nexus drives any ACP agent; no remote path starts or ends a session; its engine protocol is one integer. | `PL:apps/agent-nexus/src/agents.ts:7`; `PL:apps/agent-nexus/src/remote.ts:14-15`; `PL:apps/agent-nexus/src/protocol/messages.ts:8` |
| F11 | Per-turn cost reaches Nexus only from Claude transcripts; Codex and ACP turns carry `costUsd: null`. Nexus' usage engine reads subscription utilisation, not dollars. | `PL:apps/agent-nexus/src/timeline/claude.ts:230`; `PL:apps/agent-nexus/src/timeline/codex.ts:84`; `PL:apps/agent-nexus/src/bridge/acp-bridge.ts:250`; `PL:apps/agent-nexus/src/usage.ts:1-8` |
| F12 | Hook tool-name sets match exact names and hold Augment's old names and Claude's capitalised ones, not lowercase `edit`/`write`; Augment's dispatcher always exits 0. | `AC:src/scripts/roadmap_progress_hook.ts:189-198`; `AC:src/scripts/minimal_safe_diff_hook.ts:51-62`; `AC:src/scripts/hooks/augment-dispatcher.sh:20` |
| F13 | `ac-researcher` has no Bash and no MCP tool; the graph is reachable as CLI and as MCP `graph_*` tools. | `AC:src/subagents/ac-researcher.md:9-15`; `AC:src/scripts/mcp_server/graph_tools.ts:244-526` |
| F14 | rtk is already measured here at 33.3 %. | `AC:internal/bench/rtk-savings/RESULTS.md:28` |
| F15 | No `packages/context-engine` and no Agent Space exist; `packages/` holds `theme` only. | `ls PL:packages` |

## Decisions

| Id | Question | Answer |
|---|---|---|
| E1 | Is Intent part of Augment? | **Owner, 2026-12-01:** treat it as not Augment ("gehört aber nicht zu augment"). The annex adds origin "Intent by Augment"; that is unverifiable offline and changes nothing here. |
| D1 | New context-engine package? | **No** until 2.2 reads (F1–F4, F15). |
| D2 | Per-request model router (Prism)? | **No** (F9). The lever measured here is the tier a dispatch carries (F8, Phase 2.4). |
| D3 | Own harness or Pi fork? | **Not in this roadmap**; at most a bench arm (2.3). Owning a loop is O4. |
| D4 | Cost unit | Dollars per **solved** task, never per token; pass rate read non-inferior in the same protocol. |
| D5 | Where the work lands | AC steps in the AC repository, linked to the AC roadmap that owns the file; Nexus steps here. |
| D6 | Vendor numbers | Never a target. The margin is the owner's (O1). |

## Phase 0 — The owner's questions, answered on record

- [ ] **0.1 Keep the analysis and its claim check** as evidence on the working
      machine (R18 of `road-to-one-platform-repo.md`): what Augment offers,
      what it does that we do not, what it charges, each row labelled vendor
      claim / verified / unverifiable.
      verify: `agents/evidence/augment-2026-12/` holds the analysis, the annex
      and a gap table whose every "we have" row cites a path from the table above.
- [~] **0.2 The augmentcode-org scan of 2026-12-02** (owner question of that
      day). The chat names `annex-augmentcode-org-2026-12-02.md` and
      `road-to-tool-names-the-host-still-uses.md`; neither was supplied.
      Owner: supply them, or have the scan redone.
      verify: the annex exists in 0.1's folder; its per-repo licence table is
      cited by Phase 3.

## Phase 1 — Cost as a registered endpoint (AC repository)

- [ ] **1.1 Split the package's extra cost** into static payload per turn,
      extra turns and tool-result volume, from the confirmation bundle; reuse
      `road-to-a-static-context-under-budget` 1.2 for the first part. Filed into
      that AC roadmap.
      verify: an AC evidence file whose three parts sum to the per-run gap within 2 %, priced with `AC:internal/bench/pricing.yaml`.
- [ ] **1.2 Pre-register dollars per solved task**, `package` against
      `vanilla`, ratio with bootstrap interval, margin O1, pass rate under the
      quality protocol's frozen rule; same eight tasks. Home: O3.
      verify: protocol committed in AC before any run; the 1.85 of F5 named as baseline, "not a registered reading".
- [~] **1.3 Run it after the first cut** that 1.1 points to. Budget: O2.
      verify: a result file reading BELOW MARGIN, ABOVE MARGIN or INCONCLUSIVE, with its spend.
- [ ] **1.4 Carry the endpoint into the real-task set**
      (`AC:agents/roadmaps/road-to-a-package-measured-against-no-rules.md` 3.1)
      before that protocol freezes.
      verify: that protocol lists two primaries and their reading order.

## Phase 2 — Retrieval and tier, one powered verdict each (AC repository)

- [ ] **2.1 Register a retrieval suite the gate can open** (≥ 50 task
      dispatches, or a council decision on the gate: O5).
      verify: a registration under `AC:internal/bench/code-graph/` stating its dispatch count.
- [~] **2.2 Run floor against floor + graph** on dollars per solved task (Phase 1 statistic). Budget: O2.
      verify: a verdict that is not GATED. Kill rule: TIE or WORSE → D1 final, no delivery work for the graph.
- [ ] **2.3 Optional arm: a minimal third-party harness** with only the graph
      as added tool, through the ACP path (F10). Licence and billing checked first.
      verify: a registration naming harness, pin, licence line and billing mode — or a note why it was dropped.
- [~] **2.4 Tier downshift with enough pairs**: power note from the runner, extend the corpus, run. Budget: O2.
      verify: a `verdict-<date>.json` whose `quality` and `cost` are not `underpowered`.

## Phase 3 — Defects the org scan surfaced (AC repository)

- [ ] **3.1 Capture a real Auggie 1.x hook payload** before changing anything
      (O6 decides whether the host is followed at all).
      verify: a transcript-backed note naming the tool-name field and its values.
- [ ] **3.2 Tool-name sets learn the names 3.1 observed**, test first, in every
      exact-name set of F12.
      verify: a test feeding the captured payload goes red before, green after; `rg` for the old set lists every file touched.
- [ ] **3.3 Researcher and graph**: record whether `ac-researcher` should be
      granted `graph_*` (F13), as input to 2.1's arm design. No grant before 2.2 reads.
      verify: a line in 2.1's registration naming the delivery form.

## Phase 4 — Nexus side (this repository)

- [ ] **4.1 Probe which hosts report cost** (F11): one Claude, one Codex, one
      ACP session; record what `turn.end.costUsd` holds for each.
      verify: a note with the three values and the transcript line each came from; no UI change.
- [ ] **4.2 Version handshake probe** (Intent candidate C3): an older GUI
      against a newer engine and the reverse.
      verify: the two observed behaviours with the message each side showed; a defect becomes a step in the roadmap that owns `PL:apps/agent-nexus/src/protocol/`.

## Phase 5 — Owner decisions

- [~] **O1** Cost margin for 1.2: parity (1.0) or a named premium for the higher pass rate.
- [~] **O2** Budgets for 1.3, 2.2, 2.4 (anchors: five-arm runs $34.57 and $37.24).
- [~] **O3** Phase 1 home: here-tracked AC roadmap, or `AC:agents/roadmaps/later/road-to-reach-cost-primary-bench.md`.
- [~] **O4** Is owning an agent loop on the table at all?
- [~] **O5** Retrieval gate: more tasks, a third arm, or a council decision.
- [~] **O6** Augment/Auggie as a host: follow 1.x, freeze at 0.x, or retire (retire drops 3.1–3.2).
- [~] **O7** Monetisation: the analysis proposes 0/19/99/299 € tiers and a
      marketplace; the competitor's model is a 40 % fee on model usage, which
      F9 rules out. Whether any price work starts, and when.
- [~] **O8** Software factory (event-started agents, webhooks): stays with O5
      and O6 of `road-to-one-platform-repo.md`; the analysis' "not a separate
      product" contradicts the owner's earlier "als weiteres Produkt".
- [~] **O9** A source-level audit of Intent's daemon and protocol as its own task.

## Acceptance criteria

- [ ] AC-1: the owner's three questions (what Augment offers, what it can that we cannot, what it charges) are answered in 0.1 with every claim labelled.
- [ ] AC-2: Intent is nowhere in this roadmap or its evidence filed as an Augment product (E1).
- [ ] AC-3: the analysis went through three loops and ended in this roadmap; the loops are kept in 0.1.
- [ ] AC-4: the augmentcode-org question has an answer per repository (0.2).
- [ ] AC-5: a pre-registered cost reading exists and was read once (1.2/1.3).
- [ ] AC-6: retrieval and tier each have a verdict that is not GATED or underpowered, or the owner declined their budget.
- [ ] AC-7: no file under `apps/agent-config/` is changed from this repository before 6.2; AC steps arrive by catch-up.
- [ ] AC-8: no step adds request-level routing, traffic interception or a new listener (F9; O6 of `road-to-one-platform-repo.md`).

## Not in this roadmap

- A context-engine package, Agent Space, a model router, a harness fork, a factory, pricing or a marketplace — each is D1–D3 or an owner decision.
- Any GUI work.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Another underpowered or gated run | money spent, nothing decided | power statement before every paid step (1.2, 2.1, 2.4) |
| Cutting cost lowers the pass rate | cheap and wrong | D4 |
| Chasing a vendor number | targets on another corpus | D6 |
| AC steps written here before the cutover | catch-up conflicts | D5, AC-7 |
| Auggie changes again under Harness | tool-name fix goes stale | 3.1 captures first; O6 |
