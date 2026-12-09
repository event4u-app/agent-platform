# 17 — Worktrees and ship: a tree of its own, one step to ship

> Roadmap: [`road-to-a-tree-of-its-own-and-one-step-to-ship`](../roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md)
> (new, platform root) · AC half: `AC: road-to-a-worktree-that-boots-ready` Phase 6 (in the
> agent-config repository until writer freeze 6.2) · harness 4.8/4.9 · swarm 2.6 · doors 3.6
> row. Round `inbox-2026-12-e`, member `m1`, owner turn 2. Verified at `main@f88c7479c`.

![Worktree lifecycle](assets/worktree-lifecycle.svg)

## 1. What the owner wants

> "T3 optimiert Git workflows, workingtrees, etc. 1 Button für comitten, pushen, etc." <!-- md-language-check: ignore -->
> "Platform und das neue AC sollten Workingtrees als eine Basis nutzen. Es soll native <!-- md-language-check: ignore -->
> werden und wir müssen den Umgang damit erleichtern und optimieren." <!-- md-language-check: ignore -->

Three wants, one constraint:

| Want | Where it lands |
|---|---|
| one button for commit, push, PR | W7 + W8, Phase 3 |
| worktrees as the base for the platform and agent-config | W1–W6, Phases 1–2; AC reach is owner question **OT1** |
| easier, optimised handling | one shape, names from the task, one list, told once, one removal rule |
| *constraint:* "native" | git and the provider's own worktree mechanism; no new git engine (non-goal, AC7) |

## 2. What the tree has today — and what is not joined

The parts exist; they do not fit together.

| Today | Evidence | Gap |
|---|---|---|
| Nexus makes trees **beside** the repo: `<repo>.worktrees/<tool>-<time>`, branch `agent-switch/…` | `NX:src/start-choice.ts:37-52` | AC's cleanup calls that "non-standard location" and never removes it |
| AC's skill makes `.worktrees/<branch>`; Claude Code makes `.claude/worktrees/<name>` | `AC:…/using-git-worktrees/SKILL.md:99`; `CC:` | three shapes |
| A tree is a checkbox; a chat cannot have one | `NX:gui/src/v3/dialogs.tsx:287`; allow-list `:226-227` | the default is "no" |
| Nothing copies `.worktreeinclude` | no hit anywhere | a fresh tree has no `.env` and does not run |
| Commit = staged + typed message; push only inside `pr create` | `NX:src/commands/diff.ts:537`; `pr-create.ts` | two previews, several acts |
| The PR confirmation is bound to branch, head, remote, ref, push URL, repo | `pr-create.ts:42-60` | already **stronger** than the reference app — kept |
| AC removes a merged tree only on proof (ADR-295) | `AC:…/worktree_cleanup_check.ts` | a copied `.env` makes every tree unremovable (`worktree_ignored.ts:47`) |
| ADR-229: the agent never makes a tree unasked | `AC:docs/decisions/ADR-229…:41-42` | the owner's directive is its own review trigger |

## 3. The target flow

```mermaid
flowchart LR
  S[Session start<br/>app · door · swarm · AC] --> D{repo default<br/>'own tree'?}
  D -- off / typed claude --> HERE[works in the checkout<br/>as today]
  D -- on --> P{continues another<br/>session?}
  P -- yes --> SAME[opens the parent's tree<br/>W6]
  P -- no --> L{live writer<br/>in that tree?}
  L -- yes --> ATT[offer attach<br/>doors 2.4]
  L -- no --> MK[make repo/.worktrees/name<br/>Nexus, git worktree add · ADR-012 d1/d2]
  MK --> INC[copy .worktreeinclude<br/>host only · W10]
  INC --> BOOT[boots-ready recipe<br/>AC owns birth]
  BOOT --> WORK[agent works]
  SAME --> WORK
  WORK --> SHIP[Ship… one preview, one confirm<br/>commit → push → PR · W7]
  SHIP --> HARN[harness 2.7 / D4<br/>push check]
  HARN --> PR[PR open]
  PR --> MERGE[merged on trunk]
  MERGE --> RM[told once: 'N trees can go'<br/>AC proven set or one confirm · W9]
```

### Ship as a state machine

```mermaid
stateDiagram-v2
  [*] --> Changes
  Changes --> Committed: commit (preview bound)
  Committed --> Pushed: push
  Pushed --> PROpen: gh pr create
  PROpen --> Merged: review + CI (outside Nexus)
  Committed --> Unknown: push answer lost
  Pushed --> Unknown: gh answer lost
  Unknown --> Pushed: remote ref = expected
  Unknown --> PROpen: PR for head exists
  Unknown --> Committed: ref unchanged → resume from push
  Merged --> [*]
```

The button's label follows the state: changes → **Commit, push, PR**; committed → **Push and
PR**; pushed → **Open PR**; PR open → **View PR**. A lost answer is looked up, never repeated (W8).

## 4. Decisions taken (agent, reversible)

| ID | Decision | Revisit if |
|---|---|---|
| W1 | one folder `<repo>/.worktrees/<name>`, branch `worktree-<name>` — *amended by the council in ADR-012 decision 1* (was `.claude/worktrees`; corrected here 2026-12-06, round `-g`) | a probe shows `claude --worktree` keeps Nexus's session id, settings and hooks and never removes a tree it did not make |
| W4 | start from `fresh` (remote default branch) by default | the owner prefers `here` |
| W5 | name from the task title, no model call | — |
| W6 | one task, one tree: continuations keep it | a parallel variant is asked for explicitly (swarm) |
| W9 | one removal rule (ADR-295); without AC one tree per confirm, no force, no branch | — |
| W12 | over MCP `ship` is a plan only | doors OQ-S5 changes the tiers |
| W13 | a `claude` typed into a terminal is not moved | — |

## 5. Owner questions (answered)

1. **OT1 — how far "worktrees as the base" reaches into agent-config.** (1) start decides only,
   ADR-229 amended narrowly · (2) the repository default also applies to AC implementation
   commands, one task one tree · (3) `worktrees.mode` returns with `on`. **Answered 2026-12-05: 2.**
2. **OT2 — where the ship message comes from.** (1) typed, prefilled from the title · (2) the
   session's agent proposes (a turn on that account) · (3) 1 with a "suggest" control.
   **Answered 2026-12-05: 3.**

## 6. What was not taken

A task/workspace/operation data model and a "workspace-core" executor · a logical thread above
provider sessions · hidden checkpoint refs · a tree folder outside the repository · setup scripts
the repository declares · model-written branch names · a resource allocator and secret broker
(AC's recipe and the harness own those) · Worktrunk interop (deferred).
