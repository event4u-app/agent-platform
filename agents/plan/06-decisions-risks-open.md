# 06 — Decisions, risks, open questions

> Every open owner question from rounds `inbox-2026-12-d` to `inbox-2026-12-g`, with options and the agent's
> recommendation. Only the steps a question names wait on it; the rest of each roadmap
> proceeds. The authoritative text of each question lives in its roadmap; this page is the
> one place to read them together.

## 1. Owner decisions — ordered by how much work they unblock

| # | Question | Options | Recommendation | Blocks | Roadmap |
|---|---|---|---|---|---|
| 1 | **Platform O3** — a standalone Agent Browser? *6th arrival* | (1) not now: second seat + gate · (2) a person's pane in Nexus · (3) Electron app · (4) Chromium fork | **(1)** — the seat and the gate need no app and cover the agent case | browser app, pane | [11](11-browser-and-crowd.md) |
| 2 | **Platform O6** — any new network listener? | keep closed · open for a relay only · open for a public API | **keep closed** until a named user needs a cloud to call in | relay, phone app, public API, cloud MCP, Alexa free text | [16](16-voice-and-doors.md), [14](14-launch-copy-drop-shot.md) |
| 3 | **OQ-V1** — may Siri / Home Assistant **start** sessions? | (a) no: they answer, read status, deny · (b) yes, with a receipt and over SSH only · (c) yes, everything | **(b)** — changes the "no remote start" rule in `NX:src/remote.ts:14-15` on purpose and visibly | voice Phase 6 | [16](16-voice-and-doors.md) |
| 4 | **OQ-S5** — the MCP "never" class against "alles steuerbar" | (a) a "never" class enforced in the server · (b) everything reachable at tier 3 | **(a)** — never: change permission mode, account, "always allow", delete history | doors Phase 8 | [16](16-voice-and-doors.md) |
| 5 | **Bar O1** — product cut and home | (a) inside Nexus · (b) inside Nexus, code in `packages/` · (c) new `apps/<name>/` now · (d) separate products | **(a)**, move to (b) when a user without Nexus is named | seam step 1.1, standalone installer | [14](14-launch-copy-drop-shot.md) |
| 6 | **Council Q1** — tier ceilings | approve T0–T2 · T0–T4 · none | **T0–T2 now**; T3 can reach 19 calls against a default cap of 10 | council T3–T4 | [12](12-council.md) |
| 7 | **Council Q2** — what "rethinking of models & roles" means | depth only · depth plus seat swap / added role within the ceiling | **the second** | council Phase 3 rungs | [12](12-council.md) |
| 8 | **Swarm O-Q1** — how many shapes | three now · ten presets on a shared runtime | **three**, rest behind triggers | swarm Phases 5–6 | [15](15-swarm.md) |
| 9 | **Swarm O-Q3** — what gain justifies what price | a number written before 0.3 runs | owner sets it; agent proposes "3 of 10 more solved at ≤ 2× cost" as a starting point | swarm 0.3 verdict | [15](15-swarm.md) |
| 10 | **Swarm O-Q6** — judge family | blind judge from a contestant family is enough · a paid third family must judge | **enough when blind and read-only**; third family when available | swarm Phase 4 | [15](15-swarm.md) |
| 11 | **BQ2 + BQ3** — agents act in signed-in sessions? | no · yes, agent seat only, class C · yes, everywhere | **agent seat only, `act` origins, class C** | browser Phase 4 | [11](11-browser-and-crowd.md) |
| 12 | **CQ2 + CQ7** — staging unasked with `load: yes`? | ask every run · unasked when it shares nothing with production | **unasked only when CQ7 shows it shares nothing** | crowd Phase 2 | [11](11-browser-and-crowd.md) |
| 13 | **OQ-S1 – S2** — CLI shape (OQ-S3 answered, see below) | `nexus` bin (collides with npm `nexus-cli`) · `agent-nexus` + alias · provider UI or Nexus TUI · "Agent Core" vs `packages/core` | **`agent-nexus` with an opt-in alias; provider's own UI; keep `packages/core` as the account layer, name the session core inside Nexus** | doors Phase 1 | [16](16-voice-and-doors.md) |
| 14 | **E1** — Intent's origin (*3rd arrival*) | reword · keep · verify the NOTICE first | **verify the NOTICE first** — the old answer rested on "unverifiable offline" | capabilities Phase 4 | [13](13-capabilities.md) |
| 15 | **Required check on `main`** | set now · later | **now** — the ruleset check can then start | agent-config 1.6/1.7 | [13](13-capabilities.md) |
| 16 | **Cost O10** — v4 build-out | park until readings · pick named packages · decline | **park** until 1.5 and the retrieval verdict exist | — | [10](10-cost.md) |
| 17 | **Cost O6** — Auggie as a host | follow 1.x · freeze 0.x · retire | unchanged from the roadmap | Phase 3 tool names | [10](10-cost.md) |
| 18 | **Bar O5/O6** — reach and remote drafts | SSH only · relay / phone (needs O6) | **SSH only**; a remote draft without Enter, lease respected | bar Phase 4 | [14](14-launch-copy-drop-shot.md) |
| 19 | **OQ-V4** — Alexa / Google | fixed phrases via Home Assistant · free text (needs O6) | **fixed phrases** | voice Phase 7 | [16](16-voice-and-doors.md) |

