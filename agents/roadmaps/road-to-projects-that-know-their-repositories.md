---
complexity: structural
status: open
tree_pin: aa5e95ffc
origin: analyze:inbox
estate_offset_exempt: "grep -rliF -e projects.json -e 'main repository' -e multi-repo -e multi-repository -e 'file tree' -e 'project browser' -e 'find usages' -e linked_projects over agents/roadmaps and apps/agent-nexus/agents/roadmaps (incl. later/, excl. archive/): one hit, road-to-a-tree-of-its-own-and-one-step-to-ship's Deferred row 'Remote and multi-repository tasks' (trigger 'platform O6 and a measured need'); the owner's request is that need for the multi-repository half, so the row is split there and points here. Nothing owns a stored project, a main repository, or project-aware Git."
---

# Roadmap: projects that know their repositories

> **Source:** `agents/tmp.old/inbox-2026-12-g/m1/` (owner transcript of 2026-12-06, two
> owner turns, two revision sets of supplied plans). Owner: "Man soll z.b. angeben können <!-- md-language-check: ignore -->
> welches Repo das Hautprepo ist. Per default starten neue Sessions die man in dem Projekt <!-- md-language-check: ignore -->
> startet, in dem Repo, es sei denn man wählt beim Start ein anderes. Und Projekte sollten <!-- md-language-check: ignore -->
> zentraler werden." (`chat.txt:9`); "Man soll auch einfach neue Sessions im Projekt starten <!-- md-language-check: ignore -->
> können." (`chat.txt:13`); "Auch das Git Flyout, der Git/Commit Button, etc. müssen <!-- md-language-check: ignore -->
> Projekte beachten. Das ist ein wichtiger Punkt." (`chat.txt:15`). <!-- md-language-check: ignore -->
>
> **Pins:** `main@aa5e95ffc`; `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`,
> `PL:` = repo root. Lines on Orca, t3code, the Codex app, Claude Code and PhpStorm are what
> the supplied plans read at their own pins; nothing outside this tree was fetched in this run.
> Phase 0 probes the host facts before anything leans on them. Every decision ID in the
> supplied plans (PD*, D0*, MQ*, PJ-Q*, AP-PROJ-*) is an assistant proposal, not an owner
> decision.
>
> **Sibling:** the file half of the request (project browser, file operations, references,
> agent check) is `NX: road-to-a-project-tree-that-keeps-its-references`. It needs this
> roadmap's Phase 1 (a project exists) and nothing else from it.

## Goal

A project is something Agent Nexus knows by name, with or without a running session: a set of
repositories, one of them the main repository. A new session in a project starts in the main
repository unless another is picked at the start, from every door (dialog, project page,
CLI, `host start`). Every Git surface — the bar's Git button, the flyout, details, Changes,
Ship — shows and acts on exactly the checkouts the session reaches, one section per
repository, and a project view shows all repositories at once. agent-config reads the same
definition.

## Non-goals

- No commit spanning repositories and no claim of an atomic multi-repository push; every
  repository keeps its own bound preview and stage report (ADR-012 decisions 7 and 8).
- No Thread, Workspace, Task or Operation table (J5). The conversation is the lineage root
  (`NX: road-to-a-window-that-keeps-its-conversation` D1); its "workspace" is the reach and
  the trees recorded on its launch.
- No new daemon, no second database, no always-on watcher (`NX:NON-GOALS.md` spirit; plan
  sentence 4).
- No remote or SSH projects, no host bindings (platform O6; deferred with triggers below).
  A team-shared project file was a non-goal here too; the owner's answers of 2026-12-11 (an
  environment repository `<project>-environment` per project, environment roadmap OQ-4, WQ-3) move it to
  `road-to-an-environment-repository-per-project`. `projects.json` stays the personal layer.
- No forced setup: a repository in no project behaves exactly as at the pin (AC1).
- No work in the earlier window (`NX:gui/src/redesign/`); everything lands in v3.
- No worktree as a security boundary: trees share objects, refs, hooks and credentials
  (ADR-012 Consequences). Containment stays the harness's.
- No main repository as a commit target "because it is main" (J4).

## What the tree says (verified at the pin)

Re-read in this run; HEAD equals the pin both supplied plans name.

| ID | Finding | Where |
|---|---|---|
| G1 | A project is not stored. It is derived on every render from the listed rows' `repoRoot ?? toplevel ?? cwd`. Without a listed session it does not exist; no name, order or pin of its own. | `NX:gui/src/v3/adapter/data.ts:648-655` |
| G2 | The `launches` table holds `cwd`; no project, no further folders. | `NX:src/store/store.ts:30-34` |
| G3 | A new session opens on the newest session's folder, else home; the folder list is the last eight. | `NX:gui/src/v3/adapter/data.ts:969-982` |
| G4 | The remembered start choice is window `localStorage`; the CLI and terminal door cannot read it. | `NX:gui/src/settings-store.ts:1088,1105` (`START_CHOICE_KEY`) |
| G5 | "Per repository" settings sit in three files with three keys: account rules, tree default, start choice. | `NX:src/mappings.ts`; `NX:src/worktree-default.ts`; G4 |
| G6 | Git facts hold one toplevel; a parent folder of several repositories gives `null` (no branch, no Changes, no Ship). Changes reads "the session's own repository only"; Ship plans one branch, one remote, one PR. | `NX:src/git-facts.ts:112-116`; `NX:src/commands/changes.ts:1-5`; `NX:src/commands/ship.ts:1-8` |
| G8 | A start names one folder (`--cwd`); `--add-dir` is known only as a flag to skip when parsing a typed command. | `NX:gui/src/v3/adapter/data.ts:955-956`; `NX:src/launches.ts:238` |
| G9 | The harness takes the session folder as "the project": `classify(…, { project: i.cwd })`; outside it is class C. | `NX:src/approvals.ts:228-230`; `PL:packages/harness/src/types.ts:11-15` |
| G10 | agent-config keeps its own sibling list (`linked_projects`, from `.idea/modules.xml`, `.idea/vcs.xml`, `*.code-workspace`); Nexus reads none of it. AC is outside the pnpm workspace, so sharing is by file. | `AC:src/scripts/_lib/linked_projects.ts:10-18`; `PL:pnpm-workspace.yaml:6-9` |
| G11 | A tree lives at `<repo>/.worktrees/<name>` on `worktree-<name>`; "one task, one tree" is written for one repository. | ADR-012 decision 1; `NX:src/worktrees.ts:6-9` |
| G12 | All sessions' "Projects" and the status bar's project label both come from G1's derivation. | `NX:gui/src/v3/pages.tsx:292-293,317-318` ("the Projects grouping") |
| G14 | The tree decided twice against an entity above provider sessions: no thread table, no task/workspace/receipt model. The session core is ordered into `packages/agent-core`, not built yet. | `PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md:291-292`; `NX:…/road-to-a-window-that-keeps-its-conversation.md:40`; doors 3.0/3.1 |
| G17 | Stash is git's own and per repository: every tree of a repository sees the same stack. | `NX:src/commands/shelf.ts:262,275` |
| G18 | The store checks `user_version` and raises it; there is no column migration. A new launch field needs a migration path or a side table. | `NX:src/store/store.ts:195-200` |

