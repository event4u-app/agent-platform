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
> [link¹] für uns nutzen?"
>
> ¹ `ENC1:K2QbFjmx+kNH0p+wGNfC+t+n+zhPxRDF0/8oH+EMKP1BB/o6WWR1/VyFWTDoGjX62ckKgUFIgh1FTwI82GU/podJhgURBHxqG0EDc9GeCXV2bXeW/QreruKdHS6vtA==`
> — read with `node scripts/link-crypto.mjs decrypt --value '<token>'`.
>
> **Second source:** `agents/tmp.old/inbox-2026-12-c/x/` (2026-12-02): the
> augmentcode-org scan (`annex-1.md`), the claim-check annex with two corrected
> rows (`annex-2.md`, supersedes the 2026-12-01 annex in 0.1), and a tool-name
> proposal (`plan-f.md`) folded into Phase 3. Rechecked at `main@08f5f49c7`; no
> `AC:` file changed since the pin.
>
> **Third source:** `agents/tmp.old/inbox-2026-12-d/m1/` (dropped 2026-12-04):
> ChatGPT's answer "Revision 4" to the same owner question of 2026-12-02 (chat
> and its download `agent-platform-augment-roadmap-v4.md`). Its three annexes
> and Claude's answer re-arrived byte-identical to the second source. New: the
> names of the three repositories 0.3 lacked, and 15 platform work packages
> (AUG-00…AUG-14), mapped in D7 and O10, none adopted as a build. No owner
> text in this source. Rechecked at `main@3039c6608`.
>
> **Arrivals:** 6 — 2026-12-01 (v3, `…/inbox-2026-12-b/m1/`), 2026-12-02 (org
> scan, `…/inbox-2026-12-c/x/`), 2026-12-04 (v4, `…/inbox-2026-12-d/m1/`),
> 2026-12-04 (`…/inbox-2026-12-d/m4/`: source-level Intent audit at intent
> `db17fbbe7` / intentd `f11d4adb5` answers O9; Intent's NOTICE reopens E1
> (O11); ACP `usage_update` stable since 2026-06-05 sharpens 4.1; Nexus-side
> defects go to
> `apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md`),
> 2026-12-04 (`…/inbox-2026-12-d/m6/`: the swarm bench of
> `apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md` 0.3
> uses D4 and the Phase 1 fixtures).
> 2026-12-06 (`…/inbox-2026-12-h/`: short social videos — Claude Code's `/advisor`, where
> an executor model consults a stronger advisor on hard steps, and third-party token tools;
> the advisor's tokens count toward the plan, so "never hit the limit" is refuted → 2.5,
> 4.3; a router that falls back to free providers is `NX:NON-GOALS.md` § No request-level
> routing and is not taken)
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
| F12 | Hook tool-name sets match exact names: five sets in four concerns hold Augment's 0.x names (`str-replace-editor`, `save-file`, `launch-process`, …) and Claude's capitalised ones; none holds lowercase `bash`, `edit` or `write`. No shared per-host table exists; the sets are kept in step by comment. Augment binds 16 concerns to `pre_tool_use` and 15 to `post_tool_use`. Augment's trampoline always exits 0. | `AC:src/scripts/before_complete_hook.ts:142-152`, `:416-429`; `AC:src/scripts/roadmap_progress_hook.ts:189-198`; `AC:src/scripts/minimal_safe_diff_hook.ts:52-67`; `AC:src/scripts/pr_url_reminder_hook.ts:39-46`; `AC:src/scripts/hook_manifest.yaml:1842-1843`; `AC:src/scripts/hooks/augment-dispatcher.sh:20`, `:65` |
| F13 | `ac-researcher` has no Bash and no MCP tool, while the read-only-turn rule names `code-graph ask` as a read-only action. The graph is a CLI verb and MCP `graph_*` tools on the kernel server; the stdio-lite server lists two tools, neither of them the graph. | `AC:src/subagents/ac-researcher.md:9-15`; `AC:src/rules/context-hygiene.md:103`; `AC:src/scripts/mcp_server/graph_tools.ts:244-617`, `AC:src/scripts/mcp_server/tools.ts:59`, `:1204`; `AC:src/cli/mcp/dispatch.ts:10-13` |
| F14 | rtk is already measured here at 33.3 %. | `AC:internal/bench/rtk-savings/RESULTS.md:28` |
| F15 | No `packages/context-engine` and no Agent Space exist; `packages/` holds `theme` only. | `ls PL:packages` |

