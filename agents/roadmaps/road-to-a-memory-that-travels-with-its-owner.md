---
complexity: structural
status: open
tree_pin: 8b75cc0b1
---

# Roadmap: a memory that travels with its owner (Agent Space)

> **Source:** `agents/tmp.old/inbox-2026-12-b/m4/` (owner transcript of
> 2026-11-30 with three supplied plans and a ChatGPT revision set v2/v3).
> Owner: "Nexus wird ja meine AI Komandozentrale" (chat.txt:7); "AN als
> Oberfläche wäre schon gut, dann haben wir alles in einer Oberfläche. Space
> kann dann das Gedächnis sein, was man mit AN oder auch AC nutzt. Mit jedem
> einzeln oder mit beidem zusammen" (chat.txt:2089); knowledge "einmal remote
> (auf den servern, per ssh erreichbar), aber auch lokalte parts beim user"
> (chat.txt:1149).
>
> **Pins:** `event4u-app/agent-platform` `main@8b75cc0b1`; claims re-read in
> the working tree at `3fb5e47b3` (a descendant). `PL:` prefixes `file:line`
> in this repository, `AC:` prefixes `apps/agent-config/`, `NX:` prefixes
> `apps/agent-nexus/`. The supplied plans read the old AC repository at
> `b1b56e1434` and an external `agent-ide-plugin` repository; rows that rest
> only on those are marked *unverified here*.

## Goal

Agent Space is the owner's own memory: notes, to-dos, things filed from chats,
what agents note down for the owner, and the part of knowledge the owner
releases to travel. It is a headless product (`apps/agent-space/`, CLI and a
stdio MCP server, files on disk). Agent Nexus is its only graphical surface.
agent-config (AC) reads from it and writes into it through a contract. Each
product works alone, and Space works with Nexus, with AC, or with both. What
the owner releases reaches the servers the agents run on, on command, over
SSH, without a listener.

Space does not take over AC's project memory, code graph or retrieval; those
stay in AC, which since 2026-12-01 lives in this repository
(`road-to-agent-config-in-the-platform.md`).

## Non-goals

- No "Agent Notes" product and no Space window of its own (owner,
  chat.txt:2089). Trigger for revisiting: a named user without Nexus.
- No note text, to-do text or search result in the Nexus store
  (`NX:src/store/store.ts:14-16`, privacy floor).
- No HTTP listener, daemon or port while `road-to-one-platform-repo.md` O6 is
  open (`PL:agents/roadmaps/road-to-one-platform-repo.md:112`).
- No automatic loading of the owner's items into any session.
- No move of AC's memory, graph, index or retrieval into Space or into a
  `packages/` folder (no second consumer, see F4).
- No SQLite, block editor, CRDT, team sync, Linear/Jira mirror or project
  board in Space (team tasks stay in Linear/Jira).
- No edits inside `apps/agent-config/` from this repository before AC's
  cutover step 6.2 (`PL:agents/roadmaps/road-to-agent-config-in-the-platform.md:324-325`);
  AC-side steps land in the AC repository until then.

## What the tree says (verified at 3fb5e47b3)

