---
complexity: structural
status: open
tree_pin: ca7462b08
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-repository-per-project
    relation: consumes
    note: "OQ-4 (owner, 2026-12-11): the manifest `agent-environment.yml` lives in the project's environment repository (`<project>-environment`). Until a project has one, the main repository holds it."
  - slug: road-to-environments-started-from-nexus
    relation: informs
    note: "The Nexus surface of this product (bridge, window, tray, settings, service sweep, session variables) lives there, in `NX:agents/roadmaps/`. This file owns the product and its contract; that one only calls it."
  - slug: road-to-projects-that-know-their-repositories
    relation: consumes
    note: "A project, its main member and tree sets (4.5) are what an environment is started for. Agent Environment reads none of Nexus's stores; Nexus passes the trees on the command line."
  - slug: road-to-a-tree-of-its-own-and-one-step-to-ship
    relation: extends
    note: "`.worktreeinclude` stays the copy of static files; values that differ per environment are rendered here, outside the tree. Its step 4.6 (added by this round) keeps a tree whose environment still exists."
  - slug: road-to-a-spawn-the-machine-can-carry
    relation: consumes
    note: "Reads the verdict file. Its step 1.5 (added by this round) says how a product that is not Nexus finds the verdict, and reopens OQ-RA6 with a second consumer outside Nexus."
  - slug: road-to-one-harness-under-every-product
    relation: informs
    note: "Its step 1.13 (added by this round) classifies the `agent-environment` commands beside the docker rows."
  - slug: road-to-a-memory-that-travels-with-its-owner
    relation: informs
    note: "Same product shape: a headless CLI with a `--json` contract, Nexus as a surface through a bridge."
  - slug: road-to-agent-config-in-the-platform
    relation: waits-on
    note: "The agent-side rule (handover H1) is an agent-config change until writer freeze 6.2."
  - slug: road-to-an-environment-that-says-what-it-runs
    relation: informs
    note: "Round inbox-2026-12-j: `ready` (2.8), the capacity reading and the tree fallback say less than a reader assumes; that file makes them say what runs (sources / reachable / verified, unknown on an incomplete reading)."
  - slug: road-to-two-environments-side-by-side
    relation: informs
    note: "Round inbox-2026-12-j, made generic in round inbox-2026-12-k: Phase 0 here measured one environment on the owner's project; that file proves two side by side on fixture projects, then on a real project left unchanged."
  - slug: road-to-environments-that-leave-the-project-untouched
    relation: amends
    note: "Round inbox-2026-12-k: the handover list G1–G4 to the project's repositories is gone; § Handovers now says what the wrapper does, and that file owns the open wrapper answers."
  - slug: road-to-an-environment-with-its-own-room-and-name
    relation: informs
    note: "Round inbox-2026-12-j: this file's Deferred row 'a host-level gateway with a name per environment' moved there, behind gate G-name; names, wrappers, own images, an engine per environment and leases are gated phases there."
---

# Road to an environment every tree can start