## Decisions

| Id | Question | Answer |
|---|---|---|
| E1 | Is Intent part of Augment? | **Owner, 2026-12-01:** treat it as not Augment ("gehört aber nicht zu augment"). **Reworded 2026-12-12 (O11, NOTICE re-read at intent `6c6ed14dc`):** Intent originated at Augment ("Intent by Augment"), today Apache-2.0 under The Intent Authors; Auggie is one provider among several. Nothing here files it as a current Augment product. |
| D1 | New context-engine package? | **No** until 2.2 reads (F1–F4, F15). |
| D2 | Per-request model router (Prism)? | **No** (F9). The lever measured here is the tier a dispatch carries (F8, Phase 2.4). |
| D3 | Own harness or Pi fork? | **Not in this roadmap**; at most a bench arm (2.3). Owning a loop is O4. |
| D4 | Cost unit | Dollars per **solved** task, never per token; pass rate read non-inferior in the same protocol. |
| D5 | Where the work lands | AC steps in the AC repository, linked to the AC roadmap that owns the file; Nexus steps here. |
| D6 | Vendor numbers | Never a target. The margin is the owner's (O1). |
| D7 | The third source's work packages (AUG-00…AUG-14) | Mapped, none adopted as a build: AUG-00 → 0.1–0.3; AUG-01 → `road-to-agent-config-in-the-platform.md`; AUG-03 → 1.5; AUG-05 → partly here, the rest not adopted: its no-winner rule and a blind read exist (blind read `AC:src/domains/engineering-base/judge/bracket/command.md:134`; arena never applies a winner, `…/arena/command.md:83`) and D4 extended: a multi-candidate run counts dollars per solved task, single agent stays the default without a reading; AUG-07 → O8; AUG-08 → declined, Space does not own index or retrieval (`road-to-a-memory-that-travels-with-its-owner.md:130`); AUG-10 → `AC:src/skills/experiment-loop/`; AUG-13 → `road-to-paid-that-takes-nothing-back.md:43`, `:91`; AUG-02, -04, -06, -09, -11, -12, -14 → O10. Its figures (≥ 40 % less tool output on selected verbose commands, ≥ 10 % less total cost in a pilot at equal quality, stated there as hypotheses to confirm after a baseline) are not targets here (D6, O1). |

## Phase 0 — The owner's questions, answered on record

- [x] **0.1 Keep the analysis and its claim check** as evidence on the working
      machine (R18 of `road-to-one-platform-repo.md`): what Augment offers,
      what it does that we do not, what it charges, each row labelled vendor
      claim / verified / unverifiable.
      verify: `agents/evidence/augment-2026-12/` holds the analysis, the
      corrected annex (`agents/tmp.old/inbox-2026-12-c/x/annex-2.md`, not the
      2026-12-01 version), the org scan (`…/annex-1.md`) and a gap table whose
      every "we have" row cites a path from the table above.
      done (2026-12-07): on the working machine (`agents/evidence/` is gitignored,
      R18), in the main checkout's `agents/evidence/augment-2026-12/`:
      `analysis-v3.md` (from `…/inbox-2026-12-b/m1/plan-a.md`),
      `annex-2-claim-check.md` (the 2026-12-02 annex, not `plan-a-annex.md`),
      `annex-1-org-scan.md` and `gap-table.md`, whose 15 rows carry a vendor claim /
      verified / unverifiable label and every "have" row cites F1–F15 paths.
