---
complexity: structural
status: open
relates:
  - slug: road-to-an-environment-on-another-machine
    relation: extends
    note: "Built the SSH path (machine add/install/list/connect/uninstall/remove, --machine) on hostinger-ac. It models one kind of remote host only and treats every remote network as the internet; this roadmap splits that into the owner's tiers."
  - slug: road-to-an-environment-on-a-managed-cloud
    relation: depends
    note: "Tier 4. It is built on this roadmap's machine model and surfaces, later and off by default (owner, 2026-12-13)."
  - slug: road-to-an-environment-every-tree-can-start
    relation: extends
    note: "Its Phase 11 gave both windows one CLI and one view package (packages/environment-ui); the machine picker and machines page land there."
  - slug: road-to-environments-started-from-nexus
    relation: extends
    note: "Nexus starts environments from its window; it gains the same choice of where."
---

# Road to environments wherever they run

> **Source:** the owner in session on 2026-12-13, after asking what the managed-cloud roadmap is
> for: "da ist der Konstruktionsfehler der Roadmaps. 1. Lokal 2. Eigener Server im eigenen Netz <!-- md-language-check: ignore -->
> oder an einem anderen Standort 3. Server bei Hostinger, Hetzner, etc. 4. Cloud … Wichtig ist, <!-- md-language-check: ignore -->
> dass man über Container … lokal, auf eigenem Server vor Ort oder auch bei Hetzner und Co, <!-- md-language-check: ignore -->
> Umgebungen laufen [lassen] kann. Also könnte man auf einem einzelnen Server mehrere Cloud <!-- md-language-check: ignore -->
> Setups testen/simulieren. … Und ich will das alles über die Oberflächen steuern können." <!-- md-language-check: ignore -->

## Goal

An environment runs, in containers, wherever the person chooses — the laptop, an own server in
the company network or at another site, a rented server, or later a cloud machine — with the
same commands, and the person chooses and sees where from every surface, not only the CLI.

## The four tiers (owner, 2026-12-13)

| Tier | Where | Who provides the machine | Network | Built |
|---|---|---|---|---|
| 1 | The laptop | the person | local | yes |
| 2 | Own server, on site (company network) or at another own site | the owner, by hand | company network, or reached over SSH | partly: as an SSH host, but with tier 3's network rules |
| 3 | Rented server (Hostinger, Hetzner, …) | bought by hand, added with `machine add` | the internet | yes, on `hostinger-ac` |
| 4 | Cloud | the product creates and destroys it | the internet | no — `road-to-an-environment-on-a-managed-cloud`, later, rarer, off by default |

Tiers 1–3 run the same container engine and the same product; they differ in who may reach an
environment and how. Tier 4 adds only who creates the machine. A **simulated machine** is an
isolated container host on one real machine that the product treats like a separate machine,
so several setups — tier-4 shapes included — can be tried on one server without paying a cloud.

## What is wrong today (read on 2026-12-13, origin/main)

- **One remote kind.** `machine add <name> --ssh <alias>` knows no tier. `share` is never
  forwarded "because on a rented server the host's network is the internet" — right for tier 3,
  wrong for tier 2 on site, where the company network is the audience, as on the laptop.
- **No choice of where outside the CLI.** No `--machine` in `AE:gui/src/ipc.ts` nor in
  `NX:gui/src/ipc.ts`; `packages/environment-ui`'s StartDialog has no machine field; no window
  lists, adds, installs or removes a machine. Every window start runs on the laptop.
- **No default.** The settings hold the four clocks only; there is no `machine.default`.
- **One machine at a time.** `status` lists the laptop's environments; another machine's are
  read one machine at a time with `--machine`, so no window can show all of them.

## Phase 0 — Reading and boundaries

- [x] **0.1 Reading page** `PL:docs/evidence/environment-tiers-reading.md`: what each `machine`
      subcommand does today, what crosses to the host (trees, named secret keys, package), what
      the windows can and cannot do, and the network each tier exposes. Every later step cites it.
      verify: the page exists and names each `machine` subcommand with a file:line.
