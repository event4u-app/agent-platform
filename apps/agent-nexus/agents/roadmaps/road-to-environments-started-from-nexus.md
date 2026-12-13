---
complexity: structural
status: open
tree_pin: ca7462b08
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: depends-on
    note: "The product this file drives. Entry condition: its Phase 2 green (one environment from start to gone through the CLI). Its Phase 11 moves this file's components into a shared package."
  - slug: road-to-a-tree-of-its-own-and-one-step-to-ship
    relation: depends-on
    note: "A tree with an environment stays through that roadmap's one removal rule (its step 4.6); nothing here removes a tree."
  - slug: road-to-a-spawn-the-machine-can-carry
    relation: consumes
    note: "An environment start goes through `admit` (its Phase 3)."
  - slug: road-to-projects-that-know-their-repositories
    relation: consumes
    note: "The project of a folder and the trees of a tree set are what Nexus passes on as `--tree` arguments."
---

# Road to environments started from Nexus

> **Source:** `agents/tmp.old/inbox-2026-12-i/` — owner turn 3 of 2026-12-11: "Ähnlich wie bei
> Nexus und switch sollte es aber auch in Nexus integriert sein, so dass man von dort einfach
> instanzen/environments starten, beenden und verwalten kann. Und man sollte angeben können wie
> lange ein environment besteht, wenn man es startet. oder eben wenn man es editiert. gerne auch
> mit einem globalen default wert." <!-- md-language-check: ignore -->
> This file is the Nexus half of
> [`road-to-an-environment-every-tree-can-start`](../../../../agents/roadmaps/road-to-an-environment-every-tree-can-start.md)
> (its former Phase 4 and step 5.3), split off because its owner is Nexus.
>
> `NX:` = `apps/agent-nexus/`, `AE:` = `apps/agent-environment/` (Phase 1 on main since #136), `PL:` =
> repo root. Tree facts verified at `ca7462b08`.

## Goal

With both products installed, a person starts, switches, extends, shares, stops and removes an
environment from the Nexus window and tray, sets its lifetime when starting it and while it
runs, and edits the global default in Nexus's settings. Nexus stores nothing about
environments; every action is one `agent-environment … --json` call. With the product absent,
Nexus shows an install hint and nothing else changes.

## Constraints

- **Start, end and manage from Nexus** (owner) — AC-N1.
- **Lifetime at start and when editing, with a global default** (owner) — AC-N2.
- Nexus stores nothing about environments; the CLI is the only engine (product D3).
- Opening more (share, `never`, removal of data) is a person's act (`NX:src/remote.ts:24`).
- Every surface in AGENTS.md § Every surface is walked (Phase 6).

## What the tree says (verified at ca7462b08)

- **N1** The bridge shape: `NX:src/space.ts:1-11` — no shell, argument array, `--name=value`, 10 s,
  output cap, neutral working folder, contract number; `NX:gui/src/space-bridge.ts` on the window
  side.
- **N2** Nexus already drives a second product with its own window (`NX:src/other-product.ts`).
- **N3** Tree sets name the trees per repository (`NX:src/tree-set.ts:1-10`).
- **N4** One removal rule for trees (`NX:src/worktrees.ts`, `treeStays`, tree roadmap 4.3).
- **N5** `admit(tier)` exists (`NX:src/capacity/index.ts:92`).
- **N6** What the window may run is listed in `NX:gui/src-tauri/cli-allowlist.json` with a cases
  file.

## Phase 1 — The bridge (entry: product Phase 2 green — on main since #138)

- [x] **1.1 `NX:src/environment.ts`** in the shape of `NX:src/space.ts`: absent, unavailable, json;
      the contract number; the install hint when absent. Long operations: the operation id comes
      back at once; progress is read with `status --json`, never by holding one call open past
      its timeout. verify: tests for absent, wrong contract, timeout, a progress sequence.
      done (2026-12-12): `NX:src/environment.ts` — `callEnvironment` (absent / unavailable: timeout, failed, not-json, contract / json with the exit), `environmentStatus` (`--version --json`), `findEnvironment` (npm's Windows shim run with node, never cmd.exe), 10 s for a read, 180 s for an act (the product gives its engine calls 120 s); `up`/`start` always `--detach`, the `accepted` line read from the first line; `watchOperation` reads `status <env> --json` per reading until the state is no longer `starting`. Pinned by `NX:tests/environment-bridge.test.ts` 17/17 (seen red: module missing).
- [x] **1.2 `agent-nexus environment …`** passes through, and adds what only Nexus knows: the
      project of a folder and the trees of a tree set as `--tree` arguments. verify:
      `tests/cli-snapshot.test.ts` pins the `--json` shape.
      done (2026-12-12): `NX:src/commands/environment.ts` passes every product command but `mcp`, `init`, `project`, `setup`, `caches` through; what only Nexus knows: `--dir` / `--project <id|name>` (a Nexus project's main folder) choose the folder the product resolves the manifest and the tree from, `status --project` keeps only the environments with a part in the project's folders, `--tree <name>` is a tree set (the product's own name rule), `--tree <repo>=<dir>` and `--manifest` made absolute; `--wait` follows a start through `status` (exit 0 only on `ready`, as the product's `up`; another operation taking over ends it); own exits 2 (usage) and 6 (absent or not answering; the product owns 0–5). Pinned by `NX:tests/environment-cli.test.ts` 16/16 (seen red: no `environment` command) and `NX:tests/cli-snapshot.test.ts` (`environment-status--json`, `usage-error-environment`, the help line).
- [x] **1.3 What the app may run**: `agent-environment` and its subcommands in
      `cli-allowlist.json` and its cases file; `share`, `lifetime … never` and `remove --data`
      only from a person's click.
      done (2026-12-12): 20 `env-*` shapes in `NX:gui/src-tauri/cli-allowlist.json` (main; stop, extend, url, unshare, status and version also the tray), 105 cases (seen red in vitest and `cargo test` before the shapes). `share`, `remove --data` and a lifetime of `never` are not on the window's list (cases pin them refused): they come with 2.3 behind a native confirmation like `crowd_confirm.rs`, and the product decides person vs agent again on every call. Tree names follow the product's rule (no slash), `--dir` only an absolute path (UNC included). The window's call functions are in `NX:gui/src/ipc.ts` (`environment*`), unused until Phase 2.

## Phase 2 — The window

The card, start dialog, overview and settings page come from `packages/environment-ui` (product D15): Nexus consumes them and passes their callbacks to the bridge; it does not draw them.

- [x] **2.1 Environment card** on the project, on the tree and in the session header: state per
      part, address (open, copy), time left, switches, logs.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      partly in (2026-12-12): packages' `EnvironmentCard` on the project page (tab Environment, `envsInFolders` over the members and their `<main>.worktrees/` siblings; the install hint when the product is absent), on a tree row (`envForDir`, a button that unfolds the card) and in the session's status bar (`envForPlace`, a chip that opens the card and closes when the session points at another environment): address open and copy, time left, stop, start, extend, park. One reading for the whole window (`NX:gui/src/v3/adapter/environments.tsx`, `status --json` every 30 s, 5 min while absent; an older answer never overwrites a newer one; one action per environment at a time). Pinned by `NX:gui/src/v3/environment-cards.test.tsx` 12, `NX:gui/src/environment-bridge.test.ts` 19, `NX:gui/src/v3/adapter/environments.test.tsx` 11.
      done (2026-12-12): the state per part, the switches and the logs. Each card that shows (`WiredCard` in `NX:gui/src/v3/environment-cards.tsx`, also the Environments page's selected card) reads `status <id> --services --json` once when it appears, again after an action of that environment and when the shared reading shows a new state — never in the 30 s reading — and lays its `services` and `switchValues` over the shared record (an older answer never overwrites a newer one; a card that is gone takes none; an older product falls back to the parts from the trees and the values inferred from each switch's state). Agent Environment prints `switchValues{name: values[]}` with `--services` (`AE:src/environment.ts` `statusOf`, contract § State record). packages' `EnvironmentCard` takes `onSwitch`, `onLogs`, `logs`, `onCloseLogs`, each offered only with its handler (Agent Environment's own window passes none and is unchanged); a switch is set with `environmentSwitch` and read again, a refusal is the window's notice; logs read the newest 200 lines of the environment or of one part. Allowlist: `--services` on `env-status-one`, an optional service (class `ENV_SERVICE`) on `env-logs`, 8 more cases (vitest + `cargo test`). Pinned by packages' `components.test.tsx` (5 new, seen red), `NX:gui/src/v3/environment-cards.test.tsx` (8 new, seen red; the re-read on a new state red before its fix), `environments.test.tsx`, `cli-allowlist.test.ts`, `older-cli.test.ts`.
- [x] **2.2 Start dialog**: the lifetime picker preset from the resolved default (global →
      project), the switches with gps off, the weight estimate from the product's reading page.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here. The weight estimate reads the reading page (`PL:docs/evidence/environment-baseline-reading.md`, product 0.8).
      done (2026-12-12): packages' `StartDialog` behind "Start an environment" on the project's Environment tab (`--project`) and on a tree row without an environment (`NX:gui/src/v3/adapter/environment-start.tsx`): `plan --json` gives the default lifetime (`clocks.lifetime`, global → project) and the on/off switches as the manifest sets them; a start sends `up … --for <v>` and only the switches the person changed (`--switch=<name>=<value>`, a new `rest` run on `env-up-*` in `cli-allowlist.json`). A tree outside `.worktrees/` is started from the main checkout with `--tree <name>` and, when the plan does not reach the tree's folder, `--tree <repo>=<dir>` (class `ENV_TREE_DIR`); the dialog is titled with the plan's id. Weight: since 2.4 from the plan's own `weight` (Agent Environment's `AE:src/weight.ts`, the one source of the numbers; an older product: no weight shown); before that `NX:gui/src/environment-weight.ts`, 317 MiB (≈ 0.31 GiB, built assets without the queue worker) plus 803 MiB per dev server in `watch`; the page names no general weight for other switched parts, so a switched queue worker is not counted. `never` is not offered: it comes with 2.3. Pinned by `NX:gui/src/v3/adapter/environment-start.test.tsx`, `environment-weight.test.ts`, `environment-cards.test.tsx`, `cli-allowlist.test.ts` and the allowlist cases (vitest + `cargo test`).
- [x] **2.3 Edit while running**: extend by one step, set an end time, keep indefinitely (a
      person only), stop now, the retention after stop. Share: for a `real` environment the
      confirmation names the data class, plain HTTP and the 30 min deadline (product OQ-3).
      history (rescreen 2026-12-12, after #138; true then, no longer: the product side, every-tree 8.7, and this window part have both landed since, see the done line below): extend, end time, retention and stop exist (`lifetime --extend/--for/--keep`, `stop`). Share of a `real` environment does not: agent-environment asks for the typed id on a terminal only and refuses anything else (`AE:docs/contracts/environment.md` § Sharing), so a window confirmation needs the product to accept one first.
      decided (panel, 2026-12-12; Opus + Codex, each alone, neutral prompt, options verbatim): A by 2 of 2 — "The product accepts a native-window confirmation with a one-time proof the webview cannot forge (as crowd 2.4); the terminal path stays." Both seats classify it as an equivalent swap above the OQ-3 floor, not a lower one: OQ-3 fixes a person (never an agent) and a confirmation per share, the product's 8.2 and T2 what it names (data class, plain HTTP, deadline), the 30 min clock and access protection; none of them the surface; the terminal is the product contract's mechanism. Both name the residual: a same-user process outside every agent's tree can forge a proof, as it can type the id on a pty today. Confidence medium on both seats; Opus notes the owner may have meant the terminal — carried as an owner note, not a block. Record: `agents/runtime/council/panel-real-share-window/` (local). The product side is `road-to-an-environment-every-tree-can-start` 8.7.
      plan (product step 8.7 is done, `PL:agents/roadmaps/road-to-an-environment-every-tree-can-start.md`; built as the done line below says), the window's part:
      - a Rust command of its own in the style of `NX:gui/src-tauri/src/crowd_confirm.rs`, not a shape on the generic allowlist path (that one builds every call with `env: None` and cannot carry the token): the webview sends only the environment id, the operation (share or lengthen) and the language; the core reads the facts from the product's share preview (id, data class `real`, resolved address and interface, absolute deadline) and shows them in a native dialog: plain HTTP — whoever sees the traffic sees the credential and the pages —, the deadline, the address; the window offers at most 30 min for `real` (a window rule; the terminal's `--for` stays the product's); Escape, close or a dialog that cannot show refuses and nothing is run;
      - the deliberate act: only clicking the button labelled with the act counts (as crowd's `is_yes`), never the default; a typed id would need a native text field the dialog plugin does not have — if one is added later, it replaces the button;
      - only then: a one-time proof (operation, id, class, address, absolute deadline and the token's sha-256; 0600, 60 s, symlinked folder refused, removed when the call returns) and `share` / `lifetime --share-for` with the token in one environment variable, never in the webview; a lengthening keeps the share's credential;
      - Windows: the product counts an unreadable process table as an agent, so the window refuses a `real` share there with the terminal command to type, and a test pins that branch;
      - the tray (AC-N1 names sharing from the tray): its share entry calls the same native command; there is no second path;
      - the generic allowlist keeps refusing `share` of a `real` environment and the proof flag in any form (cases for both); if the command goes through the Switch/Nexus bridge, the bridge learns the flag in the same change; the dialog's words in English and German;
      - tests: the dialog's facts come from the CLI, not the page; a line break or invisible character in a fact cannot add a dialog line; only the act's button confirms on every platform and language; the proof never holds the token.
      Extend by one step, end time, keep indefinitely (a person only), stop now and the retention after stop are not blocked by this and stay with this step.
      done (2026-12-12): packages' `RunningEditor` under each card and on the Environments page: extend by one step, end time (`lifetime --for <ISO>`), keep indefinitely, stop now, retention after stop (`--keep`), share for 15/30 min, share for 15/30 more minutes from now, stop sharing; the credential of a new share shown once (window state only, gone on dismiss or unshare). Share, lengthening and keep-indefinitely go through native commands of their own (`NX:gui/src-tauri/src/env_share_confirm.rs`, `environment_share` for main and tray, `environment_keep_forever` main only): the core reads the product's preview, shows its facts in a native dialog (data class, plain HTTP, address, link, deadline; facts sanitised), only the act's own button confirms, then writes the proof (token only in the child's `AGENT_ENVIRONMENT_SHARE_CONFIRM`, removed when the call returns, scrubbed from outputs) and runs the act with the preview's absolute facts; at most 30 min, never every interface, a lengthening that does not lengthen refused; Windows refuses (the product cannot tell a person from an agent there). The tray's Share entry calls the same command. The generic allowlist keeps refusing `share`, `--preview`, `--from-window` and `--for never` (cases); the Nexus bridge passes `--preview`/`--from-window` through (preview on the read timeout). en + de. Pinned by `cargo test` env_share 20, `NX:gui/src/env-share-confirm-strings.test.ts`, `capabilities.test.ts`, `cli-allowlist.test.ts` + cases, `ipc-environment-share.test.ts`, `v3/environment-editor.test.tsx`, `v3/tray-environments.test.tsx`, `v3/environments.test.tsx`, packages' `RunningEditor.test.tsx`, `NX:tests/environment-bridge.test.ts`, `environment-cli.test.ts`, `cli-snapshot.test.ts` (each seen red). Docs: `NX:starlight/…/guides/environments.mdx` § Edit while it runs, `reference/cli.mdx`.
- [x] **2.4 Overview** of all environments of the machine with time left, weight and who shares
      what.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      partly in (2026-12-12): the Environments page (`NX:gui/src/v3/environments.tsx`, packages' `Overview` and the selected environment's card), its stripe item only once the product answered (absent or too old: nothing else in the window changes; a later failed reading shows the page's message instead of taking the tab away), who shares from the record's `share.by`; `older-cli.ts` row `environment status`. Pinned by `NX:gui/src/v3/environments.test.tsx` 10, `NX:gui/src/older-cli.test.ts`.
      done (2026-12-12): the weight. Agent Environment prints `weight: {memoryMiB}` on every record of `status --json` while it is starting/ready/degraded (`null` otherwise) and `plan.weight` (`AE:src/weight.ts`: 317 MiB for one environment with built assets and without the queue worker, plus 803 MiB per dev server in `watch`, from `PL:docs/evidence/environment-baseline-reading.md` § 0.4; `AE:tests/weight.test.ts` ties them to the page). That is the one source: Nexus's copy (`environment-weight.ts`) is gone, its start dialog reads `plan.weight`. The overview shows each row's weight and the sum, "unknown" from an older product (`older-cli.ts` rows for `weight`, `services`, `switchValues`, `plan.weight`). Additive, contract 1 (`AE:docs/contracts/environment.md` § State record, § `--json` shapes). Pinned by `AE:tests/weight.test.ts` 5 (seen red: module missing), `NX:gui/src/v3/environments.test.tsx`, `v3/adapter/environment-start.test.tsx` (seen red), `older-cli.test.ts`.
- [x] **2.5 Settings page** for the global defaults of the three clocks and the warning lead;
      writes through `agent-environment settings`; a changed default never touches a running
      environment, and the page says so.
      ready (rescreen 2026-12-12, after #138): `agent-environment settings` exists (`AE:docs/contracts/environment.md` § Settings).
      done (2026-12-12): Settings › Environments (`NX:gui/src/v3/environment-settings.tsx`) shows packages' `SettingsPage` over `settings --json` and writes each changed key with `settings set clock.<key> <d>`, stopping at the first refusal; the install hint while the product is absent. The page says the three clocks count from the next start and that a changed warning lead applies at once (the product reads it on every `status`). It validates only the fields the person changed, so a `never` set in a terminal no longer blocks Save, and a duration with a leading zero is refused before the allowlist does. Also there: the switch for **warning notices** (`agent-nexus environment-notices on|off|status`, state `environmentNotices`): off, the window shows no warning notice and stops naming itself as a surface, so the product's own desktop notice reaches the person (it keeps showing them for the product's 3 minutes after it last named itself). Default ON: a panel (Opus on another profile + Codex, neutral prompt) chose "ships on, because a warning about a clock the person set must not be silent", both saying off lowers a safety floor — the owner decides whether it may ship off. Pinned by `NX:gui/src/v3/environment-settings.test.tsx`, `NX:gui/src/v3/adapter/environments.test.tsx`, packages' `components.test.tsx` and `lifetime.test.ts`, `NX:tests/profiles.test.ts` (seen red with the reader neutralised), `NX:tests/cli-snapshot.test.ts`, `NX:gui/src/older-cli.test.ts`.
- [x] **2.6 Warnings** from `status --json` shown as Nexus notices, with the one-step extend.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): each warning of `status --json` becomes one notice (toast) per environment, clock and deadline, in the window's language; a lifetime warning carries Extend (`lifetime --extend 1h`, the step of the product's own window), guarded so the toast and the card never extend twice at once. The window names itself as a surface (`--surface nexus`) only while it is shown, and a hidden window keeps a warning for when it is shown, so the product's own desktop notice reaches a person whose window is hidden. Pinned by `NX:gui/src/v3/adapter/environments.test.tsx` 11 (seen red: module missing; the hidden-window and double-extend cases red before their fix).
- [x] **2.7 Languages**: every new key in English and German; no inline text (`gui/src/i18n/lint.test.ts`).
      partly in (2026-12-12): the keys of 2.1, 2.2, 2.4, 2.5 and 2.6 are in English and German (`gui/src/i18n/lint.test.ts` and packages' `i18n/lint.test.ts` green, `lint-pending.ts` empty; 2.1's six card keys are packages' `env.card.*`); closes with the keys of 2.3.
      2.3's keys in (2026-12-12): `env.edit.*`, `env.credential.*` (package), `v3tray.env.share`/`unshare`, the native dialog's `env-share-confirm.strings.json`, en + de; closes with the keys of 2.1's and 2.4's open parts.
      done (2026-12-12): with #168 (2.1, 2.4) and this change (2.3) every key of 2.1–2.6 is in English and German; `gui/src/i18n/lint.test.ts` and packages' `i18n/lint.test.ts` green, `lint-pending.ts` empty.

## Phase 3 — Tray and pet

- [x] **3.1 Tray**: running environments, copy address, extend, stop.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): `NX:gui/src/v3/tray-environments.tsx` — the v3 tray lists each running environment above its footer (name, address, time left, the warning colour while its lifetime warns) with Copy address, Extend (`lifetime --extend 1h`, the window's step) and Stop; nothing while none runs or the product is absent. The tray is its own webview and cannot share the window's reading, and Nexus stores nothing, so it reads `status --json` once each time it is shown (the popover's focus tick) and after each extend or stop — no timer, so no second poller. It never names itself a surface (`--surface nexus-tray`): the popover is open for seconds and a surface counts as open for 3 min, which would hold back the product's desktop warning (Codex review). An older answer never overwrites a newer one; one action per environment at a time, the row busy until the reading after it; Extend off for an environment kept without an end; a failed action or copy said in the section; the list scrolls above the footer. The 2.11 tray is unchanged. No allowlist or Rust change: the tray's shapes came with 1.3. Pinned by `NX:gui/src/v3/tray-environments.test.tsx` 16 (seen red: module missing; the stale-answer and once-at-a-time cases red with their guard removed) and `NX:gui/src/v3/adapter/tray-calls.test.ts` (the tray's calls inside its allowlist). Docs: `NX:starlight/…/guides/environments.mdx` § In the tray, `guides/desktop-app.mdx`.
- [x] **3.2 Pet**: nothing, unless a held start should show there (decide with 4.2).
      done (2026-12-12): nothing — a technical call, decided with 4.2. A held environment start never lasts: Agent Environment refuses an agent's held start at once (exit 3, `needs: "capacity"`, `AE:src/commands/up.ts:34`) and a person's start never waits (`AE:docs/contracts/environment.md` § Capacity before a start), so there is no waiting start for the pet to show, unlike a swarm's `waiting` members. The reason is shown where the start was asked for: the start dialog, the card and the CLI (4.2). No pet change.

## Phase 4 — The service

- [x] **4.1 The Nexus service calls `sweep`** on its interval when the product is installed.
      ready (rescreen 2026-12-12, after #138): `agent-environment sweep` exists (`AE:docs/contracts/environment.md` § `sweep`), and the product's own supervisor already runs it every 60 s while an environment runs; this step decides whether Nexus's call adds anything.
      done (2026-12-12): it adds something, so it is built behind a setting that ships off (a technical call). Evidence: the supervisor runs only while an environment is `starting`/`ready`/`degraded` and nothing starts it at login (`AE:docs/contracts/environment.md` § The supervisor); every other command sweeps only when it runs (`AE:src/cli.ts` `sweepDue`), and the window's 30 s `status --json` only while the desktop app runs. So with the Nexus service running without the app (`agent-nexus service install`, a headless machine) and no environment running, a stopped environment outlives its retention and clocks that ran out across a restart wait for the next command. `agent-nexus environment autosweep on|off|status [--json]` (state.json `environmentAutosweep`, absent = off; `off` is the way out): the service (`NX:src/environment-autosweep.ts`, started beside the capacity tick in `NX:src/daemon.ts`) runs `environment sweep --json` in a child process (never blocking the daemon loop) 60 s after it starts and then 5 min after each sweep ended; the bridge gives `sweep` 30 min (`SWEEP_TIMEOUT_MS`; one `compose down` may take 600 s), the child a minute more; absent or not answering is logged once per change, each action with its environment id. Window: Settings › Environments "Sweep from the Agent Nexus service" (en+de), `env-autosweep-*` in `cli-allowlist.json` (main only) and its cases, `older-cli.ts` row. Review (Codex) found a race in the product's own sweep that this makes more likely — a clock extended between sweep's listing and its lock was still enforced, deleting data — fixed in `AE:src/sweep.ts`/`environment.ts` (the decision is checked again on the record read under the lock; `reconcile`'s degraded write never waits on a held lock, since every `status` runs it). Pinned by `NX:tests/environment-autosweep.test.ts` 11, `NX:tests/environment-cli.test.ts`, `NX:tests/environment-bridge.test.ts`, `NX:tests/cli-snapshot.test.ts`, `NX:gui/src/v3/environment-settings.test.tsx`, `ipc-v3.test.ts`, `older-cli.test.ts`, `cli-allowlist.test.ts` + cases (`cargo test`), `AE:tests/sweep-race.test.ts` 7 (each seen red; guards neutralised → red again). Docs: `NX:starlight/…/guides/environments.mdx` § From the Agent Nexus service, `reference/cli.mdx`.
- [x] **4.2 Capacity**: an environment start goes through `admit`; a held start shows the reason;
      a person's start never waits.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): the start goes through the machine verdict that the Nexus service writes with the capacity module (`NX:src/daemon.ts` capacity tick, `NX:src/capacity/`): Agent Environment reads it before every `up`/`start` (`AE:docs/contracts/environment.md` § Capacity before a start, `PL:docs/contracts/machine-capacity.md` § Readers outside Nexus — the split agreed in spawn roadmap 1.5) and adds its engine's own reading. Nexus does not call `admit` a second time (a technical call): it would judge twice on two readings that can disagree, and its reservation is in-memory and would die with the CLI process. An agent's held start is refused at once (exit 3, `needs: "capacity"`); a person's start never waits. The reason shows where the start was asked for: the CLI passes the refusal through whole and prints the would-hold note for a person's start; the start dialog keeps itself open with "Started. It would have waited: …" and a refused start reads "Not started: …"; the card's start says the same as a notice — translated from the reading (memory, busy, engine, otherwise a general sentence), never the product's English. Pinned by `NX:tests/environment-cli.test.ts` (refusal passes through, exit 3; seen red with the pass-through broken), `NX:gui/src/environment-capacity.test.ts`, `v3/adapter/environment-start.test.tsx`, `v3/adapter/environments.test.tsx` (seen red first).
- [x] **4.3 A tree with an environment** is kept by the tree roadmap's rule (its 4.6); the
      window's remove action shows why and offers to stop or remove the environment first.
      done (2026-12-12): the rule is the tree roadmap's 4.6 (`NX:src/worktrees.ts` `environmentKeeps`, done in the same change). On the Nexus side: `worktrees --json` names per tree the environment that keeps it (`environment: {reason, environments}`), `worktrees remove --json` adds `environments` to its refusal. The Worktrees page reads such a tree as "Stays · an environment uses it · <id> (<state>)" and keeps **Remove** (even where agent-config says no), whose click reads the trees again and, while an environment still keeps the tree, removes nothing: it offers to stop each running environment (`environment stop <id>`, a toast per outcome), then to copy `agent-environment remove <id> --data` for the terminal — removing the data stays a person's act there (`remove --data` is not on the window's allowlist, 1.3); a removal refused for an environment the list did not know yet takes the same path; no answer from Agent Environment says so and stops nothing. Every text in en and de (`worktrees.env.*`). Pinned by `NX:gui/src/v3/worktrees.test.tsx` (12 cases: list read again before acting, no answer reloads, running, declined stop, failed stop, stopped, two environments, refused removal, no answer, no environment as before, German; 8 seen red first) and the CLI tests named at the tree roadmap's 4.6.

## Phase 5 — Sessions and agents

- [x] **5.1 The session's environment in its own environment variables** when Nexus starts a
      session in a tree that has one (address, state command), never its secrets. A session
      start never starts an environment on its own (product OQ-11, owner 2026-12-11): it is
      started on request — the card's button, the CLI, or the agent through MCP.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): `NX:src/environment-session.ts` — with `agent-nexus environment session on` (state.json `environmentSession`, ships off; `off` is its way out) a session Nexus starts gets `AGENT_NEXUS_ENVIRONMENT` (id), `AGENT_NEXUS_ENVIRONMENT_URL` (loopback `http://` only, no credentials or query; a share or bind address never) and `AGENT_NEXUS_ENVIRONMENT_STATUS` (`agent-environment status <id> --json --read-only`, so following it changes nothing), from one `status --json --read-only` (5 s; past it the session starts without) matched by real path to the part holding the session's folder (nearest part, a running one first; Windows without case). Off, or no environment there, the three are removed, so a session never inherits another's: every start path — `launch()` (terminal start, takeover), headless turns, every tmux-host start and restart (`TmuxHost.withSessionEnvironment`: `run --tmux`, `host start`, respawn, takeover, chat to terminal; `-e NAME=` empty, and never carried in the outer shell's env file), the Claude, Codex and ACP chat bridges. A state outside the product's six is `unknown`, an address with a path is dropped, an answer without its `environments` array is unavailable. Nothing starts an environment. Pinned by `NX:tests/environment-session.test.ts` 12 (seen red: module missing), `NX:tests/launch.test.ts` (seen red with the keys taken out of `NOT_CARRIED`), `NX:tests/environment-cli.test.ts` (`environment session`, seen red), `NX:tests/cli-snapshot.test.ts` (help). Docs: `NX:starlight/…/guides/environments.mdx` § In a session's variables, `reference/cli.mdx`.
      done (2026-12-12, window): the Session variables switch in Settings › Environments (`NX:gui/src/v3/environment-settings.tsx` `EnvironmentSessionRow`, en+de) reads and writes `environment session status|on|off --json` (allowlist `env-session`, main window only; tray refused); an older CLI leaves it disabled and off (`NX:gui/src/older-cli.ts`).
- [x] **5.2 Nexus MCP** names the session's environment; starting one stays the product's own
      MCP server.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): `environment_get {session?}` (`NX:src/link/environment-get.ts`): tier 0, read-only, group `sessions`, behind the catalog only (`nexus_read`), so no main list grows; the id, state, loopback address and status command of the environment holding the session's folder, `installed:false` without the product, an error naming only the reason when it does not answer. A session unknown, without a folder or outside `--scope` answers `no session <ref>` and nothing is read. Its `start` sentence points at `agent-environment mcp serve`; Nexus serves no acting environment tool at any tier or group. Pinned by `NX:tests/mcp-environment.test.ts` 12 (9 seen red), `tests/contract/mcp-conformance.test.mjs`, `NX:tests/mcp-standing-cost.test.ts` (bytes unchanged). Docs: `PL:docs/contracts/mcp.md` § Catalog and proposals and § Tool register, `NX:starlight/…/guides/environments.mdx` § Agents and MCP.
- [x] **5.3 `remote rpc`**: read-only status; opening stays a person's act on the machine itself.
      ready (rescreen 2026-12-12, after #138): the product's Phases 1–9 and 11 are on main and the bridge (1.1) is here.
      done (2026-12-12): `remote rpc` method `environment.status` (`NX:src/remote.ts`), door scope `view` and the owner's own login, no params; one `status --json --read-only`. A door without `titles` gets numbers only (`{installed, total, states}`); with titles or the own login `{id, state, url (loopback only), lifetimeDeadline}` — never a share address, secret name, bind address or folder. No method starts, stops, extends, shares or removes one (`not_implemented`). Pinned by `NX:tests/remote-doors.test.ts` threat row (g) and the (b) caller tests (seen red), `NX:tests/remote.test.ts`. Docs: `NX:docs/contracts/remote.md` (method table, threat model (g)), `NX:starlight/…/guides/remote-access.mdx`, `remote-doors.mdx`, `reference/cli.mdx`.

## Phase 6 — Every other surface

- [x] **6.1** Platforms: macOS, Linux, Windows rows (paths through `fileURLToPath`, no `"` in
      file names).
      done (2026-12-13): read the Phase 1–5 files for path handling. No `URL.pathname` in any of them (the one `pathname` is a URL's own, `NX:src/environment-session.ts:76`); real paths through `fs.realpathSync.native` (`NX:src/environment-session.ts:101`) and `canonical()` (`NX:src/commands/environment.ts:211,246`); Windows paths with `path.win32` (`NX:src/environment.ts:94-97`, `NX:src/environment-session.ts:109`) and compared without case (`pathKey`); the product's output split on `\r?\n` (`NX:src/environment.ts:191`). No file name can hold `"`: the one file written, the share proof `<id>.json` (`NX:gui/src-tauri/src/env_share_confirm.rs:407`), takes an id of the allowlist's `ENV_ID` class (`[A-Za-z0-9._-]`). One gap found and fixed: the start dialog's path key lowercased a Windows drive path but not a network share (`\\server\share`), so a share whose case the product printed differently planned as "tree unresolved" (`NX:gui/src/v3/adapter/environment-start.tsx`); the same construct in the Worktrees view's project grouping fixed with it (`NX:gui/src/v3/worktrees.tsx`; sibling search `/^[a-z]:/i.test(` over `NX:src`, `NX:gui/src`, `packages`: 3 sites, these 2 plus `NX:src/agent-seat.ts:331`, which is right because a share path holds `\`). Pinned by `environment-start.test.tsx` "on Windows the main checkout on a drive / a network share is found whatever the case and slashes" and `worktrees.test.tsx` "a repository on a Windows network share matches its member path without case" (both seen red on the share row). Windows rows that run this code: `nexus / windows-latest · node 22.17` and `· node 24` (the node suite with `tests/environment-bridge.test.ts`, `environment-session.test.ts`, `environment-cli.test.ts`, which carry win32 cases) and `nexus / gui windows-latest` (`cargo test`, `env_share_confirm`), all green on the main push run of `c11aee83`; every main push runs them (`scripts/affected-products.mjs` `--all-platforms`), a pull request when it touches a platform-sensitive line. The window's vitest suite runs on `gui web (ubuntu)`: its Windows cases are pure functions given Windows-shaped paths.
- [x] **6.2** Stores: none added (Nexus stores nothing about environments); `node
      scripts/check-stores.mjs` unchanged.
      done (2026-12-13): none added. `node scripts/check-stores.mjs agent-nexus` → "check-stores: every declared store passes", exit 0, at `796d7c1054` plus this change; `NX:store-manifest.json` declares no environment store (its two "environment" hits are a shell-environment snapshot and `.worktreeinclude` copies); the only file Phases 1–5 write, the share proof, goes through `crowd_confirm::write_proof` into a folder the manifest already scans. Every environment value on screen comes from `status --json` (`NX:gui/src/environment-bridge.ts`, "Nexus keeps nothing about an environment").
- [x] **6.3** Docs: a page in `NX:starlight/` that points at the product's docs.
      done (2026-12-12): `NX:starlight/src/content/docs/guides/environments.mdx` points at the product's start page, manifest, not-ready page and contract; `NX:starlight/src/content/docs/reference/cli.mdx` § Agent Environment describes `agent-nexus environment`.
- [x] **6.4** The Switch bridge: nothing (it passes commands on) — stated, not built.
      done (2026-12-12): Switch has no `environment` command of its own: with the bridge on and Nexus found, `forwards()` selects every form and `PL:apps/agent-switch/src/index.ts:109-110` passes it on whole, through the same generic path as every forwarded command (`LOCAL` keeps only Switch's own). With `AGENT_SWITCH_BRIDGE=off` or no Nexus it stays in Switch, which knows no such command — as for any other Nexus command. Pinned by `PL:apps/agent-switch/tests/nexus-bridge.test.ts` "environment commands pass on to Nexus whole" (`status --json`, `up --tree`, `remove --data`, `share`; seen red with `environment` added to `LOCAL`), 17/17.

## Acceptance criteria

| # | Criterion | Phase |
|---|---|---|
| AC-N1 | With both installed, start, switch, extend, share, stop and remove work from the window and the tray; with the product absent, Nexus shows the install hint and nothing else changes. | 1–3 |
| AC-N2 | A lifetime picked in the start dialog holds; one changed on the card holds; the settings page changes the default for the next start only. | 2 |
| AC-N3 | Nexus's stores hold nothing about environments after a full start-to-remove cycle. | 1–6 |
| AC-N4 | An agent session sees its environment's address in its variables and cannot share it through Nexus. | 5 |

## Stop rules

- An environment state appears in a Nexus store → stop; the CLI is the only source.
- A start path in the window that does not go through 1.1 → stop.

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| `up` takes minutes and the bridge has a 10 s timeout | the window freezes or reports failure | operation id at once, progress by polling `status` (1.1) |
| The window and the CLI disagree on a deadline | a person extends and the CLI stops anyway | every value read from `status --json`; nothing cached |
| The own window (product Phase 11) draws the same components again | drift | product 11.1 moves them into one package |

## Owner answers that shape this file

None of its own. From the product roadmap (answered 2026-12-11): defaults 8 h / 7 days / 2 h /
15 min preset the start dialog and the settings page (OQ-1); a `real` share shows a
confirmation with the data class and a 30 min deadline (OQ-3); no autostart with a session
(OQ-11); the own window comes after this file's Phase 2 (OQ-10).

## Estate reconciliation

`grep -rIl -i -E "agent-environment|running copy|environment lifetime"` over
`NX:agents/roadmaps` and `NX:src` at `ca7462b08`: no hit. Nothing in Nexus owns environments.