- [x] **0.2 The augmentcode-org scan of 2026-12-02**, supplied by the owner in
      `agents/tmp.old/inbox-2026-12-c/x/annex-1.md`. Answer, per repository, all
      external and unverifiable offline (licences as the scan reports them, not
      checked here):
      - **Nothing reusable as code.** Proprietary: `auggie` (docs and examples,
        no CLI source). No licence: `context-engine-plugin`, `autoresearch-ads`,
        `integrations`, `product-health-dashboard`, `usage-analytics`,
        `augment-repo-wrapped`. MIT but bound to Augment's backend or CLI:
        `context-connectors`, `augment-agent`, `augment-action`, `review-pr`,
        `describe-pr`, `auggie-zed-extension`. MIT, no defect here to answer:
        `code-review-best-practices`; `augment-swebench-agent` (selection is
        already here: `AC:src/domains/engineering-base/arena/`,
        `AC:src/domains/engineering-base/judge/bracket/`). Own licence, unread:
        `augment.vim`.
      - **Third-party under Augment's name (14):** `elasticsearch`, `rtk`,
        `DeeperSpeed`, `sandbox-infra`, `SWE-bench`, `environments`,
        `TransformerEngine`, `flash-attention`, `apex`, `orb-go`,
        `disposable-email-domains`, `docker-credential-gcr-v2`, `rules_jsonnet`,
        `go-jsonnet`. Use the original if ever needed.
      - **Useful as a mirror:** the 1.x guide's tool rename (Phase 3), the
        plugin's retrieval delivery form (3.6), and the only public factory
        definition (`autoresearch-ads/experts/`), read as input to O8.
      verify: done — 30 of 33 repositories answered; the three on the second
      listing page are 0.3.
      - **The three from 0.3** (GitHub API, 2026-12-08, `repos/<org>/<repo>`
        and `repos/<org>/<repo>/license`, read-only): all three are forks, so
        third-party under Augment's name — use the original if ever needed.
        `automatic-pull-request-review`: MIT (`LICENSE`), fork of an
        individual author's action, not Augment's own code. `spark`:
        Apache-2.0 (`LICENSE`), fork of Apache Spark. `xgboost`: Apache-2.0
        (`LICENSE`), fork of XGBoost. 33 of 33 answered.
- [x] **0.3 The three unlisted repositories.** The scan could not load the
      org's second listing page; the third source names them
      (`agents/tmp.old/inbox-2026-12-d/m1/chat.txt:60`, `:66`, `:695-696`):
      `automatic-pull-request-review` (rule-based PR review action, no model —
      MIT-or-not unknown), `spark` and `xgboost` (third-party under Augment's
      name; use the original if ever needed). Licences are not stated by the
      source and unchecked here.
      verify: the three rows appended to 0.2 with a licence each; or the owner
      accepts names without licences (closes AC-4 either way).
      done (2026-12-08): the three rows are appended to 0.2 with a licence
      each (MIT, Apache-2.0, Apache-2.0), read from the GitHub licence API;
      all three are forks of third-party projects. Closes AC-4.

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
      verify: a result file reading BELOW MARGIN, ABOVE MARGIN or INCONCLUSIVE, with its spend; a run that saw account-synced skills, plugins or connectors is marked tainted and excluded (m4 I9).
- [ ] **1.4 Carry the endpoint into the real-task set**
      (`AC:agents/roadmaps/road-to-a-package-measured-against-no-rules.md` 3.1)
      before that protocol freezes.
      verify: that protocol lists two primaries and their reading order.
