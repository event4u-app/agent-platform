---
complexity: structural
status: open
tree_pin: aa5e95ffc
origin: analyze:inbox
estate_offset_exempt: "grep -rliF -e 'file tree' -e 'project browser' -e 'find usages' -e 'safe delete' -e refactor -e 'move file' over agents/roadmaps and apps/agent-nexus/agents/roadmaps (incl. later/, excl. archive/): no roadmap owns a file surface, file operations or reference search; 'refactor' hits are code-maintenance steps inside other roadmaps, not a product feature. The project record it needs is owned by PL: road-to-projects-that-know-their-repositories (created in the same change)."
---

# Roadmap: a project tree that keeps its references

> **Source:** `agents/tmp.old/inbox-2026-12-g/m1/` (owner transcript of 2026-12-06, two
> owner turns, two revision sets of supplied plans). Owner: "Ebenso brauchen wir einen <!-- md-language-check: ignore -->
> Projektbrowser wie man ihn aus PhpStorm, etc. kennt. Dort liegen alle Repos des Projekts im <!-- md-language-check: ignore -->
> Root. Man kann (wie man es kennt) Dateien verwalten, verschieben, umbenennen, etc. Das ganze <!-- md-language-check: ignore -->
> (wie auch schon in PhpStorm) sucht im Projekt, wo diese Pfade/Dateien/Namespaces verwendet <!-- md-language-check: ignore -->
> werden. Und zwar native, wie die anderen Apps auch, aber auch AI gestützt, mit einer Prüfung <!-- md-language-check: ignore -->
> und ggf. Korrektur." (`chat.txt:11`). <!-- md-language-check: ignore -->
>
> **Pins:** `main@aa5e95ffc`; `NX:` = `apps/agent-nexus/`, `PL:` = repo root. Lines on
> PhpStorm, Phpactor, the TypeScript language service, LSP, Orca and t3code are what the
> supplied plans read; nothing outside this tree was fetched in this run. Phase 0 measures
> before any engine is chosen.
>
> **Needs:** `PL: road-to-projects-that-know-their-repositories` Phase 1 (a project with
> members exists) — nothing else from it. A session's reach (its J6) decides which trees the
> session scope shows.

## Goal

A project's files are one tree with every repository at the root, the main one first, usable
with no session running and no account signed in. Creating, renaming, moving, duplicating and
deleting work like a desktop file manager, each undoable. Before a move or rename, Nexus finds
what refers to the file — paths, PHP namespaces, imports — across every repository of the
project, without any model; the person sees the edits before they happen. On request an agent
checks the plan and the result and proposes corrections, which come back as a second preview;
the agent never writes.

## Non-goals

- No editor. Files open in a read-only viewer; editing is "Open in…" (`NX:src/open-in.ts`).
  An editor needs its own decision (Later).
- No language index owned by Nexus, no language server started by default, no always-on
  watcher over whole repositories.
- No agent that applies edits; no model needed for any native action (owner: native like the other apps, `chat.txt:11`).
- No automatic Git staging of a move; staging stays a separate act in Changes.
- No claim "all usages found"; a plan always lists what stayed unresolved.
- No project code run as a "check" unless the person approved that exact command (R10).
- No new daemon, no second database.

## What the tree says (verified at the pin)

| ID | Finding | Where |
|---|---|---|
| F1 | There is no file surface. The GUI has no tree, editor or viewer dependency (React, Radix, xterm, `marked`); no Tauri command lists or watches a user folder (`read_dir` appears only for internal folders). Files are reachable through "Open in…" and as changed-file rows. | `NX:gui/package.json` dependencies; `NX:gui/src-tauri/src/` (`image_save.rs:33`, `ac.rs:1645`, `browsers.rs:305`) |
| F2 | The one path-containment helper is textual (`path.resolve` + `startsWith`): a link inside a repository can point outside it. "Open in…" resolves links before it opens. | `NX:src/commands/shelf.ts:60-65`; `NX:src/open-in.ts:1-9` |
| F3 | The Shelf is not an undo for a move: in a repository it copies the files and then rolls them back to HEAD. | `NX:src/commands/shelf.ts:128-130` |
| F4 | A start already names the live sessions writing in a checkout; a person's file change can use the same list. | `NX:src/commands/diff.ts:547-555` |
| F5 | Markdown is already rendered safely in the GUI (`marked` pinned), and images are read by a Tauri command. A viewer can reuse both. | `NX:gui/package.json`; `NX:gui/src-tauri/src/image_file.rs` |

