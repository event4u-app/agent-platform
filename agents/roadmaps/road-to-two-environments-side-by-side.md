---
complexity: structural
status: open
tree_pin: 9e52c1cd9c
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: amends
    note: "Its Phase 0 measured one environment by hand on the owner's project; this file proves two side by side, first on fixture projects the platform brings, then on a real project left unchanged."
  - slug: road-to-an-environment-that-says-what-it-runs
    relation: depends-on
    note: "Gate G-pair counts only once `verified`, the source record and the capacity reading of that file exist (its Phases 1–3)."
  - slug: road-to-environments-that-leave-the-project-untouched
    relation: depends-on
    note: "The fixtures here are that file's acceptance instrument; the matrix needs its transform fixes (2.1–2.2), mounts (1.3) and named actions (3.1)."
  - slug: road-to-an-environment-with-its-own-room-and-name
    relation: informs
    note: "The matrix (2.4) is the deciding test for host names; the engine spike and the mode comparison (2.2–2.3) decide whether its engine tier is built."
---

# Road to two environments side by side

> **Source:** `agents/tmp.old/inbox-2026-12-j/` (round `-j`, the first version of this file) and
> `agents/tmp.old/inbox-2026-12-k/` (round `-k`, 2026-12-13, which made it generic). Plans:
> [`27`](../plan/27-an-environment-with-its-own-room-and-name.md),
> [`28`](../plan/28-environments-that-leave-the-project-untouched.md).
>
> **Arrivals:** 2 — latest `inbox-2026-12-k` (2026-12-13); earlier: `inbox-2026-12-j`
> (codenames only). Round `-k` removed every step that changed the owner's project or used the
> external reference tool: the upstream guard (old 0.4) and its owner question OQ-J1, upstream
> tickets per setup fault (old 1.1), the reference tool as a control group (old 2.1) and OQ-J2.
> The project-specific data-loss check (old 0.1) became the generic collision check of
> `road-to-environments-that-leave-the-project-untouched` 3.3, which needs no credentials and no
> database query (and so no answer to whether one database flavour knows `@@server_uuid`).
>
> **Pin:** `main@9e52c1cd9c`. `AE:` = `apps/agent-environment/`, `PL:` = repository root.

## Goal

Two developers open the same project on two branches. Each sees their own change and their own
test data; logging out in one leaves the other logged in; a job started in A runs once, in A;
removing A leaves B untouched. Proven first on two fixture projects the platform brings, in CI
against a real engine, then on two machines, then on a real project **left unchanged**.

## Constraints (acceptance floor)

- No project is changed for this file, the fixtures included: they carry nothing specific to
  Agent Environment; the test driver and every expectation live outside them.
- Tests use synthetic data only. No step runs a destructive migration or a seed against a
  database it has not proven to be its own.
- No external tool is installed, compared against or required.
- Standalone first: the second-machine acceptance installs only Agent Environment and its
  stated runtime requirements; Nexus and MCP then read the same state.
- The owner's answer of 2026-12-11 stands: a person may share an environment with real data, one
  confirmation per share. Acceptance here runs on synthetic data.

## Non-goals

- Changing, patching or ticketing any project repository.
- Host routing, a wrapper, an engine per environment as products — `road-to-an-environment-with-its-own-room-and-name`, each gated on this file.

## Decisions

| ID | Decision | By | Why | Revisit if |
|---|---|---|---|---|
| R2 | Setup faults found on first start are tested one by one; each gets a wrapper answer or a named limit, never an upstream ticket | round `-j` council D4 (b), narrowed by the owner 2026-12-13 | the project is not changed | — |
| R3 | Named actions before any file in a tree (now `road-to-environments-that-leave-the-project-untouched` 3.1) | round `-j` council D2 (c) | — | the room file's gate fires |
| R4 | An inventory of what the shared-engine mode cannot keep (2.1), then a time-boxed engine spike with pass/fail declared before it runs (2.2), whatever the inventory finds; a cost comparison only once both modes are credible (2.3); the engine tier as a product stays gated (room file Phase 4) | council K2, 2026-12-13: both seats for inventory first, a bounded spike and no per-project promise before results; split on whether the spike waits for a gap. Chair: it does not, because the owner named separate main containers as the way — leaving the mode untested would decide against the owner without telling them. Dissent (seat B): prototype only on a concrete gap | the owner's expectation is tested, at a bounded cost | the spike fails its pass criteria, or the inventory shows no gap and the spike shows no fidelity gain |
| R5 | The real project is a touchstone after the fixtures, never the gate; a failure there becomes a wrapper fix or a named limit | agent, from both final drafts | the owner's project stays unchanged and is not an acceptance dependency | — |