- [ ] **1.5 rtk as an arm, only if 1.1 makes it matter.** The third source
      proposes rtk with project filters and raw evidence kept (AUG-03). rtk
      already ships with raw output kept on failure
      (`AC:src/skills/rtk-output-filtering/SKILL.md:137-144`) and measured
      33.3 % on one corpus (F14). The open question is cost per solved task,
      not bytes: if 1.1's tool-result part is ≥ 20 % of the per-run gap, run
      `package` with rtk on against off on the same tasks with the Phase 1
      statistic; otherwise record why not. Budget: O2. Filed in AC.
      (The 20 % threshold is own analysis, a proposal for the owner to change.)
      verify: a result file reading BELOW MARGIN, ABOVE MARGIN or INCONCLUSIVE
      with pass rate read non-inferior — or a note quoting 1.1's share.

> The swarm bench (`apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md`
> 0.3) uses D4 and the same fixtures as this phase: one protocol, three arms
> (arrival `inbox-2026-12-d/m6`).

## Phase 2 — Retrieval and tier, one powered verdict each (AC repository)

- [ ] **2.1 Register a retrieval suite the gate can open** (≥ 50 task
      dispatches, or a council decision on the gate: O5).
      verify: a registration under `AC:internal/bench/code-graph/` stating its dispatch count.
- [~] **2.2 Run floor against floor + graph** on dollars per solved task (Phase 1 statistic). Budget: O2.
      verify: a verdict that is not GATED. Kill rule: TIE or WORSE → D1 final, no delivery work for the graph. A run that saw account-synced skills, plugins or connectors is marked tainted and excluded (m4 I9).
- [ ] **2.3 Optional arm: a minimal third-party harness** with only the graph
      as added tool, through the ACP path (F10). Licence and billing checked first.
      verify: a registration naming harness, pin, licence line and billing mode — or a note why it was dropped.
- [~] **2.4 Tier downshift with enough pairs**: power note from the runner, extend the corpus, run. Budget: O2.
      verify: a `verdict-<date>.json` whose `quality` and `cost` are not `underpowered`; a run that saw account-synced skills, plugins or connectors is marked tainted and excluded (m4 I9).
- [ ] **2.5 Advisor pairing as an arm** (round `-h`): the same task set as 2.4 with a
      lighter executor and the host's `/advisor` set to the stronger model, against the
      stronger model alone; advisor tokens are counted (they bill against the plan).
      Budget: O2.
      verify: a registration naming executor, advisor, host version and statistic before
      the run; a verdict on dollars per solved task that is not `underpowered`, or a note
      why the arm was dropped.

## Phase 3 — Defects the org scan surfaced (AC repository)

Filed in AC as the third arrival on
`AC:agents/roadmaps/stubs/road-to-host-capabilities-observed-per-leg-and-slot.md`
(same gate: a real session on a non-Claude host). O6 is read first; "retire"
keeps 3.1 as the record of why and drops 3.2–3.5. Source:
`agents/tmp.old/inbox-2026-12-c/x/plan-f.md`. The rename itself (1.x calls its
tools `read`, `edit`, `write`, `grep`, `find`, `bash`; matchers keep the old names
during the preview; the payload name is undocumented; 1.x is the `preview`
channel) is a vendor-document claim, unverifiable here.

- [ ] **3.1 Capture real Auggie 1.x hook payloads** before changing anything: on
      `@augmentcode/auggie@preview`, one session that reads, edits, creates a file
      and runs a shell command with the package's hooks installed; keep the raw
      `PreToolUse` and `PostToolUse` payloads.
      verify: a fixture directory with one payload per tool kind and the CLI
      version in its name, and a note naming the tool-name field, its values, and
      whether a changed-files field is present (no hook script reads one today:
      `rg 'changed_files|changedFiles' AC:src/scripts/hooks AC:src/scripts/*_hook.ts` → 0).
- [ ] **3.2 Failing tests first, for the five sets of F12.** Each test feeds a
      captured payload and expects the concern to recognise it.
      verify: red at the pin for every kind whose captured name is not in its
      set; if all are green, F12's defect is struck with the fixtures as
      evidence and 3.3–3.5 are dropped.
