---
complexity: lightweight
status: open
origin: ci-red
---

# Road to locks that wait out a Windows delete

> **Source:** CI, PR #228, job `environment (windows-latest)` of run 49649944489
> (2026-12-15): `apps/agent-environment/tests/slots.test.ts` "eight processes
> reserving at once get eight distinct slots" failed with
> `EPERM: operation not permitted, open '…\home\slots.lock'`.

## Why

A create-exclusive open (`flag: "wx"`) of a file that another process is
deleting fails on Windows with `EPERM` (sometimes `EACCES`), not `EEXIST`. A
lock loop that only treats `EEXIST` as "held" throws instead of waiting, so
two processes racing for the same lock crash one of them. `withLock` in
`apps/agent-environment/src/home.ts` was fixed in the change that adds this
file (it now waits out `EPERM`/`EACCES` on win32 until its deadline).

The same construct, `code !== "EEXIST") throw`, sits at 14 more sites
(search of 2026-12-16, excluding vendored copies and apps/agent-config).
Some are `mkdir` calls or one-shot creates, where a delete race cannot
happen; the lock loops among them can fail the same way.

## Phase 1 — every lock loop waits

- [ ] 1.1 Classify each site below as **lock loop** (create-exclusive file
  another process deletes) or **not a lock** (mkdir, one-shot create), with one
  line of evidence each:
  `apps/agent-environment/src/supervisor.ts:50`,
  `apps/agent-environment/src/tree-writes.ts:229`,
  `apps/agent-nexus/src/agent-seat.ts:242`,
  `apps/agent-nexus/src/bridge/attachments.ts:84`,
  `apps/agent-nexus/src/claude-settings.ts:275`,
  `apps/agent-nexus/src/clips/settings.ts:106`,
  `apps/agent-nexus/src/crowd-runs.ts:399`,
  `apps/agent-nexus/src/crowd-runs.ts:554`,
  `apps/agent-nexus/src/remote.ts:237`,
  `apps/agent-nexus/src/start-choice.ts:522`,
  `apps/agent-space/src/store.ts:282`,
  `apps/agent-switch/src/claude-settings.ts:275`,
  `packages/accounts/src/locks.ts:51`,
  `packages/app-support/src/plain-dir.ts:422`,
  `packages/app-support/src/plain-read.ts:163`.
- [ ] 1.2 For every lock loop: one shared helper (in `packages/app-support`,
  vendored per the drift tests) that treats win32 `EPERM`/`EACCES` on a
  create-exclusive open as "being released, wait"; replace the per-site checks
  with it. A concurrency test per lock that runs on the Windows CI rows.
- [ ] 1.3 Move `withLock` in `apps/agent-environment/src/home.ts` onto the
  same helper, so the fix exists once.

**Done when:** every lock loop above waits out a Windows delete, each with a
concurrency test on the Windows rows, and the search finds no lock loop that
throws on `EPERM`.