> **Source:** `agents/tmp.old/inbox-2026-12-i/` — one owner transcript of 2026-12-11 (three owner
> turns), three parallel drafts answering it, a consolidation of the three (pinned at this
> file's `tree_pin`), and the local analysis of 45 days of session logs and the running Docker
> state. Owner, turn 2:
> "ich will, dass wenn wir 8 sessions haben, wir auch 8 instanzen nebeneinander laufen lassen
> können. und ich will da dinge ein uns aus schalten können. z.b. brauchen wir gps nicht immer
> und es kann default aus." <!-- md-language-check: ignore -->
> Owner, turn 3: "dann sollte es auch eine eigene Anwendung sein. Agent Environment, was in
> Agent Platform ist. So dass es andere auch ohne Nexus verwenden können. Ähnlich wie bei Nexus
> und switch sollte es aber auch in Nexus integriert sein, so dass man von dort einfach
> instanzen/environments starten, beenden und verwalten kann. Und man sollte angeben können wie
> lange ein environment besteht, wenn man es startet. oder eben wenn man es editiert. gerne auch
> mit einem globalen default wert." <!-- md-language-check: ignore -->
>
> The drafts: **A** a general architecture ("project environments and a preview gateway", no
> tree or session evidence), **B** the local analysis of the session logs and the Docker state,
> **C** a general roadmap from web research ("a stack every session can start"). A fourth file
> merged them; this roadmap is that merge, re-verified and corrected by the inbox round (§ What
> the round changed).
>
> `NX:` = `apps/agent-nexus/`, `AE:` = `apps/agent-environment/` (does not exist yet), `PL:` =
> repo root. Tree facts verified at `ca7462b08`. Session and machine facts are draft B's and
> were not re-read; they are marked as such. External systems the drafts studied are described,
> not named (AGENTS.md § External sources).
>
> **Arrivals:** 3 — latest `inbox-2026-12-k` (2026-12-13); earlier: `inbox-2026-12-j`,
> `inbox-2026-12-i` (codenames only). Round `-j` compared this product with a colleague's
> instance manager and found what `ready` and capacity do not yet say (§ What round `-j` found).
> Round `-k` set the floor that projects are not changed at all (§ What round `-k` found,
> § Handovers).

## Goal

From any tree of a project, one command or one click starts a running copy of the product in
which every part reaches the right other part, optional parts are off until switched on, and a
browser opens it. Eight of them run side by side without sharing data. Each one has a lifetime
that is set when it starts, can be changed while it runs, and falls back to a global default.
It is a product of its own: usable without Agent Nexus, and driven from Agent Nexus when both
are installed.

## Constraints (acceptance floor)

- **A product of its own, usable without Nexus** (owner, turn 3) — AC-6.
- **Like Nexus and Switch: its own app, and integrated into Nexus** (owner, turn 3) — AC-6, AC-7
  (in `road-to-environments-started-from-nexus`), AC-12.
- **A lifetime at start, editable later, with a global default** (owner, turn 3) — AC-4.
- **Eight side by side when the machine carries them** (owner, turn 2) — AC-1.
- **Parts can be switched; gps is off by default** (owner, turn 2) — AC-3.
- **A browser reaches it; better, a colleague in the company network by address and port**
  (owner, turn 2) — AC-5.
- **Fits Consumer, variable for other projects, little setup** (owner, turn 2) — AC-9, AC-10.
- **Local first, quickly; the cloud later** (owner, turn 2) — Phase 10 deferred with a trigger.
- Every way in has a way out (AGENTS.md § Every surface).
- Opening more is a person's act, never an agent's (the rule Nexus already applies to remote
  access, `NX:src/remote.ts:24`).
- An agent never has to read a secret to get a running environment (draft B, P3).

## Non-goals

- A container engine, a sandbox for the agent, or a hypervisor. Where the agent runs is a
  different question from where the product copy runs; this file answers only the second.
- Kubernetes on the developer machine.
- A message broker for this product's own events. A broker the project itself uses is one more
  service of the environment.
- A second description of the service topology. The project's Compose files stay the source.
- A scheduler or lease store. Admission reads the existing machine verdict.
- Public tunnels to the internet.
- Editions, billing or a hosted offer (draft A). Not asked for; the lifetime and cleanup that
  any later offer would need are in the base product anyway.

## What the tree says (verified at ca7462b08)

- **T1 The product shape exists once already.** Agent Space is a headless CLI in `apps/` with no
  window; Nexus is its only graphical surface (`README.md:48`, `AGENTS.md:3-6`). Nexus reaches it
  through a bridge that stores nothing, runs one `agent-space … --json` per call with no shell,
  an argument array, a timeout and a contract number (`NX:src/space.ts:1-11`,
  `NX:src/commands/space.ts`, `NX:gui/src/space-bridge.ts`). It offers `mcp serve` over stdio
  (`apps/agent-space/README.md:34`).
- **T1b The other shape exists too.** Agent Switch is a product with its own window
  (`apps/agent-switch/gui/`) that Nexus also drives (`NX:src/other-product.ts`,
  `apps/agent-switch/src/nexus-bridge.ts`). The owner's "ähnlich wie bei Nexus und Switch" names
  this shape; T1 is how this file starts, Phase 11 is how it arrives there. <!-- md-language-check: ignore -->
- **T2 Projects with several repositories exist.** `projects.json` under Nexus's root, members,
  exactly one marked main (`NX:src/projects.ts:30`, `:41`, `:169-175`).
- **T3 Tree sets exist.** One tree per reached repository, `<repo>/.worktrees/<name>`, the same
  name and branch everywhere; a failure in one repository does not take back the others
  (`NX:src/tree-set.ts:1-10`, `:64`).
- **T4 `.worktreeinclude` copies static files into a new tree** (`NX:src/start-choice.ts:343-353`).
  It copies; it cannot give two trees two different values.
- **T5 A tree is removed only when nothing unreproducible is lost**
  (`NX:src/worktrees.ts:311`, `:349`).
- **T6 One machine verdict exists.** `<Nexus ROOT>/capacity/verdict.json`, written by the Nexus
  service, `go | hold | unknown`; unknown never holds (`docs/contracts/machine-capacity.md:46`);
  `admit(tier)` at `NX:src/capacity/index.ts:92`. The readers move to a package "once AC consumes
  it" (`docs/contracts/machine-capacity.md:18`). A product outside Nexus has no documented way to
  find the file — closed by spawn step 1.5.
- **T7 The classifier already knows Docker.** `docker compose down -v` is class C, delete
  (`packages/harness/src/classify.ts:629`); other compose operations are class B (`:630`).
- **T8 Every product declares its stores** with a delete path, checked by
  `scripts/check-stores.mjs` (`docs/contracts/store-manifest.md`).
- **T9 A new folder under `apps/` joins the workspace** (`pnpm-workspace.yaml`, `apps/*`).
- **T10 agent-config is not edited from here** until cutover 6.2 (`AGENTS.md:96-97`).
- **T11 Nothing owns this yet.** See § Estate reconciliation.

## What round `-j` found (verified at `2d89878f53`)

The product exists now; round `inbox-2026-12-j` read it against a colleague's Consumer instance
manager and two independent final drafts. The defects stay in this product, the work went to
three new files so this one can close:

| Finding | Evidence | Now owned by |
|---|---|---|
| `ready` counts a 404 as answered | `AE:src/probe.ts:21` | `road-to-an-environment-that-says-what-it-runs` Phase 2 |
| A missing tree silently runs the main checkout | `AE:src/trees.ts:26` | same file, 1.1 |
| Capacity sees only own containers, halves on a missing stats line, `switch` is unchecked | `AE:src/capacity.ts:119-131`, `AE:src/commands/switch.ts:10` | same file, Phase 3 |
| A second checkout of the owner's project started by hand may reach the main stack's databases — derived, not run | the project's own files (read by the drafts) | round `-k`: no project-specific check; the generic collision check of `road-to-environments-that-leave-the-project-untouched` 3.3 |
| Path routing shares cookies between environments; the handover G2's cookie and `/api/` items exist only because of it | `AE:src/gateway.ts:2`, reading page § G1/G2 | `road-to-an-environment-with-its-own-room-and-name` Phase 1 (gated); G2 stays until host mode is proven |
| Already fixed before the round closed: Nexus's native share and keep-forever dialogs named no machine | PR #196 | — |

## What round `-k` found (verified at `9e52c1cd9c`)

Round `inbox-2026-12-k` reviewed PR #199 with the owner: the projects are not to be changed, the
reference tool not to be used. Every item of the old handover list has a wrapper answer
(§ Handovers); two defects of the transform were reproduced offline:

| Finding | Evidence | Now owned by |
|---|---|---|
| Nested repositories: the tree a path maps to depends on key order | `AE:src/compose.ts:83-90`, reproduced | `road-to-environments-that-leave-the-project-untouched` 2.1 |
| An external network removed with a service also on a private network loses its alias | `AE:src/compose.ts:129, 162-168`, reproduced | same file, 2.2 |
| Rendered files go into the tree without asking git whether it ignores them | `AE:src/render.ts:192-240` | same file, 1.2 |
| The handover list asked the project for changes | § Handovers (old G1–G4) | replaced by "What the wrapper does" |

## What the sessions and the machine say (draft B, not re-read here)

- **S1 The need recurs and is reinvented each time.** Five different self-built mechanisms in
  three weeks: a script of five `docker run` calls with fixed ports; a Compose file in a session
  scratch folder; wrappers that read the environment out of running containers; a private Docker
  network with its own test database; an env file pointing at the shared database. One owner
  line names the cost: a session could not do what a parallel session had just done.
- **S2 Ports were handed out by hand** and a collision was repaired by rewriting a port in place.
- **S3 Env files were mounted, copied, or read out of containers.** The credential hook forbids
  reading `.env`, so the agents went around it.
- **S4 Data was shared.** Instances used the main stack's database, cache and queue workers.
- **S5 Copied configuration drifted.** A copied proxy template had already lost a rule the
  original has.
- **S6 Addresses were absolute.** An API address of `localhost:<port>` reaches the colleague's
  own machine; the allowed-origin list named two fixed ports; the dev server's allowed hosts
  name one domain.
- **S7 Nothing was cleaned up.** Containers of one self-built instance were still running when
  the analysis was written, with their Compose file gone.
- **S8 The engine binds before the machine.** The container engine had 16 GiB of a 128 GiB
  machine; images and build cache took about 157 GB. Each instance runs two dev servers, two PHP
  services and two web servers.
- **S9 The parts.** The web part calls the API by one address variable; the API hands the web
  part the customer database; the tenant is forced by one variable locally. The JavaScript
  repository is mounted into the web part's dev server under a path, not run as its own service.
  The gps part is a separate stack with two databases of its own; the API reaches it by address
  variables. All of today's containers share one external Docker network. Every repository
  already carries a development-container file (one container per repository).
- **S10 Local databases may hold real customer data** (dumps from production).

## How it works

**The product.** `AE:` is a CLI, `agent-environment`, published as its own package, with a
`--json` contract (`AE:docs/contracts/environment.md`), a stdio MCP server and its own home
(`$EVENT4U_ENVIRONMENT_HOME`, else `~/.event4u/environment/`). It never reads a Nexus store.
Nexus reaches it through a bridge shaped like T1. A window of its own follows in Phase 11, built
from the same components Nexus shows.

**The unit.** An *environment* is one running copy of one project for one tree name. Its key is
`(project, tree)`; the main checkouts are the tree `main`. Sessions do not own environments:
every session working in that tree sees the same one, and an environment outlives a chat.

**The manifest.** One thin file, `agent-environment.yml`, in the project's environment repository (`<project>-environment`)
(OQ-4; `road-to-an-environment-repository-per-project`), or in its main repository while the project
has no environment repository, says what Compose cannot:
which repositories play which role, which Compose files make one environment, which parts are
switchable and what the others see while a part is off, where the browser enters and which
path goes to which service, which values are rendered per environment, which keys are secrets
and where they come from, how data is made, and the project's default lifetime. The service
topology stays in Compose.

**The slot.** Each environment takes a small number that is reserved in the home until the
environment is removed. The entry port and every name (Compose project, databases, files) come
from it, so an address given to a colleague stays the same across stop and start.

**The entry.** One gateway container per environment, generated into its Compose project,
publishes exactly one host port and routes by path to the services. The product then has one
origin: addresses can be relative, no allowed-origin list is needed, and a colleague needs one
address. It binds to loopback until the environment is shared. No other container publishes a
port.

**Values, not copies.** Env values are rendered from a template in the repository, the
environment's own coordinates, the switches, and the named secret keys. The result lives in the
home, outside every tree, and reaches the containers as container environment. Where a service
only reads a file in its tree, a marked file is written there and removed with the environment;
a hand-edited one is reported, not overwritten.

**Data.** A database per environment in one shared server, made from a template; a cache
container per environment. A part with its own stack (gps) has three modes: off, shared with
the main stack, own.

**Source per part.** A part whose repository has a tree of this name runs from that tree in
development mode. Every other part runs from the main checkout's built state without a watcher.

**Linked means probed.** An environment is `ready` only after each declared edge was checked
from inside the calling service. A broken edge is shown as that edge.

**Lifetime: three clocks.**

| Clock | Starts | When it runs out | Default source |
|---|---|---|---|
| lifetime | at `up`, or when edited | the environment is stopped; slot, data and address stay | `--for` → manifest → global setting → built-in |
| retention | when the environment stops, by clock or by hand | the environment is removed with its data | same chain |
| share | when sharing is turned on | the entry binds to loopback again | same chain; never longer than the lifetime |

Each clock takes a duration, a point in time, or `never`. All three can be changed while the
environment exists (`agent-environment lifetime <env> --for 4h`, `--extend 2h`, `--keep 14d`).
A changed global default never touches a running environment: it keeps the values it resolved
at start until someone edits it. The deadline is shown wherever the environment is shown, and a
warning goes out a set time before a clock strikes, with the way to extend it.

**Who enforces it.** One idempotent command, `sweep`, stops what is past its lifetime, removes
what is past its retention, and lists what it does not own. The deadlines are also written as
labels on the containers, so the state can be rebuilt from the engine alone. Three callers: a
supervisor process that lives only while at least one environment runs and ends with the last
one; every `agent-environment` call, before it does its own work; and the Nexus service when
Nexus is installed. There is no login item and no permanent service.

**Capacity.** Before a start, the product reads the machine verdict when a fresh one exists (spawn
step 1.5 says where) and its own reading of the container engine (the engine's memory limit and
the measured weight of running environments), because the engine's limit binds first (S8). A
person's own start never waits and says what it would have held on; an agent's start may wait.
Unknown never holds.

**Opening.** Sharing, a lifetime of `never`, sharing an environment whose data is marked real,
and removal that deletes data need a caller that is not an agent session. Stopping, shortening
and un-sharing are open to every caller.

## Draft conflicts and how this file settles them

| # | Question | A | B | C | Settled |
|---|---|---|---|---|---|
| X1 | Where it lives | a platform module | a concept on the Nexus project | a building block in the platform | **Its own app** (owner, turn 3). Shape of T1 first, T1b in Phase 11. |
| X2 | What it is bound to | a workspace with a revision vector, never a chat | one tree set | one session | **`(project, tree)`**. Sessions attach. The commits each part ran from are recorded at start as evidence, not as identity. |
| X3 | Browser entry | one gateway per host, driven by its admin interface | one port per instance with path routing | one router per machine giving every service a name and a port | **One gateway container per environment, one port, paths.** No shared daemon, no admin interface, ends with the environment, single origin (S6). A host-level gateway with names is deferred. |
| X4 | Ports | assigned by the engine, read back | derived from a slot | reserved block per stack | **One reserved port per slot.** The address is told to people, so it must not change on restart. |
| X5 | State | a durable store with operation records | a JSON file with a lock | a state file plus container labels | **JSON in the home with a lock, plus labels.** Operation records as files beside it. |
| X6 | Where secrets come from | references into protected local storage | named keys from the main checkout's `.env` | a machine store outside all trees | **B first** (no setup), read by the product process only. Other sources later. |
| X7 | Does the agent see env values | redacted display | never | yes, in the rendered file | **Rendered outside the trees.** Stated limit: whoever may talk to the container engine can read a container's environment; so only development credentials, and the guard in D9. |
| X8 | Data by default | own database volume and own cache per environment | shared server, database per environment, cache index | slices in a shared server | **Shared database server, own database; own cache container.** The engine limit (S8) rules out eight database servers. Own server stays an option. |
| X9 | When nobody uses it | idle stop, opt-in | not covered | idle stop by default | **The owner's lifetime replaces both.** Idle stop is deferred. |
| X10 | Real data | synthetic by default | real dumps exist; asks the owner | not covered | **A data class per environment.** Sharing a `real` one is a person's act with a confirmation per share and a shorter share clock (OQ-3, owner 2026-12-11). |
| X11 | Plain `http://address:port` in the network | only as a diagnostic | the simplest answer | first of three ways | **Allowed, behind access protection.** Stated limit: features that need a secure context do not work for the colleague, and a `real` share travels over plain HTTP — said in its confirmation. |
| X12 | Agent sandbox | a separate execution provider | not now | a later driver | **Out of this file** (non-goal), with a trigger in § Deferred. |
| X13 | Order | window in the first slice | CLI, then Nexus and MCP | CLI, router, probe, then window | **The CLI comes first; Nexus and MCP follow as soon as one environment works end to end; the own window after Nexus's.** |
| X14 | A window of its own | standalone app sharing components with Nexus | — | — | **Yes, Phase 11** (owner, turn 3: "ähnlich wie bei Nexus und switch"). The consolidation had deferred it to "a named user without Nexus"; the owner is that user. <!-- md-language-check: ignore --> |

## What the round changed against the consolidation

- **Own window restored** (X14, Phase 11, AC-12): an owner demand may not be declined by the run.
- **Nexus phase moved** to `NX:agents/roadmaps/archive/road-to-environments-started-from-nexus.md` (done, archived 2026-12-13)
  (its owner is Nexus); the former 4.1–4.10 and 5.3 live there.
- **Classifier rows** moved to the harness roadmap's step 1.13, which owns `classify.ts`.
- **Tree removal** goes through the tree roadmap's one removal rule (its new step 4.6), not a
  second rule in Nexus.
- **Verdict location** for a product outside Nexus: spawn roadmap step 1.5.
- **A ghost source path** in the consolidation (a folder that never existed) replaced by this
  round's codename.
- **Two owner questions added** (OQ-10, OQ-11), both carried from the drafts without an answer.
- **All eleven owner questions answered** on 2026-12-11 (§ Owner answers). OQ-3 and OQ-4 went
  beyond the recommendation: real data may be shared with a confirmation, and the manifest
  moves into an environment repository per project with its own roadmap.

## Phase 0 — Measure and clear the ground (blocks every default and threshold)

- [x] **0.1 What runs now.** List every container, network and volume on the owner's machine
      that belongs to none of the project's Compose projects, with its age. List only; nothing
      is removed by this step. → the first input of `doctor` (2.9).
- [x] **0.2 One environment by hand.** One Compose file for one environment (G1): the existing
      images, no fixed container names, no published ports except one gateway, no membership in
      the shared external network. Path routes at the gateway. Write down every change the
      project needed (G2).
- [x] **0.3 A second one beside it.** Different marker rows in both databases, a different key
      in both caches, a queued job in each, a login in each in the same browser. Record which
      of the five crossed.
- [x] **0.4 Weight.** Memory and CPU of one environment in each mode (own dev servers, shared
      built assets), against the engine's limit; cold and warm start times.
- [x] **0.5 Data.** Time to make one environment's databases from a template by each candidate
      strategy; whether a copy at volume level is possible on this engine at all.
- [x] **0.6 Env delivery.** For each service: does it run with values given as container
      environment only, or does it need a file in its tree?
- [ ] **0.7 A second device** in the company network opens the gateway by address and port. <!-- blocked-by: second-device | asked: no — not a question but a physical act; the run reports it in the PR and the closing summary -->
      Record what breaks: addresses, origins, cookies, the dev server's host check, features
      that need a secure context.
- [x] **0.8 Reading page** `PL:docs/evidence/environment-baseline-reading.md` with 0.1–0.7. Every
      number in later phases cites it.

## Phase 1 — The product and its contract

- [x] **1.1 Name check** for the package, the command `agent-environment`, its alias `agent-env`
      and the manifest name `agent-environment.yml` (OQ-5) before anything is published, the
      same gate Agent Space is held behind (`README.md:48`).
      done: 2026-12-12, `docs/evidence/agent-environment-name-check-2026-12-12.md`: `@event4u/agent-environment`
      and the command are free on npm; the alias `agent-env` is taken on npm (an unscoped package with that
      `bin`) and as a crate; kept per OQ-5, rename left to the owner. Nothing published; `notReleased` in
      `scripts/products.mjs`.
- [x] **1.2 Scaffold `AE:`** in the shape of `apps/agent-space/`: `package.json` with the `bin`,
      `project.json`, `store-manifest.json`, isolated tests, `help`, `--json` on every command.
      done: 2026-12-12, `AE:` with `bin` `agent-environment` + `agent-env`; registered in `scripts/products.mjs`,
      CI job `environment`, Nx graph, guard vendoring; `AE:tests/help.test.ts` (snapshot, `--json` errors,
      `--version`/help as JSON), `tests/registry.test.mjs`, `tests/boundaries.test.mjs`, `tests/nx.test.mjs`.
- [x] **1.3 The home and its stores**, each with a delete path; a secret-shaped value is refused
      in every store except the rendered env files, which are declared as such (D9).
      done: 2026-12-12, `AE:src/stores.ts` (six stores, `writeStore` guards all but `rendered-env`), home refused
      inside a Git tree and through symlinks; `AE:store-manifest.json`; `agent-environment home`;
      `AE:tests/stores.test.ts` (guard per store, sensitivity seen by disabling the guard), `check-stores`.
- [x] **1.4 Contract** `AE:docs/contracts/environment.md`: the manifest schema with a version,
      the states, the `--json` shapes, the operation record, the labels, exit codes.
      done: 2026-12-12, `AE:docs/contracts/environment.md`; schema reader `AE:src/manifest.ts` with the `project`
      section of the environment-repository roadmap's 1.1 read for members and `main` only;
      `AE:tests/manifest.test.ts`. Capacity numbers left as "set by 0.8".
- [x] **1.5 `init`**: reads Compose files, env templates, package manifests and an existing
      development-container file. Runs nothing. Writes a proposed `agent-environment.yml` into
      the environment repository when the project has one (else the main repository), with the
      source path of every line and a list of what it could not decide.
      done: 2026-12-12, `AE:src/init.ts` (`init`, `init --write [--into]`, never over a file, guarded, values never
      copied, interpolation defaults masked); `AE:tests/init.test.ts`, `AE:tests/no-exec.test.ts` (runs no
      process). Finding the environment repository by itself is that roadmap's reader (its 1.2): `--into`
      names it until then.
- [x] **1.6 `plan`**: what would be started, under which names, on which port, from which tree
      or checkout per part, with which lifetime. Writes nothing.
      done: 2026-12-12, `AE:src/plan.ts`; `AE:tests/plan.test.ts` (tree/checkout/flag per part, switches, slots,
      clocks and their sources, maximum, writes nothing).
- [x] **1.7 `doctor`, first rows**: fixed container names, published ports, external networks,
      absolute host paths, privileged services, template variables without a source.
      done: 2026-12-12, `AE:src/doctor.ts`; `AE:tests/doctor.test.ts` (each row with its line, merge keys,
      CRLF, symlink escape refused, masked values, exit 1 on findings).
      merged 2026-12-12 into `feat/agent-environment`: two Phase 1 builds met (PR #136 on main, and this
      branch's Phases 0–11). This branch's implementation is the base; the done notes of 1.2–1.7 above name
      the PR #136 files, which the merge replaced. Ported from PR #136 into this implementation
      (`AE:tests/review-ports.test.ts`): YAML merge keys, Compose defaults masked in every init and doctor
      output, `published-port` only for a fixed host port, CRLF reads the same, the home refused inside a
      Git work tree, `agent-environment home`, `--version`/`help` as JSON, init runs no process. Not ported,
      with the reason, in the merge commit's message.

## Phase 2 — One environment, from start to gone

- [x] **2.1 Slots**: reserved in the home under a lock; released only by `remove`.
- [x] **2.2 Trees per part**: given on the command line (`--tree api=<dir>`), else found by the
      tree name under each repository's `.worktrees/`, else the main checkout. Never a
      similarly named branch.
- [x] **2.3 Renderer** (template, coordinates, switches, named secrets) with the forbidden-host
      guard; delivery as container environment, file fallback per 0.6.
- [x] **2.4 Compose provider**: a generated overlay beside the project's files, a project name
      from the slot, ownership labels on everything it creates, the rendered model validated
      before start, leftover published ports refused.
- [x] **2.5 Gateway container** from the manifest's routes; loopback only.
- [x] **2.6 Database per environment** in the shared server from the template (the strategy
      0.5 picked); a cache container per environment.
- [x] **2.7 Operations**: `up` returns an operation id at once; progress as `--json` lines; a
      second `up` for the same environment joins the first.
- [x] **2.8 The link probe** and the `ready` state.
- [x] **2.9 `status`, `url`, `logs`, `stop`, `start`, `remove`**; `remove` names what it deletes
      and keeps data unless told otherwise; `doctor` lists what `sweep` would not touch.
- [x] **2.10 Lifetime, minimal**: `up --for <duration|never>`, the built-in default, the
      deadline in `status`, `sweep` on every call. (Its full form is Phase 3.)

## Phase 3 — Lifetime

- [x] **3.1 The three clocks** with the precedence chain; `lifetime <env>` to read and change
      them; `--extend`.
- [x] **3.2 Settings**: `agent-environment settings` with the global defaults for lifetime,
      retention, share and the warning lead; the manifest's project default; a changed default
      leaves running environments as they resolved. Built-in values (OQ-1): lifetime 8 h,
      retention 7 days, share 2 h (30 min for class `real`), warning 15 min; clocks count wall
      time, also while the machine sleeps (OQ-8).
- [x] **3.3 The supervisor**: starts with the first running environment, ends with the last,
      runs `sweep` on its interval; one per home (a pid file elects it).
- [x] **3.4 Labels carry the deadlines**; `sweep` rebuilds a lost state file from them.
- [x] **3.5 Warnings** before each clock strikes, as a line in `status --json` that every
      surface can show; the operating system's notification when no surface is open.
- [x] **3.6 After a restart of the machine or the engine**: the next call, the supervisor's
      start or the Nexus service enforces what ran out meanwhile.
- [x] **3.7 Opening rules** for `never` and for extending past a project's maximum, if the
      manifest sets one.

## Agent Nexus — in its own roadmap (the former Phase 4)

Lives in `NX:agents/roadmaps/archive/road-to-environments-started-from-nexus.md` (done, archived 2026-12-13): bridge, pass-through
commands, environment cards, start dialog with the lifetime picker, overview, settings page,
tray, the service's `sweep`, capacity through `admit`, the session's environment in its
variables, and every other Nexus surface. Its entry condition is this file's Phase 2 green.

## Phase 5 — Agents

- [x] **5.1 `agent-environment mcp serve`**: plan, up, status, url, logs, switch, stop. No
      share, no `never`, no removal of data.
- [x] **5.2 Classifier rows** — landed through `road-to-one-harness-under-every-product` step
      1.13; this step is done when that one is and the vendored copy in Nexus is refreshed.
- [x] **5.3 Handover H1** to agent-config: one rule, "a running copy is asked for from
      `agent-environment`, never built by hand". Delivered, not applied (D18): § Handovers, H1.
- [x] **5.4 A reviewer gets the address and the logs read-only** unless it asks for its own.

## Phase 6 — Switches and modes

- [x] **6.1 Switches** in the manifest with the off-meaning for every dependent part; `switch
      <env> <name> on|off` on a running environment restarts only the parts whose values changed.
- [x] **6.2 gps**: off (default), shared, own.
- [x] **6.3 Dev servers**: own watcher or shared built assets, chosen by whether the tree changed
      the front end; the default from 0.4.
- [x] **6.4 Dependencies per tree** with shared download caches; never the main checkout's
      installed dependencies mounted into another tree.
- [x] **6.5 The dependency graph refuses impossible selections** and names the reason.

## Phase 7 — Data

- [x] **7.1 The template**: built once from the project's seed, rebuilt when the seed or the
      migrations change (keyed by their content).
- [x] **7.2 The faster strategy**, only if 0.5 showed the simple one is too slow.
- [x] **7.3 Queues and mail** isolated per environment or switched off.
- [x] **7.4 Outbound effects** (mail, payments, webhooks, the gps integration) blocked or
      pointed at a catcher by default.
- [x] **7.5 The data class** on every environment, from its data source.
- [x] **7.6 `reset`**: a fresh copy of the template; a person's act.

## Phase 8 — Sharing in the company network

- [x] **8.1 `share <env> --for <duration>`**: the gateway binds to the chosen interface, access
      protection is switched on, the address is printed; un-sharing binds to loopback again.
- [x] **8.2 The rule on data class** (X10, OQ-3): a `real` environment is shared only by a
      person, after a confirmation that names the data class, the plain-HTTP limit and the
      deadline; its share clock defaults to 30 min; an agent's share is refused for every
      class. The secure-context notice (X11) on every share.
- [x] **8.3 What the product must read from its environment** for this to work (G2): relative
      addresses, origins and the dev server's allowed hosts from env, host-only cookies with a
      name per environment.
- [x] **8.4 Debug output**: a shared environment warns while debug pages are on.
- [x] **8.5 Shown wherever the environment is shown**: shared, until when, by whom.
- [x] **8.6 Diagnostics**: firewall, wrong interface, changed address. Nothing is changed on the
      person's firewall by the product.
- [x] **8.7 A `real` share confirmed in a window** (asked by Agent Nexus, `NX:` roadmap
      road-to-environments-started-from-nexus 2.3): `share` and the lengthening of a running
      `real` share (`lifetime --share-for`) also accept a confirmation a window gives, as a
      one-time proof the webview cannot forge (the pattern of Nexus's crowd 2.4,
      `NX:src/crowd-confirm.ts`); the typed id on a terminal stays. Settled by a panel on
      2026-12-12 (Opus + Codex, each alone, neutral prompt, options verbatim): A by 2 of 2,
      both classifying it as an equivalent swap above the OQ-3 floor, not a lower one — OQ-3
      fixes a person (never an agent) and a confirmation per share, 8.2 and T2 what it names
      (data class, plain HTTP, deadline), the 30 min clock and access protection; none of them
      the surface; the terminal was this contract's mechanism. Residual both named: a same-user
      process outside every agent's tree can forge a proof, as it can type the id on a pty
      today. Build it so:
      - a read-only share preview (`share --preview --json` or the like) answers the facts of
        the proposed act: environment id, effective data class, the resolved bind address (not
        only the interface name) and the absolute deadline; the confirmed act carries that
        absolute deadline, so nothing is recomputed after the dialog;
      - the person check runs first; the window's flag is refused below an agent, and with an
        unreadable process table (so on Windows today), before a proof is read; no flag
        replaces the proof;
      - the proof (written by the window, read and consumed here) binds the operation (`share`
        or `share-for`), the environment id, the data class, the resolved address and the
        absolute deadline; 0600, only the token's sha-256 on disk, a lifetime of at most 60 s
        enforced when it is consumed (not crowd's 120 s), consumed once atomically, symlinked
        folder refused, the token read from one environment variable and deleted at once; the
        facts are rechecked under the environment's lock, and any one changed since → exit 2;
      - one proof per act; `never` stays refused; access protection unchanged (basic auth on
        the network listener, a fresh credential per `share`, rollback when the address
        answers without asking, the deadline's rebind to loopback); a lengthening keeps the
        share's credential;
      - the contract (§ Who may open, T2, § Sharing, its stated limits) names the window path,
        the preview and the residual in the same change.
      Verify: negative tests for an agent caller with a valid proof, and a missing, expired
      (61 s), replayed, symlinked and mismatched (operation, class, address, deadline) proof —
      each exit 2; for `share` the gateway stays on 127.0.0.1, for a refused lengthening the
      running share keeps its binding, credential and deadline; the terminal paths unchanged.
      done (2026-12-12): `share --preview` / `lifetime --share-for … --preview` (read-only, any caller: id, data class, resolved address, absolute deadline, `instance`, `confirm.dir`); `--from-window` acts take an absolute `--for`/`--share-for` and `--interface <address>`, check the person first (before the sweep, before any proof is read), then consume a one-time proof (`AE:src/share-confirm.ts`: operation, id, class, address, deadline and the run/share `instance`; 60 s, 0600 in a private 0700 folder, symlink/FIFO refused, atomic claim, token from `AGENT_ENVIRONMENT_SHARE_CONFIRM` deleted at CLI start) recomputed under the environment's lock; a window share never binds every interface, needs 60 s left and is rolled back if its deadline passed during the rebind; a window act never records its deadline as the share clock's value. Contract § Who may open, threat model T2/T10–T22, stated limits (same-user residual) and § Sharing. Pinned by `AE:tests/share-confirm.test.ts` 24 (each seen red; the agent check, the replay guard and the instance comparison neutralised → red), `share.test.ts`, `lifetime.test.ts`, `help.test.ts`; review (Codex) findings fixed in the same change.

## Phase 9 — A second project

- [x] **9.1 One unrelated single-repository Compose project** runs after `init` with no change to
      its Compose file.
- [x] **9.2 What `init` could not decide there** becomes a `doctor` row or a manifest field.
- [x] **9.3 Docs**: a start page, the manifest reference, "why is my environment not ready".

## Another machine — carried out of this file (the former Phase 10)

Moved unchanged, with its trigger and the owner's answer OQ-9, to
`road-to-an-environment-on-another-machine.md` on 2026-12-12 (D16). Nothing in it was dropped;
it starts there when stop rule 3 fires or the owner names an office machine.

## Phase 11 — A window of its own (owner, turn 3)

Starts when the Nexus roadmap's window phase (its Phase 2) is green, so the components exist
once and are moved, not drawn twice.

- [x] **11.1 Shared components.** The environment card, start dialog with the lifetime picker,
      overview and settings page move from `NX:gui/` into one package both windows import;
      Nexus keeps rendering them unchanged. verify: Nexus's existing view tests stay green;
      the package has no Nexus import (`check-boundaries`).
- [x] **11.2 `AE:gui/`** in the shape of `apps/agent-switch/gui/`: a small window and a tray
      that call the same CLI (`--json`), never a second engine. verify: the window shows an
      environment that the CLI started, and the CLI sees one the window started.
- [ ] **11.3 Both installed**: the two windows show the same environments and deadlines; an
      edit in one is visible in the other on its next read. Nexus stays the place where
      environments meet sessions; the own window never reads a Nexus store.
      contract part done (2026-12-13): one stand-in `agent-environment` (`packages/environment-ui/src/testing.ts`, exported as `@event4u/environment-ui/testing`: three environments, `status --json` and `lifetime <env> --extend <d> --json` as the contract says, `truthOf` = the raw JSON read with no adapter) drives each window's real adapter. `NX:gui/src/environment-both-windows.test.ts` (Nexus: `environmentStatus` → `viewOf`) and `AE:gui/src/both-windows.test.ts` (AE: `listEnvironments` → `parseStatus`, through its allowlist) each show exactly `truthOf` of the same reading — ids, states, the three deadlines; each window's Extend is the same product call (`extendArgs`, one hour; Nexus with its `environment` prefix); that call, sent to the stand-in, is in the next read of both — by composition, since no test may import both windows (`scripts/check-boundaries.mjs`), so the one shared product state is the stand-in's and the real product's own `lifetime --extend` stays covered by AE's CLI tests; a refused extend changes nothing. 4 + 4 tests, plus 4 for the stand-in (`packages/environment-ui/src/testing.test.ts`); sensitivity seen by mutation (Nexus's step to 2h and a dropped share deadline in `viewOf`: 3 red; AE's step to 2h: 1 red). The own window reads no Nexus store: `AE:gui/src/ipc.ts` calls only `environment_cli`.
      remaining: a person's look at the two installed windows side by side (open one environment in both, extend it in one, see it in the other on its next read) — see blocker `two-installed-windows`.
- [x] **11.4 Every surface for the new app**: languages (English, German), three platforms,
      stores, what the app may run, a way to remove the app and everything it made, docs.

## Blockers

### blocker: second-device

- **Status:** open
- **Owner:** the owner — a person with a second device in the company network
- **Blocks:** 0.7
- **What to do:** run `agent-environment share <env> --for 15m` on the owner's machine, open the printed address from a phone or a colleague's laptop in the same network, log in, and add what broke to the reading page § 0.7. The substitute run (a container on a separate network reaching the host's LAN address, and the second-project docker test sharing on the LAN address) is already on the reading page; it is not a second device.
- **Resolved when:** the reading page records a real second device opening a shared environment, with what broke.

### blocker: nexus-window

- **Status:** resolved (rescreen 2026-12-13): Nexus's Phase 2 is all `[x]` on main (`NX:agents/roadmaps/archive/road-to-environments-started-from-nexus.md` (done, archived 2026-12-13), 2.3 with #170), built from `packages/environment-ui`; both cards have Extend (`NX:gui/src/v3/environment-cards.tsx:51`, `AE:gui/src/App.tsx:124`). 11.3's own check is now doable.
- **Owner:** `road-to-environments-started-from-nexus` (Nexus roadmap, Phase 2)
- **Blocks:** 11.3
- **What to do:** build Nexus's window phase from `packages/environment-ui` (D15), then open the same environment in both windows, extend it in one and read it in the other.
- **Resolved when:** both windows show the same environments and deadlines and an edit in one is visible in the other on its next read.

### blocker: two-installed-windows

- **Status:** open
- **Owner:** the owner — a person with Agent Nexus and Agent Environment installed on one machine
- **Blocks:** 11.3
- **What to do:** install both apps, start one environment, open it in both windows, press Extend in one and check that the other shows the later deadline on its next read; then the other way round. Record what differed under 11.3.
- **Resolved when:** 11.3 records that look, with what differed (or "nothing").

## Acceptance criteria

| # | Criterion | Phase |
|---|---|---|
| AC-1 | Eight environments on a machine the reading page (0.8) qualifies: distinct database rows, cache keys, queued jobs, files and logins in each; a change in one tree shows only in its own. | 2, 6, 7 |
| AC-2 | `ready` is shown only after every declared edge was probed; a broken edge is named. | 2 |
| AC-3 | gps is off after a plain `up`; on and off again in a running environment; no other environment changes. | 6 |
| AC-4 | A lifetime given at `up` holds; one changed later holds; with none given the global default holds; a changed default leaves running environments alone; at the deadline the environment stops and keeps its data and address; after the retention it is gone; both are announced before they happen; all of it also after a reboot and with Nexus not installed. | 2, 3 |
| AC-5 | A second device opens a shared environment by address and port, is asked for access, and loses it at the share deadline; no database or cache port answers from the network; a `real` environment is shared only after the person's confirmation and ends at its shorter deadline. | 8 |
| AC-6 | With Nexus not installed, every command works. | 1–3 |
| AC-7 | (Nexus) — see `road-to-environments-started-from-nexus` AC-N1. | 4 |
| AC-8 | An agent starts and stops an environment through MCP and is refused sharing, `never` and removal of data. | 5 |
| AC-9 | `remove` leaves no container, volume, database, rendered file, route or slot; `doctor` lists what it does not own and deletes none of it. | 2 |
| AC-10 | A second project runs with a generated manifest. | 9 |
| AC-11 | No secret value in the state, the logs, the operation records or a tracked file. | 1, 2 |
| AC-12 | With Nexus not installed, the own window starts, extends and stops an environment; with both installed, both windows agree. | 11 |

## Stop rules

- 0.3 shows a crossing that only a change in the project can close → that change (G) comes
  before the phase that needs it; nothing is built around it.
- The manifest for the first project grows longer than the Compose file it sits beside → cut
  the schema before Phase 3.
- 0.4 shows that eight do not fit under any engine limit the owner accepts → Phase 10.1 moves
  in front of Phase 6; no further local tuning.
- A second way of starting an environment appears in Nexus or in the own window that does not
  go through the CLI → stop; the CLI is the only engine.

## Handovers

**To the project's repositories: none.** Round `inbox-2026-12-k` replaced the former list
G1–G4 of changes the project was to deliver, on the owner's word (2026-12-13):

> "Wichtig ist, dass wir an den Projekten nichts umbauen müssen. Ein Wrapper aussen drum, wie schon geplant ist ok." <!-- md-language-check: ignore -->

Every item of the measured list (reading page,
§ G1/G2) has a wrapper answer; owner of the open ones:
[`road-to-environments-that-leave-the-project-untouched`](road-to-environments-that-leave-the-project-untouched.md).

**What the wrapper does instead** (each item of the reading page's list):

| Item | What the project brings | Wrapper answer | State |
|---|---|---|---|
| G1.1 | two repositories meet over one shared external network | both repositories in one Compose project; the external network replaced by one per environment **with its aliases kept** | dropping it: built (`AE:src/compose.ts:129`); aliases lost when a service also sits on a private network — reproduced, untouched 2.2 |
| G1.2 | fixed host ports, several on all interfaces | the overlay drops `ports` | built (`compose.ts:146`) |
| G1.3 | `restart: unless-stopped` | the overlay sets `"no"` | built |
| G1.4 | `env_file: .env` in the tree is required | the rendered file mounted into the container; a tree file only when a host tool needs it and git ignores it | today written into the tree without an ignore check — untouched 1.2 |
| G1.5 | an SSH secret and `~/.ssh` in every PHP container | the overlay drops both where the runtime does not need them | untouched 1.4 |
| G1.6 | images built with a registry token; an environment never builds | a build by the wrapper with a tag per environment, the token as a build secret from the host | gated: room and name Phase 3 |
| G1.7 | a restarter with the engine socket | a switch, off by default | built |
| G1.8 | writable paths in the tree | a volume per environment per path, `HOME` set | measured working (reading page 0.2) |
| G1.9–10 | debug twins, dashboards, PDF, mail | switches, off by default | built |
| G2.1 | `/api/` used twice on one origin | the gateway puts the API under `/_api/`; the address comes from a runtime variable | measured working, no code change (reading page) |
| G2.2 | a hard-coded shortcut when the host contains `localhost` | the tenant forced by a rendered value; **required** in host mode, where `<env>.localhost` contains `localhost` | by value; room and name 1.2 |
| G2.3 | one key in two spellings | the renderer derives one value from the other | by value; the manifest must be able to say it |
| G2.4 | PHP's default session cookie; cookies ignore ports | a mounted `php.ini` addition per environment (`session.name`, strict mode) — the general `mounts` capability; host names only if that fails | untouched 1.3 and 3.2; room and name Phase 1 (gated) |
| G2.5 | cookie domain `localhost` in the example env | rendered value empty | by value |
| G2.6 | fixed allowed origins | not needed on one origin | measured |
| G2.7 | dev server proxy points at the main stack | rendered values, already variables | by value |
| G2.8 | `crypto.randomUUID()` without a fallback fails outside a secure context | `127.0.0.1` and `*.localhost` are secure contexts; in the LAN, TLS at the gateway or a stated limit | product 0.7 and OQ-J3 |
| G3 | a template database or seed | exists (reading page) | nothing to do |
| G4 | health addresses | exist (`/up`, `/health`) | nothing to do |

**Non-binding hints a project could take on its own** (never a precondition, never cited as
one): drop the `localhost` shortcut of G2.2; use the existing UUID fallback helper of G2.8.

**To agent-config (after its writer freeze, or as a change in its own repository):**

| # | Change |
|---|---|
| H1 | The rule in 5.3, and the command in the agent's list of things it may run |

**H1, ready to apply** (delivered 2026-12-12, not applied: D18). A new file in agent-config's
repository, `src/rules/environment-not-by-hand.md`, beside `docker-commands.md`:

```markdown
---
type: "auto"
tier: "3"
description: "A running copy of a project for a tree, a preview, a second instance, a stack beside the main one"
triggers:
  - keyword: "agent-environment"
  - phrase: "running copy"
  - phrase: "second instance"
  - phrase: "docker compose up"
workspaces: [engineering]
packs: [engineering-base]
collision_ok:
  "docker compose up": "a whole stack for a tree goes through agent-environment"
obligation_frequency: "per-task"
---

# Environment Not By Hand

**Iron Law.** A running copy of a project is asked for from `agent-environment` (`plan`, `up`,
`status`, `url`, `logs`, `stop`; MCP `agent-environment mcp serve`), never built by hand: no
hand-written Compose file, no fixed host port, no env file copied or read out of a container,
no shared database or cache of the main stack. Sharing, a lifetime of `never` and removal of
data are a person's act; an agent asks for them, it does not run them.

When the project has no `agent-environment.yml` yet, run `agent-environment init` and hand the
proposal to the person; do not start a stack around it.
```

And in the command list an agent may run (`agent-config`'s harness allowlist): `agent-environment`
and `agent-env` with the classes harness step 1.13 assigns.

## Deferred, each with its trigger

| Item | Trigger |
|---|---|
| A host-level gateway with a name per environment and trusted certificates | moved to `road-to-an-environment-with-its-own-room-and-name` Phase 1, gate G-name (the reference matrix's concurrent-login row fails on the path profile, or a secure context is needed) |
| Idle stop | the reading page shows running environments nobody touched for most of their lifetime |
| An agent sandbox as a place to run the environment | unattended runs on code the owner does not trust |
| A development-container file as a provider target | a named user who works in one |
| Sharing running parts between environments | 0.4 shows that eight built-state parts still do not fit |
| Secrets from a keychain or a password manager | a second machine or a second user of one manifest |
| Phase 10 (another machine, the cloud) — now `road-to-an-environment-on-another-machine` | stop rule 3, or the owner names an office machine (OQ-9) |

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| The project has more fixed assumptions than S6 lists | Phase 2 stalls | 0.2–0.3 first; G before code |
| A deadline strikes in the middle of work | lost flow, not lost data | stop keeps data and address; warning with one-step extend; `never` for a person |
| Nothing runs `sweep` (no Nexus, no call, supervisor killed) | an environment outlives its lifetime | labels on the containers; the next call enforces; stated in the docs as the limit of a product without a service |
| The engine restarts containers by their own restart policy after a reboot | an expired environment is up again | the overlay sets the restart policy; 3.6 |
| Env values are readable through the engine | a secret reaches an agent | development credentials only; forbidden-host guard; stated limit (X7) |
| A shared environment shows real customer data | a data-protection incident | data class; a person's act with a confirmation per share; 30 min share clock; access protection; never an agent (OQ-3) |
| Two environments in one browser share cookies on one host name | a login in one acts in the other | a cookie name per environment by a mounted setting (`road-to-environments-that-leave-the-project-untouched` 3.2, no project change); checked in 0.3; the concurrent-login row of `road-to-two-environments-side-by-side` 2.4 decides whether host names follow |
| The state file and the engine disagree | wrong status, wrong cleanup | labels decide what runs, the file decides what is reserved; `doctor` shows both |
| Copy at volume level does not exist on this engine | 7.2 has no fast path | 0.5 decides before anything is planned on it |
| The product grows a service | breaks "no permanent service" | the supervisor ends with the last environment; a test holds it |
| Two windows draw the same thing twice | drift between Nexus and the own window | 11.1 moves the components into one package before 11.2 |

## Surfaces

| Surface | Change |
|---|---|
| `AE:` CLI text and `--json` | all of it; snapshots pin the shapes Nexus and the own window read |
| `AE:` MCP | 5.1 |
| `AE:` stores | `store-manifest.json`: slots, environments, operations, settings, rendered env files, templates — each with a delete path |
| `AE:` docs | contract, Starlight pages (9.3) |
| `AE:` window and tray | Phase 11 |
| Nexus (all surfaces) | `road-to-environments-started-from-nexus` |
| Harness classifier | `road-to-one-harness-under-every-product` 1.13 |
| Languages | every new key in English and German |
| Platforms | macOS first (the owner's machine); Linux; Windows paths in the overlay and the home |
| Providers | none |
| The Switch bridge | none |

## Decisions

| # | Decision | Made by |
|---|---|---|
| D1 | A product of its own, `apps/agent-environment`, command `agent-environment` | owner, 2026-12-11 |
| D2 | Lifetime at start, editable, with a global default | owner, 2026-12-11 |
| D3 | Nexus reaches it only through a bridge and stores nothing | agent (T1; settles X1) |
| D4 | An environment belongs to `(project, tree)`, not to a session | agent (settles X2) |
| D5 | Compose is the first and, until Phase 10, the only provider | agent (all three drafts agree) |
| D6 | One gateway container and one port per environment, path routes | agent (settles X3, X4) |
| D7 | Three clocks; the lifetime stops, the retention removes | agent (settles X9) |
| D8 | `sweep` with three callers; no permanent service | agent |
| D9 | Values rendered outside the trees; the rendered files are the one declared store that may hold a secret | agent (settles X6, X7) |
| D10 | Shared database server with a database per environment; a cache container per environment | agent (settles X8), confirmed or overturned by 0.4–0.5 |
| D11 | Opening is a person's act | agent (the existing Nexus rule) |
| D12 | A window of its own, after Nexus's, from shared components | owner, 2026-12-11 (turn 3; order OQ-10) |
| D13 | The manifest lives in the project's environment repository (`<project>-environment`) | owner, 2026-12-11 (OQ-4) |
| D14 | `real` data may be shared, by a person, with a confirmation per share | owner, 2026-12-11 (OQ-3) |
| D15 | 11.1 inverted: the components are born in a shared package that the own window imports and Nexus's window phase consumes, instead of being drawn in Nexus first and moved. Checked first: Nexus has no environment UI yet, and both windows use the same stack (React 18, Tauri 2, Vite) | council, 2026-12-12 (both members) |
| D16 | Phase 10 carried into its own roadmap, `road-to-an-environment-on-another-machine` (`later/` is gitignored at this root, so a move there would untrack it) | panel of 10, 2026-12-12 (9 for, 1 for leaving it open) |
| D17 | 5.2 is done by landing harness step 1.13 in the same change, after the command surface is final; a row looser than the default would halt to the owner | panel of 10, 2026-12-12 (9 for, 1 against); council split 1:1 |
| D18 | 5.3 is a delivered, ready-to-apply handover, not an applied rule: agent-config is not edited from here | council, 2026-12-12 (both members) |

## Owner answers (2026-12-11, asked one per turn)

| # | Question | Answer | Lands in |
|---|---|---|---|
| OQ-1 | Built-in defaults for the three clocks | lifetime 8 h, retention 7 days, share 2 h, warning 15 min (as recommended); still replaced by measured values if 0.8 argues for it | 3.2 |
| OQ-2 | What the lifetime does when it runs out | stop and keep data, slot and address; removal is the retention's job | D7, 3.1 |
| OQ-3 | May an environment with real customer data be shared in the network | **yes, with a confirmation per share** by a person, never an agent; the share clock for `real` is 30 min (agent's call, from the owner's "shorter deadline") | X10, 8.2, AC-5 |
| OQ-4 | Where the manifest lives | **in an environment repository per project (`<project>-environment`)**, the default for everything platform-related — its own roadmap, `road-to-an-environment-repository-per-project` | How it works, 1.5 |
| OQ-5 | Names | alias `agent-env`; manifest `agent-environment.yml` | 1.1 |
| OQ-6 | Memory for the container engine | decided on the reading page after Phase 0 | 0.4, 0.8 |
| OQ-7 | May an agent extend a lifetime | yes, up to the project's maximum; never to `never`; without a maximum, once by the default lifetime | 3.7, 5.1 |
| OQ-8 | Wall clock or awake time | wall clock | 3.2 |
| OQ-9 | Phase 10.1 earlier | only if Phase 0 says so (stop rule 3) | Phase 10 |
| OQ-10 | When the own window comes | after Nexus's window | Phase 11 |
| OQ-11 | Start with a session on its own | on request only (button, CLI, an agent through MCP) | Nexus 5.1 |

## Estate reconciliation

At `ca7462b08`: `grep -rIl -i -E "docker compose|compose\.ya?ml|stack up|agent-environment|worktreeinclude"`
over `NX:src`, `apps/agent-switch/src`, `packages`, `docs`, `agents` and `NX:agents`
(`*.ts`, `*.md`, `*.json`) returns `NX:src/start-choice.ts` and `NX:src/worktrees.ts`
(`.worktreeinclude`), `packages/harness/src/classify.ts` and its vendored copy and corpus (the
docker rows, T7), `NX:src/commands/needs.ts`, `agents/plan/17-worktrees-and-ship.md` and
`road-to-a-tree-of-its-own-and-one-step-to-ship.md` (`.worktreeinclude`). Re-run by the round
with `agent-environment|running copy|preview gateway|environment lifetime|stack up` over every
roadmap folder: no hit. No roadmap owns a running copy of a project, a slot, a gateway or a
lifetime. The touching roadmaps are named in `relates`; the three steps this round added to them
(harness 1.13, spawn 1.5, tree 4.6) are the only overlap, and each is owned there, not here.