- [ ] **3.3 One per-host name table**, only if 3.2 is red. None exists (the
      only shared name sets are Claude's dispatch names,
      `AC:src/scripts/hooks/orchestration_record_hook.ts:86`); the five sets read
      it. No alias row without a captured payload
      (`AC:src/scripts/hook_manifest.yaml:2048-2051`).
      verify: 3.2's tests green; each Augment tool name occurs in one source file.
- [ ] **3.4 Every concern Augment binds, not only four:** the 16 `pre_tool_use`
      and 15 `post_tool_use` concerns of F12, each with how it reads the tool
      name, run against the fixtures.
      verify: a table in the PR — concern, match method, result per fixture — no
      row "not checked".
- [ ] **3.5 A version canary** (only if O6 is "follow"): a check that reds when
      a supported host's CLI reports a major version no fixture covers.
      verify: red on a stub one major above the newest fixture.
- [ ] **3.6 Researcher and graph:** record whether `ac-researcher` is shell-less
      and MCP-less by design with the graph out of reach, or gets a narrow path
      to `graph_*` (F13), and whether 2.1's graph arm is "the main agent calls the
      verb" or "a retrieval worker on a lower tier calls it and returns
      locations" (the vendor plugin's form, per the scan — unverifiable here). No
      grant before 2.2 reads.
      verify: one line in 2.1's registration naming the delivery form, and one
      decision line in the AC roadmap that owns `AC:src/subagents/`.

## Phase 4 — Nexus side (this repository)

- [x] **4.1 Probe which hosts report cost** (F11): one Claude, one Codex, one
      ACP session; record what `turn.end.costUsd` holds for each.
      verify: a note with the three values and the transcript line each came from; no UI change; one ACP agent that sends `usage_update` is captured as a raw fixture, with the fields it carried (m4 I-row: ACP updates 2026-06-05).
      done (2026-12-16, run under the probe protocol (council split B/D, arena 13:1 for B, 2026-12-16; record `agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md`, `agents/runtime/council/arena-2026-12-16-probe-runs/`)): note `agents/evidence/host-cost-probe-2026-12-16.md` (local). Claude Code 2.1.332 (haiku): `result.total_cost_usd` 0.00847 → 0.03627 over two turns, 0.04969 after `--resume` — the session's total so far, at list price (`costBasis: "list"`); its transcript's `turn_duration` carries none (a `cost-state` line holds the session total, unread). Codex 0.172.0: null — `exec` `turn.completed` has tokens only and no app-server notification has a cost field. ACP: Antigravity `agy acp` 1.5.32 null (`usage_update` with `used`/`size`/`_meta.antigravity.turnUsage`, no `cost`); `@agentclientprotocol/claude-agent-acp` 0.118.0 (temp prefix, removed) sends `usage_update.cost {amount, currency: "USD"}` 0.02544 → 0.03679, cumulative as the ACP schema says. Raw fixtures (sanitized): `NX:tests/fixtures/acp/acp-usage-claude-agent-acp-0.118.0.jsonl`, `acp-usage-agy-1.5.32.jsonl`, `NX:tests/fixtures/timeline/claude-cost-2.1.332.jsonl`, `codex-exec-0.172.0.jsonl`, replayed by `NX:tests/acp-bridge.test.ts`, `timeline-claude.test.ts`, `headless.test.ts`. No UI added; one defect fixed because of the finding: the session info summed the per-turn totals (0.04474 shown for 0.03627) and now shows the latest (`NX:gui/src/v3/live.test.tsx`); `docs/contracts/session.md` and the CLI reference say the figure is the session's total. Side fix: `run -p` with Codex keeps `cache_write_input_tokens`.
