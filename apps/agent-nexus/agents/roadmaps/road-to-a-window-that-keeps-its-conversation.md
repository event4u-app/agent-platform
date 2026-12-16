---
complexity: structural
status: open
tree_pin: b605113f0
origin: analyze:inbox
estate_offset_exempt: "grep -rliF -e cleared -e /clear -e compact over agents/roadmaps and apps/*/agents/roadmaps (incl. later): road-to-a-chat-that-reads-well owns the hint that suggests /clear (6.1, done), nothing owns clearing from the window, a conversation across clears, or carry-over; the other hits mention the words in passing (terminal input, a profile login, a voice licence)."
---

# Roadmap: a window that keeps its conversation

> **Source:** `agents/tmp.old/inbox-2026-12-f/m1/` (owner transcript of
> 2026-12-05, two owner turns, two supplied plans). Owner: "Ist es möglich, dass <!-- md-language-check: ignore -->
> chat fenster eine session haben und diese immer halten, auch mit jedem clear" <!-- md-language-check: ignore -->
> (`chat.txt:9`); "wir aber eben das mit dem clear optimieren, damit der context <!-- md-language-check: ignore -->
> nicht zu groß wird" (`chat.txt:9`); "es müsste in diesem fall eine art <!-- md-language-check: ignore -->
> automatischen handoff geben" (`chat.txt:9`); "am schönsten wäre es, wenn der <!-- md-language-check: ignore -->
> verlauf im fenster/chat weiter sichtbar bleibt und es für den user wie eine <!-- md-language-check: ignore -->
> fortlaufende session aussieht" (`chat.txt:9`); "Sollten wir im chat oder beim <!-- md-language-check: ignore -->
> context-badge einen clear button einbauen?" (`chat.txt:498`); "wie gehen die <!-- md-language-check: ignore -->
> anderen tools ... damit um? Können wir von denen was lernen?" (`chat.txt:500`). <!-- md-language-check: ignore -->
>
> **Pins:** `main@b605113f0`; `NX:` = `apps/agent-nexus/`, `AC:` =
> `apps/agent-config/`, `PL:` = repo root. Lines on other tools (t3code, Hermes,
> Orca, context-mode, claude-mem, OpenCode, Roo, Cline) and host facts (Claude
> Code, Codex app-server) are what the supplied plans read; nothing outside this
> tree was fetched in this run — Phase 0 probes the host facts.
> The second plan's thread / context-engine / manifest model and its thresholds
> are an assistant's proposals, not owner decisions.

## Goal

A chat window holds one conversation for good. Clearing the context starts a new
provider session underneath, but the tab, the name, the pin and the visible
history stay; a divider says where the agent's memory starts again and what was
carried over. Clearing carries a handoff by default. Clearing and compacting are
one control at the context chip.

## Non-goals

- No thread table or orchestration model above provider sessions
  (`PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md`,
  "Not taken"): the conversation is the chain of `cleared` edges the lineage has.
- No prompt or answer text in the store (`NX:src/store/store.ts:13-16`); history
  stays the provider's transcripts. No persisted message queue.
- No summariser of Nexus' own and no prompt rewriting (`NX:NON-GOALS.md`).
- No chat that outlives its window (doors OQ-S4, owner: never).
- A clear never changes provider or account; a move to another account or
  provider stays the existing handoff (ADR-001, lossy by decision).

## What the tree says (verified at the pin)

