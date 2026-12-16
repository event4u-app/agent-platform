# An environment repository per project — baseline reading

Evidence for Phase 0 of `agents/roadmaps/road-to-an-environment-repository-per-project.md`.
Read on 2026-12-15 on the owner's Mac at `origin/main` ca145b0f01. The probes were run by the
agent during the owner's `/roadmap:process-full` invocation; their blocker notes asked for runs on
the owner's machine, and this is that machine. The owner's own project is called "consumer"
here. Its repositories are `consumer-api`, `consumer-web`, `consumer-javascript`, `consumer-gps`,
`consumer-ui` and `consumer-image`, and nothing on this page names them otherwise.

The per-path tables name private repositories and modules. They stay local:
`agents/runtime/envrepo-baseline/` in the owner's checkout, which is gitignored, holds
`inventory.md` and `inventory.json`, with one row per path giving its type, class, Git state,
files, bytes and reader, plus `siblings.json`. Phase 3 reads that list. This page carries counts
only.

## 0.1 Inventory — what an agent-related path is, per member

A read-only walk over each member's working tree. It reads names and sizes, plus the file names
inside a folder called `agents` so that agent material can be told apart from code.
`node_modules`, `vendor`, `.git` and `.worktrees` are pruned. The Git state comes from
`git ls-files`, then `git status --ignored`, and is one of tracked, ignored or untracked. A
folder counts as tracked when a file below it is tracked. Besides the root files, the walk looks
for instruction files a provider reads from a tool folder or a local override: `.claude/CLAUDE.md`,
`CLAUDE.local.md`, `.claude/rules/`, `.cursor/rules/`, `.augment/rules/`, `.github/instructions/`,
`.gemini/GEMINI.md` and `.codex/AGENTS.md`.