What already fits and is kept: the main checkout is computed for every worktree
(`NX:src/git-facts.ts:106-109`); Ship binds what the preview showed and looks a lost answer up
(ADR-012 7, 8); a start already names live sessions writing in the same checkout
(`NX:src/commands/diff.ts:547-555`); `keep-unknown.ts` and `store-manifest.json` are the
pattern for a new state file.

Not found in the tree, although a supplied plan leans on it: an owner rule "no groups in
session lists" and an owner rule "the same element looks the same on every page" (searched
`NX:docs`, `NX:agents`, `agents/plan`). J13 does not depend on them; the tree-panel question
in the sibling roadmap is asked instead of decided.

## What others do (as the supplied plans read them)

| Tool | What it does | Taken / not taken |
|---|---|---|
| Orca | Project identity by remote, location as a separate record; adding a parent folder scans for repositories (depth 3, ≤ 100) and offers one group or separate; "folder workspaces" sit at the parent folder without a checkout. | **Taken:** remote identity beside the path; the bounded scan and the two-way offer. **Not taken:** folder workspaces (no isolation; ADR-012). |
| t3code | Multi-repo projects: tracked folders found or added (≤ 128); turn diffs grouped per repository; commit, push and PR per repository, one after another; a worktree thread mirrors the layout. | **Taken:** per-repository sections in Changes and Ship. **Deferred:** the mirrored folder (needs a tree outside the repository; 0.1 decides). |
| Codex app (third-party write-up, not vendor docs) | One folder of a multi-folder project is primary: new chats, git and instructions hang on it; its diff shows only that folder. | **Taken:** a main repository that decides the start. **Avoided:** Git that sees the main repository only (G6 again). |
| Claude Code | The start folder decides settings and instructions; `--add-dir` makes a folder readable **and writable**; its CLAUDE.md loads only with `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`. | **Taken:** main repository = start folder; further repositories by `--add-dir`. 0.2 probes it under Nexus first. |
| VS Code multi-root | Folders that need not sit side by side form one workspace. | **Taken:** a project's members need not share a parent. |

## Two plans, one roadmap

Where the two consolidations (ChatGPT v6, Claude master) disagree, and what this roadmap does.

| Point | v6 | master | Here | Why |
|---|---|---|---|---|
| Repository in several projects | yes, logically | no, plus ad-hoc reach | **several — owner J-Q1 = 2 (2026-12-06)**; an ambiguous folder never resolves silently (J3) | the owner's own example names a shared `javascript` package (`chat.txt:270-272`); the cost of "yes" is one ambiguity rule (J3) |
| Stored workspace | minimal persisted checkout vector on the launch store | no entity; reach on the launch record | **reach and trees on the launch record** (J5) | both mean the same data; G14 forbids a new entity, not a field |
| Git scopes | three: Project · Workspace · Repository | two views with per-repository sections | **two surfaces, three scopes** (J9, J10) | the session view *is* the workspace scope, its sections *are* the repository scope; no third switch before a commit |
| Ship order | stable, editable, known dependencies first; no main-last bias | main last by default | **v6** (J11) | the transcript itself rejects main-last (`chat.txt:861-865`) |
| Ship stage record | durable receipts per repository | ADR-012 lookup, no journal | **ADR-012 lookup per repository** (J11) | decision 8 is accepted; a receipt is what the remote already holds |
| Store for projects | JSON or SQLite after audit | `projects.json`, CLI writes | **`projects.json` with v6's writer contract** (J1) | settings of this kind are JSON here; v6's atomic write and revision check close master's gap |
| Feature flags per capability | yes | no; the record is the switch | **no flags for this roadmap** (J2) | removing the record is the rollback; the sibling roadmap gates writes by phase order |
| "Other repos read-only by default" | via a scoped read bridge | reached / not reached | **reached / not reached** (J6); a read tool → Later | no provider grants a read-only added folder (0.2 checks) |

## Decisions (agent proposals unless marked owner)

| ID | Decision | Why |
|---|---|---|
| J1 | **A project is a small record** in `projects.json` under the state folder: opaque id, name, revision, members (a repository by main-checkout path plus sanitized remote identity, or a plain folder), one member marked `main`, optional start folder inside it, start defaults, pin, archive, order. Written only by the CLI, atomic replace, a revision check that refuses a stale write, unknown keys kept (`NX:src/keep-unknown.ts`), one row in `NX:store-manifest.json`. No credentials, no account in it. Removing a project removes the record and nothing on disk. | G1, G2, G5 |
| J2 | **A repository in no project is its own project**, derived exactly as today. | AC1; no forced setup |
| J3 | **Resolution never guesses.** A folder in exactly one project resolves to it; in none, to its derived project; in several (owner J-Q1 = 2), to "choose a project" — an explicit start asks, a typed `claude` stays unassigned. | owner: another repository is the person's pick at the start (`chat.txt:9`) |
| J4 | **The main repository decides where a start lands, nothing else.** The dialog opens on the current project and its main repository (or start folder); another member is one click; "Other folder…" stays. A missing main repository blocks the quick start and offers repair, never falls through. It is never the target of a Git action because it is main. | owner `chat.txt:9`; G3 |
| J5 | **Reach and project are written once, on the launch.** The launch record gains project id, project revision and reach (the reached checkouts); later project edits touch new starts only. Column (schema bump plus migration) or side table is 0.3's verdict. A clear, handoff, continue or resume keeps the record's reach (ADR-012 decision 6; window D1). **Amended by 0.3 (2026-12-07): a side table** `launch_reach (launch_id PRIMARY KEY, project_id, project_revision, reach)`, created `IF NOT EXISTS` like `launches` (additive, unversioned), written in the same transaction as the launch row; no `user_version` raise, so a binary of today still opens the store (a column would raise it, and `store.ts:196-198` then refuses). A launch row without a reach row reads as "start checkout only". | G2, G14, G18 |
| J6 | **Reach is explicit.** A start reaches its start repository; further members (or any other repository, ad hoc) are ticked per start or set as a project default with a cap. Reach is passed with `--add-dir` where 0.2 shows it holds; elsewhere the extra repository needs its own session. Reached means readable and writable; nothing is advertised as read-only. | G8; Claude Code row |
| J7 | **The harness reads reach, not membership.** A change in a reached checkout is inside; a change in a member that is not reached stays class C; mixed effects take the strictest class; the loss lookup looks in the affected checkout, not `cwd`. | G9; `road-to-one-harness-under-every-product` |
| J8 | **One tree per reached repository** in ADR-012's shape (`<repo>/.worktrees/<name>`), same name and branch, each from its own base (decision 4 per repository). Making a set reports per repository; a failure keeps what was made and names what is missing. Only repositories the session reaches get a tree. | G11; ADR-012 unchanged |
| J9 | **The session's Git lists its checkouts.** The bar's Git button and flyout, details, Changes and Ship get one section per reached checkout, named by repository and branch. The bar shows the start checkout's branch and "+N" when other reached checkouts changed. Stash rows say they belong to the repository, not the tree (G17). | owner `chat.txt:15`; G6 |
| J10 | **The project's Git is a read view first:** every member with branch, changed files, ahead/behind, open PRs, trees and the sessions working there; each row opens that checkout's Changes. "Fetch" on selected rows is its only action at first; no bulk pull or fast-forward. Unknown is shown as unknown, never as clean. | a read view cannot commit to the wrong place |
| J11 | **Ship over several repositories is one sheet, N bound plans.** Per repository a tick, a preview bound as ADR-012 decision 7 binds it, and its stages; one confirmation naming the count. Order: known dependencies first, otherwise the order shown, editable; no main-last default. Execution runs one repository after another; a failure stops the rest, nothing is rolled back; a lost answer is looked up per repository (decision 8); a rerun starts at the first stage not done and repeats nothing outward. A hook that rewrote files shows that repository's preview again. Later PRs link the earlier ones. | owner; ADR-012 7, 8; `chat.txt:861-865` |
| J12 | **An open confirmation keeps its target.** Changing the project scope, the selected tab or the project record while a Ship or Git confirmation is open does not change what it acts on; a changed plan refuses. | both plans' golden scenario |
| J13 | **Scope, not new grouping.** A project switcher in the header scopes Sessions, All sessions, search, Worktrees and Runs; "Needs you" stays global and says how many wait elsewhere. | keeps attention global; no new list shape |
| J14 | **One resolution module** (folder → project, project → start folder, reach → folders, ambiguity → typed error) used by the dialog, `run`, `host start` and MCP alike; pure code in `NX:src` until `packages/agent-core` exists, then it moves with the session core (doors 3.1). | G14; one answer at every door |
| J15 | **One definition, two readers.** `NX:docs/contracts/project.md` describes `projects.json`; agent-config reads it when present and falls back to `linked_projects` when absent. When both exist and differ, Nexus shows the drift once as a Needs you › System item and imports only on confirmation; nothing is registered or granted from IDE files unasked. | G10 |
| J16 | **Adding a parent folder scans with caps** (depth 3, ≤ 100 repositories, dependency folders skipped) and offers one project or separate ones; nothing is registered unasked. A member whose path is gone is matched by remote identity and offered for re-linking; two clones of one remote are never merged. | Orca row |

