---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
---

# Roadmap: parts that say what they can do

> **Source:** `agents/tmp.old/inbox-2026-12-d/m4/` (owner transcript of
> 2026-12-02 with one owner turn and two supplied plans). Owner: "agent
> platform … in Zukunft AP genannt noch weiter verbessern" (`chat.txt:7`);
> "gehe bei beiden repos wirklich in die tiefe" (`chat.txt:11`); "was können
> wir lernen, nutzen und adaptieren?" (`chat.txt:11`); "diesen loop widerholst
> du 3 mal und überarbeitest die roadmap" (`chat.txt:15`).
>
> **Pins:** `PL:` = `event4u-app/agent-platform` `main@3039c6608`, `NX:` =
> `PL:apps/agent-nexus/`. `IN:` = `intent-hq/intent` `main@db17fbbe7`, `ID:` =
> `intent-hq/intentd` `main@f11d4adb5`, as read by the supplied plan; this file
> re-checks them in 0.1. The plans' task graph, work contract, remote daemon,
> plugin system and phone client are assistant proposals, not owner decisions.

## Goal

The engine, the ACP bridge and the approval card each say what a reader needs
to know, so a GUI and a CLI that update on different days stop guessing, a
host's reported usage is shown, and an "always allow" carries its reach as a
field. What Intent proves elsewhere goes into the roadmaps that own the work
(harness, bare price, agent-config in the platform, one platform repo).

## Non-goals

- Rebuilding Intent: a daemon that owns workspaces, a spec or task graph,
  leases, delegation, specialists, remote machines, shared hosts, a phone app.
- An own agent loop, request routing or a proxy (harness D1; `NX:NON-GOALS.md`).
- A listener of any kind while O6 of `road-to-one-platform-repo.md` is open.
- Any edit under `apps/agent-config/` before the writer freeze.
- Copying Intent code or prompt text (O3).

## What the tree says (verified at `3039c6608`)

| # | Finding | Evidence |
|---|---|---|
| F1 | The reach of "always" is an English sentence; the event has a free-text `rule`; a Claude suggestion in an unknown shape is applied as "the rule Claude suggests"; ACP falls back from `allow_always` to `allow_once`. | `NX:src/timeline/events.ts:36-37`; `NX:src/timeline/claude.ts:92-93`; `NX:src/bridge/acp-bridge.ts:285` |
| F2 | The engine protocol is one integer that `hello` returns and `engine status` prints; nothing compares it; the app never opens the socket. | `NX:src/protocol/messages.ts:8`; `NX:src/engine/server.ts:30`; `NX:src/commands/engine.ts:43-44`, `:76` |
| F3 | The GUI copes with older CLIs field by field: 18 "older CLI" notes in 7 files, no list, no old-CLI fixture. | `grep -rni 'older cli' NX:gui/src` without tests |
| F4 | `OPS` has no pinning test; the `remote rpc` methods do. | `NX:src/protocol/messages.ts:10`; `NX:tests/remote.test.ts:53` |
| F5 | Nexus 2.12.0 calls itself `agent-switch` 3.2 (ACP) and 3.1 (Codex). | `NX:package.json:3`; `NX:src/bridge/acp-bridge.ts:193`; `NX:src/bridge/codex-bridge.ts:91` |
| F6 | ACP `usage_update` lands in `unknown`; every ACP turn ends `costUsd: null`. | `NX:src/bridge/acp-bridge.ts:111-134`, `:250`, `:254` |
| F7 | The side-by-side install already asks for a capability, not a version. | `PL:README.md:22-23` |

## Phase 0 — Records

- [x] **0.1 File the Intent audit as evidence**: the plan's T- and I-tables
      with their pins under `agents/evidence/intent-2026-12/`, each Intent row
      re-opened with `git show <pin>:<path>`.
      verify: every row opens at its pin or is marked "not found"; O9 of
      bare price points here.
      done: 2026-12-07, `NX:agents/evidence/intent-2026-12/audit.md` (local): both public repositories cloned blobless into a scratch folder, read-only, nothing copied. 30 rows: 28 hold, 2 differ, 0 not found — I18's pairing sentence sits at `02-authentication.md:24-26`, outside the cited `:5-22`; T4's "`remote rpc` unpinned" was already wrong at the pin (`tests/remote.test.ts:50-53`, as F4 says). Each T-row carries what holds today ("fixed by step x.y"). Bare price O9 now points at this file.

## Phase 1 — The engine says what it can do

