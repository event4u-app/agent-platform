---
complexity: structural
status: open
tree_pin: 950756624
---

# Roadmap: CI that runs what a change can break

> **Source:** owner, 2026-12-07: "Das alles dauert mir viel zu lange. […] Ich
> möchte so wenig Tests wie möglich laufen lassen, aber so viele wie nötig. […]
> Arbeiten an Nexus brauchen keine Runner in AC. […] NPM & Co liefern da sogar
> eine Art Graph. Und wir haben ja auch bereits Graphen dank AC" — then chose
> "A und B jetzt umsetzen, C als Roadmap anlegen".

## Goal

A pull request waits only for the checks its change can break, on the
platforms where it can break them. The push to main and the nightly run still
check everything everywhere, so a narrowed PR is never the last word.

## Facts (2026-12-07)

| # | Fact | Evidence |
|---|---|---|
| F1 | Wall time is queue time, not test time: a Nexus-only run took 33 min while its longest job took 8 min; macOS jobs waited up to 30 min to start. | runs 47811702595, 47821224970, 47831609791 (`gh run view --json jobs`) |
| F2 | One selected product started 6 macOS and 5 Windows jobs per PR. | `module-ci.yml` before this roadmap |
| F3 | `ci.yml` had no `concurrency`: every push to a PR left its older run holding runners. | `ci.yml` before this roadmap |
| F4 | `packages/harness`, `docs/contracts/*.md` and `tests/contract/*` selected every product, agent-config included: the 56-minute run 47831609791. | its "affected products" log |
| F5 | No Rust cache outside `release.yml`; `cargo-audit` was compiled on every run. | `module-ci.yml` before this roadmap |
| F6 | The unit tests of `packages/harness`, `agent-core`, `agent-sdk` and `secret-guard` run in no CI job; only the root parity and vendor tests read them. | `git grep "packages/" .github/workflows` |
| F7 | agent-config's own CI (`config-tests.yml`, many `macos-26` shards) is derived from AC's repository and edited there until cutover 6.2. | `scripts/port-config-workflows.mjs`, `AGENTS.md` |

## Decision

- **Platforms by change, not by habit.** A PR runs on Linux unless it changes
  Rust or its lockfile, a shell script, the toolchain or the workflows, or adds
  a line of product code that spawns a process, kills one, or touches real
  paths, line endings, the home folder or services
  (`scripts/affected-products.mjs`, `needsAllPlatforms`). Tests and scripts are
  not read for this: their breakage still turns the push to main red.
- **The push to main, the nightly run and a manual run always use every
  platform.** That is the safety net for a PR the selection judged wrongly.
- **What would change it:** a platform failure on main that its PR ran on Linux
  only → add the construct to `PLATFORM_LINE` or `PLATFORM_PATHS` with a test.
  More than one such miss a month → turn the default around (every platform
  unless the change is provably platform-free).

## Phase 1 — lanes (this PR)

- [x] **1.1 Cancel superseded PR runs:** `concurrency` in `ci.yml`, keyed by the
  PR number; main, nightly and manual runs are groups of one.
- [x] **1.2 Edges for the shared packages:** `agent-nexus` declares `harness`,
  `agent-core`, `agent-sdk`, `secret-guard`; `agent-switch` declares
  `secret-guard`. A package change selects its carriers, never agent-config.
- [x] **1.3 Shared paths by owner:** `docs/**/*.md` selects nothing,
  `tests/contract/**` selects Nexus and Switch.
- [x] **1.4 Platform lane:** `full-platforms` output; the `platform` job, the
  module test matrix, the relay and the Tauri shell run on Linux only unless it
  is true. Replayed on the last 15 merged PRs: 4 Linux-only, the other 11 for a
  named reason (workflows 5, Rust 2, lockfile 1, process calls 3).
- [x] **1.5 GUI split:** web side (tests, types, bundle) on Linux always; the
  Tauri shell compiles and tests on Linux always (webkit, appindicator), on
  macOS and Windows when every platform runs.
- [x] **1.6 Coverage floor on Linux.** If a floor fails on Linux only because
  of platform branches, lower nothing: move the job back to macOS.
- [x] **1.7 Caches:** `Swatinem/rust-cache` for the relay and the Tauri shell;
  `cargo-audit` prebuilt via `taiki-e/install-action`.

## Phase 2 — tests by file (step C)

- [x] **2.1 Import graph per product:** one script that maps each test file of
  Nexus and Switch (`node --test`, Vitest in `gui/`) to the source files it
  reaches, from the TypeScript import graph. Compare with AC's code graph
  (`code-graph`) before writing a second one; take the one that answers in under
  10 s on the whole product.
  done: `scripts/select-tests.mjs` (`buildGraph`, `reachAll`). AC's graph was
  compared first: `code-graph build` takes ~5 s on Nexus, but `tests-for
  src/git-facts.ts` returns the 4 tests that import it directly, while 15 source
  files import it; it has no transitive answer and would need AC's CLI built in
  CI. The root script scans imports by regex (an extra edge is safe, a missed
  one is not) and builds each suite in 20–160 ms. A test whose closure spawns
  node (`process.execPath`), loads a computed module, reads files from its test
  side or has an import it cannot resolve is *reach-all*: it runs on every
  product change (Nexus node 233/286, Switch node 62/88, both GUIs 13 %).
  Tests: `tests/select-tests.test.mjs`.
