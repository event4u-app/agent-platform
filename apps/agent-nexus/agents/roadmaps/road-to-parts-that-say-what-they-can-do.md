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

- [ ] **0.1 File the Intent audit as evidence**: the plan's T- and I-tables
      with their pins under `agents/evidence/intent-2026-12/`, each Intent row
      re-opened with `git show <pin>:<path>`.
      verify: every row opens at its pin or is marked "not found"; O9 of
      bare price points here.

## Phase 1 — The engine says what it can do

- [ ] **1.1 Run bare price 4.2's probe**: older app × newer CLI and reverse;
      newer CLI × engine left running from the older install; older `as-hook`
      relay × newer engine.
      verify: behaviour and message per pair recorded; each defect becomes a
      line under 1.2–1.4.
- [ ] **1.2 `hello` carries `capabilities`**: a flat map, each value an integer
      naming one contract; clients compare exactly and never refuse a higher
      `protocol`.
      verify: a client fixture with an unknown capability and a higher
      protocol still works; asking for a missing contract yields
      "unsupported", not an error dialog.
- [ ] **1.3 One catalog test** pins `OPS` and the capability keys (the
      `remote rpc` list is pinned already, F4) and fails with the sentence what
      to update and where.
      verify: adding an op without the catalog turns the test red with that
      sentence.
- [ ] **1.4 The 18 "older CLI" places become one list** (field or command →
      first CLI version), read by a test that feeds the GUI loaders an old-CLI
      fixture.
      verify: removing a listed field changes nothing on screen; an unlisted
      absent field fails the test.
- [ ] **1.5 One identity**: `clientInfo` name and version from `package.json`,
      after a probe whether Codex or an ACP agent keys behaviour on the name.
      verify: probe recorded; `grep '"agent-switch", version' NX:src` = 0 or
      each hit carries its reason; a bridged session starts on each host.

## Phase 2 — What the host reports is read

- [ ] **2.1 Map `usage_update`** (fixture from bare price 4.1) to the `usage`
      event, and to `costUsd` only when the host states a cost.
      verify: the fixture yields `usage`; a host that sends none still ends
      with `costUsd: null`; nothing is estimated.
- [ ] **2.2 Count what the bridge does not understand**: `acp:*` unknown kinds
      per agent in `doctor`.
      verify: a fixture with two unknown kinds shows both with counts.

## Phase 3 — The reach of "always" is a field

- [ ] **3.1 `reach` beside `rule`**: `session`, `project`, `shared-project`,
      `user`, set where the sentence is built today, from the same source.
      verify: approval cases in `NX:tests/timeline-claude.test.ts` and
      `NX:tests/bridge.test.ts` carry the expected reach; an unknown Claude
      target carries none.
- [ ] **3.2 No reach, no "always"**: an unknown-shape suggestion is answered
      once; the inbox shows "always" only with a reach; an ACP "always" that
      would fall back is refused with its reason; any new visible text goes
      through `t()` in every language.
      verify: `chat-truth.test.tsx` gains the unknown-shape case; a needs-row
      without reach shows no "always" key; `gui/src/i18n/lint.test.ts` green.

## Phase 4 — Beside Intent

- [ ] **4.1 Probe: Agent Switch under Intent** — one Intent workspace whose
      Claude Code runs with the profile folder `agent-nexus dir --json` picks.
      verify: a note with three observations (account used, Nexus lists it,
      what Intent's profile contract would need); "does not work" is a result.
- [ ] **4.2 Evidence for O6**: what a listener has to hold to, from a system
      that runs one, against `NX:NON-GOALS.md`.
      verify: `agents/evidence/intent-2026-12/listener.md`; recommends nothing.

## Phase 5 — Views read what a provider can do

> From `agents/tmp.old/inbox-2026-12-e/m1/` (a supplied plan, verified at
> `f88c7479c`): the provider interface carries two capability flags
> (`hasUsageReadout`, `hasLiveSessionSignal`, `NX:src/providers.ts`); views decide
> the rest by name: 103 `===`/`!==` comparisons against `"claude"`, `"codex"` or
> `"antigravity"` in 36 non-test files under `NX:gui/src` (the plan counted 88). A
> fourth provider over the ACP bridge meets each as "neither".
> **Arrivals:** 2 — `inbox-2026-12-e/m1` (2026-12-05); earlier `inbox-2026-12-d/m4`.

- [ ] **5.1 Inventory:** each comparison in `NX:gui/src` gets the question it
      asks (can steer, can review, has a usage readout, which modes, …) or
      "identity" (icon, name).
      verify: the table in `NX:agents/evidence/`; every row has a `file:line`.
- [ ] **5.2 Capabilities in the readouts:** one record per provider with only the
      fields 5.1 found, filled from `NX:src/providers.ts` and the bridges, carried in
      the `--json` readouts views already load; an ACP agent fills it from what it
      reports at `initialize`, never from its name. Same keys as 1.2.
      verify: snapshot tests; a provider lacking a capability reports false and a
      view test shows the control absent, not failing.
- [ ] **5.3 A list that only shrinks:** a lint test in the manner of the i18n one:
      a provider-name comparison in a `NX:gui/src` file outside the pending list
      fails; "identity" rows go through one helper; `NX:gui/src/v3/limits.tsx`
      moves first.
      verify: the test fails on a new comparison in a clean file.

## Acceptance criteria

- [ ] A1 every offered "always" has a typed reach; none is offered without.
- [ ] A2 a GUI one release older and one newer than the CLI both start and
      show sessions (1.1 probe, 1.4 fixture).
- [ ] A3 `OPS` and the capability keys cannot change without a red test.
- [ ] A4 an ACP host that reports usage shows it; one that does not shows
      nothing invented.
- [ ] A5 no package, no listener, no file under `apps/agent-config/` added.
- [ ] A6 every new visible text is in every language (`PL:AGENTS.md`).
- [ ] A7 the arrivals in harness, bare price, agent-config-in-the-platform and
      one-platform-repo are in those files.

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
- [~] **O3 Apache-2.0 sources**: (1) shapes yes, code no, verbatim only with a ledger row like `NX:ADOPTED.md`; (2) no Intent text at all; (3) case by case.
- [~] **O4 Setup command for new worktrees**: (1) not wanted; (2) in the owner's own Nexus config, shown with its hash, confirmed once per change; (3) leave to AC `road-to-a-worktree-that-boots-ready.md`.
- [~] **O5 Nexus next to Intent**: (1) complementary — accounts and limits under any orchestrator; (2) Nexus grows remote start and phone after O6; (3) both, in that order. Assumed (1) until answered.
- [~] **O6 AC handover notes** (hot set from usage, clean-fixture ceiling + owner column, rung per rule, text version per session): (1) now into AC roadmaps; (2) after the writer freeze.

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