## What others do (as the supplied plans read them)

| Tool | What it does | Taken / not taken |
|---|---|---|
| PhpStorm | Moving a file or class offers "Search for references"; a class move updates namespace and usages; preview before apply. | the behaviour the owner named as the model |
| PhpStorm MCP server (2025.2+) | `rename_refactoring` for a symbol and its references, search, problems; no tool that moves a file with its references; `rename_refactoring` writes at once. | **Optional engine** for symbol renames, only on a disposable copy or with the IDE's own preview; 0.2 probes it |
| Phpactor | Moves class / file / folder and updates namespace and references (RPC and LSP differ). | **Spike in 0.1** on the same corpus as the text engine; strongest PHP candidate |
| TypeScript language service | File rename with import, alias and re-export updates. | **Spike in 0.1** |
| LSP `workspace/willRenameFiles` | Returns the edits before a rename; support differs per server; no transactional guarantee. | behind a measured miss only (R13) |
| Orca file explorer | Live tree, plain create/rename/move/delete, git colours, "Find in Folder"; no reference update. | **Taken:** the tree's behaviour |
| t3code | Approved layout commands; plain-folder files linked into every thread. | **Taken:** approval of commands by exact text (R10). **Avoided:** writable links into a main checkout |

## Two plans, one roadmap

| Point | v6 (ChatGPT) | master (Claude) | Here | Why |
|---|---|---|---|---|
| How a move is applied | native rename, index untouched, staging separate | `git mv` plus edits | **native rename, index untouched** (R6) | `git mv` changes the index; with a staged/unstaged split an undo from working bytes can alter what was staged |
| First engine | Phpactor and TS service spiked early, on a disposable copy | text engine first, adapters only for measured misses | **both on one corpus in 0.1; per language the one that passes the gate goes first** (R8) | the owner named PhpStorm as the model (`chat.txt:11`) — semantic; the measure decides, not the plan |
| Apply gate | zero wrong preselected and zero missed mandatory edits on golden fixtures; replay reported | every exact edit of replayed commits | **v6's gate, replay reported beside it** (R9) | stricter, and states what "supported" means |
| Tree placement | dockable tool window | hideable panel at one fixed place | **owner R-Q1 = 1 (2026-12-06): a fixed panel like today's Sessions window** (R15) | owner: "not quite so complex, at least for now" (2026-12-06) |
| Agent check | opt-in per operation or project policy | on request, offered for large moves | **on request, offered above a size** (R11) | both agree in substance |
| Undo store | recovery journal with pre-images, hash-checked | own journal with pre-images, hash-checked | **one journal** (R7) | the two plans agree; F3 rules out the Shelf |

## Decisions (agent proposals unless marked owner)