- [x] **4.2 Version handshake probe** (Intent candidate C3): an older GUI
      against a newer engine and the reverse.
      verify: the two observed behaviours with the message each side showed; a defect becomes a step in the roadmap that owns `PL:apps/agent-nexus/src/protocol/`. The defects land in `apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md` Phase 1.
      done (2026-12-08): `NX:agents/evidence/version-handshake-probe-2026-12-08.md` (local). Older = `87c966c1a` (engine before `hello` carried `capabilities`), newer = `0c8e3dc2e`; headless, the GUI's own ipc/view-model code in vitest against real CLI builds and a real engine per pair, isolated `HOME`, two controls. Older GUI × newer engine: 31 calls, 0 failures, health `ready`, no message — no defect. Newer GUI × older engine: the CLI printed "An older engine that does not say what it can do; restart it …", the window showed `ready` and nothing (V1); against the whole older install Clips and the clear dialog showed "…: not in this CLI" in en and inside the German sentence (V2), and a pin stayed drawn though nothing was stored (V3). Steps 1.6–1.8 in the parts roadmap.
- [x] **4.3 Pass the advisor through like effort** (round `-h`): the start choice
      carries an optional advisor model for Claude and emits `--advisor <model>` beside
      `--effort` (`NX:src/start-choice.ts:43`); hidden for a provider that has no such
      flag, read from the capability map. No default change: unset means today's start.
      verify: start-choice tests for Claude with and without an advisor and for Codex
      (no flag emitted); the remembered choice round-trips.
      done: `advisor` in the capability map (Claude only; Claude Code 2.1.332 has the hidden `--advisor <model>`);
      `choiceArgs` emits `--advisor M` after `--effort`, refuses it for a tool without the capability; `run`, `run -p`,
      `run -c|-r` and `host start` take `--advisor`; the launch classifier knows it; `project set-default --tool claude
      --advisor A` stores it in `startDefaults`; the new-session dialog shows the choice only for a tool with the
      capability and remembers it. Tests: `NX:tests/start-choice.test.ts`, `project-defaults.test.ts`,
      `launches.test.ts`, `provider-capabilities.test.ts`, `NX:gui/src/v3/dialogs.test.tsx`, `projects-start.test.tsx`,
      `data.test.ts`, `settings-store.test.ts`.

## Phase 5 — Owner decisions

- [~] **O1** Cost margin for 1.2: parity (1.0) or a named premium for the higher pass rate.
- [~] **O2** Budgets for 1.3, 2.2, 2.4 (anchors: five-arm runs $34.57 and $37.24).
- [x] **O3** Phase 1 home: here-tracked AC roadmap, or `AC:agents/roadmaps/later/road-to-reach-cost-primary-bench.md`.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **a here-tracked AC roadmap, 12 of 16.** Reason: agent-config is writer-frozen until 6.2, so the
      plan is tracked here. Dissent (4): park it in the existing `later/` file. Revisit at cutover 6.2.
- [~] **O4** Is owning an agent loop on the table at all?
- [x] **O5** Retrieval gate: more tasks, a third arm, or a council decision.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **more tasks, 16 of 16.** Reason: a gain that is not yet significant is settled by more
      samples, not a vote or a new arm. Dissent: none. Revisit if the task corpus cannot grow.
- [x] **O6** Augment/Auggie as a host: follow 1.x, freeze at 0.x with a version
      ceiling the install reports, or retire (retire keeps 3.1, drops 3.2–3.5).
      The scan reports the CLI sold to Harness on 2026-10-08 (unverifiable here).
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **freeze at 0.x with a version ceiling the install reports, 14 of 16.** Reason: bounded
      and reversible while the sale report is unverified. Dissent: one seat retire, one seat "verify the
      sale first, freeze meanwhile". Revisit when the sale is verified either way.
- [~] **O7** Monetisation: the analysis proposes 0/19/99/299 € tiers and a
      marketplace; the competitor's model is a 40 % fee on model usage, which
      F9 rules out. Whether any price work starts, and when.
