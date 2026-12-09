---
complexity: moderate
status: open
tree_pin: 3c91cbe92
---

# Road to a holder that waits for its supervisor

> **Source:** CI on `main`, 2026-12-08 to 2026-12-09. Two `crowd-supervise` F3-4 tests failed
> once each, in opposite directions. PR #103 has since ordered both tests against the holder's
> check instead of timing them; the product code is unchanged. `NX:` = `apps/agent-nexus/`.

## Goal

A crowd run's holder starts the runner only after its supervisor said so. A supervisor that
dies at any point before that leaves a holder that starts nothing, and `stop` ends the row.

## What the tree says (verified at 3c91cbe92)

| # | Fact | Evidence |
|---|---|---|
| F1 | The holder checks once whether its supervisor lives (`process.ppid !== supervisor`), right after writing `holder.json`, then starts the runner. Nothing ties the check to the start | `NX:src/crowd-supervise.ts:236-238` |
| F2 | The comment above the check says a reparented holder starts no runner. That holds at the instant of the check, not until the runner starts | same lines |
| F3 | The two F3-4 tests now stop the holder (SIGSTOP) before its first act, or kill the supervisor once the runner wrote its pid. Neither crash point falls between the check and the runner's start | `NX:tests/crowd-supervise.test.ts:774`, `:801` (PR #103) |
| F4 | Before PR #103, the coverage job saw a runner start although its supervisor was gone (run 48229083350, job 148050335843). That is the window in F1 | CI log |

The window is small and `stop` still finds such a runner through `holder.json`. It is a run that
goes on without its supervisor until someone stops it, which F2 says cannot happen.

## Phase 1 — A start the supervisor confirms

- [x] **1.1** A third ordered crash point in the F3-4 tests: the holder is stopped right after its
      check, then the supervisor dies. The test expects no runner. It is seen red against today's
      code before 1.2 lands.
      verify: the new test fails on `NX:src/crowd-supervise.ts` at 3c91cbe92 with "a runner started".
      done: no third test was needed. The point "holder past its check, group not published" is the
      first F3-4 test's own crash point (`runner`, now `unpublished`): the supervisor waits for
      `holder.json`, gives a runner 3 s to appear, stops the holder and dies. That test now expects
      no runner and keeps its stop assertions (stop finds the holder through `holder.json`, the host
      stays taken until then). Seen red against 3c91cbe92's code: "a runner started before its group
      was published".
- [x] **1.2** The holder starts the runner only after the supervisor writes `go` to the holder's
      stdin, which it does after it published the group. EOF or anything else on stdin before `go`
      → the holder exits without a runner. F1's check stays as a second guard.
      verify: the test from 1.1 and both existing F3-4 tests pass 50 runs in a row under
      `--experimental-test-coverage` on Linux and on macOS.
      done: holder stdin is a pipe; `go\n` is written after the group's publication, EOF on the
      not-claimed and store-failure paths. An independent review (Codex, other provider) found the
      pre-`go` wait unbounded: the holder now gives up after the planned run time. Two tests added
      from that review: a holder past its check ends by itself on EOF; a hung supervisor's holder
      gives up on its deadline. Each seen red against the code without its guard. The F3-4 tests
      (4) passed 50 runs in a row under coverage on macOS; Linux under coverage is CI's coverage job.
- [x] **1.3** The comment at F2 describes the handshake: `go`, EOF, and the ppid check as the second
      guard. No crowd contract exists under `NX:docs/contracts/`, so the comment is where it is
      written down.
      verify: the comment names all three.
      done: the holder's comment, the HOLDER docblock and the module note name `go`, EOF, the ppid
      check and the wait's deadline.

## Phase 2 — Other fixed waits on a child's result

- [x] **2.1** Look at the tests that still wait a fixed time and then assert on a child process's
      result: `NX:tests/bridge-command.test.ts:140,142`, `NX:tests/service.test.ts:146-160`. None was
      seen red in the runs read for this file. A wait that stands for an event becomes a wait on
      that event; a wait that is the point of the test stays.
      verify: each site is changed or carries a one-line reason it stays.
      done: bridge 140 waits for the turn's start; service 146 waits for the spawn and 160 polls
      until the daemon is gone. Bridge 142 and service 155 stay, each with a comment: they are the
      window in which something must NOT happen. The fake agent's turn grew from 1.5 s to 4 s so
      the 600 ms window stays inside it under load; the daemon fixtures moved into the `try`.
      Found on the way: `NX:src/host/lease.ts` created a lease file empty and then wrote it, so a
      racing reader could see no lease and give up with an error instead of LeaseHeld (full suite,
      host-lease "racing processes"). The exclusive write now links a complete file into place.

## Acceptance criteria

- **AC-1:** no runner starts for a run whose supervisor died before it said `go`.
- **AC-2:** the three F3-4 tests are green 50 times in a row on Linux under coverage and on macOS.
- **AC-3:** no existing assertion is weakened to get there.

## Surfaces

| Surface | Change |
|---|---|
| CLI text / `--json` | none: `crowd` output keeps its shape |
| Stores | none: `holder.json` keeps its fields |
| Platforms | the holder runs on macOS and Linux (`skip: posix` elsewhere); stdin EOF behaves the same on both |
| Docs | the comment at F2 (1.3) |
| Window, tray, pet, remote rpc, MCP, languages, providers, Switch bridge | needs nothing: the change is inside the supervisor and its holder |

**Way out:** none needed; the change adds no file, setting or process.
