---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
relates:
  - slug: road-to-swarm-sessions
    relation: continues
    note: "Archived; shipped as PR #26 (merge dedce482a). This file hardens and extends it."
  - slug: road-to-one-harness-under-every-product
    relation: consumes
    note: "D12 taint, D13 result record, D15 reviewer independence, D16 verdict, D18 status honesty are taken as given."
  - slug: road-to-privacy-that-holds-in-every-product
    relation: repairs
    note: "T8 (Nexus stores no prompt or answer text) is false since PR #26; 1.1 restores it."
  - slug: road-to-a-solved-task-at-the-bare-price
    relation: consumes
    note: "D4 (dollars per solved task) is the endpoint of 0.3."
  - slug: road-to-session-orchestration
    relation: defers-to
    note: "Capacity reservations and leases stay there (parked)."
---

# Road to a swarm judged by its work

> **Source:** `agents/tmp.old/inbox-2026-12-d/m6/` — owner transcript `chat.txt` and two
> assistant roadmaps (one Claude, one ChatGPT) over PR #26. Owner, 2026-12-02: "bewerte
> den pr und die Idee" (`chat.txt:7`); then, quoted in the Claude draft: "Die Idee mit
> den unterschiedlichen Swarm Varianten, etc. finde ich gut" and "Loope dort auch wieder
> 3 mal, bis zur finalen Roadmap".
> <!-- md-language-check: ignore -->
>
> **Arrivals:** 2 — `inbox-2026-12-d/m6` (2026-12-04); earlier the owner chat behind
> `archive/road-to-swarm-sessions.md` (2026-12-02).
>
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `PL:` = repo root.
> Verified at `3039c6608`; no swarm file changed since `dedce482a`.

## Goal

A swarm's result is what its members changed, not what they said about it. The owner
sees per member whether it works, waits or is done, starts a comparison only over
finished work, and gets back a pick that names its reason. The comparison runs through
agent-config's existing procedures, entered by their documented inputs, with a judge
that sees labels, not tools. New shapes of a swarm ship only after one registered
measurement says a swarm buys a solved task a single session did not.

## Constraints (acceptance floor)

- Independent judging, no reward hacking — the owner's own standard (`chat.txt:44`).
- Nothing Nexus writes holds a task, an answer or a note (Nexus floor, `NX:src/store/store.ts:14-16`).
- AC stays usable without Nexus; Nexus never imitates an AC procedure it cannot run.
- No member's approvals are skipped; no winner is merged by Nexus.
- Safety, privacy and isolation are never a paid feature.

## Non-goals