| Id | Finding | Evidence |
|---|---|---|
| F1 | A tab's id is the session key; a `/clear` starts a new session id, so the window stays on the ended session and the continuation becomes a row of its own. | `NX:gui/src/v3/tabs.ts:36-39`; `NX:docs/lineage-contract.md:42-47`; `NX:gui/src/v3/adapter/data.ts:577-583` |
| F2 | The composer lists the agent's own slash commands; the bridge takes a session announcement only once (`!this.announced`, `if (t.sessionId) return`). A `/clear` picked in the chat goes as text; a second announcement would be dropped. | `NX:gui/src/v3/composer.tsx:135`; `NX:src/bridge/claude-bridge.ts:198-204`; `NX:src/commands/bridge.ts:498-500` |
| F3 | The window cannot clear: Compact reaches hosted sessions only, in a terminal sheet; `/clear` is left out on purpose; the CLI has it behind `--force` ("discards the whole conversation"). | `NX:gui/src/v3/adapter/data.ts:336-341`; `NX:gui/src/v3/adapter/actions.ts:395-396`; `NX:gui/src/ipc.ts:1472-1474`; `NX:src/commands/sessions.ts:351-354` |
| F4 | The hint strip tells the user to `/clear` for a new task but offers only a Compact button. | `NX:gui/src/v3/hints.ts:72-73,81-82` |
| F5 | Context in the session bar is plain text ("ctx N%"); the model next to it is a chip with a popover. | `NX:gui/src/v3/workbench.tsx:570-578` |
| F6 | The `cleared` edge exists for Claude with a host pid on both sides; `cleared` is not a kind a bridge may record (`LINEAGE_KINDS`); no reader follows it for the open tab. | `NX:src/hooks.ts:233,246-253`; `NX:src/hook-intake.ts:133-138` |
| F7 | A compaction already reads as one chat (same id, a `compacted` notice); a clear has no notice kind. | `NX:src/timeline/events.ts:51-53`; `NX:docs/lineage-contract.md:42-43` |
| F8 | Name, pin, tags and archive are stored per session key and lost on a clear. | `NX:src/store/store.ts:75-78`; `NX:gui/src/v3/adapter/data.ts:572` |
| F9 | The vault copies kept sessions only; earlier parts of a long conversation can vanish with the provider's own cleanup. | `NX:src/library.ts:8-13` |
| F10 | Nexus' handoff brief is metadata only (cwd, summary, model, context, git facts). | `NX:src/handoff.ts:9-12` |
| F11 | agent-config makes a handoff without a model call (1200-word cap) and injects it at the next start, including after a clear (pointer form after `clear`). | `AC:src/scripts/_cli/handoff_generate.ts:34`; `AC:src/scripts/handoff_context_hook.ts:160-167,419` |
| F12 | The guards a clear needs exist for Compact: turn in flight, input lease, a cold-cache cost line. | `NX:src/commands/sessions.ts:356-363`; `NX:src/cache-words.ts:59-62` |

## What other tools do (as the supplied plans read them)

| Tool | Clear / compact | Taken |
|---|---|---|
| Orca | Own session id stays, provider id rotates; `/clear` = "Clear context while keeping the session", never queued, waits for a running turn or open question; hides rows above | identity via the root (D1), the wording and guards (3.2); not the hiding |
| Hermes | One conversation root across rotations; the window repoints only once the new transcript exists; fixed summary sections updated, never rewritten; a summary larger than what it replaces is refused | D1, D3, the note's sections and size check (4.3) |
| t3code | No clear; `/compact` as a visible turn and "Compact and send" on return, opt-out per send; portable handoff with a bounded history and a thread-reading tool | the send-time offer (5.1); the reading tool → Later |
| OpenCode | Compaction prepared in the background; recovery after an overflow | not taken: a prepared summary is an unasked model call |
| context-mode, claude-mem | Clear is a session boundary; state reloaded by hook | confirms the boundary |
| Roo, Cline, Cursor | configurable thresholds, auto-summaries | not taken: Nexus writes no summary |

## Decisions (agent proposals unless marked owner)

| Id | Decision | Why |
|---|---|---|
| D1 | A conversation is the chain of `cleared` edges; its identity is the root key, the running session is the tip. No new table. The chain functions live in the session core (doors 3.0/3.1: `packages/agent-core`). | F6; Orca, Hermes; no thread model in the tree. |
| D2 | A `cleared` edge is only ever recorded (hook, or the bridge that started the successor), never inferred. A Codex/ACP clear outside Nexus stays two conversations. | ADR-007: no heuristic edge. |
| D3 | Write before repoint: tab, lease and launch record move when the successor announced itself; a failed successor leaves the window on the old session. Text typed during the clear waits in memory and goes to the successor. | F2; Hermes. |
| D4 | Earlier parts stay in the window, unchanged, above a divider. | **Owner**: "Verlauf … weiter sichtbar". <!-- md-language-check: ignore --> |
| D5 | Name, pin, tags, archive, pinned tab belong to the conversation (read and written at the root). | F8; "wie eine fortlaufende session". <!-- md-language-check: ignore --> |
| D6 | The clear control is the context chip: a chip with a popover like the model chip, offering "Compact" and "Clear context…". No extra button in the message area; `/clear`, `/compact` in the composer and the hint strip run the same action. | **Owner question** answered: at the badge. |
| D7 | Carry-over is on by default. Source, in order: agent-config's generator where the project has it; else a note the agent writes in one last turn (named in the dialog with its cost); "Clear without carry-over" is one tick. Nexus writes no summary. | **Owner**: "eine art automatischen handoff". <!-- md-language-check: ignore --> |
| D8 | The words are "Clear context", never "New session". | The window and conversation stay. |
| D9 | First cut: Claude chats; Codex and ACP after their probes (0.2). | Only Claude's clear is linked today (F6). |
| D10 | Pinned items: a person can pin a message or requirement; pins are copied verbatim into every carry-over note and shown in the dialog with their token count; an agent never pins on its own. | The supplied plan's best addition that needs no stored text: pins are references into transcripts already on disk. |

