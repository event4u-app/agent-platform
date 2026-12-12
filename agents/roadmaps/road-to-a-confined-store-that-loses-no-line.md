---
complexity: structural
status: open
tree_pin: d35de1d69
origin: fix-what-you-see
relates: []
---

# Road to a confined store that loses no line

> **Found by:** the read-only review of Agent Switch's quarantine lane
> (`fix/switch-quarantine-confined`, roadmap `road-to-a-quarantine-kept-inside-its-root`),
> which moved Agent Nexus's `plain-dir.ts` / `plain-read.ts` into
> `packages/app-support` so both products' store guards use them. Both findings
> were there before the move (Nexus since its store-root phases; Switch's plain
> `fs` had the first race too). They live in shared code every confined store in
> both products reaches, so they get their own change instead of riding on the move.

## Goal

A line appended to a confined file is either stored and later read, or reported
as not stored: never cut out of a file someone else already holds. And a rename
or delete through a folder swapped for a link right after its check is narrowed
as far as Node allows, with the remaining window stated where it is used.

## Phase 1 — the append that races a claim

- [ ] **1.1** `packages/app-support/src/plain-dir.ts` `appendConfined`: when the
  name was renamed inside the same confined folder between the write and the
  check after it (a re-arm claiming the quarantine file), the call cuts its
  bytes out of the claimed file and throws. A reader that already took the file
  then reads it without that line, and the writer reports "not stored" though
  the line may also have been read. Decide what the append does when the folder
  is still the one checked but the name moved (keep the bytes and report stored,
  or retry into the name), with a test that pauses between the write and the
  check through an injected hook, seen red first, in both products' guard tests.
  open: the choice between keep-and-report and retry is a technical one for the lane.

## Phase 2 — a swap between the check and the mutation

- [ ] **2.1** `renameConfined` (plain-dir.ts) and `removeConfined` (plain-read.ts)
  check the folder, then rename or remove by path; a folder swapped for a link
  in between makes the call act on the link's target. Node has no `renameat` /
  `unlinkat`. Measure what narrows the window (a descriptor of the folder held
  across the call and its identity checked after, removing only a file whose
  device and inode match what was checked) and state the remaining window in
  each function's comment. Tests swap the folder through an injected hook; the
  open-handle cases take `openHandleSkip` with its reason on Windows.