- A swarm engine, coordinator loop or inter-session messaging in Nexus (D2).
- A second reviewer design beside the harness order check.
- Learned routing (AC's standing decision, `AC:dist/agent-src/skills/subagent-orchestration/SKILL.md:95-98`).
- Capacity reservations (parked in `later/road-to-session-orchestration.md`).
- Paid tiers.

## What the tree says (verified at 3039c6608)

| ID | Finding | Where |
|---|---|---|
| F1 | `swarms.json` stores the full prompt and every comparison note; the store's own floor says no text. | `NX:src/swarms.ts:43`, `:52`; `NX:src/store/store.ts:14-16`; `PL:agents/roadmaps/archive/road-to-privacy-that-holds-in-every-product.md:77` |
| F2 | A member's result is its last assistant message. | `NX:src/commands/swarm.ts:83-89` |
| F3 | Three member states; a comparison may start once one member started; the facts for working / needs-you / done exist in the timeline. | `NX:src/swarms.ts:20`; `NX:src/commands/swarm.ts:278`; `NX:src/timeline/events.ts:37`, `:40`, `:47` |
| F4 | The prompt calls arena a skill; the bracket writes its own lines and has no entry for existing solutions; nothing checks the procedures are installed. | `NX:src/commands/swarm.ts:202-206`; `AC:src/domains/engineering-base/arena/command.md:3`; `AC:dist/agent-src/commands/judge/bracket.md:63-66` |
| F5 | The judge runs on Claude when a Claude account is free and sees tool, model, account, session, branch; AC's bracket already judges blind. | `NX:src/commands/swarm.ts:190-193`, `:281`; `AC:dist/agent-src/commands/judge/bracket.md:100-108` |
| F6 | The stored evaluation is mode, note, time, key — no pick. | `NX:src/swarms.ts:40-46` |
| F7 | A Codex member's thread is guessed (folder + start time, 5 s slack, no upper bound); the SessionStart hook carries the id and the hook env forwards the pane key. | `NX:src/commands/swarm.ts:106-113`; `NX:src/codex-hooks.ts:8-16`; `NX:src/hook-intake.ts:46` |
| F8 | Host registry read-modify-write has no lock. | `NX:src/host/tmux-host.ts:222-224` |
| F9 | Worktrees are off by default; same-folder members collide silently. | `NX:gui/src/v3/adapter/data.ts:927` |
| F10 | `swarm remove` leaves sessions and worktrees; no `end`. | `NX:src/commands/swarm.ts:301-303` |
| F11 | Newest 50 swarms kept, running ones included. | `NX:src/swarms.ts:18`, `:133` |
| F12 | Placement weighs by model name only; "ask" takes the first candidate. | `NX:src/swarm-plan.ts:26`, `:58` |
| F13 | Worktree names carry the tool name. | `NX:src/start-choice.ts:36-38` |
| F14 | Lineage kinds have no `swarm`. | `NX:src/hooks.ts:233` |
| F15 | Child starts use a synchronous spawn with no timeout. | `NX:src/commands/swarm.ts:34-35` |
| F16 | An existing `swarms.json` whose read fails (permission denied, I/O error) reads as empty and the next write replaces it. A file that reads but does not parse is already moved aside (`.broken-<time>`), so the gap is the read failure only. | `NX:src/swarms.ts:113-118` (catch → `[]`), `:125` (parse failure kept aside) |
| F17 | Which accounts may serve a folder is already decided by mappings and pools. | `NX:src/commands/routing.ts:83`, `:95` |

## Decisions (agent proposals unless marked owner)

| Id | Question | Answer |
|---|---|---|
| D1 | What is a member's result? | A bundle written by code: patch against the member's start commit, facts from the timeline, last message as `claims.md` (harness D13). No worktree + >1 member → `change: unavailable`, text-only (harness D18). |
| D2 | Which shapes? | Compete (today), Split (declared slices), Relay (build → other-family review → repair, ≤2 rounds). Members never talk to each other. Other presets: see O-Q1 and § Deferred. |
| D3 | Who slices? | The owner picks the shape; slices come from an AC plan file the owner confirms (H2). Nexus never reads a task to size it. |
| D4 | Who judges, seeing what? | The AC procedure the owner picks, by its documented input; labels A/B/C shuffled; no tool, model, account, session, branch or path; judge session cannot write; prefer a family with no member, else the card says "every family competed". |
| D5 | How many members? | Placement shown before start; one extra confirmation above the threshold (O-Q4). No number is called better until 0.3. |
| D6 | Outcome besides a pick? | Merge for text-only swarms (fresh session, then re-judged against the best single member); for code, the pick receives other members' better parts as findings. |
| D7 | Learning? | One stored fact: which member the owner took. No routing from it. |
| D8 | Where does state live? | `swarms.json`: ids, shas, labels, choices, owner-typed title (O-Q5). Bundles in the project's ignored runtime folder, gone at `swarm end`. |

## Phase 0 — Answers, spikes, one measurement

- [ ] **0.1 Owner answers O-Q1..O-Q6.** verify: a dated line per answer here.
      2026-12-07, AI council (two seats, subscription-authed after the API run had no seat present; prompt neutral, options verbatim; record `NX:agents/runtime/council/responses/swarm-oq-2026-12-07-sub.md`, local): O-Q1 → **1**, O-Q2 → **1**, O-Q4 → **1**, O-Q5 → **2** (against the recommendation), O-Q6 → **1**; both seats agree on all five. Each verdict and its reason is at its question under § Decisions open for the owner. O-Q3 (the margin) is the owner's and stays open, so 0.1 stays open.
      blocked: O-Q3 (owner).
- [ ] **0.2 Spikes** (a "no" is a result): (a) hosted Codex SessionStart delivers `session_id` with `AGENT_SWITCH_HOST_PANE`, per approved account; (b) a hosted Claude in plan mode and Codex in read-only sandbox can read a bundle folder and cannot write the project; (c) `/council:default files:` over N labelled results compares per label; (d) `agent-config bracket scan` accepts lines it did not dispatch. verify: four records under `agents/evidence/swarm-spikes/`.
      2026-12-16 (probe protocol, council+arena record `agents/runtime/council/2026-12-16-probe-runs-on-subscription*`, `arena-2026-12-16-probe-runs/tally.md`): (a), (b), (d) run, one record `PL:docs/evidence/swarm-spikes-2026-12-16.md` (the `agents/evidence/` folder here is git-ignored; local copies under `agents/evidence/swarm-spikes/`). (a) **yes**: a hosted interactive Codex (codex-cli 0.172.0) SessionStart carries `session_id` = the rollout thread id with `AGENT_SWITCH_HOST_PANE` = the window key in the hook env; limits: a git folder first asks "Trust this folder?", and hooks run only once installed and approved. (b) Codex `--sandbox read-only` **yes** (reads in and outside the project; shell and `apply_patch` writes refused); Claude `--permission-mode plan` **no** (Bash `touch` ran, with and without profile settings, Claude Code 2.1.332) — a configuration that holds was measured instead: deny Write/Edit/NotebookEdit + Bash sandbox with the folder on `denyWrite`, `allowUnsandboxedCommands: false`, `--strict-mcp-config` (writes refused in and outside the folder). (d) **yes, within init's ids**: `scan` takes hand-written `lines/L00n.md`, `advance` pairs them; an id `init` did not create is ignored; `init` still deals angle briefs.
      blocked: (c) only — `/council:default files:` polls paid external APIs (money = owner).
- [ ] **0.3 One registered measurement**: ≥20 tasks with deterministic pass checks; arms: one session on the strongest model; `/arena --n 4` in one session; a compete swarm of three over two families with a blind pick; endpoint dollars per solved task (cost roadmap D4) and solved share. verify: protocol, margin (O-Q3) and verdict words committed before the first run; "not shown" reads as no.
      blocked: needs ≥20 tasks run in real, paid sessions over three arms, and O-Q3 (the owner's margin) before the first run.

## Phase 1 — The floor PR #26 stepped off (one PR)

- [x] **1.1 No text in `swarms.json`** (F1, D8): schema 2 drops `prompt` and `note`, keeps `taskSha`; the card reads the task from a member's transcript. verify: test fails on any `prompt`/`note` key or string over 512 chars; privacy T8 holds again.
      done: schema 2 in `src/swarms.ts` (`taskSha`, no `prompt`/`note`); `migrateSwarms` rewrites a schema-1 file on the next `swarm` command; store-manifest row updated (`session_text` dropped). Tests: `swarm.test.ts` "store (1.1)" ×2 (no `prompt`/`note` key, no string over 512, migration keeps the sha), `swarm-command.test.ts` evaluate (note never stored), `store-writers.test.ts` swarms case.
- [x] **1.2 Host registry under the file lock** (F8). verify: two concurrent `host start` both land in `sessions.json`.
      done: `TmuxHost.changeRegistry` (start, respawn, park, unparked, end) under `withFileLockSync`. Test: `tmux-host.test.ts` "two concurrent host starts" (2 × 25 starts in two processes, all 50 in `sessions.json`; red without the lock).
- [x] **1.3 Retention keeps what runs** (F11). verify: 51st swarm with the oldest running drops the oldest finished.
      done: `kept()` in `src/swarms.ts`: running swarms (a member started, no `endedAt`) stay, finished ones trimmed to 50, ceiling 200. Test: `swarm.test.ts` "store (1.3)".
- [x] **1.4 Unreadable store fails loud** (F16): a read error other than "missing" refuses the write and names the file. verify: an EACCES fixture leaves the file byte-identical.
      done: `readForWrite` throws `SwarmStoreUnreadable` (names the file and code) on any read error but ENOENT. Test: `swarm.test.ts` "store (1.4)" (chmod 000: add/update/remove refuse, file byte-identical, nothing moved aside).
- [x] **1.5 Bounded child start** (F15): a timeout on each `host start`; a hung member is `failed` with the reason. verify: a stub that never exits is failed within the bound, others start.
      done: `runSelf` takes `timeoutMs` (SIGKILL, "did not finish within N s"); every member start bounded by `MEMBER_START_TIMEOUT_MS` (120 s). Tests: `swarm.test.ts` "startSwarm (1.5)" ×2 (a stand-in that never exits is failed within the bound, the other member starts).
- [x] **1.6 Honest mode labels** (F4, harness D18): `/arena` command; every mode `advisory` until its Phase 4 step. verify: prompt snapshots.
      done: prompts name `/council:default`, `/arena`, `/panel:review`; `MODE_STATUS` all `advisory`, in the prompt and in `list`/`status --json`. Tests: `swarm.test.ts` "evaluationPrompt (1.6)" ×2, snapshots `tests/fixtures/swarm-prompts/swarm-prompt-{council,arena,panel}.txt`.
- [x] **1.7 Same-folder start says what it means** (F9): >1 member without worktrees names the consequence; in a git folder the box is preselected (O-Q2). verify: GUI test for both states; strings via `t()` in en and de.
      done: O-Q2 → 1 (council 2026-12-07, § 0.1). In swarm mode the New-session dialog (`gui/src/v3/dialogs.tsx`) ticks the worktree box in a git folder whatever the repository default for sessions says; an untick stands and still sends `--no-worktree` against a default that is on. More than one agent with the box unticked, or in a folder that is not a git repository, shows a note that all agents work in the same folder on the same files and their changes cannot be told apart (non-git: worktrees need a git repository); one agent, no note. Keys `swarm.dialog.sameFolder`, `swarm.dialog.needsGit` (en, de). Tests: `gui/src/v3/swarm.test.tsx` "New swarm › same-folder start says what it means (swarm roadmap 1.7)" ×5 (4 seen red first; one agent passes trivially).
- [x] **1.8 Placement before start** (F12, D5): the dialog shows `--dry-run` output incl. "routing would ask; first candidate taken". verify: GUI test with each dry-run kind.
      done: `usePlacement` + `Placement` in `gui/src/v3/swarm.tsx` read `placeSwarm` (`swarm start --dry-run`) a moment after the folder or the agents change (stale answers dropped), passed through `V3Slots.swarmPlace`; per agent its account and `best`/`shared`/`asked` (with the candidates)/error, en and de. Tests: `gui/src/v3/swarm.test.tsx` "New swarm › placement before start (swarm roadmap 1.8)" ×3 (every dry-run kind, loading and unreadable placement leave the start possible, German).
- [ ] **1.9 One real run**, GUI to pick, two members, recorded (the run PR #26 named as not done). verify: recording + text-free `swarms.json` stored as evidence.
      blocked: needs a real two-member run on the owner's accounts, recorded.

## Phase 2 — State that is read, not stored

- [x] **2.1 `swarm status <id> --json`**: `working`, `needs-you`, `done`, `turn-failed`, `gone` from host list, program report and timeline tail. verify: one fixture per state.
      done: `swarm status <id> [--json]` (`liveState`, `swarmStatus`): host list, OSC 7501 report, timeline tail; `why` names the fact. Tests: `swarm.test.ts` "liveState (2.1)", "swarmStatus (2.1, 2.3)", `swarm-command.test.ts` "swarm status". Shapes: `NX:docs/contracts/swarm.md`.
- [x] **2.2 Card and Needs-you** show it; a waiting member is a Needs-you item. verify: GUI test; same dots as the session list.
      done: `SwarmsSlot` reads `swarm status --json` per running swarm in the same `pollTopic` tick as `swarm list`; the card draws each member with `SessionStateIcon` (`liveDot`: done/turn-failed → idle, gone → done, as the session list draws those sessions), state in words and `why` as its tooltip; the page's "Needs you" section lists every `needs-you` member with Open. The task (1.1) is read from a member's transcript (`sessionTimeline --from 0 --before 40`, sha match as the CLI does), held in view state only, at most 3 tries per mount. Lineage kind `swarm` named in `v3/sessions.tsx` (`kindName`, `childNoun` via `tp`), en and de. Tests: `swarm.test.tsx` "Swarms page › member states (swarm roadmap 2.2)" ×5, "Swarms slot › status and task" ×3; `sessions.test.tsx` "swarm members (lineage kind `swarm`)"; `adapter/idle-minute.test.tsx` "swarms with one running swarm" (+12 status reads per idle minute per running swarm, stated there; the empty-swarm budget unchanged). Not done: the window-wide Needs-you inbox gets no swarm item — it gets approvals and questions from the CLI `needs` for any session, a member included; a member waiting only by its program's `blocked` report shows on the Swarms page only.
- [x] **2.3 Comparison gate**: every started member `done` or `gone`; `--partial` names who is missing. verify: refusal names the working members.
      done: `comparisonGate`; `evaluate` refuses naming each member not done/gone, `--partial` starts anyway and stores `missing`. Tests: `swarm-command.test.ts` "swarm evaluate (2.3)", `swarm.test.ts` "swarmStatus (2.1, 2.3)".
- [x] **2.4 Lineage kind `swarm`** (F14) in `docs/lineage-contract.md`. verify: members group under one head.
      done: `LINEAGE_KINDS` gains `swarm`; `host start --parent-swarm ID --parent-label T` (`swarmLineageEnv`), passed by every member start; `childrenWithHooks` looks a bare head up once; `docs/lineage-contract.md`. Tests: `lineage.test.ts` "swarm members (swarm 2.4)", `swarm.test.ts` memberStartArgs/startSwarm.
- [x] **2.5 Codex binding from the hook** (F7, after 0.2a): `bound` or `guessed` (with an upper bound, never remembered). verify: two Codex members, one account, one folder: hooks on both bound; off both guessed.
      done: `codexBinding` (src/commands/swarm.ts): the SessionStart in the account's hook ring whose `hostPane` (the window key the intake records from `AGENT_SWITCH_HOST_PANE`, apart from lineage, which a member's `--parent-swarm` takes) is the member's window (startup, at/after start − 5 s) binds the thread (`bound`); without one `codexThread` guesses with an upper bound `GUESS_BOUND_MS` (120 s, one member start), a host-linked row only inside that window and unclaimed (`guessed`). The blind bundle scrubs the conversation resolved for the read, stored or not. Only a bound thread is stored (`thread` + `threadBy: "hook"`); a stored thread without it is re-derived; a guess is never written. `swarm status --json` carries `binding` per Codex member; never in the bundle; the card's tooltip says a guessed conversation is matched by folder and start time (en, de). Tests: `swarm.test.ts` "memberConversations (2.5): the SessionStart a real member start writes … binds both members" (through the real `takeInHook`), "memberConversations (2.5)" ×3 (hooks on both bound, hooks off both guessed and crossing, legacy thread re-derived), "codexBinding", "codexThread: … later than the bound", "codexThread: a linked rollout is taken only inside the start window and only when unclaimed", "swarmStatus (2.5)", "swarms.json (2.5)"; `swarm-bundle.test.ts` "bundleSwarm (2.5)", "swarm bundle (M1)"; `gui/src/v3/swarm.test.tsx` guessed-tooltip case. Evidence: 0.2a.
- [x] **2.6 `swarm end <id>`** (F10): ends sessions; removes only clean worktrees with no commit beyond start, through the one removal function of `PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md` 4.3 (no rule of its own); lists the rest. verify: a worktree with one uncommitted file survives and is named.
      done: `endSwarm` removes trees only through `removeTree` (no rule of its own, never `--force`, never a branch); `--yes` also removes the bundle and sets `endedAt`. Tests: `swarm.test.ts` "endSwarm (swarm 2.6)" (the tree with one uncommitted file survives and is named), `swarm-command.test.ts` "swarm end".
- [x] **2.7 Member `waiting` on a machine hold** (inbox-2026-12-ra): a member the machine
      verdict holds is `waiting` with the reason, members start one per tick, "start anyway"
      lifts the machine hold for that member only. Built in
      `PL:agents/roadmaps/road-to-a-spawn-the-machine-can-carry.md` 3.2–3.6. No stored
      reservation or lease here (non-goal unchanged); that roadmap's 3.4 counts a just-admitted
      start in memory only, until its measured weight replaces it. verify: there.
      done (2026-12-11): each clause holds in the code its spawn steps built (3.2, 3.3, 3.6; 3.5's open half is held seats, not members). Waiting with the reason: `swarm start` records members 2..n `waiting` with `waitReason` on `hold`, `swarm status --json` carries it — `NX:tests/swarm-capacity.test.ts` "start: member 1 is the person's own start; on hold members 2..n wait with the reason", "status --json: a waiting member reads waiting with its reason" (on `swarmStatus`, which `swarm status --json` prints as is). The measured-weight feed that replaces spawn 3.4's in-memory reservation is not wired yet (the 90 s TTL stands in); that is spawn 3.4's, not a clause here. One per tick: "start: on go the batch members start one per tick", "resume: hold keeps them waiting with a fresh reason; go starts ONE per tick". Start anyway, this member only (`startWaitingMember`, `NX:src/commands/swarm.ts` `swarm start-member`): "start-member: starts that waiting member only, as the person's own start" (asked as `interactive`, never `batch`; the other member stays `waiting`), "cli: swarm start-member <id> <n> --json". `swarm-capacity.test.ts` 30/30; `NX:gui/src/v3/swarm.test.tsx` "Swarms page › a member held by the machine" ×6 and "a held member without a live read" (Waiting · reason · time, Start anyway by its number, none for a member not waiting, German) with `capacity.test.tsx`: 92/92.

## Phase 3 — The result is the work

- [x] **3.1 Start commit per member.** verify: present for every worktree member.
      done: `startSha` from `git rev-parse HEAD` in each started member's folder (`headOf`). Test: `swarm.test.ts` "startSwarm: written before the first start…" (present for every started worktree member).
- [x] **3.2 `swarm bundle <id>`** (D1, D4): per label `change.patch`, `facts.json`, `claims.md`; `task.md` once; seeded shuffle; key in `swarms.json`. verify: bundle contains no tool, model, account, session, branch or path (F13); two seeds, two orders.
      done: `swarm bundle <id> [--seed S] [--json]` (`bundleSwarm`, `src/swarm-bundle.ts`): seeded shuffle, key `{dir, seed, order, at}` in `swarms.json`; in-repo under `agents/runtime/swarm/<id>/` (kept out through `.git/info/exclude`), else `<state>/swarm-bundles/<id>/`; two store-manifest rows. Tests: `swarm-bundle.test.ts` "swarm bundle (3.2)" (no tool, model, account, session, branch or path; two seeds, two orders; `git status` clean), shuffleOrder, scrub, memberPatch, bundleRoot; `store-writers.test.ts` swarm-bundle case.
- [x] **3.3 Text-only bundles** say `change: unavailable`. verify: card shows text-only.
      done: `textOnly` (no worktree, >1 started) → every label `change: unavailable` with the reason, no patch; `status --json` carries `textOnly` and per member `change` for the card (GUI is 2.2's). Tests: `swarm-bundle.test.ts` "swarm bundle (3.3)", `swarm.test.ts` "textOnly (3.3)".
- [x] **3.4 `swarm results` reads the bundle** — unblinded for the owner, blind for judges. verify: same change on card and in judge folder.
      done: `swarm results <id> [--blind] [--json]` reads the bundle (writing one when none); the judge prompt points at `--blind`. Tests: `swarm-bundle.test.ts` "swarm results (3.4)" (same patch for owner and judge, equal to the file), `swarm-command.test.ts` "swarm results".
- [x] **3.5 Bundles end with the swarm.** verify: no bundle folder after `end`/`remove`; never under a tracked path.
      done: `removeBundle` (only a folder of the bundle shape) on `end --yes` and `remove`; never under a tracked path (`bundleRoot`). Tests: `swarm-bundle.test.ts` "swarm end / remove (3.5)", "bundleRoot (3.5)", `swarm-command.test.ts` results/end.

## Phase 4 — Comparison by contract

- [x] **4.1 Capability probe**: a mode is offered only when the evaluating profile's AC root has its command, else `unavailable` with reason. verify: profile without AC shows three unavailable modes and starts nothing.
      done: `NX:src/swarm-modes.ts` — `evaluatingProfile` (the one choice `evaluate`, `status` and `list` share: `--provider`, else Claude when an account resolves for the folder, else Codex) and `probeModes`: a mode is offered (`advisory`; nothing is `enforced` yet) only when the profile's config has the command as a regular file (`commands/council/default.md`, `commands/arena.md`, `commands/panel/review.md`), else `unavailable` with `modeReasons` (text) and `modeMissing` (code, tool, account, file); a Codex profile reads unavailable (its own config has no `commands/`). `evaluate` refuses an unavailable mode before any status read, bundle, `host start` or record, and starts the judge on the probed account. GUI: an unavailable mode is a disabled choice with its status word and reason in words (en, de), the card opens on the first offered mode. Tests: `tests/swarm-modes.test.ts` (8), `swarm-command.test.ts` "a profile without agent-config shows three unavailable modes … and starts nothing", "evaluate refuses an unavailable mode…", "the judge starts on the account the modes were probed for"; `gui/src/v3/swarm.test.tsx` 4.1 cases (three unavailable start nothing, German).
- [ ] **4.2 Council by its input** (after 0.2c). verify: the council run lists labels, not members.
      blocked: after 0.2c and AC handover H3 (agent-config repository).
- [ ] **4.3 Arena over existing lines** (H1); `advisory` until H1 lands. verify: a bracket run whose lines are the labels, none generated, project checks ran on each.
      2026-12-16: 0.2d shows an entry without H1 — `bracket init --n <labels>`, write `lines/L00n.md` per label, `scan`; `init` still deals unused angle briefs, so a run built so is not yet "none generated".
      blocked: needs AC handover H1 (`bracket init --lines-from`) in the agent-config repository.
- [ ] **4.4 Panel by a points file.** verify: tally names labels and keeps dissent.
      blocked: needs AC handover H3 (panel by a points file) in the agent-config repository.
- [x] **4.5 Judge cannot write; not a contestant where avoidable** (after 0.2b). verify: a write attempt is refused; Claude+Codex swarm shows "every family competed".
      done: `swarm evaluate` starts the judge with `host start --read-only` (implies plan). Codex: `--sandbox read-only --ask-for-approval never` (0.2b yes). Claude: plan mode alone is no barrier (0.2b no), so the stop rule's mechanism is not the one used — the judge runs on its own `<root>/host/read-only/<session>.json` (Nexus's hooks and clips rules + Write/Edit/NotebookEdit denied + Bash sandbox, folder and real path on `denyWrite`, no unsandboxed commands), `--strict-mcp-config`, caller `--settings`/`--mcp-config`/mode flags dropped, restarts stay read-only, no browser tool; fails closed when the file cannot be written; removed at `host end`, orphans swept at the next start (store-manifest `host-read-only-settings`). Other tools refused. After Codex review (2 passes): Claude also `--setting-sources ""` (no account/project/local settings) and `sandbox.failIfUnavailable`; Codex also `--disable plugins --disable apps` and `-c mcp_servers.<name>.enabled=false` per server of the account's and folder's `config.toml` (an entry not readable as a bare name refuses the start); a marker for both providers keeps a judge read-only through a rebuilt registry; takeover, moving and switching to chat refuse a read-only session; the judge starts `--no-worktree`; a failed start stores only `start-failed`. Without `--provider` a family no started member uses judges when it can run the mode; each evaluation stores `judgeFamily` (`outside`/`competed`), list/status carry `everyFamilyCompeted`; the card says "The judge's family also competed" / "Every family competed" (en, de). Live check 2026-12-16 with the file the built code writes: Bash write refused (`Operation not permitted`), Write/Edit and connector tools absent (`PL:docs/evidence/swarm-spikes-2026-12-16.md` § 4.5). Tests: `tmux-host.test.ts` readOnlySettings, programArgv read-only, read-only start/end, fail closed, refused tools, restart read-only, sweep; `host-read-only.test.ts` ×3; `swarm-command.test.ts` "swarm evaluate (4.5)" ×3, "swarm store (4.5)"; `swarm-modes.test.ts` judgingProfile, everyFamilyCompeted; `gui/src/v3/swarm.test.tsx` "whose family judged (4.5)" ×2; `judge-read-only.test.ts` (H3–H8, M5 and "a read-only Codex start turns off plugins and apps …"); `swarm-command.test.ts` M2, M4. Risk for 4.2–4.4: the sandbox also keeps the judge's AC procedure from writing its own records into the project.
- [ ] **4.6 Pick on the card** through the existing bracket/council readers. verify: same run looks the same on Swarms and Arenas/Councils pages.
      Note (inbox-2026-12-vz): the match exchange (attacks, answers, revision, checks) arrives in
      those readers with `road-to-boards-that-show-what-the-run-recorded` Phase 2; the card reads
      it through the same reader, never its own. The exchange part of the card waits for that
      Phase 2 (itself gated by its probe 0.1; if 0.1 fails, the card shows file presence only).
      blocked: needs runs from 4.2–4.4 to read.
- [x] **4.7 "Take this one"**: stored as member index + time; offers 2.6 for the rest. verify: nothing else stored.
      done: `swarm take <id> <n>` stores only `taken: {member (1-based), at}` and prints the plan of ending the others — the same `planEnd` the confirmed end runs, bundle included, also as structured `steps`; `swarm end <id> --keep <n> [--yes]` ends the rest and refuses (ending nothing) when n is not the stored taken member, so a stale confirmation cannot end the member a window shows as taken. GUI: Take this one per started member, the member marked, a confirmation listing what ends ("Not now" calls nothing), End the others later from the card; en, de. Tests: `swarm-command.test.ts` take (record = before + `taken` with exactly `member`, `at`), take refusals, `end --keep` (stale refused), `swarm.test.ts` taken parse; `swarm.test.tsx` 4.7 cases; allowlist `swarm-take`, `swarm-end --keep SWARM_N`.
- [ ] **4.8 Taint handover**: the judge session is registered as tainted when the harness gate reaches Nexus. verify: a line in the harness roadmap's Phase 4.
      blocked: waits on the harness taint gate reaching Nexus (road-to-one-harness-under-every-product Phase 4).

## Phase 5 — Split and relay (only if 0.3 reads "better")

- [ ] **5.1 `shape` and `swarm start --plan <file>`**; allow-list cases. verify: conformance cases in both allow-list tests; no task text in `swarms.json`.
      blocked: stop rule: Phase 5 starts only once 0.3 is on record as "better".
- [ ] **5.2 Split** (H2): declared paths, owner confirms, worktrees required; code reports overlaps and out-of-declaration paths; Nexus merges nothing. verify: planted overlap named; start without worktrees refused.
      blocked: stop rule (0.3) and AC handover H2.
- [ ] **5.3 Relay**: other-family reviewer, read-only, ≤2 rounds, next stage on the owner's click. verify: one family signed in → review stage says so; third round refused.
      blocked: stop rule (0.3).
- [ ] **5.4 Shape picker** in New swarm. verify: by eye against New session at the reference widths; en/de strings.
      blocked: stop rule (0.3).

## Phase 6 — Merge and line-ups

- [ ] **6.1 Merge for text-only swarms**, shipped only if a small registered comparison shows it at least level with the best single member. verify: records; a merge losing to a member reports that member.
      blocked: needs a registered comparison over real sessions.
- [ ] **6.2 Better parts as findings** for code swarms. verify: findings name labels; no patch applied by Nexus.
      blocked: needs 4.2–4.6 (a judged run whose findings name labels).
- [x] **6.3 Saved line-ups**: name, shape, members, comparison mode; no prompts, no roles. verify: file holds no prompt; a gone model is shown as gone.
      done (compete shape): `NX:src/swarm-lineups.ts`, `swarm-lineups.json` (lock, store guard, unreadable fails loud, store-manifest row `swarm-lineups`, way out `swarm lineup remove <name>`): `{name, shape: "compete", members: [{tool, model, effort}], mode}` only; name one line, 1–40 characters, no leading `-`; model and thinking level are tokens (`parseMembers`, every start too), so no task text fits. `swarm lineup list|save|remove`; `swarm start --compare <mode>` keeps the chosen mode on the swarm as one word. GUI (New swarm): pick a line-up (fills agents, thinking, comparison), save as line-up (agents and mode only, never the message), remove with a confirmation; a member whose model the dialog no longer offers is marked gone and left out, said on screen; different thinking levels of one tool said on screen. Tests: `tests/swarm-lineups.test.ts` (file holds no prompt, unknown keys dropped, token checks), `swarm-command.test.ts` lineup CLI and `--compare`, `store-writers.test.ts` swarm-lineups; `swarm.test.tsx` 6.3 cases (gone model, no message sent, German).

## Acceptance criteria

1. No file Nexus writes holds a task, an answer or a comparison note.
2. A comparison over a worktree swarm judges patches under labels; no judge input names a tool, model or account.
3. Each member shows one of five states, each from a fact named in 2.1.
4. Every comparison mode shows `enforced`, `advisory` or `unavailable`.
5. A finished swarm ends without losing uncommitted work.
6. An unreadable store is never overwritten; a hung child start never hangs the swarm.
7. Phase 5 has not started unless 0.3 is on record as "better".

## Stop rules

- 0.3 reads "not shown" or "worse": Phases 5-6 do not start.
- H1 declined in AC: arena leaves the swarm's modes.
- 0.2b "no" for a host: that host does not judge.
- A step would write text into `swarms.json`: redesign the step.

## Handovers (AC, as AC roadmap steps)

| Id | What | Needed by |
|---|---|---|
| H1 | `agent-config bracket init --lines-from <dir>`: existing solutions as lines, nothing generated, no angles. | 4.3 |
| H2 | A command writing a slice plan (slice, task, declared paths) for owner confirmation. | 5.2 |
| H3 | `arena`, `council`, `panel` document a swarm bundle as valid input, with the exact call. | 4.2-4.4 |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Cooperative / hierarchical / adaptive presets, members messaging each other | Owner picks O-Q1 option 2, or a registered measurement shows a task class compete/split/relay cannot serve |
| Capacity reservations, leases | `later/road-to-session-orchestration.md` Phase 2 is pulled |
| Durable event store (SQLite) | measured contention on the JSON store |
| Sizing or routing from past picks | owner reopens AC's no-learned-routing; ≥50 swarms with a pick |
| Verified results into Agent Space | Space exists and privacy Phase 1 is green |
| Roles per member | AC role agents ship |
| More than 12 members | 0.3 shows gain still rising at the cap |

## Risk register

| Risk | Sign | Answer |
|---|---|---|
| Content unblinds a member ("as Codex I…") | judges name tools in reasons | counted in 4.2-4.4; rising share → owner item; no content scrubbing promised |
| Task unreadable after members are removed | card says "no longer available" | read from any member; owner-typed title (O-Q5) |
| Plan mode / read-only sandbox blocks bundle reading | 0.2b no | bundle copied into the judge's start folder |
| H1 changes what a bracket means | AC maintainers object | stop rule 2 |
| Measurement too small | "not shown" | reads as no; owner may fund a larger one |
| Members wait on approvals for hours | Needs-you piles up | shown, never bypassed |
| "Swarm" means two things (agent swarm vs browser load swarm, m2) | mixed vocabulary in GUI | browser runs use their own noun; decided with the browser roadmap |

## Decisions open for the owner

**O-Q1 — How many swarm shapes?** You liked "the variants". One draft keeps three (compete, split, relay) plus a merge outcome; the other proposes ten presets on a shared runtime.
1. Three shapes now, the rest in § Deferred with triggers.
2. Three now and commit to cooperative/adaptive after 0.3, regardless of its verdict.
3. Ten presets as the target architecture.
Recommendation: 1 — AC already runs the in-session forms (`SKILL.md:95-98`) and the research cited by both drafts finds multi-agent gains often minimal.

Council 2026-12-07: **1**. Reason: 0.3 exists to decide whether more shapes ship, so nothing beyond three is committed before it reports; option 2 makes 0.3 decorative. Risk noted: deferred triggers must be measurable 0.3 outcomes, and "merge outcome" means the owner merges (or a new member session under normal approvals), never Nexus.

**O-Q2 — Worktrees preselected for a swarm in a git folder?** 1. Yes. 2. No, warn only. Recommendation: 1.

Council 2026-12-07: **1**, for shapes whose members run in parallel (compete today). Reason: without isolation no change can be attributed to a member, so there is nothing valid to judge; a warning leaves the broken state the default. Risk noted: a worktree omits untracked, ignored and uncommitted files; relay needs a hand-off, not a fresh tree per member; a non-git folder still collides and gets a warning (1.7).

**O-Q3 — What gain in solved share justifies what price (0.3)?** Your number, written before the run. 1. ≥10 points solved share at ≤2× dollars per solved task. 2. Any significant gain at ≤1.5×. 3. Your own number. Recommendation: 3, with 1 as the default if you give none.

**O-Q4 — Extra confirmation above how many members?** 1. >4. 2. >2. 3. Never. Recommendation: 1.

Council 2026-12-07: **1**. Reason: >2 fires on ordinary three-member swarms and trains click-through; never leaves accidental fan-out unchecked. Risk noted: member count is a weak proxy for cost — a metered member may warrant the confirmation regardless of count; the confirmation must not read as pre-approving member actions.

**O-Q5 — May `swarms.json` keep a short title you type?** 1. Yes, typed, never derived from the task. 2. No. Recommendation: 1.

Council 2026-12-07: **2** — no typed title; a generated, content-free label (shape, date, member count, short id; folder name read at display time, not stored). Reason: a typed title is free text in a file the floor says holds none, and owners will type the task into it; ids, enums and timestamps keep the floor testable by schema. A title would need a written amendment of the privacy floor first.

**O-Q6 — When every signed-in family competed: blind judge from a competing family, or a metered third seat?** 1. Blind judge; metered seat only when configured. 2. Always require a third family. Recommendation: 1.

Council 2026-12-07: **1**, the verdict labelled as coming from a competing family. Reason: option 2 puts independent judging behind a paid seat. Risk noted: blinding leaks through style; the judge sees work artefacts only, in random order, and its family relation is recorded as an enum so 0.3 can test self-preference; the single-family case is not covered.

(Kept from the Claude draft but not separately asked: arena shown as `advisory` until H1; German shape names Wettbewerb / Aufteilung / Staffel — settled with the i18n tables.)

## Estate reconciliation

- `archive/road-to-swarm-sessions.md`: predecessor, shipped as PR #26; no change.
- `road-to-privacy-that-holds-in-every-product.md`: T8 annotated broken; 1.2 manifest gains `swarms.json`; this file's 1.1 is the repair.
- `road-to-one-harness-under-every-product.md`: Phase 4 gains the swarm-judge taint step; D13/D15/D16/D18 consumed, not redefined.
- `road-to-a-solved-task-at-the-bare-price.md`: 0.3 uses its D4 and bench fixtures; one protocol.
- `later/road-to-session-orchestration.md`: reservations stay there; Arrivals 5.
- `road-to-paid-that-takes-nothing-back.md`: tier split for swarms not adopted; Arrivals line.
- `road-to-a-memory-that-travels-with-its-owner.md`: Space intake deferred behind its own floor.
- `PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md` (`inbox-2026-12-e/m1`): owns the worktree shape, names (W5 replaces F13's `<tool>-<timestamp>`) and removal (2.6 calls its 4.3); O-Q2's preselection becomes that roadmap's repository default.
- m2 browser swarm (`inbox-2026-12-d/m2`): different object (synthetic users); shares only Nexus run cards and harness authorization; noun collision noted in the risk register.
