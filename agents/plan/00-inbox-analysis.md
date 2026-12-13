# 00 — Inbox analysis (round `inbox-2026-12-d`)

> Record of the `/analyze:inbox` run on 2026-12-04 that produced this plan and its roadmaps.
> Seven members, chosen by the owner ("wirklich nur diese"), so no related inbox entry was
> joined. Source identity is kept only in the round's gitignored intake note, never here.
> Pin: `main@3039c6608`. <!-- md-language-check: ignore -->

## 1. Scope and triage

Round: 7 topics · 49 files · ~1.8 MB → above the lane threshold, so **seven parallel lanes**,
one per member, each with its own census and point ledger, folded once here.

| Member | Subject | Files | Size | Owner turns | Revision sets | Recurrence |
|---|---|---:|---:|---:|---|---|
| m1 | cost / prompt economy | 5 | 108 KB | 0 new | 3 files byte-identical to round `-c`; first chat block identical to round `-b` | **3rd** |
| m2 | browser + crowd | 7 | 200 KB | 2 | two independent finals per turn (one verified against the tree) | **6th** |
| m3 | council | 6 | 146 KB | 2 | two lineages converging in v6 | 1st here; prior council work in AC archive and stubs |
| m4 | capabilities (Intent) | 3 | 70 KB | 1 | two independent answers | 1st; E1 is 3rd |
| m5 | launch / copy / drop / shot | 7 | 426 KB | 3 (turn 2 missing from the transcript) | v3 → v6 → v9, strictly additive; a second line splits into 3–4 products | 1st |
| m6 | swarm | 3 | 117 KB | 1 (+1 quoted) | two independent finals over PR #26 | **5th** (session orchestration) |
| m7 | voice and doors | 13 | 525 KB | 4 | plain v4 vs master: master dropped five points | 1st; "Agent Core" 3rd |

## 2. Point ledger per lane