## Phase 0 — Fixture projects the platform brings

- [x] **0.1 Project A.** A small HTTP frontend, an API, a database and a worker in plain Compose.
      Two variants for the negative tests: one answers 404 at the expected path, one answers 200
      from the wrong service (`AE:src/probe.ts:21` accepts both today).
      done (2026-12-13): `AE:tests/fixtures/project-a` with both variants; the driver tells them apart, AE still calls them `ready` (F6, `todo` until the truth file's 2.2) — `PL:docs/evidence/environment-pair-reading.md` § Phase 0.
- [x] **0.2 Project B.** Two repositories, a nested module, fixed service names, a deliberately
      shared external test network plus a private network, a service alias on the shared network,
      local config files, a nested start command, a build and live reload; a PHP part with the
      default session cookie and a Node part with a dev server proxying to a fixed address. The
      shared test network is created by the test and belongs only to it.
      done (2026-12-13): `AE:tests/fixtures/project-b` + `project-b-shared` (cloned to `modules/shared` by the driver); network, alias, local config, nested start, two builds, `node --watch`, PHP session — reading page § Phase 0.
- [x] **0.3 In CI against a real engine.** Both fixtures start under Agent Environment on a Linux
      runner; the fingerprint test of the untouched file (1.1) runs before and after.
      done (2026-12-13): `PL:.github/workflows/environment-engine.yml` runs `AE:tests/pair-project-{a,b}.test.ts` with the fingerprint (`AE:tests/tree-fingerprint.ts`) before, during and after; A is clean, B's mount-point stub (F2) runs as a `todo` until untouched 2.1.
- [x] **0.4 Reproduced defects as fixtures.** The two defects reproduced in round `-k`
      (nested-repository order, lost alias) are cases of Project B; the forbidden-host refusal is
      proven against a decoy main stack started by the test.
      done (2026-12-13): both defects are `todo` cases of `AE:tests/pair-project-b.test.ts` (F2/U5 wider than first written, F3/U6); the refusal and the decoy's unreachability by name are asserted, by address on Linux only (F4).

## Phase 1 — A first start survives

- [x] **1.1 Synthetic first start.** Empty volume, test profile: setup runs once; a second start
      on the existing volume works too. Every fault on the way is recorded on the reading page
      with a wrapper answer or a named limit (R2).
      done (2026-12-13): project A sets up once, keeps its data over stop/start and remove/up (`AE:tests/pair-project-a.test.ts`); faults F1–F6 with their answers on the reading page § Phase 1.
- [x] **1.2 Setup, start, check, repair are four acts.** A normal `up` never repeats the whole
      setup; a failed component is repaired by name, the others stay; no re-seed without a stated
      reason. After an abort between reservation and start, during setup, and after setup, a
      reopen continues from its own state; an unclear data initialisation is checked, never run
      blindly a second time.
      open (2026-12-13): what holds is measured — a second `up`/`start` repeats no setup and keeps the data (1.1's test). What is missing is product work in the `up` pipeline (`AE:src/environment.ts` `runUp`): repair of one service by name, and resume after an abort at reservation, data or start, with fault-injection tests at each step. It changes the module lanes A and B are editing now, so it waits for them to land.
      done (2026-12-14): the record carries `progress` (acts finished, `from` = the start cut off) and `copying` (a copy begun); a reopen continues on the same slot, says `resume`, copies nothing twice, checks a cut-off copy (`DatabaseStrategy.whole`: Postgres atomic; MySQL/MariaDB tables, extras, row counts, `CHECKSUM TABLE`) and keeps it or makes it again with the reason; an unfinished template build is dropped with its reason. `repair [<env>] <service>` (CLI, `--json`, MCP `environment_repair`) recreates one part, the others and the data stay, and probes again. Fault injection at reservation, during the copy, right after it, during the template build and after data in `AE:tests/resume-repair.test.ts` (8, each seen red, sensitivity shown by neutralising the check, the resume line and `--no-deps`); repair on the real engine in `AE:tests/pair-project-a.test.ts` (one container recreated, `setup_runs` stays 1, data kept); the check on real MariaDB in `AE:tests/docker-data.test.ts` (whole copy whole; same count, other rows and a missing row not whole); contract `AE:docs/contracts/environment.md` § A start cut off, § Repair one part.
- [x] **1.3 Repair where a person looks.** The window (`AE:gui/`, its CLI allowlist) and Nexus's environment card offer `repair` for a part whose link is broken, through the CLI's `--json` answer; every visible text in en and de.
      open (2026-12-14): the CLI, `--json` and MCP carry it (1.2); no graphical surface offers it yet. Nexus's environment files are being edited by another lane, so this waits for it.
      done (2026-12-14): the shared card (`packages/environment-ui` `EnvironmentCard`) lists the broken links and, while the environment runs, offers "Repair <part>" for each part at either end of one (`brokenLinkParts`); en and de. Agent Environment's window calls `repair <env> <service> --machine <m> --json` (allowlist shape `repair`, class `SERVICE`, main window only) and reads again; Nexus passes `agent-nexus environment repair [<env>] <service> [--machine] [--json]` on (35 min wait, above the engine's 30) with GUI shape `env-repair`, and its card repairs through the adapter's act (busy, refusal notice, refresh). The tray and the pet show no links and offer nothing. Tests: `packages/environment-ui/src/components/collisions-repair.test.tsx`, `AE:gui/src/App.test.tsx`, `AE:gui/src/cli-allowlist.test.ts` + cases, `NX:tests/environment-cli.test.ts`, `NX:tests/environment-bridge.test.ts`, `NX:gui/src/ipc-environment-repair.test.ts`, `NX:gui/src/v3/environment-cards.test.tsx`, `NX:gui/src/cli-allowlist.test.ts` + cases; docs `NX:starlight/…/guides/environments.mdx`, `reference/cli.mdx`, `AE:gui/README.md`, `AE:docs/contracts/environment.md` § The window.
- [x] **1.4 A start cut off on the real engine.** The cut-off cases of 1.2 proven against a real engine: the start's process killed during `create` and during a MariaDB copy (fixture with a data server), the reopen continuing on the same slot with the copy checked.
      open (2026-12-14): 1.2 proves them on the fake engine, where the cut is exact; on the real engine the kill point is a timing, so the test needs a hold point the engine waits on.
      done (2026-12-14): `AE:tests/cut-real-engine.test.ts` (AE_DOCKER_TESTS=1, in the `environment-engine` workflow) starts `up` in a process of its own (`AE:tests/cut-runner.ts`, test-only: the real DockerEngine held at a named engine call, no docker command running there) and kills it with SIGKILL during `create` (after Compose made the containers), during a MariaDB 11 copy (empty, and with the table and one of its two rows put in by the test at the hold point) and right after it; the reopen continues on the same slot with one reservation, says `resume`, and checks the copy (not whole → made again with the reason; whole → kept, the table's create time unchanged). Sensitivity shown by ignoring the cut in `begin` (the cut-off cases red) and by inverting the copy check (every copy case red). Found and fixed on the way: fault F7 on the reading page — a second start of an environment with a data server failed at `create` (`network … has active endpoints`, the deadline label makes Compose recreate the network), also on plain `stop` → `start`; every start now lets the servers and the joins leave each network Compose makes again before it creates (a kept network keeps them), joins exactly those again when the create or a join fails, and records a join before making it (red first on the real engine and on the FakeEngine in `AE:tests/resume-repair.test.ts`, `AE:tests/switches-data.test.ts`); contract `AE:docs/contracts/environment.md` § A start cut off.
- [x] **1.5 A start killed while a docker command runs.** The process running a start is killed while its `docker compose` or its MariaDB client still runs; that command outlives it and may still run when the next start begins. The reopen waits for it or refuses with the reason, never runs a second command against the same Compose project or database at the same time; proven on the real engine with the command held running (a fixture image or SQL that blocks until the test releases it), not by timing.
      open (2026-12-14): 1.4 cuts at engine-call boundaries on purpose (no docker command runs at its hold points), so the state the reopen meets is exact; a command in flight was named by its review (Codex, 2026-12-14) and is not covered.
      done (2026-12-14): every docker command a run makes is recorded under the home (`commands/`, written before the spawn, its pid as it spawns, removed when it returns; `AE:src/in-flight.ts`, wired once in `main`, so CLI, `--json`, MCP and the windows are covered). A record whose owner is gone while its pid is still that process (alive and, on macOS/Linux, begun no later than the record) is a command left running; it belongs to the environment whose Compose project (`-p`) or database (whole word) it names. A start waits for those (`wait` event per command), the template build for one naming its template, and a copy marked in `copying` for a client in the server container whose command line names the database (read from `/proc` there; the client outlives its `docker exec`); past the time the command was given it refuses with the reason (`failed`, the cut-off start's progress put back, `copying` kept), and stop/remove/switch/repair/share/lifetime/reset refuse at once (exit 3), on a recorded command or a client in the container; ending a share is never held back. Commands on the terminal are recorded too (30 min); an unreadable server process list is said, not taken as "no client"; `remove --data` drops a database a cut-off start only began to copy; a record without a pid is the live process running exactly its arguments, or nothing (macOS/Linux). FakeEngine, exact: `AE:tests/left-running.test.ts` (12: a record without a pid resolved by its arguments, wait then go on, refuse past the time with stop/remove/repair refused and the cut resumable, a client in the container waited for and refused past the time, remove --data/reset/stop refused on a client, another tree's start waiting for a template build, a terminal command recorded, an unreadable process list said, unreadable records removed, whole-word names, a reused pid). Real engine: `AE:tests/cut-real-engine.test.ts` (4: the start killed while its MariaDB copy waits on a table lock the test holds, with the `docker exec` alive, with it killed too, and with the reopen two hours on (refused, nothing run); and while its template build's seed waits on a user lock the test holds; the reopen waits, only the held statement runs, and after the release it goes on and keeps the copy the command finished). Each seen red by neutralising its check (the start's wait, the acts' refusal, the container read, the template wait, the recording, the pid and age checks, the terminal recording, the unreadable line, the record cleanup; on the real engine the start's wait and the container read). Codex review: 2 passes, 5 findings, all fixed with tests. Found on the way: `AE:tests/docker.test.ts` (not in CI) expected a home without the capacity log every start writes since 3.5 — expectation updated. Contract `AE:docs/contracts/environment.md` § A command left running.
- [x] **1.6 A template build whose Compose client died while its seed runs on.** A group kill (a terminal's interrupt) or a broken pipe ends the `docker compose run` client of a template build while its seed container keeps writing to the template; the client's record is gone and the seed connects over the network, so neither 1.5 check sees it, and the next build may drop the template under it. Wait for (or refuse on) a running one-off container of the build service that was given that template, proven on the real engine with the client killed and the seed held by a lock.
      open (2026-12-14): found while closing 1.5; 1.5's records cover the client while it lives.
      done (2026-12-15): the engine is asked, not the records: a running one-off container (Compose's `oneoff` label, `docker ps` then `docker inspect`) outlives any kill of its client, so the template build waits, under the template lock and in 1.5's wait, for one of the build service given `<database_key>=<template>` in any Compose project (`AE:src/template.ts` `seedsOn`, `AE:src/in-flight.ts` `runningOneOffs`), and a start waits before it acts for every one-off running in its own Compose project (its create makes the project's network again, which a container on it refuses: found on the real engine, `has active endpoints`); each is given 30 minutes from its start, then refused on (`docker rm -f <name>`); stop/remove/switch/repair/share/lifetime/reset refuse at once (exit 3), reset also on the template's seed. A failed listing is not taken as none. FakeEngine, exact (a build cut off before it answers leaves its seed container running): `AE:tests/left-running.test.ts` (3: another tree's start waits for the seed and builds once it ended; a reopen past its time refuses before it acts, stop and remove refuse; reset refuses), the 1.5 template case now waits for the record and the seed. Real engine: `AE:tests/cut-real-engine.test.ts` (the start's process and its `docker compose run` client killed while the seed waits on a user lock the test holds; the seed runs on, a reopen two hours on refuses and runs nothing, a reopen waits and after the release builds the template again). Each seen red by neutralising its check (the build's seed check, the start's one-off wait, the acts' refusal; on the real engine the start's wait: `create` failed on the network). Codex review: 2 passes, 4 findings (an inspect answer that is malformed, leaves a listed container out unexplained, exits non-zero with every row there, or gives a running row without its name, labels or env, was trusted), fixed with a test (`1.6 review`, red first, sensitivity shown). Found on the way: a start now also asks `docker ps` before it acts (`AE:tests/units.test.ts` expectation updated), and the 1.2 build cut in `AE:tests/resume-repair.test.ts` ends its seed. Contract `AE:docs/contracts/environment.md` § A seed whose client died.

## Phase 2 — Two side by side

- [x] **2.1 Inventory first.** After the transform fixes of
      `road-to-environments-that-leave-the-project-untouched` (2.1–2.2), list per fixture and for
      the owner's project (read only) what the shared-engine mode cannot keep as written: engine
      socket mounts, `network_mode: host`, fixed container names a script relies on, volumes
      shared with another stack, networks expected outside the stack, setup steps that start
      containers themselves. One row per feature: kept, kept by the overlay, or a gap.
      open (2026-12-13): the inventory is taken (reading page § 2.1: A 0 gaps, B 3, consumer 7 manifest/source + 2 build gaps), before untouched 2.1–2.2 on purpose (K2 order); the step's condition "after the transform fixes" is not met yet, so B's three rows are re-read when those land and the step is ticked then. Found: the overlay passes `~/.ssh`, secret files and a socket mount through (untouched 1.4).
      done (2026-12-15): re-read after untouched 2.1–2.2 (and 1.4), reading page § 2.1. Fixture B on the real engine: the external network and alias `backend` are kept; the nested module still came from the shop's tree (Compose resolves `./modules/shared` against the tree, `retarget` kept every path already in a tree) — fixed: a path in a tree counts as the same place in its main checkout, so the nested repository's tree is mounted (`AE:tests/untouched.test.ts`, red first; `AE:tests/pair-project-b.test.ts` on the engine: its four `todo` cases are plain assertions now, plus the outside network name never created; each seen red with the fix neutralised). A 0 gaps, B 0 (1 input gap, `local.ini`). Consumer, on a replica through the real `docker compose config`: the external network is kept, `~/.ssh` and build secrets dropped; four path gaps measured — two repositories' files in one Compose project resolve against one tree, `../sibling` lands in `<repo>/.worktrees/` (now refused instead of a folder made in the main checkout, `AE:tests/untouched.test.ts`, red first), a bind source given by a variable is read as a named volume, a secret file named by a variable gets the tree prefixed — open as `road-to-environments-that-leave-the-project-untouched` 2.4. Contract `AE:docs/contracts/environment.md` § overlay, `AE:docs/manifest.md`.
- [ ] **2.2 The engine spike, time-boxed.** Separate main containers were the owner's own
      expectation, so the mode is tried, not left to a gate nobody measures. Declared before it
      runs: a time-box of three working days; the subjects (fixture B and the owner's project,
      both unchanged); pass = the unmodified Compose files start inside a nested engine on the
      machine model's simulated machine, the services reach each other, two such environments run
      with identical inner names and ports, removing A leaves B working; resource accounting read
      at the main container's cgroup (an inner engine reported 0 B per container); teardown leaves
      nothing. Result and the inventory's gaps it closes on the reading page.
      open (2026-12-13): declared and committed before the run (reading page § 2.2); project B passes P1–P6 in two simulated machines on the owner's Mac (`AE:tests/pair-engine-spike.test.ts`); the consumer subject needs the owner's registry token, `.env` and SSH key file — a run on the owner's machine inside the time-box (until 2026-12-16) decides the verdict.
- [ ] **2.3 Two modes compared — only when both are credible.** When 2.2 passed: the same stack
      with the same sources and data in both modes, 1, 2 and 4 instances; memory at rest and at the
      build peak, CPU, extra disk, time to a usable preview (cold and warm), leftovers after
      `remove`. Equal function → the cheaper mode wins; better compatibility may win for a project
      despite cost; more than twice the disk → only on explicit choice. No per-project mode is
      offered before this verdict.
- [x] **2.4 The matrix, automated.** Two environments, A and B: routes · test data with its own
      markers · two logins in **one** browser context at the same time (the deciding test for host
      names) · logout in A leaves B · a job from A runs once, in A · a change only in A's tree
      shows only in A (also deletes and renames) · a switch off → on → off · restart · `remove A`
      while B runs · a hand-started copy of B beside A is reported by the collision check · the
      frontend connections (browser → web → login, browser → API, dev server → API, API → DB,
      cache, queue, files, mail) · one deliberately wrong connection that must fail `verified`.
      open (2026-12-13): automated in `AE:tests/pair-matrix.test.ts`, in the CI job. Pass on project A: routes, data markers, a job once in A, edit/delete/rename, switch, restart, `remove A`, browser → web/API, API/worker → database. The collision check runs (2026-12-14: a hand-started copy counts as a holder of its own, untouched 3.3). `todo`: the concurrent login on B (fails as predicted; untouched 3.2 / room file), dev server → API (F3, untouched 2.2), the wrong connection failing `verified` (A's variants, truth 2.2). Missing: cache, queue, files and mail rows — neither fixture has those parts yet. Reading page § 2.4.
      open (2026-12-15): every row passes on the real engine but the concurrent login (16 pass, 2 `todo` in `AE:tests/pair-matrix.test.ts`, owner's Mac). New: dev server → API on project B (each dev server answers from its own tree, untouched 2.2 holds); cache, queue → worker, files and mail on project B from its new `compose.services.yaml` (Redis cache and queue, a PHP worker, an `uploads` volume, Mailpit), merged only by the matrix manifest; the wrong connection: with checks in project A's manifest both broken variants end `degraded`, `verified.ok: false` (`AE:tests/pair-project-a.test.ts`, no longer `todo`), the working one `verified`. Each new row seen red with its isolation neutralised (B wired to A's services by address, one shared volume; the API check without its marker). Found and fixed: a check was asked once, so PostgREST's 503 while loading its schema turned a healthy start `degraded`; a "not yet" answer is now asked again within the check's timeout (`AE:tests/checks.test.ts`, red first; `AE:docs/manifest.md` § checks). Still held: two logins in one browser context and logout in A leaves B (untouched 3.2 / room file). Reading page § 2.4.
      done (2026-12-15): untouched 3.2 landed — the matrix manifest mounts a session cookie name per environment into project B's PHP, so two logins in one browser context hold and a logout in A leaves B, logged in browser → web → login through each environment's dev server (the fixture's dev server now passes `Set-Cookie` back); the collision row's "copy of B beside A" is a hand-started container with B's alias `api` on B's network; 18 pass, no `todo` on the owner's Mac, and the CI job runs the file. Room-file host names stay the answer where an application hard-codes its cookie name. Reading page § 2.4.
- [x] **2.5 Measurement rules.** Per run: machine, engine limit, base load, profile, commit per
      repository, image IDs, data class, cache cold or warm, time to `verified`, memory peak, disk
      delta, leftovers after `remove`. Ten paired runs per core profile in alternating order;
      median and maximum; no p95 from ten runs.
      done (2026-12-13): the rules are code (`AE:tests/pair-measure.ts` + test; runner `AE:tests/pair-measure-run.test.ts`); ten paired runs each of `notes` and `shop` on the owner's Mac under heavy foreign load, records in `PL:docs/evidence/environment-pair-runs-2026-12-13.jsonl`, table on the reading page § 2.5. Time is to `ready` until `verified` exists (truth 2.2), named in every record.
- [ ] **2.6 Gate G-pair.** 2.4 passes on both fixtures in CI and on two machines (the owner's Mac
      and one machine of the machine model) with `road-to-an-environment-that-says-what-it-runs`
      Phases 1–3 in place. The result names which room-file gates fired.

## Phase 3 — A real project, unchanged

- [ ] **3.1 The touchstone.** The same matrix once, by hand, on the owner's own project and
      machine: project unchanged, synthetic data, Agent Environment's own start (never the
      project's start target). A failing row becomes a wrapper fix in this estate or a named
      limit on the reading page, never a project patch (R5).

## Phase 4 — How many

- [ ] **4.1 Profiles for "eight".** From 2.3 and 2.5: how many environments fit with two in
      `watch` and the rest on built assets, with and without workers, per mode and per measured
      engine; a mixed-load run of six previews and two active watch environments; eight fully
      active stacks qualified separately. Published as a table on the reading page. Which mix
      counts as "eight" is OQ-J5. No hardware upgrade is assumed.
      council 2026-12-15 (subscription seats, 2 of 2 present, neutral prompt; local record `agents/runtime/council/responses/q1215-gates.md` G3, prompt `agents/runtime/council/q1215-gates-prompt.md`): **split.** One seat picks option 1 (six previews and two in `watch`, fixed before the data so the target is not fitted to the result); the other picks option 3 (decide after 4.1). The table's recommendation, 3, stays the working default; it does not block 4.1, which measures every mix either way. Revisit with 4.1's table.

## Acceptance criteria

- AC-1 Both fixtures start, pass the matrix and leave the fingerprint unchanged, in CI.
- AC-2 No Agent Environment start can reach a forbidden host or a network outside its environment.
- AC-3 2.4 passes on two machines, including the concurrent-login row.
- AC-4 2.1 and 2.2 have a recorded result; 2.3 a verdict per mode, including the cases a mode does not support.

## Stop rules

1. Wrong revision, foreign test data, a job in the wrong environment, lost work or a falsely
   green required check → the stage stops for new starts at once.
2. Any change to a project file during a run (fingerprint test) → the run is void.
3. Nothing here touches a main checkout or its data; `remove` removes only what the run created.

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| The fixtures miss a case the real project has | green in CI, red at the touchstone | 3.1 records the case and turns it into a fixture case |
| The second machine differs in engine limit | numbers not comparable | 2.5 records the limit; compare per machine, never pooled |
| A nested engine reports 0 B per container (seen on a simulated machine) | capacity of that mode unreadable | the truth file's 3.1 reports `unknown`; the mode's cost is measured from the outer engine |
| CI runners lack nested virtualisation | the engine mode cannot run in CI | that mode runs on the machine model's test host; CI covers the shared-engine mode |

## Surfaces

| Surface | Change |
|---|---|
| CI | a job with a real engine for both fixtures |
| Docs | reading page (2.1–2.3, 2.5, 3.1, 4.1), fixture README |
| CLI, MCP, Nexus, windows | none new here — the actions and warnings are the untouched file's |

**Way out:** the fixtures are test data in this repository; the CI job is removed with them;
the reading page is evidence, nothing to remove.

## Owner decisions

| ID | Question | Options | Recommendation |
|---|---|---|---|
| OQ-J5 | "Eight": eight previews, or eight fully active development stacks? | 1 six previews and two in `watch` · 2 eight in `watch` · 3 decide after 4.1 | 3 |

Dropped in round `-k`: OQ-J1 (a guard in the owner's project) and OQ-J2 (the reference tool's
author) — both would change or use something outside the platform.

## Estate reconciliation

- Rewritten in place (round `-k`), renamed from the round `-j` slug that named the owner's
  project; all links follow.
- Moved out: named actions and the warning to `road-to-environments-that-leave-the-project-untouched`
  (3.1, 3.3).
- Searched before writing: `grep -rlF -e "fixture project" -e "mode comparison" -e "side by side"
  -- agents/roadmaps/*.md agents/roadmaps/later agents/roadmaps/stubs` — only this file and the
  room file's references to it.
- Not created: an upstream patch, a ticket, a control group with another tool.
