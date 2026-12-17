# ADR-012 — a session that changes code works in a tree of its own, and ships in one step

- **Status:** Accepted with amendments (2026-12-05) — `road-to-a-tree-of-its-own-and-one-step-to-ship` step 5.1.
- **Decided by:** the AI council under the owner's delegation for this run (one seat answered, openai; the second seat's key was refused; record `agents/runtime/council/responses/2026-12-05-adr012-tree.md`, gitignored). Amendments 1 and 3 below are the council's.
- **Owner answers it rests on:** OT1 = 2 (the repository default also applies to agent-config's
  implementation commands), OT2 = 3 (a typed ship message, prefilled, with a "Suggest" control),
  both 2026-12-05. The owner's words: worktrees as the base, native, easier to handle; one button
  for commit, push and the rest.

## Context

Three makers put worktrees in three shapes: Nexus beside the repository
(`<repo>.worktrees/<tool>-<timestamp>`, branch `agent-switch/<name>`, from local `HEAD`),
agent-config's skill in `.worktrees/<branch>`, Claude Code in `.claude/worktrees/`. agent-config's
cleanup knows the last two only, so a Nexus tree is never removable, and Nexus itself removes a
tree only when a start fails. Finishing is several acts: commit the staged set with a typed
message, then a second preview in `pr create`, which is also the only place a push happens. A tree
carries no branch in a handoff brief, because `gitFacts` read `.git/HEAD` as a folder.

## Decision

1. **One shape.** A tree lives at `<repo>/.worktrees/<name>` on branch `worktree-<name>`. The
   folder is kept out of `git status` through `.git/info/exclude`, never `.gitignore`. Trees of the
   old shape stay where they are and are listed as `nexus-earlier`; nothing is moved.
   *Amended by the council:* not `.claude/worktrees` while it is unproven how Claude Code manages
   that folder itself — a tool sweeping a tree with unpushed work there would lose it.
   `.worktrees/` is already a standard root of agent-config's cleanup, so a Nexus tree becomes
   classifiable without a registration, and no provider claims it. *Revisit-if:* a probe shows
   `claude --worktree` keeps Nexus's session id, settings and hooks and never removes a tree it did
   not make.
2. **Nexus makes the tree.** Until a probe shows that `claude --worktree <name>` keeps Nexus's
   session id, settings and hooks, Nexus makes the tree in that shape with `git worktree add` and
   starts the agent in it; it then copies what `.worktreeinclude` lists (gitignore syntax, only
   files that are listed and ignored), logging names, never contents.
3. **Placement is decided at the start.** A repository default ("new sessions get their own tree")
   and a per-start choice decide where a session works. *Amended by the council:* the default is on
   for a new installation; an installation that already started sessions keeps today's behaviour and
   is offered the default once, so nobody's next start moves without being asked. Turning it off,
   for one repository or everywhere, restores today's behaviour exactly; that is the rollback. An agent never
   opens a parallel tree nobody asked for (agent-config ADR-229 stands for that case); under OT1 the
   repository default also places agent-config's implementation commands, one task one tree. A
   `claude` typed into a terminal is never moved.
4. **Two starting points.** `fresh` (the remote's default branch, fetched with a time limit,
   falling back to the cached remote ref and then `HEAD`, and saying which) is the default; `here`
   (the current `HEAD`) is today's behaviour.
5. **Names from the task.** Session title or first prompt words, slugged, plus four characters; no
   model call; renamable in the ship preview before the first push.
6. **One task, one tree.** A session started from another (handoff, continue, rebind, resume in
   another account or provider) opens its parent's tree. A start where a live session already
   writes says so and offers a tree or to attach; it never refuses and never makes a second writer.
7. **Ship is one preview and one confirmation.** In a tree the session owns it takes every change;
   in a shared checkout only the staged set, and says why. The confirmation binds what the preview
   showed: tree content, branch, head, remote, ref, push URL and repository; any change refuses.
   Repository hooks run; if a commit hook rewrote files, the preview is shown again before the push.
8. **A lost answer is looked up, never repeated.** After a failed or timed-out push or `gh` call,
   Nexus reads the remote ref and the pull requests for the head and reports each stage `done`,
   `not done` or `unknown`; a second run resumes from the first stage not done. Nothing outward runs
   twice without a second confirmation.
9. **Removal exists once.** With agent-config installed, Nexus asks its proven set (ADR-295 there).
   Without it, Nexus removes one clean, merged tree per confirmation as `git worktree remove`
   without force would (since environment-repository 5.5c through confined removes, not by git,
   which deletes by the registered path). Nexus never deletes a branch, never removes a locked
   tree, never runs `git worktree prune`.
10. **Over MCP, `ship` is a plan.** The read tier returns the preview; no MCP verb executes it.
11. **No ports, databases or containers per tree** from Nexus; that is agent-config's recipe.

## Consequences

- A worktree is not a sandbox: trees share the object store, refs, hooks and credentials. The help
  and docs say so; containment belongs to the harness.
- Trees accumulate until merged; the Worktrees view and one "trees can go" item make the end
  visible, and removal stays behind a confirmation or agent-config's own setting.
- The default changes where new sessions start in a git repository. Turning it off for a
  repository restores today's behaviour exactly.
- Claude Code's own behaviour with `--worktree` is recorded per version; a version jump re-probes
  decision 2.

## Proposed amendment (2026-12-07) — a project whose members point at each other