- [x] **2.2 Selected test run on PRs:** the Linux lane runs only the test files
  whose closure contains a changed file; a change to a shared helper, a fixture,
  `package.json` or the test runner runs them all.
  done: the changes job writes `tests` (`select-tests.mjs --base`), the module
  test job runs `select-tests.mjs --run node`. Everything runs for root tooling
  (`package.json`, lockfile, `scripts/`, `.github/`, `tests/`, `packages/`), a
  vendored copy, any `package.json`/`tsconfig*`/vite config, the isolate import
  or vitest setup, a deleted file, a file of another product, a non-code product
  file, and any configuration the script does not recognise. The product's own
  notes (`agents/`, top-level `*.md`) run the reach-all tests only; a test
  checks no product source finds them from its own location. The coverage floor
  is measured on a full suite only, so a narrowed PR leaves it to main and the
  night. Tests: `tests/select-tests.test.mjs`, `tests/workflows.test.mjs`.
- [x] **2.3 Nightly comparison:** the nightly run records which tests failed;
  a failure in a test a PR selection skipped since the last green night is
  reported as a selection miss with the PR named.
  done: the nightly run keeps a JUnit file per suite (both Linux node legs, the
  GUI job); the "Platform result" job, after its verdict, runs
  `scripts/selection-misses.mjs` over the PRs merged since the last green night,
  recomputes each PR's selection with tonight's graph, and warns per test that
  selection would skip. No report at all is said as such, never as a clean
  night. Proof that a miss is caught: the end-to-end test in
  `tests/selection-misses.test.mjs` (PR #7's selection skips the failed test →
  named; a squash PR that ran all → not named). Not covered: a failure only on
  macOS or Windows (a platform question, not a selection one) and package suites.
- [x] **2.4 Vitest:** `vitest related` (or `--changed`) for `gui/` behind the
  same rule.
  done: `select-tests.mjs --run gui` passes the selected files to `vitest run`.
  Not `vitest related`: it follows imports only, so it would skip tests that
  read sources as text (`i18n/lint.test.ts` reads every `.tsx`); the same graph
  and reach-all rule as the node suite decide instead.

## Phase 3 — gaps found on the way

- [x] **3.1 Package unit tests in CI (F6):** run `pnpm test` of each
  `packages/*` project in the product job that carries it, selected by the
  edges from 1.2.
  done: every package's tests already ran in the platform job since 8c55f0a0d;
  they now run by selection (`select-tests.mjs --run packages`): a changed
  package and the packages that depend on it, everything for shared tooling or
  a full run. They stay in the platform job (under a second each), so no
  product job grows. Tests: `tests/select-tests.test.mjs`.
- [x] **3.2 agent-config's macOS shards (F7):** the narrowing already existed
  (`platform-scope` job, `src/scripts/ci_platform_scope.ts`), but has been dead
  since 2026-12-01: the job runs the script on plain node, which cannot resolve
  its new `./_lib/git_env.js` import, so it crashed (`ERR_MODULE_NOT_FOUND`) and
  every PR fell back to the full macOS matrix — in AC (run 47755403715) and here
  (PR #44's "Platform scope" job). Fixed in `event4u-app/agent-config` #3082 with
  a test over every plain-node workflow script's imports; arrives here by
  catch-up.
- [x] **3.4 agent-config's "Sync + Generate Tools Consistency" is red on
  main:** the 104 cross-pack links in its log are a warning at baseline; the
  red step is `lint_canonical_terms`, whose baseline had not moved for 57 days
  (limit 56) — nightly run 47810571570, PR #44's run 47847945451. AC reaffirmed
  it on 2026-12-07 (c315f9b209); arrives here by the same catch-up.
- [x] **3.3 Merge queue:** evaluate GitHub's merge queue for `main`, so the full
  platform run happens once per merge group instead of once per push to main.
  done: evaluation in `docs/evidence/merge-queue-2026-12-08.md` — not now:
  `main` has no required check, and a full group run waits for macOS runners
  (first macOS job 78 min after start in run 47979000451), which would make
  macOS gate every merge. Turning it on, or the cheaper "coalesce pushes to
  main" option there, is the owner's call (a repository setting).

## Risks

- A platform bug in code the line rules do not recognise lands on main and is
  caught there or at night, not in its PR. Mitigation: the "what would change
  it" rule above.
- The Linux Tauri leg needs system packages; an Ubuntu image change can break
  it independently of the code.
