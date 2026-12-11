---
complexity: structural
status: open
tree_pin: 8769773e7
origin: analyze:inbox
relates:
  - slug: road-to-projects-that-know-their-repositories
    relation: extends
    note: "Its Deferred row 'a project file committed to the main repository' and its non-goal 'no team-shared project file' are triggered by the owner's answer of 2026-12-11; the shared definition lands here, in a wrapper repository. `projects.json` stays the personal layer."
  - slug: road-to-an-environment-every-tree-can-start
    relation: informs
    note: "Its OQ-4: `agent-environment.yml` lives in the wrapper."
  - slug: road-to-a-tree-of-its-own-and-one-step-to-ship
    relation: informs
    note: "ADR-012's proposed amendment (a mirrored task folder, options A–D) gets a natural common parent: the wrapper. WQ-4 asks; nothing here decides ADR-012."
  - slug: road-to-agent-config-in-the-platform
    relation: waits-on
    note: "agent-config's root walk stops at the first `.git`; reading `agents/` from a wrapper is an agent-config change (handover W-H1) until writer freeze 6.2."
---

# Road to a wrapper that holds the project

> **Source:** `agents/tmp.old/inbox-2026-12-i/` and the owner's answer to the environment
> roadmap's OQ-4 (2026-12-11), asked where the environment manifest should live:
> "Ich würde ein Wrapper-Repo bauen lassen. DAs muss der Standard sein. DA will ich in Zukunft
> auf die agent folder aus den Projekten haben, so dass diese cleaner sind. Alles was für
> platform ist, soll in Zukunft in einem Wrapper liegen, für eine Bessere Trennung,
> einstellungen die man mit anderen teilen kann, etc. Dann kann man diesen Wrapper auch als
> Grundlage für das Setup nutzen, ihn einfach auschecken und hat lokal auf einmal alle
> Projekte, etc. wie man sie braucht. Also eine Art 1-click setup" <!-- md-language-check: ignore -->
>
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `AE:` = `apps/agent-environment/`
> (does not exist yet), `PL:` = repo root. Tree facts verified at `8769773e7`.

## Goal

Every project the platform works on has one **wrapper repository**: a small Git repository that
belongs to the platform side of the project and holds everything that is not the product's own
code — the project definition (which repositories, which is main, where each sits), the
environment manifest, the agents folders that today live inside the product repositories, and
the settings a team shares. Checking it out and running one command produces the whole project
locally, every repository at its place. The product repositories become cleaner: they carry
their code and at most a thin pointer for tools that only read their own folder.

## Constraints (acceptance floor)

- **The wrapper is the default** for everything platform-related (owner) — WA-1.
- **Agents folders move out of the product repositories** into the wrapper (owner) — WA-3.
- **Settings that can be shared live there** (owner) — WA-2.
- **Check it out, one step, all repositories locally as needed** (owner) — WA-4.
- Works without Nexus; Nexus and Agent Environment read it (the product rule both follow).
- Every way in has a way out: what `setup` clones or creates is listed and removable; nothing it
  did not make is removed (AGENTS.md § Every surface).
