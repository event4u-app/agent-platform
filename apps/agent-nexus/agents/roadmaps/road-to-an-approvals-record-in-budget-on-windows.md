---
complexity: lightweight
status: open
---

# Roadmap: an approvals record in budget on Windows

> **Source:** CI on PR #39 (2026-12-07), job `nexus / windows-latest · node 24`, run
> 47806735964 (first attempt). `NX:tests/approvals-record.test.ts` "latency: the
> interposer adds well under a few milliseconds per request" failed with "the interposer
> adds 2.478 ms per request (without 0.038 ms, with 2.516 ms)" against a 2 ms bound; the
> re-run of the same job passed, and every earlier Windows run had passed. `NX:` =
> `apps/agent-nexus/`.

## Goal

The approvals interposer adds less than 2 ms per request on every CI runner, without
raising the bound.

## What is known

| # | Finding | Evidence |
|---|---|---|
| F1 | The test takes the best of three series after a warm-up, so one slow sample does not decide it; the miss was 0.48 ms over the bound. | `NX:tests/approvals-record.test.ts` |
| F2 | Without the interposer a request costs 0.038 ms; the added cost is the record write (line under the file lock, rotation check). File writes and locks cost more on Windows. | the failing assertion's numbers |

## Phase 1 — Measure, then cut

- [ ] **1.1 Where the 2.5 ms go:** time the lock, the append and the rotation check
      separately on a Windows runner (a CI step that prints, never asserts).
      verify: the split in the run log, linked here.
      evidence 2026-12-07 (lane swarm): the write is already off the request path — `appendApproval` checks the store guard and queues the line; `flushApprovals` writes a tick's lines under one lock after the tick (`NX:src/approvals-record.ts` `queueLine`, `appendLines`, `setImmediate(flushApprovals)`). The print step exists now as a test that prints and never asserts: `NX:tests/approvals-record-timing.test.ts` (diagnostic line "approvals timing on <platform> …": guard, lock, stat, append, lockedLine, requestPath per call over 200), so every runner, Windows included, prints the split in `npm test`'s output with no workflow change. macOS (node 26.7): guard 0.005 ms, lock 0.303 ms, stat 0.004 ms, append 0.131 ms, lockedLine 0.583 ms, requestPath 0.005 ms — the lock dominates, and it is no longer paid per request. Open: the Windows numbers come from the next CI run of this PR; whether 1.1 closes or is superseded by the earlier change is the owner's call.
- [ ] **1.2 Take the write off the request path** where the split shows it dominates (for
      example append without a lock per line when one process owns the file, or batch the
      lines of one turn), keeping "each line passes the store guard" and the rotation rule.
      verify: the test unchanged and green on Windows in three runs in a row.
      blocked: needs three green Windows CI runs in a row; the write already left the request path, so what remains is the evidence.
