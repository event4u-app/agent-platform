---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
relates:
  - slug: road-to-one-harness-under-every-product
    relation: depends-on
    note: "Its D19, 1.10–1.12 and 9.7 (effect load, hosts, recognition) are this file's gate."
  - slug: road-to-a-browser-the-agent-enters-by-its-own-door
    relation: informs
    note: "Explorers use its public leg; the crowd needs nothing there."
  - slug: road-to-paid-that-takes-nothing-back
    relation: constrains
    note: "Safety stops and the per-run question are never a paid feature."
---

# Road to a crowd that asks before it arrives

> **Source:** `agents/tmp.old/inbox-2026-12-d/m2/` — owner transcript of
> 2026-12-03, second owner turn (`chat.txt:609-611`), two supplied plans and
> an annex. Owner: "browser swarms in agent config/nexus"; "10 user
> gleichzeitig oder 20 auf eine seite schicken"; "einen bestimmten bereich zu
> untersuchen"; "bevor es online geht"; "nicht ungefragt auf produktive
> instanzen gehen, weil wir kein ddos wollen"; "staging und review systeme,
> lokale umgebungen, da wäre das eine option"; "Per opt in ist das natürlich
> auch möglich" (all `chat.txt:609`). <!-- md-language-check: ignore -->
>
> **Pins:** `main@3039c6608`. `NX:` = `apps/agent-nexus/`, `AC:` =
> `apps/agent-config/`, `PL:` = repository root.
>
> **Merged:** operative base is the tree-verified plan; from the other plan
> come shared-record visits with invariants (3.6), the frozen workload (CD14,
> 3.7) and "safety is not a paid feature" (acceptance).

## Goal

From a chat the owner sends a small crowd of simulated visitors through one
area of his own site and gets back a ranked list of what broke or slowed down,
with the evidence for each entry.

Two jobs, kept apart: **explorers** (a few agents with a browser, looking as
different people; tokens per head) and a **crowd run** (code replays a written
visit N times at once; no tokens per head; repeatable). Where a crowd may go is
decided by code from the target's class and the crowd's size. Production and
undeclared hosts are asked every time; hosts that belong to someone else get no
crowd.

## Non-goals

- A load generator of our own (CD3).
- A capacity statement ("handles N users") (CD9; RQ9).
- Load from several machines, a cloud or proxies (several of the owner's own machines:
  `road-to-a-capacity-measured-from-another-machine.md`, RQ9).
- Any crowd on a host the project does not own (CD6).
- A model call in the timed path (CD2).
- Light engines for the crowd: they do not measure the user's browser.
- Standing permission for production, in any form (harness `:53`).
- Edits inside `AC:` before its writer freeze; Phase 3 is handed over.

## What the tree says (verified at `3039c6608`)

| ID | Defect | Evidence |
|---|---|---|
| C1 | "Swarm" means one message to several hosted agents, placed by model cost; nothing is a visitor or a timing. | `NX:src/swarms.ts:1-7`, `:21`; `NX:src/swarm-plan.ts:1-11`; `NX:gui/src/i18n/de/swarm.ts:8` |
| C2 | A swarm has no size limit and no target. | `NX:src/commands/swarm.ts:46`; only `maxBuffer` `:35`, `--limit` `:166` |
| C3 | AC has nothing for a site under concurrent use; no load tool named in a skill. | `AC:src/skills/test-performance/SKILL.md:4`, `performance/SKILL.md:4`, `performance-analysis/SKILL.md:4`; grep artillery/lighthouse/k6 run/locust: 0 |
| C4 | The owner's rule cannot be written: prod reads are "allowed and counted"; no sized effect. | harness `:87` (D4), `:422` (O10) |
| C5 | Target classes are planned only; no source is a URL host. | harness `:92`, `:138-141` |
| C6 | Staging is one class; nothing records what it shares with production. | harness `:93`, `:421` |
| C7 | Written browser visits exist via AC's Playwright skill and are reused for nothing else. | `AC:src/skills/playwright-testing/SKILL.md:4` |

Reused: the swarm for explorers; "unknown means production"; the record
pattern of `swarms.json`; the harness kill switch (`:220`).

## Decisions (proposals)