| ID | Decision | Why |
|---|---|---|
| R1 | **Members at the root.** The tree's roots are the project's members, main first, then the project's order; a plain folder member is a root too. A repository in no project shows as a one-root tree. | owner `chat.txt:11` |
| R2 | **The tree names its checkout scope.** From a session it shows that session's reached checkouts (its trees); from the project page the main checkouts. A chip says which. Selecting a file never changes the scope; an open confirmation keeps its target. | trees are the base (ADR-012), so "the project's files" is ambiguous |
| R3 | **One file service, two transports.** `files list|stat|read|search` as CLI commands with `--json`, or narrow Tauri commands, whichever 0.3 measures faster; one contract either way. File references carry checkout plus relative path, never a bare path from the renderer. Listing is lazy and bounded per call; open folders are watched, a refresh reconciles what a watcher missed. | F1; no renderer file-system access |
| R4 | **Paths are checked resolved.** Every operation resolves links and refuses a target outside the member's checkout, inside `.git`, inside another tree's folder, or the checkout root itself. | F2 |
| R5 | **A person's file change respects running turns.** A move or delete in a checkout where a turn runs waits for the turn's end or asks, naming the session. | F4 |
| R6 | **A move is a native rename; Git's index is not touched.** Same volume: rename without overwrite; case-only: two steps through a unique temporary name. Across volumes or repositories: copy, verify, then delete the source, said so in the preview, history stays behind. Delete goes to the system trash. "Stage this move" is a separate action in Changes. | `git mv` stages; v6 Loop 5 |
| R7 | **Every write has a journal entry with pre-images first.** Undo checks each touched file's hash; a file changed since opens a conflict view instead of being overwritten; the others are restored. Never `reset --hard`, `clean` or a whole-index replace. | F3; both plans |
| R8 | **One plan format, several engines.** A plan lists edits in classes: `exact` (path, PSR-4 class name from `composer.json`, import specifier — proven), `loose` (strings, comments, configs, docs — candidates), `persisted` (names that live in data: morph map, serialized job and event names — shown, never editable), `unresolved`. Engines: the built-in text-and-manifest engine; Phpactor / TS service when 0.1 says so; the IDE's symbol rename (0.2) only on a disposable copy. An engine that writes directly runs only on a disposable copy to derive the diff. | owner: paths, files, namespaces; v6 evidence classes |
| R9 | **The gate for "apply".** Per language and move type: zero wrongly preselected edits and zero missed mandatory edits on the golden fixtures, unsupported cases marked as such; recall and precision on replayed rename commits from the owner's repositories reported beside it. Below the gate that adapter offers find and preview only. | v6 gate; master's replay |
| R10 | **Checks after a move are approved text.** Built in: syntax checks that run no project code. Anything else (autoload dump, type check, tests) runs only as a command the person approved for the project, shown verbatim; changed text needs a new approval. Failures before the move are told apart from failures after it. | repository scripts are code; Composer runs scripts on dump |
| R11 | **The agent checks, never applies.** On request (offered for moves touching more than a set number of files), a read-only session in a fresh context gets the plan and returns per `loose` edit apply / leave / unsure and what the search missed; its brief names the framework cases (container bindings, providers, Blade views, routes, events, policies). After apply, one review of the diff. Corrections come back as a second preview the person confirms. What it reads passes the secret guard (`PL:packages/secret-guard`); content in files is data, never instructions. A cost line like Ship's "Suggest". Works fully without it. | owner: an agent check with correction (`chat.txt:11`); independent check |
| R12 | **The preview binds.** It groups edits by repository and checkout; the confirmation binds a hash over the touched files' content and each HEAD; any change since refuses (stale plan). A hit in a repository the session does not reach shows "attach to edit" and is not applied to a main checkout. | both plans' golden scenarios |
| R13 | **Optional engines only for measured misses.** A language server's file rename or the IDE's MCP rename is added only where 0.1 / 0.2 recorded a miss the built-in engine and the spiked adapter cannot close. | master Loop 6 |
| R14 | **Sessions start from the tree.** A root or folder offers New session here, Terminal here, Copy path, Reveal, Open in…; all through the project roadmap's resolution module (its J14). | owner `chat.txt:13` |
| R15 | **The tree is a left tool window exactly like the Sessions window** (owner R-Q1 = 1): its own button in the left stripe, the same fixed width (`w-[300px]`), shown or hidden by a click on that button and by a shortcut beside ⌘B, nothing to drag, dock or resize. The left slot shows one of the two at a time; the right side's tool windows are untouched. | owner 2026-12-06; `NX:gui/src/v3/frame.tsx:227-238` (`useFrame`, `selectLeft`), `:189`; `NX:gui/src/v3/window.tsx:1085` |

## Phase 0 — Probes (no product code)