- [x] **1.1 Run bare price 4.2's probe**: older app × newer CLI and reverse;
      newer CLI × engine left running from the older install; older `as-hook`
      relay × newer engine.
      verify: behaviour and message per pair recorded; each defect becomes a
      line under 1.2–1.4.
      done: `NX:agents/evidence/parts-phase1-probe.md` (local). No `nexus-v*` tag exists, so the older build is `1582c34b9` (the 2.12.0 bump the tree still carries; 5-op engine, relay), built outside the worktree with isolated `HOME`/`AGENT_SWITCH_HOME`. Older app × newer CLI: 33/33 readouts work. Older relay × newer engine and older CLI × newer engine: work. Defects D1–D5 below.
- [x] **1.2 `hello` carries `capabilities`**: a flat map, each value an integer
      naming one contract; clients compare exactly and never refuse a higher
      `protocol`.
      verify: a client fixture with an unknown capability and a higher
      protocol still works; asking for a missing contract yields
      "unsupported", not an error dialog.
      defect D1 (1.1): `engine status` said "running, protocol 1" for the 2.12.0 engine that has no `watch`/`timeline`, the same as for today's — fixed: `capabilities` in `engine status --json` (`null` from an older engine) and a sentence naming what it cannot do (`capabilityNote`).
      defect D2 (1.1): the 2.12.0 engine answers an unknown op with `id: null`; `watchEngine` waited 2 s and said `unreachable` for a running engine — fixed: the client reads it as `unsupported`, and the engine now echoes the asker's id (`requestIdOf`).
      done: `CAPABILITIES`, `parseCapabilities`, `supports` in `NX:src/protocol/messages.ts`; `hello` answers the contracts it serves (`offered`, `withServerCapabilities` in `NX:src/engine/server.ts`); `engineCapabilities`, and `watchEngine`/`engineTimeline` take the map and skip a missing contract (`NX:src/engine/client.ts`); ADR-006 Amendment 4, `cli.mdx` `engine status`; `NX:tests/engine-capabilities.test.ts` (8, the two defect cases seen red with the fix neutralised).
- [x] **1.3 One catalog test** pins `OPS` and the capability keys (the
      `remote rpc` list is pinned already, F4) and fails with the sentence what
      to update and where.
      verify: adding an op without the catalog turns the test red with that
      sentence.
      done: `NX:tests/protocol-catalog.test.ts` pins `OPS`, `CAPABILITIES` (keys and versions), op ↔ key, and `WATCH_TOPICS`; the two older `OPS` pins in `engine-timeline`/`engine-watch` tests point there. Seen red with an added op `teleport`: "OPS in src/protocol/messages.ts changed: update the catalog in tests/protocol-catalog.test.ts, CAPABILITIES in src/protocol/messages.ts (…), the hello answer in src/engine/server.ts, and ADR-006's op list".