## Phase 0 — Probes and counts (no product code)

- [x] **0.1 The owner's projects as they are.** For each real project (e.g. consumer: api, web,
      javascript, infrastructure): members, the main one, and every sibling-relative reference
      (Composer `path` repositories, compose files, tsconfig `paths`/references, npm `file:`
      links, CI scripts). Output: a table and a yes/no on the mirrored-layout trigger.
      verify: table in `agents/evidence/` with one row per reference found, or "none".
      done: 2026-12-07, read-only (`git ls-files`/`git grep`, no write, no install); table in
      `agents/evidence/projects-0.1.md` (local, gitignored: it names private repositories). 2 projects, 20 members
      (16 + 4), 3 second clones of one remote; 12 sibling-relative references, 5 of them build-relevant (an npm
      `file:` link, a compose volume default, two Composer `path` repositories, one Codespaces script), 6 in docs or
      messages, 1 broken. No tsconfig `paths`/references and no CI workflow reaches a sibling. **Mirrored-layout
      trigger: yes** — the build-relevant ones break in an ADR-012 tree (`<repo>/.worktrees/<n>`); they work today
      only because the owner keeps worktrees as siblings. The Deferred row "a mirrored task folder" is triggered and
      still needs its ADR-012 amendment before any build.
      Answered 2026-12-11 (owner, WQ-4): ADR-012 option B, with the environment repository as the task folder's
      parent; the build moved to `road-to-an-environment-repository-per-project` Phase 5 (its 5.4 recorded the ADR answer).
- [ ] **0.2 Added folders under Nexus, per provider and version** (Claude, Codex, Antigravity):
      session id, hooks and status line kept with `--add-dir`; a hook fires for a write in an
      added folder; resume keeps the folders; what
      `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` loads; whether any read-only grant exists;
      whether a folder can be added mid-session.
      verify: a capability row per provider in the capability map
      (`NX: road-to-parts-that-say-what-they-can-do`).
      progress: 2026-12-16 — run under the probe protocol (council split B/D, arena 13:1 for B, 2026-12-16; record
      `agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`,
      `agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md`,
      `agents/runtime/council/arena-2026-12-16-probe-runs/`); throwaway project + added folder under `mktemp`, hooks only
      in the throwaway project, existing profiles. Note `agents/evidence/added-folders-probe-2026-12-16.md` (local).
      **Claude Code 2.1.332** (`-p` stream-json, haiku): `--session-id` kept (init and every hook carry it); the
      project's `PostToolUse` hook fired for a `Write` in the added folder with the same `session_id`; **resume drops the
      folders** (`--resume` without `--add-dir`: a `Read` there is a permission denial; with it re-passed it reads) —
      a continuation must pass reach again; the added folder's `CLAUDE.md` loads only with
      `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1` (asked for a codeword: NONE without, the codeword with); no
      read-only grant (one flag, "More directories Claude can access"); `/add-dir` in a stream-json session answers
      "/add-dir isn't available in this environment" — no mid-session add for a chat. **Codex 0.172.0** (`exec`, low
      effort, seat lock): the thread id stays through `exec resume`; `--add-dir` adds a writable root (a write there
      passes, a write to a folder never added is blocked — control run with `/tmp` and `$TMPDIR` excluded from the
      sandbox); **`exec resume` keeps the root** without re-passing it; reading is never limited by the sandbox, so
      "reached" means writable; the added folder's `AGENTS.md` is not loaded (NONE); app-server `turn/start` takes
      `sandboxPolicy.writableRoots` per turn (schema), so a root can be added mid-thread. **Antigravity 1.5.32** (`agy
      acp`, `session/new` `additionalDirectories`): the session id stays; reads inside the added folder need no
      approval, outside they ask; every edit asks, in the start folder too (its default mode); both `AGENTS.md` and
      `GEMINI.md` of the added folder load with no flag; `session/resume` keeps the folder (a never-read file in it is
      read without asking) and `session/resume` with a longer list adds a folder; Nexus installs no Antigravity hooks.
      blocked: two halves need trust that only the owner's profile can hold: Codex hooks with `--add-dir` (Codex runs a
      project or user hook only after its trust is stored in the profile's `config.toml`; `-c` overrides for project and
      hook trust were tried and ignored — "Untrusted project-local configuration is disabled"); Claude's status line and
      `/add-dir` in a hosted (terminal) session (the interactive start asks for workspace trust, stored in the profile).
      Until the Codex half is seen, Codex gets no reach (stop rule).
- [x] **0.3 Store audit.** Launch record: schema bump with a column migration vs a side table
      keyed by launch id (G18); old binaries reading a newer store (they refuse today,
      `store.ts:196-198`). `projects.json`: atomic replace, revision check, crash between
      write and rename.
      verify: one decision line in this file's Decisions table (J5 amended) and a failing
      fixture for each crash point.
      done: J5 amended (side table, no schema raise). Launch record: `NX:tests/launch-reach-audit.test.ts` (4: a
      column raise makes today's binary refuse; a side table is opened and ignored; a crash between launch row and
      reach row leaves the launch with no reach; one transaction leaves neither). `projects.json`:
      `NX:tests/projects.test.ts` crash fixtures (5: mid-temp, before-rename, before the first file, a non-JSON file
      refuses every write and is left as it is, a newer schema refuses writes).
