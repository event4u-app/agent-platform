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

- [ ] **1.1 Count what `--list --json` loads:** the module count and bytes read on
      start (e.g. `--cpu-prof` or an import hook), on macOS and in a Windows CI step.
      verify: the numbers in the evidence file.
- [ ] **1.2 Load command modules on demand:** `src/index.ts` imports a command's
      module only when that command runs; `--list --json` loads only what it needs.
      verify: 1.1's count drops; `tests/cli-snapshot.test.ts` unchanged.
- [ ] **1.3 The budget holds on the slow runner:** three CI runs in a row on
      Windows · node 22.17 pass the test unchanged.
      verify: the three run links.
