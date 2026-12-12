---
complexity: structural
status: open
tree_pin: 9dda31fb6
origin: fix-what-you-see
relates: []
---

# Road to every store kept inside its root

> **Found by:** the clips-confinement lane (branch `fix/clips-confinement`). It
> routed the clip store, the bridge inbox (every kind), pending approvals,
> MCP proposals, screenshot asks and handoff briefs through `src/plain-dir.ts`
> (`confineDir` / `writeConfined` / `stillConfined`). A read-only sweep of
> `src/` and an independent review of that diff found the writers and reads
> below, which the lane left because each is larger than one call site.
> Pins: `main@9dda31fb6`; paths are under `apps/agent-nexus/`.

## Goal

User content kept below the state root (or a profile's config folder) stays
there when a folder below the root is swapped for a symlink or junction: no
write, read, delete or lock leaves it. Each step lands with a test that swaps
the folder for a link and asserts nothing lands, is read or is removed behind
it (open-file swaps skipped on Windows with the reason).

## Constraints (acceptance floor)

- One helper: `src/plain-dir.ts`. A step that needs append, exclusive create or
  a copied tree adds that to the helper with its own tests, never a copy of it.
- A refused write throws with the folder named; a read through a link returns
  nothing; a delete through a link deletes nothing.

## Phase 1 — Single writers

- [x] **1.1** `src/bridge/attachments.ts:74,78` — staged attachments (images,
  file bytes) under `attachments/<sha>/`; needs exclusive create under
  `writeConfined` (keep the EEXIST + hash compare).
  done (2026-12-12): staged through `confineDir` + `writeConfined({ exclusive })`; the EEXIST
  compare reads the planted name without following a link; `cleanStaging` sweeps through
  `confineBelow` / `removeConfined` and skips a linked folder. Helper: `exclusive`, `{ copyOf }`,
  `appendConfined`, `renameConfined`, `removeConfined`, `confineBelow`, `copyTreeConfined` in
  `src/plain-dir.ts`, pinned by `tests/confined-ops.test.ts` (15 cases). Tests: `tests/store-root-phase1.test.ts` 1.1 (5).
- [x] **1.2** `src/carry.ts:239,248` — the carry-over note; folder and leaf are
  checked, the parents above `<cfg>/.agent-switch/handoff` are not.
  done (2026-12-12): `.agent-switch` and `handoff` are confined from the config folder and
  checked again once the note is open. Tests: `tests/store-root-phase1.test.ts` 1.2 (2), `tests/carry.test.ts`.
- [x] **1.3** `src/desktop-sessions.ts:207-209` — the Desktop session record
  copied with `COPYFILE_EXCL`.
  done (2026-12-12): every folder below the window's folder confined; exclusive confined copy.
  Tests: `tests/store-root-phase1.test.ts` 1.3 (2).
- [x] **1.4** `src/share.ts:162,401` — prompt history backup and unshare copy in
  `<cfg>/`.
  done (2026-12-12): backup via `renameConfined`; the merge publishes through `writeConfined`
  (a fresh temp name, no fixed `.agent-switch-merge` to plant a link at) and refuses a linked
  history; the unshare copy is an exclusive confined copy, retried and reported when it fails;
  the manifest is not read through a link, names only plain entries and is written confined.
  Tests: `tests/store-root-phase1.test.ts` 1.4 (6), `tests/share.test.ts`.
- [x] **1.5** `src/sessions.ts:1136-1140` — Codex rollout copied into a nested
  date path.
  done (2026-12-12): date folders confined below the target home; exclusive confined copy.
  Tests: `tests/store-root-phase1.test.ts` 1.5 (3).

## Phase 2 — Appends, trees and bulk moves

- [ ] **2.1** `src/store-guard.ts:117-119,214` — quarantine appends of guarded
  writes (needs a confined append-open).
- [ ] **2.2** `src/commands/diff.ts:491-576` — the undo slot (about five sites).
- [ ] **2.3** `src/commands/shelf.ts:97-109` — shelved files and their message.
- [ ] **2.4** `src/swarm-bundle.ts:~200-212` — bundle tree when it falls back to
  the state root.
- [ ] **2.5** `src/library.ts:227-266` — vault copies of transcripts.
- [ ] **2.6** `src/sessions.ts:701-723,791-907` — transfer, trash and restore.
- [ ] **2.7** `src/files/journal.ts:128-154`, `src/files/ops.ts:880` — file
  journal pre-images and pending writes.
- [ ] **2.8** `src/commands/profiles.ts:541-545`, `src/profiles.ts:713,845-846`
  — profile import, rename and the legacy-layout move.

## Phase 3 — Reads, deletes and locks the review found

- [x] **3.1** `src/bridge/inbox.ts:287,329` — the bridge poller lists, claims,
  acks and removes through the chat folder by path; a linked folder lets it
  apply a request planted elsewhere (review finding 3).
  done: `drainInbox` finds the chat folder with `existingConfined` (`src/plain-read.ts`, never created) and re-checks it before each claim, after each read, around the ack (`writeConfined`) and before each delete; `readAck`, `dropAck`, `withdrawRequest` read and delete only there. Tests `tests/bridge-inbox.test.ts` "store-root 3.1: …" (linked chat folder, linked `bridge/`, folder swapped mid-drain, ack behind a link), each seen red first.
- [x] **3.2** `src/bridge/pending.ts:80`, `src/link/proposals.ts:166`,
  `src/link/shots.ts:146,223` — reads after the one check (or with none) can
  surface records from behind a link; `ShotStore.list()` chmods the unconfined
  folder (review finding 6).
  done: `readPending`, `ProposalStore` and `ShotStore` list and read through `listConfined` / `readConfinedText` (lstat + O_NOFOLLOW open + same inode + folder re-checked after the read) in the folder held under the lock or found by `existingStore` (never created); `ShotStore` tightens its folder by `chmodConfined` (fchmod on a descriptor matched by device and inode). Tests `tests/confined-write-more.test.ts` and `tests/confined-write.test.ts` "store-root 3.2: …", `tests/plain-read.test.ts`, each seen red first.
- [x] **3.3** `src/link/proposals.ts:149`, `src/link/shots.ts:159` — the file
  lock is made and released by path; a store moved while locked can release
  another writer's lock (review finding 5).
  done: `withConfinedLock` (`src/plain-read.ts`) keeps `withFileLockSync`'s `<dir>/<name>.lock` protocol, makes the lock only while the folder is the one checked (taken back when it changed during the mkdir) and releases it only while the folder is unchanged and the lock is the one it made; every retry path is bounded by the deadline. Tests `tests/confined-write-more.test.ts` "store-root 3.3: …", `tests/plain-read.test.ts` "withConfinedLock: …", seen red first.
- [x] **3.4** `src/commands/bridge.ts:~574,~773` — `writePending` in the
  approvals callbacks now throws on a linked folder; decide log-and-continue.
  done: decided log and continue (technical, lane storeB): `pendingKeeper` in `src/commands/bridge.ts` wraps all five `writePending` / `clearPending` calls; a refusal goes to the debug log and once per bridge process to stderr naming the folder, the approval keeps reaching the chat, nothing lands behind the link. Test `tests/bridge-command.test.ts` "3.4 bridge: …", seen red first.
- [x] **3.5** `src/handoff.ts:254`, `src/commands/takeover.ts:169`,
  `src/commands/library.ts:617` — a linked handoff folder now refuses, which
  also stops `--print-only` and resume preflight that write nothing; decide
  whether those paths may skip the brief instead (review finding 7).
  done: decided skip (technical, lane storeB): `sweepBriefs` sweeps nothing behind a link and creates nothing; `handoff extract --print-only` prints the brief and says in one stderr line the folder was skipped; the resume preflight plans with `briefPathFor` (creates nothing), says the brief is skipped and refuses `--yes` before any step runs; writing a brief still refuses with the folder named. Tests `tests/handoff.test.ts` "3.5 …", seen red first.