- [~] **O8** Software factory (event-started agents, webhooks): stays with O5
      and O6 of `road-to-one-platform-repo.md`; the analysis' "not a separate
      product" contradicts the owner's earlier "als weiteres Produkt". Input:
      the scan's reading of `autoresearch-ads/experts/` — propose / approve /
      execute as separate units, but approval and write scope only in prompt
      text, no budget field (`agents/tmp.old/inbox-2026-12-c/x/annex-1.md` § 4).
- [x] **O9** A source-level audit of Intent's daemon and protocol as its own task.
      Answered by the audit of `inbox-2026-12-d/m4` (intent `db17fbbe7` /
      intentd `f11d4adb5`), filed as evidence by step 0.1 of
      `apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md`
      (`apps/agent-nexus/agents/evidence/intent-2026-12/`); closes when that step lands.
      done: 2026-12-07, step 0.1 landed: `apps/agent-nexus/agents/evidence/intent-2026-12/audit.md` (local), 30 rows re-opened at the pins, 28 hold, 2 differ (cited line ranges), 0 not found.
- [x] **O10** The third source's platform build-out (shared contracts AUG-02,
      rule metadata AUG-04, execution backend AUG-06/12, projection builder
      AUG-09, reporting and Wrapped AUG-11, Kubernetes and marketplace AUG-14):
      1. Park all of it until 1.3 and 2.2 read (D1–D3 hold).
      2. Pick named packages now, each as its own roadmap with an owner.
      3. Decline the build-out; keep only the mapping in D7.
      Recommendation: 1 — none of them has a consumer or a reading yet, and the
      execution backend has no owner in the estate.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **1, park all of it until 1.3 and 2.2 read, 16 of 16.** Reason: no consumer, no reading, no
      owner. Dissent: none. Revisit when 1.3 and 2.2 have read.
- [x] **O11 E1 again, on a primary source**: Intent's own NOTICE says it
      "originated as 'Intent by Augment'", copyright The Intent Authors (m4 I1;
      same line in annex-2 `:19` of inbox-2026-12-c). Options: (1) reword E1 to
      "originated at Augment, today Apache-2.0 under The Intent Authors; Auggie
      is one provider among several" and AC-2 to "not filed as a current Augment
      product"; (2) keep E1 as written; (3) verify the NOTICE at a fresh pin
      first, then decide.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **3, verify the NOTICE at a fresh pin first, 15 of 16.** Reason: re-read the primary source
      at a pin before a recorded fact changes. Dissent (1): the NOTICE already justifies the rewording.
      done: 2026-12-12, option 3 carried out: the NOTICE at intent `6c6ed14dc` (default branch head, committed
      2026-12-12) still reads "Copyright 2026 The Intent Authors … Intent originated as 'Intent by Augment' … the
      NOTICE preserves that lineage and branding", licence Apache-2.0; its provider protocol lists auggie beside
      claude-code, codex, pi, droid and antigravity (the README's agent list omits Auggie; auggie remains the
      default catalog source of the legacy `models.list`). The primary source confirms option 1's facts, so E1
      and AC-2 are reworded as option 1 proposed. Record `apps/agent-nexus/agents/evidence/intent-2026-12/notice-2026-12-12.md`
      (local), read-only through the GitHub API.

## Acceptance criteria

- [x] AC-1: the owner's three questions (what Augment offers, what it can that we cannot, what it charges) are answered in 0.1 with every claim labelled.
      done (2026-12-09): `agents/evidence/augment-2026-12/gap-table.md` (local, R18) answers all three — 15 offer rows, a "we have / do not have" column citing F1–F15, the pricing and fee rows — and labels every vendor statement vendor claim / verified / unverifiable; the two rows labelled "—" state no vendor claim (an inference and an absence).