- [x] **0.2 Threat model per tier**, written before any code: who can reach an environment, what
      a tier-2 LAN share exposes compared with the laptop's, what a window's call may do on a
      remote host (the opening rules across the hop), and what a simulated machine's isolation
      does and does not protect (a container host is not a VM boundary). A tier whose model is
      not written is not built.
      verify: the reading page carries one section per tier and one for simulated machines,
      each with its trust boundary and its way out.

## Phase 1 — One model of machines

- [x] **1.1 A machine has a tier.** `machine add <name> --ssh <alias> --tier own-site |
      own-remote | rented` (default `rented`, the safe network rule); `machine list --json`
      reports name, tier, reachability, install state and, when install found it, memory and
      the engine's limits. The laptop is the implicit machine `local` (tier 1).
      verify: a contract test pins `machine list --json`; an existing record without a tier
      reads as `rented`.
      done (2026-12-13): `AE:src/machine.ts` `Tier`, `checkTier`, `readMachines` (absent → `rented`); `machine add --tier`, `machine list [--reach]` (`reachable`, `memoryMiB`, `reason`, 15 s each). The engine's limits stay in `plan`'s machine verdict (`PL:docs/contracts/machine-capacity.md`), not in `list`. Tests in `AE:tests/machine.test.ts`.
- [x] **1.2 Network rules follow the tier.** `share` on an `own-site` machine binds the company
      network like the laptop's share (same confirmation, same deadline, same `real` rule);
      on `own-remote` and `rented` it stays `machine connect` only.
      verify: tests for each tier — share refused on `rented`, allowed with confirmation on
      `own-site`; an agent's forwarded call is refused as locally.
      done (2026-12-13): `SHARE_TIERS` in `AE:src/commands/machine.ts`: share forwarded to `own-site` only; `--from-window` refused on every machine (the confirmation is a file on the laptop). Tests per tier, plus an agent's forwarded share refused on the host. Mutation-checked: letting `rented` share reds 2 tests.