| # | Finding | Evidence |
|---|---|---|
| F1 | AC is in this repository as a third product; a new product is one entry in the registry, and the boundary check covers every registered product. The plans' "agent-config stays its own repository" and "boundary check covers Switch only" no longer hold. | `PL:scripts/products.mjs:4,30,48,66`; `PL:scripts/check-boundaries.mjs:5,15-21`; `PL:agents/roadmaps/road-to-one-platform-repo.md:420-423` |
| F2 | Platform step 1.8 (create and push the repository), the gate every supplied plan waits on, is done. | `PL:agents/roadmaps/road-to-one-platform-repo.md:185` |
| F3 | The platform still says "No Agent Memory, in any form" (owner, 2026-11-24) and "No feature work and no further product" (O5, open). | `PL:agents/roadmaps/road-to-one-platform-repo.md:111,419-420,426` |
| F4 | Nexus and Switch use none of AC's graph or memory machinery. | grep `code_graph\|agents/map\|memory_lookup\|agents/memory` in `NX:src`, `apps/agent-switch/src` (no hits outside tests, per supplied plan T1; *re-run in 0.4*) |
| F5 | AC states that its "second brain" is agent-facing memory and that a human PKM is "a different product for a different consumer". Its memory has a measured recall lift; its graph benchmark does not carry the graph (2.8 M vs 290 k tokens per success). | `AC:docs/second-brain-scope.md:1-6,85-90`; `AC:agents/roadmaps/road-to-honest-graph-freshness.md:36-37` |
| F6 | AC's per-repository inbox exists: `agents/tmp/` is the user's space, the agent never writes into it; processed files go to `agents/tmp.old/`. Nexus reads neither the inbox nor `agents/owner-questions.md`; AC has 9 open owner questions. | `AC:docs/contracts/agents-layout.md:116-127`; `AC:agents/owner-questions.md:9`; grep in `NX:src`, `NX:gui/src` → 0 |
| F7 | AC's user-global layer lives under `~/.event4u/agent-config/` and never leaves the machine (ADR-299 point 4). | `AC:src/scripts/_lib/agent_user_profile.ts:8-11`; `AC:docs/decisions/ADR-299-a-graph-home-beside-the-project-graph.md:86` |
| F8 | Nexus has no note, to-do or Space page: eight page ids. | `NX:gui/src/v3/frame.tsx:214` |
| F9 | The product-to-product pattern exists: stdio MCP without a port, read on every request, writes marked non-read-only. | `NX:src/link/mcp.ts:1-14` |
| F10 | Nexus has a port-less remote path, `ssh <host> agent-nexus remote rpc`, off by default, approvals only; it is "not a sandbox". | `NX:src/remote.ts:1-16` |
| F11 | Nexus' reads of AC's settings path, title sidecar, bracket layout and token source are pinned by a contract test since `ed9ec8289` (after the pin). Council `responses/` and `live/` are not in it. | `PL:tests/nexus-reads-ac.test.mjs:1-18`; `NX:src/council-runs.ts:3,233,310` |
| F12 | AC's MCP catalog has no inbox, note or to-do tool. | `AC:src/scripts/mcp_server/consumer_tool_catalog.json` (0 names) |
| F13 | GUI text goes through `t()` in every language; a lint fails on inline text. | `PL:AGENTS.md` § Languages |

## Decisions

