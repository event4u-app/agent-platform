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
| R3 | **One file service, two transports.** `files list|stat|read|search` as CLI commands with `--json`, or narrow Tauri commands, whichever 0.3 measures faster; one contract either way. **Chosen in 0.3: the CLI** (contract `NX:docs/contracts/files.md`). File references carry checkout plus relative path, never a bare path from the renderer. Listing is lazy and bounded per call; open folders are watched, a refresh reconciles what a watcher missed. | F1; no renderer file-system access |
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
      blocked: the replay needs the owner's own PHP (Laravel) and TypeScript repositories and their rename
      commits, and Phpactor / the TS service run on them — the owner's machine. The seeded half is built:
      `NX:tests/fixtures/refs/` (3.1).
      TypeScript half measured (2026-12-09), not ticked — the PHP half and Phpactor stay blocked as above:
      `NX:agents/evidence/refs-replay-ts-2026-12-09/RESULTS.md` (local; hand labels in `gt/labels.json`, raw
      outputs and harness beside it). Corpus: six single-file rename/move commits picked from this repository's
      own TypeScript history by a `git log -M --diff-filter=R` filter (not an exhaustive search) (agent-config's `src/scripts/**`; three of them fix their importers in the next
      commit, counted together), 2 moves to another folder and 4 renames in a folder; n = 6, one repository,
      no barrels, aliases or folder moves. 27 mandatory edits: the built-in engine and the TS language service
      (typescript 5.9.3, Apache-2.0) both find all 16 import specifiers with no wrong edit; the TS service misses
      all 11 non-import path strings (shell, CI, manifest, registry keys, a test fixture path); the built-in
      engine shows 8 of them only as `loose` and misses 3 (a gate `id:` the path is built from, a path joined
      from segments, and one past the 4096-character line cut — that one is now named as `file-skipped`,
      `NX:tests/files-refs.test.ts` "a mention past the 4096-character cut…"). The moved file's own relative
      imports (a move into a subfolder): TS service 3/3, built-in `files usages` 0/3 (out of its scope by the
      contract; the move preview of 4.1 has to carry them as its own edits). Memory: built-in 216–376 MiB, 1.2–2.6 s; TS service 1.3–2.8 GiB, 6–26 s, and over the
      4,593-file test project it did not finish in 570 s (a bare host, no tsserver caches).
- [ ] **0.2 PhpStorm's MCP server:** reachable from Nexus; does `rename_refactoring` reach a
      second attached project; is there a preview mode.
      verify: one row in the capability map.
      blocked: needs PhpStorm 2025.2+ running with its MCP server on the owner's machine.
