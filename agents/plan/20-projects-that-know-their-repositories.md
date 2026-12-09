# 20 — Projects that know their repositories

> Roadmap: [`road-to-projects-that-know-their-repositories`](../roadmaps/road-to-projects-that-know-their-repositories.md)
> (new, platform root) · sibling for the files: [21](21-a-project-tree-that-keeps-its-references.md) ·
> hands on from tree's Deferred row · harness 2.4 row · doors 3.1 (resolution module moves into
> the session core). Round `inbox-2026-12-g`, member `m1`. Verified at `main@aa5e95ffc`.

![Project model and Git scopes](assets/project-model.svg)

## 1. What the owner wants

> "Ich will, dass das Projektmanagement verbessern/vereinfachen. Man soll z.b. angeben können <!-- md-language-check: ignore -->
> welches Repo das Hautprepo ist. Per default starten neue Sessions die man in dem Projekt <!-- md-language-check: ignore -->
> startet, in dem Repo, es sei denn man wählt beim Start ein anderes. Und Projekte sollten <!-- md-language-check: ignore -->
> zentraler werden." <!-- md-language-check: ignore -->
> "Man soll auch einfach neue Sessions im Projekt starten können." <!-- md-language-check: ignore -->
> "Auch das Git Flyout, der Git/Commit Button, etc. müssen Projekte beachten. Das ist ein <!-- md-language-check: ignore -->
> wichtiger Punkt." <!-- md-language-check: ignore -->

| Want | Where it lands |
|---|---|
| a project names its main repository | J1, J4 — Phase 1 |
| new sessions start there unless another is picked | J4, J14 — Phase 2, AC2 |
| projects more central | a stored record (J1), a Projects page and header switcher (J13) — Phase 3 |
| start sessions in a project easily | quick start from page, row, header "+", tree folder, `--project` — 2.2, 2.5 |
| Git flyout and commit button respect projects — **"ein wichtiger Punkt"** <!-- md-language-check: ignore --> | session Git per checkout (J9), project Git view (J10), multi-repo Ship (J11) — Phases 3–4 |
| *constraint:* simpler, not heavier | no new entity, daemon or database; a repository in no project behaves as today (AC1) |

## 2. What the tree has today

| Today | Evidence | Effect |
|---|---|---|
| a project is derived from listed sessions on every render | `NX:gui/src/v3/adapter/data.ts:648-655` | no session → no project; no name, pin or order |
| a new session opens on the newest session's folder, else home | `data.ts:969-982` | nothing says "main repository" |
| the remembered start choice lives in window `localStorage` | `NX:gui/src/settings-store.ts:1088,1105` | the CLI and the terminal door cannot read it |
| Git facts hold one toplevel; a parent folder of several repos gives `null` | `NX:src/git-facts.ts:112-116` | no branch, no Changes, no Ship |
| Changes reads "the session's own repository only"; Ship plans one PR | `NX:src/commands/changes.ts:1-5`; `ship.ts:1-8` | a second repository's changes are invisible |
| a start names one folder; `--add-dir` is never set | `data.ts:955-956`; `NX:src/launches.ts:238` | a session cannot reach a sibling |
| the harness takes `cwd` as "the project" | `NX:src/approvals.ts:228-230` | a sibling write is class C, with no way to say it is inside |
| agent-config has its own sibling list (`linked_projects`) | `AC:src/scripts/_lib/linked_projects.ts:10-18` | two definitions of "the project's repositories" |

## 3. The model — five words kept apart

```mermaid
classDiagram
  direction LR
  class Project {
    id · name · revision
    main member
    start folder?
    defaults · pin · order
  }
  class Member {
    repository (main-checkout path + remote)
    or plain folder
  }
  class Checkout {
    toplevel path
    main checkout or a tree
  }
  class Launch {
    cwd
    project id + revision
    reach: checkouts
  }
  class Conversation {
    chain of cleared edges
  }
  Project "1" --> "1..*" Member : members
  Member "1" --> "1..*" Checkout : main + .worktrees/name
  Launch "*" --> "1..*" Checkout : reaches
  Conversation "1" --> "1..*" Launch : tip = running session
```

| Layer | Means | Default | Decided by |
|---|---|---|---|
| **membership** | the repository belongs to the project | set by the owner | the project record (J1) |
| **start** | where a new session's `cwd` is | the main repository | J4 |
| **reach** | which checkouts the session may read and write | its start repository only | per start, written on the launch (J5, J6) |
| **gate** | what the harness classes as inside | the reached checkouts | J7 |
| **Git target** | what a Git action changes | the checkout named in the section | never "main" by role (J4, J9) |

Membership never grants anything. Reach is recorded once at the start; changing the project
later touches new starts only. A clear, handoff or resume keeps the launch's reach.

