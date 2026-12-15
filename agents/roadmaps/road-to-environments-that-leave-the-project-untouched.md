---
complexity: structural
status: open
tree_pin: 9e52c1cd9c
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: amends
    note: "Its handover list G1–G4 'to the project's repositories' is replaced by 'What the wrapper does' (round inbox-2026-12-k); the open wrapper answers are owned here."
  - slug: road-to-an-environment-that-says-what-it-runs
    relation: informs
    note: "Its source record (Phase 1) names which tree runs; this file makes sure the transform that maps a tree into the containers is unambiguous (2.1) and the project's own wiring survives it (2.2–2.3)."
  - slug: road-to-two-environments-side-by-side
    relation: informs
    note: "Its fixture projects and matrix are the acceptance instrument for this file's fingerprint test (1.1), mounts (1.2–1.3) and named actions (3.1)."
  - slug: road-to-an-environment-with-its-own-room-and-name
    relation: informs
    note: "Its wrapper (Phase 2) lives outside the tree because of the floor stated here; its host names come only when the session separation by mounts (3.2) fails."
  - slug: road-to-an-environment-repository-per-project
    relation: amends
    note: "The manifest may also live outside every repository, as a profile of the platform (4.1); an environment repository stays possible and optional."
---

# Road to environments that leave the project untouched

> **Source:** `agents/tmp.old/inbox-2026-12-k/` (round `inbox-2026-12-k`, 2026-12-13): an owner
> transcript reviewing PR #199 with two assistants, and two supplied final drafts (a "project
> untouched" master v3 and a "zero change" v6), each three loops deep. The external reference
> tool of round `-j` stays a source of ideas only; it is named once, encrypted, in round `-j`'s
> intake note. Plan: [`28`](../plan/28-environments-that-leave-the-project-untouched.md).
>
> **Pin:** `main@9e52c1cd9c`. `AE:` = `apps/agent-environment/`, `PL:` = repository root.
> Two code findings were reproduced in this round, offline, on AE compiled from the pin with
> synthetic input (no Docker): 2.1 and 2.2.
>
> **Owner, 2026-12-13, the constraint this file serves:**
>
> > "Ich will ja weder [das Projekt] umbauen, noch [das Vergleichswerkzeug] nutzen. Ich will nur wissen was wir nutzen und bei uns einbauen können" <!-- md-language-check: ignore -->
> >
> > "Wichtig ist, dass wir an den Projekten nichts umbauen müssen. Ein Wrapper aussen drum, wie schon geplant ist ok. Aber wir wollen ja die eigentlichen Projekte nicht mehr verändern als nötig." <!-- md-language-check: ignore -->

## Goal

A developer keeps developing and running a project exactly as before. Agent Environment starts
any number of copies of it from its trees **without a change to a tracked file of the project,
without a file in the tree that `git status` would show, and without a request to the project's
maintainers**. Everything an environment needs — the overlay, rendered values, mounted files,
named actions, the profile — lives outside the project.

## Constraints (acceptance floor)

- **Allowed (the wrapper):** an overlay outside the tree; rendered values as `env_file` from
  the home; files mounted into a container; commands and arguments the wrapper calls; a volume
  per environment.
- **Not allowed:** a change to a versioned file of a project; a new versioned file; overwriting
  or shadowing a project's Makefile; a commit, PR or ticket to a project repository as a
  precondition; a file in the tree that `git status` shows as new or changed.
- A step that turns out to need a project change stops and is re-planned as a wrapper answer or
  filed as a non-binding hint (stop rule 1). A non-binding hint is never cited as a precondition.
- Framework-neutral: every capability works for PHP, Node, Python, Ruby and Go projects alike;
  what applies to one language is a documentation example, never a feature of its own.
- Every surface: CLI text, `--json`, MCP, Agent Environment's window, Nexus, local and remote
  machines (AGENTS.md § Every surface).
- No dependency on any external tool; the external reference stays a source of ideas.

## Non-goals

- Making a hand-started stack safe. What someone starts in a tree past Agent Environment runs in
  whatever network the project declares; this file **detects and warns** (3.3) and offers the
  easier way (3.1), it never changes the project to prevent it.
- Patching an application's source automatically. A wanted project change is a separate task.
- Replacing the Compose files as the source of the topology.

## What the drafts claim and what holds at `9e52c1cd9c`

