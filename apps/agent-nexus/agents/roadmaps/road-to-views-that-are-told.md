---
complexity: structural
status: open
tree_pin: f88c7479c
origin: analyze:inbox
estate_offset_exempt: "grep -rliF -e useFeeds -e 'poll loop' -e 'watch' -e ADR-012 over agents/roadmaps (incl. later, stubs) and apps/*/agents/roadmaps (incl. later): the only plan for pushed state is G11 inside later/road-to-sessions-that-hold-wherever-they-run.md, a herdr-host proposal parked on owner decisions; it mentions the gap, it does not own a Nexus fix. Live attach is owned by doors OQ-S4, provider capabilities by road-to-parts-that-say-what-they-can-do."
---

# Roadmap: views that are told

> **Source:** `agents/tmp.old/inbox-2026-12-e/m1/` (owner transcript of
> 2026-12-05, first turn, with two supplied plans). Owner: "Ich will agent <!-- md-language-check: ignore -->
> platform und nexus noch weiter verbessern." (`chat.txt:7`); "gehe bei beiden <!-- md-language-check: ignore -->
> repos wirklich in die tiefe. was können wir lernen, nutzen und adaptieren?" <!-- md-language-check: ignore -->
> (`chat.txt:11`).
>
> **Arrivals:** 2 — `inbox-2026-12-e/m1` (2026-12-05); earlier
> `inbox-2026-11-d` (G11 of `later/road-to-sessions-that-hold-wherever-they-run.md`).
>
> **Pins:** `main@f88c7479c`; `NX:` = `apps/agent-nexus/`, `PL:` = repo root.
> `T3:` lines are what a supplied plan read in `pingdotgg/t3code` at
> `main@fb8873cea7`; not re-read in this run.

## Goal

A window is told when something changed instead of asking every few seconds, and
a read costs what changed, not the whole history. The rules agents read name every
surface a change has to reach.

## Non-goals

- No pushed rows: a notice names a topic, the view re-reads it through the read
  path it already has (D1).
- No prompt or answer text stored anywhere (`NX:src/store/store.ts:14-16`).
- No event-sourced orchestrator, projections of thread content or persisted
  message queue.
- A chat that outlives its window: refused by the owner (doors OQ-S4 answered
  "never", 2026-12-05). Provider capabilities for views are
  `road-to-parts-that-say-what-they-can-do.md` Phase 5.

## What the tree says (verified at the pin)

| # | Finding | Evidence |
|---|---|---|
| F1 | ADR-006 asks for pushed state over the engine socket; the protocol has five ops (`hello`, `ingest`, `hook`, `sessions`, `children`), none keeps a connection open; no GUI source file names the engine socket (one test does). The window runs poll loops in `useFeeds`, `useTimeline`, `ReviewHost`, `resume-requests`, `swarms`, `BoardPage`, `notifications`, `sign-in-requests`, `sessions-poll`; each read is a new CLI process. | `NX:docs/adr/ADR-006-v3-module-split.md:14,27`; `NX:src/protocol/messages.ts:10`; `NX:gui/src-tauri/src/cli.rs` |
| F2 | A read costs the whole history: Claude's transcript is parsed in full before the page is cut; a Codex read spawns `codex app-server` and asks `thread/read` with all turns. | `NX:src/commands/bridge.ts:152-155`; `NX:src/timeline/claude.ts` |
| F5 | `PL:AGENTS.md` has two sections, Languages and Git; nothing asks a change which surfaces it reached (window, tray, pet, CLI text and `--json`, `remote rpc`, MCP, languages, platforms, providers, the Switch bridge). | `PL:AGENTS.md` |
| F6 | The store accepts a lower `user_version` by raising it; `launches` and what a person named in `library` cannot be rebuilt; `STORE_SCHEMA_VERSION = 1`. | `NX:src/store/store.ts:25` and its header |

How many CLI processes an idle minute costs is measured nowhere; 0.1 measures it.