| Lane | Owner demands + constraints | Adopted | Already satisfied | Owner decision | Declined |
|---|---:|---:|---:|---:|---:|
| m1 | 3 (re-answered) | 0 | 3 | 0 | 0 |
| m2 | 20 | 12 + 2 with a question + 1 in part | 1 in part | 4 | 0 |
| m3 | 9 + 4 constraints | 4 + 1 with a question; 3 constraints as acceptance | 4 | 1 constraint | 0 |
| m4 | 9 | 5 | 4 | 0 | 0 |
| m5 | 25 + 4 constraints | 12 + 3 in part; 4 constraints as acceptance | 7 | 2 (⌘Space settled by the owner's words) | 0 |
| m6 | 3 | 0 (merged into the draft) | 2 | 1 | 0 |
| m7 | 15 + 2 constraints | 12 + 3 split | 1 | 2 | 0 |

No owner demand was declined. Proposals from the supplied plans (agent words, not owner words)
were judged on their merits; the main declines: AUG-08 connector SDK in Space (m1), an
Intent-style daemon / task graph / leases / plugins (m4), a ten-preset swarm runtime and
member-to-member messaging (m6), dictation inside the bar (m5).

## 3. Claims checked against the tree

| Lane | Checked | Hold | Corrected or refuted | Not checkable here |
|---|---:|---:|---|---|
| m1 | 24 | most | — | licences of three named repos |
| m2 | 30 | 27 | — | 2 (offline engines) |
| m3 | 18 | 15 | 1 not true (fan-out build needed); 1 partly | 1 |
| m4 | 20 | 15 | remote rpc **is** pinned; Agent Memory ban lifted; step counts moved | Intent internals |
| m5 | 27 | 22 | 3 refuted (old-repo version and CSP; a B27/B28 mis-cite) | — |
| m6 | 27 | 22 | 0 refuted; store-defect wording narrowed by the orchestrator (read failure only) | 3 |
| m7 | 32 | 30 | MCP copy differs in more lines; one privacy cite does not support its claim | vendor facts (Phase 0 re-checks) |

Spot checks by the orchestrator after the lanes: `resolveSeating` has no run-path caller
(confirmed) · `runSelf` has no timeout (confirmed) · `swarms.json` stores `prompt` and `note`
(confirmed) · an unparseable `swarms.json` is already kept aside — only a read failure leads to
an overwrite (lane wording corrected in the roadmap) · `NX:src/remote.ts` states no remote
path starts or ends a session (confirmed).

## 4. Revision-set results

- **m5** — the v3 → v6 → v9 line dropped nothing; v9 is a strict superset. The other line
  replaces its own product placement twice; its two stale facts come from the old repository.
- **m7** — the master dropped five points of the plain v4: three were put back (Apple
  SpeechAnalyzer candidate, voice hint at start, noise-only turn counts as empty), two became
  owner question OQ-V1 (the "no remote start" rule and its acceptance criterion).
- **m3** — v6 dispositions the evidence-driven v4 line by line; the adaptive v4 was mapped in
  pass 2 (10 / 10 work packages).
- **m1** — only "Revision 4" is new; everything else was already consumed.

## 5. Gaps in the sources

| Gap | Effect |
|---|---|
| m5 owner turn 2 (Dropzone / CleanShot, "Agent Shelf") is missing from the transcript | read from its quote in one plan; marked second-hand |
| m6 owner turn 2 exists only as a quote inside one plan | marked second-hand; not used to decide anything alone |
| m1 has no new owner turn | handled as a third arrival of an answered question |

## 6. Where the results landed

| Kind | Count | Files |
|---|---:|---|
| new roadmaps | 8 | 2 at the platform root, 5 in Nexus, 1 in agent-config — see [README](README.md) |
| existing roadmaps extended | several | bare price, harness, platform repo, privacy, memory, paid, agent-config in the platform, Nexus seat and session roadmaps, council stubs |
| plan documents | 13 | this folder |

The four platform roadmaps that another session was editing at the same time (privacy,
memory, paid, agent-config in the platform) received this round's additions on top of that
work and were not committed with this round, so the other session's edits stay its own.

---

# Round `inbox-2026-12-e` (2026-12-05)

> One member (`m1`), named by the owner ("wirklich nur diese"); no related entry joined. <!-- md-language-check: ignore -->
> Pin: `main@f88c7479c` (code identical to `3039c6608`). 5 files, ~199 KB → one lane.

## 7. Source set

| File | Genre | Role |
|---|---|---|
| `chat.txt` | transcript | 2 owner turns (analyse AP/Nexus against a reference coding-agent app; then worktrees and one-button git) and 4 assistant answers |
| thread plan (turn 1, assistant A) | supplied plan | logical thread, journal, receipts, remote, SDK — superseded by both turn-2 plans |
| views plan (turn 1, assistant B) | supplied plan | told instead of polling, reads that cost what changed, detached bridge — **Part A of the master, diff: 0 steps lost** |
| master plan (turn 2, assistant B) | supplied plan, declares lineage | Part B worktrees + ship (20 steps), Part A views (21) |
| workspaces plan (turn 2, assistant A) | supplied plan | task-bound workspaces, composite git protocol, workspace-core |

## 8. Ledger

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 8 (+2 constraints) | 5 adopted · 3 already satisfied by the sources (loops, web, download) · 1 owner decision (OT1, the AC reach of "worktrees as the base") · 0 declined |
| claims | 30 checked | 27 hold · 1 corrected (88 → 103 provider-name comparisons) · every `T3:`/`CC:` line unverifiable here (no network) → probe 0.1 |
| plan items | master 50 ids · thread 45 · workspaces 30 | adopted into 2 new roadmaps + 5 owners; declined with reasons: thread entities, journal/outbox, workspace-core, remote, plugin SDK, paid evals, timeline-in-handoff |

Passes: pass 2 against the open files added 4 rows (continuation keeps the tree, re-preview after a
hook rewrite, state-driven button, the member-mode limit) · pass 3: 0 adopted-not-found ·
anchors unaccounted: 0.

## 9. Where round `-e` landed

| Kind | Files |
|---|---|
| new roadmaps | `road-to-a-tree-of-its-own-and-one-step-to-ship` (root) · `NX: road-to-views-that-are-told` |
| steps added | doors Phase 10 + Arrivals on OQ-S3 (4) and OQ-S4 (2) · capabilities Phase 5 · harness 4.8, 4.9 · swarm 2.6 · AC boots-ready Phase 6 + Arrivals + 4.3 note (agent-config repository, uncommitted there) |
| local notes | `later/road-to-sessions-that-hold-wherever-they-run` G11 Arrivals · `later/road-to-the-workbench-second-pass` 3.4 conflict |
| plan documents | [17](17-worktrees-and-ship.md), [18](18-views-that-are-told.md), `assets/worktree-lifecycle.svg`; README, 02, 06 updated |

**Owner answers (2026-12-05, after the round):** OQ-S3 = 2 (packages now) · OT1 = 2 · OT2 = 3 ·
OQ-S4 = never (doors Phase 10 dropped). Recorded in the roadmaps and in [06](06-decisions-risks-open.md).

---

# Round `inbox-2026-12-f` (2026-12-05)

> One member (`m1`), named by the owner; no related entry joined. Pin `main@b605113f0`.
> 3 files, ~95 KB → one lane.

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 7 | 6 adopted · 1 already satisfied (the three loops) · 0 declined; K2 asked and answered |
| claims | F1–F12 + the second plan's repo claims | all hold (two line ranges shifted); new defect: `gitFacts` in linked worktrees |
| plan items | window plan 27 steps + 9 decisions · context plan 16 bullets | window plan adopted with pins added; context plan's thread/engine/manifest/modes/targets declined with reasons |

Landed: `NX: road-to-a-window-that-keeps-its-conversation` (new) · tree 1.5, 2.3 · doors estate
line · plan [19](19-a-window-that-keeps-its-conversation.md). Passes converged at pass 2 (+3 rows);
pass 3: 0 adopted-not-found; anchors unaccounted: 0.

# Round `inbox-2026-12-g` (2026-12-06)

> One member (`m1`), named by the owner ("wirklich nur diese"); no other inbox entry looked at <!-- md-language-check: ignore -->
> or joined. Pin `main@aa5e95ffc` (= HEAD at intake, so nothing in the sources was stale).
> 5 files, ~200 KB, two revision sets → one lane.

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 17 | 11 adopted · 6 already satisfied (analysis, research, loops, download) · 0 declined; J-Q1 answered (2), R-Q1 answered (1) |
| claims | G1–G18 + v6's repo rows | all G-rows hold; "existing file functions" never true; AC's `.git` check partly true; two owner rules master cites not found |
| plan items | master 18 decisions + 32 steps · v6 16 decisions + 33 items | merged into two roadmaps; eight disagreements decided with reasons ("Two plans, one roadmap") |

Revision sets: Claude v3 → master dropped nothing; ChatGPT v3 → v6 dropped task links, host
bindings, a collapsible project sidebar, a platform matrix and SLOs — each discharged (deferred
with trigger, not taken, or adopted in part).

Landed: `road-to-projects-that-know-their-repositories` (new, platform root) ·
`NX: road-to-a-project-tree-that-keeps-its-references` (new, Nexus) · tree roadmap's Deferred
row split · plan [20](20-projects-that-know-their-repositories.md), [21](21-a-project-tree-that-keeps-its-references.md),
two graphics; [17](17-worktrees-and-ship.md) W1 and [03](03-architecture.md) §6 corrected to
ADR-012's folder. Passes converged at pass 2 (+4 rows); pass 3: 0 adopted-not-found; anchors
unaccounted: 0.

# Round `inbox-2026-12-h` (2026-12-06)

> One topic folder, named by the owner ("wirklich nur diese"): 38 short German social videos <!-- md-language-check: ignore -->
> (one duplicate → 37 sources). Pin `main@5aa7015fc`. Run with `analyze:post` (`media:bundle`)
> plus local German transcripts; five research lanes by theme.

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 6 | 6 adopted; AC-H answered (worktree from AC main); AC-T answered (2: stays in `later/`, defect step open) |
| items (tools, techniques, checklists) | 42 | adapt 23 · adopt 1 · already-have 6 · reject 12 |
| creator claims | per item in reports A–E | 9 headline claims refuted or conflated ([22 §3](22-what-the-videos-brought.md)) |
| sources without content | 3 | `no-demand` (two music clips, one marketing talk) |

Landed: platform steps cost 2.5/4.3, tree 4.5, memory 1.9 + Deferred row, harness 3.3 fixture,
browser 0.9 note, window Later note — no new platform roadmap; agent-config share (18 items) written
to a worktree from AC `main` (5 roadmaps extended, 1 new in `later/`); plan [22](22-what-the-videos-brought.md) and one graphic. New
defect: `media_bundle` transcribes German speech as English (no `-l`). Passes converged at
pass 2 (+6 rows); pass 3: 0 adopted-not-found after repair; anchors unaccounted: 0.

# Rounds `inbox-2026-12-ra` and `inbox-2026-12-vz` (2026-12-09)

> Two topic folders, named by the owner ("wirklich nur diese"), renamed to opaque ids before <!-- md-language-check: ignore -->
> reading. Pin `main@085ea0bb8`. ~430 KB in two lanes (one per folder), pass 1 by one
> subagent per lane, passes 2–3 against the sources by the orchestrator.

| Lane | Files | Owner turns | Demands | Claims checked | Instructions |
|---|---:|---:|---|---|---|
| ra — machine-aware spawning | 3 (1 chat, 2 parallel drafts) | 1 | 13 (9 in the turn + 4 standing) → 11 adopted, 2 already-satisfied, 0 declined; dial, AC hold, priority, stale reading, start-anyway scope, reader home, recorded failure → owner (OQ-RA1–7) | 33: 25 still-true, 1 partly stale (resident-process premise misses ADR-249), 1 never-true (Browser/Space as products), 6 external unverifiable | 40 draft steps → merged into one roadmap |
| vz — agent visualisation | 11 (2 chats, 6 proposals, 3 annexes) | 7 | 19 → 13 adopted, 3 already-satisfied, 0 declined; arena shape, plugin schedule, zip reader, time axis, mid-run reading, withdrawal → owner (O-A–F) | 43: 33 still-true, 2 already-fixed (board polling, skins CSP), 3 never-true (incl. "lines don't fight"), 5 unverifiable | 5 |

Revision sets: ra — not a revision pair, two parallel drafts; 9 conflicts settled in the
roadmap. vz — two lines (broad V3 → V4 → observability; tree-reading scene + plugins → boards);
36 items traced, 4 found silently dropped (run comparison, export, MCP control, court framing)
and 4 owner demands deferred without consent (plugin system, 3D, install sources, "from the
start") — the latter now planned in the packs roadmap with its schedule put to the owner.

Recurrence: ra is the third arrival of "machine-aware admission" (2026-10-20 owner demand, two
arrivals on AC's orchestration stub). vz: the loop instruction arrived three times in one set.

Landed: `road-to-a-spawn-the-machine-can-carry` (new, platform root) ·
`NX: road-to-boards-that-show-what-the-run-recorded` (new) ·
`NX: road-to-packs-that-carry-only-looks` (new) · swarm 2.7 (machine hold) and 4.6 note ·
harness D18 `held` sentence · skins (`later/`, local) CSP marked stale · plan
[23](23-a-spawn-the-machine-can-carry.md), [24](24-boards-that-show-what-the-run-recorded.md),
two graphics. Agent Config share as handovers (writer freeze 6.2). Passes converged at pass 2
(+0 rows on both lanes); pass 3: 0 adopted-not-found; anchors unaccounted: 0.

## 10. Round `-i` — Agent Environment (2026-12-11)

Scope: one folder named by the owner ("wirklich nur diese"), renamed to the opaque round id before <!-- md-language-check: ignore -->
the first read; one topic, seven files, about 250 KB — under the lane threshold, one pass.
Phase 1a: the other inbox entry was not proposed (`unrelated` by the owner's fence).

| File | Genre | Role |
|---|---|---|
| `chat.txt` | transcript | 3 owner turns: what replaces devcontainers for agents; eight linked instances, switches, browser and LAN, three loops; then "its own application", Nexus integration, lifetime with a global default |
| local analysis | benchmark-output / review | 45 days of session logs and the Docker state: five self-built mechanisms, S1–S10, G1–G4 |
| draft A, rev. 3 | supplied plan | architecture without tree evidence |
| draft A, rev. 4 | supplied plan (revision of rev. 3) | standalone app, five lifetime settings, editions |
| draft C | supplied plan | web research, slots, renderer, probe, modes |
| consolidation + annex | supplied plan, declares lineage (A, B, C) | the merge, pinned at `ca7462b08`; annex holds readable external links and stays out of the tree |

Revision-set diff (A rev. 3 → rev. 4 → consolidation): carried into the roadmap or settled in
its conflict table, with three exceptions — the own window (rev. 4 had it, the consolidation
deferred it; **restored**, owner demand), the inactivity timeout (deferred with a trigger), and
editions (declined: not asked for, § Non-goals).

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 9 (plan [25](25-an-environment-every-tree-can-start.md) §1), 3 of them constraints (own app, usable without Nexus, lifetime with a global default) | 8 adopted · 1 adopted as a phase with its order put to the owner (own window, OQ-10) · 0 declined |
| claims | 18 tree claims (T1–T11, T1b, N1–N6) checked at `ca7462b08` | 18 hold · 1 ghost path in the consolidation's source line corrected |
| session facts | S1–S10 | unverifiable here (draft B's own reading, marked as such) |
| draft items | A 16 chapters · rev. 4 16 · C 13 building blocks · consolidation 70 steps | 70 → 63 product steps (Phase 4 and 5.3 moved out, Phase 11 added) + 22 Nexus steps + 3 steps on owners; declined: editions, Kubernetes locally, a broker as a platform part, a gateway daemon per host |

Passes: pass 2 against the open files added 3 rows (the own window, auto-start with a session
→ OQ-11, "a changed default leaves running environments alone" from rev. 4) · pass 3: 0
adopted-not-found · anchors unaccounted: 0. Tree pin equals `origin/main` at the time of the
round, so no claim was overtaken.

Landed: `road-to-an-environment-every-tree-can-start` (new, platform root) ·
`NX: road-to-environments-started-from-nexus` (new) · harness 1.13 · spawn 1.5 · tree 4.6 ·
plan [25](25-an-environment-every-tree-can-start.md), two graphics. The annex with external links
stays in `agents/tmp.old/` (AGENTS.md § External sources).

Owner answers (same day, after the merge): all eleven questions asked one per turn. Nine as
recommended; OQ-3 went further (real data may be shared, with a confirmation per share) and
OQ-4 introduced a new standard — an environment repository per project (`<project>-environment`) — landed as
`road-to-an-environment-repository-per-project` with plan [26](26-an-environment-repository-per-project.md)
and one graphic. The projects roadmap's shared-file non-goal and deferred row were re-pointed
there. One blocker was verified in the tree before it was written down: agent-config's root walk
stops at a member's `.git` (`AC:…/work_engine/_lib/agent_settings.ts:335-348`).

## 11. Round `-j` — Agent Environment against a colleague's instance manager (2026-12-13)

Scope: one folder named by the owner ("wirklich nur diese" — `--no-related`), consumed into <!-- md-language-check: ignore -->
`agents/tmp.old/inbox-2026-12-j/`; one topic, six files, about 170 KB — under the lane threshold,
one pass. The external repository the drafts compared against is named once, `ENC1:` encrypted,
in the round's intake note.

| File | Genre | Role |
|---|---|---|
| `chat.txt` | transcript | 2 owner turns (deep analysis of the platform and of GS, learn/use/adapt, three loops; then a deep loop ×3 to a final roadmap) and the two assistants' summaries |
| chain one, v4 | supplied plan | risk first: name, hand, room taken from GS; replace GS after parity |
| chain one, master v7 | supplied plan, declares lineage (v4 + chain two's v1 and v2) | 18 claims checked; consumer-api guard first; daemon conditional |
| chain two, v1 → v2 | supplied plans (revision set) | v1 without access to GS, v2 with it: truth before comfort, one writer |
| chain two, final v5 | supplied plan, declares lineage (v1, v2, v4, the chat) | packages A/B/C (20–35 person-days); partial stats reproduced; three upstream fixes judged one by one |

Revision-set diff: the earlier revisions (v4, v1, v2) were read by their headings; every heading
maps to a row of a final draft's own provenance table (master Appendix B, v5's consolidation
note), except v1's "decision tree for GS" (→ Consumer 2.1) and v2's "automatic return across tools"
(I3, **declined**: one writer per environment).

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 7 (+4 in the invocation: new roadmaps, adjust the old one, a plan with diagrams, ship in a worktree) | deep analysis, learn/use/adapt, roadmap, invocation items: adopted · the loops: already satisfied by the drafts · "as a download": no-demand (a chat delivery) |
| claims | 30 (master B1–B18, v5's 12) | 13 checked here: 11 hold, 1 never true (`render.ts` writes tree files), 1 already fixed (Nexus native dialogs, PR #196) · 17 about consumer-api, consumer-web and GS: derived, marked as such, settled by Consumer Phase 0–1 |
| draft items | master 33 steps · v5 9 packages, 6 options, 3 first PRs | all mapped onto 17 truth steps, 12 Consumer steps, 15 room steps and 7 deferred rows · declined: generated `GNUmakefile`, three blanket upstream PRs, a pool that keeps data, an importer, cross-tool automatic return |
| owner questions | master OQ-M-1…7 · v5 6 | consolidated to OQ-J1…5; OQ-M-5 (real data in the LAN) already answered 2026-12-11 |

Conflicts: four, put to the council (2 of 2 seats, nothing billed): D1 measure the chain
read-only first, D2 named actions before wrappers, D3 host names only if the path profile fails,
D4 test the setup faults one by one ([27](27-an-environment-with-its-own-room-and-name.md) § 5).

Passes: pass 2 against the open finals added 3 rows (the never-true tree-write claim, A1 already
fixed, OQ-M-5 already answered) and the council added 2 (the `@@server_uuid` read-only check, the
one-line `AGENTS.md` note) · pass 3: 0 adopted-not-found · anchors unaccounted: 0.

Landed: `road-to-an-environment-that-says-what-it-runs`, `road-to-two-environments-side-by-side`,
`road-to-an-environment-with-its-own-room-and-name` (all new, platform root) · the product roadmap
amended (relates, arrivals, a findings section, its host-gateway Deferred row moved, a risk row) ·
plan [27](27-an-environment-with-its-own-room-and-name.md), two graphics.

## 12. Round `-k` — the owner's correction: projects stay untouched (2026-12-13)

Scope: one folder named by the owner ("wirklich nur diese" — `--no-related`), renamed to the <!-- md-language-check: ignore -->
opaque `inbox-2026-12-k` before reading and consumed into `agents/tmp.old/inbox-2026-12-k/`; one
topic, three files, about 69 KB — one pass, no lanes. The source is named once, `ENC1:`
encrypted, in the round's intake note. Not joined: one other inbox folder, unrelated by name.

| File | Genre | Role |
|---|---|---|
| `chat.txt` | transcript | 3 owner turns (the PR to review; "neither rebuild the project nor use the tool — only what we can use"; "nothing in the projects rebuilt, a wrapper is fine, separate main containers should do it, deep loop ×3") and 6 assistant turns (two reviews of PR #199, two corrections, two final summaries) |
| master v3 | supplied plan | the 18 handover items checked one by one, none needs a project change; generic collision check; mounts; fixtures |
| v6 | supplied plan | zero change: a private runtime copy, two runtime modes compared early, two transform defects reproduced, test projects A and B, 9–15 / 21–35 person-days |

Anchors: 10 chat blocks (3 owner turns walked, each produced rows; the first, a bare PR link, is
context — `no-demand`); master 18 headings, 24 steps, 51 ids; v6 15 headings, no checkboxes.

| Bucket | Extracted | Disposition |
|---|---:|---|
| owner demands | 6 in the chat + 1 earlier the same day (no company name in the tree) + 1 mid-run (ship the name removal with this PR) + the invocation (new roadmaps, adjust the old, a plan with diagrams, worktree, PR, merge) | adopted: all. Constraints landed as acceptance floors (untouched § Constraints, side by side § Constraints, room § Constraints); "separate main containers" as a tested assumption (side by side 2.2); the deep loops: already satisfied by the drafts |
| agent-written instructions | 9 (the "what I would write to the agent" block) | adopted: 8 · corrected: "existing source references may stay as provenance" — kept as provenance, but without the company's name (the owner's rule outranks the draft) |
| claims | 27 (master tables and appendix, v6 round tables, the two reviews) | 13 checked here: 11 hold, 2 reproduced (`retarget` order, alias loss); 1 partly (H1 "already delivered": delivered, not applied, D18) · 9 about the owner's project: derived, moot since every step using them is gone · 2 external (Docker DNS behaviour on a shared network; a database flavour's identity variable): unverifiable here, moot |
| draft items | master 24 steps · v6 7 packages, 5 runtime cases, 5 counter-checks · the 16-feature list with priorities | all mapped (plan 28 § 4) · priority departures named: six source-P1 features (host names, allocation, reservations, orphan detection, own images, activity clocks) stay gated, by round `-j`'s council decisions; nothing source-P0 is gated |
| conflicts | 2 | council (2 of 2, nothing billed): K1 (c) unanimous, K2 split, chair decided with the owner's words; dissent recorded ([28](28-environments-that-leave-the-project-untouched.md) § 5) |
| steps to reproduce | 4 | reproduced: 2 (both transform defects, offline on AE compiled from `9e52c1cd9c`, no Docker) · SVG overflow: confirmed by text-width estimate (no renderer installed), fixed · DNS probes against the owner's stack: out of bound and moot |

Passes: pass 1 over the two drafts and the owner turns · pass 2 against the open chat added 26
rows (the 9-line instruction block, the 16-feature priority list, and the mount-point risk the
council raised) · pass 3: every `adopted` row found in an emitted file; 0 adopted-not-found ·
anchors unaccounted: 0.

Landed: `road-to-environments-that-leave-the-project-untouched` (new) · `road-to-two-environments-side-by-side`
(rewritten generic, renamed) · `road-to-an-environment-with-its-own-room-and-name` (Phase 6,
OQ-J2 and the tool's rows removed; wrapper outside the tree; engine gate reads the spike) ·
`road-to-an-environment-that-says-what-it-runs` (two regression cases) · the product roadmap
(handover list to the projects replaced, a findings section, arrivals 3) · plan
[28](28-environments-that-leave-the-project-untouched.md) with two graphics, 27 marked as
corrected · the company name replaced by the codename "consumer" across the plan, the
roadmaps and the baseline evidence; one graphic's two overflowing lines wrapped.