- No secret value in the wrapper; only names of keys and templates (AGENTS.md, `pnpm secrets:check`).
- A repository with no wrapper behaves exactly as today (the projects roadmap's AC1).

## Non-goals

- Monorepo conversion of the product repositories. They keep their own history and remotes.
- Git submodules as the default (WQ-1 decides; the recommendation is a plain list).
- A package manager or build system of its own; the wrapper calls the project's own tools.
- Moving product code, CI, or the product's own docs into the wrapper.

## What the tree says (verified at 8769773e7)

- **T1 A project is personal today.** `projects.json` under Nexus's root, one writer, members with
  one main (`NX:src/projects.ts:30`, `:169-175`). The projects roadmap keeps "no team-shared
  project file" as a non-goal and defers "a project file committed to the main repository" until
  "a second person uses Nexus on the same product"
  (`agents/roadmaps/road-to-projects-that-know-their-repositories.md`, § Non-goals, § Deferred).
  The owner's answer is a stronger trigger than that one: the shared file is now wanted by the
  owner, not waiting for a second person.
- **T2 Sibling references are real.** The projects roadmap's step 0.1 found 12 references from
  one member to a sibling by relative path in the owner's projects, 5 build-relevant, all of the
  form `../<sibling>/…` (`NX:docs/adr/ADR-012-a-tree-of-its-own-and-one-step-to-ship.md` § Proposed
  amendment). A wrapper that places every member below one parent keeps those paths valid.
- **T3 agent-config's root walk stops at the first `.git`.** `_boundary_anchor_at` returns at an
  `agents/` folder with a marker or at `.git`, whichever comes first walking upward
  (`AC:src/agent-src/templates/scripts/work_engine/_lib/agent_settings.ts:335-348`). From inside
  `wrapper/galawork-api/`, the walk ends at that repository's `.git` and never reaches
  `wrapper/agents/`. Moving agents folders into a wrapper needs a change there (W-H1).
- **T4 agent-config knows linked projects** as passive awareness (ADR-032,
  `AC:docs/decisions/ADR-032-linked-projects-scope.md`), not as a parent that owns the members.
- **T5 Galawork today** (environment roadmap S9, the local analysis): four repositories
  (api, web, gps, javascript), each with its own development-container file; the web part mounts
  javascript by a relative default path.

## How it works

**The wrapper.** A Git repository, by default named `<project>-platform` (WQ-3), with:

| Path | Holds |
|---|---|
| `agent-project.yml` | the project: members (remote, local path below the wrapper, role, default branch), which one is main, optional members (gps) |
| `agent-environment.yml` | the environment manifest (environment roadmap) |
| `agents/` | roadmaps, plans, evidence, settings — what each product repository's `agents/` holds today, per member below `agents/<member>/` where it is member-specific |
| `settings/` | shared, non-secret settings: agent-config's shared layer, Nexus project defaults |
| `env/` | env templates with key names, never values |
| the members | cloned below the wrapper at the paths `agent-project.yml` names, ignored by the wrapper's Git |

**Setup.** `setup` reads `agent-project.yml`, clones every member that is missing, fetches the
ones that exist, never touches a dirty one, and reports per member: cloned, present, skipped and
why. Optional members are cloned only when switched on. It is idempotent: a second run changes
nothing. It records what it cloned so the way out (`setup --undo`) removes exactly that and
names everything else.

**Who reads it.** A shared reader package (`packages/project-wrapper`, WQ-6): Nexus imports a
wrapper as a project (its `projects.json` keeps only personal things: pins, start defaults, the
link to the wrapper); Agent Environment reads `agent-environment.yml` from it; agent-config reads
`agents/` and `settings/` from it after W-H1.

**Thin pointers.** Tools that read only their own folder (a provider's instruction file in the
member's root) keep a short file there that says where the project's agent material lives. Which
files stay is measured in 0.2, not guessed.

## Phase 0 — Count and probe (no product code)

- [ ] **0.1 Inventory.** For each of the owner's projects: every agent-related path in each member
      (`agents/`, provider instruction files, `.agent-settings.yml`, `.worktreeinclude`, MCP
      configs), tracked or ignored, with its size and who reads it. Names only, never contents of
      ignored files. → the move list for Phase 3.
- [ ] **0.2 What a provider reads from a parent.** Start Claude, Codex and Antigravity in a member
      that sits below a wrapper; record whether each reads an instruction file from the wrapper,
      from the member, or both. Decides which thin pointers stay (§ Thin pointers).
- [ ] **0.3 Sibling references under a wrapper.** Re-run the projects roadmap's 0.1 read with the
      members below one wrapper; all 5 build-relevant references must resolve.
- [ ] **0.4 Reading page** `PL:docs/evidence/wrapper-baseline-reading.md` with 0.1–0.3.

## Phase 1 — The contract and the reader

- [ ] **1.1 Contract** `PL:docs/contracts/project-wrapper.md`: `agent-project.yml` schema with a
      version; what lives where in the wrapper; what may never live there (secret values).
- [ ] **1.2 `packages/project-wrapper`**: find the wrapper of a folder (walk upward past member
      repositories to the first folder with `agent-project.yml`), parse and validate the file,
      list members with their state. No writes. verify: fixtures for a nested member, a missing
      member, a wrapper inside a wrapper (refused), a Windows path.
- [ ] **1.3 Names** with the environment roadmap's name check (its 1.1).

## Phase 2 — One-step setup

- [ ] **2.1 `setup`** as in § Setup; exposed by both CLIs (`agent-nexus project setup`,
      `agent-environment setup`) over the same package, never two implementations.
- [ ] **2.2 The record and the way out**: what `setup` cloned, in the wrapper's ignored state
      file; `setup --undo` removes only that, never a member with local changes, and names it.
- [ ] **2.3 `wrapper init`** from an existing Nexus project: writes a proposed `agent-project.yml`
      from `projects.json` and the members' remotes; writes nothing else.
- [ ] **2.4 A second person**: a clean machine checks out the Galawork wrapper and gets every
      member at its place with one command. verify: the acceptance run WA-4, recorded.

## Phase 3 — The agents folders move

- [ ] **3.1 Move plan per member** from 0.1, owner-approved before anything moves (WQ-2): what
      goes to `wrapper/agents/<member>/`, what goes to the wrapper's shared `agents/`, what stays.
- [ ] **3.2 History**: the moved files keep their history in the product repository; the wrapper
      starts with a commit that names the source commit of each member (no cross-repository
      history rewrite).
- [ ] **3.3 Thin pointers** written per 0.2.
- [ ] **3.4 One project first** (Galawork), then the others one by one; each member's PR removes
      its `agents/` only after the wrapper's copy is merged and agent-config reads it (W-H1).

## Phase 4 — Readers

- [ ] **4.1 Nexus imports a wrapper** as a project; a project linked to a wrapper shows the
      wrapper as its source and edits the shared parts there (as a change to commit), the
      personal parts in `projects.json`.
- [ ] **4.2 Agent Environment** finds `agent-environment.yml` through the reader (its 1.5).
- [ ] **4.3 Handover W-H1** to agent-config: the root walk continues past a member's `.git` when
      a parent folder holds `agent-project.yml`, and reads `agents/` and `settings/` there;
      without a wrapper, unchanged.
- [ ] **4.4 Every surface** for the new commands: help, `--json` snapshots, what the app may run,
      both languages, three platforms, docs.

## Phase 5 — Task folders (only if WQ-4 says so)

- [ ] **5.1** If the owner picks the wrapper as the task-folder parent for ADR-012's amendment:
      `wrapper/.worktrees/<name>/<member path>` per member, recorded so the Worktrees view, ship
      and removal find it. Otherwise this phase closes as not taken, with the answer.

## Acceptance criteria

| # | Criterion | Phase |
|---|---|---|
| WA-1 | A project with a wrapper is read by Nexus, Agent Environment and agent-config from the wrapper; a repository without one behaves as before. | 1, 4 |
| WA-2 | Shared settings change in one commit in the wrapper and reach every member's sessions; no secret value is in the wrapper (`pnpm secrets:check`-equivalent there). | 1, 4 |
| WA-3 | A product repository of the first project has no `agents/` folder left and its sessions still find their roadmaps and settings. | 3, 4 |
| WA-4 | On a clean machine: clone the wrapper, run one command, every member is at its place and the 5 sibling references resolve. | 2 |
| WA-5 | `setup --undo` removes exactly what `setup` cloned and names what it kept. | 2 |

## Stop rules

- 0.2 shows a provider reads instructions only from the member's own root → thin pointers are
  mandatory there; nothing moves without one.
- W-H1 cannot land (writer freeze) → Phase 3 stops after 3.1; nothing is removed from a member.
- `agent-project.yml` grows a field that duplicates Compose or a member's own build file → cut it.

## Handovers

| # | To | Change |
|---|---|---|
| W-H1 | agent-config (after 6.2, or in its own repository) | root walk past a member's `.git` to a wrapper; read `agents/` and `settings/` there (T3) |
| W-G1 | the Galawork repositories | each member's PR removing its `agents/` after Phase 3.4's conditions |

## Risk register

| Risk | Effect | Answer |
|---|---|---|
| Agent material is found twice (member and wrapper) during the move | an agent follows a stale roadmap | 3.4: removal from a member only after the wrapper copy is read |
| A provider ignores the wrapper's instruction file | agents lose their project rules | 0.2 decides thin pointers before the move |
| The wrapper becomes a second source of the members' structure | drift | it names members, paths and roles only; build files stay in the members |
| `setup` deletes work | lost changes | it never touches a dirty member; `--undo` only removes what it cloned |
| The owner's colleagues have different local layouts | the 5 sibling references break for them | the wrapper fixes the layout; 0.3 and WA-4 prove it |

## Owner decisions

| # | Question | Recommendation |
|---|---|---|
| WQ-1 | How the wrapper holds the members: a plain list cloned by `setup` (ignored by the wrapper's Git), Git submodules, or sibling folders next to the wrapper | **plain list**: no pinned commits to keep in step, members stay ordinary checkouts |
| WQ-2 | Which agent material moves: all of `agents/`, or roadmaps and plans only while evidence stays with the code it measures | decide on the 0.1 inventory; recommendation **all of `agents/` except files a member's build reads** |
| WQ-3 | The wrapper's name and the project file's name | `<project>-platform` and `agent-project.yml` |
| WQ-4 | Is the wrapper the parent of task folders (ADR-012 amendment, options A–D)? | decide with ADR-012; the wrapper makes A/B cheaper, but it is that decision, not this file's |
| WQ-5 | Who owns the shared settings layer: agent-config's settings cascade gains a wrapper layer, or the wrapper only stores files the existing layers point at | a wrapper layer between user-global and project, after W-H1 |
| WQ-6 | Where `setup` lives: one package both CLIs expose, or a product of its own | one package; no new product |

## Estate reconciliation

At `8769773e7`: `grep -rlIi -E "wrapper repo|wrapper-repo|meta[- ]repo|umbrella repo|workspace repo|one-click setup|1-click"`
over `agents/roadmaps/*.md`, `NX:agents/roadmaps`, `apps/agent-switch/agents/roadmaps` and
`AC:agents/roadmaps`: hits only in agent-config's archived roadmaps and one parked roadmap on
per-workspace license policy — none owns a shared project repository. The nearest owner is
`road-to-projects-that-know-their-repositories` (a personal project definition), whose deferred
row and non-goal on a shared project file this file takes over with the owner's answer as the
trigger; its personal layer stays there.