<!-- md-language-check: ignore -->

Settled in this round by the owner's own words, not asked again:

| Point | Owner words | Effect |
|---|---|---|
| ⌘Space in the first bar release | "auf jeden Fall über einen Shortcut wie CMD + Space" | the supplied two-week gate is not taken; a fall-back counter is information only |
| roles and styles in the plain `/council`; agent picks unless told | `m3` turn 2 | council D-rows, acceptance AC-1 (user names win) |
| use a package for voice instead of building one | `m7` turn 1 | voice Phase 0 benchmark picks it |
| **OQ-S3** (4th arrival) — Agent Core / SDK | answered 2026-12-05: "Jetzt umbenennen + Pakete" | account layer → `packages/accounts`; `packages/agent-core` (session core) and `packages/agent-sdk` (typed client) now, bundled, not published (names: agent's proposal); doors 3.0, 3.1, 5.4; platform R5/6.3 amended |
| **OT1** — worktrees as the base in agent-config | answered 2026-12-05: option 2 | the repository default also applies to AC implementation commands; one task, one tree; boots-ready 6.3–6.4 |
| **OT2** — ship message | answered 2026-12-05: option 3 | prefilled from the title, a "Suggest" control asks the session's agent (tree 3.5) |
| **K2** — may a window clear on its own (round `-f`) | answered 2026-12-05: "option 1, aber die einstellung global, nicht je account" | offer at send plus one global opt-in, after measurement 0.4 (window 5.1–5.2) |
| **OQ-S4** — chat outlives its window | answered 2026-12-05: never | ADR-009 stands; doors Phase 10 dropped; attach between turns only |
| **J-Q1** — repository in several projects (round `-g`) | answered 2026-12-06: 2 | several allowed; an ambiguous folder asks or stays unassigned; projects 1.3 |
| **R-Q1** — where the project tree lives (round `-g`) | answered 2026-12-06: 1 | a fixed left panel like the Sessions window; no docking or resizing for now (tree R15) |
| **AC-H** — where the agent-config share of round `-h` is written | answered 2026-12-06: a worktree from AC `main` | six AC files written there, uncommitted ([22 §5](22-what-the-videos-brought.md)) |
| **AC-T** — `AC: later/road-to-reach-transcribe.md`, 3rd arrival (round `-h`) | answered 2026-12-06: 2 | stays in `later/`; the ASR-language defect step is open outside its blocker |

<!-- md-language-check: ignore -->

## 2. Defects found in the tree

These are facts at `3039c6608`, not proposals. Each has a fix step.

| Defect | Evidence | Fix |
|---|---|---|
| `swarms.json` stores prompt text and comparison notes — privacy T8 is false since PR #26 | `NX:src/swarms.ts:42,52,89` | swarm Phase 1; privacy T8 annotated |
| `runSelf` spawns synchronously with no timeout | `NX:src/commands/swarm.ts:34` | swarm Phase 1 |
| a `swarms.json` whose read fails is treated as empty and replaced | `NX:src/swarms.ts:113-118` | swarm Phase 1 |
| the council seating resolver has no caller on the run path, although the archived roadmap marks it done | `AC:src/scripts/ai_council/seating.ts` (only caller: its test) | council Phase 0 |
| Nexus worktrees live outside AC's cleanup roots, so they are never removable | `NX:src/start-choice.ts:49`; `AC:…/worktree_cleanup_check.ts:234,722` | tree Phase 1 (one shape) |
| a copied `.env` makes every worktree unremovable | `AC:src/scripts/_lib/worktree_ignored.ts:47` | boots-ready 6.1 |
| a chat cannot get its own worktree | `NX:gui/src-tauri/cli-allowlist.json:226-227`; `bridge.ts` 0 hits | tree 2.2 |
| a tab stays on the ended session after `/clear`; name and pin are lost | `NX:gui/src/v3/tabs.ts:36-39`; `NX:src/store/store.ts:75-78` | window Phase 1 |
| `gitFacts` reads `.git/HEAD` directly, so every handoff brief from a linked worktree has no branch | `NX:src/handoff.ts:35-52` | tree 1.5 |
| an unchanged Codex session spawns `codex app-server` on every read | `NX:src/commands/bridge.ts:152-155` | views 1.2 |
| the plan's own tree page (17 W1, 03 §6, the lifecycle graphic) still named `.claude/worktrees` after ADR-012's council amendment chose `<repo>/.worktrees/<name>` | ADR-012 decision 1; `NX:src/worktrees.ts:6-9` | corrected in round `-g` (plan only; code was already right) |
| a project exists only while one of its sessions is listed; the start choice is window-only | `NX:gui/src/v3/adapter/data.ts:648-655`; `NX:gui/src/settings-store.ts:1088,1105` | projects Phases 1–2 |
| `media_bundle` calls `whisper-cli` without `-l`; its default is English, so German speech is transcribed as English | `AC:src/scripts/media_bundle.ts:811-815`; `whisper-cli --help` (`-l` default `en`) | AC reach-transcribe step (round `-h`) |
| a session in a parent folder of several repositories has no Git at all | `NX:src/git-facts.ts:112-116` | projects 4.4 |
| two council stubs are past their own review dates | `AC: stubs/road-to-council-cost-truth.md`, `stubs/road-to-gate-council-auto-dispatch.md` | owner review |

## 3. Recurrences

| Subject | Arrivals | What broke | Now |
|---|---:|---|---|
| browser for agents | 6 | O3 stayed open; each arrival re-planned around a missing decision | O3 as numbered options (#1 above) |
| swarm / session orchestration | 5 | nothing was measured, so every arrival re-argued size | one measurement 0.3 with a pre-set threshold |
| Augment / cost | 3 | — the earlier disposition held | `Arrivals: 3`, no new roadmap |
| Intent origin (E1) | 3 | the answer rested on an offline limit | verify the NOTICE (#14) |
| "Agent Core / Agent SDK" | 4 | name used for two different things | **answered** (OQ-S3 = 2): packages now; a fifth arrival meets the answer |
| chat outlives its window | 2 | — | **answered never**; a third arrival meets the answer |
| pushed state instead of polling | 2 | the first plan sat in a parked herdr proposal (G11) | owner: `NX: road-to-views-that-are-told` |
| capabilities instead of provider names | 2 | — | capabilities Phase 5 |

## 4. Cross-cutting risks

| Risk | Effect | Guard |
|---|---|---|
| each capability grows its own permission check | seven gates, seven gaps | harness gate first (critical path) |
| "swarm" means two things (agent sessions, browser load) | wrong roadmap gets the work | crowd run is named apart; noted in both risk registers |
| new stores written before the registry knows them | private text leaks into a file nobody audits | privacy Phase 1 before the first write |
| the bar is slower than Raycast | the owner returns to Raycast | speed spike 0.13 before code; Raycast bridge |
| a wake word fires on TV or a colleague | trust in voice lost | 0.6 false-accept measurement; voice turns never owner quotes |
| council depth costs more than it gains | spend without benefit | tier ceiling the agent cannot raise; evidence row per run |
| a worktree is read as a sandbox | secrets and refs are shared; an agent escapes by `cd` | stated in the tree ADR; containment is the harness's |
| three removal rules (AC, swarm `end`, an old workbench step) | a tree with work in it is deleted | one function (tree 4.3); swarm 2.6 calls it; workbench 3.4 flagged |
| a reached sibling read as "read-only" | an agent writes where the person thought it could only look | no provider grants read-only (projects 0.2); reached = writable, shown at the start; unreached stays class C |
| a move edits a reference that only looked like one | a second, unrelated file changes | `exact` / `loose` / `persisted` classes; apply only where the per-language gate held; hash-checked undo |
| roadmap count keeps growing | work spread thin | owner sets an order in [02](02-sequence.md); the new roadmaps are scoped to need no app, daemon or listener |

## Round ra/vz — owner questions (2026-12-09)

| Id | Question | Recommendation | Roadmap |
|---|---|---|---|
| OQ-RA1 | How do you set the headroom: none / one Nexus dial / profiles? | one dial "keep this much free for me" | spawn |
| OQ-RA2 | May Agent Config hold a batch spawn once the activation conditions hold? | yes, after the shadow data | spawn |
| OQ-RA3 | Lower priority for Nexus's own starts; later limits on running ones? | start-time priority only | spawn |
| OQ-RA4 | Does a stale or unknown reading hold a start? | never | spawn |
| OQ-RA5 | "Start anyway" for every tier? | yes, machine hold only | spawn |
| OQ-RA6 | Readers in Nexus first or a shared package now? | Nexus first | spawn |
| OQ-RA7 | Does the fourteen-lane run count as the recorded failure? | yes | spawn |
| O-A | The arena is a recorded fight after all — what should it show? | the exchange on the existing board; gladiator only as a later costume | boards |
| O-B | Plugin system "from the start" vs "step back"? | contract now, installer on trigger | boards / packs |
| O-C | Zip: own reader or a library? | own reader | packs |
| O-D | Time axis for workflow runs now? | on trigger | boards |
| O-E | May you read attacks while a match runs? | yes, owner only | boards |
| O-F | Withdraw the six earlier proposals? | yes | boards |

Recurrence: machine-aware admission arrived a third time; the earlier disposition was right and
recorded but unreachable behind an unrun measurement — Phase 0 of the spawn roadmap is it.

## Round i — owner questions (2026-12-11)

| Id | Question | Recommendation | Roadmap |
|---|---|---|---|
| OQ-1 | Built-in defaults for lifetime, retention, share, warning | 8 h · 7 days · 2 h · 15 min, replaced after Phase 0 | environment |
| OQ-2 | At the end of the lifetime: stop or remove? | stop; removal is the retention's job | environment |
| OQ-3 | May an environment with real customer data be shared in the LAN? | no; only `synthetic` | environment |
| OQ-4 | Manifest in the project's repository or in your home? | the repository | environment |
| OQ-5 | File name and short command (`agent-env`)? | with the name check (1.1) | environment |
| OQ-6 | How much memory may the container engine have? | on the reading page | environment |
| OQ-7 | May an agent extend a lifetime? | yes, up to the project's maximum, never to `never` | environment |
| OQ-8 | Wall clock or awake time? | wall clock | environment |
| OQ-9 | Another machine earlier, in the office? | only if Phase 0 says eight do not fit | environment |
| OQ-10 | Own window after Nexus's or before? | after; components drawn once | environment |
| OQ-11 | Environment starts with a session, or on request? | on request (button, CLI, agent via MCP) | environment |

Risk added: two windows drawing the same environment views — answered by moving the components
into one package before the own window (environment 11.1).

**Answered 2026-12-11, one per turn:** OQ-1 as recommended · OQ-2 stop · **OQ-3 yes, with a
confirmation per share** (by a person, 30 min share clock) · **OQ-4 an environment repository
per project** (new roadmap below) · OQ-5 `agent-env`, `agent-environment.yml` · OQ-6 after Phase 0 ·
OQ-7 as recommended · OQ-8 wall clock · OQ-9 only if Phase 0 demands · OQ-10 after Nexus's
window · OQ-11 on request only.

## Round i — environment repository, owner answers (2026-12-11)

| Id | Question | Answer | Roadmap |
|---|---|---|---|
| WQ-1 | Members as a plain list, submodules, or siblings? | plain list; `setup` clones | environment repository |
| WQ-2 | Which agent material moves out of the members? | all except what a build reads; `CLAUDE.md` / `AGENTS.md` stay; plus: reorganise the agents folder (`tmp` → `inbox`, `tmp.old` → `inbox.old`, new `tmp`) and map modules and packages | environment repository |
| WQ-3 | Names? | `<project>-environment`, **one** file `agent-environment.yml`; `agents/` only with agent-config | environment repository |
| WQ-4 | Task folders below it (ADR-012 amendment)? | yes, option B, only where members point at each other | environment repository / tree |
| WQ-5 | Shared settings as their own layer? | yes: user-global → environment repository → member | environment repository |
| WQ-6 | Where `setup` lives? | settled by WQ-3, not asked: `agent-env setup`, Nexus through the bridge | environment repository |

Reopened by the owner: the projects roadmap's non-goal "no team-shared project file" and its
deferred "project file committed to the main repository". Answered by the owner: ADR-012's
proposed amendment (option B). Blocker found: agent-config's root walk stops at a member's `.git`
(W-H1); settings layer (W-H2) and agents layout (W-H3) are agent-config handovers too.

## Round j — owner questions (2026-12-13)

| Id | Question | Recommendation | Roadmap |
|---|---|---|---|
| OQ-J1 | A guard in consumer-api: `migrate:customers --fresh` refused when the customer DB is not in its own Compose project, and one `AGENTS.md` line | yes, once the read-only check (Consumer 0.1) confirms the chain | Consumer reference |
| OQ-J2 | Invite GS's author to the comparison and a small `details` PR to GS | yes; without it, observe read-only | Consumer reference, room and name |
| OQ-J3 | A wildcard zone in the company DNS and a certificate for it | not before host mode is proven locally | room and name |
| OQ-J4 | Is Safari a required browser in the team? | treat as yes until answered; `path` stays the default | room and name |
| OQ-J5 | "Eight": eight previews or eight fully active development stacks? | decide after the profile table (Consumer 3.1) | Consumer reference |

Not asked again: real customer data in the LAN (answered 2026-12-11, round `-i` OQ-3).

**Round k (2026-12-13) corrected this list:** OQ-J1 and OQ-J2 are **dropped** — the owner wants
neither the project changed nor the reference tool used ([28](28-environments-that-leave-the-project-untouched.md)).
OQ-J3, OQ-J4 and OQ-J5 stay open as written; OQ-J5 is now decided by the side-by-side file's 4.1.

Defects found in the tree (round j): `ready` counts a 404 (`AE:src/probe.ts:21`); a missing tree
silently runs `main` (`AE:src/trees.ts:26`); capacity counts only own containers and halves on a
missing stats line (`AE:src/capacity.ts:119-131`); `switch` and a heavier profile skip capacity
(`AE:src/commands/switch.ts:10`, `AE:src/commands/up.ts:32`). Risk added: a second Consumer
checkout started by hand may reach the main stack's customer DB — derived, measured read-only first.

## Round k — environments that leave the project untouched (2026-12-13)

No new owner question. Two conflicts went to the council (2 of 2 seats, nothing billed,
`agents/runtime/council/responses/untouched-conflicts.md`, local):

| Id | Decision | Dissent |
|---|---|---|
| K1 | Mount rendered files; a tree file only for a host tool, only when git ignores it, never over a file AE did not create; proof on a disposable clone, tripwire on the live tree; a runtime copy only as a gated opt-in mode, not before the engine spike | none |
| K2 | Inventory, then a three-day engine spike with pass/fail declared before it runs, then a cost comparison; no per-project mode before results | seat B: the spike only on a concrete gap. Chair kept it unconditional because the owner named separate main containers |

Defects found in the tree (round k, reproduced offline on AE compiled from `9e52c1cd9c`): the tree
a nested repository's path maps to depends on key order (`AE:src/compose.ts:83-90`); an external
network removed from a service that also sits on a private network loses its alias
(`AE:src/compose.ts:129, 162-168`). Not reproduced, only read: rendered files go into the tree
without an ignore check (`AE:src/render.ts:192-240`).

Risk added: a dependency volume mounted inside the bind-mounted tree may leave an empty mount
point in the tree (untouched 1.1b measures it).