| ID | Question | Proposal |
|---|---|---|
| CD1 | One thing or two? | Two names: "swarm" stays; replayed visits are a **crowd run** (CQ1). "N users on page X" starts a crowd run; "look at X as different people" starts explorers. |
| CD2 | Who are the many? | Code. Agents write and review the visit before and read evidence after. |
| CD3 | Which runner? | The project's installed one; first choice replays existing Playwright specs (CQ5). None bundled. |
| CD4 | The effect | `load` (harness D19), computed by code from the run's configuration before it starts. |
| CD5 | Unasked where? | `local` up to the ceiling; declared development/review/staging only with `load: yes` and empty `shares`; production and unknown every run (CQ2). |
| CD6 | Foreign hosts | Traffic only to hosts the entry lists; others blocked or stubbed; otherwise one visitor. |
| CD7 | What stops a run | Code: error share, response time over limit for a set time, any "too many" from a host, kill switch, planned end. A stop is a result. |
| CD8 | Writes | Declared per visit; refused on production; elsewhere named test users whose secrets the runner reads from the project's secret place, never a prompt or record. |
| CD9 | What a report may say | What was measured, on which class, crowd model, commit; "server side not seen" where no server evidence was read; never a capacity; on `local` it says generator and site shared a machine. |
| CD10 | What a finding is worth | Each run twice; a difference counts only above the spread between the two. |
| CD11 | Who checks the visit | The owner sees steps and routes before the first non-local run; afterwards code lists routes hit; missing the requested area fails the run. |
| CD12 | Explorers | A preset of the existing swarm: role, own temporary browser folder (public leg), the target host as only address, a member ceiling per host. Never counted as load. |
| CD13 | Where code lives | Types in `packages/harness`; runner wrapper, visit rules and report in AC (handed over); run record, question, live view and stop in Nexus. |
| CD14 | Frozen workload (merged) | Once a baseline exists, the visit, crowd model, size and pass conditions are hashed; a fix loop cannot change them, and a comparison with a different hash is "inconclusive". |

## Phase 0 — Answers and spikes