| # | Claim | Status | Evidence |
|---|---|---|---|
| U1 | Environments AE starts already drop external networks and attach to a project-owned network | **holds** | `AE:src/compose.ts:128-170` |
| U2 | AE writes rendered files into the tree under a hash guard and does not ask git whether they are ignored | **holds** — no `check-ignore` anywhere in AE | `AE:src/render.ts:192-240` |
| U3 | The manifest has no key to mount arbitrary rendered files | **holds** — top-level keys listed, no `mounts` | `AE:src/manifest.ts:332` |
| U4 | None of the 18 items of the measured handover list needs a project change | **holds** item by item | product roadmap § Handovers, reading page § G1/G2 |
| U5 | With nested repositories, the tree a bind source maps to depends on key order | **reproduced** — `/src/lib/x` → `/trees/a/lib/x` or `/trees/b/x` | `AE:src/compose.ts:83-90` (`retarget`) |
| U6 | Removing an external network loses an alias when a service also sits on a private network | **reproduced** — web ends on `default`, api on `private` only, alias `backend` gone; the two no longer meet | `AE:src/compose.ts:129, 162-168` |
| U7 | Several DNS answers for one name can be legitimate replicas | **holds** (Compose scaling) — a collision is one alias from **more than one Compose project** | v6, Compose docs |
| U8 | `ship` refuses an absolute repository path and needs the manifest's folder to be in git | **holds** at the pin; answered by 4.2 for a profile outside Git (a manifest in Git keeps the refusal) | `AE:src/ship.ts:66-69, 84` |
| U9 | An agent has no named action to run tests or migrations inside an environment | **holds** — MCP offers plan, up, status, url, logs, switch, stop | product roadmap 5.1 |

## Decisions

| ID | Decision | By | Why | Revisit if |
|---|---|---|---|---|
| U-D1 | The bind-mounted tree stays; rendered files are mounted; a tree file only for a host tool, only when git ignores it, never over a file Agent Environment did not create. A runtime copy is an opt-in profile mode, built only when the read-only probe (1.5) shows a project's setup writing outside ignored paths — and not before the engine spike of the side-by-side file (its 2.2), which may make a sync unnecessary | council K1 (c), 2 of 2, 2026-12-13 (`agents/runtime/council/responses/untouched-conflicts.md`, local) | the owner wants the projects changed no more than necessary; a copy with sync is a second source tree with delete, rename and conflict semantics that no evidence yet requires | real-project probes show recurring writes outside ignored paths, or the owner requires that no byte of the checkout changes, ignored files included |
| U-D4 | The acceptance proof runs on a disposable clone; on a developer's checkout the fingerprint is a tripwire only. The shared git directory (hooks, config, index, `info/exclude`) is protected state: a change stops the run, keeps the evidence, names the paths and restores nothing on its own | council K1, both seats | detection on the live checkout comes after the damage | — |
| U-D2 | A collision is a service alias present on one network from more than one Compose project; replicas of one project are not | agent | U7; no credentials, no second start, works in every project | a false positive on a named project |
| U-D3 | Named actions are the agent's only way into an environment's runtime; an agent never runs a project's `make` | agent; round `-j` council D2 | they are the one path that is guaranteed to hit the environment | — |

## Phase 0 — The principle, written down

- [x] **0.1 The handover list is gone.** The product roadmap's "To the project's repositories"
      is replaced by "What the wrapper does" (one row per measured item) and a separate list of
      non-binding hints. *Done in this round's PR; ticked when the PR merges.*
      *Merged with PR #201.*
- [x] **0.2 The contract states it.** The environment contract (`PL:docs/contracts/`) gets a
      section "What Agent Environment may touch": the allowed and not-allowed table above, the
      `git status` floor, the hint list. Manifest reference and README link it.
      *Done: § What Agent Environment may touch in `AE:docs/contracts/environment.md`, linked from the manifest reference and the README (the environment contract lives with the product, not under `PL:docs/contracts/`).*

## Phase 1 — The tree stays clean

