---
complexity: moderate
status: open
tree_pin: 13fdeb7f2
---

# Road to a holder that waits for its supervisor

> **Source:** CI on `main`, 2026-12-08 to 2026-12-09. Two `crowd-supervise` tests failed on
> different runs, each once, in opposite directions. `NX:` = `apps/agent-nexus/`.

## Goal

A crowd run's holder starts the runner only after its supervisor said so. A supervisor that
dies at any point before that leaves a holder that starts nothing, and `stop` ends the row. The
two F3-4 tests then have one outcome each, on every machine and every load.

## What the tree says (verified at 13fdeb7f2)

| # | Fact | Evidence |
|---|---|---|
| F1 | The holder checks once whether its supervisor lives (`process.ppid !== supervisor`), then starts the runner. Nothing ties the check to the start | `NX:src/crowd-supervise.ts:238` |
| F2 | The supervisor's test seam `afterSpawn` can kill it right after the spawn, or once `holder.json` exists | `NX:src/crowd-supervise.ts:556`, `NX:tests/crowd-supervise.test.ts:739-753` |
| F3 | "Killed right after the spawn" failed on `coverage floor (ubuntu · node 24)`: the holder passed F1 before the supervisor died, so a runner started | run 48229083350, job 148050335843 |
| F4 | "Killed between the spawn and the publication" failed on `macos-latest · node 24`: the supervisor died before the holder reached F1, so no runner started and the test's "the runner started" waited 10 s | run 48222754589, job 148027091827 |

F3 is a product defect: a runner can start for a run whose supervisor is already gone. F4 is the
same race seen from the test's side, which expects one outcome in a window that allows both.

## Phase 1 — A start the supervisor confirms

- [ ] **1.1** The holder starts the runner only after the supervisor writes `go` to the holder's
      stdin, which it does after it published the group. EOF or anything else on stdin before `go`
      → the holder exits without a runner. F1's ppid check stays as a second guard.
      verify: "killed right after the spawn" passes 50 runs in a row under `--experimental-test-coverage`.
- [ ] **1.2** "Killed between the spawn and the publication" states the new outcome: the holder
      starts no runner, `stop` finds the holder through `holder.json` and ends it, and the host
      stays taken until then. This changes what the test expects, so the change goes through an
      independent test review first (the evaluator-independence ladder), not through the implementer.
      verify: the test passes 50 runs in a row on macOS; the review's verdict is linked here.
- [ ] **1.3** The start handshake is written down. No crowd contract exists yet, so it goes into
      the header comment of `NX:src/crowd-supervise.ts`, where the holder is described today.
      verify: the comment names `go`, EOF and the two guards.

## Phase 2 — Other fixed waits on a child's result

- [ ] **2.1** Look at the tests that wait a fixed time and then assert on a child process's result:
      `NX:tests/bridge-command.test.ts:140,142`, `NX:tests/service.test.ts:146-160`,
      `NX:tests/host-lease.test.ts:75`. None was seen red in the runs read for this file. A wait that
      stands for an event becomes a wait on that event; a wait that is the point of the test stays.
      verify: each site is changed or carries a one-line reason it stays.

## Acceptance criteria

- **AC-1:** no runner starts for a run whose supervisor died before it published the group.
- **AC-2:** both F3-4 tests are green 50 times in a row on Linux under coverage and on macOS.
- **AC-3:** no assertion is weakened without the independent review named in 1.2.

## Surfaces

| Surface | Change |
|---|---|
| CLI text / `--json` | none: `crowd` output keeps its shape |
| Stores | none: `holder.json` keeps its fields |
| Platforms | the holder runs on macOS and Linux (`skip: posix` elsewhere); stdin EOF behaves the same on both |
| Docs | the header comment of `NX:src/crowd-supervise.ts` (1.3) |
| Window, tray, pet, remote rpc, MCP, languages, providers, Switch bridge | needs nothing: the change is inside the supervisor and its holder |

**Way out:** none needed; the change adds no file, setting or process.