## Phase 0 — Probes, change nothing

- [x] **0.1** Claude over `-p` stream-json: send `/clear`; record whether a
      second `system/init` arrives with a new id, whether `SessionStart(clear)`
      reaches the hook with `CLAUDE_PID`, and the lowest Claude Code version.
      verify: a fixture under `NX:tests/fixtures/timeline`.
      done (2026-12-16, run under the probe protocol (council split B/D, arena 13:1 for B, 2026-12-16; record `agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md`, `agents/runtime/council/arena-2026-12-16-probe-runs/`); haiku, throwaway project, `--setting-sources project`, one profile): on Claude Code 2.1.332 `/clear` answers with a `conversation_reset` line, `SessionStart` source `clear` (its hook sees the same `CLAUDE_PID` as the startup one), a second `init` with a new id at once (no turn needed) and a `result` with no turns; `/compact` runs over stream-json (`status: compacting`, `SessionStart` source `compact`, `compact_boundary`, the summary as a synthetic user line, same id). Version floor, bounded bisection of six versions in temp prefixes (auto-updater off): the in-process `/clear` is absent at 2.1.0, 2.1.85, 2.1.105 ("Unknown slash command/skill: clear") and present at 2.1.128, 2.1.170, 2.1.332; 2.1.107–2.1.126 are unmeasured, so the known floor is 2.1.128. `conversation_reset` is absent at 2.1.170 and present at 2.1.332. `/compact` over stream-json works on every version tried (2.1.0 up). Fixtures: `tests/fixtures/timeline/claude-clear-compact-2.1.332.jsonl`, `claude-clear-compact-2.1.105.jsonl`, `claude-clear-hooks-2.1.332.jsonl` (sanitized: ids, paths). Tests: `tests/timeline-claude.test.ts` ("live stream 2.1.105/2.1.332: a compaction is one notice …"), `tests/bridge-clear.test.ts` ("probe 0.1 replay …"), `tests/hooks.test.ts` ("probe 0.1 … SessionStart(clear) carries CLAUDE_PID …"). Found by the replay and fixed: after a live `/compact` the summary was drawn as a user prompt (the live line is only `isSynthetic`, never `isCompactSummary`); now it is the `compacted` notice.
- [x] **0.2** Codex app-server: `thread/start` beside an idle thread; whether
      `thread/compact/start` is in the pinned schema. ACP: `session/new` on an
      open connection. verify: one fixture each.
      done (2026-12-16, run under the probe protocol (council split B/D, arena 13:1 for B, 2026-12-16; record `agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md`, `agents/runtime/council/arena-2026-12-16-probe-runs/`)): Codex (codex-cli 0.172.0, one seat under its lock, low effort, read-only sandbox, throwaway folder): `thread/start` on the same app-server beside an idle thread gives a second thread; both stay loaded (`thread/loaded/list`) and the first answers a turn afterwards. No schema is pinned in the tree; `codex app-server generate-json-schema` of 0.172.0 has `thread/compact/start` (params `{threadId}`, result `{}`); live it runs as a turn of its own (`turn/started`, a `contextCompaction` item, `turn/completed`). ACP (Antigravity `agy acp` 1.5.31, its existing profile): `session/new` on the open connection gives a distinct id while the first session stays usable. Fixtures: `tests/fixtures/timeline/codex-thread-start-compact-0.172.0.jsonl`, `tests/fixtures/acp/acp-session-new-agy-1.5.31.jsonl` (sanitized: ids, paths, host name, plan tier; `account/*` lines dropped).