- [x] **1.1 The fingerprint test first.** A test helper records, for a tree and its git
      directory, before and after a run: every path with type, content hash, mode and link target,
      including ignored and untracked files; hooks, git config, index and the shared
      `info/exclude`. A fixture tree carries a local config, an ignored file, an untracked file,
      a local change and a symlink. Acceptance on a **disposable clone** (U-D4): `up` → work →
      `remove` leaves no difference; during a run only the declared writes appear. Proven
      sensitive: a deliberate write makes it fail. Its scope and blind spots are stated in the
      test's header. On a developer's checkout it runs as a tripwire around `up` and `remove`.
      *Done: `AE:src/fingerprint.ts` (scope and blind spots in its header) and `AE:tests/untouched.test.ts`; on a developer's checkout the tripwire reads the protected Git state around `up` and stops the run on a change; `remove` runs no project code and only takes back the files it recorded, so it gets no tripwire of its own. AC-1 on the two fixture projects of the side-by-side file waits for them.*
- [x] **1.1b Mount points in the tree, measured.** Today the dependency volumes (`node_modules`,
      `vendor`) are mounted inside the bind-mounted tree (`AE:src/compose.ts:80, 164-175`); the
      engine may create empty mount points for them on the host side. Measured on macOS and Linux
      for a volume and for a file mount; if a stub appears in a path git does not ignore, it is a
      finding against 1.1 with the answer (a path outside the tree, or a named limit).
      *Measured 2026-12-13: macOS (OrbStack, engine 29.8.2) and Linux (engine 27.5.1, local filesystem in a privileged container): both a file mount and a volume below a bind-mounted folder leave empty mount points (and their missing parent folders) on the host after the container ends; on Linux they belong to root, so the developer cannot remove them without root. A file stub git does not ignore shows in `git status`. Answer: the environment makes each missing mount point itself first (a file only where git ignores it, else refused), records it, and `remove` takes it back while empty (`AE:src/tree-writes.ts`). Gated regression test with `AE_DOCKER_TESTS=1`.*
- [x] **1.2 Mount, not write.** (Shape per U-D1.) Rendered env and config files are mounted into
      the containers by default. A file in the tree exists only for a host-side tool that needs
      it, only when `git check-ignore` confirms git ignores it, never over an existing file Agent
      Environment did not create (ignored is a git classification, not a licence to overwrite),
      and `remove` takes it back only while its hash is the one written — durably recorded, so a
      crash in between does not delete a person's replacement; otherwise the start is refused
      with the file and the reason. Existing manifests that rely
      on a tree file keep working and are marked in `plan`.
      *Done: a file delivery a bind mount holds is mounted from the home; otherwise, or with `host: true`, a tree file under the stated rules; `plan` says which (`files`).*
- [x] **1.3 `mounts` in the manifest.** Any rendered file to a container path, values from the
      renderer, per service; no value in a diagnosis, log or `--json`. Documentation examples:
      PHP session settings, a Node config file, a Python settings file.
      *Done: `mounts: { <service>: [ { target, text | template, repository } ] }`.*
- [x] **1.4 Overlay gaps.** Build-time secrets and host key mounts (`~/.ssh`) are dropped from a
      service whose runtime does not need them; a fixture service with both starts without them.
      *Done: `host_keys: [<service>]` keeps them; every other service drops `build.secrets`, `build.ssh`, `.ssh` and SSH-agent binds and `SSH_AUTH_SOCK`.*
- [x] **1.5 What a project's setup writes, found before anything is built for it.** The tree
      mounted read-only and the project's setup run once inside the environment: the failing
      writes list exactly what it touches. Answer per path: a volume per environment (as G1.8
      already does), a mounted file, or a named limit. Where setup runs is stated: inside the
      container, where a linked worktree's `.git` file points to a host path; a setup step that
      calls git is listed, never fixed by mounting the shared git directory (U-D4).
      *Mechanism done: `run [<env>] <action> --probe-writes` (`AE:src/probe-writes.ts`). Changed on the way:
      the setup runs against disposable copies of the trees in the home instead of a read-only mount of
      the tree; the developer's tree is still never written, and the list is complete instead of stopping
      at the first write. Run here on the test fixture only; the runs on the two fixture projects of
      `road-to-two-environments-side-by-side` and on the owner's project stay with blocker gate-copy.*
- [ ] **1.6 A runtime copy as an opt-in profile mode (gated).** Gate: 1.5 shows a project's setup
      writing outside ignored paths that volumes cannot take, **and** the engine spike
      (`road-to-two-environments-side-by-side` 2.2) has a result. A private copy of the selected
      sources with the same relative layout; edits, deletes and renames carried from the tree;
      nothing written back on its own; a conflict with a generator pauses and names the paths.
      <!-- blocked-by: gate-copy -->
