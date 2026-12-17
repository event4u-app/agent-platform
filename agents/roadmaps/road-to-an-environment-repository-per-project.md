---
complexity: structural
status: open
tree_pin: e8ed621ff
origin: analyze:inbox
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: extends
    note: "The environment repository is Agent Environment's (WQ-3, WQ-6): one `agent-environment.yml` holds the project's members and the environment manifest; `agent-env setup` clones the members."
  - slug: road-to-projects-that-know-their-repositories
    relation: extends
    note: "Its Deferred row 'a project file committed to the main repository' and its non-goal 'no team-shared project file' are triggered by the owner's answer of 2026-12-11; the shared definition lands here. `projects.json` stays the personal layer."
  - slug: road-to-a-tree-of-its-own-and-one-step-to-ship
    relation: answers
    note: "WQ-4 (owner, 2026-12-11) answers ADR-012's proposed amendment: option B, with the environment repository as the parent of a task folder. Phase 5 here builds it; the ADR records the answer."
  - slug: road-to-agent-config-in-the-platform
    relation: waits-on
    note: "agent-config's root walk stops at the first `.git` (W-H1), a settings layer for the environment repository (W-H2) and a reorganised `agents/` layout (W-H3) are agent-config changes until writer freeze 6.2."
---

# Road to an environment repository per project

> **Source:** `agents/tmp.old/inbox-2026-12-i/` and the owner's answers of 2026-12-11. Asked
> where the environment manifest should live (environment roadmap OQ-4):
> "Ich würde ein Wrapper-Repo bauen lassen. DAs muss der Standard sein. DA will ich in Zukunft
> auf die agent folder aus den Projekten haben, so dass diese cleaner sind. Alles was für
> platform ist, soll in Zukunft in einem Wrapper liegen, für eine Bessere Trennung,
> einstellungen die man mit anderen teilen kann, etc. Dann kann man diesen Wrapper auch als
> Grundlage für das Setup nutzen, ihn einfach auschecken und hat lokal auf einmal alle
> Projekte, etc. wie man sie braucht. Also eine Art 1-click setup" <!-- md-language-check: ignore -->
> On its name (WQ-3): "<projekt>-environment + agent-environment.yml - Das sollte so doch
> reichen oder nicht? Der Wrapper ist die Environment Umgebung. Und da können agent folder sein,
> wenn man die agent-config nutzt oder eben nicht. Dann ist es nur der Wrapper mit den
> environment einstellungen." <!-- md-language-check: ignore -->
> On what moves (WQ-2): "Die anderen Dateien gehören in das Repo (CLAUDE.md, AGENTS.md). - Und
> dabei sollten wir für agent config auch gleich noch einmal optimieren welche Ordner ins agents
> folder gehören. […] Wir können auch tmp und tmp.ols umbenennen in inbox und inbox.old und eine
> tmp Ordner für alles andere, temporäre machen […] consumer api hat modul ordner mit agent
> folders. Das müssen wir strukturel im wrapper repo abbilden können. was gehört zu welchem repo,
> zu welchem modul ggf. oder package, etc." <!-- md-language-check: ignore -->
>
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `AE:` = `apps/agent-environment/`
> (does not exist yet), `GW:` = the owner's Consumer checkouts (local, read by name only).
> Tree facts verified at `e8ed621ff`.

## Goal

Every project gets one **environment repository**, `<project>-environment`: a small Git
repository owned by Agent Environment. Its one file, `agent-environment.yml`, says which
repositories make the project (where each sits, which is main, which modules and packages it
has) and how a running copy of it is started. Checking it out and running `agent-env setup` puts
every repository at its place. When the project uses agent-config, the agents folders of all its
repositories, modules and packages live here too, together with the settings the team shares;
when it does not, the repository is only the environment. The product repositories keep their
code and their own `CLAUDE.md` / `AGENTS.md`.

## Constraints (acceptance floor)

- **The environment repository is the default** for everything platform-related (owner) — EA-1.
- **One file, `agent-environment.yml`; name `<project>-environment`** (owner, WQ-3) — EA-1.
- **`agents/` only when agent-config is used** (owner, WQ-3) — EA-6.
- **Agents folders move out of the product repositories; `CLAUDE.md` and `AGENTS.md` stay**
  (owner, WQ-2) — EA-3.
- **Which repository, module or package each agents folder belongs to is mapped in the
  structure** (owner, WQ-2) — EA-7.
- **Shared settings as their own layer** (owner, WQ-5) — EA-2.
- **Check it out, one step, every repository locally** (owner) — EA-4.
- Works without Nexus and without agent-config.
- Every way in has a way out: what `setup` clones is recorded and `setup --undo` removes only that.
- No secret value in the environment repository; key names and templates only.
- A repository with no environment repository behaves exactly as today.

## Non-goals

- Monorepo conversion; the product repositories keep their history and remotes.
- Git submodules (WQ-1: a plain list).
- A second project file beside `agent-environment.yml` (WQ-3).
- Moving `CLAUDE.md`, `AGENTS.md`, product code, CI or the product's own docs (WQ-2).

## What the tree and the checkouts say

- **T1 A project is personal today.** `projects.json` under Nexus's root (`NX:src/projects.ts:30`,
  `:169-175`). The projects roadmap kept "no team-shared project file" as a non-goal and deferred
  "a project file committed to the main repository"; the owner's answer triggers both.
- **T2 Sibling references are real.** 5 build-relevant `../<sibling>/…` references in the
  owner's projects (`NX:docs/adr/ADR-012-a-tree-of-its-own-and-one-step-to-ship.md` § Proposed
  amendment). Below one environment repository they stay valid.
- **T3 agent-config's root walk stops at the first `.git`.** `_boundary_anchor_at` returns at an
  `agents/` folder with a marker or at `.git`, whichever comes first walking upward
  (`AC:src/agent-src/templates/scripts/work_engine/_lib/agent_settings.ts:335-348`). From inside
  a member, the walk never reaches the environment repository (W-H1).
- **T4 Modules are an agent-config concept already.** `MODULES_DEFAULTS` carries `root_paths` and
  `agent_folder: 'agents'` (`AC:…/work_engine/_lib/agent_settings.ts:226-233`).
- **T5 The `agents/` layout is a contract** (`AC:docs/contracts/agents-layout.md` § Directory
  table): 24 rows, `tmp/` = user inbox, `tmp.old/` = processed inbox, `runtime/` holds "tmp
  scratch". It has no row for `plan/` or `docs/`.
- **T6 Consumer's checkouts, by name only** (2026-12-11):
  - `GW:consumer-api/app/Modules/*/agents` — 11 module agents folders.
  - `GW:javascript` has two folders named `agents` inside packages; both hold code (an agent
    implementation, tests), not agent material — 0.1 must tell the two kinds apart by content
    marker, never by folder name.
  - Copies of whole `agents/` trees under `.tmp/` in `consumer-api` (8) and `consumer-web` (5).
  - Folders outside the contract at the agents root: `plan/` (api), `docs/` (web).
  - About 80 sibling checkouts next to the four repositories (`consumer-web-kudos`,
    `javascript-jwt`, …) — the hand-made layout T2 depends on.
  - `GW:../fleet.yaml` already lists repositories by absolute path for another tool; prior art
    for the inventory, not a format to adopt.

## How it works

**The repository.** `<project>-environment`, by default:

| Path | Holds |
|---|---|
| `agent-environment.yml` | `project`: members (remote, path below the repository, role, default branch, optional), the main member, the modules and packages that carry agent material; `environment`: everything the environment roadmap's manifest says |
| `env/` | env templates with key names, never values |
| `agents/` | only with agent-config: the project's shared agents folder, and per member, module and package below `agents/<member>/<module-or-package>/` (EA-7) |
| `settings/` | only with agent-config: the shared settings layer (WQ-5) |
| the members | cloned by `setup` at the paths the file names; ignored by the repository's own Git |
| `.worktrees/<task>/` | task folders where members point at each other (WQ-4, Phase 5) |

**Setup.** `agent-env setup` reads the file, clones missing members, fetches present ones, never
touches a dirty one, and reports per member: cloned, present, skipped and why. Optional members
only when switched on. Idempotent. It records what it cloned; `setup --undo` removes only that and
names the rest. Nexus calls the same command through its bridge (WQ-6).