- **Owner answer (2026-12-11):** option **B**, with the project's environment repository
  (`<project>-environment`, `agents/roadmaps/road-to-an-environment-repository-per-project.md`
  WQ-4) as the parent of a task folder: `<environment repository>/.worktrees/<task>/<member path>`,
  only where the reached members point at each other. Where a project has no environment
  repository, the members' common parent stays the parent, as written below. Built by that
  roadmap's Phase 5; decision 1 stays the default.
- **Status:** Accepted (2026-12-13), option B as answered above, built by
  `road-to-an-environment-repository-per-project` 5.1 + 5.2: `src/sibling-references.ts` reads
  the reached members' tracked Composer `path` repositories, npm `file:` dependencies and compose
  files; `src/task-folder.ts` asks Agent Environment (`agent-environment project --json`) for the
  environment repository; `src/tree-set.ts` puts the members' trees at
  `<environment repository>/.worktrees/<task>/<member path>`. Behind the setting
  `agent-nexus worktree-default task-folders on|off`, **off unless turned on** (the owner's
  "configurable, default off"), so decision 1 stays the default everywhere until a person turns it
  on. A start in one member also gets trees of the members its build points at, for the build
  only: they stay out of the session's recorded reach (AI council 2026-12-13, option A, both
  seats; record `agents/runtime/council/responses/2026-12-13-erdetect-reach.md`, gitignored).
  Not built: the per-project setting that forces either shape (one installation-wide switch
  instead); the common-parent fallback the owner answer names for a project without an
  environment repository (such a start keeps decision 1 and says why); and the registration for
  the Worktrees view, ship and removal (5.3). Originally proposed (2026-12-07) for the Deferred row "a mirrored task folder" of
  `agents/roadmaps/road-to-projects-that-know-their-repositories.md`, triggered by its step 0.1.

**Context.** Step 0.1 of that roadmap read the owner's projects (2 projects, 20 member
repositories) and found 12 references from one member to a sibling by relative path, 5 of them
build-relevant: an npm `file:` link, a compose volume default, two Composer `path` repositories and
one Codespaces script. All of them have the form `../<sibling>/…`. In a tree of decision 1,
`<repo>/.worktrees/<name>`, that path resolves to `<repo>/.worktrees/<sibling>`, which does not
exist, so the build breaks. They work today only because the owner keeps worktrees as siblings of
the main checkouts by hand. Decision 1 and J8 of that roadmap (one tree per reached repository in
decision 1's shape) were written for one repository and do not cover this. The evidence table is
local and gitignored because it names private repositories.

**Options.**

| # | Shape | Gains | Costs |
|---|---|---|---|
| A | **Mirrored task folder for every project session**: the trees of one task sit at `<parent>/.worktrees/<name>/<member's path below parent>`, where `<parent>` is the members' common parent folder, so the members keep their relative places (`/p/team/api` and `/p/shared/lib` become `/p/.worktrees/<name>/team/api` and `…/shared/lib`). Real `git worktree add`, no links. | Every reference between members that stays below the common parent works unchanged; one folder per task holds the whole set. | Trees leave the repository: `.git/info/exclude` no longer hides them, the parent folder (not a repository) gains a `.worktrees/` folder, and agent-config's cleanup, which knows `<repo>/.worktrees/`, cannot classify them without a registration (the council's reason for decision 1). Applies to projects that do not need it. |
| B | **A, only where needed**: decision 1 stays the default; a project session uses the mirrored folder only when its reached members carry a sibling-relative reference, found at the start by the same read as 0.1 and shown on the start sheet ("these members point at each other; their trees sit side by side"). A per-project setting can force either shape. | Single-repository sessions and projects without such references keep decision 1 exactly; the break is fixed where it occurs. | Two shapes to list, ship and remove; the detection is a heuristic (a reference it does not know still breaks, and says so only at build time); same cleanup registration as A for the mirrored ones. |
| C | **Decision 1 plus links**: in `<repo>/.worktrees/`, a link named after each sibling points at that sibling's tree of the same task. | No new location; trees stay inside their repositories. | One name per sibling per repository, so two tasks collide; a `../../` reference still breaks; links need a privilege or developer mode on Windows; a tool that follows the link writes into another repository's tree. |
| D | **No change**: a project session whose members point at each other runs in the shared checkouts (placement "here", decision 3), as today. | Nothing to build; no new shape. | Such projects get no isolation, which is the point of decision 1; the owner's manual sibling worktrees stay as they are — `git worktree list` shows them and Nexus lists one outside its shapes as `other`, but Nexus neither made nor ships them. |

**Recommendation: B**, with A's layout and these limits, so decision 1 is narrowed rather than
replaced: unless the project's setting forces a shape, the mirrored folder is used only for a
multi-repository start that reaches at least two members with a detected sibling-relative
reference between them; its name and branch follow
decisions 1 and 5 (`worktree-<name>` in each member); `<parent>/.worktrees/` is recorded in the
Nexus store as a task folder so the Worktrees view, ship (decisions 7, 8 per member) and removal
(decision 9, one member at a time, never forced) find it; no symlink is made. Revisit-if: the
detection misses a build-relevant reference in a real project, which argues for A.

**Not decided by this amendment:** agent-config's cleanup root for a task folder (in the
agent-config repository, like the rest of its side); whether a task folder may sit somewhere
other than the members' common parent.

**Registration as built (environment-repository 5.3, Nexus half, 2026-12-13).** The task folder is
not written to a Nexus store: it is read from the tree itself, as every other maker is (Context),
so there is no new store, writer or way out. A tree of a member's repository at
`<root>/.worktrees/<task>/<member path>` on `worktree-<task>`, outside the member's checkout (and,
when the member's checkout lies below that root, at that member's own path), is the maker
`task-folder` (`src/worktrees.ts` `taskFolderOf`). The Worktrees view and `worktrees` group such
trees by task folder; removal stays decision 9 for one member's tree (claim, environment check, never
forced), and the last removal also takes the folders it emptied up to the task folder through the
confined removes; ship is per member as decisions 7 and 8 already are, each member's tree being its
own repository. agent-config's cleanup root (W-H1) is still open: with agent-config installed its
`apply` still decides for a task-folder tree.