- [ ] **0.1 Owner answers CQ1–CQ9.** verify: a dated line per answer.
      blocked: owner — CQ8, CQ3's production row and the per-system `shares` facts of CQ7: production load and
      facts about the owner's own systems are owner-reserved (decision-revisit-gate), no council decides them. CQ1's
      explorer name, CQ2, CQ6 and RQ9 were decided by the arena of 2026-12-12 below, CQ4 by the council of 2026-12-15.
      Council (2026-12-07, both seats, subscription; the api pass got no answer) settled
      only what is not owner-reserved: CQ1 "crowd run" for replayed visits, "swarm" stays the hosted-agent
      feature (the explorers' name stays open for Phase 4); CQ3 20 visitors / 300 s off production as a
      provisional hard ceiling (production row and explorer ceiling not decided); CQ7 option 1, a missing
      `shares` asks, and missing, `[]` and listed stay three states. Open for the owner then: CQ2, CQ4, CQ6,
      CQ8, RQ9, CQ3's production row and the per-system `shares` facts of CQ7. CQ5 (council, second pass,
      both seats, after 0.2): R1, `playwright test` replaying the visit spec, because CD3 fixes "replays existing
      Playwright specs" and R2 would be a generator of our own; its memory cost at 20 visitors is a reason to
      re-spike a shared-browser R1, not to switch. The overlay config pins retries, web server and global setup.
      Arena 2026-12-12 (the owner routes questions to the council or an arena; the council's seats unanswered
      since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral
      prompt, the table's options verbatim, no proposal shown; ≥ 60 % decides, a split stays the owner's; record
      `agents/runtime/council/arena-2026-12-12/`, local; each verdict a default the owner can change):
      - CQ1 explorers' display name — "explorers" (German "Erkunder") / another word: **"explorers" / "Erkunder",
        16 of 16**; the internal `EXPLORER_NOUN` stays apart from the label. Reason: says what the members do in
        both languages and collides with neither "swarm" nor "crowd run". Dissent: none. Revisit if the window
        shows another feature named "explorer". In place: `NX:gui/src/i18n/{en,de}/swarm.ts`, pinned by
        `NX:gui/src/i18n/explorer-label.test.ts` (2026-12-12).
      - CQ2 — 1 unasked once `load: yes` is set / 2 asked every run: **1, 14 of 16.** Reason: `load: yes` is
        already the target's explicit opt-in; production is excluded. CD5's other condition stays: unasked only
        with `load: yes` **and** an explicitly empty `shares`; a missing `shares` still asks (CQ7). Dissent (2): consent at the time of use.
        Revisit if a run hits a shared system whose `load: yes` was stale.
        Built 2026-12-12 as the harness setting `loadGate.loadYesUnasked` (default true = option 1; false = asked every
        run), read by `decideLoad` and the gate (`decide({ loadGate })`) and by the crowd card (`cardVerdict`, Nexus). A
        review system is a development or staging entry. A Nexus crowd run is still started by the person; the
        verdict is the card's advice. Tests: `packages/harness/test/load-cq.test.mjs`, `NX:tests/crowd-target.test.ts`.
      - CQ6 — 1 yes, named test users, mail and payment stubbed / 2 never: **1, 14 of 16.** Reason: write paths
        are where concurrency defects live; stubs keep them off real mail and money. Dissent (2): never write.
        Revisit if a staging write reaches a real mailbox or payment provider.
        Built 2026-12-12 as `loadGate.declaredWrites` (default true = option 1; false = a writing load on development
        or staging is refused): a writing load runs unasked only with the entry's `testUsers` and `Load.stubs` naming
        `mail` and `payment`, else it is asked and the reason names what is missing. The crowd card plans reading loads
        only until the visit contract (3.1, handed to AC) declares writes and stubs. Tests: `packages/harness/test/load-cq.test.mjs`.
      - RQ9 — 1 defects under concurrency only (this file) / 2 also capacity, as its own roadmap with more than
        one machine: **2, 10 of 16.** Reason: honours the owner's "Last … verbessern" without widening this
        file; capacity gets its own roadmap. Dissent (6): keep to defects only. Revisit if that roadmap finds
        no second machine to run on. Drafted 2026-12-12: `road-to-a-capacity-measured-from-another-machine.md`
        (its steps that need the owner's machines stay open there).
      - CQ4 — 1 fixed number at once / 2 arrivals per second: **split, 8 to 8** in the arena.
      - CQ4, council 2026-12-15 (both seats, subscription, prompt with both options verbatim and both arena sides,
        no proposal; record `agents/runtime/council/crowdq-cq4-prompt.md` and `responses/crowdq-cq4.md`, local):
        **1, fixed number at once, 2 of 2.** Reason: a fixed count backs off when the site slows, and with the
        generator on the same machine (0.3: p95 3-8x) and a timing spread near 0.8 (0.4) an arrival rate's
        queueing signal cannot be read. Option 2 is not offered: both seats want its meaning settled first (visits
        in flight capped at the ceiling, extra arrivals dropped and counted, the drain inside the 300 s, evenly
        spaced or seeded arrivals). Dissent: none on the default; the openai seat graded "arrival mode finds
        churn defects" as speculative. Revisit if 0.4 on a quiet machine shows the closed model hides waiting, or
        a finding appears only under an arrival rate. In place: the Nexus crowd card and runner run closed crowds
        only (unchanged); the gate (`NX:`'s vendored harness) now sizes an arrival-rate load only with a positive
        rate, and `vegeta attack` only by `-max-workers` (its `-workers` is a starting count, not a cap: a line
        without `-max-workers` was sized as 10 visitors and ran unasked on local). Tests:
        `packages/harness/test/load-model.test.mjs`, `test/fixtures/load-commands.json` (2026-12-15).
- [x] **0.2 One visit, three runners** at 1, 10, 20 visitors against a local
      fixture site: generator memory and CPU, per-step reporting, host
      blocking, stop on condition. verify: table in `agents/evidence/`; picks CQ5.
      done: 2026-12-07, `agents/evidence/crowd-spikes/RESULTS.md` (local only), single runs under load
      average 70-200. At 20 visitors: R1 `playwright test` 9134 MB / 1.25 CPU-s per visit, R2 one browser
      with N contexts 2352 MB / 0.50, R3 a browser per visitor 8448 MB / 1.30. Host blocking held in all three
      (route allow-list; dead proxy with loopback bypass); the name-only resolver rule misses IP literals.
      Stop on condition worked in all three; SIGTERM cleared R2's tree in 108 ms, R1's in 3.4 s, R3 left 40 of
      132 processes without a forwarding handler. k6, locust, artillery: not installable without the network.
- [x] **0.3 Generator and site on one machine:** how far the site's timings
      move from the generator alone. verify: numbers; they set CD9's `local` wording.
      done: 2026-12-07, same file. At 20 visitors R1 and R3 moved the site's own p50 about 2x and p95 3-8x
      (probe p95 9-13 ms → 34-44 ms); R2 left them near baseline. CD9 wording for `local`: generator and site
      shared one machine; same-machine comparison only, never against staging or production.
- [x] **0.4 Run-to-run spread:** five runs on `local`, and on one staging
      system if allowed. verify: spread per measure; sets CD10's floor.
      done: 2026-12-07, same file, R2 at 10 visitors, five runs on `local`: spread (max-min)/mean visit p50
      0.86, p95 0.78, steps 0.46-1.22, throughput 0.64, errors 0. Floor for CD10 on this loaded machine: 1.0 for
      timings, 0.65 for throughput; repeat on a quiet machine before tightening. Staging not run: no staging
      system is allowed for this lane.
- [ ] **0.5 An explorer's pace** in requests per minute. verify: recorded.
      blocked: a real browser tool driving a real browser (the host tool is BQ8 in the browser roadmap, open; a
      Playwright browser download or the person's own Chrome is outside the probe protocol) and several explorer
      runs for a pace — the protocol's one small run per step gives one sample (2026-12-16, screened under the
      probe protocol, not run).
- [x] **0.6 What host hooks see** of a runner command line (harness 0.2).
      verify: recorded envelopes.
      done (2026-12-16, probe protocol: council split B/D then arena 13:1, record `PL:agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`,
      `responses/2026-12-16-probe-runs-on-subscription.md`, `arena-2026-12-16-probe-runs/tally.md`, local): one haiku run per case on a
      flat seat, throwaway temp project, `--setting-sources project`, the recorder refusing so the line never ran.
      Claude 2.1.332 and codex-cli 0.172.0 both hand a PreToolUse hook `tool_name: "Bash"` and the line the model wrote,
      verbatim, in `tool_input.command` (Codex's own `/bin/zsh -lc '…'` wrapper is not in the envelope). The real crowd
      seam (`buildCrowdSeamEntry`, its own state root) refused `k6 run --vus 20 …` in a live session on both hosts while
      `echo probe-ok` passed. Codex ran the hook from a session `-c hooks.PreToolUse=…` only with
      `--dangerously-bypass-hook-trust` (it otherwise wants the hook's trust persisted in the profile, which the probe
      did not write); a project `.codex/hooks.json` is ignored in an untrusted project. Recorded envelopes, sanitized:
      `NX:tests/fixtures/hook-envelopes/{claude,codex}-bash-{runner,echo}.json`, run through the seam in
      `NX:tests/hook-envelopes.test.ts`. Not recorded: agy (Antigravity), no tool-call hook known there.
      Probe script and raw runs: `PL:agents/evidence/hook-envelope-probes-2026-12-16/` (local).

## Phase 1 — Gate (in the harness roadmap)

Steps live there: D19, 1.10 `Load`, 1.11 hosts, 1.12 decision table, 9.7
recognition, O10 amended. This file checks only that they landed.
- [x] **1.1 Harness steps landed.** verify: the four ids `[x]` there.
      done (2026-12-07): `road-to-one-harness-under-every-product.md` 1.10 (`Load`), 1.11 (hosts), 1.12 (decision table) and 9.7 (recognition) are `[x]`.

## Phase 2 — Run record and question (Nexus)

- [x] **2.1 `crowd-runs.json`** beside `swarms.json`: target host and class,
      `Load` planned and as run, visit name and hash, commit, runner and
      version, start, stop reason, evidence location. No bodies, no secrets.
      verify: shape test; a run that dies half-way shows as started.
      done: 2026-12-08, `NX:src/crowd-runs.ts` (origin and path without query, `Load` planned and as run with
      requests counted at the gate proxy, visit sha, runner and version, stop reason, routes hit, evidence
      folder); store-manifest rows `crowd-runs` and `crowd-evidence` with their way out (`crowd remove`, trim to
      50, `uninstall --force`). tests/crowd-runs.test.ts "a run that dies half-way shows as started", the
      damaged-file and kill-switch fail-closed tests, `cli-snapshot` pin of `crowd list --json`.
- [x] **2.2 One run per target host at a time.** verify: two starts.
      done: 2026-12-08, `claimHost` under the store lock; loopback names fold to one destination and extra
      hosts occupy too; a lost run keeps its host until its processes are confirmed gone. tests/crowd-runs.test.ts
      "two runs on one host", F2-9, F1-1.
- [x] **2.3 Question card:** target, class, what the entry shares, size in
      plain words, writes, stop conditions; the harness question component;
      every language. verify: render test; a production card cannot be
      answered by a seat.
      done: 2026-12-08, `NX:src/crowd-card.ts` and `NX:gui/src/v3/crowd.tsx` (namespace `crowd`, en and de):
      target, class, environment file, shares (not recorded / nothing / listed), size in words, writes, stop
      conditions, visit and sha, hosts, honesty lines. Start only from a terminal (host typed back) or the window
      (`--from-window`); no seat path. gui/src/v3/crowd.test.tsx "a production card and an unknown card ... no
      answer button"; tests/crowd-card.test.ts.
- [x] **2.4 Live view and stop** on the swarm page pattern, own entry under
      "What to start". verify: stop ends the fixture run within its grace time.
      done: 2026-12-08. The Crowd runs page, live view, Stop / Stop again and the kill switch (tests/crowd-supervise.test.ts
      stop tests, tests/crowd-runner.test.ts real-Chromium fixture run, gui/src/v3/crowd.test.tsx). New crowd run is back
      under "What to start" (ask only, `crowd ask --json`). A start from the window now needs a native confirmation the
      webview cannot produce: `crowd_start` (`NX:gui/src-tauri/src/crowd_confirm.rs`) reads the run through `crowd show`,
      shows a Rust-side dialog (tauri-plugin-dialog =2.7.3, Apache-2.0 OR MIT, no `dialog:*` permission for any webview;
      Start is never the Return or Escape button), then writes a one-time proof (token hash, 60 s, the run's facts and
      hosts) and runs `crowd answer --start --from-window` with the token in the CLI's environment only. The CLI
      (`NX:src/crowd-confirm.ts`) refuses without a matching, unexpired, unused proof; the webview's allowlist keeps
      `--decline` only. The terminal path is refused below an agent or in the app's own terminal (`NX:src/crowd-answerer.ts`).
      Proofs: store-manifest row `crowd-confirm` (consumed on use, swept when expired, `crowd remove`, uninstall).
      tests/crowd-confirm.test.ts (forged, reused, expired, too long, future, facts and hosts mismatch, symlink),
      tests/crowd-answerer.test.ts, `cargo test` crowd_confirm::tests and cli::tests::only_the_native_crowd_start_carries_an_environment,
      gui/src/capabilities.test.ts (crowd_start main only, no dialog permission), gui/src/crowd-confirm-strings.test.ts.
      Residual, stated: a process of the same OS user can still write a proof and set the environment; 3.5 now refuses
      the direct forms an agent's tool call takes, and names what it cannot see.

## Phase 3 — Handover to AC (arrival on AC's roadmaps)

blocked (3.1–3.4, 3.6, 3.7): edits in `AC:` (agent-config's own repository until cutover 6.2); handed over.
3.5's Nexus side is built here (2026-12-08); AC's own hook dispatcher for sessions outside Nexus profiles stays handed over with 3.2.

- [ ] **3.1 Visit contract:** a browser spec plus header: area (routes), `writes`,
  hosts needed, stubs, test users by reference.
- [ ] **3.2 Command** "N visitors on <url or area>": find or write the visit, show
  it (CD11), compute `Load`, ask through the gate, start the runner with host
  blocking and stop conditions, run twice.
- [ ] **3.3 Report** per CD9, ranked; per finding step, route, measures, failed or
  slow requests, a pointer from `performance-analysis`; a line per kind of
  evidence: read or not read.
- [ ] **3.4 Skill** carrying the method (closed and open crowd, think time, what a
  local run proves, what a stop means), as an extension of an existing skill
  unless a growth claim is recorded.
- [x] **3.5 Hook side:** the gate's seam for runner command lines (after 0.6).
  done: 2026-12-08, Nexus side. `NX:src/crowd-seam.ts`: a synchronous Claude `PreToolUse` hook (`asw_crowd_seam`,
  matcher Bash|Write|Edit|MultiEdit|NotebookEdit) installed with the guard by `NX:src/hooks.ts` into every profile
  Nexus hooks, removed with them (`hooks uninstall`, `uninstall`). It refuses an agent's tool call that writes the
  window's proofs (`crowd-confirm/`) or the crowd store (`crowd-runs.json` and its lock), names the proof token, starts
  or re-enables a crowd (`crowd on`, `answer --start`, `--from-window`), or runs a load runner the harness recognises
  (9.7 `loadcmd`) anywhere but `local` within its ceiling or on the runner's own cloud (`k6 cloud`), a Playwright run
  above the local ceiling, or a runner line it cannot read with certainty; nested `sh -c`/`bash.exe -c`/`eval` lines,
  subshells and `.exe`/`.cmd` runners are decided like the plain line. A shell prefilter keeps ordinary Bash calls off
  node. Only the seam's own refusal blocks: the seam turns its own errors into a refusal, and when `agent-nexus` cannot
  run it at all (not on a desktop-started Claude's PATH, an older CLI) the call goes through with a stderr note rather
  than block every write. The CLI refuses the window path below an agent too (`windowRefusal`, before the proof is used up).
  tests/crowd-seam.test.ts, tests/hooks.test.ts (install, migration, removal), tests/crowd-answerer.test.ts,
  tests/crowd-confirm.test.ts; three Codex passes (`agents/evidence/crowd-seam-2026-12-08/`, local only). Built on Claude's documented envelope; 0.6's recording on real hosts stays open.
  Residual, stated: script files run later, encoded or built-up text, Codex sessions (installed
  since 3.8; until the person approves it in Codex, and not on Windows), agy sessions (no hook that holds a
  tool call), profiles without Nexus hooks, a nested `claude` started with a trimmed PATH or an older CLI first on PATH, a Bash write through a symlink made
  earlier without naming the crowd files, and a re-parented process
  with a stripped environment. Only an OS
  identity (the signed app as the trust anchor) would close a same-user boundary — owner question.
- [ ] **3.6 Shared-record visits** (merged): several test users on the same
  records; invariants (no lost update, no duplicate, no cross-tenant read)
  declared before the run and checked by code after it.
- [ ] **3.7 Comparison** against a baseline only with the same CD14 hash; a fix
  loop may change code, never the visit, size, conditions or evaluator.
- [x] **3.8 Codex seam** (Nexus side, after 0.6): the crowd seam as a Codex `PreToolUse` group in the profile's
  `$CODEX_HOME/hooks.json`, beside the lifecycle hooks `NX:src/codex-hooks.ts` already installs, removed with them;
  its trust shown like theirs (Codex runs it only once the person trusts it; Nexus never writes that approval).
  verify: install, removal and trust tests; a recorded Codex envelope (`NX:tests/fixtures/hook-envelopes/`) refused
  through the installed command. Recorded 2026-12-16 (0.6's probe): a Codex file write reaches the hook as
  `tool_name: "apply_patch"` with the whole patch in `tool_input.command` (`*** Add File: crowd-confirm/probe.txt`,
  path relative to `cwd`; `NX:tests/fixtures/hook-envelopes/codex-apply-patch.json`); the seam's write branch knows
  only Claude's tool names, so the Codex seam needs a reader for the patch's `Add/Update/Delete File:` and `Move to:`
  lines. Unmeasured: the trust hash Codex records for a `pre_tool_use` handler (`codexTrustHash` was measured on the
  three lifecycle events only), so its trust state is shown only after that is recorded.
  done (2026-12-16): `NX:src/codex-hooks.ts` installs the seam as one synchronous `PreToolUse` group
  (`matcher: "Bash|apply_patch"`, `{type, command, timeout: 10, async: false}`, the same shell command as Claude's,
  running `agent-nexus` itself, never the relay) beside the lifecycle hooks; known by its command (`isSeamCommand`), as
  `hooks.json` carries no marker. `hooks install|uninstall --provider codex` add and remove it with the rest; `hooks status`
  and a relay move bring an install from before 3.8 up to date (Codex then asks once more). Trust is counted like the
  lifecycle hooks'. `NX:src/crowd-seam.ts` `patchPaths` reads `*** Add File:`, `Update File:`, `Delete File:` and
  `Move to:` (blanks and a here-document around the patch allowed); every path is decided as a write tool's path (symlinks,
  case folding, cwd), and a patch with no file line, an empty path or an unknown header in the first column is refused.
  Decision (lane): no Codex seam on Windows (`codexSeamCommand` → null; the seam is POSIX sh and Codex's hook shell
  and failure handling there are unmeasured), stated in the docs as not closed. Trust hash measured (probe protocol,
  record `PL:agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `responses/…`,
  `arena-2026-12-16-probe-runs/tally.md`, local): codex-cli 0.172.0 on a throwaway `CODEX_HOME` (dummy API key, no login,
  no model call), "Trust all and continue" wrote `<hooks.json>:pre_tool_use:0:0` with the hash `codexTrustHash("pre_tool_use",
  handler, matcher)` computes (`NX:tests/fixtures/codex-hook-trust/`). tests/crowd-seam-codex.test.ts (reader, decisions,
  the recorded envelope refused through the installed command and the seam's CLI entry), tests/codex-hooks.test.ts
  (install, migration, removal, Windows, the measured trust hash, trust states, CLI install/uninstall). Not covered: a
  live Codex session refusing through the installed and approved group (0.6 showed the same command refusing with
  `--dangerously-bypass-hook-trust`), Codex on Windows.

## Phase 4 — Explorers (owned with the swarm roadmap of the same round)

Council 2026-12-10 (subscription seats; anthropic answered, openai timed out, quorum 1 of 2; the api pass got no seat;
prompt and answer local under `agents/runtime/council/`): CQ3's explorer row — 5 members per host for every target class,
stored as an editable default (`swarm explorers set --max-per-host N`, 1–12); production and unknown are gated by the
per-start ask, not by a lower number. CQ1's explorer name — "explorers" as a working name a developer may choose, the
internal identifier kept apart from the display label (`EXPLORER_NOUN`), the owner informed; dissent recorded: the
openai seat's first round wanted the name put to the owner, so CQ1 stayed listed for the owner (arena 2026-12-12:
"explorers" / "Erkunder", 16 of 16, step 0.1). Council risk noted and
built: on production or unknown the members are told to act read-only.

- [x] **4.1 Member ceiling per host** in the swarm start. verify: above it → refused with the number.
      done: 2026-12-10, `NX:src/swarm-target.ts` (`ceilingRefusal`, `hostMembers`; loopback spellings fold through
      crowd's `hostKeys`), checked under the swarm store's lock (`addSwarm` check), refused never truncated; setting
      `explorers.json` (store-manifest row `swarm-explorers`, way out `swarm explorers reset`). tests/swarm-target.test.ts
      "4.1: members per host …", "4.1: above the ceiling …", "4.1: a start above the ceiling writes and starts nothing".
- [x] **4.2 Target on the swarm;** class resolved before the first member;
      production and unknown ask. verify: tests per class.
      done: 2026-12-10, `swarm start --target URL` resolves the class with crowd's `classifyHost` and the project's
      environment file before anything is written; local and declared development/staging start; production and
      unknown are refused unless the person types the host back (`--confirm-host HOST:PORT`) in their own terminal
      (crowd's `terminalRefusal`: never below an agent, a Nexus pane or the app terminal); recorded as
      `target.confirmed`. tests/swarm-target.test.ts "4.2: …" (local, unknown, production, development/staging, bad URLs).
- [ ] **4.3 A browser per member** = the public leg with its own folder;
      offered only once the agent-seat roadmap's 3.1 exists.
      verify: two members never share a folder.
      blocked: `apps/agent-nexus/agents/roadmaps/road-to-a-browser-the-agent-enters-by-its-own-door.md` 3.1 is still open
      (rechecked 2026-12-15)
      (its failed-tool clause waits on spikes 0.3–0.5 on the owner's machine, BQ8); until it closes, explorers browse with
      whatever tools their session has and "Visit only <host>" is an instruction, not a fence.
- [x] **4.4 Roles** in an editable list; each member's first message names
      role and area. verify: record shows each role.
      done: 2026-12-10, `swarm explorers set --roles a,b` (or `--roles` on the start), cycled over the members, stored as
      `members[].role`; each first message is `explorerPreamble` (role, area, only address; read-only line on production
      and unknown) then the task, also for a member the machine held and started later; the task is read back through the
      preamble (`taskCandidates`). Window: role and target on the swarm card (en, de). These are labels for an agent, not
      AC role agents (swarm roadmap's deferred row). tests/swarm-target.test.ts "4.4: …", gui/src/v3/swarm.test.tsx.
- [ ] **4.5 Findings → visit** only through 3.2. verify: no path writes a visit without showing it.
      blocked: needs 3.2 (the AC command, handed over; agent-config's repository until cutover 6.2).

## Phase 5 — Production, last and only by answer

blocked (5.1–5.4): owner (CQ8, CQ3's production row); until then the crowd command refuses production and unknown targets.

- [ ] **5.1 Read-only visits, own lower ceiling, a time window** on the card.
      verify: writing visit refused; run outside the window refused.
- [ ] **5.2 Every request carries the run id** in a header.
      verify: header in the fixture site's log.
- [ ] **5.3 Hoster note** on the card for a hosted target; owner confirms he
      read the hoster's test rules. verify: note shown.
- [ ] **5.4 No re-run from the record** without a new answer. verify: test.

## Acceptance criteria

- "Send 20 visitors to <area>" from a chat ends in a ranked report, a
  question, or a refusal with its reason (owner: "10 user gleichzeitig oder 20").
- No crowd reaches production or an undeclared host without the owner's answer
  for that run, in any mode incl. auto (owner: "nicht ungefragt … kein ddos").
- Local targets, and declared development, review and staging targets opened
  with `load: yes`, run without a question up to their ceiling (owner: "da wäre
  das eine option").
- Production is possible by answer, read-only, small (owner: "Per opt in").
- A run that never touched the named area fails (owner: "bestimmten bereich").
- No crowd request goes to a host the project does not own.
- The size is on the card before the run and in the record after it.
- The token cost of a run does not grow with the number of visitors.
- No report states a capacity or a finding below the run-to-run spread.
- The per-run question, the stop conditions and the kill switch are in every
  edition, paid or not.

## Stop rules

| If | Then |
|---|---|
| a crowd ran on production or an unknown host unasked | crowd runs off everywhere; defect |
| 0.2: no runner can block hosts | one visitor for every visit reaching an outside host |
| 0.3: the generator moves timings more than 0.4's spread | `local` reports carry failures only |
| 0.6: no hook sees the visitor count | only the platform's own command covered; hand-written loops named as not covered |
| "too many" from a host not ours | that host blocked for the visit; run void |
| explorers at the ceiling exceed the CQ3 rate | pause per member or fewer members |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Many protocol visitors beside a few browser ones (hybrid; a protocol runner's license reviewed first) | a finding 20 browser visitors cannot reproduce, on a target allowing more |
| Open crowd model (arrivals per second) as an option | 0.4 on a quiet machine shows the closed model hides waiting, or a finding appears only under an arrival rate (CQ4, council 2026-12-15); first its meaning: in-flight cap at the ceiling, drops counted, drain inside the time, seeded arrivals |
| Reading server traces or APM by the platform | two projects use the same monitoring product and the agent's tools do not reach it |
| Crowd as a step before a merge | 0.4's spread small enough on one review system for three weeks |
| Persona and accessibility explorers | the swarm roadmap adopts roles; accessibility through the existing audit skill |
| Findings kept across projects | the memory roadmap carries a project-scoped class for them |
| Load from a second machine / capacity | RQ9 option 2 (arena 2026-12-12): `road-to-a-capacity-measured-from-another-machine.md` |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Staging shares a database or outside account with production | production slows or an account is blocked | `shares` → ask; CD6 |
| A host declared staging is production | crowd on production | owner-confirmed, hashed environment file; production marker wins |
| A writing visit sends real mail or orders | people get mail, data polluted | CD8, stubs, test users |
| A trivial visit finds nothing | false calm | CD11 |
| A slow machine makes the site look slow | wrong finding | 0.3, CD9, CD10 |
| Twenty explorers started "as users" | tokens, no load | CD1, 4.1 |
| An agent writes its own loop | the gate sees nothing | named as not covered; harness self-report |
| A fix agent shrinks the visit to win | false improvement | CD14, 3.7 |
| The hoster reads the run as an attack | blocked addresses | 5.2, 5.3, one machine |
| A protocol runner's copyleft license | distribution duty | external runner only, never bundled; review before Deferred row 1 |

## Owner decisions

| ID | Question | Options | Proposal |
|---|---|---|---|
| CQ1 | Names | 1 "swarm" for agents, "crowd run" for replays · 2 one word for both | 1 |
| CQ2 | Development, review, staging | 1 unasked once `load: yes` is set · 2 asked every run | 1 |
| CQ3 | Ceilings | 20 visitors / 5 min off production; 5 / 2 min on production; 5 explorers per host | as listed |
| CQ4 | Crowd model | 1 fixed number at once · 2 arrivals per second | 1 (council 2026-12-15: 1, step 0.1) |
| CQ5 | First runner | the one replaying existing browser tests, if 0.2 confirms | – |
| CQ6 | Writes on staging | 1 yes, named test users, mail and payment stubbed · 2 never | 1 |
| CQ7 | What each staging/review system shares with production | needed for harness 1.11; without it every entry asks | – |
| CQ8 | Production now or later | 1 after a month of runs elsewhere · 2 now | 1 |
| RQ9 | "Performance und last … verbessern, bevor es online geht": capacity too? | 1 defects under concurrency only (this file) · 2 also capacity, as its own roadmap with more than one machine | 1 |

## Estate reconciliation

- Harness steps are not duplicated here (Phase 1 checks they landed).
- AC steps are an arrival on AC's roadmaps, not edits from this repository.
- Explorers (Phase 4) overlap the swarm subject of the same round; whichever
  swarm roadmap is adopted owns membership and evaluation, this file only the
  ceiling, target class and browser per member.
- Not created: a sixth product, a load engine, a "swarm that proves the
  product" roadmap (its surviving points are 3.6, 3.7, CD14 and the
  acceptance line on paid editions; the rest are Deferred rows).
