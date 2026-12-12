---
complexity: structural
status: open
origin: roadmap:process-full
relates:
  - slug: road-to-an-environment-every-tree-can-start
    relation: extends
    note: "Its Phase 10, carried here unchanged on 2026-12-12 so that roadmap can close. The owner deferred it (OQ-9); the trigger below is copied verbatim."
---

# Road to an environment on another machine

> **Source:** Phase 10 of `road-to-an-environment-every-tree-can-start.md`, moved here by a
> panel decision (10 independent voters, 9 for moving, 1 for leaving it open in place) during
> `/roadmap:process-full` on 2026-12-12. Nothing was dropped: the steps, the trigger and the
> owner's answer travel with it.

## Goal

The same environment product runs on a machine that is not the owner's laptop: first a Linux
machine over the owner's own SSH, later one managed cloud provider.

## When this starts (verbatim from the source roadmap)

- **Trigger (§ Deferred):** "stop rule 3, or the owner names an office machine (OQ-9)".
- **Stop rule 3:** "0.4 shows that eight do not fit under any engine limit the owner accepts →
  Phase 10.1 moves in front of Phase 6; no further local tuning."
- **OQ-9 (owner, 2026-12-11):** "only if Phase 0 says so (stop rule 3)".
- **State on 2026-12-12:** the reading page (`docs/evidence/environment-baseline-reading.md`)
  says stop rule 3 does not fire while Horizon is a switch. No office machine has been named.
  Not started.

Before the first step: name the credential and host trust boundary for the SSH transport, and a
stop criterion. A test against a local container standing in for the remote host is not
evidence that the real path works.

## Phase 1 — Another machine

- [ ] **1.1 The same provider on a Linux machine** reached over the owner's own SSH; trees
      arrive by Git and an explicit patch of uncommitted work, never by mounting laptop paths.
- [ ] **1.2 Lifetime and retention there** are enforced by that machine's own `sweep`.
- [ ] **1.3 A managed cloud provider**, one, chosen by demand.

## Acceptance criteria

| # | Criterion |
|---|---|
| AC-1 | An environment started on the remote machine is reached, extended, stopped and removed with the same commands as a local one. |
| AC-2 | With the laptop asleep, the remote machine still enforces lifetime and retention. |