**Mapping agent material.** Each agents folder in a member is addressed by `(member, path)`:
`consumer-api` + `app/Modules/DailyReport` lands in `agents/consumer-api/app/Modules/DailyReport/`
— the member's own path below the member's name, so nothing has to be renamed and the way back
is mechanical. A member's root `agents/` lands in `agents/consumer-api/`. The shared, cross-member
part (the project's own roadmaps and plans) lives at the top of `agents/`.

**Settings cascade (WQ-5).** user-global → environment repository (`settings/`, shared) → member
or module (local, as today). A member can differ per key; a key the environment repository sets
reaches every member's sessions.

## Phase 0 — Count and probe (no product code)

- [x] **0.1 Inventory** per project: every agents folder in each member, module and package, and
      every other agent-related path (instruction files, `.agent-settings.yml`, `.worktreeinclude`,
      MCP configs), tracked or ignored, with size and reader. Names only. Includes the copies under
      `.tmp/` (T6), marked as candidates for deletion, never moved. → the move list for Phase 3.
      done (2026-12-15): run on the owner's machine during the owner's `/roadmap:process-full`, read-only (names, sizes,
      `git ls-files` / `git status --ignored`), six repositories of consumer (api, web, javascript, gps, ui, image).
      Per-path tables with type, class, Git state, files, bytes and reader are local in the owner's checkout
      (`agents/runtime/envrepo-baseline/`, gitignored: they name private repositories). The counts and the move list's
      groups are in `PL:docs/evidence/environment-repository-baseline-reading.md` § 0.1. Of the members' own
      material (18 folders: 6 roots, 12 api modules), 11 move as Git holds them, 5 roots hold ignored or untracked files
      and need a step of their own, 1 empty folder is created again, and 1 scripts-only module folder is the owner's
      call. Never moved: 13 `.tmp/` copy trees, a Claude worktree copy, 9 `.workdir/` copies, 2 Augment folders and
      2 code folders named `agents`, which were told apart by content, never by name. No member has a `CLAUDE.md`,
      `.agent-settings.yml` or `.worktreeinclude` at any depth. Found risk: gps's `agents/` is untracked and not
      ignored. Council (2 of 2, two rounds; prompts and verdicts in `agents/runtime/council/responses/envrepo-phase0-*`,
      local): round 1 asked for ui, the Git states and the tool folders' instruction files; round 2 for image, zero
      counts, nested files and a non-overlapping move list. All of these are on the page.
- [x] **0.2 What a provider reads.** Start Claude, Codex and Antigravity in a member below an
      environment repository; record which instruction files each reads. `CLAUDE.md` and
      `AGENTS.md` stay in the members regardless (WQ-2); this probe only decides whether the
      environment repository needs instruction files of its own.
      done (2026-12-15, with a stated limit): real Claude Code 2.1.332, Codex 0.172.0 and Antigravity 1.5.29 sessions
      on the owner's machine, each started in a member below a synthetic environment repository with marker
      lines, tools off. Claude reads `CLAUDE.md` in the member **and** in the environment repository (its parent
      walk passes the member's `.git`), reads `.claude/CLAUDE.md`, and does **not** read `AGENTS.md`. Codex reads only
      the member's `AGENTS.md`, and Antigravity only the member's `AGENTS.md` and `GEMINI.md`. Decision: the
      environment repository carries no instruction files for its members (one there would reach Claude only).
      Limit: start-up loading of these versions in synthetic fixtures. Found: consumer's members have no `CLAUDE.md`,
      so its Claude sessions get no project instructions today (an owner matter in the product repositories, not this
      roadmap's). Reading page § 0.2. Council round 2: tick with this limit (2 of 2).
- [x] **0.3 Sibling references** under an environment repository: the 3 live build-relevant ones
      resolve (owner decision 2026-12-16: the stale Composer branch is dropped; ADR-012 counted 5).
      progress (2026-12-15): measured below a `consumer-environment` built from local clones (reading page § 0.3).
      All 5 references were found by name. The compose default (web → javascript) and the npm `file:` link
      (web → ui) resolve, the second only with `consumer-ui` listed as a member. The Codespaces script (image →
      itself by folder name) holds when the member's path is `image`. The two Composer `path` repositories exist
      only on a stale, unmerged api feature branch (last commit 2025-09-01) and its second clone, and they point at a
      packages folder that exists on no checkout here.
      done (2026-12-16): the owner dropped the stale branch, so rows 3–4 leave the count and the criterion reads
      "the 3 live ones" (rows 1, 2 and 5; the earlier note said "four", a miscount). All 3 resolve below the environment repository: rows 1 and 2 (row 2 with `consumer-ui` a
      member), row 5 with `consumer-image` at the path `image`. Reading page § 0.3, "Owner decision".
- [x] **0.4 Reading page** `PL:docs/evidence/environment-repository-baseline-reading.md`.
      done (2026-12-16): written with 0.1, 0.2 and 0.3's measurements, and carries the owner's decision on rows 3–4.

## Phase 1 — The file and its reader

- [x] **1.1 `project` section of `agent-environment.yml`** in the environment roadmap's contract
      (`AE:docs/contracts/environment.md`, its 1.4): members, main, modules and packages with
      agent material, optional members. One schema version for both sections.
      done: 2026-12-12, `AE:docs/contracts/environment.md` § Environment repository (members with path, remote,
      branch, role, optional; `main`; `modules` as `<member>:<path>`; a file with only a project section is
      valid, plan and doctor need the environment section); `AE:src/manifest.ts` (`parseProjectFile`,
      `remoteProblem`: no credential, no helper, no leading `-`); `AE:tests/project.test.ts`.
      merged (2026-12-12, feat/agent-environment): the project section reader moved to `AE:src/project-file.ts`
      (re-exported by `AE:src/manifest.ts`); the environment section is that branch's manifest without
      `version` and `project` (`schema` and `name` stand for them), and without its own `repositories` it takes
      the members, `main` as main. Tests in `AE:tests/environment-repository.test.ts`.
- [x] **1.2 Reader** in `AE:`: find the environment repository of a folder (walk upward past
      member repositories to the first folder with `agent-environment.yml` that has a `project`
      section), parse, validate, list members with their state. No writes. Exported as a small
      package only when a second product imports it (Nexus reads it through the CLI).
      verify: fixtures for a nested member, a module path, a missing member, a nested
      environment repository (refused), a Windows path.
      done: 2026-12-12, `AE:src/project.ts` (`findEnvironmentRepository`, `readProject`; nested refused, a broken
      file on the walk refuses, a symlinked member is `outside`), `agent-environment project [--dir]`;
      `AE:tests/project.test.ts` (nested member, module path, missing member, nested repository, forward-slash
      paths and a backslash refused), `AE:tests/no-exec.test.ts` (runs no process).
      merged (2026-12-12, feat/agent-environment): a flat manifest's `project: <id>` is a name, not a section, so
      the walk passes it over; tests in `AE:tests/environment-repository.test.ts` and
      `AE:tests/review-ports.test.ts` (runs no process); CLI in `AE:src/commands/project.ts`.

## Phase 2 — One-step setup

- [x] **2.1 `agent-env setup`** as in § Setup; `agent-nexus project setup` passes through the
      bridge.
      done: 2026-12-12, `AE:src/setup.ts`, `AE:src/git.ts` (no shell, `GIT_ALLOW_PROTOCOL`, a member's git never
      reaches the parent repository); `AE:tests/setup.test.ts` (clone at a nested path on the named branch,
      optional only with `--with`, fetch without touching the tree, dirty and not-a-repository untouched,
      outside skipped, idempotent, CLI exit 1 on a failed member). The Nexus pass-through is 2.1b.
- [x] **2.1b `agent-nexus project setup`** passes `setup` through Nexus's bridge to Agent Environment.
      done: 2026-12-13, `NX:src/environment-setup.ts` (`setupEnvironment`: one `agent-environment setup --json
      --dir=<dir> [--with=<m>]… [--undo]` call run in the repository's folder — `<dir>`, or with `--project` the
      repository the project was imported from, else the one above its main member; stdin never handed over; a
      failed member is exit 1 with every outcome, a refusal or no answer an error), `NX:src/environment.ts`
      (`SETUP_TIMEOUT_MS`, 30 min: `setup` had the 10 s read timeout), `NX:src/commands/project.ts` (`project
      setup [<dir> | --project P] [--with M,… | --undo] [--json]`, a "Cloning the missing members…" line on stderr
      before the wait, since the product answers only at the end; the way out `--undo` is named after a clone),
      help + snapshots, `NX:docs/contracts/project.md` § Setting up an environment repository, the CLI reference
      page. `project import-environment`'s "not checked out" hint and its `no-member` error now name
      `agent-nexus project setup <repo>`. Who may: the product's rule (the caller's environment travels with the
      call); no `remote rpc` method, MCP tool or window action runs it (pinned in `NX:tests/environment-setup.test.ts`
      and two refused cases in `NX:gui/src-tauri/cli-allowlist.cases.json`). Tests: `NX:tests/environment-setup.test.ts`
      (injected spawn: timeout, args, cwd, `--project` resolution, refusals; the timeout and call tests seen red by
      neutralising the `setup` timeout), `NX:tests/environment-setup-cli.test.ts` (a stand-in agent-environment on
      PATH: text and `--json`, a failed member, `--undo` with `--project`, usage and refusal), the import tests'
      new hint (seen red). Nothing is cloned in any test. Codex review: the text form printed the product's strings
      raw, so a Git message in a reason could carry terminal controls — now made inert with `printable`, the
      refusal message too (both tests seen red); `--undo` with `--with` is refused before any call (`bad-value`,
      seen red) and the usage says `[--with M,… | --undo]`; the access test's name narrowed to what it checks. Second Codex pass: a folder and `--project` together
      ran in the folder and ignored the project; now refused (`bad-value`, test seen red).
- [x] **2.2 The record and `setup --undo`**: only what `setup` cloned; a dirty member is named,
      never removed.
      done: 2026-12-12, store `setups` (`AE:src/stores.ts`, `AE:store-manifest.json`), `setup --undo`;
      `AE:tests/setup.test.ts` (removes a clean clone; keeps one with a change, an ignored file, a local commit,
      a stash, another worktree, a symlink, and every member setup did not clone; each check seen red).
      merged (2026-12-12, feat/agent-environment): the `setups` record is written by `AE:src/setup.ts` through
      `writeGuarded` (store `environment.setups`); its row is in `AE:store-manifest.json` and `home` lists it.
- [x] **2.3 `agent-env project init`** from an existing Nexus project or a folder of checkouts:
      a proposed `project` section from `projects.json` and the members' remotes; nothing else.
      done: 2026-12-12, `AE:src/project-init.ts` (`project init [--repo [<name>=]<dir>]… [--write [--into]]`:
      members from a folder of checkouts or `--repo`, remote and branch read from `.git` files, no process; a
      remote with a credential is left out and named); `AE:tests/project-init.test.ts`. From a Nexus project:
      Nexus passes its project's folders as `--repo` through its bridge (`project share-environment`, #173,
      via `project init --update`; the bridge itself is #158); nothing reads `projects.json` from here.
- [x] **2.2b Review residue of `setup` / `setup --undo`** (Codex review during the merge of main into #138,
      2026-12-12; code as on main since #139, not changed by that merge). Each with a failing test first:
      (a) undo trusts `submodule.<name>.ignore=all`, so an edited file inside an initialised submodule is
      hidden and the member is removed (`AE:src/setup.ts` undo checks); (b) a recorded parent folder is
      checked for a symlink only at its last segment, so a parent replaced by a link can have an outside
      empty folder removed; (c) a present member's `origin` is checked but `git fetch` contacts the default
      remote (a branch tracking `upstream`), and a member with no remote is fetched although the contract
      skips it; (d) a shared parent folder recorded by one member is lost after a partial undo, so a later
      undo leaves it behind; (e) on a case-insensitive Windows volume a spelling difference of a parent reads
      as a symlink and undo keeps a clean clone; (f) two tests claim more than they check
      (`AE:tests/project-init.test.ts` secret detection uses an injected refusing guard,
      `AE:tests/setup.test.ts` failed clone at an aliased destination never fails a clone).
      verify: one red-then-green test per letter in `AE:tests/setup.test.ts` / `AE:tests/project-init.test.ts`.
      done: 2026-12-12, `AE:src/setup.ts`: (a) undo's status runs with `--ignore-submodules=none`; (b)/(e)
      `linkFree` checks every segment below the repository for a link and accepts a real path that differs
      only in case; (c) a present member with no remote is skipped and the fetch names `origin`; (d)
      `carryParents` moves a still-standing parent onto the members left in the record. `AE:tests/setup.test.ts`
      "2.2b (a)"–"2.2b (e)" (each seen red; (b) and the aliasing test use a junction on Windows, (e) asserts
      the case-sensitive branch too); (f) the aliasing test's second member now really fails to clone and
      `AE:tests/project-init.test.ts` runs the real guard on a token in a checkout's folder name (both, and
      finding 5's masking test, seen red by breaking the mechanism in the compiled code). Also: a refusal
      naming no finding is never let through by `--false-positive` (`AE:src/guard.ts`, test seen red).
      Codex review of this change: undo keeps a member with initialised submodules (a stash inside one is
      invisible to the parent; "2.2b review" test seen red), and a parent spelled two ways on a
      case-insensitive volume is carried too (test seen red, both branches asserted). Undo's check-then-delete
      by path name racing a concurrent rename of a parent (predates 2.2b) is step 2.2c.
- [x] **2.2c Undo removes through the checked-folder helper**: undo checks a folder, then removes it by path;
      a parent swapped for a link in between redirects the removal (Node has no `unlinkat`). Use
      `packages/app-support`'s `asideConfined` (#153) for every removal undo makes, and finish what a
      stopped undo left.
      verify: a step sweep in `AE:tests/setup.test.ts` swaps a parent for a link after each fs step of undo
      and finds the outside folder changed before, untouched after.
      done: 2026-12-12, `packages/app-support` vendored into Agent Environment (`AE:src/vendor/app-support/`,
      drift-checked by `tests/app-support-vendor.test.mjs`). `AE:src/setup.ts`: the repository's real path
      and identity are pinned once per undo; the member and every created folder are reached as a checked
      folder below it, moved aside under a random name (`asideConfined`), checked again and removed only
      under that name (the member renamed to `.removing` first); a put-back happens only while the folder is
      still the checked one and the name free. Undo first finishes what a stopped undo left, touching only
      aside entries named after a recorded member or created folder; one it cannot finish keeps its member
      in the record. Tests "2.2c": the parent sweep was red (step 70 of 89 removed an empty folder outside,
      via `removeCreatedFolders`); the member-folder sweep was already green (the member went aside before
      its recheck) and stays as a guard; the stopped-undo test was red. Codex review: the repository itself
      swapped for a link (sweep red, steps 112-113 of 162), an unrecorded `.removing`-shaped entry removed
      (red), and a failed recovery dropping its member from the record (red for that reason, seen by
      neutralising the fix) are fixed. The carried parents of 2.2b (d) are removed by the same confined path.
      Left, as in the helper, each needing a second concurrent change: between the move aside and its move
      back an entry of a link's target is missing from its name (a stop then strands it under the aside
      name out there); a folder made at a name between the free-name check and the put-back is replaced (an
      empty one only); a created parent that gains a file and loses its name meanwhile stays aside unreported;
      a write through a handle opened before the move lands in the folder removed.
- [ ] **2.4 A second person**: a clean machine clones `consumer-environment` and gets every
      member at its place with one command. verify: the acceptance run EA-4, recorded.
      blocked (2026-12-12): needs 2.1–2.3 and a clean second machine (the owner's acceptance run EA-4).

## Phase 3 — Agent material moves (only with agent-config)

- [ ] **3.1 Move plan per member, module and package** from 0.1, owner-approved before anything
      moves: target path per § Mapping, what stays (files a build reads; `CLAUDE.md`,
      `AGENTS.md`), what is deleted (the `.tmp/` copies).
      blocked (2026-12-15): 0.1's inventory exists (local tables, groups on the reading page); what remains is the
      owner's approval before anything moves, and the step for the five roots Git holds only partly or not at all.
- [ ] **3.2 History**: moved files keep their history in the member; the environment repository's
      first commit names the source commit of each member. No cross-repository history rewrite.
      blocked (2026-12-12): needs 3.1 (owner-approved move plan).
- [ ] **3.3 One project first** (Consumer); each member's PR removes its agents folders only after
      the environment repository's copy is merged and agent-config reads it (W-H1).
      blocked (2026-12-12): needs 3.1 and handover W-H1 (an agent-config change; writer freeze 6.2).

## Phase 4 — Readers

- [x] **4.1 Nexus imports an environment repository** as a project; its shared parts are edited
      there (as a change to commit), personal parts stay in `projects.json`.
      done: 2026-12-13. Agent Environment: `project init --update [--write --expect V]` appends the members an
      existing file lacks to `project.members` as text (comments, order, quoting and the block's line ends stay;
      `main`, modules and the environment section untouched), reports a differing remote or branch without
      rewriting it, and writes only at the version shown — the file is moved aside, re-checked and published where
      no file is, so an edit landing at any point stays (`AE:tests/project-update.test.ts`, each seen red first).
      Nexus: `project import-environment [<dir>] [--project P] [--name N] [--expect V]` reads the members through
      the bridge (`agent-environment project --json`), takes the checked-out ones, names the rest, and records the
      link as `environment` in projects.json; `project share-environment <project> [--write --expect V]` hands the
      members the file lacks to `project init --update`, leaving the change to commit there; a Needs-you offer
      (`project-environment:<id>`, version = the file's hash) imports at the version shown from the window
      (allowlist + cases, en/de toast); `project remove` is the way back (`NX:tests/environment-import.test.ts`,
      `NX:tests/environment-import-cli.test.ts`, `gui/src/v3/adapter/actions.test.ts`, `gui/src/cli-allowlist.test.ts`).
      No setting: both are acts a person starts; nothing runs unasked.
- [x] **4.2 Agent Environment** reads its manifest from the same file (environment 1.5).
      done: 2026-12-12, `plan` and `doctor` without `--manifest` read the environment repository's file when the
      folder has none; `init` without `--into` writes into it and adds the environment section to a file with
      only a project section (prefix unchanged, validated, guarded) — #136's kept finding 6; `AE:tests/walk.test.ts`
      (each of the three seen red with the walk taken out).
      merged (2026-12-12, feat/agent-environment): that branch's manifest lookup (the folder or above, else
      `<main>-environment` beside the main checkout) already reaches the environment repository above a member;
      a project-only file is refused by `plan` (exit 2, pointing to `init`) and reported by `doctor`, which then
      reads the engine only (that branch's doctor needs a manifest for file findings). `init` appends the
      environment section and never replaces a file with a project section, also not with `--force`.
      `AE:tests/walk.test.ts` rewritten against that branch's CLI.
- [ ] **4.3 Handover W-H1**: agent-config's root walk continues past a member's `.git` when a
      parent holds `agent-environment.yml` with a `project` section, and maps the member's and
      module's agents folder to `agents/<member>/<path>/` there; without one, unchanged.
      blocked (2026-12-12): an agent-config change (handover W-H1); `AC:` is writer-frozen here until cutover 6.2.
- [ ] **4.4 Handover W-H2**: agent-config's settings cascade gains the environment repository's
      layer between user-global and the member (WQ-5).
      blocked (2026-12-12): an agent-config change (handover W-H2); `AC:` is writer-frozen here until cutover 6.2.
- [x] **4.5 Every surface** for the new commands: help, `--json` snapshots, what the app may run,
      both languages, three platforms, docs.
      done: 2026-12-12, for Agent Environment's own surfaces: help + `AE:tests/snapshots/help.txt`, `--json` shapes
      in the contract and CLI tests, store `setups` in `AE:store-manifest.json`, README; languages: a CLI with
      English output only, no GUI text; platforms: forward-slash member paths, backslash and drive letters
      refused, symlink cases skip only where Windows lacks the privilege. What the app may run (Nexus's
      allowlist), Nexus's languages and tray arrive with the bridge (2.1b's blocker).
      2.1b (2026-12-13): Nexus's `project setup` is a CLI command only; no window action, so the allowlist
      refuses it (two cases) and adds no text in either language, and the tray shows nothing of it.

## Phase 5 — Task folders (WQ-4: ADR-012 option B, below the environment repository)

- [x] **5.1 Detection** at the start of a multi-repository task: do the reached members carry a
      sibling-relative reference between them (the read of the projects roadmap's 0.1)?
      done (2026-12-13, built with 5.2): `NX:src/sibling-references.ts` reads each reached member's tracked
      `composer.json` (`path` repositories), `package.json` (`file:` dependencies) and compose files (`../…`
      paths, a variable's default included), never `vendor/`, `node_modules/` or a file that is a link; a path
      that leaves every member or stays in its own is no link; backslashes are separators. `NX:src/task-folder.ts`
      finds the environment repository through the bridge (`agent-environment project --json`). Tests:
      `NX:tests/sibling-references.test.ts` (12: each kind, outside, absolute, Windows separators, untracked and
      vendor files, a linked file, a linked member, unparsable files, no checkout), `NX:tests/task-folder.test.ts`
      (resolver: off is silent and asks nothing; found; no link; no Agent Environment / unavailable / no
      repository / one member).
- [x] **5.2 Only then**: the task's trees sit at `<environment repository>/.worktrees/<task>/<member
      path>`, real `git worktree add`, branch `worktree-<task>` per member, no links. Otherwise
      the trees stay at `<repo>/.worktrees/<task>` (ADR-012 decision 1).
      done (2026-12-13): behind `agent-nexus worktree-default task-folders on|off` (off unless turned on; also a
      switch in Settings › Environments, en + de). `NX:src/tree-set.ts` + `NX:src/start-choice.ts` (`at`) make each
      reached member's tree at `<root>/.worktrees/<task>/<member path>`, branch `worktree-<task>`, refusing a link on
      the way and excluding `.worktrees/` in the environment repository's `info/exclude`; a non-member keeps its
      usual tree; a taken-back tree removes the folders it emptied; `run` and `host start` pass the resolver. No start
      reaches two checkouts yet (projects 2.3 waits on 0.2), so a start in one member also gets trees of the members its
      committed build files point at, transitively, for the build only and outside the session's recorded reach (AI council
      2026-12-13, option A, both seats; `agents/runtime/council/responses/2026-12-13-erdetect-reach.md`, gitignored). A task
      folder another task holds is refused whole. ADR-012's
      amendment is Accepted with what was and was not built. Tests: `NX:tests/task-folder.test.ts` (placement, non-member,
      taken folder, linked `.worktrees`, removal, startTrees lines, single repository, setting, wiring),
      `NX:tests/worktree-default.test.ts` (task-folders command), `NX:tests/cli-snapshot.test.ts` (help),
      `NX:gui/src/v3/environment-settings.test.tsx`, `NX:gui/src/older-cli.test.ts`, `NX:gui/src/cli-allowlist.test.ts`
      + cargo allowlist cases.
      done (2026-12-13, confined writes): what a start writes itself goes through the confined helpers
      (`NX:src/plain-dir.ts`): the `info/exclude` line by the confined append into a plain `info/`
      (`NX:src/start-choice.ts` `excludeTrees`), `.worktrees`, a task folder and the folders down to a member's place
      by `plainFolderIn` (checked before and after each mkdir, a folder made behind a swapped link taken back), the
      task folder reserved exclusively (`NX:src/tree-set.ts` `reserveTaskFolder`); a folder is made under a random
      name and renamed in, and empty folders go through the vendored aside rename (`removeEmptyConfined`, used by the
      unused reservation and the prune after a removed tree), so nothing is removed by a name a link could redirect.
      Tests: `NX:tests/task-folder-confined.test.ts` (each write with its folder or an ancestor swapped for a link
      after every fs step, victims seeded with same-named empty folders; the link's target keeps every file and folder
      except the one mkdir window 5.5 names, pinned exactly).
- [ ] **5.3 Registration** so the Worktrees view, ship (per member) and removal (one member at a
      time, never forced) find a task folder; agent-config's cleanup root for it is part of W-H1.
      Nexus half built (2026-12-13): a tree at `<root>/.worktrees/<task>/<member path>` on `worktree-<task>` is the maker
      `task-folder`, read from the tree as every other maker is, no new store (`NX:src/worktrees.ts` `taskFolderOf`;
      ADR-012 § Registration as built). `worktrees` lists it under its member's repository with task and member and once
      more grouped by task folder; `--json` adds `taskFolder: {root, task, member}`; the Worktrees view shows one section
      per task folder (en + de) and a start from it names the environment's tree by the task. Removal is one member's
      tree through the one removal (claim 4.7, environment check 4.6, never forced); the last one also takes the folders
      it emptied up to the task folder (`pruneTaskFolder`, confined). Ship is per member: each member's tree is its own
      repository, plan, push and PR. Tests: `NX:tests/task-folder-registration.test.ts` (shape, Windows paths, rows,
      grouping, label-rebuilt environment, per-member removal with and without agent-config, a kept member, a folder
      with other content), `NX:tests/ship-set.test.ts` (task folder per member), `NX:gui/src/v3/worktrees.test.tsx`
      (task-folder section, en + de), `NX:gui/src/v3/adapter/environment-start.test.tsx` (task name), CLI help snapshots.
      remaining: agent-config half (W-H1): agent-config's cleanup root for a task folder (writer freeze 6.2); until it
      lands, with agent-config installed its `worktree:cleanup apply` still decides for a task-folder tree.
      blocked (2026-12-13): the Nexus half is built (#187, `NX:src/worktrees.ts` `taskFolderOf`); what remains is
      agent-config's cleanup root for a task folder (handover W-H1, 4.3), an agent-config change; `AC:` is writer-frozen
      here until cutover 6.2.
- [x] **5.4 ADR-012** records the owner's answer to its proposed amendment (B, parent =
      environment repository).
      done (2026-12-11): `NX:docs/adr/ADR-012-a-tree-of-its-own-and-one-step-to-ship.md` § Proposed
      amendment carries the owner answer above its status line; the status flips to Accepted
      when 5.2 is built.
- [ ] **5.5 The writes Node cannot confine around a tree** (no `mkdirat`, `openat` or `renameat` in Node; two Codex
      review passes of the confined-writes change, 2026-12-13). Each is a path-based step after the last check of its
      folder, so a folder (or an ancestor) swapped for a link in that moment gets the effect behind the link:
      - `git worktree add` (git's own mkdir and checkout): `NX:src/start-choice.ts:485` (plain tree,
        `<repo>/.worktrees/<name>`, ADR-012 decision 1, which no roadmap tracked) and `:549` (task folder). Git is
        given the checked real path, which strips links that exist when it is read, not one installed afterwards at
        the folder or any ancestor.
      - `git worktree remove` and the `update-ref -d` after it (`NX:src/start-choice.ts:710`, `:713`, pre-existing):
        git deletes by the registered path and updates refs in whatever checkout the path reaches then; the `fresh`
        fetch (`:224`, pre-existing) the same for objects and refs.
      - `copyIncluded` (`NX:src/start-choice.ts:637`): copies `.worktreeinclude` files into the new tree by path.
      - The exclusive mkdir that reserves a task folder (`NX:src/start-choice.ts:321`, from `NX:src/tree-set.ts:147`):
        one empty folder behind the link (pinned exactly by `NX:tests/task-folder-confined.test.ts`).
      - Transient effects the final-state sweeps cannot see: a non-exclusive folder's random-named temp folder made
        behind a link swapped in right before its mkdir (taken back by its random name), and the vendored aside
        rename of an empty folder that moves the link target's same-named entry to a random name and back
        (`NX:src/vendor/app-support/plain-dir.ts:349`, `asideConfined`); the entry is missing from its name meanwhile.
      - The vendored confined append (`NX:src/vendor/app-support/plain-dir.ts:266` create, `:312` take-back by path):
        an `exclude` file created behind a link swapped in right before the open exists until the take-back.
      - The root itself (`confinedAt`, `NX:src/start-choice.ts:282`): a parent of the repository or environment root
        swapped before its real path is read is trusted as the root.
      Options: (a) let git make the tree in a fresh folder of a private temp parent and move it in with one confined
      rename, then `git worktree repair`, and copy included files the same way; (b) a small native helper that acts on
      held folders (`openat`/`mkdirat`/`fchdir`; macOS and Linux, Windows needs its own) for the mkdirs, the append and
      git's working directory; (c) for the reservation, a marker file made with `O_EXCL` inside a folder renamed in.
      "Another local process already has the person's rights" is not an accepted reason to leave it (the store-root
      roadmaps closed this class elsewhere). Closes when one option is chosen (AI council), built, and a step sweep
      shows nothing behind a link swapped in after each step of each write above; the vendored append is changed in
      `packages/app-support` and re-vendored.
      decided (2026-12-13, panel: Claude Opus on another profile + Codex, each alone, two rounds; prompts, answers,
      probes and verdict in `agents/runtime/council/panel-tree-writes-confined/`, gitignored): round 1 split (seat A a
      fourth option (d), seat B (b)); between rounds it was measured that a folder held as the process's working
      directory takes relative fs calls and a child git there after a swap (macOS), and that today's `git -C main
      update-ref -d` deleted a victim's ref behind a git directory swapped during git's run while the held form did
      not; round 2 agreed: **(d) held working directory** for the reservation, the temp mkdir, the aside rename, the
      append and `copyIncluded`; **(a)+(d)** for both tree adds; an own confined removal instead of `git worktree
      remove`; (d) for the fetch and `update-ref -d`; an identity pin for the root; **no native helper (b) needed**.
      progress (2026-12-13, built): `packages/app-support` `inConfined` (chdir into the checked folder, device/inode
      checked after, back in `finally`; re-vendored into Nexus, Switch and Environment): the confined write, append,
      aside rename, rename and remove act by plain names inside the hold, so nothing exists behind a swapped link at any
      moment (closes the append create/take-back and the aside transient). `NX:src/start-choice.ts`: `plainFolderIn`
      makes, reserves (exclusive) and reads folders inside the hold, no random temp folder (closes the reservation
      mkdir and the temp-folder transient); `addTreeHeld` runs `git worktree add` from the held parent under a random
      one-part name, renames it in by plain names (never replacing a name taken meanwhile) and runs `git worktree
      repair` (closes both adds); `copyIncluded` makes folders by `plainFolderIn` and copies by the confined exclusive
      copy, source opened without following a link (closes `copyIncluded`); `removeWorktree` removes the tree, its
      `worktrees/<id>` entry and its branch through the confined removes and `update-ref -d` in the held git directory,
      keeps git's refusals (locked, submodules) and checks the git directory against the pin the tree was made with
      (`MadeWorktree.gitDir`) (closes the removal and the branch delete); the `fresh` fetch runs in the held git
      directory (closes the fetch); the git directory is asked without `--path-format=absolute`, which resolved a
      linked `.git` to its target. Tests: `NX:tests/confined-held.test.ts` (the hold; on Windows the held folder and
      its parent refuse a rename; transient sweeps of append, aside, rename, write), `NX:tests/task-folder-confined.test.ts`
      (every sweep now swaps also before the first step, counts every git call as a step and looks after every later
      step: reservation, `.worktrees`, task folders, both adds, `copyIncluded`, removal of a plain and a task-folder
      tree, the fetch — all show nothing behind the link); store sweeps' swap triggers resolve the plain name.
      remaining (why 5.5 stays open): (1) the root itself — a parent of the repository or environment root swapped
      before its real path is first read is trusted (no option closes it; the panel's answer is an identity pin, and a
      plain tree's repository has no registration to pin at); (2) windows inside git's own run, which a native helper
      would not close either: git's lockfile code uses absolute paths, and a git directory swapped while git runs
      (measured: the lock stays in the held directory, the ref change does not leave it). Each is a step below.
      blocked (2026-12-14): 5.5a–5.5e, 5.5h–5.5l and 5.5n–5.5r are done; what remains is 5.5f (git names its lock files by
      their absolute path, measured on released git and master; needs a git change upstream), 5.5g (Node has no held
      return or `rmdir` relative to a descriptor; needs a Node change), 5.5m (SQLite opens a file by a path it builds; needs
      a descriptor-relative open in `node:sqlite`) and 5.5s (the vault's looks and acts by name; needs identity-bound
      rename, remove and lookup in Node).
      decided (2026-12-16, council: anthropic and openai, 2 rounds, both "partial, no native helper now"): a native
      helper closes none of the four as asked. It cannot reach 5.5f (the window is inside git's own run), and `renameat`,
      `unlinkat` and `fstatat` bind the folder an entry is looked up in, not the entry, so they would not close 5.5s
      either. Done without native code: 5.5g, the git reads (5.5f) and the vault locks (5.5m), below. Native code comes
      back only if a measurement of `/proc/self/fd`, macOS `/.vol` and Windows handle pinning fails where the store is
      in reach, and then as an in-process addon for the vault alone that fails closed. Record (gitignored):
      `agents/runtime/council/responses/native-helper-5-5.md`.
      progress (2026-12-16): 5.5s done by the protocol the council asked for (below); what remains is 5.5f's writes and
      5.5m's store database and held-lock residue.
- [x] **5.5a The root's identity** (from 5.5's verdict): pin the device and inode of an environment repository's root
      where it is registered (Agent Environment) and refuse a mismatch, with the way back (re-pin after a real move,
      or removal); for a plain tree's repository say in ADR-012 what is trusted. Closes when a root swapped before its
      first read is refused for the environment repository, and the plain case is recorded.
      done (2026-12-13): `AE:src/root-pin.ts` pins the repository's folder (`statSync` bigint dev/ino; on Windows the
      volume serial number and the 64-bit file index) in the home's `roots/` store, written by `setup`'s first run and
      `project pin`; `findEnvironmentRepository` (every read: `project`, `setup`, `setup --undo`, `init`) refuses a
      pinned path holding another folder (a parent swapped for a link, or replaced) and the pinned folder found
      elsewhere (moved) with exit 2, `code: root-pin-mismatch` and the `repin` / `unpin` commands; re-pinning and
      `project unpin` are a person's act; `project --json` carries `pin`; store in `store-manifest.json`, contract §
      The root's identity, help + snapshot. Nexus: `confinedRoot` checks the pin for the reservation, the folders down
      to a member's place, the tree's and the emptied folders' removal (`TaskFolder.pin` → `at.pin` →
      `MadeWorktree.taskFolder.pin`); import and setup map the refusal to `environment-pin-mismatch`, the window's
      import shows it as its own toast (en+de). ADR-012 § The root's identity records what is trusted for a plain tree's
      repository (the folder the start's path reaches when it reads it; nothing registers it to pin at). Tests:
      `AE:tests/root-pin.test.ts` (9, red first), `AE:tests/setup.test.ts`, `NX:tests/task-folder-root-pin.test.ts`,
      `NX:tests/task-folder.test.ts` (5.5a case), `NX:tests/environment-import.test.ts`,
      `NX:tests/environment-setup.test.ts`, `NX:gui/src/v3/adapter/actions.test.ts` (5.5a toast, en+de).
      Codex review (two passes) closed: a registration through a link keeps that path (`via`); the spelled path and
      each walk candidate are checked before any file there is read; `plan`/`up`/`doctor`/`init`/`project init`
      check their folder too; a first pin never replaces one made meanwhile and pins only the folder that was read;
      a re-pin writes before it removes; store and identity read errors refuse; a Nexus start stops (no tree at all)
      on the refusal or an unreadable pin. Stated limits (contract § The root's identity): a same-user writer of the
      home, a process started inside the swapped folder (the held original is refused as moved), Windows' person's
      act (way out: delete the pin file).
- [x] **5.5b Git's own steps** (from 5.5's verdict): measure on Linux (strace) and Windows which of `git worktree add`,
      `fetch` and `update-ref` write by absolute path during their run, and whether `GIT_DIR=.` from a held folder
      keeps them relative; record what stays. Closes when each git call 5.5 lists has a measured row (macOS rows in
      5.5's panel record).
      done (2026-12-13): `scripts/probes/git-midrun.mjs` (logic tested by `tests/git-midrun-probe.test.mjs`) swaps the
      folder from git's own `reference-transaction` hook (a junction on Windows) for each call, held and by `-C`;
      `.github/workflows/git-midrun-probe.yml` (manual, non-gating) ran it on ubuntu, windows and macos (git 2.56.1,
      2.56.1.windows.2, 2.56.1; run 49071475284). 21 rows plus the Linux strace counts in
      `docs/evidence/git-midrun-2026-12-13.md`. Measured: `GIT_DIR=.` from a held folder keeps the ref and reflog writes
      relative (strace; held `fetch` and `update-ref -d` leave no change behind the link, their `-C` forms change it on
      every platform); git's lock files go by absolute path even then (strace, Linux: `<git dir>/./refs/...lock`), so
      after a swap the lock's commit or unlink reaches the path behind the link (finds nothing there: `fetch` exits 255, `update-ref -d` leaves `b1.lock` and
      `packed-refs.lock` in the held folder); Windows refuses to rename a held folder (EBUSY), so the held forms have no
      window there. What stays: the lock paths (5.5e), the add's absolute `GIT_DIR` (5.5e).
- [x] **5.5e The tree add's git directory and git's absolute lock paths** (from 5.5b's measurement,
      `docs/evidence/git-midrun-2026-12-13.md`): (1) `addTreeHeld` (`NX:src/start-choice.ts:531`) holds the tree's
      parent but passes the git directory as an absolute `GIT_DIR`, so a git directory swapped during the add gets the
      add's writes there: measured on Linux, Windows and macOS, the branch's reflog `logs/refs/heads/<branch>` is
      created behind the link (exit 255), and the `worktrees/<id>` entry and the branch are written by that path too
      (strace); (2) in every held form git takes, commits and rolls back its lock files by an absolute path (strace,
      Linux; the macOS rows leave the same locks; Windows refuses to rename a held folder), so after a swap a lock
      of the same name behind the link would be renamed onto its ref there or deleted, and the failed commit leaves
      its lock in the held folder (a later change of that ref is refused until it goes). Closes when the
      add's git-directory writes are held (or the swap is shown to have no window) and the lock class is either closed
      or recorded in ADR-012 with what is trusted, each with a step sweep or a probe row.
      done (2026-12-13): (1) `addTreeHeld` makes the add in two held phases: `git worktree add --no-checkout` in the
      held git directory (`GIT_DIR=.`, git's placeholder under a random name there, removed), the tree folder under a
      random name in the held parent with its `.git` and the entry's `gitdir` written by the confined write, the
      checkout as `read-tree --reset -u HEAD` in the held entry (`GIT_DIR=.`; no ref update, where `reset --hard` moved
      HEAD/ORIG_HEAD behind a link swapped in after the index), the rename into place, `post-checkout` in the tree
      (`git hook run`, on git before 2.36 the hook file, `hookDirect`); a git directory that is a link is refused.
      Probe rows `worktree-add-5.5e-entry` and `-checkout` (run 49081280124 of PR #186): stayed on Linux and macOS,
      no swap on Windows (EBUSY/EPERM); Linux strace: after the swap only the lock calls are absolute
      (`docs/evidence/git-midrun-2026-12-13.md` § The tree add of 5.5e). (2) Recorded in ADR-012 § The tree add's git
      directory and git's lock files: what is trusted (no swap of the git directory while git holds a lock, no lock of
      the same name behind such a link); every held git call that writes a ref looks again when git returns
      (`gitHeld(...).changed`) and refuses or reports: the add, the `fresh` fetch, the removal's branch delete,
      `project git --fetch`, Agent Environment's `setup` member fetch. What stays open: 5.5f. Tests:
      `NX:tests/task-folder-confined.test.ts` (the git directory swept before/after every step of a plain and a task
      tree add, red first; swapped during the branch's transaction, during the checkout by a smudge filter, a
      checkout hook that must never run (red under `reset --hard`); the lock class pinned; post-checkout once / failing
      / `hookDirect`; the removal's and the `fresh` fetch's mid-run swaps), `NX:tests/held-writes-elsewhere.test.ts`
      (member fetch), `AE:tests/setup.test.ts` (5.5e), `tests/git-midrun-probe.test.mjs`. Codex read-only review:
      two medium findings (hook on git before 2.36; a phase-1 swap's leftovers unnamed), both fixed with tests.
- [ ] **5.5f Git's lock files by their full path** (from 5.5e, ADR-012 § The tree add's git directory and git's lock
      files): git takes, commits and rolls back a lock file by an absolute path even in a held folder, so a folder
      swapped for a link while git holds a lock in it has a lock of the same name behind the link renamed onto its ref
      or index, or deleted; Nexus and Agent Environment detect the swap after git returns and refuse or report, they
      cannot stop that one rename or unlink. Closes when git can name its lock files relative to its working directory
      or a descriptor (a git option or release, measured by `scripts/probes/git-midrun.mjs` with no absolute lock call
      after the swap), or when these writes no longer go through git.
      progress (2026-12-13): measured in CI (`.github/workflows/git-lock-versions.yml`, Linux strace,
      `docs/evidence/git-lock-versions-2026-12-13.md`): the runner's git 2.56.1, v2.56.1 built from source and
      master all still rename or unlink a lock by its absolute path after the swap, so the step stays open; the
      workflow's weekly schedule re-measures released and master git.
      watched (2026-12-14): `.github/workflows/git-lock-versions.yml` runs every Monday (05:00 UTC cron; GitHub
      starts scheduled runs here hours late) and on dispatch, one Linux job per git (`runner`, `latest-tag`, `master`,
      the last two built from source), each uploading `locks-<git>.md` with its git version and build commit. The
      row that closes this step is `latest-tag` or `runner` reporting `absolute lock rename/unlink after swap: no`:
      its step "Flag env-repository 5.5f's closing row" then fails the run, so GitHub mails whoever last edited the
      schedule; `master` reporting `no` only leaves a notice (not a release). Pinned by
      `tests/workflows.test.mjs` ("the git lock watch"). Re-measured by dispatch, run 49303707160: `runner` git
      2.56.1 yes, `latest-tag` v2.56.1 (`03b41523c5`) yes, `master` `effcdde351` (reports 2.98.0-rc1) yes; 9 / 9
      swaps each, every lock commit or rollback after the swap absolute, none relative or by descriptor.
      progress (2026-12-16, council decision under 5.5): the window is now in git calls that write only. Every `git
      status` reader runs with `GIT_OPTIONAL_LOCKS=0` (added to resume's dirty probe, the approvals status reader and
      the `changes`, `diff` and `shelf` helpers in Nexus, and Agent Environment's change check). Porcelain `git diff`
      rewrites a stale index even with `GIT_OPTIONAL_LOCKS=0` or `--no-optional-locks` (measured on git 2.39), so Nexus
      `changes` and Agent Environment's change check read with `diff-index --numstat` (by content, never writing the
      index; `--name-only` would name files whose only change is a newer mtime). Tests, each seen red against main:
      `NX:tests/optional-locks.test.ts`, `apps/agent-environment/tests/units.test.ts` ("a dev server watches only
      when…"). Not done: moving the git directories of trees the platform makes out of an agent's reach. A linked
      tree's git directory already lives in its repository's `.git/worktrees/<id>`, outside the tree, and the held calls
      pass `GIT_DIR` explicitly (5.5c, 5.5e); a separate git directory per tree would change how every tree is made and
      is not taken up here. Recorded in ADR-012 § The tree add's git directory and git's lock files.
- [x] **5.5c The same writes outside start-choice** (found by 5.5's defect search): `git worktree remove` in
      `NX:src/worktrees.ts:464` (`worktrees remove`), the project fetch in `NX:src/project-git.ts:122` and Agent
      Environment's member fetch (`apps/agent-environment/src/setup.ts:336`) act by path as 5.5's sites did. Closes
      when each runs through the held form (or records why not) with a step sweep.
      done (2026-12-13): all three run through the held form, each sweep seen red against main first.
      `worktrees remove` no longer runs `git worktree remove` (it deletes by the registered path, so holding git's
      working directory would not help): `NX:src/start-choice.ts` `removeLinkedTree` keeps git's refusals (locked, a
      submodule by `worktrees/<id>/modules` or a gitlink in the index, modified or untracked files, read in the held tree
      with `GIT_DIR=.git`), then removes the tree and its entry through `dropTree`'s confined removes; the branch stays.
      `fetchMember` (`NX:src/project-git.ts`) holds the member's own git directory, reached by plain names from the held
      member (a linked tree's entry from its repository's git directory, read from the `.git` file, since git names it by
      its target), and fetches there with `GIT_DIR=.` and `--no-recurse-submodules` (a recursion would reach each
      submodule by path). Agent Environment's `fetch` (`apps/agent-environment/src/setup.ts`) holds `<member>/.git`
      reached from the pinned repository (`confinedFolder`) through `runGit({ held })`; its read checks now pass
      `--no-optional-locks`, which stops `git status` refreshing the index by path. Tests: `NX:tests/held-writes-elsewhere.test.ts`
      (removal with `.worktrees`, the tree or the git directory swapped before or after any step, git calls included;
      fetch with the member or its git directory swapped; a linked-tree member and its swapped entry; submodule kept),
      `NX:tests/worktrees.test.ts` (no `git worktree remove` call, untracked file keeps the tree),
      `apps/agent-environment/tests/setup.test.ts` 5.5c sweeps (member and its `.git` swapped before or after any step;
      neutralising the hold turns the `.git` sweep red). The step sweep moved to `NX:tests/step-sweep.ts`, shared with
      `NX:tests/task-folder-confined.test.ts`. What stays: the root class of 5.5a (a member or repository ancestor swapped
      before its first real-path read is trusted) and git's own run (5.5b).
      review (Codex, read-only, 2026-12-13): fixed with a test each — the removal is bound to the registration it
      checked (the entry's `gitdir` names this tree's `.git`; `dropTree` takes the checked tree's device/inode and entry
      id), its reads set `GIT_WORK_TREE=.` so `core.worktree` cannot point them at a clean copy, a large index listing is
      not refused for its size, an emptied `worktrees/` goes as git removes it; the project fetch refuses a remote given
      as a relative folder (it would resolve from the git directory); Agent Environment refuses a member `.git` that is a
      link to another repository's `.git` below the root (the held folder must be at the member's own place) and a
      member folder gone between two checks skips that member instead of ending setup (the sweep now fails on an
      escaping exception). Second pass, fixed with a test each: a tree that sets `core.worktree` is kept (the
      ignored-file check read the folder it names); remote URLs are checked as git uses them (`ls-remote --get-url`,
      after `url.<base>.insteadOf`) in both fetches; Agent Environment matches the held `.git` to the member's place by
      device and inode, every folder on the way a plain one, so a folder spelled in another case on a case-insensitive
      file system is still fetched. Left for 5.5d: findings on the shared confined removal, the hold and a held git
      directory's descendants.
- [x] **5.5d The confined removal's descendants and the hold's return** (from 5.5c's Codex review; pre-existing in
      `packages/app-support` `removeConfined`/`inConfined`, used by 5.5's and 5.5c's removals alike): (1) the recursive
      remove renames the entry aside in the held parent, then Node's `rmSync` walks its descendants by path, so a
      descendant swapped for a link during that walk can have files deleted behind it; (2) `dropTree` ignores a failed
      removal of the `worktrees/<id>` entry after the tree went, so a removal is reported done with a stale registration
      (git prunes it later); (3) `inConfined` returns to the earlier working directory by its path, so a folder swapped
      there meanwhile becomes the process's working directory; (4) a held git directory's own subfolders (`objects`,
      `refs/remotes`, a linked tree's `commondir` target) are opened by git by name, so one swapped for a link before
      git starts takes fetched objects or refs behind it; (5) `dropTree` compares the tree's identity and entry id, then
      `removeConfined` takes its own snapshot: a plain folder put at the name in between, or another registration put at
      `worktrees/<id>`, is removed unchecked. Also: the sweeps observe steps at the return of a watched call, never
      inside `rmSync`'s own walk or git's run, and Agent Environment's sweep never leaves the member name absent. Closes when the remove walks descendants held one
      folder at a time (or records why not), a failed entry removal is reported, the hold returns by a held handle or
      records why Node cannot, and a sweep steps inside the recursive walk.
      done (2026-12-13): each item seen red first, then fixed in `packages/app-support` (re-vendored into Nexus, Switch
      and Environment) and its callers. (1) `removeConfined` with `recursive` walks the removed folder one folder at a
      time (`removeTreeHeld`): entered by its plain name from the held folder above, checked by device and inode, emptied
      by plain names, left by `..` and checked again; a link is removed as a link, never entered; `recoverAsides`
      finishes a stopped remove the same way. (2) `dropTree` reports a `worktrees/<id>` entry that stayed after the tree
      went: `worktrees remove` says it (`registrationLeft` in `--json`, the text after "But", an alert toast in the
      window, en+de), a start's rollback prints it (`removeWorktree`'s `left`). (3) `inConfined` returns through
      `/proc/self/fd` on Linux; on macOS (`/dev/fd/N` refused, measured) and Windows by the path with the identity
      checked after, the file system's root when the path reaches another folder. (4) `linksBelow` / `gitDirLink`: a git
      directory holding a link among its entries or below `objects`, `refs`, `logs` is refused before git starts in
      Nexus's fresh fetch, `worktree add` (also `worktrees`), `update-ref -d` (the branch then stays and is said) and
      `project git --fetch` (a linked tree's entry and its repository's git directory), and in Agent Environment's member
      fetch. (5) `removeConfined(…, {expect})`: the tree and its entry are removed only while each is the folder checked
      (`removeLinkedTree` reads the entry's identity around its registration check). The Environment sweep now also
      leaves the member name absent (no defect found: setup still answers). Tests: `NX:tests/confined-held.test.ts`
      (walk sweep stepping inside the walk, return), `NX:tests/held-writes-*.test.ts` (one removal sweep per file; replaced tree and entry
      after every step, entry left reported for `removeTree` and `removeWorktree`, six git-directory link cases),
      `NX:gui/src/v3/worktrees.test.tsx` (toast en+de), `apps/agent-environment/tests/setup.test.ts` (absent sweep, two
      link cases). What stays is recorded in ADR-012 § The confined removal and the hold: the return on macOS and
      Windows (5.5g), the instant before a now empty folder's `rmdir` (5.5g), and the moment between the link check and
      git opening a folder, which is git's own run (5.5b's measurement, 5.5e). First
      review (Codex, read-only, 2026-12-13), fixed with a test each, seen red against the first version: the walk checks
      the removed folder's identity as the aside rename saw it before it removes anything, and a refused remove puts the
      entry back only while the name is free and the aside name still holds it; a remove stopped after part of a folder
      went leaves the rest aside and throws "removed in part", never a half-removed folder under its name; `linksBelow`
      enters each folder held and checked (a folder swapped during the scan is never read through), and every git call
      runs its link check in the hold that starts git, after the remote lookups (`gitHeld`/`runGit` `guard`); a
      `commondir` file is refused in a standalone `.git` (Nexus and Environment) and must name the checked common
      directory for a linked tree's entry; `reftable` is in the checked set; `removeWorktree` binds its removal to the
      tree and registration it checked; a registration that could not be read (not missing) is reported, a failed
      `update-ref -d` says the branch stayed, and a start's rollback and a lost name race append what stayed; the
      Windows chmod retry runs only while the name is the plain file seen; the hold's descriptor is closed on every way
      out; `confined-ops`' interrupted-remove test stops the walk itself; snapshots compare bytes. Left as 5.5h:
      `worktrees remove`'s own checks before the identity is taken (`NX:src/worktrees.ts`, changed concurrently). Left as
      5.5i: settling a remove stopped part-way in each caller.
      Second pass, fixed with a test each: a start refuses a checkout whose `.git` holds a `commondir` (git and `worktree
      list` would name the other repository, which got the tree) and `commonDir` checks git's answer against the
      checkout's own `.git` (`gitDirAt` never takes an empty answer as the folder itself); `commondir` and `gitdir` are
      read as git reads them (trailing CR/LF only, joined without folding `..`), so a trailing space names a different
      folder; `worktree repair` runs only while the new tree and its `.git` are the plain folder and file the add made
      (since 5.5e the add runs no repair: its `worktree add` and `read-tree` run the same link check, and its take-back
      is bound to what it made);
      an aside name's tag records the moved entry's inode, and `recoverAsides` and Environment's undo finish a stopped
      remove only on that entry (an entry left by an earlier version is kept and reported); a hold inside a hold that
      cannot get back stops the outer one, and a git call checks its hold again after its guard; `linksBelow` looks at
      every folder it entered once more when it ends; a file whose name is not UTF-8 is removed by its bytes, a folder so
      named stops the walk; `removeLinkedTree` requires the `.git` file to name exactly `worktrees/<id>`; a hold failure
      during the branch delete is said; a lost name race whose half-made tree stayed stops the start, named; Environment's
      origin and clean checks read the held `.git` and its own parent, and its undo removes a member and a stranded
      removing entry by the held walk (it used `rmSync` by path, the same defect as (1)).
- [x] **5.5g What Node cannot hold** (from 5.5d, recorded in ADR-012 § The confined removal and the hold): (1) on macOS
      and Windows the return from a hold is by the earlier folder's path (Node has no `fchdir`; macOS refuses
      `chdir("/dev/fd/N")`): a path swapped meanwhile ends at the file system's root instead of the folder left; (2) the
      instant between the `lstat` of a now empty folder of a removed tree and its `rmdir` by name, in which an empty
      folder put there would be removed; (3) on Windows, the instant between the re-checked `lstat` of a read-only file
      whose remove was refused and the `chmod` that makes it writable (measured on windows-latest, Node 22.17 and 24:
      libuv's unlink removes a read-only file itself, so the retry is not reached there; the test checks that first). Closes when Node offers a held return (`fchdir`, or `chdir` to a descriptor's
      path on macOS) or `rmdir` relative to a descriptor and the hold uses it, with
      `NX:tests/confined-held.test.ts`'s return test asserting the folder left on every platform; re-check on each Node
      major.
      done (2026-12-16, without native code, council decision under 5.5; the owner chose it): the step closes on what
      reaches outside the held folder, which is what 5.5 guards. (1) The return never acts in another folder: it lands
      in the folder left (Linux, by `/proc/self/fd`) or, when the path now reaches another one, at the root, and a hold
      inside a hold stops there instead of going on; no caller relies on the working directory after a hold, since every
      path it passes is absolute (`NX:tests/confined-held.test.ts` "5.5d 3", "5.5d review 7"). Landing in the folder
      left on macOS and Windows too is not part of the closure: it needs an `fchdir`. (2) The `rmdir` of an emptied
      folder by its name never follows a link put there between its check and the `rmdir` (POSIX refuses it, Windows
      removes the link itself): new test "5.5g 2", seen red with the `rmdir` neutralised to follow the link; what stays
      is that an empty folder put at that name inside the removed tree is removed instead, an entry of the held tree.
      (3) The Windows retry makes a read-only file writable through a descriptor opened by its name and checked to be
      the file seen (`fchmod`), never by the name (`packages/app-support/src/plain-dir.ts` `unlinkHeld`, vendored into
      the three products): new test "5.5g 3" (Windows, skipped where libuv's unlink removes a read-only file itself).
      Recorded in ADR-012 § The confined removal and the hold.
- [x] **5.5h `worktrees remove`'s checks bound to the tree it removes** (from 5.5d's Codex review): `removeTree`
      (`NX:src/worktrees.ts`) decides on the listed HEAD (merged) and the ignored files by path before
      `removeLinkedTree` takes the tree's and its registration's identity, so another linked tree of the same repository
      put at the path in between is removed on the first tree's checks. Closes when the identity is taken before those
      checks and passed through (the HEAD bound to it), with a step sweep that puts a second linked tree at the path
      after every step. Not done in 5.5d because the tree-removal start-claim lane changed `removeTree` at the same time.
      done (2026-12-13): `bindLinkedTree` (`NX:src/start-choice.ts`) takes the held git directory, the tree's parent,
      the tree, its `worktrees/<id>` entry (validated as before, identity read around the check) and its HEAD read in the
      held tree; `removeTree`'s own rule takes it before anything is decided, refuses a HEAD other than the listed one,
      checks the merge on that HEAD, lists and hashes the ignored files in the held tree (`unreproducibleIgnored`'s
      `held`), and passes it to `removeLinkedTree`, which refuses when a fresh take differs (tree, parent, git
      directory, entry or HEAD). Seen red first: the second tree was removed after steps 56–80 of 216; with the final
      compare neutralised after 99–127; with the held listing neutralised the swap-and-back sweep lost the first tree's
      ignored file. The outcome stays `refused` (CLI text, `--json`, the window's existing "kept" toast with the
      reason, MCP unchanged in shape). Recorded in ADR-012 § The confined removal and the hold. Tests:
      `NX:tests/held-writes-swapped-tree.test.ts` (a second linked tree, unmerged and with an ignored file, moved to the
      path after every step), `NX:tests/held-writes-swapped-back.test.ts` (the second tree there for one step, the first
      moved back). Codex read-only review: no findings.
- [x] **5.5i A remove stopped part-way, settled by each caller** (from 5.5d's second Codex review, M9): since 5.5d a
      recursive `removeConfined` that stopped after part of a folder went throws "removed in part" and leaves the rest
      under its aside name (`.<name>.<pid>-<tag>.removing`). Only `recoverAsides` finishes such an entry, and it runs
      on four folders: a provider's profiles (`NX:src/profiles.ts:271`, `:770`), a shared profile (`NX:src/share.ts:193`)
      and the held store (`NX:src/store-guard-io.ts:85`, `SW:src/store-guard-io.ts:86`). Every other caller drops or
      rethrows the error, and the rest stays aside with nothing to finish it or say it is there:
      the vault (`NX:src/library.ts:314`, `:334`, `:337`: a replaced copy removed in part leaves the session without a
      copy, under no name, while its row stays; `:405` a restore's take-back), the file journal
      (`NX:src/files/journal.ts:158`, `:261`, `:317`, `:323`, `:391`, `:396`), the legacy profile migration's old
      folder in the root (`NX:src/profiles.ts:1008`; `:992` is in `<root>/claude`, which `listProfiles` recovers),
      a start's take-back of a half-made tree (`NX:src/start-choice.ts:670`, `:688`, `:725`; reported in the start's
      error, never finished) and `dropTree` (`:930`, `:941`; reported as kept or left), and Agent Environment's undo
      (`AE:src/setup.ts:716`, `:777`; reported). Evidence: `NX:tests/confined-held.test.ts` "a removal stopped
      part-way leaves the rest aside" shows the `.removing` entry staying; no caller above calls `recoverAsides` on its folder (`grep -rn recoverAsides(`).
      Closes when each caller either finishes its own folder's aside entries where it already reads the folder (the
      vault and the journal on their next read, the root on the migration's next run) or reports the entry by name in
      its result, each with a test that stops the walk part-way and checks the caller's outcome.
      done (2026-12-13): a recursive `removeConfined` stopped part-way throws `RemovedInPart` (`packages/app-support`,
      re-vendored; same message, with `aside`), and `isAside` names an aside entry. Each caller, its test seen red first
      unless said: the vault (`vaultCopy` runs `recoverAsides` on its account folder; a stale tmp or a replaced copy
      removed in part no longer aborts the copy, so the new copy is swapped in under the session id and its row stays
      true; a stopped cleanup never replaces the copy's own error; `vaultRestore` takes every write back on its own and
      names what could not be taken back in the original error, its code kept; `vaultClear` finishes the account
      folders' stopped removes first and names what still cannot be removed in `left`, text and `--json`); the file
      journal (`prune`, so every `begin`, and `clear` run `recoverAsides`; a remove in part no longer throws out of
      `drop`, `clear`, `prune` or `lock`); the legacy profile migration (`recoverAsides` on the root at its start; the
      old folder removed in part still counts as moved and keeps the marker unwritten, so the next launch finishes it;
      an aside entry is never taken for a v1 profile; our own copy in `claude/` removed in part is left for
      `listProfiles`, untested: the copy makes no folder that cannot be emptied); a start's take-back and `dropTree`
      already named the aside entry in the start's error and `worktrees remove`'s reason (pinning tests, sensitivity
      checked by breaking each message), and the failed `worktree add` branch now says a placeholder it could not take
      back instead of swallowing it (untested: git removes its own empty placeholder); Agent Environment's undo already
      named the `.removing` entry and the next undo finishes it (pinning test, sensitivity checked). Tests:
      `NX:tests/confined-held.test.ts` (typed error, `recoverAsides` finishes it), `NX:tests/library.test.ts` (four
      5.5i cases), `NX:tests/files-ops.test.ts` (two), `NX:tests/migration.test.ts` (one),
      `NX:tests/partial-remove-start.test.ts` (start take-back, `removeWorktree`), `AE:tests/setup.test.ts` (one). All
      stop the walk with a folder the process may not write (POSIX, not root; skipped on Windows). Codex read-only review
      (prompt and verdict recorded): `vaultClear` reported success with a stuck aside entry left, fixed with `left` and
      a test seen red; a journal test said to not prove "the next begin finishes it", rejected (lifting the permission
      removes nothing; only `begin`'s `recoverAsides` does). Found on the way: 5.5j.
- [x] **5.5j The vault's deletes walk by path** (found by 5.5i): `vaultDelete` (retention, `NX:src/library.ts`) and
      `vaultClear` remove a copy folder with `fs.rmSync(…, { recursive: true })` by its path after `vaultTarget` checked
      each folder on the way by `lstat` and `realpath`, so a folder of the vault or of the copy swapped for a link
      between the check and the walk (or during it) has files deleted behind the link: the defect 5.5d (1) fixed for
      `removeConfined`. Closes when both remove through the account folder held (`confineDir`/`existingConfined` and a
      recursive `removeConfined`, its `RemovedInPart` finished by the next copy as 5.5i does), with a step sweep that
      swaps the account folder and a folder inside the copy for a link after every step.
      done (2026-12-13): `NX:src/library.ts`: retention's `vaultDelete` and `vaultClear` remove a copy (and an interrupted
      copy) by its plain name through the account folder held as it was checked (`existingConfined`, recursive
      `removeConfined` bound to the folder's device and inode as it was chosen), and an emptied account, provider or vault
      folder through its held parent (`emptyFolder`, bound to the folder seen empty); `vaultClear` lists, looks at and
      reads the account folder inside the hold and refuses a plan whose account folder changed (gone, renamed, swapped or
      appeared after it was taken); a copy refused at removal keeps its row, its pin and its auto-keep setting, is left
      out of `removed`, `released` and `bytes`, and is named in `left`; a remove stopped part-way frees the name and its
      rest is finished by the next copy into the account (`vaultCopy`'s `recoverAsides`) or the next `vaultClear`, which
      names it in `left` until then; retention deletes a row only while it is the row chosen (`copied_at`). CLI text,
      `--json` and the window keep their shape (`left` existed since 5.5i; no new outcome text); MCP has no vault tool.
      `NX:tests/step-sweep.ts` may also step after Node's JavaScript `realpathSync` (opt-in; the sweeps written before
      keep their counts), which `vaultTarget`'s check ends with. Seen red first: the account-folder sweeps of retention,
      the account clear and the full clear (copies and an interrupted copy deleted behind the link); the inner-folder
      sweeps were green on the old code because Node 26's `rmSync` walk is native and one step, and go red against a
      by-path walk (also one that renames aside first); every sweep red with the fix neutralised. Recorded in ADR-012
      § The confined removal and the hold. Tests: `NX:tests/vault-delete-held.test.ts` (account folder and a folder of
      the copy swapped after every step for retention, account clear and full clear, the inner one also while the copy
      is walked under its aside name; a copy that stayed after the account folder was swapped, renamed or swapped and
      put back after any step from the clear's hold on; another copy put at the name right before the removal, for
      retention and clear; a pinned copy refused keeps pin, row and auto-keep), `NX:tests/library.test.ts` (5.5j:
      retention and clear stopped part-way). Codex read-only review, two passes (prompts and answers in the lane
      scratchpad `vaultdel-codex-*`): first pass, all five fixed with a test seen red (a replacement copy removed on the
      first copy's checks; pins released for a copy that stayed; the account renamed or swapped-and-back around the
      listing; cleanup able to throw after removal, wrapped, untested since no reachable throw was found; the inner
      sweep never landing during the walk). Second pass: the opt-out kept for a refused copy, fixed with a test; the
      pinned test's Windows refusal, skipped there with the reason; the account renamed before the clear takes it
      rejected (an account gone before the clear looked is a missing copy to it, as before, and its rows are stale);
      two new steps below. Third pass (the changes after the second, prompt and answer recorded): the opt-out set back
      under a concurrent clear, added to 5.5k; the refused-copy settings untested on Windows, now tested on every
      platform with a refused rename (both earlier settings, and a conversation one part of which went), seen red with
      the set-back neutralised.
- [x] **5.5k The vault's copy, retention and clear serialised per account** (from 5.5j's second Codex review): a
      `vaultCopy` in another process (the background round and the CLI) that publishes a new copy and writes its row
      between retention's read of the rows and its identity check has the new folder removed on the old row's decision
      (the new row stays, pointing at nothing); one that publishes between `vaultClear`'s removal and its row delete
      keeps the new folder while the clear deletes its row and releases its pin; and (third review pass) a clear whose
      copy is refused sets back an auto-keep opt-out that a concurrent clear of the same conversation relied on. The first
      two predate 5.5j (the old code removed whatever was at the name). Closes when copy, restore, retention and clear of one account run under one lock (the
      vendored `withConfinedLock` in the held account folder, or a store transaction both sides take), with a test that
      publishes a copy at each step of a prune and of a clear and checks folder and row agree after.
      done (2026-12-13): `NX:src/library.ts`: copy (the whole copy, `recoverAsides` to its row), restore, each retention
      removal and clear of an account run holding that account's lock: `BEGIN IMMEDIATE` on an empty SQLite file of its own
      beside the store (`vaultLockFile`, `<store>/vault-locks/<hash>.db`, the hash of the vault's real path and the account,
      case-folded). Chosen over the vendored `withConfinedLock`, whose lock folder is made by its full path inside the
      account folder (an account folder swapped right before that mkdir gets it behind the link; seen with the 5.5j
      sweeps) and taken over by age, and over a store transaction, whose one write lock event ingest waits on through a
      clear's removals; the OS drops this lock when its holder ends, so a crashed holder leaves nothing to judge stale. A
      clear locks every account in its scope (folders and rows, an account with rows and no folder too), reads what it acts
      on once inside the locks and acts only on what it locked (an account appearing meanwhile is taken on a next pass); an
      account this process already locks is `VaultBusy` at once (no self-wait); another process is waited for 10 s per lock
      (2 s per copy in a retention round, which leaves it to the next round); retention deletes only while the row matches
      the one chosen (`copied_at`, `bytes`, `sha256`; a same-millisecond replacement with the same transcript and size
      passes, and its folder and row then go together). CLI text, `--json` and the window keep their shape: a busy account is the
      existing error path (`nothing removed: …`, the restore toast's `{reason}`), no new outcome text; MCP has no vault
      tool. New store `vault-locks` in `NX:store-manifest.json`. Recorded in ADR-012 § The confined removal and the hold.
      Seen red first (in-process actor): retention left a row without its folder after step 1, both clears a folder
      without its row, the opt-out set back after step 20. Sensitivity with the lock neutralised (another process as the
      actor): both clears, the opt-out, the row-only clear, the restore and the holder tests red; retention's own row
      re-check alone keeps its folder and row agreeing (red only with both off). Tests: `NX:tests/vault-account-lock.test.ts`
      (another process copies, clears or prunes after every fs step and store call of a prune, a clear of the account, a
      clear of the whole vault (also a first copy into an account it has not seen) and a restore; the opt-out with a
      folder and with rows only; a nested copy refused at once; a live holder in another process refuses copy, restore,
      clear (also under another spelling) and retention; a holder killed with SIGKILL lets go; nothing of the lock in the
      vault), `NX:tests/vault-delete-held.test.ts` and `NX:tests/library.test.ts` unchanged and green. Codex read-only
      review, two passes (prompts and answers in the lane scratchpad `vaultlock-codex-*`): first pass on a lock file in the
      account folder (pid-based): 4 highs (a clear removing a live copy's staging folder; a nested copy in one process;
      stale takeover moving a live lock; a paused maker's lock reaped) and the mediums, answered by the SQLite lock and the
      whole copy under it; second pass: the whole vault's clear acting on an account it had not locked, two spellings of
      one account, retention hiding a store error, a listing `ENOENT`, test gaps — each fixed with a test (the unlocked
      account seen red with the check neutralised); the lock folder opened by path and a copy stopped between swap-in and
      row are the two steps below. Third pass: the emptied provider folder's tidy (moved aside, then `rmdir`) carried off
      a copy another account published into it while a third recreated the folder, seen red (step 123 of a clear) and
      fixed with one `rmdir` by plain name in the held parent; the background round's copy and retention now ask "still
      kept / still unkept" under the lock (`onlyIf`, a pin before retention's lock keeps the copy; seen red with the check
      neutralised); the retention test's fresh-copy assertion made strict; the lock held by inode (a lock file renamed
      while held) folded into 5.5m; reads by path (manifests, listings) stay what ADR-012 records as trusted. Fourth pass
      (on the third's fixes): the tidy's `rmdir` would remove a Windows junction, now a plain folder only; retention could
      delete the last copy of a transcript deleted while it waited for the lock, now asked again under the lock (seen red
      with the check neutralised); the test clock made independent of the date it runs on; keep state written without the
      lock and restore's destinations chosen before it are 5.5o.
- [x] **5.5l `recoverAsides` puts a stopped rename back by path** (from 5.5j's second Codex review; `packages/app-support`
      `putBack`, reached from `vaultCopy`, `vaultClear`, the profiles, the shared profile and the held store): a
      stopped remove is finished in the hold (5.5d), but a stopped rename's entry goes back by `link`/`rename`/`unlink`
      on absolute paths after a separate `stillConfined`, so a folder swapped for a link in between has an entry there
      carrying the same random aside name renamed, linked or unlinked (recorded as trusted in `recoverAsides`' own
      comment). Closes when `putBack` acts by plain names inside the hold with the entry's identity checked, re-vendored,
      with a sweep that seeds a stopped rename and swaps the folder after every step.
      done (2026-12-13): `packages/app-support` (re-vendored into Nexus, Switch and Agent Environment): each
      `recoverAsides` pass runs inside the folder held (`inConfined`) and lists it, looks at each aside entry, finishes a
      stopped remove and puts a stopped rename back by plain names (`putBack` takes plain names: hard link and the aside
      name's removal for a file, a new link for a link, a rename for a folder); right before each step on the aside
      entry it checks the entry is still the one looked at (device and inode), so another entry put at the aside name
      is kept, never put back or unlinked; the per-entry `stillConfined` by path is gone (a swap during the pass acts on
      nothing: POSIX keeps acting in the held folder, Windows refuses the swap). Callers unchanged: the result keeps its
      shape. Seen red first: the sweep (stopped renames of a file, a folder, a link and an aside of an aside; the folder
      swapped for a link before the call and after every step, `linkSync`, `symlinkSync` and `readlinkSync` counted as
      steps) with renames, links and unlinks behind the link on the old code; the identity test red with the identity
      checks neutralised (folder and link put back in place of the entry looked at; a file was already undone by the
      check after its link). Recorded in ADR-012 § The confined removal and the hold. Tests:
      `NX:tests/confined-held.test.ts` (two 5.5l tests; its snapshot now records links), `NX:tests/confined-ops.test.ts`
      (the raced put-back's double link matched by its plain name). Codex read-only review (prompt and answer in the
      lane scratchpad `rmputback-codex-*`): no correctness finding; two test gaps fixed (the replacement entry asserted
      to stay at the aside name and reported `kept`; swaps asserted to happen on Windows too, between passes).
- [ ] **5.5m SQLite files opened by a path SQLite builds** (from 5.5k's second and third Codex reviews): the vault's account locks
      (`NX:src/library.ts` `withAccountLock`, `<store>/vault-locks/<hash>.db`) are opened while their plain folder is held
      as the working directory and checked again once the lock is taken, but SQLite turns the name into a full path
      (`getcwd`) and opens that, so a `vault-locks` folder swapped for a link and put back within that open leaves the lock
      on another file while the check passes; the store's own database (`agent-switch.db`) is opened by its full path the
      same way. Also a link at `<hash>.db` reaches SQLite before the check refuses it, and the store folder swapped
      before `vault-locks` is made gets that folder made behind the link. And the lock is held on the file SQLite opened:
      a lock file renamed or removed while held (nothing in Nexus does; `uninstall --force` does) lets another opener
      make a new one. Closes when the lock (and the store) is opened relative to a held descriptor and the opened file's
      identity is checked against the held folder's entry (and while held), with a sweep that swaps the folder and the
      file around the open; needs a SQLite open that Node's `node:sqlite` does not offer today.
      progress (2026-12-16, council decision under 5.5): the vault locks are bound to their file without a new open. Each
      lock file carries a mark in its SQLite header (`application_id` a fixed value, `user_version` random per file),
      written once through a descriptor of the plain name in the held folder (`O_NOFOLLOW`, checked against its entry;
      a lock file made before marks is empty and is marked on its next use) and only read by SQLite. Once the lock is
      taken it counts only when the entry is still that file and SQLite reads that mark (`NX:src/library.ts`
      `markedLock`, `withAccountLock`). The council's own proposal wrote a nonce through the connection; that write
      lands in the other file in exactly the case it detects (another SQLite database of the person's included), so the
      mark goes through the descriptor instead. Measured first: a lock left by today's code is 0 bytes, and a hand-made
      one-page header passes `PRAGMA integrity_check` and stays byte-identical under `BEGIN IMMEDIATE`. Closed by it: a
      lock left on another file by a swap around the open, and a link or another file at `<hash>.db` (refused before
      SQLite opens it, never written). Tests: `NX:tests/vault-lock-mark.test.ts` (another database swapped in for the
      open and the lock file put back before the check: refused, that database byte-identical; seen red with the mark
      check neutralised; a foreign file at the name; an empty lock file marked). Still open: the store's own database
      (`agent-switch.db`, WAL, opened by its full path), the store folder swapped before `vault-locks` is made, and a
      lock file renamed or removed while held.
      progress (2026-12-17): the store folder swapped before `vault-locks` is made is closed. `Store.open` keeps the real
      folder it opened the store in, by its identity from before the open and checked again after it (`Store.folder`),
      and `withAccountLock` makes `vault-locks` below that folder with `confineBelow` instead of resolving the store's
      path again (`NX:src/store/store.ts`, `NX:src/library.ts`). A store folder swapped for a link after the open is
      refused with nothing made behind the link; a store opened through a linked folder keeps its locks in the folder
      it was opened in, as before. Test: `NX:tests/vault-lock-folder.test.ts`, seen red against main (the copy ran and
      made `vault-locks` behind the link). Still open: the store's own database (`agent-switch.db`, opened by its full
      path, which a folder swapped before the open redirects) and a lock file renamed or removed while held.
      progress (2026-12-17): a lock file removed while held is closed for Nexus itself. The only remover,
      `uninstall --force`, first takes every vault lock without waiting (`NX:src/library.ts` `holdEveryVaultLock`,
      `NX:src/commands/system.ts`): one held elsewhere stops it with nothing removed and every lock it took let go; the
      rest are held through the removal (on Windows, which cannot remove an open file, let go right before it). A link
      at a lock's name is not opened. Tests: `NX:tests/vault-lock-uninstall.test.ts`, `NX:tests/cli-e2e.test.ts`
      ("`uninstall --force` stops, removing nothing…"), each seen red with the hold neutralised. Still open: the
      store's own database (`agent-switch.db`, opened by its full path; needs a SQLite open relative to a held
      descriptor, which `node:sqlite` does not offer) and a lock file renamed or removed by something outside Nexus.
- [x] **5.5n A vault copy stopped between its swap-in and its row** (from 5.5k's second Codex review; pre-existing): a
      `vaultCopy` that dies after it removed the old copy, or after it renamed the new one in and before the row is
      written (a crash, or a failed row write), leaves no folder under an old row, or a new folder under the old row's
      hash; restore refuses it (a missing copy, or "does not match its hash"; a replacement whose transcript matches but
      whose session or history differs restores under the old row), and only a later copy settles it: the background round's
      copy when the transcript changed since the row's `sourceMtime`, else none (a forced copy of an unchanged transcript
      stays broken until the next `sessions vault <session>`). Closes when a copy's
      publication is recoverable (a record written before the swap that the next copy, restore or clear settles), with a
      test that stops a copy at each of those steps and checks folder and row agree after the next operation.
      done (2026-12-14): `NX:src/library.ts`: before the old copy goes, `vaultCopy` records the row it will write, its
      staging folder and a random publication name also written into the staged manifest (`vault_publishing` in the
      store, made on first use); row and record removal are one store transaction (`Store.write`); once recorded, a
      failing copy leaves the staged copy to the settling. The account's next copy, restore, retention (before it plans)
      and clear, `sessions vault <key> restore` before it looks for the session (`vaultSettle`) and the vault pin
      (`keepCopied`) settle every record of the account under its lock: `recoverAsides` first (a rename into place
      stopped half-way leaves the staged copy under an aside name; nothing decided while one cannot be put back), then the
      staged copy renamed in (published only if what arrived at the name is the folder verified), the row written, the
      record dropped with the old copy kept, or the row dropped when no complete copy is there. A folder is the
      publication only by its manifest's publication name and transcript hash, its identity the same around the read; a
      read that fails leaves the record for a later settle. A restore finds a first copy stopped before its row through
      its record. Seen red first: restore after a stop between the old copy's removal and the row refused with the row
      left; sensitivity with settling neutralised red, and each review fix red with its guard neutralised. Tests:
      `NX:tests/vault-publish.test.ts` (a replacement, a first and a same-transcript copy in another process exiting after
      each of its ~250 steps, then the next copy, restore, retention or clear: folder, row and manifest size agree,
      nothing pending, the restore succeeds whenever a complete copy existed; a failed row write; a refused rename into
      place; a record over a copy that only shares its transcript), `NX:tests/vault-settle.test.ts` (CLI restore of a
      first copy stopped before its row; a link swapped in at the staging name at every step of a settle; a transcript
      read refused once; `keepCopied` over an interrupted replacement), `NX:tests/vault-account-lock.test.ts` unchanged
      and green. Recorded in ADR-012 § The confined removal and the hold. Codex read-only review, two passes (prompts and
      answers in the lane scratchpad `vaultkeep-codex-*`): first pass 2 highs (a stopped rename's aside not put back
      before settling; a failed swap deleting the staged copy) and 4 mediums (restore and CLI lookup before settling;
      same-transcript identity; the vault pin after a clear; a link at the staging name), second pass 2 highs (the
      whole vault's clear re-reading rows of accounts it had not locked; a read error taken for "not this copy") and 3
      mediums (CLI restore's pre-lock part choice and `s.files` fallback; retention not settling before its plan; the
      vault pin over an interrupted replacement) — each fixed with a test. Left: 5.5p.
- [x] **5.5o Vault decisions taken outside the account's lock** (from 5.5k's fourth Codex review): copy, restore,
      retention and clear run under the account's lock (5.5k), but what decides them is written or read without it: a pin
      (`sessions pin`) written after retention's under-lock "still unkept" check and before its removal loses its copy
      until a later round; a background round that read "no opt-out" before a clear writes `autoKept: true` after it, and
      its copy then sees the conversation kept; `sessions vault <session> restore` chooses the destinations from the
      manifest before the lock, so a copy republished from another project folder meanwhile is restored to the old
      places. Closes when the keep writes (pin, unpin, auto-keep) and restore's destination choice take the account's
      lock, with a test that writes each at every step of a prune, a clear and a restore in another process.
      done (2026-12-14): `NX:src/library.ts` `keepConversation` (decide under the account's lock from the entry as it
      stands then) carries `sessions pin`, `unpin` and the pin of `sessions vault <session>` (`keepCopied`, only while
      every part it copied still has its row); `keepAuto` the background round's auto-keep and release, asking again
      under the lock whether a clear opted the conversation out or whether it is still auto-kept; the window and MCP
      reach pin and unpin only through the CLI. Every library write reads and writes its entry in one store transaction
      (`Store.write`), so a name, tag or archive write never writes back a pin read before another process changed it.
      `vaultRestore` takes a resolver called under the lock; `sessions vault <session> restore` passes one for every
      vaulted part (whether its transcript is there is decided there too; `VaultNothingToRestore` skips a part). A busy
      account is the existing CLI error path (`VaultBusy`'s message; the window's toast `{reason}`), the round leaves it
      to its next round (2 s): no new outcome text; one CLI line for a vault pin a clear came before (`… was copied, but
      its vault copy was cleared meanwhile; nothing is pinned`, CLI text stays English). CLI reference updated. Seen red
      first: pins, unpins and auto-keeps written while the account was locked, a restore to the old project folder;
      sensitivity: the auto-keep re-check neutralised (red after a clear), the store transaction neutralised (the pin lost
      in an archive). Tests: `NX:tests/vault-keep-lock.test.ts` (another process pins, unpins or auto-keeps before, after
      every fs step and store call of, and after a prune, a clear and a restore: refused while locked, a landed pin or
      auto-keep keeps its copy, no auto-keep of a cleared conversation; a restore with its copy republished from another
      project folder before the lock; a pin in the middle of an archive write), `NX:tests/vault-settle.test.ts`
      (`keepCopied` with a clear at every step). Codex review: see 5.5n.

- [x] **5.5p The vault copy renames its own staging folder in by name** (from 5.5n's second Codex review; the copy path
      predates 5.5n): `copyHeld` builds its staging folder through the held account folder, then `renameConfined`
      renames whatever entry is at the staging name into place and writes the row, with no check that the entry renamed
      is the folder it built and hashed; settling (5.5n) checks this after its own rename and renames back. A staging
      folder swapped for a link between the copy's last read and the rename leaves a row for a link at the copy's name
      (a confined restore then refuses it). Closes when the copy checks the identity of what arrived at the name against
      the staging folder it built (renaming back and leaving the publication recorded otherwise), with a sweep that swaps
      the staging folder at every step of a copy.
      done (2026-12-14): `NX:src/library.ts` `copyHeld` writes its row only if the entry that arrived at the copy's name is
      the staging folder it made and hashed (`plainFolderAt`, the same lstat identity settling uses, against the device and
      inode `confineBelow` pinned), asked inside the row's write transaction (`published`'s `inPlace`); otherwise it renames
      the entry back to the staging name and fails with the publication recorded. From the Codex review (two passes,
      prompts and answers in the lane scratchpad `stageid-codex-*`; a third pass on the final diff found the publication
      table's column migration racing between processes, fixed: the columns are in the new table, a duplicate add is no
      error, seen red without it), each with a test seen red with its guard neutralised:
      the record names the staging folder's device and inode (`tmp_dev`, `tmp_ino`, added to an older table; a record
      without them is recognised by contents), so settling never publishes a clone the copy rejected; settling takes back a
      complete staged copy only when the folder at the name is the row's copy (hash and size), else keeps both and the
      record; removes a link at the name (never followed) before renaming a complete staged copy in; drops a row naming a
      link or a folder that is not its copy; a copy or restore of a conversation whose publication stays recorded after
      settling is refused (`… is not settled yet (it is kept as it is); nothing was copied` / `restored`, CLI text stays
      English, the existing error path). Seen red first: a row written for a link at step 196 (first copy) and 193
      (replacement); sensitivity: the copy's check neutralised → both link and clone sweeps red. Tests:
      `NX:tests/vault-copy-staging.test.ts` (first and replacement copy, staging folder swapped for a link and for a
      plain-folder clone after each of ~200 steps, then a settle: no row names a link or the clone, the link's target
      untouched, folder and row agree, nothing pending; the review cases; ~7 s), `NX:tests/vault-settle.test.ts`,
      `NX:tests/vault-publish.test.ts`, `NX:tests/vault-account-lock.test.ts`, `NX:tests/vault-keep-lock.test.ts` unchanged
      and green. Recorded in ADR-012 § The confined removal and the hold. Left: 5.5r.
- [x] **5.5q `withConfinedLock` takes its lock by path** (found by 5.5k: named there as the reason its own lock is not
      `withConfinedLock`; `packages/app-support` `withConfinedLock`, used by the profiles' layout lock and the shots and
      proposals boxes): the lock folder is made, judged stale and removed by its full path, so the guarded folder swapped
      for a link gets a lock made behind the link, and a stale lock of the same name there removed. Closes when the lock
      acts by plain names inside the hold, re-vendored, with a sweep that swaps the folder after every step.
      done (2026-12-14): `withConfinedLock` makes, looks at, judges stale and releases the lock by its plain name inside
      the folder held (`inConfined`); its release also compares the birth time, since Linux reuses a removed folder's
      inode for the next one made (seen in CI: a lock taken over and remade passed for the first holder's and was removed
      at its release). Re-vendored into Nexus, Switch and Agent Environment; callers unchanged. Seen red first: the sweep
      on the old code (a stale `s.lock` seeded behind the link removed). Tests: `NX:tests/plain-read.test.ts` (the sweep;
      a lock taken over while held is left to its taker; the older swap test now expects Windows to refuse the swap of
      a held folder). Recorded in ADR-012 § The confined removal and the hold. Codex review of the first version (with
      a vault lock built on it, superseded by #206's SQLite lock): its lock findings fixed (the Windows test) or recorded
      (the staleness rule).
- [x] **5.5r A rejected publication and what settling cannot read** (from 5.5p's Codex review; the first two predate
      5.5p): (1) the copy removes the old copy before it renames the staging folder in, so a staging folder rejected by
      5.5p's check (or one stopped half-way, 5.5n) leaves no complete copy; keeping the old copy under a recorded name until
      the row commits would let a rejection restore it. (2) `plainFolderAt` (and settling's `entry`) reads a failed lstat
      as "absent": a passing error while a complete staged copy exists can take the cleanup branch, which reads it again
      and removes it. (3) The rename back (copy and settle) acts on whatever is at the name when it runs, by name: an entry
      put there after the failed check is moved instead, and a refused rename back (a folder at the staging name, a busy
      name on Windows) leaves the rejected entry at the copy's name. (4, third review pass) Settling recognises the old copy
      only by its row's transcript hash and size: a foreign folder with the same transcript and size but other session
      files passes, and the complete staged copy is taken back. (5) While a publication stays unsettled, copy and restore
      refuse the key but `keepCopied` and retention still act on its row. Closes when a rejected or stopped replacement
      keeps the old copy and its row (its identity recorded, so it is recognised by that, not by contents), an unreadable
      identity decides nothing, the rename back moves only the entry it rejected (or records an unresolved state), and an
      unsettled key is skipped by every vault operation, each with a test that injects the failure at the step.
      done (2026-12-14): `NX:src/library.ts`: (1) the copy moves the old copy to `<id>.old-<random>`, its name and identity
      (device and inode) in the record, and removes it by that identity only after the row committed (`committed`, set in
      the row's transaction; a removal that fails, or a committed copy no longer at its name, leaves the record); until
      the row commits a replacement goes back to the old copy, only a first copy is renamed in; the row records its
      folder's identity (`vault.folder_dev`, `folder_ino`), the copy takes the folder at the name for the old copy only
      when it is that folder (a row written before by contents) and a restore reads only that folder. (2) Settling is
      one look-then-act step at a time over the copy's, staging and old names (`seenAt`: none, folder, other, unknown);
      an lstat failing with anything but ENOENT, an aside left after `recoverAsides` (a live process's rename, a failed
      listing) or an account folder not provably absent (walked down, a link never followed) decides nothing. (3) Every
      rename back (copy and settle) passes the identity its check saw (`renameConfined`'s new `expect`,
      `packages/app-support`, re-vendored into Nexus, Switch and Agent Environment); a refused one leaves the record; a
      refused last rename puts its entry back only while the old name is free; a copy stopped before its record removes
      only its own staging folder. (4) The old copy is recognised by identity, never contents. (5) An unsettled key is
      skipped by copy, restore, the vault pin (also for another part of the conversation), retention (plan and removal)
      and clear (row, folders, record kept and named in `left`; no keep released). Seen red first, every guard
      neutralised red: `NX:tests/vault-rejected-publication.test.ts` (21 tests: staging folder swapped for a clone at
      every step of a replacement; intruder after the check, in the copy and in settling; a refused rename back; an
      lstat failing at every step of three stopped states; a foreign same-content folder after and before the copy
      looked; a live and an unlistable aside; a committed copy taken away; a linked provider folder; an unsettled key
      and another part under pin, retention (cap, late record) and clear; restore of a foreign folder; a pre-record
      swap), `NX:tests/vault-publish.test.ts` (a replacement stopped after each of ~290 steps keeps the old copy by
      identity until its row commits; the failed row write and refused rename now keep the old copy),
      `NX:tests/confined-ops.test.ts` (`expect`; rollback over an entry that arrived), `NX:tests/vault-copy-staging.test.ts`
      (5.5r columns), the other vault suites unchanged and green. CLI reference updated. Recorded in ADR-012 § The confined
      removal and the hold. Codex read-only review, two passes (prompts and answers in the lane scratchpad
      `pubreject-codex-*`): pass 1 five highs, three mediums, four test findings — fixed with tests (aside left,
      row identity, retire guard, account walk, conversation parts, crash-sweep classification) or recorded (the aside
      rename's second step, a 5.5p process alongside, an unrelated aside holding the account); pass 2 fixed the restore
      identity, the pre-record removal and the rollback over an arrived entry; the remaining look-then-act windows are 5.5s.
- [x] **5.5s The vault's looks and acts by name** (from 5.5r's Codex review, both passes): every vault step is a look
      followed by an act by plain name in the held account folder, so a process of the same user that swaps an entry in
      between gets its entry acted on: `renameConfined`'s first look and first rename, its aside check and second rename
      (or rollback), `retire`'s look at the committed copy and its removal of the old one (and a stop at that removal
      followed by the committed copy taken away), `published`'s look and the row's upsert, a settle pass's look and its
      record drop, `accountGone`'s looks down the path (ADR-012 § The confined removal and the hold, "Trusted (5.5r
      review, 5.5s)"). Closes when each acts on the entry looked at (a rename, remove and lookup bound to an identity or a
      held descriptor), with a sweep that swaps the entry between each look and its act.
      blocked (2026-12-14): needs a rename, remove and lookup bound to an identity or a descriptor in Node (`renameat`,
      `unlinkat`, `fstatat`), as 5.5g; Node has none.
      blocked (2026-12-16, corrected by the council decision under 5.5): `renameat`, `unlinkat` and `fstatat` bind the
      folder a name is looked up in, not the entry, so a look followed by an act stays two steps with them too. What
      closes this first is a protocol per vault operation that either acts on the entry looked at or fails safely when
      it was replaced in between (on Windows a rename or delete on an open handle binds the entry itself), stated for
      success, failure and interruption, and proven by a sweep that replaces the entry between each look and its act on
      every platform. No primitive counts as closing it before that protocol exists.
      done (2026-12-16): the protocol is ADR-012 § The vault's looks and acts — the protocol. It does not bind an act to
      the entry; each of the four act kinds (remove through the aside rename, rename onto a vault name checked by
      identity before anything names it, make by plain name in the held parent and taken only empty, row write naming
      the built folder's identity that every reader compares) makes an act on a replaced entry a safe failure, stated
      for success, a replaced entry and interruption, with what stays trusted named there. The sweep found one hole and
      it is closed: `confineBelow` (`packages/app-support`, vendored) made and looked at a folder by its full path, so a
      staging folder (or its parent) replaced around the make had the copy's files written into the foreign folder; it
      now makes and looks by plain name in the held parent, takes a made folder only while empty, and the staging
      folder is `fresh`. Tests: `NX:tests/vault-look-act.test.ts` (copy replacing, first copy, restore, retention,
      clear; every account entry replaced by a foreign folder after every fs and store step; never removed unlooked,
      never written, never named, also after the next settle; 2 of 5 red before the fix), `NX:tests/confined-ops.test.ts`
      (three `confineBelow` cases, each red with the earlier one); CI runs them on macOS, Linux and Windows.

## Phase 6 — The agents folder, reorganised (agent-config, handover W-H3)

The owner asked to use the move to clean up what belongs in an agents folder. This is
agent-config's contract (T5) and lands there; this file names what to change.

- [ ] **6.1 Rename the inbox**: `tmp/` → `inbox/`, `tmp.old/` → `inbox.old/`; a new `tmp/` for
      everything else temporary that today lands loose at the agents root or in `runtime/`;
      one release reads both names, then the old ones are migrated.
      blocked (2026-12-12): agent-config's contract (`AC:docs/contracts/agents-layout.md`), writer-frozen here until cutover 6.2.
- [ ] **6.2 Audit the directory table** against what real agents folders hold (0.1's inventory
      of the owner's projects plus this repository): folders without a row (`plan/`, `docs/`),
      rows marked "merge candidate" (`notes/`, `roadmap-assets/`), rows with no content
      (`templates/`). Proposal per row: keep, merge, move, drop.
      blocked (2026-12-12): needs 0.1's inventory (owner-run); the contract is agent-config's (writer freeze 6.2).
- [ ] **6.3 Module and package agents folders** in the contract: what a module's agents folder
      may hold, and how it maps into the environment repository (§ Mapping).
      blocked (2026-12-12): agent-config's contract, writer-frozen here until cutover 6.2.
- [ ] **6.4 The contract change** goes through agent-config's own process (after 6.2 writer
      freeze, or in its repository), with the migration and the way back.
      blocked (2026-12-12): agent-config's own process, after writer freeze 6.2 or in its repository.

## Acceptance criteria

| # | Criterion | Phase |
|---|---|---|
| EA-1 | A project with an environment repository is read by Nexus, Agent Environment and agent-config from its one file; a repository without one behaves as before. | 1, 4 |
| EA-2 | A setting changed once in the environment repository reaches every member's sessions; a member can override a key; no secret value is in the repository. | 4 |
| EA-3 | The first project's members have no agents folders left (except what a build reads), keep `CLAUDE.md` / `AGENTS.md`, and their sessions still find roadmaps and settings. | 3, 4 |
| EA-4 | On a clean machine: clone `<project>-environment`, run one command, every member is at its place and the 5 sibling references resolve. | 2 |
| EA-5 | `setup --undo` removes exactly what `setup` cloned and names what it kept. | 2 |
| EA-6 | Without agent-config, the environment repository holds only `agent-environment.yml` and `env/`, and everything in Phases 1–2 works. | 1, 2 |
| EA-7 | Every moved agents folder sits at `agents/<member>/<path>/`, and agent-config finds a module's folder from inside that module. | 3, 4 |
| EA-8 | A multi-repository task whose members point at each other gets a task folder below the environment repository; one that does not keeps the usual trees. | 5 |

## Stop rules

- W-H1 has not landed → Phase 3 stops after 3.1; nothing is removed from a member.
- The `project` section grows a field that duplicates Compose or a member's own build file → cut it.
- 6.2 proposes dropping a row whose folder holds content in any real project → that row stays.

## Handovers

| # | To | Change |
|---|---|---|
| W-H1 | agent-config | root walk past a member's `.git` to the environment repository; `agents/<member>/<path>/` mapping; cleanup root for task folders (T3, 4.3, 5.3) |
| W-H2 | agent-config | settings layer between user-global and the member (WQ-5, 4.4) |
| W-H3 | agent-config | `inbox/`, `inbox.old/`, `tmp/`; the directory table audit; module agents folders in the contract (Phase 6) |
| W-G1 | the Consumer repositories | each member's PR removing its agents folders after 3.3's conditions |

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| Agent material found twice during the move | an agent follows a stale roadmap | 3.3: removal from a member only after the copy is read |
| A module's agents folder is mapped to the wrong place | its rules or roadmaps are lost to its sessions | § Mapping keeps the member's own path; EA-7 tests it from inside the module |
| The inbox rename breaks every script that knows `tmp/` | lost inbox files | 6.1 reads both names for one release; the move is mechanical and reversible |
| The repository becomes a second source of the members' structure | drift | it names members, paths, roles and modules only |
| `setup` deletes work | lost changes | it never touches a dirty member; `--undo` only removes what it cloned |

## Owner answers (2026-12-11, asked one per turn)

| # | Question | Answer |
|---|---|---|
| WQ-1 | How the repository holds the members | a plain list in the file; `setup` clones them |
| WQ-2 | What moves | all agent material except what a build reads; `CLAUDE.md` and `AGENTS.md` stay in the members; plus: reorganise the agents folder (Phase 6) and map modules and packages (§ Mapping) |
| WQ-3 | Names | `<project>-environment` and **one** file, `agent-environment.yml`; `agents/` only with agent-config |
| WQ-4 | Task folders below it | yes, ADR-012 option B: only where members point at each other |
| WQ-5 | Shared settings | a layer of their own: user-global → environment repository → member |
| WQ-6 | Where `setup` lives | settled by WQ-3, not asked: in Agent Environment (`agent-env setup`), Nexus through the bridge |

## Estate reconciliation

At `e8ed621ff`: the earlier search (`wrapper repo|meta repo|umbrella repo|workspace repo|one-click
setup|1-click`) over every roadmap folder found no owner. The nearest are
`road-to-projects-that-know-their-repositories` (personal project definition; its shared-file
row and non-goal are re-pointed here) and agent-config's `agents-layout` contract (Phase 6 is a
handover to it, not an edit from here).