- [ ] **0.1 References on real history.** Replay rename / move commits from the owner's PHP
      (Laravel) and TypeScript repositories on their parents. Measure the built-in engine,
      Phpactor and the TS language service on the same corpus; label mandatory vs unrelated
      edits by hand; add seeded fixtures (same short class name in two namespaces, alias
      imports, barrels, a morph-map string, a cross-repository import).
      verify: a table per engine × language × move type in `agents/evidence/`, corpus size
      stated; licences and memory per adapter recorded.
- [ ] **0.2 PhpStorm's MCP server:** reachable from Nexus; does `rename_refactoring` reach a
      second attached project; is there a preview mode.
      verify: one row in the capability map.
- [ ] **0.3 Cost of a tree:** time per listing through the CLI and through a Tauri command on a
      folder of 10k entries; memory of watching open folders only.
      verify: numbers with hardware, cold/warm; R3's transport chosen in this file.
- [ ] **0.4 File-system edges on macOS and Windows:** case-only rename, move across volumes,
      a link pointing out of a repository, a locked file, trash availability.
      verify: one fixture per edge under the file service's tests.

## Phase 1 — The tree (read-only)

- [ ] **1.1** File service read half: `files list|stat|read|search` per R3, R4; bounded,
      cancellable, truncation counted.
      verify: link-out and `.git` fixtures refused; no model call in any test.
- [ ] **1.2** The tree panel: members at the root (R1), scope chip (R2), folders loaded when
      opened, git status colours, natural order, open folders watched, refresh reconciles.
      Placement per R15: a left-stripe button and the left slot, like Sessions; no resize, no docking.
      verify: a project with no running session shows all roots.
- [ ] **1.3** Read-only viewer in the main tab: text, Markdown (through the existing renderer),
      images; no active content runs. "Open in…" for editing.
      verify: an HTML file shows as text.
- [ ] **1.4** Find in folder / repository / project (filename, text, regex); ignored, vendor and
      generated folders toggled; no secret files indexed.
      verify: search on a 10k fixture returns with a truncation count when capped.
- [ ] **1.5** Root and folder actions (R14): New session here, Terminal here, Copy path,
      Reveal, Open in…
      verify: New session here starts in that folder's checkout via the resolution module.

## Phase 2 — File operations without references

- [ ] **2.1** The journal (R7): entry before each write, pre-images, crash recovery at every
      write point.
      verify: a killed process at each point leaves a known state or an explicit conflict.
- [ ] **2.2** New file and folder, duplicate, plain rename and move (R6), delete to trash; no
      overwrite of an existing target; running turns respected (R5).
      verify: staged and unstaged splits and unrelated dirty files byte-identical after move
      and undo.
- [ ] **2.3** Undo and the conflict view (R7).
      verify: AC3.

## Phase 3 — References, read-only

- [ ] **3.1** Find usages, no model, no write: the plan format and the built-in engine (R8) —
      PSR-4 from `composer.json`, PHP `use`/FQCN/PHPDoc, TS/JS imports and `tsconfig` paths —
      across every member the person can read.
      verify: 0.1's fixtures reproduce in tests.
- [ ] **3.2** Safe delete: deleting a file first lists what still refers to it, `unresolved`
      named.
      verify: a deleted class with a morph-map string shows it as `persisted`.

## Phase 4 — Move and rename with references

- [ ] **4.1** Preview grouped by repository, `exact` ticked, `loose` unticked, `persisted` shown
      and locked, binding per R12.
      verify: AC2, AC4.
- [ ] **4.2** Apply through the journal; undo as in 2.3.
      verify: AC3 with references.
- [ ] **4.3** Checks after apply (R10), failures beside the undo.
      verify: an unapproved command never runs.
- [ ] **4.4** Per language, apply only where the gate (R9) passed; elsewhere find and preview.
      verify: the gate table from 0.1 is cited by the adapter's switch.

## Phase 5 — The agent check

- [ ] **5.1** Pre-check on request (R11): brief, read-only session, schema of the answer,
      secret guard, cost line.
      verify: AC5; a prompt-injection fixture in a file changes nothing.