- [x] AC-2: Intent is nowhere in this roadmap or its evidence filed as a current Augment product (E1, reworded by O11).
      done (2026-12-12): this file names Intent only as a separate reference (E1, O9, 4.2, O11). The evidence that mentions Intent is four local files — `agents/evidence/augment-2026-12/analysis-v3.md`, `annex-2-claim-check.md`, `apps/agent-nexus/agents/evidence/intent-2026-12/audit.md`, `listener.md` — searched on 2026-12-12 (grep for Intent beside Augment, product, own): `analysis-v3.md:7` treats Intent as a separate reference, annex-2 `:19`, `:48-60` says it originated at Augment and no longer belongs to it (the origin the NOTICE at `6c6ed14dc` states, which the reworded criterion allows), and none files it as a current Augment product.
- [x] AC-3: the analysis went through three loops and ended in this roadmap; the loops are kept in 0.1.
      done (2026-12-09): `agents/evidence/augment-2026-12/analysis-v3.md:9-11` (local) names the three revision loops (features and technology; responsibilities and safety boundaries; product and cost critique with gates) and their result; this roadmap is where they ended.
- [x] AC-4: the augmentcode-org question has an answer per repository (0.2: 30 of 33; 0.3: the remaining three or the owner's acceptance).
      done: 0.2 answers 30, 0.3 the remaining three with licences (2026-12-08).
- [ ] AC-5: a pre-registered cost reading exists and was read once (1.2/1.3).
- [ ] AC-6: retrieval and tier each have a verdict that is not GATED or underpowered, or the owner declined their budget.
- [ ] AC-7: no file under `apps/agent-config/` is changed from this repository before 6.2; AC steps arrive by catch-up.
- [ ] AC-8: no step adds request-level routing, traffic interception or a new listener (F9; O6 of `road-to-one-platform-repo.md`).
- [x] AC-9: every work package of the third source is mapped in D7 or put to the owner in O10; none is built from this file.
      done (2026-12-12): the third source (`agents/tmp.old/inbox-2026-12-d/m1/`, local) names exactly 15 ids, AUG-00…AUG-14. D7 maps eight to a target — AUG-00 → 0.1–0.3, AUG-01 → `road-to-agent-config-in-the-platform.md`, AUG-03 → 1.5 (a measured arm, conditional on 1.1), AUG-05 → partly here: the blind bracket read and the arena that never applies a winner (`AC:…/judge/bracket/command.md:134`, `AC:…/arena/command.md:83`, both re-read; the source's independent intent verifier, order-bias test, holdout and candidate isolation are not built and not adopted), AUG-07 → O8, AUG-08 → declined (memory D2), AUG-10 → `AC:src/skills/experiment-loop/`, AUG-13 → paid `:43`, C1 — and O10 puts the other seven (AUG-02, -04, -06, -09, -11, -12, -14) to the owner, parked by the 2026-12-12 arena. 8 + 7 = 15, none missing, each with one destination (D7's own row routes the seven to O10). No step of this file builds one: 1.5 measures rtk, it does not build AUG-03. Two drifted pins in D7 re-pointed (memory D2 `:127` → `:130`, paid C1 `:85` → `:91`, traced to commit `f88c7479c`).

## Not in this roadmap

- A context-engine package, Agent Space, a model router, a harness fork, a factory, pricing or a marketplace — each is D1–D3 or an owner decision.
- Any GUI work.
- Auggie as an Agent Nexus suggestion: all four suggestions carry an open licence (`PL:apps/agent-nexus/src/agents.ts:74-79`), Auggie's is proprietary. Not proposed.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Another underpowered or gated run | money spent, nothing decided | power statement before every paid step (1.2, 2.1, 2.4) |
| Cutting cost lowers the pass rate | cheap and wrong | D4 |
| Chasing a vendor number | targets on another corpus | D6 |
| AC steps written here before the cutover | catch-up conflicts | D5, AC-7 |
| Auggie changes again under Harness | tool-name fix goes stale | 3.1 captures first; 3.5 canary; O6 |
| A fourth answer to the same question arrives as a plan | build-out by repetition | D7 maps by id; a repeat with no owner text adds an Arrivals entry, not steps |