- [x] **1.3 A default machine.** `machine.default` in the settings (`local` unless set); a
      command without `--machine` runs there; `--machine local` always reaches the laptop.
      verify: a test that `up` without `--machine` goes to the default; the setting appears in
      `settings --json` with its source.
      done (2026-12-13): setting `machine.default` (`AE:src/settings.ts`; a person's act unless `local`), applied in `AE:src/cli.ts` `DEFAULTED` to the commands on an environment only; settings, home, whoami, doctor, caches and sweep stay here.
- [x] **1.4 One status across machines.** `status --all-machines --json` reads every installed
      machine within a time limit each, labels each environment with its machine, and names a
      machine that did not answer instead of hiding it.
      verify: a test with one answering and one silent machine; the silent one is named, the
      other's environments are listed with `machine`.
      done (2026-12-13): `readOtherMachines` in `AE:src/commands/machine.ts`, `status --all-machines` in `AE:src/commands/status.ts`; hosts read with `--read-only`; contract § Another machine documents the shape.

## Phase 2 — Several machines on one server (simulation)

- [x] **2.1 A simulated machine** on a real machine: `machine add <name> --on <host> --simulated`
      creates an isolated container host there (its own engine, its own network, no shared
      volumes with the host's environments) that the product then reaches like any machine.
      The isolation mechanism is chosen in 0.2's model (a nested engine, or a lightweight VM
      where the host supports it) and named on the reading page.
      verify: on `hostinger-ac`, two simulated machines each run the fixture project's
      environment at once with distinct databases, ports and logins; neither sees the other's
      containers.
      done (2026-12-13): `AE:src/machine.ts` `simTransport`, `SIM_CREATE_SH`, image `ae-sim-base:2`; `machine add --on --simulated`. Mechanism chosen on measurement (no `/dev/kvm` on hostinger-ac): a nested engine in a privileged container. Real run: two simulated machines, one environment each at once, isolated — `PL:docs/evidence/environment-tiers-reading.md` § Phase 2.
- [x] **2.2 Shapes to try**: a simulated machine can be given limits (memory, CPU, disk) and a
      network rule, so a small or a large cloud machine, or a tier-2 LAN box, can be tried on
      one server before paying for it.
      verify: an environment on a simulated machine with a memory limit below its need is
      refused by `plan` with the machine verdict, as on a real small machine.
      done (2026-12-13): `--memory`/`--cpus` at add; the machine verdict and `--reach` read the cgroup limit (4096 and 2048 MiB measured, not the host's 31 GiB); the inner engine's memory accounting was missing (0 B) and is fixed in `ae-sim-base:2`, measured on a throwaway container. Not shown live: a start held by a too-small simulated machine — the hold arithmetic is unit-tested (`capacity`), the inputs it needs were measured on the host.
- [x] **2.3 Every way in has a way out**: `machine uninstall <name> --data` removes the simulated
      host with its engine, network and volumes; the real machine keeps nothing of it.
      verify: after uninstall, the host's engine lists no container, network or volume of the
      simulated machine.
      done (2026-12-13): `SIM_DESTROY_SH` removes the container, network and volume, and the base images with the last simulated machine; a real machine refuses uninstall and remove while one runs on it. Owner's real run: nothing left on hostinger-ac.

## Phase 3 — Every surface chooses and shows where

- [x] **3.1 The start dialog chooses the machine.** `packages/environment-ui`'s StartDialog gains
      a machine field (the default preselected, each machine with its tier and whether it can
      run the environment now); both windows pass `--machine`. The CLI stays the only engine.
      verify: a component test; both apps' allowlists gain the `--machine` shapes and their
      allowlist tests pass.
      done (2026-12-13): `packages/environment-ui` StartDialog `machines`/`machine`; both windows pass `--machine` (always, `local` for this one, so `machine.default` never redirects a window's act). Allowlists: `AE:gui/src-tauri/cli-allowlist.json` (old shapes without `--machine` dropped; per-shape `timeout_secs` read by `AE:gui/src-tauri/src/cli.rs`) and `NX:gui/src-tauri/cli-allowlist.json`; the Nexus CLI passes `--machine`, `--all-machines` and `machine …` on. The default lifetime is still read here: `plan --machine` would send the trees just to show it.
- [x] **3.2 The cards say where.** Every environment card and the tray show the machine and its
      tier; Extend, Stop and Remove act on that machine.
      verify: the 11.3 agreement test extended to environments on two machines — both windows
      show the same machine per environment.
      done (2026-12-13): Overview keyed and labelled by machine (`envKey`), a card on another machine names it and the connect command and offers no Open; Nexus keys busy, credentials and acts by `machine/id` (`splitKey`). The 11.3 agreement tests read `status --all-machines` in both windows. Sharing and keeping forever from Nexus's own dialogs stay for this machine's environments (3.5).
- [x] **3.3 A machines page** in both windows: list (tier, reachable, installed, memory), add a
      machine over an SSH alias, install, uninstall with or without data, remove, and set the
      default. Adding a simulated machine is offered on a machine that can host one.
      verify: component tests per action; each action is one CLI call; the page names what
      `uninstall --data` deletes before it runs.
      done (2026-12-13): `MachinesPage` in AE's Machines tab and Nexus's Settings › Environments › Machines: list, reach, add over SSH or simulated, install, uninstall, forget, make default; for an agent it only shows. Neither window deletes data: uninstall goes without `--data` and the page names the terminal command.
- [x] **3.4 Languages and docs**: every new text in English and German through the translation
      layer; the product docs explain the four tiers, the network rule per tier and the way out.
      verify: the i18n lint tests of both apps and of `packages/environment-ui` pass; the docs
      page exists in both languages.
      done (2026-12-13): every new text in English and German through the translation layers (`environment-ui`, AE gui, Nexus); docs: AE contract § Another machine and README, Nexus CLI reference and guide § On other machines. The docs sites are English only, so "in both languages" holds for the windows, not for a second docs site, which neither product has.
- [x] **3.5 Nexus's own dialogs name the machine.** Sharing and keeping an environment forever
      from Agent Nexus run behind native confirmations (`NX:gui/src-tauri/src/env_share_confirm.rs`,
      gated in `NX:gui/src-tauri/src/cli.rs`) that send no `--machine`: with `machine.default` set to
      another machine, they reach that machine and are refused there (a window's share is refused
      on every machine), so the person's act on this machine's environment fails, safely. They pass
      `--machine local` like every other act of the window.
      verify: the Rust tests of `env_share_confirm.rs` pin `--machine local` in each built argument
      list, and the allowlist cases admit it.
      done (2026-12-13): `NX:gui/src-tauri/src/cli.rs` gate: the share preview, the share-for preview, the share, the share-for and keep-forever all end in `--machine local --json`; a Rust test pins it for each (129 Rust tests pass); the Nexus CLI's `share` takes `--machine`.

## Phase 4 — Cloud fits the model (later)

- [ ] **4.1 Tier 4 plugs in, off by default.** `road-to-an-environment-on-a-managed-cloud` is
      rewritten against this model: a cloud provider is a machine source that creates tier-4
      machines; it is enabled only by a setting the person turns on, with the provider's token
      and a spend cap; until then no surface offers it.
      verify: the managed-cloud roadmap names this roadmap's machine model and the enable
      setting; with the setting off, no window shows a cloud option.

## Acceptance criteria

| # | Criterion | Phase |
|---|---|---|
| AC-1 | The fixture project's environment starts, is extended, stopped and removed with the same commands on the laptop, an own-site machine and a rented machine. | 1 |
| AC-2 | On an own-site machine an environment is shared in the company network with the laptop's confirmation and deadline; on a rented machine it is not shared, only reached with `machine connect`. | 1 |
| AC-3 | Two simulated machines on one server run environments side by side, isolated, and leave nothing behind after `uninstall --data`. | 2 |
| AC-4 | From Nexus's window and the product's own window, a person picks the machine at start, sees on every card where an environment runs, and adds, installs, uninstalls and removes a machine. | 3 |
| AC-5 | Without the person turning cloud on, no surface offers a cloud machine and nothing is created at a provider. | 4 |

## Open questions

- **OQ-1 (answered 2026-12-13: as assumed, on hostinger-ac):** "mehrere Cloud Setups simulieren" is read as <!-- md-language-check: ignore -->
  several isolated machines on one server (Phase 2), each with its own limits and network rule.
  If the owner meant something else — for example a multi-machine topology for one
  environment — Phase 2 is rewritten before it starts.

## Risk Register
<!-- risk-review: v1 | reviewed: 2026-12-13 | reviewer: claude/host -->

| Rank | Item | Risk type | Description | Mitigation | Anchored under |
|------|------|-----------|-------------|------------|----------------|
| 1 | A LAN share on the wrong tier | product | A machine marked `own-site` that is in fact on the internet shares an environment publicly. | 1.1 defaults to `rented`; 1.2 keeps the laptop's confirmation and deadline; 0.2 names the check. | Phase 1 — One model of machines |
| 2 | A simulated machine read as a security boundary | product | A nested container host does not isolate like a VM; a hostile environment could reach its neighbour. | 0.2 names what it protects; 2.1 chooses the mechanism there; the docs say it is for trying setups, not for isolating untrusted code. | Phase 2 — Several machines on one server (simulation) |
| 3 | A window gains a second engine | implementation | The machine picker or page grows logic of its own instead of calling the CLI. | Each action in 3.1–3.3 is one CLI call; the stop rule of `road-to-an-environment-every-tree-can-start` applies. | Phase 3 — Every surface chooses and shows where |
| 4 | Status across machines hangs the window | implementation | One silent machine blocks the overview. | 1.4 reads each machine within a time limit and names the silent one. | Phase 1 — One model of machines |