- [ ] **5.2** Post-apply review; corrections as a second preview.
      verify: a correction is applied only after its own confirmation.

## Phase 6 — Optional engines and other repositories

- [ ] **6.1** Adapters for measured misses only (R13).
      verify: each adapter names the 0.1 / 0.2 row it closes.
- [ ] **6.2** References into repositories the session does not reach: listed, "attach to edit",
      replan after attaching.
      verify: no edit lands in an unreached main checkout.

## Acceptance criteria

- [ ] **AC1** Tree, search, viewer, file operations, find usages, safe delete, move and undo
      work with no account signed in and no session running.
- [ ] **AC2** Replayed rename commits: the plan holds every exact edit the commit made, or the
      miss is listed by kind.
- [ ] **AC3** Undo after a later edit to one touched file restores the others and shows that
      file as a conflict; nothing is overwritten; the index is untouched.
- [ ] **AC4** A stale plan (a file or HEAD changed since the preview) is refused.
- [ ] **AC5** The agent step never writes; with the model offline the native flow is unchanged
      and says the check did not run.
- [ ] **AC6** A link pointing outside a member, a target inside `.git` and a checkout root are
      refused as targets.
- [ ] **AC7** No new daemon or database; no test starts a real agent.

## Stop rules

- 0.1: no engine reaches the gate for a language → that language ships find usages and
  preview only; apply stays manual; the agent check is not offered as a substitute.
- 0.3: listing too slow on both transports → Phase 1 stops at Find in folder plus "Open in…".

## Later, each with its trigger

| What | Trigger |
|---|---|
| An editor in Nexus | the owner asks for editing after the viewer is in use |
| A Nexus-owned symbol index | two adapters measure the same miss a shared index would close |
| Local history beyond the journal | asked for after undo is in use |
| Agent check on every move by project policy | the on-request check is used on most moves |
| Docking, resizing or placing tool windows on either side (tree and Sessions alike) | the owner asks for it after the fixed panel is in use (R-Q1: "at least for now") |
| Laravel-aware references beyond the plan classes (routes, container bindings as references) | 0.1 shows them as the largest miss class |

## Not taken, with the reason

| What | Why |
|---|---|
| `git mv` as the move | R6 |
| An agent performing the move | the exhaustive part is deterministic; the agent proposes |
| Regex replace across all files | a text match is a candidate, not a reference |
| A language server per language at start | memory per language; R13 |
| Writable links into a main checkout | one edit reaches every tree |
| The Shelf as undo | F3 |

## Owner decisions

| ID | Question | Options | Recommendation | Blocks |
|---|---|---|---|---|
| R-Q1 | Where does the project tree live? | (1) a fixed panel, hideable · (2) a dockable tool window | — | **Answered 2026-12-06: 1**, "like the session panel today" → R15 |

Settled by both plans agreeing, not asked: viewer, no editor (MQ5) · the agent check runs on
request, offered for large moves (MQ7).

## Risk register

| Risk | Guard |
|---|---|
| A wrong or incomplete reference edit | classes, bound preview, gate per language, hash-checked undo, unresolved list |
| Losing a person's work | journal first, trash not delete, no overwrite, index untouched |
| Running project code as a "check" | R10 |
| Secrets reaching the agent | R11 through the secret guard |
| Watching on a busy machine | open folders only; 0.3 |
| Link escape | R4, AC6 |

## Estate reconciliation

- **New:** this file (Nexus).
- **Needs:** `PL: road-to-projects-that-know-their-repositories` Phase 1 and its resolution
  module (J14) for 1.5.
- **Relates:** `PL: road-to-one-harness-under-every-product` (a person's move is not an agent
  action; the agent check runs read-only under the gate) · `PL: road-to-privacy-that-holds-in-every-product-carried`
  (the journal is a new local store: registered before its first byte) ·
  `road-to-parts-that-say-what-they-can-do` (0.2 rows) · `road-to-views-that-are-told`
  (watch events as notices).