## Decisions (agent proposals)

| ID | Decision | Why |
|---|---|---|
| D1 | Notices, not data: the engine sends `{topic}`; the app re-reads that topic. A lost notice costs one slow poll, not a wrong screen. | One read path stays the contract (`tests/cli-snapshot.test.ts`). |
| D2 | The poll stays, slower: with a live `watch` each loop falls to a long interval; without one it runs as today. `holdEngine` is untouched. | An engine-less app keeps working. |
| D3 | History stays the provider's transcript. | Store privacy floor. |
| D4 | Gate GA1 at 200 ms: if p95 of a 20 MB newest-page read is under it, the incremental parser (2.3) is dropped. *Revisit-if:* 0.2's A/A spread exceeds 50 ms. | 5 % of the 4 s interval; reversible. |

## Phase 0 — Measure, change nothing

- [x] **0.1 Count the asking:** a test over the injected read functions (`FeedDeps`
      and the other loops' equivalents) simulates one idle minute with one visible
      read-only session and counts CLI calls per loop.
      verify: table in `NX:agents/evidence/`; the test pins the numbers.
      done: `NX:gui/src/v3/adapter/idle-minute.test.tsx` (9 tests, one per loop); 90 CLI processes per idle
      minute in the roadmap's scenario, table in `NX:agents/evidence/views-that-are-told-phase0.md`.
- [x] **0.2 Cost of one history read:** synthetic 5, 20 and 50 MB transcripts from
      `NX:tests/fixtures/timeline/claude-2.1.316.jsonl`; newest page, 30 runs each,
      three CI platforms, an A/A run first.
      verify: p50/p95 and A/A spread in the evidence file; GA1 (D4) decided there.
      done: `NX:scripts/measure-timeline-read.mjs`; 20 MB p95 67.7 and 78.9 ms, A/A spread 8.0 and 20.3 ms,
      local macOS only. CI (PR #34, step "Measure one history read" in `PL:.github/workflows/module-ci.yml`),
      20 MB p50 / p95 / A/A spread p95 in ms: ubuntu node 22 156 / 169 / 18, node 24 118 / 132 / 23;
      windows node 22 254 / 279 / 17, node 24 185 / 205 / 14; macos node 22 191 / 323 / 89, node 24 149 / 190 / 5.
      GA1 FAILS on Windows and macOS runners (p95 over 200 ms), and macOS node 22's A/A spread (89 ms) fires
      D4's revisit-if: 1.3 is reopened below.
- [x] **0.3 Codex read, counted:** with the bridge tests' fake child process,
      processes started and `thread/read` calls for one idle minute.
      verify: the count in the evidence file.
      done: `NX:tests/timeline-rev.test.ts` ("codex: one idle minute … starts a process and asks thread/read on
      every poll"): 15 processes, 15 `thread/read` calls; `cmdTimeline` takes the spawn as a dependency.

## Phase 1 — A read costs what changed

- [x] **1.1 Unchanged before parsing:** `timeline --json` returns an opaque `rev`
      (size and mtime); `--if-rev <rev>` answers `{unchanged:true}` without reading
      the file; `useTimeline` passes it.
      verify: red first: a second read of an untouched fixture opens the
      transcript zero times; a one-byte append reads it.
      done: `NX:tests/timeline-rev.test.ts` ("an untouched transcript is answered unchanged without opening it")
      and `NX:gui/src/v3/adapter/useTimeline.test.tsx` ("useTimeline asks with the rev it shows"); `--if-rev`
      in the help text, its snapshots, `reference/cli.mdx` and the GUI allow-list.
- [x] **1.2 The same for Codex without a process:** `rev` from the rollout file
      `locateCodexSession` finds.
      verify: 0.3's idle minute starts zero processes.
      done: `NX:tests/timeline-rev.test.ts` ("codex --if-rev: … an idle minute starts zero processes, a change
      starts one").
- [x] **1.3 (only if GA1 fails) Parse what was appended:** mapper state and byte
      offset per transcript in the engine's memory, never on disk.
      verify: property test: incremental equals full parse at every split point.
      reopened: GA1 fails on the CI runners (0.2). 1.1 already spares an unchanged session; this step is for a
      session that grows while it is shown.
      done: `NX:src/timeline/claude-incremental.ts` (lines cut at byte 0x0A, the same `takeClaudeLine` a whole read
      uses); `NX:tests/timeline-incremental.test.ts` (7 tests): the fixture at EVERY byte split point (33,396), 300
      random three-piece cuts, one byte at a time, and synthetic cases (unparsable line, a cut inside a 4-byte UTF-8
      character, a tool result arriving later, CRLF, no final newline, invalid UTF-8 and a BOM) at every byte. Engine
      op `timeline` (`NX:src/engine/timelines.ts`: memory only, 8 transcripts / 192 MB, LRU; restarts on shrink, new
      inode or changed edge bytes); `timeline --json` asks it first and falls back on no engine, `unknown_op` or
      another build's reader (`rejected`), byte-identical (`NX:tests/engine-timeline.test.ts`, 9 tests). ADR-006
      Amendment 3. Local (macOS arm64, node 26), one turn (21 KB) appended to 20 MB and read again, 30 runs:
      incremental p50 1.7 / p95 2.2 ms, whole read p50 66.6 / p95 70.5 ms; CI prints the same series in
      "Measure one history read".

## Phase 2 — The engine tells

- [x] **2.1 Red tests for a sixth op `watch`:** the connection stays open; a `hook`
      ingest is followed by `{topic:"sessions"}`, an approval or question by
      `{topic:"needs"}`; topics are a closed list; an engine without the op answers
      `unknown_op` and the client polls; a slow watcher never delays a `hook` answer.
      verify: tests fail before 2.2.
      done: `NX:tests/engine-watch.test.ts` (8 tests; 6 red against stubbed exports, the two that held were the
      closed op list and "a watcher that never reads does not delay a hook answer", which a stub cannot break).
- [x] **2.2 Implement `watch`** in `NX:src/engine/server.ts`; the usage refresh
      emits `{topic:"limits"}` on a changed number.
      verify: 2.1 green; `tests/engine-protocol.test.ts` extended.
      done: `NX:src/engine/watch.ts` (`WatchHub`: one pending notice per topic per watcher, cut off after 30 s
      backed up; `limitsFingerprint`), the op in `NX:src/engine/server.ts`, `watchEngine` in
      `NX:src/engine/client.ts`, `limits` from the daemon loop; tests in `NX:tests/engine-watch.test.ts`
      (a file of its own beside `engine-protocol.test.ts`, which is unchanged). ADR-006 Amendment 2.
- [x] **2.3 The app listens once:** one connection held in the Tauri shell,
      re-emitted as an event; each loop re-reads its topic on a notice, else the
      slow interval (D2); no new allow-list shape.
      verify: a fake listener: a `needs` notice triggers exactly one `needs` read;
      listener closed → today's interval.
      done: `agent-nexus engine watch [--topics]` (`NX:tests/engine-watch-cli.test.ts`, help, snapshots,
      `reference/cli.mdx`) held through the existing `cli_spawn` path, one spawn entry `engine-watch` for the
      main window (allow-list cases and test); `NX:gui/src/v3/adapter/engine-notices.ts` (one watch per window,
      retried with backoff from 60 s, `pollTopic` per loop) with `engine-notices.test.ts` ("a fake listener: a
      needs notice triggers exactly one needs read … listener closed → today's interval"). Sign-in requests keep
      their 3 s poll: `login` in a terminal leaves them, the engine never tells.
- [x] **2.4 A budget that fails:** 0.1's test gains an engine-connected mode with a
      ceiling per idle minute from 0.1's table.
      verify: a poll loop that ignores notices fails the test.
      done: `NX:gui/src/v3/adapter/idle-minute.test.tsx` ("one idle minute with the engine connected", 11 tests):
      the scenario mounted together is 96 without the engine (0.1's 90 plus a notification-log read after each
      sessions poll) and 36 with it, ceiling 36; a loop handed a source that never tells (sessions poll, then
      timeline) failed it, restored green.

## Phase 3 — Rules where agents read them

- [x] **3.1 "Every surface" in `PL:AGENTS.md`:** the F5 list, each line with the
      file that owns it, and "every way in has a way out".
      verify: owner reads it; no test (a list for agents, not a gate).
      done: `PL:AGENTS.md` § Every surface, 14 surfaces with their owning files (paths checked to exist) and the way-out rule; awaits the owner's read.
- [x] **3.2 A copy before the first schema change:** a contract test fails when
      `STORE_SCHEMA_VERSION` rises without the store file being copied first.
      verify: the test fails against a branch that sets the version to 2.
      done: `NX:tests/store-upgrade.test.ts` plays version 2 through `Store.open(file, { schemaVersion })`;
      `Store.open` now makes `<file>.v<old>.bak` with `VACUUM INTO` once before raising `user_version`,
      and refuses the raise when the copy fails. Row `store-backup` in `NX:store-manifest.json`.

## Acceptance criteria

- [x] **AC1** With the engine running an idle app starts no more CLI processes per
      minute than 2.4's ceiling, and a hook event reaches the screen without
      waiting for a poll.
      done: unit level: `NX:gui/src/v3/adapter/idle-minute.test.tsx` pins 36 per idle minute with the engine connected (96 without); `engine-notices.test.ts`: a notice re-reads at once. Not yet watched in the running app.
- [x] **AC2** A visible session that did not change costs no transcript read and
      no `codex app-server`.
      done: `NX:tests/timeline-rev.test.ts`: an untouched transcript is opened zero times, a Codex view starts zero `codex app-server`.
- [x] **AC3** Without the engine, or with an older one, every view works as today.
      done: `engine-notices.test.ts` (listener closed or `unsupported` → today's interval) and `NX:tests/engine-watch.test.ts` (`unknown_op` from an engine without the op).
- [x] **AC4** No prompt or answer text is written to disk by this roadmap.
      done: notices carry a topic name only (`WATCH_TOPICS`); `rev` is size and mtime; the store backup copies a store that holds no prompt or answer text (`NX:src/store/store.ts` header).

## Not taken, with the reason

| What | Why |
|---|---|
| Subscriptions carrying rows (t3code's shape) | a second serialisation of every feed that must agree with `--json` forever (D1) |
| Event store, projections, effect outbox, command receipts | they make the server own thread content, which the store floor refuses; t3code's decider is one file of 18,860 lines (`T3:` claim) |
| Target numbers (100 ms receipt, 1 s reconnect, 16.7 ms frame) | unmeasured; ceilings come from 0.1 and 0.2 |
| Evals with paid models for tool descriptions | no defect asks for it; spend |
| A handoff brief that names `agent-nexus timeline` | ADR-001 and ADR-002 draw the cross-provider reading line; no owner demand asks to move it |

## Risk register

| Risk | Answer |
|---|---|
| A notice is lost and a screen goes stale | D2 slow poll |
| `rev` from size and mtime misses a same-size rewrite | rewrite changes mtime; a property test covers truncate-and-append |
| The watch connection keeps the engine busy | 2.1: a slow watcher never delays `hook` |

## Estate reconciliation

- **New:** this file (Nexus).
- **Steps added elsewhere:** parts Phase 5 (views read capabilities, not provider
  names). Doors Phase 10 was added and then dropped by the owner's OQ-S4 answer.
- **Arrivals line:** `later/road-to-sessions-that-hold-wherever-they-run.md` G11
  (the polling gap now has this owner; that proposal stays parked).