- [x] **0.4 Contract draft.** `NX:docs/contracts/project.md` against `linked_projects`'
      output: which fields AC needs, how a worktree checkout is recognised (AC's doc names a
      `.git/` directory, `AC:src/scripts/_lib/linked_projects.ts:21`; its check is `existsSync`,
      `:128`, which a worktree's `.git` file also passes — confirm, then align the doc).
      verify: AC maintainer read (or the AC half of this repo's review) recorded under 5.1.
      done: `NX:docs/contracts/project.md` (shape, writer rules, resolution, what AC reads and needs: `archived`,
      `members[].path`/`.kind`; fallback to `linked_projects`). Worktree: AC's `existsSync(<candidate>/.git)` also
      passes a linked worktree's `.git` file — probed 2026-12-07 by calling `detect_linked_projects` on a temp
      VS Code workspace naming a main checkout and its worktree (both returned); its comment and guide say "a
      `.git/` directory", which 5.1 aligns (AC is not edited from here). The AC-side read of this run is recorded
      under 5.1; an AC maintainer read is still open there.

## Phase 1 — A project exists

- [x] **1.1** `projects.json`: reader, writer (J1), manifest row, contract file.
      verify: unit tests for stale revision, unknown keys, crash fixture from 0.3; AC1 holds.
      done: `NX:src/projects.ts` (reader that tells absent / ok / newer / unreadable apart; one write path under the
      file lock, re-read, revision check per project, temp + fsync + rename, leftovers cleared, unknown keys and
      projects of a later kind kept, names through the secret guard, remotes host/path without credentials), store
      row `projects` in `NX:store-manifest.json` (`node scripts/check-stores.mjs` green), contract from 0.4.
      `NX:tests/projects.test.ts` (18). AC1: no file → `loadProjects` is empty, `sessions --json` carries no
      `project` field (snapshot `sessions--json.txt` unchanged).
- [x] **1.2** `agent-nexus project list|show|add|rename|set-main|add-repo|add-folder|remove-member|pin|archive|remove [--json]`;
      `add` on a parent folder scans and offers (J16).
      verify: CLI tests; nothing on disk changes on `remove`.
      done: `NX:src/commands/project.ts` (also `relink`, `import-ide`, `resolve`; every write takes `--revision N`;
      typed `{ok:false,error}` with `--json`), help line, snapshots, `NX:starlight/…/reference/cli.mdx` § `project`.
      `add` on a parent folder scans (depth 3, ≤ 100, dependency folders and linked worktrees skipped) and only
      offers until `--one`/`--separate`. `NX:tests/project-cli.test.ts` (5, built CLI, temp homes; `remove` leaves a
      file-by-file snapshot of the folders unchanged).
- [x] **1.3** The resolution module (J14) with typed errors (`ambiguous-project`,
      `missing-main`, `root-unavailable`); `sessions --json` carries project id and name; the
      window stops deriving projects (G1, G12).
      A repository in two projects resolves only with an explicit project; an explicit start
      without one asks, a typed `claude` stays unassigned (J3, owner J-Q1 = 2).
      verify: the derived labels at the pin equal the resolved ones for every repository in no
      project (AC1 fixture); a two-project fixture never resolves without a choice.
      done: `NX:src/project-resolve.ts` (`resolveFolder`, `resolveRoot`, `startTarget`, `projectStart`,
      `reachFolders`; errors `ambiguous-project`, `missing-main`, `root-unavailable`, `no-member`); `sessions --json`
      adds `project: {id, name, member}` or `project: {ambiguous: […]}` only when a stored project matches; the window
      names a stored row by the stored name, leaves an ambiguous one unassigned and derives the rest as at the pin
      (`NX:gui/src/v3/adapter/data.ts`; `older-cli.ts` row). `NX:tests/project-resolve.test.ts` (9; AC1 compares with
      `gitFacts().repoRoot` for a main checkout, a subfolder, an ADR-012 tree, a sibling tree and a plain folder),
      `NX:gui/src/v3/adapter/data.test.ts` "a stored project … names the row" (1), CLI `project resolve` in
      `project-cli.test.ts`. The Files window still derives its roots; switching it is sibling R1 (see its 1.2 line).
- [x] **1.4** Re-linking by remote identity (J16).
      verify: a moved clone is offered once; two clones of one remote stay two members.
      done: `relinkOffers`/`relinkCandidates`/`relinkMember` in `NX:src/projects.ts`: a member whose folder is gone is
      matched by its remote among repositories beside the project's folders; only a member with exactly one clone
      found is offered (Needs you › System, `project-relink:<id>`, versioned by the set, so Later holds); two clones
      are listed by `project show`, never picked; `relink --auto --expect V` refuses a changed set. Window: Re-link
      acts (`NX:gui/src/v3/adapter/actions.ts`, allowlist row `project-relink-auto`). `NX:tests/project-offers.test.ts`
      (2), `project-cli.test.ts` (1), `actions.test.ts` (1).
- [x] **1.5** The drift / import offer from IDE files (J15), once, as Needs you › System.
      verify: dismissed means never shown again for that file set.
      done: `NX:src/ide-links.ts` (`.idea/modules.xml`, `.idea/vcs.xml`, `*.code-workspace` with comments and
      trailing commas; siblings outside the member that hold a `.git` entry), one Needs you › System item per
      project (`project-drift:<id>`, versioned by the linked set); Import runs `project import-ide <id> --expect V`,
      which refuses a changed set; nothing registers unasked. `NX:tests/project-offers.test.ts` (3: the three sources,
      Later holds across reads for the same set and a new link brings it back, members-only links offer nothing),
      `project-cli.test.ts` (import at the shown version only), `actions.test.ts` (Import acts), i18n en/de toasts.

## Phase 2 — A start knows its project

- [x] **2.1** New-session dialog in v3: project, repository (main preselected), reach; the
      remembered choice moves from `localStorage` into the project record as an explicit
      "set as default", never silently from the last pick (G3, G4).
      verify: AC2.
      progress: 2026-12-07 — backend half: optional `startDefaults` on the project record (`repo`, `tool`, `where`,
      `tools.<tool>.{model,effort,account,tree}`; names and switches only, secret guard), written only by
      `agent-nexus project set-default <id> --revision N [--repo R] [--tool T [--model M] [--effort E] [--account A]
      [--tree on|off]] [--where terminal|hosted] [--clear] --json`; `project show --json` carries it; contract
      `NX:docs/contracts/project.md` § `startDefaults`; allowlist `project-set-default` (main window) with 8 cases.
      `NX:tests/project-defaults.test.ts` (6: revision conflict, bad values write nothing, clear all / one tool,
      a removed default member is dropped, unknown nested keys kept, CLI round trip, flag parsing). Open: the
      dialog's "Set as default" and reading it (GUI; until its `ipc` call exists the allowlist "every main shape has
      a call" check is red).
      done: Project and Repository fields (main preselected, a missing member marked), the reach line (the start
      checkout, J6's default), Start blocked with the reason when the landing member is gone; every start with a project
      resolves through `project resolve --project <id> [<repo>]` (J14) and a refusal starts nothing
      (`NX:gui/src/v3/dialogs.tsx`, `adapter/actions.ts`, `adapter/V3App.tsx`). In a stored project the dialog prefills
      from `startDefaults` (repository preselection, tool, place, that tool's model/effort/account/tree) and never from
      `localStorage`, which stays the fallback for folders in no project; a start in a project writes nothing. "Set as
      default" / "Als Standard setzen" runs `project set-default <id> --revision N …` (`ipc.setProjectDefault`); a
      `stale-revision` answer reads the projects again and tells the person. Tests:
      `NX:gui/src/v3/projects-start.test.tsx` (22: AC2 — ten plain starts land in main, the other member is one pick, a
      missing main starts nothing; the shared fixture `start-cases.json`; prefill, explicit set, stale revision, a plain
      start writes no default), `cli-allowlist.test.ts` (`setProjectDefault` in the MAIN list).
- [x] **2.2** `run` and `host start` take `--project` and `--repo`; inside a member folder they
      resolve through 1.3; ambiguity and a missing main repository are typed errors (J3, J4).
      verify: CLI and dialog resolve the same folder for the same input (shared fixture).
      done: `resolveStart` in `NX:src/project-resolve.ts` is the one start resolution; `run` (`parseRun`, `cmdRun`)
      and `host start` use it for a fresh start (a resume or handoff continues where it ran and refuses the flags);
      errors print `error: <code>: …` and start nothing; `project resolve --start [--repo R]` gives the dialog the
      same answer. Shared fixture `NX:tests/fixtures/projects/start-cases.json` (8 cases) run against the resolver,
      `project resolve --start --json`, `cmdRun` with a fake agent and the built `host start` (own tmux socket):
      `NX:tests/project-start.test.ts` (9). Help, snapshots, `cli.mdx` (`run`, `host start`, `project resolve`).
- [x] **2.3** Reach per provider as 0.2 found (J6); project id, revision and reach on the
      launch record per 0.3 (J5); continuations keep them.
      verify: AC3; a clear and a handoff keep reach (window 1.x fixture).
      progress: 2026-12-07 — reach is the start checkout only (J6's default; per-provider `--add-dir` waits for 0.2).
      `launch_reach` side table in `LAUNCHES_SCHEMA`, written in the launch row's transaction, once (`INSERT OR
      IGNORE`), deleted with its launch; `LaunchRecord.projectId/projectRevision/reach` (no row: `[cwd]`; a store
      without the table still lists). `run` passes it to its launch; `bridge --new` takes it from `AGENT_NEXUS_REACH`
      once and drops it from the agent's environment; `host start` records it in the host registry. Kept by: resume
      (`refreshLaunch` + `LaunchWriter.continuing`), a re-minted chat launch, a hosted respawn (in-place handoff,
      model change); a project edit leaves a running record as it was (AC3 half). Tests: `NX:tests/launch-reach.test.ts`
      (6), `NX:tests/project-start.test.ts` (reach on `run` and `host start`, respawn).
      progress: 2026-12-08 — continuations keep them: a `/clear` successor and a cross-account `takeover` have no launch
      record of their own and read the record of the session they continue, through recorded edges only (cleared edges
      child → parent, `continued_from` SessionStarts; forks, a revisited account and a true cycle handled; ≤ 32 hops;
      read-only, writes nothing) — `carriedLaunch` in `NX:src/launch-carry.ts`, used by the sessions list
      (`launchFields().reachOf`), Worktrees (`launchReachOf`), `ship` (`shipContext`) and `sessionReach`. The hook ring
      now keeps recorded takeovers through rotation like recorded clears (`NX:src/hooks.ts` `rotate`). The approval
      card does **not** use a carried record: a `continued_from` lineage can come from an inherited environment, and
      roots may only narrow what is outside, so a successor's roots stay its own (none) — stricter, never wider.
      Tests: `NX:tests/launch-carry.test.ts` (16, incl. the caller tests, each seen red with its carry line reverted),
      `NX:tests/hooks.test.ts` (rotation keeps a recorded takeover).
      done (2026-12-16, after 0.2's probes): capability `addDir` (`NX:src/protocol/provider-capabilities.ts`: Claude,
      Antigravity; Codex false until 0.2's Codex hook half is seen — stop rule). `run` and `host start` take `--reach
      <member>` (repeatable; a member of the start's project; typed errors `reach-no-project`, `reach-unknown-member`,
      `reach-not-supported`, all starting nothing); the launch record and host registry hold [start checkout, members];
      the tool gets `--add-dir` per extra folder (`NX:src/reach-args.ts`); with `--worktree` each reached member gets its
      tree (J8) and `--add-dir` names the trees. Claude drops added folders on resume (0.2), so every continuation
      re-passes them from the session's **own** record, folders that are gone left out (`NX:src/continuation-reach.ts`):
      `run -c|-r` and `run … -- --resume` (runLaunch), `resume`, takeover, `run -p -r`, `host respawn` / back from the
      chat / in-place handoff (`TmuxHost.respawn`), `host adopt`, and every chat agent including a `/clear` successor
      (`ClaudeBridge` `addDirArgs`). A carried lineage never widens reach (2.4's precedent). Window: the new-session
      dialog lists the other present members as checkboxes for a tool with `addDir` (keyed and sent by path, so two members of one folder name stay apart; a project or landing switch drops ticks that no longer apply), none ticked, at most 8 (the allowlist's
      `--reach` count, pinned by a test; a hint past that), a gone member dropped, nothing remembered; for Codex one
      sentence says the others need a session of their own (en, de); allowlist `host-start` / `run-new-window` take
      `--reach`. Docs: `NX:docs/contracts/project.md` § Reach, help, CLI snapshots, `cli.mdx`. Tests:
      `NX:tests/project-reach.test.ts` (14), `continuation-reach-routes.test.ts` (4, each route seen red with its site
      neutralised), `provider-capabilities.test.ts`, `chat-session-env.test.ts`, `NX:gui/src/v3/projects-start.test.tsx`
      (reach cases incl. the cap, seen red), allowlist cases.
- [x] **2.4** The harness context takes the reached checkouts (J7): `NX:src/approvals.ts`
      passes them; `packages/harness` accepts a list of roots and keeps class C outside it.
      verify: AC6; mixed-effect fixture takes the strictest class.
      done: threat model first — a root list may only narrow what is outside: the host passes the launch's reach
      (`reachRoots`: without the start checkout, absolute, no filesystem root), never a project's members; the
      harness ignores a relative, `~`, `/`, drive or share root, matches by path segment (no prefix match on a
      sibling), normalizes `..`, keeps reserved paths, `.git` and untrusted folders per root; symlinks stay the
      host's to resolve (stated in the README). `ClassifyContext.roots` + `insideRoots` in `PL:packages/harness`
      (re-vendored into `NX:src/vendor/harness`, drift check green); `CardInput.roots`, `lossFolder` (the loss lookup
      runs in the checkout the delete lands in, none when it spans two); the interposer and the three bridges take
      `roots` from the launch record. Tests: `PL:packages/harness/test/roots.test.mjs` (7, seen red first),
      `NX:tests/approvals-reach.test.ts` (4: AC6, mixed effects → C, roots never wider than the reach, status in the
      affected checkout).
- [x] **2.5** New session from a project row, a repository row, the header "+", and (with the
      sibling roadmap) a folder in the tree — all through 1.3.
      verify: one click from the project page starts in the main repository.
      done: Projects page New session (one click, the dialog's current choices; the dialog instead when an account must
      be chosen), a repository row's Start here, the header "+" and ⌘N on the project in the header's scope, and the
      tree's New session here (`project resolve --project <id> <dir>` first; a refusal toasts in the window's language) —
      all reach `dispatchV3` `start`, which resolves (`NX:gui/src/v3/window.tsx` `openNew`/`quickStart`,
      `adapter/files.tsx`). Tests: `NX:gui/src/v3/projects-window.test.tsx` (one click starts in `/code/api` with the
      project; ask → dialog; + on the scoped project), `files-projects.test.tsx` (tree start resolved; missing-main
      refused), `projects-start.test.tsx`.

## Phase 3 — Projects are a place, and their Git can be read

- [x] **3.1** Projects page from the left stripe: members (main first), live and waiting
      sessions, open PRs, last activity; New session, Files, Git.
      verify: a project with zero sessions shows and starts.
      done: `NX:gui/src/v3/projects.tsx` (`ProjectsPage`), `adapter/projects.tsx` (`ProjectsSlot`, `useStoredProjects`:
      `project list --json` on window open and page open, no timer), stripe button and page in `frame.tsx`/`window.tsx`.
      Open PRs are the open PRs of the project's sessions (no per-repository PR readout is read; the page says so).
      Files opens the tree on the project (its members, main first, a missing one shown — the sibling's R1/R2 switch:
      `adapter/files.tsx` reads the stored project; a folder in no project keeps the derived roots, J2).
      Tests: `NX:gui/src/v3/projects-page.test.tsx` "3.1" (6, incl. zero sessions shows and starts),
      `files-projects.test.tsx` (6), `older-cli.test.ts` (`project list` absent: no projects, no error).
- [x] **3.2** Header switcher (J13); All sessions' "Projects" and the status bar read the stored
      project.
      verify: "Needs you" count stays global with a project selected.
      done: `ProjectSwitcher` in the title bar (`frame.tsx`) when projects are stored; the scope narrows Current/24h,
      All sessions, Live, Runs, the search's sessions and Worktrees (`only`); Needs you (list and count) and the bell
      stay global, and "N wait in other projects" shows beside the switcher. All sessions' Projects grouping and the
      status bar already name the stored project (1.3); rows now carry `projectId` (`adapter/data.ts`).
      Tests: `NX:gui/src/v3/projects-window.test.tsx` "3.2" (3).
- [x] **3.3** Project page tabs Sessions · Repositories · Settings; Settings shows start
      defaults and, per repository, the account rule and the tree default read from their own
      files (G5). The earlier "Projects & pools" page is named by what it holds.
      verify: editing an account rule here writes `mappings.json`, nothing else.
      done: tabs Sessions · Repositories · Git · Settings (Git is also the header button). Settings: where a start lands
      (main + start folder) and that no other start defaults are stored (see 2.1's open half); per repository the account
      rule from `mappings --json` and the tree default from `worktree-default status`; Change…/Remove rule run `map` /
      `unmap` only. "Projects & pools" is now "Folder rules & pools" / "Ordner-Regeln & Pools". Tests:
      `projects-page.test.tsx` "3.3" (3: the write is one `map` call, no `unmap`, no Git, no other write).
- [x] **3.4** The project Git view (J10), read on open, "Fetch" per selected row.
      verify: an unreachable member shows "unknown", never "clean".
      progress: 2026-12-07 — CLI half done: `agent-nexus project git <id> [--fetch <member>] --json` (`NX:src/project-git.ts`;
      shape in `NX:docs/contracts/project.md` § The project's Git): per member branch, upstream, ahead/behind, dirty,
      changed, last commit; `unknown` with a reason (`missing`, `not-a-repository`, `git-failed`) carries only nulls,
      `no-git` for a plain folder; `--fetch` fetches one member. `NX:tests/project-git.test.ts` (5, local bare remotes:
      unknown never clean, only the named member fetched). Open: the window's Git view (GUI, in progress elsewhere).
      done: the Git tab (`NX:gui/src/v3/projects.tsx` `GitTab`, `ipc.projectGit`, allowlist `project-git`): read when it
      opens and on "Read again", main first; "Fetch selected" runs one `--fetch <member>` per checked row; a member git
      cannot read shows "unknown · <reason>" and has no checkbox; `dirty` counts as clean only when git said so. Tests:
      `projects-page.test.tsx` "3.4" (4, the unknown case seen red with the guard removed), `older-cli.test.ts`.
- [x] **3.5** Search tab Projects; `projects` in the MCP read tier (doors tiers).
      verify: MCP read returns no path outside the members.
      progress: 2026-12-07 — MCP half done: `projects_list` (tier 0, group `sessions`) behind the catalog only
      (`nexus_read`; the `tools/list` budget is unchanged): non-archived projects, name marked foreign, members'
      `path`/`kind`/`main`, no remote or setting, `--scope` keeps only members inside it (`NX:src/link/catalog.ts`,
      `read-sources.ts`). `PL:docs/contracts/mcp.md` (catalog text, register row, conformance text);
      `NX:tests/mcp-projects.test.ts` (4) and `PL:tests/contract/mcp-conformance.test.mjs` (a seeded `projects.json`:
      only member paths, archived left out, one member under `--scope`). Open: the Search tab (GUI).
      done: the search (⌘K) has a Projects tab: each stored project with its members' folder names; opening one opens
      the Projects page on it (`NX:gui/src/v3/overlays.tsx`, `window.tsx`). Tests: `projects-window.test.tsx` "3.5" (2).

## Phase 4 — The session's Git knows its checkouts

- [x] **4.1** Git facts per reached checkout; `changes`, `diff`, `ship` answer with a
      `repositories` list (additive; one entry is today's answer) (G6).
      verify: old `--json` consumers' fixtures unchanged for a one-repository session.
      done: `NX:src/checkouts.ts` (`sessionCheckouts`: the launch's reach, a plain folder scanned depth ≤ 3, ≤ 100
      checkouts, no symlink followed, dependency and hidden folders skipped) and `NX:src/repo-scope.ts`; `changes`,
      `diff`, `ship --json` carry `repositories: [{toplevel, name, start, branch, changed}]`, `--repo <toplevel>` acts on
      one reached checkout and anything else is refused (`not-reached`) before git runs; `sessions --json` rows carry
      `repositories` only with ≥ 2 checkouts or a parent folder (git read through the daemon's deferred memo); MCP
      `ship_plan` drops entries outside `--scope`; Turn scope keeps only the chosen checkout's edits. Tests:
      `NX:tests/checkouts.test.ts` (16), `changes.test.ts`, `diff-review.test.ts`, `ship.test.ts`, `ship-mcp.test.ts`
      (one-repository answers deep-equal to the old shape plus one entry; refusals with nothing written).
- [x] **4.2** Bar Git button, flyout, details and Changes per checkout (J9); the same file name
      in two repositories never collides (refs carry the checkout).
      verify: AC4's first half.
      done: the bar shows the start checkout's branch and "+N"; details, the Live flyout, Changes (own tabs, Shelf,
      Stash — "belongs to the repository, not the tree") and Review get one section per checkout, every read and
      action with `--repo`; Review's Create PR / Ship act on the chosen checkout; keys carry toplevel + path
      (`NX:gui/src/v3/checkouts.ts`, `checkout-sections.tsx`, allowlist `--repo` on the changes/diff/ship shapes).
      Tests: `NX:gui/src/v3/checkouts.test.tsx` (26, incl. one file name in two repositories; a one-checkout session
      renders as before), `ship-set.test.tsx` (G4), `cli-allowlist.test.ts`.
- [x] **4.3** Ship over several repositories (J11, J12).
      Waits for tree 3.4 (the push passes the harness), so the gate applies per repository.
      verify: AC4, AC5; fake runners only.
      done: `ship <session> --repos T1:T2… [--yes --expect-set H]` (`NX:src/commands/ship-set.ts`): every entry must be a
      reached checkout (else nothing runs); one hash binds each repository's plan (branch, head, remote, ref, push URL,
      PR repo, content, base, stages, effects), the order and the exact message and body; each repository runs through
      `ship()` (its harness push gate) in the order shown; before each, the checkout is resolved again (a swapped link
      is refused) and its plan compared value by value; a refusal stops the rest, nothing is rolled back; a set holding
      a push that needs the owner is refused whole unless the owner runs it; later PRs link the earlier ones. The window's
      set sheet (`NX:gui/src/v3/adapter/ShipSetSheet.tsx`): ticks, editable order, effect details before the owner's
      acknowledgement, one confirmation naming the count, bound to what it showed when it opened (AC5), outcome per
      repository. Tests: `NX:tests/ship-set.test.ts` (17: not-reached refused with no git run, stale hash, order in the
      hash, AC4 A shipped / B's hook rewrote / C not attempted and a rerun repeats nothing outward, owner refusal, F1
      link swap, F11 unborn HEAD), `NX:gui/src/v3/adapter/ship-set.test.tsx` (22, incl. AC4 and AC5).
- [x] **4.4** A session started in a parent folder of several repositories gets a section per
      repository it reaches instead of `null` (G6).
      verify: fixture with two repositories under one folder.
      done: the reach root that is no repository is scanned (4.1); `changes`/`diff`/`ship --json` and `sessions --json`
      list both repositories, the window shows a section each and "N repositories" in the bar. Tests: the parent-folder
      cases in `NX:tests/checkouts.test.ts`, `changes.test.ts`, `diff-review.test.ts`, `NX:gui/src/v3/checkouts.test.tsx`.
- [x] **4.5** Tree sets (J8); handoff, continue and resume open the same set; the Worktrees page
      lists by project.
      verify: a failure in the second repository keeps the first tree and names the missing one.
      done: `NX:src/tree-set.ts` (`newTreeSet`: one name and branch, each tree from its own base, a failure keeps what
      was made and is named in `missing`); `run` and `host start` make a set when the start's reach has more than one
      checkout and record the trees as the reach (one checkout: today's single tree); resume / continue keep the
      reach; Worktrees groups by stored project and lists a reached second repository's trees. Each tree is removed by
      `worktrees remove`. No start reaches two checkouts yet (per-provider reach waits for 0.2 / 2.3), so the set path
      is covered by tests only. Tests: `NX:tests/tree-set.test.ts` (6; the keep-on-failure test seen red with made trees
      removed), `launch-reach.test.ts`, `worktrees.test.ts`, `NX:gui/src/v3/worktrees.test.tsx`.

## Phase 5 — agent-config reads the same project

- [ ] **5.1** In agent-config: read `projects.json` per the contract when present, else
      `linked_projects` (J15); a worktree checkout is recognised.
      verify: AC7.
      0.4 read (2026-12-07, this repo's AC half, by the run that wrote the contract — not an AC maintainer read):
      AC needs `projects[].archived` and `members[].path`/`.kind` only; its siblings enter AC's own one-time opt-in
      as candidates (`detected_via: "nexus_project"` suggested), never as a grant; its reader resolves a worktree
      checkout to the main checkout before matching; `_is_valid_sibling` already accepts a worktree (`existsSync`
      on `.git`), and its comment (`AC:src/scripts/_lib/linked_projects.ts:21`) and
      `AC:docs/guides/cross-repo-linked-projects.md` should say "a `.git` entry". Open: an AC maintainer read.
      blocked: the change lands in agent-config's own repository (`AC:` is writer-frozen here until cutover 6.2).

## Acceptance criteria

- [x] **AC1** With no project record every screen and `--json` answer is what it is at the pin.
      done (2026-12-09), with its scope stated: differential run, pin `aa5e95ffc` built in a throw-away worktree against
      HEAD, temp homes, no `projects.json`, one dirty repository and a fake `claude`: `sessions`/`changes`/`diff`/`ship`
      text, `worktrees --json`, `worktree-default status --json`, `host list --json`, `run work` and `run work
      --no-worktree` (agent cwd, argv, trees made) identical; `changes`/`diff`/`ship --json` differ only by 4.1's one
      `repositories` entry (other roadmaps added `bases`, `later`, `lastReply`, `conversation`); `project list|resolve`
      are new commands. Screens: rows, status bar, dialog and header are as at the pin. Two entry points this roadmap
      added stay with no record — the stripe's Projects button (its page says how to add a project, and opening it is
      how the window reads the stored projects again) and the search's empty Projects tab — treated as additive like 4.1's
      field; hiding them was tried and dropped because a first project added from a terminal would then never appear in
      that window (lane review). Not covered: screens and JSON branches beyond the ones named here. Tests:
      `NX:tests/no-project-record.test.ts` (5: exact key sets, fixture values, no project field, no record written, a
      plain start as at the pin; red with a record or a field planted) and `NX:gui/src/v3/no-project-record.test.tsx`
      (5: rows derived as at the pin for null / none / absent, no switcher, no Project field, the two added entry points
      present and empty).
- [x] **AC2** Ten plain starts in a two-repository project land in the main one; the other is
      one click; `--project` does the same; with the main repository missing no start lands
      anywhere else.
      done: `NX:gui/src/v3/projects-start.test.tsx` ("AC2 starts in a project go through the resolution": ten plain
      starts in main, the other member one pick, a missing main starts nothing) and `NX:tests/project-start.test.ts`
      (the shared fixture through the resolver, `project resolve --start`, `run` and `host start`; `--project`, typed
      `missing-main`).
- [x] **AC3** Changing the main repository or the members changes new starts only; a running
      session keeps its checkout and reach across clear, handoff and resume.
      done: for today's reach (the start checkout; per-provider reach follows 0.2 / 2.3): `NX:tests/project-start.test.ts`
      (a project edit after a `run` leaves its record, the next plain start lands in the new main; a hosted respawn keeps
      the reach), `NX:tests/launch-reach.test.ts` (resume, continue, a re-minted launch; the reach row is written once),
      `NX:tests/launch-carry.test.ts` (a `/clear` successor, a chain and a fork of clears, a cross-account takeover and a
      takeover then clear read the record of the session they continue; a later write of that launch changes nothing they
      carry). Lineage in these tests is seeded as hook events, not produced by a real `/clear` (AC8).
- [x] **AC4** A session reaching two repositories shows both in the bar, flyout, details,
      Changes and Ship. With A shipped, B's hook rewriting files and C not attempted, the sheet
      says exactly that, and a second run repeats nothing outward.
      done: `NX:gui/src/v3/checkouts.test.tsx` (bar, flyout, details, Changes per checkout; 4.2, 4.4),
      `NX:tests/ship-set.test.ts` ("AC4: A shipped, B's commit hook rewrote files … a second run repeats nothing
      outward"), `NX:gui/src/v3/adapter/ship-set.test.tsx` ("after the run (J11, AC4)").
- [x] **AC5** Switching the project while a confirmation is open does not change what it acts on.
      done: `NX:gui/src/v3/adapter/ship-set.test.tsx` ("an open confirmation keeps its target (J12, AC5)"),
      `NX:tests/ship-set.test.ts` (stale `--expect-set` hash refused, nothing run).
- [x] **AC6** A change in a member the session does not reach is still class C.
      done: `NX:tests/approvals-reach.test.ts` ("a member the session does not reach stays C (AC6)", mixed effects →
      C), `PL:packages/harness/test/roots.test.mjs`.
- [ ] **AC7** agent-config works without Nexus and Nexus without agent-config.
      progress: 2026-12-09 — Nexus half shown: the project code reads no agent-config file or command;
      `NX:tests/projects-without-ac.test.ts` (2) runs `project add|add-repo|list|resolve --start|resolve|git` with
      `agent-config` off PATH (checked unreachable first) and writes no agent-config file; red with PATH not stripped.
      blocked: the agent-config half needs 5.1 (agent-config reads `projects.json`, else `linked_projects`), an edit in
      agent-config's repository (writer-frozen here until cutover 6.2).
- [x] **AC8** No new daemon or database; no test starts a real agent, a push or a PR.
      done (2026-12-09): audit of this roadmap's source files — no listener, timer, worker or detached process; storage is
      the `launch_reach` side table in the existing launches store (J5) and the `projects.json` file, no new database.
      Tests start a generated fake `claude` (`project-start.test.ts`), push only to local bare remotes
      (`project-git.test.ts`), and reach push and `gh pr create` only through the `PrRunner` fakes (`ship`,
      `ship-set`). Guard: `NX:tests/projects-no-real-effects.test.ts` (6) reads this roadmap's 20 test files and fails on a
      spawn of an agent or `gh`, a `run`/`host start` without `binaryPaths`, a push with a network remote, or `pr create`
      without a fake runner; red with a planted `spawnSync("claude", …)`. It is a text guard over known shapes: it does
      not see a push URL held in a variable, and any mention of `PrRunner` or `binaryPaths` satisfies it (stated in its
      header). Tests also drop `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and kin before any fixture runs git
      (`NX:tests/isolate-state.ts`, `isolate-git-env.test.ts`).

## Stop rules

- 0.2: a provider loses Nexus's session id or hooks with added folders → no reach for that
  provider; Phase 4 still lists repositories the session changed through its start checkout.
- 0.3: neither a column migration nor a side table survives the crash fixtures → reach is not
  stored and J5 falls back to "start checkout only" until it does.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| A mirrored task folder (members at their relative places, real worktrees) | 0.1 finds sibling-relative references in a project run in trees; needs an ADR-012 amendment — **triggered by 0.1 (2026-12-07): 5 build-relevant references**; the amendment is written as a proposal (`apps/agent-nexus/docs/adr/ADR-012-a-tree-of-its-own-and-one-step-to-ship.md` § Proposed amendment: options A–D, recommendation B) — **answered 2026-12-11 (WQ-4): B, below the environment repository**; built by `road-to-an-environment-repository-per-project` Phase 5, nothing here |
| A stored workspace entity | two unrelated conversations must share one tree set and the launch record cannot say so |
| A scoped read tool for repositories a session does not reach | 0.2 shows no provider grants read-only and an agent needs a sibling's interface often |
| A project file committed to the main repository; `.code-workspace` export | a second person uses Nexus on the same product — **triggered 2026-12-11 by the owner's answer** (an environment repository per project (`<project>-environment`), not the main repository); taken by `road-to-an-environment-repository-per-project`. The `.code-workspace` export stays deferred here. |
| Adding a repository to a running session | 0.2 shows a provider takes it without losing state |
| Fast-forward / pull from the project view | asked for after "Fetch" is in use |
| Task links (GitHub, Linear, Jira) and start from a task | a task source is named by the owner |
| Remote and SSH projects | platform O6 |
| Cross-repository dependency graph for Ship and merge order | a second real case of a wrong order |
| Project memory and notes | `road-to-a-memory-that-travels-with-its-owner` |

## Not taken, with the reason

| What | Why |
|---|---|
| Thread / Workspace / Task / Operation / HostBinding entities | G14; J5 carries the data on the launch |
| Projects in SQLite | settings of this kind are JSON here; one writer |
| A third Git scope switch | J9/J10: two surfaces already show three scopes |
| Main repository shipped last by default | J11; order is about dependencies, not roles |
| A durable per-repository Ship journal | ADR-012 decision 8 looks the remote up |
| Folder workspaces without checkouts (Orca) | no isolation |
| Git that sees the main repository only (Codex app) | G6 again |
| Per-capability feature flags | J2 is the switch |
| Moving the three per-repository stores into the project | each keeps its own rollback |
| Unmeasured speed targets (p95 values) | nothing measured them; 0.x measures first |
| A separate "Agent Projects" product | the supplied v6's own verdict: projects belong in the platform base |

## Owner decisions

| ID | Question | Options | Recommendation | Blocks |
|---|---|---|---|---|
| J-Q1 | May a repository be a member of several projects? | (1) no; reach any repository ad hoc per start · (2) yes; an ambiguous folder asks or stays unassigned | **(2)** — the owner's own example has a shared `javascript` package; J3 keeps every door unambiguous | **Answered 2026-12-06: 2** — J3's ambiguity path ships in Phase 1 (1.3) |

Settled by both plans agreeing, not asked: a new session reaches only its start repository by
default, "all" as a capped project setting (MQ2/PJ-Q2) · Projects entry both in the left stripe
and the header (MQ3) · one confirmation for N repositories (MQ4).

## Risk register

| Risk | Guard |
|---|---|
| "Project" already means Claude's `projects/` folders and the pools page | 3.3 renames the pools page by what it holds; docs use "project" for J1 only |
| Reach widening what an agent may change | J6, J7, AC6; reach shown at the start and in the status bar |
| A commit in the wrong repository | J4, J9: target is the checkout, named in every section and confirmation; AC5 |
| A half-shipped set | J11, AC4 |
| Trees multiplying | reach defaults to the start repository; trees for reach only (J8) |
| Two writable project definitions (Nexus and AC) | J15: one writer, one reader with fallback |
| Old binary meets a newer store | 0.3 fixture; today it refuses with a message |

## Estate reconciliation

- **New:** this file (platform root); sibling `NX: road-to-a-project-tree-that-keeps-its-references` (Nexus).
- **Changed:** `road-to-a-tree-of-its-own-and-one-step-to-ship` — its Deferred row "Remote and
  multi-repository tasks" is split: the multi-repository half lands here (J8, J9, J11) without
  amending ADR-012; the remote half keeps its trigger (platform O6). Its "not taken" data model
  stays not taken.
- **Relates:** `NX: road-to-a-window-that-keeps-its-conversation` (the conversation carries
  project and reach across a clear; no thread id added) · `road-to-one-session-behind-every-door`
  (J14 moves with session core step 3.1; `--project` is an option, not a second path) ·
  `road-to-one-harness-under-every-product` (2.4 is the one harness change: a list of roots) ·
  `NX: road-to-views-that-are-told` (project facts are new feeds under its rules) ·
  `NX: road-to-parts-that-say-what-they-can-do` (0.2's rows).

## Decisions table (closure)

| Decision | Resolved by | Record |
|---|---|---|
| Two consolidations disagree on eight points | tree evidence and the transcript | "Two plans, one roadmap" above |
| Repository in several projects | owner | J-Q1 = 2 (answered 2026-12-06) |
| Column vs side table for reach | measurement | 0.3 |
| Mirrored layout | measurement + ADR | 0.1, Deferred |