| Id | Question | Answer |
|---|---|---|
| D1 | One roadmap or three (notes, knowledge reach, memory)? | **One.** The owner treats them as one subject (chat.txt:2089); the three supplied plans already merged into one master. Contract fixtures go to the AC roadmap (F11), AC-internal layering and graph work go to AC's own roadmaps. |
| D2 | What does Space own? | Zone `items/` (owner's notes, to-dos, filed text, agent-created entries; never auto-loaded) and zone `shared/` (what the owner releases to travel; only the owner writes). Not AC's project memory, graph, index or retrieval (F4, F5). |
| D3 | Storage | One Markdown file per entry with a header (`schema`, `id`, `kind: note\|todo`, `state`, `title`, `created`, `updated`, optional `project`, `due`, `links`, `handed`, `by`); unknown fields survive a write. Edits only when the hash of the content read still matches, under a per-entry lock; otherwise abort with a message. Basis: supplied measurement (8 writers: shared file lost ~1,700 of 2,000, file per entry lost 0; 5,000 entries listed in ~17 ms; Linux container, *unverified here*, repeated in 0.5). |
| D4 | Home | `~/.event4u/space/`, override `EVENT4U_SPACE_HOME`; beside AC's root (F7), never under `~/.agent-switch`. |
| D5 | Contract | `agent-space … --json` and `agent-space link status --json`; `agent-space mcp serve` after F9. No port. |
| D6 | Handoff to a repository | Owner action only (CLI or a Nexus click), never an MCP tool, so `agents/tmp/` stays the user's space (F6). Each handoff has an id and a receipt; a repeated command makes no second copy; the original stays in Space. |
| D7 | Travel | `~/.event4u/space/` is a Git repository; the owner sets the remote (own server over SSH); push and pull only on command. Conflicts are Git conflicts; one file per entry keeps them small. |
| D8 | Remote read | Read-only, with host, commit and evidence in every answer; a dedicated SSH key bound to a fixed command, no shell, no forwarding. |
| E1 | May Space be created as a further product (O5)? | [~] **Owner.** Proposal: yes, CLI first, as `apps/agent-space/`. |
| E2 | The platform says "No Agent Memory, in any form" (2026-11-24); the owner now says Space "kann dann das Gedächnis sein, was man mit AN oder auch AC nutzt" (chat.txt:2089). May AC read `shared/` as its weakest layer? | **Answered, owner 2026-12-02: yes** (option 1: "No Agent Memory" is lifted; Space may be the memory Nexus and AC use). The ban is read as the retired product; `shared/` holds only what the owner released one by one, and AC reads it as its weakest layer. |
| E3 | What may agents read from `items/`? | [~] **Owner.** Proposal: only what the owner handed to them. |
| E4 | Owner questions from repositories in "Needs you"? | [~] **Owner.** Proposal: yes, read-only. |
| E5 | Does the external `agent-ide-plugin` join the platform's contract checks with one layout fixture? | [~] **Owner.** *Unverified here* (repository not in this tree). |
| E6 | The name "Agent Space" | [~] **Owner.** Register check before the first public version, as for Nexus. |
| E7 | Private versus work items when Space travels | [~] **Owner.** Proposal: one Space per owner, a `scope: private\|work` header field, and `sync` refuses to push `private` entries to a remote not marked private. |

## Phase 0 — Decide and measure

No product code.

- [~] **0.1 E1–E7 answered by the owner.**
      verify: date and wording per row in the Decisions table.
- [ ] **0.2 Capture demand:** for 14 days count own notes and to-dos, and how
      many end up with no place (no repository, no tool).
      verify: four numbers in `agents/evidence/space-demand-<date>.md`; "no
      place" = 0 closes Phases 1–4.
- [ ] **0.3 Where sessions run:** for 14 days, sessions local, on the own
      server, in the cloud; per session away from the own machine, whether the
      profile, a knowledge card or a note was missing.
      verify: numbers in the same file; "missing" = 0 closes Phases 5–6.
- [ ] **0.4 Re-run the consumer search** of F4 and record whether any product
      besides AC imports AC's graph or memory modules.
      verify: the command and its hit count in the evidence file.
- [ ] **0.5 Repeat the storage measurement on macOS:** 8 parallel writers,
      5,000-entry list, plus two simultaneous edits of the same entry under D3.
      verify: 0 lost entries; exactly one edit wins, the other aborts with a
      message; list median recorded.
- [ ] **0.6 Spikes:** a stdio MCP server with one read and one write tool in
      each host client the owner uses, and `ssh <host> agent-config mcp-server`
      as a stdio server.
      verify: per host: tools visible, median first answer of 10, when the host
      asks before a read and before a write.
- [ ] **0.7 Patterns taken from outside, re-checked** (owner asked to learn
      from other repositories and the web, chat.txt:1147): Git-versioned
      context repositories as the transport (D7), Markdown as the canonical
      store with any index derived (D3), handoff id plus receipt and a
      content hash instead of wall-clock (D3, D6), SSH key bound to a fixed
      command (D8). The supplied plans name the sources; none was re-read here.
      verify: per pattern the source, version read and licence in the evidence
      file; no code is copied, and a borrow follows AC's provenance rules.

## Phase 1 — Space: format and CLI

Requires E1 = yes and 0.2 showing demand.

- [ ] **1.1 Contract file** `apps/agent-space/docs/contracts/space-items.md`
      with D3, both zones and fixtures.
      verify: every fixture is written back byte-identical, also with an
      unknown field.
- [ ] **1.2 CLI without runtime dependencies:** `add`, `list`, `show`, `edit`,
      `done`, `drop`, all with `--json`; edits per D3.
      verify: the writer test loses 0 entries; the 0.5 same-entry test runs in
      CI and goes red when the hash check is removed; a write to `shared/`
      without the owner flag is refused.
- [ ] **1.3 Register the product:** one entry in `scripts/products.mjs`
      (`kind: cli`, tag prefix `space-v`).
      verify: `check-boundaries`, `check-identity` and `test-isolated` pick it
      up; a planted import from `apps/agent-space` into `apps/agent-nexus`
      fails the boundary check.
- [ ] **1.4 No service, no port, no write outside the Space folder.**
      verify: a test with the network blocked passes every CLI command; a path
      with `..` or a symlink out of the folder is refused.

## Phase 2 — Handoff that keeps the original

- [ ] **2.1 `agent-space hand <id> --repo <path>`** writes a copy to
      `<repo>/agents/tmp/` with a handoff id and a receipt (D6); refuses a
      target that is not ignored or that is tracked.
      verify: the same command twice → one copy, one receipt; a target without
      an ignore entry → exit ≠ 0, no file.
- [ ] **2.2 Filters and the way back:** `list --unhanded`, `--handed-to`, and
      `list --json` reports whether the copy is still there, consumed
      (`tmp.old/`) or gone.
      verify: three fixtures, three states.

## Phase 3 — Nexus as the one surface

- [ ] **3.1 Page "Space"** as a ninth page id with tabs Notes | To-dos |
      Handed | Shared, built from the existing page parts; every visible text
      through `t()` in every language (F13).
      verify: component test; i18n lint green with no new `lint-pending`
      entry; design-canvas comparison with Library and Accounts.
- [ ] **3.2 Nexus stores none of it; absence shows an install card.** All data
      comes from `agent-space … --json`.
      verify: store schema unchanged (no new column); with no `agent-space` on
      PATH the page shows the card and nothing else fails.
- [ ] **3.3 Quick capture, "File in Space", "Give to session", "Give to
      repo":** a preview of the text before every handoff; "Give to session"
      fills the input field, the owner sends.
      verify: one CLI call per action; cancel makes none; Nexus sends nothing
      by itself.
- [~] **3.4 Owner questions in "Needs you"** (E4): Nexus reads `## Open` of
      `agents/owner-questions.md` in known repositories; a click opens the
      file at the question; Nexus answers nothing.
      verify: fixture repository with two open questions → two entries;
      without the file → none.

## Phase 4 — Agents note things for the owner

Requires E3 answered and 0.6 read.

- [ ] **4.1 `agent-space mcp serve`:** `space_add` into `items/` (marked
      non-read-only, `by: agent` plus session reference); reads only what was
      handed; no delete, no handoff, no access to `shared/`.
      verify: contract test; a write to `shared/` fails; a delete call does not
      exist in the catalog.
- [ ] **4.2 AC side:** a contract file and an absence rule in AC ("Space not
      installed → no tool, no error"), after F9's link pattern. Lands in the AC
      repository until AC's 6.2, here after.
      verify: AC's test suite runs green with and without `agent-space` on
      PATH.

## Phase 5 — Space travels

Requires 0.3 showing need.

- [ ] **5.1 `agent-space sync`** per D7 and E7.
      verify: without a remote nothing happens; a run without the command makes
      no network access (blocked-network test); two machines editing different
      entries → both changes present; the same line → a visible Git conflict,
      nothing silently overwritten; a `private` entry is not pushed to a
      non-private remote.
- [ ] **5.2 Release from AC:** an AC command copies a `public` knowledge card or
      a profile excerpt into `shared/` through AC's existing redaction. AC-side
      decision and roadmap, handed to AC.
      verify: a card above `public` is refused; AC's test "nothing in the
      user-global layer leaves the machine" stays green for register, index
      and lineage (F7).
- [ ] **5.3 AC reads `shared/`** as its weakest layer with origin "Space"
      (E2 answered yes, 2026-12-02).
      verify: a three-layer test with one field in all; without Space no
      behaviour change.
- [ ] **5.4 Sync state in Nexus:** current, ahead, behind; the Shared tab.
      verify: component test with the three states.

## Phase 6 — Read-only remote path over SSH

Requires 0.6 showing the SSH spike works and 0.3 showing need.

- [ ] **6.1 Host list in Nexus** beside `remote.json`: names from the user's
      SSH config, never addresses or keys; a guide for the restricted key (D8).
      verify: an entry with an address or key is refused; with the restricted
      key no other command starts (test against a local `sshd` in CI, or a
      documented manual run).
- [ ] **6.2 Query, origin, display:** `agent-nexus knowledge ask <host> …`
      runs the fixed command; every answer carries host, commit and evidence;
      nothing is stored in Nexus.
      verify: an answer without origin fields is rejected; host offline → a
      clear "unreachable" state, the local session goes on.

## Acceptance criteria

- Nexus is the only GUI for Space; no further window or app exists
  (chat.txt:2089).
- Combinations, each tested in CI with isolated homes: Space alone; Space +
  Nexus; Space + AC; all three; Nexus and AC without Space unchanged
  ("Mit jedem einzeln oder mit beidem zusammen", chat.txt:2089).
- Knowledge the owner released is available on the own server, both by sync
  (5.1) and by read-only query (6.2), and stays usable locally offline
  (chat.txt:1149).
- Nexus remains the command centre and stores no Space text (chat.txt:7;
  `NX:src/store/store.ts:14-16`).
- Every Nexus text of Phases 3–6 is in every language (F13).
- No listener, no automatic loading of `items/`, no agent write to `shared/`
  or to a repository's `agents/tmp/`.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Graph, index or retrieval into Space | a second consumer with a merged import (0.4) **and** a graph benchmark run that puts the graph arm ahead (AC) |
| Context packs, context resolver, context inspector in Nexus | Phase 6 runs and a measured bottleneck |
| Space window of its own | a named user without Nexus |
| Search index in Space | list median above 200 ms on the owner's machine |
| Block editor, SQLite, CRDT, team Space | a requirement the file format demonstrably cannot carry; AC stub `road-to-team-context` conditions |
| 16-reader load test of the remote path | Phase 6 in use and 0.3 shows several remote sessions at once |
| IDE plugin contract fixture | E5 = yes |

## Kill register

| Killed | Reason |
|---|---|
| Space as knowledge infrastructure with 14 modules and install profiles (ChatGPT, chat.txt:2623ff.) | no second consumer (F4); doubles AC's machinery, since "each alone" forces a fallback in AC |
| Extracting AC's graph or memory into Space or `packages/` | F4, F5 |
| `portable/` in AC's user root and a change to ADR-299 | replaced by `shared/` in Space (D2) |
| Notes in the Nexus store | `NX:src/store/store.ts:14-16` |
| "agent-config into the monorepo" as a phase here | done by `road-to-agent-config-in-the-platform.md` (F1) |
| Platform foundation first (plugin system, SDK, event bus, identity) | no consumer before the first slice |

## Handovers

| To | What |
|---|---|
| `road-to-one-platform-repo.md` | O5 row and "Not in this roadmap" point to E1 here; E2's answer rewrites the "No Agent Memory" line |
| `road-to-agent-config-in-the-platform.md` | pin council `responses/` and `live/` (F11) |
| AC roadmaps (AC repository until 6.2) | 4.2, 5.2, 5.3; the `_lib` import ratchet and characterisation tests; the graph benchmark gate (`road-to-honest-graph-freshness`) |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| "Memory" grows into a machine through the back door | AC's memory duplicated in Space | Deferred triggers; kill register |
| Private notes travel unintended | leak | D7 on command only, remote set by the user, blocked-network test, E7 |
| A poisoned shared card steers agents | lasting misdirection | only the owner writes `shared/`; AC redaction; origin "Space" visible |
| A third product for one maintainer | everything slows down | CLI and npm only; Phases 1–6 hang on measured demand (0.2, 0.3) |
| Git conflicts put the owner off syncing | sync avoided | one file per entry; 5.1 tests the conflict case |
| The restricted SSH key is mistaken for a sandbox | an agent runs more than intended | `NX:src/remote.ts:9-11` says it is not one; fixed command, own identity, 6.1 test |
| AC-side steps edited from here before AC's 6.2 | overwritten by the next catch-up | Non-goals; 4.2/5.2 land in the AC repository until 6.2 |