## 4. Starting a session — one resolver behind every door

```mermaid
flowchart TD
  IN[start request<br/>dialog · project page · header + · tree folder · run · host start · MCP] --> R{explicit<br/>project / repo?}
  R -- yes --> P[that project]
  R -- no --> F{folder is a member of…}
  F -- one project --> P
  F -- none --> LEG[derived project<br/>exactly as today]
  F -- several<br/>(owner J-Q1 = 2) --> ASK[explicit start: ask<br/>typed claude: unassigned]
  P --> M{repo given?}
  M -- yes --> REPO[that member]
  M -- no --> MAIN{main repository<br/>present?}
  MAIN -- yes --> START[main repository<br/>or its start folder]
  MAIN -- no --> FIX[typed error + repair<br/>never another repo, never home]
  REPO --> TREE{tree default on?}
  START --> TREE
  TREE -- yes --> T[one tree per reached repo<br/>repo/.worktrees/name · J8]
  TREE -- no --> HERE[the checkout itself]
  T --> L[launch record:<br/>project id · revision · reach]
  HERE --> L
```

The same module answers the dialog, `agent-nexus run --project`, `host start` and MCP. It lives
in `NX:src` until `packages/agent-core` exists, then moves with the session core (doors 3.1).

## 5. Git — two surfaces, three scopes

| Scope | Surface | Shows | Acts |
|---|---|---|---|
| **Project** | Projects page › Git | every member: branch, changed, ahead/behind, PRs, trees, who works there; unknown as unknown | "Fetch" on selected rows; nothing else at first |
| **Session** (the task's checkouts) | bar Git button, flyout, details, Changes, Ship | one section per reached checkout; the bar: start checkout's branch + "+N" | Ship over the ticked repositories |
| **Repository** | a section inside the session surface | branch, staged / unstaged, stash (labelled as the repository's, not the tree's) | stage, commit, stash in that checkout |

No third switch before a commit: the session surface *is* the task scope, and its sections *are*
the repository scope.

### Ship over several repositories

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  participant Sheet as Ship sheet
  participant A as galawork-api
  participant W as galawork-web
  participant J as javascript
  Owner->>Sheet: Ship… (3 repositories ticked)
  Sheet->>Sheet: one bound preview per repo<br/>order: known deps first, else as shown
  Owner->>Sheet: confirm "3 repositories"
  Sheet->>J: commit → push → PR
  J-->>Sheet: done
  Sheet->>A: commit → push → PR
  A-->>Sheet: done
  Sheet->>W: commit → push
  W--xSheet: push answer lost
  Sheet->>W: look up remote ref (ADR-012 d8)
  Note over Sheet,W: ref = expected → push done, PR next<br/>ref unchanged → resume from push<br/>never repeat J or A
  Sheet-->>Owner: J done · A done · W: PR not yet — "Resume"
```

Each repository keeps its own preview binding (ADR-012 decision 7); a hook that rewrites files
shows that repository's preview again; nothing is rolled back; later PRs link the earlier ones.

## 6. Phases

```mermaid
flowchart LR
  P0[0 · probes<br/>owner's projects · --add-dir per provider<br/>store audit · AC contract] --> P1[1 · a project exists<br/>projects.json · CLI · resolver]
  P1 --> P2[2 · a start knows its project<br/>dialog · --project · reach · harness roots]
  P1 --> P3[3 · projects are a place<br/>page · header switcher · project Git read]
  P2 --> P4[4 · session Git per checkout<br/>flyout · Changes · multi-repo Ship · tree sets]
  P3 --> P4
  TR34[tree 3.4<br/>push passes harness] --> P4
  P1 --> P5[5 · agent-config reads it]
  P1 --> F1[files roadmap<br/>Phase 1+ — page 21]
```

## 7. Decided here, and why (from two plans)

| Point | Chosen | Not chosen | Reason |
|---|---|---|---|
| storage | `projects.json`, CLI writes, atomic, revision check | SQLite | settings of this kind are JSON here |
| workspace | reach + trees on the launch record | a Workspace table | the tree decided twice against an entity above sessions |
| Git scopes | two surfaces, three scopes | a scope switch | one fewer state to get wrong before a commit |
| Ship order | dependencies first, else as shown | main last | the order is about dependencies, not roles |
| Ship record | ADR-012 lookup per repository | a receipt journal | the remote already holds the answer |
| read-only siblings | reached / not reached | "read-only" reach | no provider grants a read-only added folder (0.2 checks) |

## 8. Answered by the owner

**J-Q1 — may a repository be a member of several projects?** Answered 2026-12-06: **2 (yes)**.
A folder in two projects resolves only with an explicit project: an explicit start asks, a typed
`claude` stays unassigned. Shipped with the resolver in Phase 1 (1.3).