- [x] **0.3 Cost of a tree:** time per listing through the CLI and through a Tauri command on a
      folder of 10k entries; memory of watching open folders only.
      verify: numbers with hardware, cold/warm; R3's transport chosen in this file.
      done: `NX:agents/evidence/tree-phase0.md` (local; Apple M5 Max, macOS 26.6.2, APFS, Node 26.7). 10k entries
      through the CLI: 115 ms first, 113–119 ms warm (Node's start ~37 ms of it); default limit 2,000: 71 ms;
      with `--git` 178–185 ms. A Tauri command end to end was not measured (it needs a Rust command); a Rust
      `read_dir` micro-benchmark, its in-process floor, lists the same folder in 18–22 ms. `fs.watch` on 100
      open folders: ~210–260 KiB RSS. R3 chooses the CLI: well under the stop rule on both, one implementation of
      R4's checks beside the write half and journal, no new Tauri surface; revisit-if a folder opens above
      200 ms on the slowest platform.
- [x] **0.4 File-system edges on macOS and Windows:** case-only rename, move across volumes,
      a link pointing out of a repository, a locked file, trash availability.
      verify: one fixture per edge under the file service's tests.
      done: `NX:tests/files-edges.test.ts` (9: case-only rename on this volume; across real volumes — passed
      here on a RAM disk with `NEXUS_SECOND_VOLUME`, skips without one, simulated in `files-ops`; a link into a
      sibling repository refused; a locked file — real on Windows (skipped here), simulated `EBUSY` rolled back,
      a read-only folder; trash availability answered, freedesktop `.trashinfo`, two equal names). Table in
      `NX:agents/evidence/tree-phase0.md`.

## Phase 1 — The tree (read-only)

- [x] **1.1** File service read half: `files list|stat|read|search` per R3, R4; bounded,
      cancellable, truncation counted.
      verify: link-out and `.git` fixtures refused; no model call in any test.
      done: `NX:src/files/{paths,read}.ts`, `NX:src/commands/files.ts` (`files list|stat|read`, roots passed in
      with `--root`; `files <session>` still the chat's picker); contract `NX:docs/contracts/files.md` with the
      abuse cases A1–A10. `NX:tests/files-abuse.test.ts` (11, one per abuse case; A9 seen red with the
      re-resolution neutralised), `NX:tests/files-read.test.ts` (6), `NX:tests/files-cli.test.ts` (7; JSON
      shapes, refusals, and that `src/files/` imports only node, itself and the secret guard).
- [x] **1.2** The tree panel: members at the root (R1), scope chip (R2), folders loaded when
      opened, git status colours, natural order, open folders watched, refresh reconciles.
      Placement per R15: a left-stripe button and the left slot, like Sessions; no resize, no docking.
      verify: a project with no running session shows all roots.
      done: `NX:gui/src/v3/files-tree.tsx` (`FilesWindow`), `NX:gui/src/v3/adapter/files.tsx` (`FilesSlot`), the left slot
      and ⌘E in `NX:gui/src/v3/frame.tsx`, `keys.ts`, `window.tsx`. No project store exists yet, so the roots are: from a
      session, the folder it works in; else the main checkouts `worktrees --json` knows (sessions not running included)
      and the listed sessions' folders. Open folders are read again on focus, every 30 s while visible and after each
      action; refresh closes a folder that is gone. Tests: `NX:gui/src/v3/files-tree.test.tsx` "1.2 verify: no running
      session still shows the roots" (2) and "1.2 the tree" (8); `NX:gui/src/v3/files-window.test.tsx` (R15: 5, R2: 1).
      amended 2026-12-07 (projects 3.1): the roots now come from the stored project in scope (`project list --json`;
      the header's pick, else the session's `sessions --json` `project.id`): members, main first, a missing one shown,
      never listed; a folder in no project keeps the derived roots above (J2); New session here resolves through
      `project resolve --project <id> <dir>`. Tests: `NX:gui/src/v3/files-projects.test.tsx` (6).
- [x] **1.3** Read-only viewer in the main tab: text, Markdown (through the existing renderer),
      images; no active content runs. "Open in…" for editing.
      verify: an HTML file shows as text.
      done: `NX:gui/src/v3/file-view.tsx` (a `file:` page in the main tab), `FileViewSlot`; images come from `files read`
      as base64 into a `data:` image (not the Tauri `image_read` command: that takes a bare absolute path from the
      renderer, which R3 rules out, and skips R4's checks); SVG is text; Markdown through `markdown/Markdown.tsx`.
      Open in…, Reveal and Terminal here go through a new `files open` (the `open <session>` launcher plan on an R4-checked
      path; `NX:tests/files-cli.test.ts` "files open --dry-run"). Tests: `NX:gui/src/v3/file-view.test.tsx` (8; the
      HTML case seen red with the text swapped for `dangerouslySetInnerHTML`).
- [x] **1.4** Find in folder / repository / project (filename, text, regex); ignored, vendor and
      generated folders toggled; no secret files indexed.
      verify: search on a 10k fixture returns with a truncation count when capped.
      backend done: `files search` (`NX:src/files/search.ts`): name, text, regex across roots; `.gitignore` and a
      vendor/build skip list unless `--include-ignored`; credential files never scanned nor returned, credential
      lines masked; hit limit, per-file limit and deadline counted. `NX:tests/files-read.test.ts` "search on a 10k
      fixture" (10,000 files, limit 50 → `truncated` 9,950).
      done (GUI): the find form in the tree window — name, text, regex; folder, repository, project; match case;
      ignored/vendor/build folders toggle; hits open the viewer; the truncation count ("at least" when incomplete), the
      deadline and skipped credential files said. One call per root (the allowlist was not widened for repeated
      `--root`). Tests: `NX:gui/src/v3/files-tree.test.tsx` "1.4 find" (2).
- [x] **1.5** Root and folder actions (R14): New session here, Terminal here, Copy path,
      Reveal, Open in…
      verify: New session here starts in that folder's checkout via the resolution module.
      done: the root and folder menu in `files-tree.tsx`. New session here opens the New-session dialog on that folder
      (`start-draft`, then the same `start` as every other start); the project roadmap's resolution module (J14) does not
      exist yet, so that is the start path used — swap it in when J14 lands. Terminal here and Reveal: `files open`;
      Copy path: the clipboard. Tests: `NX:gui/src/v3/files-tree.test.tsx` "1.5 root and folder actions" (3),
      `NX:gui/src/v3/files-window.test.tsx` "New session here opens the start dialog on that folder".

## Phase 2 — File operations without references

- [x] **2.1** The journal (R7): entry before each write, pre-images, crash recovery at every
      write point.
      verify: a killed process at each point leaves a known state or an explicit conflict.
      done: `NX:src/files/journal.ts` (entry with pre-images saved before any write, each step saved before and
      after its write, lock, retention 30 days / newest 100, `files journal drop|clear`), recovery in
      `NX:src/files/ops.ts`; store row `file-journal` (+ `system-trash`) in `NX:store-manifest.json`.
      `NX:tests/files-ops.test.ts` "2.1 kill points" (9 operations, every apply and undo point; the garbage
      cleanup seen red when neutralised) and `NX:tests/files-cli.test.ts` (a real SIGKILL at three points, then
      `files recover`). Independent security review (R1–R23: ownership proven by identity, re-checks before every
      destructive step, nested checkouts, links in read/search, case-exact containment, trash records, git
      locks, secrets by hard link/rename, recovery under R5, catastrophic regex, …): `NX:tests/files-review.test.ts`
      (one test per finding, each seen red first); residual window stated in `NX:docs/contracts/files.md`.
- [x] **2.2** New file and folder, duplicate, plain rename and move (R6), delete to trash; no
      overwrite of an existing target; running turns respected (R5).
      verify: staged and unstaged splits and unrelated dirty files byte-identical after move
      and undo.
      backend done: `files new-file|new-folder|duplicate|rename|move|delete` (`NX:src/files/ops.ts`,
      `NX:src/files/trash.ts`): names reserved atomically, never overwritten; case-only via a temporary name;
      across volumes or roots copy-verify-remove; trash only; R5 refuses with the live sessions of the checkout
      named (`sharedCheckout`, F4) unless `--anyway`. `NX:tests/files-ops.test.ts` "2.2: staged and unstaged
      splits…" (index bytes, `git diff`, `git diff --cached` and files identical after move and undo).
      done (GUI): New file / New folder / Rename… / Move to… as an inline name field, drag onto a folder or root with a
      confirmation, Duplicate, Move to trash with a confirmation; a `busy` refusal names the sessions and offers "Go
      ahead anyway" (the same call with `--anyway`); each write's toast offers Undo and names `relinked` links and
      `hardLinks` made separate; refusals (`secret`, `other-checkout`, …) are said in the window's language from their
      code. One item per call. Tests: `NX:gui/src/v3/files-tree.test.tsx` "2.2 file actions" (7) and "changed since
      the first draft" (3); allowlist shapes and cases in
      `NX:gui/src-tauri/cli-allowlist*.json`, `NX:gui/src/cli-allowlist.test.ts`, `cargo test`.
- [x] **2.3** Undo and the conflict view (R7).
      verify: AC3.
      backend done: `files undo` (per-item identity check; a changed item is a conflict with the changed files
      named, the others restored; repeatable). `NX:tests/files-ops.test.ts` "AC3: …" (two).
      done (GUI): Undo in the tree's header (the last entry) and in each write's toast; a conflict opens the conflict view
      (what came back, what stays and why, the changed files below a folder) with "Try the undo again". Tests:
      `NX:gui/src/v3/files-tree.test.tsx` "2.3 undo and the conflict view (AC3)" (2).

## Phase 3 — References, read-only

- [x] **3.1** Find usages, no model, no write: the plan format and the built-in engine (R8) —
      PSR-4 from `composer.json`, PHP `use`/FQCN/PHPDoc, TS/JS imports and `tsconfig` paths —
      across every member the person can read.
      verify: 0.1's fixtures reproduce in tests.
      done: `files usages` (`NX:src/files/refs{,-types,-php,-ts}.ts`, `NX:src/commands/files.ts`; `--members` adds every
      member of the stored project, an unreadable one is named in `roots`). One plan format (classes `exact`, `loose`,
      `persisted`, `unresolved`; `needsEdit` per ref for Phase 4); read-only, no model, every read confined to the
      searched roots, credential files never read, text fields scanned. Contract `NX:docs/contracts/files.md` "Find
      usages". The seeded half of 0.1 is `NX:tests/fixtures/refs/` (four roots, `golden.json`: same short name in two
      namespaces, aliases, barrels, a morph map, cross-repository imports); `NX:tests/files-refs.test.ts` (22: the golden
      gate — zero missed mandatory, zero wrongly exact, seen red with short-name matching; read-only; bounds; links;
      12 review findings each seen red first). GUI: "Find usages" on files and folders, results grouped by root with
      class, a click opens the viewer at the line (`NX:gui/src/v3/files-usages.tsx`, `file-view.tsx`); tests in
      `NX:gui/src/v3/files-usages.test.tsx`, `file-view.test.tsx`; allowlist `files-usages`.
- [x] **3.2** Safe delete: deleting a file first lists what still refers to it, `unresolved`
      named.
      verify: a deleted class with a morph-map string shows it as `persisted`.
      done: Move to trash runs `files usages --members` first; refs, unresolved spots or an incomplete search turn the
      confirmation into a list (persisted marked "stored in data", unresolved named) with "Move to trash anyway"; a
      failed check says so and still allows the delete. A link target is searched under its own path. Tests:
      `NX:tests/files-refs.test.ts` "3.2 … persisted", `NX:gui/src/v3/files-usages.test.tsx` safe delete (6).

## Phase 4 — Move and rename with references

- [ ] **4.1** Preview grouped by repository, `exact` ticked, `loose` unticked, `persisted` shown
      and locked, binding per R12.
      verify: AC2, AC4.
      blocked: AC2 needs 0.1's replay on the owner's repositories (the owner's machine); AC4 is done (2026-12-11), apply is 4.2.
      preview half done (2026-12-09; R9: below the gate an engine offers find and preview): `files move-plan`
      (`NX:src/files/move-plan{,-types}.ts`, contract `NX:docs/contracts/files.md` "Move preview") — per edit `before`/`after`,
      grouped per root with its HEAD, `exact` selected, `loose` not, `persisted` locked with `after: null`, `unresolved`
      apart (PSR-4 outside any prefix, aliases out of coverage, a new specifier that would resolve to another file first,
      shadowed sibling importers); the moved file's own namespace and outgoing imports; source and name checks are
      `ops.ts`'s own. Binding per R12: hash over every touched file (a moved folder walked whole, ignored files included,
      large files hashed in full, credential files by identity only), each HEAD and every manifest read; `--binding TOKEN`
      refuses `stale-plan` naming each changed, added or dropped file and each moved HEAD (AC4's mechanism; AC4 itself
      waits for 4.2's apply), a malformed token `bad-binding`. No apply flag, nothing written. GUI: "Preview move with
      references…" in the tree (`NX:gui/src/v3/files-move-preview.tsx`), ticks view-only, Check again, en and de; the
      destination is below the same root (the CLI takes `--to-root`; the GUI does not offer it yet). Tests:
      `NX:tests/files-move-plan.test.ts` (25, incl. "review 1–10" from an independent Codex review, 9 reproduced red and
      fixed, review 6 shown not to hold and kept as a guard), `NX:gui/src/v3/files-move-preview.test.tsx` (16), allowlist
      `files-move-plan` (`cli-allowlist.cases.json`, `cargo test`). Open: AC2 (0.1's replay); apply is 4.2.
- [x] **4.2** Apply through the journal; undo as in 2.3.
      verify: AC3 with references.
      council 2026-12-10 (the `blocked:` line asked for 0.1's whole table; the R9 question was put to the AI council,
      neutral prompt, options verbatim: (A) yes for TypeScript behind a per-language setting shipped off, (B) keep apply
      closed for every language until 0.1's whole table exists, (C) other. One seat answered, the other timed out — a
      degraded quorum, 1 of 2): **(C), a narrowed (A)** — the gate is per language and move type, so PHP's gap does not
      block TypeScript; build 4.2–4.4 now, the switch OFF and not offered in the window, a FILE move or rename only
      (a folder move stays a preview), the replay's miss classes added to the golden fixtures, checks shipped with
      apply; an owner TypeScript replay (AC2) and the owner amending this note come before anyone switches it on. Dissent:
      none recorded (one seat). Prompt and answer: `agents/runtime/council/tree-r9-ts-gate{.prompt,}.md` (local).
      done: `files move-apply` (`NX:src/files/move-apply.ts`, `ops.ts` `moveWith`): one journal entry — the move (a
      rename; across roots or volumes copy, verify, remove; case-only through a temporary name), then a write per edited
      file, the moved file's own edits at its new place; per file the bytes are checked against the binding, edits
      applied bottom-up, every line ending and a BOM kept; a file that is not UTF-8 text, or a new text that cannot be
      written inside its literal, is never edited (`unresolved`); order: busy (R5) → plan with the binding and the gate →
      approved before-checks → the binding again → writes → after-checks. Undo per item (2.3), its blocked items saved
      in the entry so recovery never reverses them; a failed reversal goes forward again, writes included. The replay's
      miss classes are in `NX:tests/fixtures/refs/golden.json` (a base name joined from segments and a config stem as the
      new loose `file-name`, a mention past the line cut, a path without extension, a path that must not change).
      GUI: Apply in `NX:gui/src/v3/files-move-preview.tsx` when the gate is open (ticks real, the result with Undo;
      closing the preview keeps a successful move and its Undo), allowlist `files-move-apply`. Tests:
      `NX:tests/files-move-apply.test.ts` (23, incl. "4.2 verify, AC3 with references…" with `.git/index` byte-identical
      after apply and undo, and "review 2–14" from an independent Codex review), `NX:tests/files-ops.test.ts` "2.1 kill
      points: move with edits (4.2)" and the cross-volume one, `NX:tests/files-refs.test.ts` and
      `NX:tests/files-move-plan.test.ts` (`file-name`, review 1, 2, 13), `NX:gui/src/v3/files-move-preview.test.tsx`.
- [x] **4.3** Checks after apply (R10), failures beside the undo.
      verify: an unapproved command never runs.
      done: built in (runs no project code): each applied import is resolved again (relative, `tsconfig` `paths`,
      `baseUrl`, `extends` confined by real path) and compared with the file its old text reached; a miss, or one it
      could not check, is listed. Approved: `files checks approve|revoke|run` (`NX:src/files/checks.ts`,
      `NX:src/commands/files-checks.ts`, store row `files-checks`): only the exact text a person approved for that root
      runs, the store read again before each command, a credential in the text refused; `move-apply --check` runs them
      before and after and reports `ok`, `broke`, `still-failing`, `fixed`, `after-only`. The window shows the approved
      commands word for word before Apply and the outcomes beside Undo ("broke" emphasised; checks that could not
      finish said, the move still undoable). Tests: `NX:tests/files-checks.test.ts` (13, "4.3 verify: an unapproved
      command never runs" with a recording runner: zero calls; "review 5" a command revoked meanwhile does not start),
      `NX:tests/files-move-apply.test.ts` "review 3, 11", "review 9", "review 10", `NX:gui/src/v3/files-move-preview.test.tsx`
      "R10 before Apply…" (4) and the checks beside Undo.
- [x] **4.4** Per language, apply only where the gate (R9) passed; elsewhere find and preview.
      verify: the gate table from 0.1 is cited by the adapter's switch.
      done: `NX:src/files/apply-gate.ts` — `GATE_TABLE` cites per language what the gate rests on (TypeScript: the golden
      fixtures and `NX:tests/files-refs.test.ts`, the 2026-12-09 replay beside it; PHP: not passed, 0.1's PHP replay and
      Phpactor open) and `gateFor` reads it; the setting `files settings set apply-typescript on|off`
      (`<state>/files-settings.json`, store row `files-settings`) ships off, `apply-php on` is refused `gate`; closed for a
      folder move, an incomplete plan or one with an unsearched file (`file-skipped`, `limit`, `deadline`), PHP or plain
      text. The window has no switch (council). Tests: `NX:tests/files-move-apply.test.ts` "gate table…", "files
      settings…", "gate: all off by default…", "review 7", and the preview's closed-gate sentences.

## Phase 5 — The agent check

- [ ] **5.1** Pre-check on request (R11): brief, read-only session, schema of the answer,
      secret guard, cost line.
      verify: AC5; a prompt-injection fixture in a file changes nothing.
      blocked: needs a read-only agent session per check (a real, paid session). 4.1's preview exists
      (`files move-plan`); only its AC2 is open, so the preview no longer blocks this step (rescreen 2026-12-12).
- [ ] **5.2** Post-apply review; corrections as a second preview.
      verify: a correction is applied only after its own confirmation.
      blocked: follows 5.1, and needs an applied move to review: 4.2's apply is built but its TypeScript
      switch ships off until the owner's AC2 replay and the owner's amendment of 4.2's council note (rescreen 2026-12-12).

## Phase 6 — Optional engines and other repositories

- [ ] **6.1** Adapters for measured misses only (R13).
      verify: each adapter names the 0.1 / 0.2 row it closes.
      blocked: needs 0.1 / 0.2 rows.
- [ ] **6.2** References into repositories the session does not reach: listed, "attach to edit",
      replan after attaching.
      verify: no edit lands in an unreached main checkout.
      blocked (rescreen 2026-12-12): Phase 4's plan and apply are built. Only apply's result names a
      selected edit outside the editable roots `attach to edit` (`NX:src/files/move-apply.ts:299`); the
      preview does not mark it before confirmation yet. The listing, the attach action and the replan need
      reach beyond the start checkout, which waits for
      `PL:agents/roadmaps/road-to-projects-that-know-their-repositories.md` 0.2 and 2.3.

## Acceptance criteria

- [x] **AC1** Tree, search, viewer, file operations, find usages, safe delete, move and undo
      work with no account signed in and no session running.
      done: 2026-12-07, at the level Phase 4 has not changed (move and rename without references; reference-aware move is Phase 4's, gated on R9): `NX:tests/files-acceptance.test.ts` "AC1: tree, stat, read, search, usages, new-file, rename, move, delete and undo all work with an empty home" runs the built CLI with an empty `HOME`/`AGENT_SWITCH_HOME` over a temp git repository — every command exits 0, each write is undone, no accounts or sessions folder appears; the GUI tree tests drive a fake `FilesApi` (`NX:gui/src/v3/files-tree.test.tsx`) and need no account either.
- [ ] **AC2** Replayed rename commits: the plan holds every exact edit the commit made, or the
      miss is listed by kind.
- [x] **AC3** Undo after a later edit to one touched file restores the others and shows that
      file as a conflict; nothing is overwritten; the index is untouched.
      done: 2026-12-07, without references: `NX:tests/files-ops.test.ts` "AC3: undo after a later edit…" asserts all four parts (others back and in `restored`, the edited file a conflict "it changed since", nothing recreated or overwritten, `.git/index` bytes equal) and "AC3 inside a folder"; GUI `files-tree.test.tsx` "2.3 undo and the conflict view (AC3)". With references it is 4.2's verify.
- [x] **AC4** A stale plan (a file or HEAD changed since the preview) is refused.
      done: 2026-12-11 — `NX:tests/files-move-apply.test.ts` "AC4: a touched file changed after the preview, or a commit
      that moved HEAD → stale-plan, nothing written" and "review 3, 11" (a change made by an approved before-check is
      caught too); `NX:tests/files-move-plan.test.ts` names each changed file and HEAD.
- [ ] **AC5** The agent step never writes; with the model offline the native flow is unchanged
      and says the check did not run.
- [x] **AC6** A link pointing outside a member, a target inside `.git` and a checkout root are
      refused as targets.
      done: 2026-12-07 — existing `NX:tests/files-abuse.test.ts` A1, A3–A5 and `files-review.test.ts` R6, plus `NX:tests/files-acceptance.test.ts` "AC6 (CLI)" (14 refusals over new-file, new-folder, move, duplicate, delete, rename into a link out, `.git`, another checkout and the checkout root; exit 2 with the code, both trees byte-identical) and "AC6 (ops API)"; seen red with the `outside`, `.git` and all three `holdsCheckout` refusals in `src/files/paths.ts` neutralised one at a time, then restored.
- [x] **AC7** No new daemon or database; no test starts a real agent.
      done: 2026-12-07 — sweep `grep -rniE "sqlite|database|\.listen\(|createServer|daemon|spawn|fork\(" src/files src/commands/files.ts`: 22 lines, none a database, listener or daemon (`spawnSync` of `git` and Windows `powershell` for the trash; `files.ts` `spawn(…).unref()` for Open in/Reveal; the rest regex `.exec(` and one comment); no database package in `package.json`; in `tests/files-*` no session or agent start (`files-cli.test.ts` asserts `src/files` imports only node, itself and the secret guard).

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