- [x] **1.4 The 18 "older CLI" places become one list** (field or command →
      first CLI version), read by a test that feeds the GUI loaders an old-CLI
      fixture.
      verify: removing a listed field changes nothing on screen; an unlisted
      absent field fails the test.
      defect D4 (1.1): `auth-status --json` (bare list → `{schema, profiles}`, rows +`ending`), `doctor` and `activity` (+`schema`) changed after 2.12.0 with no note — listed.
      defect D5 (1.1): the version stayed 2.12.0 for 157 commits, so nothing added since `1582c34b9` has a release to name — the list says `next`.
      - [x] defect D3 (1.1): 17 readouts the GUI calls are absent from the 2.12.0 CLI and have no row: `terminal-sync status`, `sync status|run|approve`, `debug-log reveal`, `beside-switch`, `browser list`, `notify-mute status`, `quiet-hours status`, `mail status`, `resume-request take`, `sign-in-request take`, `pace status`, `privacy status`, `prompt-suggestions status`, `protection default`, `swarm list`. Closes when each loader is fed the old CLI's exit 1 in `older-cli.test.ts` and has a row.
        done: 18 rows in `NX:gui/src/older-cli.ts`, all `since: next` (`git log -S` on each `case` and on `sub === "default"`: every one landed after `1582c34b9`), `debug-log status` added as the read the row is gated on. `ipc.ts` reads the old CLI's refusal (usage text on stdout, exit 1, empty stderr) as `CliLacksCommand`; a subcommand of a command it has stays an ordinary failure. Fixed the five places that failed in front of a person: Login mail showed "Could not read the mailboxes: … failed" and Swarms an alert with New swarm still offered (both now a translated absent line, nothing to add or start), the web button opened `browser open` into an error toast (now absent), the debug-log row's Show and switch errored (row not offered, `DebugLogRow`), the quiet-hours switch read as off and errored on save (stays disabled), and a mute toggle errored on `notify-mute` (the app's mute holds). The other twelve already degraded. `NX:gui/src/older-cli.test.ts` (44; +21: one `LACKS` probe per row against the 2.12.0 answers with no alert toast, a coverage check row ↔ probe, the refusal classification, and today's CLI still offering the gated places); the debug-log and quiet-hours probes seen red with the fix neutralised, mail/swarm/browser/mute red before the fix. Follow-ups: the tray's web button goes through `trayWeb` (`NX:gui/src/v3/adapter/web-seats.tsx`) and is inert without `browser`, as is the main window's `act` (no toast, no sheet, no window); New session offers no New swarm without `swarm` (`useNewSwarm`, slot `newSwarm`); `providers status` `<id>.capabilities` (as each built-in record, `capsFromStatus`) and `agents[].capabilities` (nothing reads it) listed `next` (uncommitted Phase 5 work, so no commit to name). `older-cli.test.ts` now 52; the tray, New swarm and a wrong capabilities `as` each seen red with the fix or row neutralised.
      done: `NX:gui/src/older-cli.ts` (29 rows: the 18 notes as 14 rows, the 10 foundation readouts, the 5 D4 fields; `since` from `git log -S`), the 18 notes now point there; `NX:gui/src/older-cli.test.ts` (23) runs CURRENT and OLD answers (OLD from the 2.12.0 CLI, `list`/`auth-status`/`doctor`/`activity` run for real) through `Command` → ipc → `loadViewModel` → `toV3Data`. Removing each listed field gives the screen of its `as` value (or loses only that field, `hidden`); seen red with the `git.defaultBranch` row deleted ("`sessions --json` from an older CLI lacks git.defaultBranch: add a row …") and with a wrong `as`.
- [x] **1.5 One identity**: `clientInfo` name and version from `package.json`,
      after a probe whether Codex or an ACP agent keys behaviour on the name.
      verify: probe recorded; `grep '"agent-switch", version' NX:src` = 0 or
      each hit carries its reason; a bridged session starts on each host.
      done: probe in `NX:agents/evidence/parts-phase1-probe.md`: no host branches on the name; Codex 0.172.0 builds its user agent from it (`agent-nexus/0.172.0 … (agent-nexus; 2.12.0)`) and keeps it as a thread's originator, Auggie puts it in its ACP user agent, Gemini CLI 0.50.0 ignores it. `NX:src/client-info.ts` (`agent-nexus` + package version) in both bridges' `initialize` and the Codex login refresh; the one grep hit left is the link MCP server's `serverInfo` (`NX:src/link/mcp.ts`), reason beside it. `initialize` accepted for real by `codex app-server` and `gemini --experimental-acp`; a full turn needs a signed-in host and was not run. `NX:tests/client-info.test.ts` (4).