## The root's identity (environment-repository 5.5a, 2026-12-13)

Every write around a tree is confined below a root folder whose real path is read from a path
(environment-repository 5.5). A folder above that root swapped for a link before the first read
sends the root, and everything made below it, to the link's target, and no path check can tell
that target from a real folder (the 5.5 panel: no option (a)–(d) closes it; an identity pin does).

- **Task folders (the environment repository).** Agent Environment pins the repository's folder,
  its device and inode, where it is registered on the machine: `setup`'s first run in it, or
  `agent-environment project pin`. Its reader refuses a repository whose folder is not the pinned
  one (`root-pin-mismatch`: replaced, a folder above swapped, or moved), and `project --json`
  carries the pin, which Nexus checks again for the reservation, every folder down to a member's
  place, the tree's removal and the emptied folders' removal (`confinedRoot`). Agent Environment's
  refusal, or a pin Nexus cannot read, stops the start before any tree is made: a plain tree in the
  checkout the swapped path reaches would be the same substitution. Way back: `project
  pin` after a real move or replacement, `project unpin` to drop it (each a person's act when it
  replaces or removes a pin). Trusted: the first registration, and a repository never registered,
  which is used as its path reaches it.
- **A plain tree's repository** (`<repo>/.worktrees/<name>`, decision 1). Nothing registers a
  repository there: Nexus reaches it from the folder a start names (`git rev-parse
  --show-toplevel` of it), so there is no earlier moment to pin at and nothing to compare with.
  What is trusted: **the folder the start's path reaches when the start reads it.** A folder above
  the repository swapped for a link before that read makes the start work in the link's target, as
  `git` itself and the agent would, since they are started in that same folder; every step after
  that read is confined (5.5). A stored project (`projects.json`) records member paths, not
  identities, and is not used as a pin: a member path's folder is the person's to move, and a
  stale identity would refuse every start after an ordinary move. *Revisit-if:* a registration of
  a plain repository appears (a project member gains an identity, or Agent Environment registers
  single repositories), which gives the pin a place.
- **Windows.** `fs.statSync(…, {bigint: true})` gives the volume serial number as the device and
  the 64-bit file index Windows reports as the inode (bigint keeps it exact; on ReFS that index is
what Windows gives for a 128-bit file id, not checked here). A file system without a
  stable index (`ino` 0, as FAT/exFAT may give) has nothing to pin; Agent Environment pins nothing
  there and says so for `project pin`.

## The tree add's git directory and git's lock files (environment-repository 5.5e, 2026-12-13)

**The add, held in both folders.** `git worktree add` writes into two folders: the tree and the
git directory. One process holds one working directory, so a start splits the add
(`addTreeHeld`). The branch, its reflog and the tree's entry `worktrees/<id>` are made by
`git worktree add --no-checkout` in the git directory held, `GIT_DIR=.`. The tree folder is made in its
parent held, under a random name. The two files that link tree and entry are written by the
confined write, as `git worktree repair` would. The checkout is `read-tree --reset -u HEAD` in the
entry held, `GIT_DIR=.`: it writes the index and the files and no ref, where `reset --hard` (what
`worktree add` runs) also moves HEAD and ORIG_HEAD, and that update reached an entry behind a link
swapped in after the index. Then one rename by plain names places the tree, and `post-checkout` runs
in it (`git hook run`; on git before 2.36 the hook file itself, as git would start it); a tree the
hook moved or swapped for a link is refused, never handed to the session. A git directory that is a link is refused (before 5.5e such a repository got a tree with no
pin). Evidence: the 5.5e rows of `docs/evidence/git-midrun-2026-12-13.md`, and the step sweeps and
mid-run swaps in `tests/task-folder-confined.test.ts`.

**What stays trusted: git's lock files.** Git names a lock file by its full path, made absolute
when it takes the lock, even under `GIT_DIR=.` (strace, Linux; the macOS rows leave the same
locks; Windows refuses to rename a held folder). Its commit (a rename onto the ref or the index)
and its rollback (an unlink) go by that path. So when the folder git writes in is swapped for a
link *while git runs*, between taking a lock and committing it:

- a file of the lock's name behind the link is renamed onto its ref or index there, or deleted.
  Pinned by the test "git's lock file of the same name behind the link is committed there";
- git's own lock stays in the held (moved) folder, and a later change of that ref is refused until
  someone removes it. So does whatever else the call made there (a new branch, its reflog, a tree's
  entry): the moved folder is reached only by a path now, and Nexus takes nothing back by a path.