- [ ] **0.3** agent-config end to end in a Nexus chat: `agent-config handoff
      --session <id>`, then a clear; the next turn sees the pointer; two chats in
      one checkout keep apart (its peer gate).
      blocked (narrowed 2026-12-16): a headless Nexus chat needs Nexus' state root, which is the owner's `~/.agent-switch` (a temp `AGENT_SWITCH_HOME` would need the profile's credentials copied in), and agent-config's injection hook comes from `agent-config init`, which writes user-level tool configuration; both are owner state under the probe protocol. Partial evidence (code, not a run): the window's clear starts the successor under a minted id, so agent-config's hook sees source `startup`, not `clear`, and injects the full handoff body rather than the pointer form it keeps for `clear` (`AC:src/scripts/handoff_context_hook.ts` `recordDelivery`, `INJECTING_SOURCES`).
- [ ] **0.4** Five real sessions above 60 % context, each three ways: compact,
      clear with the agent-config handoff, clear with an agent-written note;
      record next-turn input tokens, cache state, files read again. The result
      decides Phase 5.
      blocked: needs five real sessions above 60 % context (paid runs).

## Phase 1 — The window keeps its conversation

- [x] **1.1** `conversationOf(key)` and `tipOf(root)` over the lineage projection;
      `sessions --json` carries `conversation`; `resolveSession` takes any part's
      key and returns the tip. verify: property test, no cycles, a chain of four.
      done (2026-12-08): packages/agent-core `conversationOf`/`tipOf`/`conversationIndex` (vendored), `src/conversation-edges.ts`; `sessions --json` carries `conversation`; `resolveSession` and refs go to the tip. Tests: `packages/agent-core/test/conversation.test.mjs` (chain of four, loops, 300 seeded forests), `tests/conversation-edges.test.ts`. Edges survive ring rotation (kept in the ring's `.pin` generation): "review #4 …".
- [x] **1.2** A tab opened on any part shows the tip; persisted tab ids are stored
      by root and migrate on load. verify: tab tests for open, duplicate, pin, reopen.
      done (2026-12-08): tabs stored by the conversation root (`migrateTabs`), a successor announce repoints the tab (`repointTab`), every bar/title lookup resolves a part through its root row (`conversationKey`). Tests: `gui/src/v3/tabs.test.ts`, `layout.test.ts`, `tabs-window.test.tsx` ("a clear moves the chat to its successor (AC1)").
- [x] **1.3** Library reads and writes go to the root (D5); a kept conversation
      is copied to the vault with every part (F9). verify: rename, clear, name stays.
      done (2026-12-08): every library read/write at the root, old part entries found by fallback and moved on the next write; vault copies and restores every part; vault clear uses the resolver. Tests: `tests/library-conversation.test.ts` ("rename, clear, name stays", vault all parts, "review #14 …").
- [x] **1.4** A `cleared` successor is never a list row of its own, also in "All
      sessions"; the row's state is the tip's. verify: list snapshot.
      done (2026-12-08): a cleared successor is no row; the root row shows the tip's state. Test: `tests/conversation-edges.test.ts` (list snapshot), `tests/cli-e2e.test.ts`.
- [x] **1.5** The bridge announces every `init`; a new id after a clear is a
      successor; lease, queue and launch record move in the order of D3; both
      once-only guards (F2) go. verify: bridge tests with a two-init fixture.
      done (2026-12-08): the bridge reads every `init`: a seen id is a no-op, a new id is a successor committed only when confirmed by its own `init`; lease → launch → edge → release in that order, each undone on failure (`SessionPlace`); both once-only guards are gone. Tests: `tests/bridge-clear.test.ts`, `tests/bridge-clear-confirm.test.ts` (#2, #3, #6, #7).
- [x] **1.6** `cleared` becomes a kind the bridge may record for a successor it
      started (Codex, ACP after 0.2); `NX:docs/lineage-contract.md` gets the row.
      done (2026-12-08): `cleared` is a kind the bridge records for a successor it started (`BRIDGE_LINEAGE_KINDS`, source "bridge", with `carry`); the store keeps it; row in `docs/lineage-contract.md`. Tests: `tests/bridge-clear.test.ts` (1.6), `tests/conversation-store.test.ts`. Codex/ACP clears wait for 0.2.
- [x] **1.7** A clear keeps the working tree (tree roadmap W6 / 2.3 lists clear
      as a continuation).
      done (2026-12-08): the respawned successor starts in the old session's working folder (last hook cwd). Test: `tests/bridge-clear.test.ts` ("3.1/1.7 respawn in the folder …").

## Phase 2 — One history

- [x] **2.1** `timeline <key>` reads the chain oldest part first, a notice
      `kind: "cleared"` between parts; `--before` pages across it. No stored text.
      done (2026-12-08): `timeline <any part>` reads the chain oldest first with a `cleared` notice (carry from the edge) between parts, `--before` pages across them, every event names its `part`. Tests: `tests/timeline-chain.test.ts`.
- [x] **2.2** The divider: "Context cleared here — the agent does not have what is
      above" plus what was carried (handoff, note, nothing; pins named).
      done (2026-12-08): the divider in the chat (live on the successor announce and from the timeline, one id `cleared:<key>`). Tests: `gui/src/v3/chat.test.tsx`, `adapter/useBridge.test.tsx`.
- [x] **2.3** A part whose transcript is gone draws "an earlier part is no longer
      on disk", never a silent shorter history (F9).
      done (2026-12-08): `part-missing` notice from the CLI (vault copy used when there is one) and drawn in the chat. Tests: `tests/timeline-chain.test.ts`, `gui/src/v3/chat.test.tsx`.
- [x] **2.4** Session info shows "Context cleared: n times" beside "Compacted";
      copy and in-chat search cover the chain. All strings via `t()`, en and de.
      done (2026-12-08): session info "Context cleared: n times"; export copies both notices; strings in `i18n/{en,de}/conversation.ts`. Tests: `gui/src/v3/live.test.tsx`, `chat-export.test.tsx`. No in-chat search code exists; the divider is DOM text.

## Phase 3 — Clear and compact from the window

- [x] **3.1** Bridge commands `clear` and `compact` (Claude: the provider's command
      or a respawn with a minted id, decided by 0.1; Codex: `thread/start`, and
      `thread/compact/start` if 0.2 finds it).
      Claude part done (2026-12-08) on fixtures: `clear` via the respawn path with a minted id, `compact` sends `/compact`; tests `tests/bridge-clear.test.ts`, `tests/bridge-clear-confirm.test.ts`.
      done (2026-12-16, after probes 0.1 and 0.2): Claude — decided by 0.1: the respawn stays (an in-process `/clear`, floor 2.1.128, drops the old context before the new id is known, so it cannot keep D3; the respawn works on every version); `/compact` over stream-json is confirmed back to 2.1.0, and its live summary is now the `compacted` notice. Codex — `clear` is `thread/start` on the same app-server, `compact` is `thread/compact/start` (running until its own `turn/completed`; `contextCompaction` → `compacted` notice, live and from `thread/read`), same refusals, note turn, held text, prefix and D3 order as Claude, wired in `NX:src/commands/bridge.ts` with `onSuccessor`/`clearGuard`; a rejected `turn/start` no longer leaves the bridge busy. ACP — `clear` is `session/new` on the open connection (lease, edge in `acp/<agent>`, session record, each undone on failure: `acpHandOver`); `compact` answers `unsupported`. Window: Clear and Compact for Codex chats (chip, composer `/clear` `/compact`, hint strip; hosted terminals keep the Claude-only gate, a hosted Codex terminal's own `/clear` was not probed); the carry ladder gives Codex chats the note (`handoff.unprobed`: agent-config's handoff is not known to reach a thread the window starts); en and de. Tests: `tests/bridge-clear-codex.test.ts` (12, one replaying the 0.2 fixture), `tests/bridge-clear-acp.test.ts` (one pinning the 0.2 fixture), `tests/timeline-codex.test.ts`, `tests/carry.test.ts` ("ladder: a Codex chat carries a note …"), `gui/src/v3/clear-wiring.test.tsx` ("a Codex chat runs /clear and /compact …"), `clear-dialog.test.tsx`, `hints.test.ts`, `hint-strip.test.tsx`. Docs: `docs/contracts/session.md` (Clear / Compact), `docs/lineage-contract.md`, `reference/cli.mdx` (`carry`).
- [x] **3.2** `/clear` and `/compact` typed in the composer run 3.1, never sent as
      text. Refused with one sentence each: turn running, approval or question
      open, messages queued, subagents running, input held elsewhere. A clear is
      never queued.
      done (2026-12-08): `/clear` and `/compact` typed in the composer run the action, refused with one sentence per reason, never queued. Tests: `gui/src/v3/composer.test.tsx`, `clear-wiring.test.tsx`, `clear-context.test.ts`.
- [x] **3.3** The context chip (D6): share, tokens, cache line; "Compact" and
      "Clear context…". The dialog names what stays (window, history, name, tree,
      pins), what goes (the agent's memory of the chat), what is carried (D7)
      and the cold-cache line (F12).
      done (2026-12-08): context chip with Compact / Clear context…, dialog with stays/goes/carried, ladder by code, pins and budget, cold-cache line. Tests: `gui/src/v3/clear-dialog.test.tsx`. Claude chats only (D9).
- [x] **3.4** The hint strip offers both actions where its text names both (F4).
      done (2026-12-08): the hint strip offers Clear and Compact where its text names both. Tests: `gui/src/v3/hints.test.ts`, `hint-strip.test.tsx`.
- [x] **3.5** Hosted terminal sessions get the same two actions through
      `compact <key> [--clear]`; the dialog's answer replaces `--force`; a session
      in the user's own terminal stays read-only.
      done (2026-12-08): `compact <key> --clear --confirmed` (the dialog's answer), found through any part of the conversation; a session in the user's own terminal stays read-only. Tests: `tests/cli-e2e.test.ts` ("`compact --clear` clears the context only when confirmed"), `tests/hosted-conversation.test.ts`.
- [x] **3.6** A clear with nothing typed after it shows that it is under way. Today
      the window shows nothing: the contract says such a clear "stays under way until
      the first message" (`NX:docs/contracts/session.md:232-233`); the bridge reaches
      `confirm` and waits for the next typed message without an event
      (`NX:src/bridge/claude-bridge.ts:569-572`; the event list at `:91-103` has none
      for "started, waiting"); the GUI sends the command
      (`NX:gui/src/v3/clear-context.ts:207`) and handles only `clear-failed`
      (`NX:gui/src/v3/adapter/useBridge.ts:154`). Neither the contract nor 3.2/3.3
      names an indicator, so its shape is open: a bridge event for the pending state
      (a contract row) and a small marker at the context chip or the divider, en and de.
      verify: a fixture clear with nothing typed shows the marker until the successor's
      `session`; a failed successor removes it with the `clear-failed` notice.
      (Found 2026-12-08, small-items lane round 3.)
      done (2026-12-08, lane sweep2): the bridge writes one `{bridge:"clear-waiting"}` status line when the successor stands and nothing was typed (contract row in `NX:docs/contracts/session.md`, `packages/agent-sdk` and its vendored copy); the window shows "Clear waits for your next message" / "Das Leeren wartet auf deine nächste Nachricht" in the chat notice strip until the successor's `session`, a `clear-failed`, an `exit` or the next sent message. Tray and pet show no chat state, so they need nothing. Tests: `tests/bridge-clear-confirm.test.ts`, `gui/src/v3/clear-waiting.test.tsx`, `gui/src/v3/adapter/useBridge.test.tsx`, `packages/agent-sdk/test/contract-clear.test.mjs`.

## Phase 4 — What is carried

- [x] **4.1** The ladder of D7 as one function with a reason per step, shown in the
      dialog.
      done (2026-12-08): `carryPlan` ladder with a reason and a code per step; `carry <key> --json`. Tests: `tests/carry.test.ts`.
- [x] **4.2** agent-config path: run its generator for the tip before the clear;
      its own hook injects. Nexus reads nothing.
      done (2026-12-08): `carry --prepare --kind handoff` runs agent-config's generator for the tip (safe Windows spawn), reads nothing back. Tests: `tests/carry.test.ts`, `tests/carry-command.test.ts`.
- [x] **4.3** Note path: one turn asking for a note with fixed sections (goal,
      the user's constraints verbatim, done, in progress, blocked, decisions,
      files, pins, what must not be lost), written to the 0600 handoff folder and
      referenced by path in the first prompt; on a later clear the agent updates
      the note it was given; a note larger than a fixed share of the replaced
      context is not used.
      done (2026-12-08): note path: fixed-section prompt, 0600 file in the 0700 handoff folder (links refused), update on a later clear, size limit; the bridge carries it only when the turn succeeded and the file changed. Tests: `tests/carry.test.ts`, `tests/bridge-clear-confirm.test.ts` (#5).
- [x] **4.4** Pins (D10): pin and unpin from a message's menu; budget shown; over
      budget the dialog says which pins do not fit, never drops one silently.
      done (2026-12-08): `pin`/`pins` (root + part key, no text), budget with `fits`/`missing`, pin control on messages, the dialog names the pins that do not fit. Tests: `tests/pins.test.ts`, `gui/src/v3/clear-dialog.test.tsx`, `clear-wiring.test.tsx`.
- [x] **4.5** Pins of a removed part. `sessions rm` (trash or `--purge`) deletes the
      transcript (`NX:src/commands/sessions.ts:957` → `deleteSession`,
      `NX:src/sessions.ts:809`) and touches no pin; `removePinsOf`
      (`NX:src/pins.ts:60`), named as the way out in `NX:src/pins.ts:7`, has no caller
      outside its test (`git grep removePinsOf`: `src/pins.ts`, `tests/pins.test.ts`).
      So a pin whose `key` is the removed part keeps pointing at it: after a purge its
      text cannot be read and `pins` reports it "not found in its transcript"
      (`NX:src/commands/pins.ts:51`, `NX:src/carry.ts:108`); a trashed part restored
      later finds its pins again. Pins are keyed by the conversation's root, so
      removing one part leaves the pins in the other parts valid.
      (Found 2026-12-08, small-items lane round 3; investigated, nothing changed.)
      decided (2026-12-08, AI council, neutral prompt with the three options verbatim, two
      subscription seats; the API run got no seat): option 2 — the pins go only when the
      transcript is gone for good. Seat A: 2, high (medium as literally written: the trash
      sweep must drop them too); seat B: 2, medium, same condition. Dissent: none on the
      option; both seats asked for the sweep case and for deletion by exact part key, never
      by root. Reversible, local, no safety floor, so council-decidable.
      done (2026-12-08): `removePinsOfParts` (`NX:src/pins.ts`) is called from
      `sessions rm` (`NX:src/commands/sessions.ts`): a trash move keeps the part's pins (a
      restore finds them; the text output says so), `--purge` removes them for the profile
      and every profile sharing the history unless the transcript is left as residue (keyed by
      the file's own id), and an entry the trash sweep drops (`sweepTrash`'s new `onSwept`)
      loses its pins in every profile where that id does not live again; pins of the other
      parts stay; `--json` adds `pinsRemoved` and `pinsSwept` (`null`, with an unpin hint on
      stderr, when the store does not open); no store file → none is created.
      Way out stays `pin <key> <id> --off`. Tests: `tests/pins.test.ts` ("removePinsOfParts
      drops the named parts' pins only …"), `tests/sessions.test.ts` ("sweepTrash reports the
      session ids it swept"), `tests/cli-e2e.test.ts` ("`sessions rm` keeps the part's pins on
      a trash move and restore; --purge removes them …", "… drops the pins of a trash entry the
      retention sweep removes" (the entry gone too), "the sweep keeps the pins of an expired
      trash entry whose session lives again", and no store created by a plain `rm`); the purge
      test seen red with the purge call removed, the live-again test red without the check. Docs: `reference/cli.mdx` § `sessions rm`.

## Phase 5 — On return, and on its own (gated by 0.4; owner K2 = offer + global opt-in)

- [ ] **5.1** Cold cache and context above the hint threshold: the send button
      offers "Clear context and send" or "Compact and send", with "keep
      everything this time".
      blocked: gated on probe 0.4 (its result decides Phase 5).
- [x] **5.2** One **global** setting (not per account; owner, K2): do 5.1 without
      asking. Default off; never mid-turn, never with something open (3.2); the
      divider says it was automatic. verify: settings test; a fixture session
      above the threshold with a cold cache is cleared only with the setting on.
      done (2026-12-08): one global setting (default off) and `autoClearDue`; re-checked right before the clear. Tests: `gui/src/v3/auto-clear.test.tsx`, `settings-store.test.ts`, `settings.test.tsx`.

## Acceptance criteria

- [x] **AC1** After a clear the same tab shows the new part; title and pin unchanged; one list row.
      done (2026-12-09, re-run): each half by its own test. Same tab, title, pin, one tab: `gui/src/v3/tabs-window.test.tsx` ("the tab on the old part key keeps its place, title and pin; one tab, no new one", "after a clear the conversation stays: the row under the root answers for the successor key"). The tab shows the new part: `gui/src/v3/adapter/useBridge.test.tsx` ("the session line with clearedFrom moves the chat to the new key …; the bridge does not restart"). One row: `foldConversations` runs in `sessions` before `--json` leaves the CLI, so the session list and "All sessions" (both read that output) get one row; `tests/conversation-edges.test.ts` ("list snapshot: a conversation of three parts is one row, the root's, with the tip's state"). Not covered by one test end to end: a mounted window receiving the successor from a real bridge.
- [x] **AC2** Scrolling up crosses the divider into the earlier part; the divider says what was carried.
      done (2026-12-09): the newest page shows only the later part; loading earlier turns brings in the divider ("Carried over: note · 1 pinned message") with the earlier part above it, one history oldest first — through the read-only timeline (`useTimeline`) and through the live chat as ChatView wires it (`useBridge.loadEarlier` → bridge history). Tests: `gui/src/v3/conversation-scroll.test.tsx` (each case seen red with its earlier-page merge removed); the CLI half `tests/timeline-chain.test.ts` ("timeline --before pages across parts …"). The click in a mounted ChatView is not driven here; ChatView passes `b.loadEarlier` straight through (`gui/src/v3/chatview.tsx`).
- [x] **AC3** `/clear` in the composer and "Clear context…" on the chip do the same; neither reaches the agent as a prompt.
      done (2026-12-08, re-run): both open the one Clear dialog and its confirm sends `{cmd: clear}` over the bridge, never text. Tests: `gui/src/v3/clear-wiring.test.tsx` ("/clear opens the dialog instead of sending …", "/clear typed in the composer reaches command and is never sent as text (AC3)"), `gui/src/v3/clear-dialog.test.tsx` ("Compact sends the bridge command at once; Clear context… opens the dialog", "opens on request, … sends {cmd: clear, carry}"); 39/39 green.
- [x] **AC4** A successor that fails to start leaves the window usable on the old session.
      done (2026-12-08, re-run): Tests: `tests/bridge-clear.test.ts` ("3.1/D3 a successor that fails to start leaves the window on the old session; held text goes there", "a spawn error of the successor is a failed clear"), `tests/bridge-clear-confirm.test.ts` (#2/#3: a rejected first turn, a failed hand-over, a lease held elsewhere all leave the chat on its session), `gui/src/v3/clear-wiring.test.tsx` ("a refusal or failure the bridge reported is one line in the chat; the chat stays as it was (AC4)"); 34/34 and 39/39 green.
- [x] **AC5** No prompt or answer text is added to the store; no new transcript reader outside the timeline.
      done (2026-12-08, grep): the store gains only `pins (root, message_id, key, pinned_at)` (`NX:src/store/store.ts:45`; `tests/pins.test.ts` "no text column exists") and the `cleared` event's carry mark, normalized to `{kind, pins?, automatic?}` (`carryOf`, `NX:src/store/store.ts:138`). Message text for pins and carry-over is read only through the timeline reader (`transcriptMessages` → `readClaudeTranscript` from `NX:src/timeline/claude.ts`, `NX:src/commands/carry.ts:101-104`); `grep -nE "readFileSync|createReadStream|readSync|readline"` over `src/carry.ts src/pins.ts src/commands/carry.ts src/commands/pins.ts src/conversation-edges.ts` finds no file read of a transcript.
- [x] **AC6** Without agent-config every action works; the dialog says the agent writes the note.
      done (2026-12-08, re-run): without agent-config the ladder picks the note and says why (`tests/carry.test.ts` "ladder: without agent-config the note is chosen …"); the dialog shows the handoff rung disabled with its reason, "the agent writes the note itself", and still clears (`gui/src/v3/clear-dialog.test.tsx` "an unavailable rung is shown with its reason …"; "if it failed, 'without carry-over' still clears").

## Not taken, with the reason

| What | Why |
|---|---|
| A Nexus-owned copy of the conversation, a persisted queue, a context manifest with stored message refs | store privacy floor; transcripts are on disk |
| A Nexus summariser, a prepared background summary (OpenCode, Hermes) | non-goal; an unasked model call |
| A minted thread id, Agent Core "Thread/Context/Handoff engines", context modes (Balanced/Economy/…) | the lineage root does it; modes before numbers are guesses |
| Hiding the history above the divider (Orca) | the owner wants it visible |
| Clearing automatically by default; fixed thresholds 40/60/75/85/95 % | lossy; 0.4 measures first; K2 answered: opt-in, global |
| Automatic provider or account switch inside a clear | NON-GOALS (no automatic running-account change); ADR-001 |
| Target numbers (95 % recall, 30 % fewer tokens) | unmeasured; 0.4 is the measurement |
| A context inspector listing what fills the context | providers do not report it |

## Later

- A tool the agent can call to read earlier parts of its conversation ("what did
  we decide before the clear") over the timeline reader — needs a decision on the
  reading line of ADR-001/002 first. *Second pointer (round `-h`):* a public proxy
  that lets the model compress old turns and fetch them back is the same idea from the
  outside; its proxy shape (it reads all traffic, some hosts need its own certificate)
  is not taken — the reading tool over the window's own transcript stays the form.
- The same chain for a conversation moved to another account (`continued_from`).
- Compact for an ACP chat: the bridge answers `unsupported`, but `agy acp` 1.5.31 lists a
  `compact` command in its `available_commands_update` (probe 0.2 fixture). Whether sending it as
  a prompt compacts the session, and what the stream says then, is not probed.

## Owner decisions

**K2 — May a window clear on its own?**
1. Never; the person clears.
2. Offer at send time only (5.1).
3. 5.1 plus an opt-in per account (5.2), after 0.4.
Recommendation: 3.
**Answered by the owner 2026-12-05: 3, with the setting global, not per account** ("option 1, aber die einstellung global, nicht je account"). <!-- md-language-check: ignore -->

Settled by the owner's words, not asked: carry-over on by default (D7), history
unchanged and visible (D4), one row per conversation (D5), the control at the
badge (D6).

## Risk register

| Risk | Answer |
|---|---|
| The headless clear differs per Claude version | 0.1 fixture and a version floor; below it the respawn path |
| Two chats in one checkout take each other's handoff | 0.3; agent-config's peer gate |
| An earlier part is cleaned up by the provider | 1.3 for kept conversations; 2.3 says it for the rest |
| A note leaves out what mattered | fixed sections, the user's constraints and pins verbatim, the history stays readable |
| Per-key state missed (dismissed hints, needs, PR binding) | 1.1's `conversation` field; a test listing every per-key store |
| A pin carries injected text into every later context | pins are only what the person pinned; shown before every clear |

## Estate reconciliation

- **New:** this file (Nexus).
- **Steps added elsewhere:** `PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md`
  1.5 (`gitFacts` in linked worktrees) and 2.3 (a clear is a continuation);
  doors Arrivals note on the session core (D1's functions).
- **Relates:** `road-to-a-chat-that-reads-well.md` 6.1 (the hint text this
  finishes); `archive/road-to-views-that-are-told.md` (the timeline read path).