| Member | Agents folders of agent material | Copies under `.tmp/` | Other folders named `agents` | Instruction files | Tool folders |
|---|---|---|---|---|---|
| consumer-api | 13: the root (tracked, 11 645 files, 297 MB) and 12 module folders `app/Modules/*/agents` (11 tracked; 1 empty, in Git's terms neither tracked nor untracked; one is the module template; one holds only `scripts/`, two PHP scripts an agent wrote for characterisation that no build reads) | 8 whole `agents/` trees, 74 folders with their module copies | 1 tree inside a Claude worktree under `.claude/worktrees/` (11 folders): Claude's material, not the member's own | `AGENTS.md`, `GEMINI.md` (a link to `AGENTS.md`), `.github/copilot-instructions.md`, all tracked | `.claude` (ignored, 37 MB) |
| consumer-web | 1: the root (tracked, 1 044 files, 83 MB) | 5 whole `agents/` trees | 2 inside `.augment/` (Augment's templates and commands, ignored, empty): tool material | `AGENTS.md`, `.github/copilot-instructions.md`, `.augmentignore` (tracked); `GEMINI.md` (ignored); `.claude/rules/`, `.cursor/rules/` (ignored, empty) | `.augment`, `.claude`, `.cursor` (ignored, empty) |
| consumer-javascript | 1: the root (ignored, 573 files, 0.9 MB) | none | 2 inside packages, both tracked code (agent implementations, test agents), never moved | none | none |
| consumer-gps | 1: the root (**untracked, not ignored**, 157 files, 0.1 MB) | none | none | none | none |
| consumer-ui | 1: the root (tracked, 7 files) | none | none | none | none |
| consumer-image | 1: the root (tracked, 137 files) | none | 9 inside `.workdir/`, the ignored checkouts of other members that its Codespaces script makes (0.3 row 5): their material, not this member's own | none at the root | `.claude` (empty) |

A second pass counted what the first one did not. It looked at every depth, outside `.tmp/`,
Claude's worktrees and `.workdir/`.

| Path or type | consumer-api | consumer-web | consumer-javascript | consumer-gps | consumer-ui | consumer-image |
|---|---|---|---|---|---|---|
| `CLAUDE.md` / `CLAUDE.local.md`, any depth | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| `AGENTS.md` below the root | 0 | 1, in Augment's ignored templates | 0 | 0 | 0 | 0 |
| `.agent-settings.yml`, any depth | 0 | 0 | 0 | 0 | 0 | 0 |
| `.worktreeinclude`, any depth | 0 | 0 | 0 | 0 | 0 | 0 |
| MCP configs (`.mcp.json`, `mcp.json`, MCP in a tool folder's settings) | 0 | 1, `.vscode/mcp.json` | 0 | 0 | 0 | 0 |
| Root `agents/`: files tracked / ignored / untracked | 152 / 11 494 / 0 | 608 / 436 / 0 | 0 / 573 / 0 | 0 / 0 / 157 | 7 / 0 / 0 | 61 / 72 / 4 |
| Entries in `<member>/.worktrees/` | 0 | 0 | 0 | 0 | 0 | 0 |
| Linked worktrees, the owner's sibling checkouts (not walked) | 75 | 37 | 16 | 2 | 3 | 0 |

**No member carries a `CLAUDE.md`** at any depth, and none has a `CLAUDE.local.md`. The readers
are the providers that read each file by name. 0.2 measured three of them. The linked worktrees
are the owner's hand-made sibling layout (T6). Each holds its branch's copy of the member's
material, so their contents are the member's material at another commit, not further paths. They
were counted and not walked.

### What this means for Phase 3's move list (3.1)

The members' own agent material is 18 folders: 6 roots and 12 api module folders. The groups
below do not overlap.

| Group | Folders | Note |
|---|---|---|
| Moves as Git holds them | 11: ui's root and 10 api module folders | every file tracked; none ignored or untracked |
| Moves after a step of its own | 5 roots: api and web (tracked, with 11 494 and 436 ignored files inside), image (72 ignored, 4 untracked), javascript (ignored), gps (untracked, not ignored) | Git holds none or only part of these, so their way back is a copy, not a revert |
| Created again, not moved | 1: the empty api module folder | nothing to carry |
| Decided by the owner | 1: the api module folder holding only `scripts/` | agent material, but a person may run those scripts by path |
| Never moved | 13 `.tmp/` copy trees, the Claude worktree copy, image's 9 `.workdir/` copies, the 2 Augment folders, the 2 code folders in javascript | not the members' own material; the `.tmp/` trees are deletion candidates the owner confirms |

One risk stands today, independent of Phase 3: gps's root `agents/` is untracked and not
ignored, so a `git clean` loses it, and a `git add -A` puts 157 files into the repository.

The classifier tells material from code by content, never by the folder's name. A folder counts
as agent material if a contract folder (`roadmaps`, `tmp`, `runtime`, `scripts`, …) sits at its
top, or if it holds more Markdown than code. T6 predicted the javascript code folders and the
`.tmp/` copies, and both read as predicted.

## 0.2 What a provider reads below an environment repository

Synthetic fixtures under the home folder. Each is an environment repository with its own
`.git`, an `agent-environment.yml` with a `project` section, and its member ignored. Inside it
sits a member with its own `.git`. Each instruction file carries a unique marker line. Each
provider was started non-interactively in the member, with tools off, and asked to quote every
marker line in its context and the file it came from.

| Fixture | Claude Code 2.1.332 | Codex 0.172.0 | Antigravity 1.5.29 |
|---|---|---|---|
| `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` in both, two runs each | both `CLAUDE.md`: its parent walk passes the member's `.git` | the member's `AGENTS.md` only | the member's `AGENTS.md` and `GEMINI.md` only |
| `AGENTS.md` only, in both | **nothing**: Claude Code does not read `AGENTS.md` | not run (row 1 shows the walk stops at the member) | not run |
| `.claude/CLAUDE.md` and `AGENTS.md` in the member only | the member's `.claude/CLAUDE.md` | not run | not run |

**Limit:** this verdict covers what these three versions load at start, in these synthetic
fixtures. These are self-reports with tools off. A file a provider loads only when it opens a path on
demand cannot show up here; only what is loaded at start does. With the fixture under the
system's temporary folder (`/private/tmp/…`), Claude Code loaded no project `CLAUDE.md` at all.
That run is not counted, and the rows above come from fixtures under the home folder.

**Verdict for the roadmap:**

- **No root instruction files.** The environment repository carries no instruction files at its
  root for its members. A `CLAUDE.md` there reaches every member's Claude sessions and no Codex or
  Antigravity session, so the same instruction would hold for one provider and not the others.
  After Phase 3, sessions started at the environment repository's root may want instructions of
  their own. That is a later decision with this cost attached, and it is not made here.
- **Consumer's Claude sessions get no project instructions today.** No member has a `CLAUDE.md`,
  none of the folders above them has one either (the project folder, `~/projects`, the home
  folder), and Claude Code does not read `AGENTS.md`. The user-global file in Claude's own
  configuration still applies, and it is not the project's. WQ-2 keeps `CLAUDE.md` and `AGENTS.md` in the
  members. For consumer that means keeping `AGENTS.md`, plus a `CLAUDE.md` that imports it, if
  Claude is to read the same instructions. That is a product-repository change for the owner, not
  part of this roadmap.

## 0.3 Sibling references below an environment repository

Nexus's own detector (`NX:src/sibling-references.ts`, built) reads every tracked Composer `path`
repository, npm `file:` dependency and compose `../` path. It ran twice:

- **The owner's layout:** the members as siblings in one folder.
- **Below an environment repository:** each member cloned from its local checkout (`--local
  --no-checkout`, index from its default branch), so the originals were only read, then placed
  at `consumer-environment/<member>`.

A reference resolves when its target path exists in the target member's committed tree. Scripts
were searched separately (`git grep` for `../<repository>` and `/workspaces/<repository>`), since
the detector does not read them. So were Composer `path` repositories on every branch, with `git
grep` over every local and `origin` branch and `git log --all -S` for removed ones.

ADR-012 counted 5 build-relevant references on 2026-12-07, across 2 projects and 20
repositories. Each one, by name:

| # | From | To | Kind | Today | Below the environment repository |
|---|---|---|---|---|---|
| 1 | consumer-web | consumer-javascript | compose (a variable's default `../javascript`) | default branch | resolves, with `consumer-javascript` at the path `javascript` |
| 2 | consumer-web | consumer-ui | npm `file:../…` | default branch | resolves, **only with `consumer-ui` listed as a member**; without it the link breaks |
| 3–4 | consumer-api (and its second clone of the same remote) | a packages folder `../<packages>/…` | Composer `path`, three entries in one `composer.json` | only on a feature branch last committed 2025-09-01, not merged; removed from the default branch the same day | not applicable: the target folder exists on no checkout here, so no layout resolves it, today's included |
| 5 | consumer-image | itself, by its folder name | Codespaces start script (`../image/.workdir/…`), runs only when `CODESPACES=true` | default branch | not a committed path: `.workdir/` is the ignored folder the script fills itself, so the page's test does not apply. `../image` names the member itself when its path is `image`, which holds below the environment repository and in a task folder. In a Codespace the layout is Codespaces' own |

The detector's own counts, with members api, web, javascript and gps:

- **Owner's layout:** 2 references between repositories, both to existing folders.
- **Below the environment repository:** 1 to a member, which resolves. The npm link points
  outside the members.
- **With `consumer-ui` added:** 2 of 2 to members, both resolve.

What the clones show is the membership requirement in row 2. The rows that resolve do so because
the environment repository keeps the members as siblings under their own names, which is the
layout the owner keeps by hand today. Nothing was installed or built. The 2026-12-07 evidence
table no longer exists, so rows 3–5 are matched to the ADR's kinds by search, not by its table.
Only row 5 is the single Codespaces script the search found.

**Owner decision (2026-12-16):** the stale Composer branch is dropped. Rows 3–4 leave the count,
and 0.3's criterion reads "the 3 live build-relevant references resolve". They do: rows 1, 2 and
5, with `consumer-ui` a member and `consumer-image` at the path `image`. Should the branch come
back, its packages folder becomes a member first; until then nothing in the environment
repository refers to it.

## Where Phase 0 leaves the roadmap

- **3.1:** can be drafted from 0.1's local tables. Its owner approval is still the gate, and five
  roots that Git holds only partly or not at all need a step of their own before they move.
- **Instruction files:** none at the environment repository's root (0.2). The fact that
  consumer's Claude sessions get no project instructions today goes to the owner as a finding.
- **`consumer-ui` and `consumer-image`:** `consumer-ui` is a required member of
  `consumer-environment` (0.3 row 2), and `consumer-image` is placed at the path `image` (row 5).
- **The stale Composer branch (rows 3–4):** dropped by the owner on 2026-12-16. 3.1 does not
  place its packages folder.