Nothing else git writes in these calls goes by an absolute path (the strace rows). Nexus cannot
stop that one rename or unlink. Node has no `renameat`, git takes no descriptor, and a native helper
(the panel's option (b)) would not reach inside git's own run either. What Nexus does: every held
git call that writes a ref looks again when git returns (`gitHeld(...).changed`). If the folder
is not the one it held, the step is refused or reported, never taken as done. The tree add then
takes back what it made in reach, the `fresh` fetch refuses the start, a removal reports that its
branch delete ran in a swapped folder, and a project's member fetch (Nexus' `project git --fetch`
and Agent Environment's `setup`) fails with that reason. Each names this section. What is trusted,
then: **that no one swaps the git directory while git holds a lock in it, and that no lock of the
same name waits behind such a link.** Whoever can do that runs as the person, inside the person's
own repository, at that moment. *Revisit-if:* git gains a way to
name lock files relative to the working directory or a descriptor, or Nexus stops driving git for
these writes. Roadmap step 5.5f keeps this open until then.

Reads take no lock. `git status` runs with `GIT_OPTIONAL_LOCKS=0` or `--no-optional-locks`, so it
writes no refreshed index. Porcelain `git diff` rewrites a stale index even then (measured on git
2.39, `NX:tests/optional-locks.test.ts`), so the readers compare with `diff-index --numstat`, which
reads content and never writes the index (Nexus `changes`, Agent Environment's change check). The
window above is therefore in the git calls that write only (environment-repository 5.5f, 2026-12-16).

## The confined removal and the hold (environment-repository 5.5d, 2026-12-13)

Node has `chdir` but no `fchdir`, `openat`, `unlinkat` or `mkdirat`. The writes around a tree
reach a folder only as the process's working directory (`inConfined`, 5.5); what that leaves:

- **A removed folder's descendants** are removed one folder at a time, each entered by its plain
  name from the held folder above, checked to be the folder `lstat` saw (device and inode), and
  emptied by plain names; the walk goes back by `..` and checks the folder it reaches. A link at any
  name is removed as a link, never entered or followed: nothing behind a link swapped in at any
  step (`removeTreeHeld`, `NX:tests/confined-held.test.ts`, whose sweep steps inside the walk).
  The removed folder must still be the one the aside rename moved before anything in it goes; a
  remove that stops after part of the folder went leaves the rest under its aside name (cleaned up
  by `recoverAsides`, which only some callers run: environment-repository 5.5i), never a half-removed folder back under its name. On Windows a read-only file
  (git's objects) is made writable and removed only while its name is the plain file seen. An
  aside name's tag records the low 32 bits of the moved entry's inode: a stopped remove is finished
  (`recoverAsides`, Agent Environment's undo) only on that entry, and one left by an earlier version
  is kept and reported. A file whose name is not UTF-8 is removed by its bytes; a folder so named
  stops the walk (`process.chdir` takes only a string). A hold inside a hold that cannot get back to
  the outer folder stops the outer one.
  Its `chmod` goes through a descriptor opened by that name and checked to be that file
  (`fchmod`), so a link put at the name after the re-check is opened at most, its target never
  changed (environment-repository 5.5g; the retry is not reached on windows-latest with Node 22.17
  or 24, whose unlink removes a read-only file itself). The `rmdir` of a now empty folder by its
  name never follows a link put there (POSIX refuses it, Windows removes the link itself; measured
  by `NX:tests/confined-held.test.ts` "5.5g 2"). Trusted: in the instant between that folder's
  `lstat` and its `rmdir`, an empty folder put at its name inside the removed, aside-named tree is
  removed instead, an entry of the held tree and nothing outside it.
- **The way back from a hold.** On Linux the folder left is held open and returned to through
  `/proc/self/fd/<fd>`. On macOS `chdir("/dev/fd/<fd>")` is refused (`ENOTDIR`, measured with Node
  26 on macOS 26) and Windows has no such path, so there the return is by the folder's path and its
  identity is checked after: a path that now reaches another folder (the earlier one swapped for a
  link while the hold ran) makes the file system's root the working directory, never that folder.
  Nothing is done in the earlier folder after the return, and a hold inside a hold stops instead of
  going on at the root; the cost is that a process whose working directory was swapped ends at `/`
  (or the drive's root), which no caller relies on since every path it passes is absolute
  (environment-repository 5.5g, closed on that: landing in the folder left there too needs an
  `fchdir`, which Node lacks). Windows refuses to rename
  the held folder and the folders above it, so a swap during the hold itself cannot happen there.
- **Bound to what was checked.** A remove may be given the identity the caller checked
  (`removeConfined(…, {expect})`); the tree and its `worktrees/<id>` entry are removed only while
  each is the folder checked (`dropTree`, and the tree add's own take-back), and an entry that stays after the tree went is reported
  (`registrationLeft`, `MadeWorktree` removal's `left`), never hidden.
- **A held git directory's own folders.** Git opens `objects`, `refs`, `logs` (and a linked tree's
  common directory) by name after it starts. A git directory holding a link among its entries or
  below those folders (`reftable` too) is refused, checked in the hold that starts git
  (`linksBelow` enters each folder held; `gitDirLink`; Nexus's fetches, `worktree add`,
  `update-ref -d`, Agent Environment's member fetch). Git takes the common directory from a
  `commondir` file: a standalone `.git` with one is refused (a start in such a checkout too, before
  `worktree list` names the other repository as its main checkout), and a linked tree's must name
  the checked common directory, read as git reads it (trailing CR/LF only, joined without folding
  `..`). The scan looks at every folder it entered once more when it ends. Trusted: the moment between that check and git opening a folder, which
  is git's own run (environment-repository 5.5b's measurement, 5.5e); the sweeps observe steps at
  the return of a Node call and cannot step inside git's run.
- **`worktrees remove`'s checks bound to the tree** (environment-repository 5.5h). Nexus's own
  removal takes the tree, its parent, its `worktrees/<id>` entry and its HEAD (read in the held
  tree, and equal to the listed HEAD) before it decides anything (`bindLinkedTree`); the merged
  check is of that HEAD, the ignored files are listed and hashed in the held tree, and
  `removeLinkedTree` refuses when a fresh take differs from the one passed in. Another linked tree
  put at the path at any step, or there for one step and moved back, is refused, never removed on
  the first tree's checks. Trusted: a file below the tree reached through a folder of the tree
  swapped for a link while it is hashed (read only; the removal walk removes a link as a link).
- **The vault's deletes** (environment-repository 5.5j). Retention (`vaultDelete`) and
  `vaultClear` remove a copy (and an interrupted copy) by its plain name through the account
  folder held as it was checked (`existingConfined`, a recursive `removeConfined` bound to the
  copy folder's device and inode as it was chosen, so another copy put at the name since is
  refused), and an emptied account, provider or vault folder through its held parent
  (since 5.5k one `rmdir` of a plain folder, below); `vaultClear` lists and reads the account folder
  inside the hold and refuses a plan whose account folder changed, so nothing is decided from a
  listing read through a link. A copy refused at removal keeps its row, its pin and its auto-keep
  setting and is named in `left`; retention deletes a row only while it is the row chosen
  (`copied_at`); one whose remove stopped
  part-way frees its name and leaves the rest aside, finished by the next copy into that account
  (`vaultCopy`'s `recoverAsides`) or the next `vaultClear`, which names it in `left` until then.
  Trusted: what the held walk trusts (above); the sweeps
  (`NX:tests/vault-delete-held.test.ts`) also step after Node's JavaScript `realpathSync`, the
  last call of `vaultTarget`'s check.
- **One lock per vault account** (environment-repository 5.5k). `vaultCopy` (the whole copy,
  from `recoverAsides` to its row), `vaultRestore`, each retention removal and `vaultClear` of an
  account run holding that account's lock, so none acts between another's decision and its row
  change. The lock is `BEGIN IMMEDIATE` on an empty SQLite file of its own beside the store
  (`<store>/vault-locks/<hash>.db`, `vaultLockFile`, the hash of the vault's real path and the
  account, case-folded so two spellings of one folder on a case-insensitive volume are one lock):
  the OS drops it when its holder ends, a crash included, so there is no stale lock to judge or
  take over, and nothing of it is made inside the vault. Not the vendored `withConfinedLock`,
  whose lock folder is made by its full path in the folder it guards (an account folder swapped
  right before that mkdir gets the lock behind the link, which the 5.5j sweeps see) and taken over
  by age; not the store's own write lock, which event ingest waits on. `vault-locks` is a plain
  folder of the store's (never a link), made below the real folder the store was opened in, held
  by its identity from that open (`Store.folder`), so a store folder swapped for a link since gets
  nothing made behind the link (5.5m, `NX:tests/vault-lock-folder.test.ts`); it is held as the working directory while SQLite opens the file
  and checked again once the lock is taken. SQLite opens it by a path it builds (`getcwd` and the
  name), so each lock file carries a mark in its SQLite header (`application_id` a fixed value,
  `user_version` random per file), written once through a descriptor of the plain file checked
  against its entry and only ever read by SQLite: the lock counts only when the entry is still that
  file and SQLite reads that mark, so a folder swapped and put back within the open, or another file
  at the name, is refused and never written (5.5m, `NX:tests/vault-lock-mark.test.ts`). A clear locks every account in its scope, folders and rows alike (an account with rows
  and no folder too), reads what it acts on once inside the locks and acts only on accounts it
  locked; an account that appeared meanwhile is taken on a next pass. An account this process is
  locking or holds is refused at once (`VaultBusy`), so a copy started from inside a clear never
  waits on itself; another process is waited for up to 10 s per lock taken (2 s per copy in a
  retention round, which leaves that copy to its next round). Retention deletes only while the
  row is the one chosen (`copied_at`, `bytes`, `sha256`; a replacement published in the same
  millisecond with the same transcript and size passes, and its folder and row then go together)
  and only while the session is still unkept and its original still there; the background round's
  copy is made only while the conversation is still kept (`onlyIf`); each is asked under the lock,
  which catches a release, a pin or a deleted original that landed before it. The keep writes take
  the same lock (5.5o): `keepConversation` (`sessions pin`, `unpin`, the pin of `sessions vault
  <session>`; the window and MCP reach them through the CLI) and `keepAuto` (the background round's
  auto-keep and its release, which asks again under the lock whether a clear opted the conversation
  out, or whether it is still auto-kept) decide from the entry as it stands once the lock is held,
  so none lands between retention's "still unkept" and its removal, or after a clear released the
  conversation; the pin of `sessions vault <session>` (`keepCopied`) is written only while every part
  it copied still has its row (after settling the account's publications), so a clear between the
  copy and the pin is reported, not pinned over. `sessions vault <session> restore` hands every
  vaulted part to `vaultRestore`, which decides under the lock whether its transcript is there.
  A busy account is the CLI's existing error path (`VaultBusy`'s message), the round
  leaves it to its next round (2 s). Every library write reads and writes its entry in one store
  transaction (`Store.write`), so a name, tag or archive write never writes back a pin read before
  another process changed it. `vaultRestore` takes a resolver for the destinations and calls it under
  the lock (`sessions vault <session> restore` reads the copy's manifest then), so a copy republished
  from another project folder before the lock goes back where that copy came from. An emptied account, provider or vault folder is tidied by one `rmdir`
  of its plain name in the held parent (a plain folder only: Windows' `rmdir` would remove a
  junction), never moved aside, so a copy another account published into it meanwhile stays. The lock is held on the file SQLite opened, so a lock file
  renamed or removed while held would let another opener make a new one (5.5m); the one thing in
  Nexus that removes lock files, `uninstall --force`, first takes every vault lock without waiting
  (`holdEveryVaultLock`), stops with nothing removed when one is held elsewhere, and holds them
  through the removal (on Windows, which cannot remove an open file, it lets go right before;
  `NX:tests/vault-lock-uninstall.test.ts`). Trusted: nothing outside Nexus renames or removes them. A copy's publication is recoverable (5.5n): before the old
  copy goes, `vaultCopy` records the row it will write, its staging folder and a random publication
  name that is also written into the staged copy's manifest (`vault_publishing` in the store, made
  on first use); the row and the record's removal are one store transaction, and once the record is
  written a failing copy leaves the staged copy to the settling rather than removing it. The
  account's next copy, restore, retention (before it plans) or clear (and `sessions vault <key>
  restore` before it looks for the session, `vaultSettle`) settles every record of the account under its
  lock before it reads. It first finishes or puts back a stopped remove or rename in the account
  folder (`recoverAsides`: a rename into place stopped half-way leaves the staged copy under an aside
  name) and decides nothing while one cannot be. A folder counts as the publication only by its
  manifest's publication name and its transcript's hash, read through the held account folder with
  its identity the same before and after; a file there that cannot be read leaves the record for a
  later settle, so a passing read error never takes the only complete copy. The staged copy is renamed in when the old one already
  went, and published only if the entry that arrived at the name is the folder verified (otherwise
  it is renamed back and the record stays); the row is written when the publication is in place;
  the record dropped and the staged copy taken back when the old copy is still there; and the row
  dropped when neither is (it named a folder that is gone). A restore finds a first copy stopped
  before its row through its record. A clear reads its rows again after settling, only those of the
  accounts it locked. The copy checks its own rename the same way (5.5p): it writes its row only if
  the entry that arrived at the copy's name is the staging folder it built and hashed (its device and
  inode from when it was made); otherwise it renames that entry back to the staging name, fails, and
  leaves the publication recorded for the account's next operation to settle. Copy and settle ask
  this inside the row's write transaction, so no wait for the store's writer lock sits between the
  check and the row; what is swapped after the row is written is the same as a swap at any later
  moment (a confined restore refuses it). The record names the staging folder's device and inode,
  so settling publishes only that folder (a byte-for-byte clone renamed in at the staging name is
  not it; a record written before carries none and is recognised by its contents). Settling takes
  back a complete staged copy only when the folder at the copy's name is the row's copy (its
  transcript's hash and its size), keeps both and the record otherwise; removes a link at the name
  (never followed) before it renames a complete staged copy in; and drops a row that names a link or
  a folder that is not its copy. A copy or restore of a conversation whose publication is still
  recorded after settling is refused, so a retry never removes or replaces a complete staged copy and
  nothing is restored from a folder settling did not recognise. A rejected or stopped replacement
  keeps the old copy (5.5r): the copy no longer removes it before its rename, but moves it to a name
  of its own (`<id>.old-<random>`) whose name and identity (device and inode) the record carries, and
  removes it, by that identity, only once the row committed (`committed` in the record, set in the
  row's transaction; a removal that fails leaves the record, and settling finishes it). Settling
  looks at the copy's name, the staging name and the old copy's name, each by plain name in the held
  account folder, and acts one step at a time from a fresh look: until the row commits, a replacement
  goes back to the old copy (a staged copy already renamed in makes way, by its identity), and only a
  first copy is renamed in and published. The old copy is recognised by its identity alone, never by
  its contents: the row records its folder's device and inode (`folder_dev`, `folder_ino` in `vault`,
  the folder renamed in), the copy takes the folder at the name for the old copy only when it is that
  folder (a row written before by its transcript's hash and size) and removes anything else there,
  so a foreign folder holding the old copy's transcript and size, swapped in before or after the copy
  looked, is neither taken for it nor lets a complete staged copy be taken back (records written
  before 5.5r keep 5.5p's content rule). A committed publication removes the old copy only while the
  folder its row names stands at the name. A look that fails with anything but "not there", an aside
  entry left in the account folder after `recoverAsides` (another process's rename, or a listing that
  failed), or an account folder that is not provably absent (walked down from the vault folder, a
  link on the way never followed) decides nothing. Every rename back, the copy's and settling's, moves
  only the entry its check looked at (`renameConfined`'s `expect`, the same aside-rename check
  `removeConfined` has); a rename back that is refused leaves the publication recorded, and a refused
  last rename puts its entry back only while nothing took the old name meanwhile (else it stays under
  its aside name for `recoverAsides`). A copy stopped before its record removes only the staging folder
  it made, by its identity, and a restore reads only the folder its row names (by the identity the
  row recorded). A
  conversation whose publication stays recorded after settling is skipped by every vault operation:
  copy and restore refuse it, the vault pin of `sessions vault <session>` refuses it, and any
  conversation one of whose parts it is (nothing pinned), retention never chooses it, in its plan or
  in its removals (its bytes still count toward the size cap, as a kept copy's do), and a clear leaves its row, its folders and its record, names them in `left`, and
  releases no keep of a conversation one of whose parts it is. Its way out is the person removing the folder
  settling cannot place (the error names the conversation); the next operation then settles it.
  Every step here is a look followed by an act by name; how a replaced entry between the two stays a
  safe failure is the protocol below (5.5s). A row written before 5.5r carries no folder identity, so its old copy is still
  recognised by its transcript's hash and size. A clear's auto-keep opt-out of a conversation is
  written for the part it cleared even when another part is unsettled: it records the person's clear. A Nexus of 5.5p running at the same time as this one settles a 5.5r record by its own rules
  (publishing the staged copy, stranding the old one under its own name); versions are not run side
  by side. An aside left in an account folder holds every publication of that account until it is
  gone, also those it does not concern: settling waits rather than guess which copy it is.
  Tests:
  `NX:tests/vault-copy-staging.test.ts` (a first and a replacement copy with its staging folder
  swapped for a link and for a plain-folder clone after each of its steps, then a settle; a link at
  the name, with and without a complete staged copy; a staged copy beside a folder it does not
  recognise, with the copy and the restore refused; a folder that is not the row's copy),
  `NX:tests/vault-account-lock.test.ts` (another process copies, clears or
  prunes after every fs step and store call of a prune, a clear and a restore, including a first
  copy into an account the whole vault's clear has not seen; a holder killed outright),
  `NX:tests/vault-keep-lock.test.ts` (another process pins, unpins or auto-keeps after every step of
  a prune, a clear and a restore, and once after; a restore with its copy republished from another
  project folder; a pin landing in the middle of an archive write), `NX:tests/vault-publish.test.ts`
  (a replacement, a first and a same-transcript copy in another process that exits after each of its
  steps, then the next copy, restore or clear; a failed row write; a refused rename into place; a
  record over a copy that only shares its transcript), `NX:tests/vault-settle.test.ts` (the CLI
  restore of a first copy stopped before its row; a link swapped in at the staging name at every
  step of a settle; `keepCopied` with a clear in another process at every step),
  `NX:tests/vault-rejected-publication.test.ts` (5.5r: a replacement whose staging folder is swapped for
  a clone at every step; a rename back with an intruder put at the name after the check, in the copy
  and in settling; a refused rename back; an lstat failing at every step of a settle; a foreign folder
  with the old copy's transcript and size, swapped in before and after the copy looked; an aside of a
  live process and a listing that fails; a committed publication whose copy left its name; a linked
  provider folder; an unsettled key, and another part of its conversation, under the vault pin,
  retention and clear),
  and in `NX:tests/vault-publish.test.ts` a replacement stopped after each of its steps keeping the old
  copy by its identity.
- **A stopped rename put back** (environment-repository 5.5l). `recoverAsides` runs each pass
  inside the folder held: it lists it, looks at each aside entry and puts a stopped rename's entry
  back (a hard link and the aside name's removal for a file, a new link for a link, a rename for a
  folder) by plain names, and checks right before each step on the aside entry that it is still the
  entry it looked at (device and inode); another entry put at the aside name since is kept, never
  put back in its place. A folder swapped for a link during a pass has nothing renamed, linked or
  unlinked behind it (`NX:tests/confined-held.test.ts`, the 5.5l sweep steps after every call of a
  pass, `linkSync`, `symlinkSync` and `readlinkSync` included). Trusted: what the hold trusts
  (above), and the instant between that identity check and the step itself, inside the held folder.
- **The confined lock taken inside the hold** (environment-repository 5.5q). `withConfinedLock`
  (`packages/app-support`, used by the profiles' layout lock, the shots and the proposals boxes)
  made its lock folder, judged it stale and removed it by its full path, so the guarded folder
  swapped for a link had a lock made behind the link for a moment, and a stale lock of the same
  name there removed (the defect 5.5k named when it chose its own lock). It now makes, looks at,
  judges and releases the lock by its plain name inside the folder held (`inConfined`), and its
  release compares the birth time too (where the file system keeps one): Linux hands a removed
  folder's inode to the next folder made, so a lock another taker made after taking this one over
  as stale passed for this one's and was removed at its release. Trusted: the staleness rule
  itself (a holder slower than 10 s can be taken over; two takers that both judged a lock stale
  can both go on), unchanged. Tests: `NX:tests/plain-read.test.ts` (the folder swapped after every
  step of taking, holding and releasing, a stale lock of the same name seeded behind the link; a
  lock taken over while held left to its taker).
- **The vault's looks and acts — the protocol** (environment-repository 5.5s, 2026-12-16). Every
  vault step looks at an entry by its plain name in the held account folder (its identity: device
  and inode) and then acts by that name. Node binds no act to the entry looked at, and `renameat`,
  `unlinkat` and `fstatat` would not either (they bind the folder a name is looked up in, not the
  entry), so a process of the same user can replace the entry between the look and the act. The
  protocol does not close that moment; it makes an act that lands on a replaced entry a safe
  failure. Each act is one of four kinds, each with its rule:
  - *Remove*: through the aside rename. The entry is moved to a fresh aside name and its identity is
    checked there before anything is removed; a recursive remove checks each folder again as it
    holds it. A replaced entry is put back under its name (or left under the aside name, which
    `recoverAsides` finishes only for the inode its tag records), never removed.
  - *Rename onto a vault name*: a rename never replaces a folder with content, and what arrived at
    the name is checked by its identity before anything names it — `published`'s look inside the
    row's write transaction, settling's next pass. A replaced entry that arrived is moved back to the
    staging name by its identity, or stays with the publication recorded; no row names it.
  - *Make* (the staging folder and the folders below it, `confineBelow`): each folder is made and
    looked at by its plain name inside its parent held, so a parent swapped meanwhile gets nothing
    made in it; a folder this call made is taken only while it is empty when looked at, and the
    staging folder must be one this call made (`fresh`). A folder with content put at the name
    between the make and the look is refused, never written into. (New in 5.5s: before, the make
    and the look were by full path, and a sweep wrote a copy's files into a folder swapped in there.)
  - *Row write*: the row names its folder by the identity recorded when the copy was built, and every
    later reader (restore, `retire`, settling, `isRowFolder`) compares that identity. An entry
    replaced after the upsert is refused by the reader, never served as the copy.

  What each operation guarantees: on success the act reached the entry looked at and every identity
  check passed. On a replaced entry the operation throws, or settling leaves the publication
  recorded; the foreign entry is never removed (unless the vault looked at it at one of its own
  names, below) and never written, and no row or record names it. On interruption (a crash, a
  kill) the publication record (5.5n) and `recoverAsides` hold what was under way, and the
  account's next operation settles it from fresh looks.

  Trusted, named rather than closed: the vault's names are its own (5.5r), so an entry the vault
  *looked at* there that is no copy of it — a link, a file, an unknown folder — is removed by the
  identity seen; a replaced entry may be *moved* inside the account folder by a rename back (moved,
  not lost); an *empty* folder put at a name between its make and its look is taken (it cannot be
  told from the one made and holds nothing); and `accountGone` decides "not there" only on ENOENT,
  which drops records and rows whose folders are gone, never a folder. Tests:
  `NX:tests/vault-look-act.test.ts` (a copy replacing the copy, a first copy, a restore, retention
  and a clear: after every fs and store step each entry of the account folder is replaced by a
  foreign folder, the entry moved out of the vault; the foreign folder is never removed without
  being looked at, never written, never named by a row or record, after the operation and after
  the next settle; red on the copy and the first copy with the earlier `confineBelow`),
  `NX:tests/confined-ops.test.ts` (`confineBelow`: a folder with content put at the name right after
  the make, a parent swapped between its check and the make, `fresh`; each red with the earlier one).
  On Windows a held folder cannot be renamed, so fewer swaps happen there; the sweep runs on all three
  CI platforms.

## A removal claims the tree first (tree 4.7, 2026-12-13)

Decision 9 gained 4.6's rule: a tree an environment of Agent Environment still uses stays. Its read
and the removal are two steps, and a start between them lost its folder. Taken as the technical
call the roadmap recorded (option (a)): before the read, each removal creates its own claim file
in the tree's git admin folder (`<main>/.git/worktrees/<id>/agent-nexus-removal.<token>.json`),
and Agent Environment's `up`/`start` writes its record before it reads the claims and refuses with
exit 3 while one holds (or the admin folder is gone). Whichever comes second sees the first. The
admin folder goes with the tree; Nexus deletes its own file on every refusal; a claim holds for ten
minutes and no longer, and another removal's live claim refuses a second removal of the same tree.
Nexus begins the removal only within five minutes of its claim, agent-config's `apply` only while
the branch is still checked out in the claimed tree, and keeps the claim when agent-config does not
answer in time. A start that moves an environment to other folders names the ones it leaves
(`holding`). A claim Nexus cannot write keeps the tree while Agent Environment is installed. What
stays open is tree roadmap 4.8. Rejected: `git worktree lock` as the claim (agent-config's `apply`
and decision 9 refuse a locked tree, so the lock would have to go before the removal) and Nexus
taking the product's environment lock (a `plan` per project to learn the id, and a coupling to the
product's private lock files). The shared shape is in Agent Environment's contract, § Trees Agent
Nexus removes.

Amended by tree 4.8 (2026-12-13), each a technical call: a removal renews its claim's `at` every
minute while it runs, from a worker thread (the removal blocks the main thread in `spawnSync`),
writing in place without creating or following a link, so a long removal keeps it — chosen over
an `apply` that reports progress, which lands in agent-config's repository and still needs a
renewer on Nexus's side. Agent Environment reads the admin folder held as its working directory,
reached through no link from the real path of the folder holding the git directory, and checks
git's `gitdir` back-pointer names the tree; so a git directory swapped for a link, or a `.git` file
pointed at another tree's admin folder, refuses the start instead of hiding the claim. What is
trusted: the real path of that folder, resolved once (a link above it is followed, as git does).
Nexus trusts the protocol only when `status --json` names `"removal-claim"` in `capabilities`; an
older Agent Environment keeps every tree, as one that does not answer. Still open: agent-config's
`apply` takes a branch, not a folder (tree 4.8 (1), agent-config's repository).

## Not decided here

- The push passing the harness's seam (harness 2.7) — when that seam exists.
- agent-config's side (restorable `.env`, the skill's default folder, the ADR-229 amendment under
  OT1) — in the agent-config repository.
