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
- The chat that outlives its window is doors OQ-S4 (`PL:agents/roadmaps/road-to-one-session-behind-every-door.md`
  Phase 10); provider capabilities for views are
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

- [ ] **0.1 Count the asking:** a test over the injected read functions (`FeedDeps`
      and the other loops' equivalents) simulates one idle minute with one visible
      read-only session and counts CLI calls per loop.
      verify: table in `NX:agents/evidence/`; the test pins the numbers.
- [ ] **0.2 Cost of one history read:** synthetic 5, 20 and 50 MB transcripts from
      `NX:tests/fixtures/timeline/claude-2.1.316.jsonl`; newest page, 30 runs each,
      three CI platforms, an A/A run first.
      verify: p50/p95 and A/A spread in the evidence file; GA1 (D4) decided there.
- [ ] **0.3 Codex read, counted:** with the bridge tests' fake child process,
      processes started and `thread/read` calls for one idle minute.
      verify: the count in the evidence file.

## Phase 1 — A read costs what changed

- [ ] **1.1 Unchanged before parsing:** `timeline --json` returns an opaque `rev`
      (size and mtime); `--if-rev <rev>` answers `{unchanged:true}` without reading
      the file; `useTimeline` passes it.
      verify: red first: a second read of an untouched fixture opens the
      transcript zero times; a one-byte append reads it.
- [ ] **1.2 The same for Codex without a process:** `rev` from the rollout file
      `locateCodexSession` finds.
      verify: 0.3's idle minute starts zero processes.
- [ ] **1.3 (only if GA1 fails) Parse what was appended:** mapper state and byte
      offset per transcript in the engine's memory, never on disk.
      verify: property test: incremental equals full parse at every split point.

## Phase 2 — The engine tells

- [ ] **2.1 Red tests for a sixth op `watch`:** the connection stays open; a `hook`
      ingest is followed by `{topic:"sessions"}`, an approval or question by
      `{topic:"needs"}`; topics are a closed list; an engine without the op answers
      `unknown_op` and the client polls; a slow watcher never delays a `hook` answer.
      verify: tests fail before 2.2.
- [ ] **2.2 Implement `watch`** in `NX:src/engine/server.ts`; the usage refresh
      emits `{topic:"limits"}` on a changed number.
      verify: 2.1 green; `tests/engine-protocol.test.ts` extended.
- [ ] **2.3 The app listens once:** one connection held in the Tauri shell,
      re-emitted as an event; each loop re-reads its topic on a notice, else the
      slow interval (D2); no new allow-list shape.
      verify: a fake listener: a `needs` notice triggers exactly one `needs` read;
      listener closed → today's interval.
- [ ] **2.4 A budget that fails:** 0.1's test gains an engine-connected mode with a
      ceiling per idle minute from 0.1's table.
      verify: a poll loop that ignores notices fails the test.

## Phase 3 — Rules where agents read them

- [ ] **3.1 "Every surface" in `PL:AGENTS.md`:** the F5 list, each line with the
      file that owns it, and "every way in has a way out".
      verify: owner reads it; no test (a list for agents, not a gate).
- [ ] **3.2 A copy before the first schema change:** a contract test fails when
      `STORE_SCHEMA_VERSION` rises without the store file being copied first.
      verify: the test fails against a branch that sets the version to 2.

## Acceptance criteria

- [ ] **AC1** With the engine running an idle app starts no more CLI processes per
      minute than 2.4's ceiling, and a hook event reaches the screen without
      waiting for a poll.
- [ ] **AC2** A visible session that did not change costs no transcript read and
      no `codex app-server`.
- [ ] **AC3** Without the engine, or with an older one, every view works as today.
- [ ] **AC4** No prompt or answer text is written to disk by this roadmap.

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
- **Steps added elsewhere:** doors Phase 10 (a chat no window owns, behind OQ-S4);
  parts Phase 5 (views read capabilities, not provider names).
- **Arrivals line:** `later/road-to-sessions-that-hold-wherever-they-run.md` G11
  (the polling gap now has this owner; that proposal stays parked).
