# 21 — A project tree that keeps its references

> Roadmap: [`NX: road-to-a-project-tree-that-keeps-its-references`](../../apps/agent-nexus/agents/roadmaps/road-to-a-project-tree-that-keeps-its-references.md)
> (new, Nexus) · needs [20](20-projects-that-know-their-repositories.md) Phase 1 · harness
> (agent check runs read-only under the gate) · privacy (the journal is a new local store).
> Round `inbox-2026-12-g`, member `m1`. Verified at `main@aa5e95ffc`.

![Project tree and reference pipeline](assets/project-tree-pipeline.svg)

## 1. What the owner wants

> "Ebenso brauchen wir einen Projektbrowser wie man ihn aus PhpStorm, etc. kennt. Dort liegen <!-- md-language-check: ignore -->
> alle Repos des Projekts im Root. Man kann (wie man es kennt) Dateien verwalten, verschieben, <!-- md-language-check: ignore -->
> umbenennen, etc. Das ganze (wie auch schon in PhpStorm) sucht im Projekt, wo diese <!-- md-language-check: ignore -->
> Pfade/Dateien/Namespaces verwendet werden. Und zwar native, wie die anderen Apps auch, aber <!-- md-language-check: ignore -->
> auch AI gestützt, mit einer Prüfung und ggf. Korrektur." <!-- md-language-check: ignore -->

| Want | Where it lands |
|---|---|
| a project browser like PhpStorm's | the tree panel, R1–R3 — Phase 1; a fixed left panel like Sessions (owner R-Q1 = 1, R15) |
| every repository at the root | R1 |
| manage files: create, move, rename, … | R6, R7 — Phase 2 |
| find where paths, files, namespaces are used | R8 — Phase 3 (read-only first) |
| native | no model, no account for any of it (AC1) |
| AI-supported, with a check and correction | R11 — Phase 5; corrections are a second preview |

## 2. Today

There is no file surface at all: no tree, no viewer, no listing command for a user folder
(`NX:gui/package.json`, `NX:gui/src-tauri/src/`). Files are reachable through "Open in…" and
as changed-file rows. The only containment helper is textual (`NX:src/commands/shelf.ts:60-65`),
and the Shelf rolls files back to HEAD, so it is not an undo for a move (`shelf.ts:128-130`).

## 3. The surface

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ galawork ▾   Sessions  All  Worktrees  Runs                 Needs you (2)   │
├──────────────────────┬───────────────────────────────────────────────────────┤
│ PROJECT  [session ▾] │  app/Services/Billing/InvoiceMailer.php  (read-only) │
│ ▾ ★ galawork-api     │  ───────────────────────────────────────────────────  │
│   worktree-gw-4821 ✎ │   1  <?php                                            │
│   ▸ app              │   2  namespace App\Services\Billing;                  │
│   ▸ config           │   …                                                   │
│ ▾   galawork-web     │                                                       │
│   main  (not reached)│  [Open in PhpStorm]  [Find usages]  [Move…]          │
│   ▸ resources        │                                                       │
│ ▸   javascript       │                                                       │
│ ▸   infrastructure   │                                                       │
└──────────────────────┴───────────────────────────────────────────────────────┘
  ★ main repository · ✎ reached by this session (writable) · scope chip: session / project
```

The scope chip says whose checkouts are shown: from a session its reached trees, from the
project page the main checkouts. Selecting a file never changes the scope.

## 4. A move, end to end

```mermaid
flowchart TD
  A[Move… / Rename…] --> B{kind}
  B -- plain --> PLAIN[native rename<br/>no reference search]
  B -- with references --> S[find usages<br/>all project members the person can read]
  S --> C[plan in classes]
  C --> P[preview per repository<br/>exact ✓ · loose ☐ · persisted (locked) · unresolved listed]
  P --> Q{agent check?<br/>on request}
  Q -- yes --> AG[read-only session, fresh context<br/>apply / leave / unsure per loose edit<br/>+ what the search missed]
  AG --> P2[second preview with corrections]
  Q -- no --> OK
  P2 --> OK[confirm: binds content hashes + HEADs]
  OK --> J[journal: pre-images first]
  J --> APPLY[native rename + edits<br/>index untouched]
  PLAIN --> J
  APPLY --> V[approved checks only<br/>syntax built in; tests if approved]
  V --> REV{agent review?}
  REV -- yes --> P2B[corrections as a new preview]
  REV -- no --> DONE[done · Undo available]
```

| Class | Example | In the preview |
|---|---|---|
| `exact` | old path; PSR-4 class name from `composer.json`; an import specifier | ticked |
| `loose` | the name in a string, comment, config or doc | unticked, offered |
| `persisted` | morph map, serialized job / event name — lives in data | shown, locked, flagged for a migration |
| `unresolved` | a dynamic reference no engine can prove | listed; never "all usages found" |

## 5. Undo without loss

```mermaid
stateDiagram-v2
  [*] --> Prepared: plan bound
  Prepared --> Applying: journal written (pre-images)
  Applying --> Applied
  Applying --> NeedsRecovery: process killed
  NeedsRecovery --> Applied: state checked file by file
  NeedsRecovery --> Prepared: nothing written yet
  Applied --> Undone: every hash matches
  Applied --> Conflict: a file changed since
  Conflict --> Undone: others restored, changed file kept and shown
  Undone --> [*]
```

Never `git reset --hard`, `clean` or a whole-index replace; staged and unstaged splits stay
byte-identical; delete goes to the system trash.

## 6. Engines — measured, not assumed

```mermaid
flowchart LR
  CORPUS[owner's rename commits<br/>replayed on their parents<br/>+ seeded fixtures] --> T[built-in<br/>text + manifest]
  CORPUS --> PA[Phpactor<br/>on a disposable copy]
  CORPUS --> TS[TypeScript<br/>language service]
  CORPUS --> IDE[PhpStorm MCP<br/>symbol rename, copy only]
  T & PA & TS & IDE --> GATE{gate per language:<br/>0 wrong preselected<br/>0 missed mandatory}
  GATE -- passes --> APPLY[apply enabled]
  GATE -- fails --> FIND[find + preview only]
```

## 7. Phases

| Phase | Delivers | Needs |
|---|---|---|
| 0 | replay corpus × engines; PhpStorm MCP; listing cost; file-system edges on macOS + Windows | — |
| 1 | the tree (read-only), viewer, find in folder, start a session / terminal here | 20 Phase 1 |
| 2 | create, duplicate, rename, move, trash — journal and undo | 1 |
| 3 | find usages, safe delete (no write) | 1 |
| 4 | move / rename with references, approved checks | 2, 3, gate from 0 |
| 5 | agent pre-check and post-review | 4 |
| 6 | optional engines for measured misses; references into unreached repositories | 4 |

## 8. Answered by the owner

**R-Q1 — where does the tree live?** Answered 2026-12-06: **1** — a fixed panel, the way the
Sessions window is today: its own button in the left stripe, the same width, shown and hidden by
that button and a shortcut, one of the two in the left slot at a time. No docking, no resizing
for now; docking is a Later row with its trigger.