- [x] **1.6 The window says when the engine is older**: `parseEngine`
      (`NX:gui/src/v3/adapter/feeds.ts:92-95`) keeps `capabilities` and
      `protocol`; an engine with `capabilities: null` or a missing contract
      shows a translated line (en, de) naming what it cannot do and the restart,
      as `capabilityNote` does in the CLI (`NX:src/commands/engine.ts:95-96`).
      verify: an adapter test with `engine status --json` from an engine without
      `capabilities` and one without `watch` shows that line; today's answer shows none.
      defect V1 (bare price 4.2, `NX:agents/evidence/version-handshake-probe-2026-12-08.md`, local): newer CLI × engine of `87c966c1a` — the CLI printed "Engine running (pid 56066, protocol 1, node:sqlite). An older engine that does not say what it can do; restart it to run this one: agent-nexus engine restart."; the window read `{"running":true,"reason":null,"hostedRunning":0}` and showed health `ready`, no message.
      done: `parseEngine` keeps `protocol` and `capabilities` (only when the CLI printed the key: a CLI from before the map expects its own engine); `engineShortfall` (`NX:gui/src/v3/adapter/feeds.ts`, catalog and `supports` from `NX:src/protocol/messages.ts`, no second copy) → health `{state:"ready", older:{missing}}`; the window shows a `SystemBanner` with `engines.older.unknown|missing` (en, de) and a restart button (`restart-engine`); the tray reads `engine status --json` itself (allowlist entry `tray-engine-status`, read-only, with cases) and its head says "Check health" instead of "Ready" (`trayReady`, `NX:gui/src/v3/adapter/V3TrayApp.tsx`; `tray-engine.test.tsx` 3); pet reads no engine state; CLI text and `--json` unchanged; row `engine status` `capabilities` in `NX:gui/src/older-cli.ts`; docs row in `reference/cli.mdx`. `NX:gui/src/v3/older-engine.test.tsx` (6: null map, a map without `watch` and `timeline: 0`, today's map, no key; window line en and de with the restart, none for today) and the tray-head test in `tray-routing.test.ts`; 5 of 6 and the tray test seen red before the fix.
- [x] **1.7 `clip settings` and `carry` from an older CLI read as absent**: a row
      each in `NX:gui/src/older-cli.ts`; Settings → Clips and the clear dialog show a
      translated absent line instead of the read error; and a check that fails on a
      `runCli` command in `NX:gui/src/ipc.ts` that is neither in the 2.12.0 CLI nor listed.
      verify: `older-cli.test.ts` feeds both places the older CLI's usage-text exit 1
      and finds no "not in this CLI" text in en or de; adding an unlisted command to
      `ipc.ts` turns the new check red.
      defect V2 (4.2, same evidence): newer GUI × CLI of `87c966c1a` — Clips showed "Couldn't read the clip settings: agent-nexus clip settings: not in this CLI" (de: "Die Clip-Einstellungen konnten nicht gelesen werden: agent-nexus clip settings: not in this CLI"); the clear dialog showed "What can be carried could not be read: agent-nexus carry claude/work/…: not in this CLI. You can still clear without carry-over." with the same English fragment inside the German sentence. `carry`, `chat`, `clip`, `pin`, `pins`, `project`, `projects` are absent from that CLI and have no row.
      done: rows `clip settings`, `carry` (`since: next`, `git log -S`); Settings → Clips shows `clips.lacking` and the clear dialog `clearctx.dialog.carryLacking` (en, de; "update it") and offers no Clear: the 87c966c1a bridge has no `clear` case and ignores the command silently, and `clear` and `carry` reached main in one PR (#56), so a CLI without `carry` cannot clear either (review finding). New check in `NX:gui/src/older-cli.test.ts`: every first word of a CLI call in `ipc.ts` is in `CLI_2_12_0_COMMANDS` (the 2.12.0 dispatcher's cases at `1582c34b9`), a row, or `CLI_ABSENCE_PENDING`; seen red with `runCli(["frobnicate","--json"])` added ("`frobnicate` (ipc.ts:3504)"). `older-cli.test.ts` 63 → 72, the four LACKS cases and the check red before the fix. `chat` and `projects` are never run by `ipc.ts`, so no row.
      - [x] follow-up: seven commands `ipc.ts` runs that 2.12.0 lacked have no row and no absent state yet: `launches`, `workflows`, `deliberation`, `worktree-default`, `ship`, `logout`, `agent-config-root` — listed in `CLI_ABSENCE_PENDING` with the places each affects (a test keeps the list honest; it only shrinks). The check compares two words where rows name subcommands, so 28 subcommands of commands 2.12.0 lacked are listed there too (`clip marks` — the image editor still shows a read error —, `sync confirm`, `project …`, `browser open|link|new-folder|agent-seat`, `mail add|test|remove`, `sign-in-request finish`, `privacy rearm`, `swarm …`, `crowd …`). Subcommands of commands 2.12.0 had are not compared (no 2.12.0 subcommand list). Closes when each has a row, a degraded place and a LACKS case.
        done: 2026-12-08 — `CLI_ABSENCE_PENDING` is empty; every entry has an `OLDER_CLI` row and a `LACKS` case in `NX:gui/src/older-cli.test.ts`. New absent lines (en, de): `clips.marks.lacking` (marks saving; reading already returned none), `accounts.actions.logoutLacking`, `ship.lacking`, `sessions.board.lacking`, `settings.agents.deliberationLacking`; `browser open` falls back to the plain link and Settings › Open in drops its switch. Already gated by a sibling's absent state and proved so by a test: `launches`, `worktree-default`, `agent-config-root`, all `swarm`/`crowd`/`project` subcommands, `sync confirm`, `browser link|new-folder|agent-seat`, `mail add|test|remove`, `sign-in-request finish`, `privacy rearm`. `logout` keeps its button (nothing tells a CLI without it beforehand) and says so on the click.
- [x] **1.8 A pin the CLI cannot store is not drawn**: `usePins`
      (`NX:gui/src/v3/clear-context.ts:261-286`) drops the optimistic pin when
      `pin` or the read-back fails with `CliLacksCommand`, and offers no pin
      without `pin`/`pins` (a row in `older-cli.ts`).
      verify: a hook test against the older CLI's answers ends with no pin drawn;
      against today's CLI a stored pin stays and a refused one goes.
      defect V3 (4.2, same evidence): newer GUI × CLI of `87c966c1a` — `toggle("a1")` left `pinned = ["a1"]` while `pin … a1 --json` and `pins … --json` both exited 1 with the usage text; against today's CLI the refused pin was not drawn (`[]`).
      done: `usePins` (`NX:gui/src/v3/clear-context.ts`) drops the optimistic pin when `pin` or the read-back fails with `CliLacksCommand` and returns `available:false` when `pins` is absent; `available` stays false until the first `pins` read answers, a later successful read restores it, a late answer after a tab switch touches nothing (key ref); `chatview.tsx` passes the pin control only when available; rows `pin`, `pins`. `older-cli.test.ts`: the older CLI ends with no pin drawn and `available` false, today's CLI keeps a stored pin and drops a refused one (`error: no message a1 in claude/work/s1`); both seen red before the fix.

## Phase 2 — What the host reports is read

- [x] **2.1 Map `usage_update`** (fixture from bare price 4.1) to the `usage`
      event, and to `costUsd` only when the host states a cost.
      verify: the fixture yields `usage`; a host that sends none still ends
      with `costUsd: null`; nothing is estimated.
      done: `NX:tests/fixtures/acp/usage-update.json` is built, not captured (4.1 is open), from the ACP schema in `@google/gemini-cli` 0.50.0; `usage_update` carries `used`/`size`/`cost` only, so `usage` comes from the prompt response's `usage` and `costUsd` from a USD `cost` sent in the turn (`statedUsd`, `promptUsage` in `NX:src/bridge/acp-bridge.ts`); `acp-bridge.test.ts` "usage_update (fixture)", "no cost, or … another currency", "not carried into the next turn".
- [x] **2.2 Count what the bridge does not understand**: `acp:*` unknown kinds
      per agent in `doctor`.
      verify: a fixture with two unknown kinds shows both with counts.
      done: `NX:src/acp-unknown.ts` (`<root>/acp-unknown.json`, counts only, 32 kinds per agent, store-manifest row `acp-unknown`), `acpUnknownCheck` in `NX:src/doctor.ts`; `acp-bridge.test.ts` "unknown acp kinds are counted per turn", `acp-unknown.test.ts` (5 cases); `node scripts/check-stores.mjs` green.

## Phase 3 — The reach of "always" is a field

- [x] **3.1 `reach` beside `rule`**: `session`, `project`, `shared-project`,
      `user`, set where the sentence is built today, from the same source.
      verify: approval cases in `NX:tests/timeline-claude.test.ts` and
      `NX:tests/bridge.test.ts` carry the expected reach; an unknown Claude
      target carries none.
      done: `Reach` in `NX:src/timeline/events.ts`; one `TARGETS` table feeds `suggestionRule` and `claudeReach` (`NX:src/timeline/claude.ts`), Codex `acceptForSession` → `session`, ACP none; session contract (`src/contract/session-line.ts`, `PL:packages/agent-sdk/src/contract.ts`, `NX:docs/contracts/session.md`); `timeline-claude.test.ts` "an approval's reach is a field beside its rule", `bridge.test.ts` Claude and Codex cases, `session-contract.test.ts`, `approvals.test.ts`.
- [x] **3.2 No reach, no "always"**: an unknown-shape suggestion is answered
      once; the inbox shows "always" only with a reach; an ACP "always" that
      would fall back is refused with its reason; any new visible text goes
      through `t()` in every language.
      verify: `chat-truth.test.tsx` gains the unknown-shape case; a needs-row
      without reach shows no "always" key; `gui/src/i18n/lint.test.ts` green.
      done: `chat-truth.test.tsx` "an unknown-shape suggestion … is answered once", `needs.test.tsx` "an approval without a reach offers no 'always'", `design-gap.test.tsx` ⇧↵ without reach, `actions.test.ts` "an 'always' on an approval without a reach is answered nowhere", `bridge.test.ts` "answered once, never with the suggestion", `acp-bridge.test.ts` "refused with its reason"; key `approvals.noReach` (en, de); i18n lint green.

## Phase 4 — Beside Intent

- [ ] **4.1 Probe: Agent Switch under Intent** — one Intent workspace whose
      Claude Code runs with the profile folder `agent-nexus dir --json` picks.
      verify: a note with three observations (account used, Nexus lists it,
      what Intent's profile contract would need); "does not work" is a result.
      blocked: needs the owner's machine — an installed Intent and a signed-in Claude Code profile; no test may start a real agent session or touch the person's state.
- [x] **4.2 Evidence for O6**: what a listener has to hold to, from a system
      that runs one, against `NX:NON-GOALS.md`.
      verify: `agents/evidence/intent-2026-12/listener.md`; recommends nothing.
      done: 2026-12-07, `NX:agents/evidence/intent-2026-12/listener.md` (local): 18 obligations a listener carries at Intent's pins, each beside what `NX:NON-GOALS.md` or the tree says and what the platform would have to hold; Intent's own documented failure modes. Recommends nothing; ends with O6 being the owner's. Noted for O6: Nexus already opens a short-lived loopback port for Google sign-in and an engine socket, which `NON-GOALS.md:95-96` does not name.

## Phase 5 — Views read what a provider can do

> From `agents/tmp.old/inbox-2026-12-e/m1/` (a supplied plan, verified at
> `f88c7479c`): the provider interface carries two capability flags
> (`hasUsageReadout`, `hasLiveSessionSignal`, `NX:src/providers.ts`); views decide
> the rest by name: 103 `===`/`!==` comparisons against `"claude"`, `"codex"` or
> `"antigravity"` in 36 non-test files under `NX:gui/src` (the plan counted 88). A
> fourth provider over the ACP bridge meets each as "neither".
> **Arrivals:** 2 — `inbox-2026-12-e/m1` (2026-12-05); earlier `inbox-2026-12-d/m4`.

- [x] **5.1 Inventory:** each comparison in `NX:gui/src` gets the question it
      asks (can steer, can review, has a usage readout, which modes, …) or
      "identity" (icon, name).
      verify: the table in `NX:agents/evidence/`; every row has a `file:line`.
      done: `NX:agents/evidence/parts-phase5-inventory.md` (local): 103 comparisons in 36 files (the AST scan of 5.3 agrees with the plan's count), each with `file:line`, the question and its key: 41 identity, 62 asking one of 19 questions (`switchLive` 14, `terminalFocus` 6, `usage` 5, …).
- [x] **5.2 Capabilities in the readouts:** one record per provider with only the
      fields 5.1 found, filled from `NX:src/providers.ts` and the bridges, carried in
      the `--json` readouts views already load; an ACP agent fills it from what it
      reports at `initialize`, never from its name. Same keys as 1.2.
      verify: snapshot tests; a provider lacking a capability reports false and a
      view test shows the control absent, not failing.
      done: `NX:src/protocol/provider-capabilities.ts` (19 keys, one per 5.1 question; a flat map read like 1.2's — unknown key dropped, missing key false; a sibling record, not part of the engine map), `Provider.capabilities` in `NX:src/providers.ts` (`usage`/`liveSessions` pinned equal to the two older flags); `providers status --json` and `agents --json` carry it — an ACP agent's from `capabilitiesFromAcpInitialize` (takes the answer only, no name) stored in `<root>/acp-capabilities.json` (`NX:src/acp-capabilities.ts`, store-manifest row, `check-stores` green), `null` until it answered once; GUI `NX:gui/src/provider-capabilities.ts` (`capsFromStatus`: an older CLI gets the built-in record, an unknown provider nothing), `menuFor` asks `move`; `cli.mdx` `providers status`, `agents`. `NX:tests/provider-capabilities.test.ts` (6, snapshots), `cli-e2e-acp.test.ts` "capabilities in the readouts", `NX:gui/src/provider-capabilities.test.tsx` (6: Claude with `move: false` lists no Hand off/Move in the window's ⋯ menu; seen red with `menuFor` back on the name).
- [x] **5.3 A list that only shrinks:** a lint test in the manner of the i18n one:
      a provider-name comparison in a `NX:gui/src` file outside the pending list
      fails; "identity" rows go through one helper; `NX:gui/src/v3/limits.tsx`
      moves first.
      verify: the test fails on a new comparison in a clean file.
      done: `NX:gui/src/provider-names.lint.test.ts` (3) over `NX:gui/src/provider-names-pending.ts` (96 comparisons in 35 files); identity helper `NX:gui/src/provider-identity.ts` (`providerName`, `byProvider`; an unknown id is named as itself, never "Claude"); `v3/limits.tsx` converted (6) and off the list. Seen red with `id === "codex"` added to the clean `provider-identity.ts`: "provider-identity.ts:27  id === "codex"  — ask provider-capabilities.ts for what it can do, or provider-identity.ts for its name and order".

## Acceptance criteria

- [x] A1 every offered "always" has a typed reach; none is offered without.
      done: 2026-12-07 — tests timeline-claude, bridge, acp-bridge, session-contract, approvals (node, with protocol-catalog and engine-capabilities: 83/83) and gui chat-truth, needs, design-gap, adapter/actions, vm/actions (176/176); the three GUI places that offer "always" are gated on reach: `NX:gui/src/v3/chat.tsx:152` (`row.rule && row.reach`, else `approvals.noReach`), `NX:gui/src/v3/needs.tsx:71` (`hasReach`), `NX:gui/src/v3/window.tsx:970` (⇧↵ only with `hasReach`); MCP proposals never offer it (`window.tsx:762`).
- [x] A2 a GUI one release older and one newer than the CLI both start and
      show sessions (1.1 probe, 1.4 fixture).
      done: 2026-12-07 — newer GUI × older CLI: `NX:gui/src/older-cli.test.ts` 55/55 (the 2.12.0 answers through the view model, every gated row); older app × newer CLI: the 1.1 probe (33/33 readouts) — that record is local and not on disk in this checkout, so its `done:` line is the trace; `NX:tests/engine-capabilities.test.ts` 8/8.
- [x] A3 `OPS` and the capability keys cannot change without a red test.
      done: 2026-12-07 — `teleport` added to `OPS` and `CAPABILITIES` in `NX:src/protocol/messages.ts`: `NX:tests/protocol-catalog.test.ts` 2 of 4 red ("OPS is the catalog's op list", "CAPABILITIES is the catalog's map, keys and versions", each naming what to update); restored, 4/4 green, no diff.
- [x] A4 an ACP host that reports usage shows it; one that does not shows
      nothing invented.
      done: 2026-12-07 — `NX:tests/acp-bridge.test.ts` "usage_update (fixture)", "no cost, or … another currency", "not carried into the next turn" (`costUsd: null` without a stated USD cost); GUI `NX:gui/src/v3/live.test.tsx` (`conversationStats` gives `tokens: null`/`costUsd: null` with no usage, the counts with usage; live, data, chatview, provider-capabilities 114/114). No GUI test renders an ACP-specific usage case; the readout is provider-neutral.
- [x] A5 no package, no listener, no file under `apps/agent-config/` added.
      done: 2026-12-07 — `git diff --stat origin/main -- apps/agent-config` empty; the roadmap's commits (`git log -S provider-capabilities`: 405b3a401, 494711148, 424e5a3dd; merge 797a382f8) touch nothing under `apps/agent-config/` and add no `package.json`, `packages/` folder, `listen(` or `createServer(`.
- [x] A6 every new visible text is in every language (`PL:AGENTS.md`).
      done: 2026-12-07 — gui `src/i18n` parity (8) and lint (2) green, root `tests/i18n.test.mjs` 5/5; `approvals.noReach` in `gui/src/i18n/en/approvals.ts:15` and `de/approvals.ts:16`.
- [x] A7 the arrivals in harness, bare price, agent-config-in-the-platform and
      one-platform-repo are in those files.
      done: 2026-12-07 — harness (Arrivals, I6/I9/I10/I11 verify lines, 4.6 reach), bare price (Arrivals, O9, O11, 4.1/4.2), one-platform-repo (Arrivals, 6.2, O6) were already there; agent-config-in-the-platform gained its Arrivals line and step 1.7 (branch rules as a file, blocked on owner step 1.6).

## Not taken, with the reason

| Idea | Why not |
|---|---|
| Daemon as single source of truth, work contract, task DAG, leases, event journal | rebuilds Intent; harness D13–D16 already own order, depth and independent review |
| Remote machines, shared hosts, guests, phone | O5/O6 open; shared-host membership would let host members read workspaces |
| Risk level by tool-title substring | weaker than harness computed loss (D9) |
| Per-agent sandboxes | Intent built and removed them |
| Repo-declared setup script | a cloned repository would control code that runs (O4) |
| Plugin/app manifest with risk tiers | no plugin surface here; deferred |

## Deferred, each with its trigger

| Item | Trigger |
|---|---|
| ACP v2 in the bridge | 2.2 counts an unknown kind in >10 % of an enabled agent's turns, or a registry agent drops v1 |
| Worktree setup command | O4 = yes |
| Remote start, relay, phone | O6 answered yes |
| Plugin manifest | a plugin surface is decided |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Another plan on 174 open root steps | nothing finishes | 13 steps; harness/bare-price work as verify-line edits only |
| Capability map becomes a second version scheme | two things to keep in step | one catalog test (1.3) |
| Reach table stale after a host renames an option | wrong reach shown | unread reach → no "always" (3.2) |
| Intent rows go stale (pins of 2026-12-02) | wrong reference | 0.1 stores pins |
| Imitation creep | scope grows | Not-taken table; O5 |

## Decisions

| Id | Question | Answer |
|---|---|---|
| D1 | Compete with Intent on orchestration? | No (Non-goals). |
| D2 | Version or capabilities? | Capabilities; `protocol` stays. |
| D3 | Where do the shapes live? | `NX:src/protocol/` until `packages/protocol` (one-platform-repo 6.2). |

## Owner decisions

- [~] **O1 E1** — filed as O11 in bare price.
- [~] **O2 Required check** — is 1.6 of agent-config-in-the-platform done now, so its 1.7 can start?
      fact (2026-12-12): no — `gh api repos/event4u-app/agent-platform/rulesets` returns none and `main` has no
      branch protection; 1.6 is an owner action on GitHub, so 1.7 keeps waiting.
- [~] **O3 Apache-2.0 sources**: (1) shapes yes, code no, verbatim only with a ledger row like `NX:ADOPTED.md`; (2) no Intent text at all; (3) case by case.
- [x] **O4 Setup command for new worktrees**: (1) not wanted; (2) in the owner's own Nexus config, shown with its hash, confirmed once per change; (3) leave to AC `road-to-a-worktree-that-boots-ready.md`.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **split, 9 to 7** ((2) / (3)) — stays the owner's.
      decided default (council, 2026-12-15), owner can overturn: **(2), as a stopgap that AC takes over at cutover** (subscription seats, 2 of 2 present, neutral prompt with the options and the earlier split verbatim; local record `PL:agents/runtime/council/responses/q1215-splits.md` S2, prompt `PL:agents/runtime/council/q1215-splits-prompt.md`). Reason: AC is writer-frozen, so (3) means no setup command for an unknown time, and (2) already carries a consent step for the code it runs. One seat (Codex) adds: confirm AC's cutover plan before this becomes a roadmap commitment, so no step is added here until it is. Conditions named by the seats: the command and its confirmation record live only in the owner's user-level Nexus config, never in a repository or worktree, and agents cannot write there. The full command is shown at confirmation, not just its hash, and the confirmation says it covers the command text, not the worktree code the command runs. Copying an env file gets its own line in the confirmation. A worktree that an agent or automation creates without a person present skips the setup and is marked "not set up" instead of blocking. The setting is off by default. A precedence rule names who runs setup once AC ships its own flow. Revisit when AC's cutover is near or when AC's roadmap names a trust model this contradicts.
- [~] **O5 Nexus next to Intent**: (1) complementary — accounts and limits under any orchestrator; (2) Nexus grows remote start and phone after O6; (3) both, in that order. Assumed (1) until answered.
- [x] **O6 AC handover notes** (hot set from usage, clean-fixture ceiling + owner column, rung per rule, text version per session): (1) now into AC roadmaps; (2) after the writer freeze.
      decided: arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **(2) after the writer freeze, 16 of 16.** Reason: AC's roadmaps are writer-frozen until
      6.2. Dissent: none. Revisit at cutover 6.2 (then the notes go in).

## Estate reconciliation

| File | Relation |
|---|---|
| `agents/roadmaps/road-to-a-solved-task-at-the-bare-price.md` | 4.1 supplies 2.1's fixture; 4.2's defects land in Phase 1; O9 answered by 0.1; O11 new |
| `agents/roadmaps/road-to-one-harness-under-every-product.md` | 4.6 card gains reach (Phase 3); five verify-line recipes |
| `agents/roadmaps/road-to-agent-config-in-the-platform.md` | ruleset drift as its 1.7, after owner step 1.6 |
| `agents/roadmaps/road-to-one-platform-repo.md` | 6.2 carries the capability keys; O6 gets 4.2's evidence |
| `agents/roadmaps/road-to-a-memory-that-travels-with-its-owner.md` | none: planted-credential test already there |
| `apps/agent-nexus/agents/roadmaps/later/road-to-session-orchestration.md` | stays parked; orchestration is not taken here |
| `apps/agent-config/agents/roadmaps/road-to-a-worktree-that-boots-ready.md` | owns worktree birth (O4) |
| `apps/agent-nexus/agents/roadmaps/archive/road-to-views-that-are-told.md` | Phase 5 here is its capability half (`inbox-2026-12-e/m1`) |
| `agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md` | O4 holds: setup stays with boots-ready (its W11) |
