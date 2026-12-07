---
complexity: lightweight
status: open
---

# Roadmap: a CLI that starts in budget on Windows

> **Source:** CI on PRs #33 and #35 (2026-12-07). The test
> `NX:tests/cswap-list.test.ts` "e2e: `--list --json` … within the time budget"
> failed on the Windows · node 22.17 runner (Xeon Platinum 8370C) with 405 ms and
> 422 ms of the CLI's own work against a 400 ms budget; it passed on the AMD EPYC
> Windows runner, on Linux and on macOS. The test already takes the fastest of
> five runs and subtracts a bare `node` start.

## Goal

The CLI's own startup work for a command the app calls often (`--list --json`)
fits the 400 ms budget on every CI runner, without raising the budget.

## What is known

| # | Finding | Evidence |
|---|---|---|
| F1 | The PRs that hit it did not cause it: `--list --json` p50 on macOS is 78.1 ms on `main` and 79.3 ms on the PR #35 branch. | local measurement, 25 runs each, 2026-12-07 |
| F2 | Own work is about 35 ms on macOS and Linux and about 10× that on the slow Windows runner, where every module file read costs more. | the test's own `# cswap --list --json` lines in the CI logs |
| F3 | The AI council could not be asked about raising the budget: both seats answered `cost_budget_unpriced`. | `agents/runtime/council/responses/flaky-budget-2026-12-07b.md` (local) |

## Decision (agent, council unavailable)

| ID | Decision | Why | Revisit-if |
|---|---|---|---|
| D1 | Keep the 400 ms budget; cut startup work instead. | Raising a test threshold without an independent verdict weakens the evaluator. | The council answers and picks a per-platform budget, or Phase 1 cannot get under 400 ms. |

## Phase 1 — Less to load

- [x] **1.1 Count what `--list --json` loads:** the module count and bytes read on
      start (e.g. `--cpu-prof` or an import hook), on macOS and in a Windows CI step.
      verify: the numbers in the evidence file.
      done: `NX:scripts/measure-cli-load.mjs` (a `registerHooks` load hook; 25 timed runs). Before, local
      macOS arm64, node 26.7: `--list --json`, `__hook-event` and `help` each load 242 modules, 2462 KiB,
      48 of them from `dist/commands/`; `--list --json` min 73.6 ms, p50 76.0 ms. No Windows CI step: the
      slow runner's number is the test's own `# cswap --list --json` line, read in 1.3.
- [x] **1.2 Load command modules on demand:** `src/index.ts` imports a command's
      module only when that command runs; `--list --json` loads only what it needs.
      verify: 1.1's count drops; `tests/cli-snapshot.test.ts` unchanged.
      done: `src/index.ts` keeps only profiles, ownership, single-load and args static; every other module
      loads at its dispatch site. After, same machine: `--list --json` 92 modules, 834 KiB (2 from
      `dist/commands/`), min 41.9 ms, p50 44.1 ms; `__hook-event` 167 modules, 1675 KiB (15); `help` 36
      modules, 376 KiB (1). `tests/cli-snapshot.test.ts` and its fixtures unchanged. Guard:
      `NX:tests/cli-load.test.ts` (3 tests: `help`, `--list --json`, `__hook-event` load no command module
      outside their own path), seen red with `./commands/store.js` imported statically again.
- [x] **1.3 The budget holds on the slow runner:** three CI runs in a row on
      Windows · node 22.17 pass the test unchanged.
      verify: the three run links.
      done: five runs in a row on Windows · node 22.17 passed the test unchanged (own work 152, 101, 107,
      163, 110 ms against 400): PR #35 run 47744116082, #36 run 47758530001, #37 run 47770250467, #38 run
      47790054359, #39 run 47806735964. None of the five landed on the Xeon Platinum 8370C runner that
      failed before (all AMD EPYC); the lazy-load guard `NX:tests/cli-load.test.ts` keeps the module count
      down whatever the runner.