## Phase 2 — The transform keeps the project's wiring

- [x] **2.1 One tree per path, whatever the order.** `retarget` picks the explicit repository
      mapping first, otherwise the most specific matching root; equal candidates are refused.
      Regression test: U5's case in both key orders, for a bind mount and a build context, gives
      the same tree. *corrected-from-reproduction.*
      *Done. There is no explicit per-path mapping in the manifest; a path already inside a tree counts as explicit, then the most specific root.*
- [x] **2.2 External networks become per-environment networks, aliases kept.** Each external
      network of the project becomes one network of the environment with the same aliases, so
      services that met over it still meet; a network a project expects to exist outside its
      stack and that nothing in the environment provides is named in `plan`. Regression test:
      U6's model keeps `backend` reachable from web. *corrected-from-reproduction.*
      *Done; `plan` names an external network only one service of the environment joins (`networks`).*
- [x] **2.3 The wiring is compared before the start.** From the resolved original model and the
      overlay: every pair of services that could reach each other by name before still can; no
      service reaches a network outside the environment. A difference stops `up` with the pair
      and the network.
      *Done: `compareWiring` runs inside the overlay, so `up` and `switch` stop before anything is created.*
- [x] **2.4 Paths resolve as in the developer's checkout.** Found by the re-read of
      `road-to-two-environments-side-by-side` 2.1 (2026-12-15, a replica through the real
      `docker compose config`; `PL:docs/evidence/environment-pair-reading.md` § 2.1 Consumer). The
      model is read with `--no-interpolate` and `--project-directory` = the compose repository's
      tree (`AE:src/compose.ts` `readModel`), so: (a) a relative path that leaves the repository
      (`../javascript`) lands in `<repo>/.worktrees/javascript` — for a bind source or build context
      refused since that re-read, for an `env_file`, secret or config file left to fail at the start
      (nothing creates it); never mapped to the sibling repository's tree; (b) a bind source given by a variable
      (`${VAR:-../x}:/w`) is read as a named volume and the overlay is refused at validation;
      (c) a file named by a variable (a secret's `file: ${KEY_FILE}`) gets the tree put in front of
      the raw variable; (d) a second repository's Compose file in the same project resolves its
      relative paths (`./`, `env_file`, build context) against the first repository's tree, which is
      G1.1's answer ("both repositories in one Compose project"). Answer: a relative path is read
      against the main checkout of the repository whose file names it and then mapped into trees as
      today; a path field with a variable is taken from a read with the environment's values.
      Acceptance: a regression test per case (a)–(d), each seen red on the code of 2026-12-15;
      fixtures A and B still pass on the engine.
      done: `AE:src/compose.ts` `composeFiles` names each file from the compose repository's main checkout and gives it
      its own repository's main checkout as the folder its paths resolve against; `readModel` reads once per such folder
      and takes each bind source, build context, env file and secret or config file from the read of the last file that
      sets it, and a path written with a variable from a read with `compose.env` interpolated; the overlay maps env files
      and secret and config files into the trees like bind sources. Tests: `AE:tests/untouched-paths.test.ts` (a)–(d)
      through the real `docker compose config`, each red on 2026-12-15's code first; sensitivity shown by neutralising
      each part (project folder per repository → (a), (b); the valued read → (b), (c); the attribution → (d); env file
      mapping → (a), (d); secret/config mapping → (a), (c)). Review (Codex, two passes): a later file that sets only
      `build.args` or a resource's `labels` no longer takes the path from the earlier file, and `compose.env` outranks a
      variable of the calling process in the valued read — each with its test, red first. Engine set on Docker
      (tree-fingerprint, pair-project-a, pair-project-b, pair-matrix, cut-real-engine), after merging #224: 46 pass, 1 todo (the decoy row, Linux only on a desktop engine).
      Contract `AE:docs/contracts/environment.md` § The overlay, `AE:docs/manifest.md` § compose.

## Phase 3 — No way past the environment, and no project change to get there

- [x] **3.1 Named actions.** `agent-env run <id> test | migrate | logs | shell | <name>` runs in
      the environment's containers; the actions are declared in the manifest (command, service);
      MCP `actions.list` (actions, addresses) and `environment.run`; Nexus allowlist rows; a
      person can run them from the window. Nothing is written into the tree for this.
      *Name (council, 2026-12-14, both members): the read is `actions_list`, not
      `environment_howto`. `howto` is no verb of the MCP contract and an implementer's exception
      would invite more; `environment_get` already names Nexus' tool for a session's
      environment; `environment_list` would read as a list of environments.*
- [x] **3.2 Session separation by mounts.** For two environments on one host name: a mounted
      setting gives each its own session cookie name. Documented for PHP (`session.name`,
      `session.use_strict_mode`) and for one Node framework; the matrix of
      `road-to-two-environments-side-by-side` checks two logins in one browser context.
      *Open: the PHP and Node examples are in `AE:docs/manifest.md` § Two environments on one host name; the check of two logins in one browser context belongs to the matrix of `road-to-two-environments-side-by-side`, whose fixture projects are not built yet.*
      *Done (2026-12-15): the matrix's manifest for project B mounts the PHP example (`session.name = {{env.prefix}}_sess`, `session.use_strict_mode = 1`); two logins in one browser context, through each environment's dev server, hold and a logout in A leaves B logged in (`AE:tests/pair-matrix.test.ts`, plain assertions now, the context holding one `ae_<project>_<slot>_sess` cookie per environment; seen red with the setting mounted outside `conf.d`: bob's login replaced alice's; the context holds one `_sess` cookie per environment on the one host name). Reading page `PL:docs/evidence/environment-pair-reading.md` § 2.4. The Node example stays documentation: neither fixture has a Node login.*
- [x] **3.3 Collision check, generic and read-only.** `doctor` reads the engine's networks and
      reports an alias present from more than one Compose project (U-D2), with project, service
      and network; shown in `doctor`, the window and Nexus's session card; off per project. No
      credentials, no second start, no write.
      *Open: `doctor` reports `alias-collision` (text, `--json`, off with `doctor: { collisions: false }`); each finding carries `alias`, `network`, `projects`, `services` and `environments`, and a container outside every Compose project (a `docker run --network-alias`) counts as a holder of its own. `doctor --collisions` reads only this check. Nexus's session card shows it (2026-12-14): the environment chip's card in the status bar reads it once per opening, `agent-nexus environment collisions [--dir]` and `environment_get` with `collisions: true` give the same reading (`NX:src/environment-session.ts` `collisionsForFolder`; tests `NX:tests/environment-collisions.test.ts`, `environment-cli.test.ts`, `mcp-environment.test.ts`, `AE:tests/doctor-collisions.test.ts`; `AE:tests/pair-matrix.test.ts` runs the hand-started-copy row). Left: Agent Environment's own window. It exists (`AE:gui/`, cards from `packages/environment-ui`) but has no doctor view and its allowlist (`AE:gui/src-tauri/cli-allowlist.json`) has no `doctor` shape. What closes it: an allowlist shape `doctor --collisions --json` for the main window, a reading per card opening in `AE:gui/src/App.tsx`, and the collision lines on the card in `packages/environment-ui` (both windows then show the same text), translated in every language.*
      *Done (2026-12-14): Agent Environment's window reads `doctor --collisions [--manifest <record's manifest>] --json` once per card opening (never in the poll, not for an environment on another machine, exit 1 with a finding is a reading), allowlist shapes `collisions` and `collisions-manifest` (main window only, cases in `AE:gui/src-tauri/cli-allowlist.cases.json`). The lines are `CollisionLines` in `packages/environment-ui` (keys `env.card.collisions.*`, en and de), drawn on the shared card and by Nexus's session chip, so both windows show the same text; Nexus's own `envcard.collisions.*` keys are gone. Tests: `packages/environment-ui/src/components/collisions-repair.test.tsx` (`collisionReadingOf`, `CollisionLines`), `AE:gui/src/App.test.tsx` § the collision check and repair, `AE:gui/src/cli-allowlist.test.ts`, `NX:gui/src/v3/environment-cards.test.tsx` (chip).*
- [x] **3.4 One writer per Compose project.** `doctor` reports a Compose project whose working
      folder is an environment's tree and that Agent Environment did not start, and never touches
      it. The README states the rule.

## Phase 4 — A profile outside every repository

- [x] **4.1 The profile is found from the folder.** A mapping in the platform's home (working
      folder → manifest), resolved from any subfolder, used identically by CLI, MCP, the window
      and Nexus; an environment repository (`road-to-an-environment-repository-per-project`) stays
      one option, not a requirement.
- [x] **4.2 A profile travels without git.** For a remote machine: the profile goes as a
      versioned package with logical repository names and relative paths; absolute local paths
      stay local; before a start the target compares the input and the paths. Today `ship` needs
      the manifest's folder in git (U8).
      *Done: `AE:src/profile.ts`, `src/ship-profile.ts`; order in `findManifest` is `--manifest`,
      folder walk, profile, environment repository beside. Stated limit: a profile outside Git is a
      flat manifest (a project file there is refused), and it needs `compose.repository` plus a
      `repository` on every `env` entry that reads a template or delivers a file.*

## Acceptance criteria

- AC-1 The fingerprint test (1.1) passes on both fixture projects after `up`, work and `remove`.
- AC-2 No step of this file or of the files it informs requires a change in a project repository.
- AC-3 U5 and U6 have regression tests that fail on today's code and pass after 2.1 and 2.2.
- AC-4 An agent can test, migrate, read logs and open a shell in an environment through MCP
  alone, without knowing the project's own commands.
  *Holds for test, migrate and logs (`actions_list`, `environment_run`). A shell is not
  offered over MCP: it is interactive and needs a person's terminal; an agent runs a declared
  action instead. Recorded as a deviation from this criterion, open for the owner.*

## Stop rules

1. A step needs a change to versioned project files → it stops and is re-planned as a wrapper
   answer or filed as a non-binding hint.
2. The fingerprint test shows a difference after `remove` → 1.2 is not done, whatever else passed.
3. 2.3 reports a lost connection on a fixture → no release of the transform change.

## Blockers

### blocker: gate-copy

- **Status:** open
- **Owner:** agent
- **Blocks:** 1.6
- **What to do:** run 1.5 on both fixtures and on the owner's project (unchanged); read the engine spike's result (`road-to-two-environments-side-by-side` 2.2).
- **Resolved when:** both results are on the reading page: a setup write outside ignored paths that volumes cannot take opens 1.6; none closes it as not needed.

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| A host-side tool needs a rendered file in the tree that git does not ignore | the start is refused | the refusal names the file; the project's own `.gitignore` is a non-binding hint, never a precondition |
| Mounting a file hides one the image ships at that path | a service starts with a different config | `plan` lists every mount over an existing path |
| 2.2 recreates a network a project expected to be shared on purpose | services meet that should not | only aliases of services inside the environment are kept; outside peers are named, never faked |
| An agent falls back to the project's own commands | it hits the main stack | 3.1 plus the agent-side rule (product roadmap H1); 3.3 warns |

## Surfaces

| Surface | Change |
|---|---|
| CLI / `--json` | `run <id> <action>`, `doctor` collision and one-writer findings, mounts and tree files in `plan`; snapshots |
| MCP | `actions.list`, `environment.run` |
| Nexus | collision warning on the session card; allowlist rows for `run` |
| Windows | Agent Environment: actions and warnings |
| Platforms | macOS, Linux, Windows paths in the fingerprint test and `retarget` |
| Languages | en and de |
| Docs | contract section, manifest reference (`mounts`, actions, profile), README |

**Way out:** `mounts` and actions are manifest fields; the collision warning is off per project;
a tree file the wrapper wrote is removed by `remove`; the profile mapping lives in the home and
goes with `uninstall`.

## Owner decisions

None. The three open owner questions of this topic (OQ-J3 LAN certificate, OQ-J4 Safari,
OQ-J5 "eight") stay where round `-j` put them.

## Estate reconciliation

- Searched before writing: `grep -rlF -e "check-ignore" -e "mounts" -e "runtime copy" -e "named action"
  -- agents/roadmaps/*.md agents/roadmaps/later agents/roadmaps/stubs` — one hit, the room-and-name
  file, which only references named actions in the side-by-side file; no owner for the clean-tree
  floor, the transform fixes, the collision check or the external profile.
- Moved here from `road-to-two-environments-side-by-side`: named actions (its old 2.4) and the
  warning (its old 0.3, now generic). From `road-to-an-environment-with-its-own-room-and-name`:
  the one-writer rule (its old 6.2), made generic.
- Not created: a project patch, an upstream ticket, an importer for another tool's configuration.
