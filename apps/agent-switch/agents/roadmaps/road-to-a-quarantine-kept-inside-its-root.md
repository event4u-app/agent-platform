---
complexity: structural
status: open
tree_pin: 54e690412
origin: fix-what-you-see
relates: []
---

# Road to a quarantine kept inside its root

> **Found by:** Agent Nexus's store-root lane (`fix/store-root-phase-2`), step 2.1 of
> Nexus's roadmap `road-to-every-store-kept-inside-its-root` (completed and archived in that change).
> Nexus confined the store guard's quarantine and hit counter below its state root.
> The guard module (`src/store-guard.ts`) must stay equal in both products
> (`tests/store-guard-twins.test.mjs`), so its file access moved into a per-product
> `src/store-guard-io.ts`. Nexus's version goes through `src/plain-dir.ts` /
> `src/plain-read.ts`. Switch's version keeps plain `fs`, because Switch has no
> such helper.

## Goal

When a folder below Switch's state root is swapped for a symlink or junction, the
store guard's quarantine appends, the drain rename, the reads and the deletes, and
the hit counter, all stay below that root. The guard module stays equal to Nexus's.

## Constraints

- One helper for both products. Do not paste a second copy of `plain-dir.ts` /
  `plain-read.ts` into Switch. They move to a shared package vendored into both,
  with a drift test (`packages/*`), or Switch takes Nexus's through the existing
  vendoring path.
- Each step lands with a test that swaps the folder for a link and asserts that
  nothing lands behind it, nothing is read through it, and nothing is removed
  through it.

## Phase 1 — Switch's guard IO

- [ ] **1.1** Give Agent Switch the confined-store helper by one of the routes in
  Constraints (a shared, vendored package with a drift test).
  open: the route is a technical choice for the lane that takes it; Nexus's
  `src/plain-dir.ts` and `src/plain-read.ts` and their tests are the source.
- [ ] **1.2** `apps/agent-switch/src/store-guard-io.ts`: quarantine append, drain
  rename, read, remove and the hit counter through the helper, as in Nexus's
  `src/store-guard-io.ts`. Tests mirror Nexus's
  `tests/store-root-phase2a.test.ts` 2.1 cases.
  blocked: needs 1.1.
