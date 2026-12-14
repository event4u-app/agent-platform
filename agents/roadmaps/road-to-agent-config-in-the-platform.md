---
complexity: structural
status: open
tree_pin: 69c2533
---

# Roadmap: agent-config in the platform

> **Source:** `agents/tmp.old/inbox-2026-12-a/` (owner transcript of
> 2026-11-30/12-01 with two supplied plan series and a tool comparison).
> Owner, 2026-12-01: "Agent Platform wird das Monorepo um alles", the shared
> Node base "spricht eigentlich dafür", "zentrale Theme Engine", Nx "direkt
> damit beginnen"; invocation of the same day: plan the switch so it runs in
> one go, PRs created and merged in between, questions answered by council or
> arena.
>
> **Arrivals:** 1 — `inbox-2026-12-d/m4` (2026-12-04): branch rules as a file
> compared with GitHub, step 1.7 (from
> `apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md`).
>
> **Pins:** `event4u-app/agent-platform` `main@69c2533`,
> `event4u-app/agent-config` `main@ad6633bfb`. `AC:` and `PL:` prefix
> `file:line` at those pins.

## Goal

`event4u-app/agent-config` (AC) lives in this repository as
`apps/agent-config/`, with its history, its tags as `legacy/config/*`, its
tracked `agents/` tree and the same npm tarball. The platform gets one base
first: pnpm, Node 24 for build and CI, Nx as the task runner, CI that runs
only the products a change touches behind one always-running result, and one
theme package for every GUI.

Until the cutover the AC repository stays the only writer of AC: the
platform re-imports it by a repeatable catch-up. The cutover (publishing from
here, freezing the old repository, reducing it to a channel repository) is
the owner's step, named object by object in Phase 6.

## What the trees say (verified 2026-12-01)

| # | Finding | Evidence |
|---|---|---|
| A1 | Copied unchanged into `apps/agent-config/` of a fresh repository, AC typechecks, passes the same 3,661 tests and packs the same file list; of 323 CI gates, 3 abort and 2 silently differ (a ratchet does not run), and 1 diff gate silently scans nothing. | probe of 2026-12-01: `check-suppression-hygiene`, `check-preamble-payload`, `check-estate-count` abort; `check-continuity-surface` ("the ratchet did not run"), `lint-tickets` differ; `check-test-delta` scans 0 |
| A2 | Root cause class: 122 `git diff --name-only/--name-status` calls without `--relative`, 113 `git show <ref>:<path>` calls with AC-root paths, 13 executable `--show-toplevel` uses, `prepare` tests `[ -d .git ]`, `scripts-run` execs `$DIR/node_modules/.bin/tsx`. | `git grep` in AC; `AC:src/scripts/ci_mirror.ts:643`; `AC:src/scripts/install-hooks.sh:27-32`; `AC:package.json` `prepare` |
| A3 | AC's release counts commits with no pathspec and tags bare `x.y.z`: in this repository every Switch or Nexus commit would bump AC and enter its changelog. | `AC:src/scripts/release.ts` `commits_since`, `latest_tag`; `AC:src/scripts/_lib/changelog_eras.ts:559` |
| A4 | This repository's `.gitignore` would drop 5,162 of AC's tracked files on add, among them 3,622 evidence files 130 AC scripts read and the npm-shipped `agents/templates/*.example`. | `git ls-files -ci --exclude-from=PL:.gitignore` in the probe; `PL:.gitignore:229-250` |
| A5 | AC has 36 workflows (8,937 lines, 139 `paths:` entries); `release.yml` and `publish-npm.yml` collide with ours. npm Trusted Publishing is bound to AC's repository and workflow file. | `AC:.github/workflows/`; `AC:.github/workflows/publish-npm.yml` |
| A6 | The Claude marketplace file, the Gemini extension, `.augment-plugin/`, `glama.json` and `setup.sh` must sit at the root of the repository users name. | `AC:.claude-plugin/marketplace.json`; `AC:gemini-extension.json`; `AC:setup.sh:12`; `AC:README.md:31` |
| A7 | AC is written daily by several sessions (36 non-merge commits on `main` in two days). | `git log origin/main --since='2 days ago' --no-merges` |
| P1 | Here, pnpm 10 installs and every suite stays green (Switch 1,067/1,080, Nexus 2,033/2,051, both GUIs, root tests); no undeclared import; esbuild needs `onlyBuiltDependencies`. Five lockfiles exist today. | probe of 2026-12-01 |
| P2 | `scripts/sync-line.mjs` is bound to one source repository, two lines and one tag prefix; its repo-wide list strips `package-lock.json` and `.github/workflows`. | `PL:scripts/sync-line.mjs` top constants |
| P3 | `check-boundaries.mjs` checks Switch only; `check-identity.mjs` reads a Tauri config for every product; `test-isolated.mjs` isolates Switch/Nexus state only. | `PL:scripts/check-boundaries.mjs:15`; `PL:scripts/check-identity.mjs:31` |
| P4 | CI always runs both products; `main` has no branch protection and no ruleset. Node 20 (EOL 2026-04-30) is in the test matrix and in `engines`. | `PL:.github/workflows/ci.yml:3-6`; `gh api …/branches/main/protection` → 404 |
| P5 | Design tokens: Nexus vendors AC's token JSON by hand (2 description lines differ, values equal); Switch has no generator; AC's `tokens/build-as.mjs:32` reads a sibling checkout path. | `PL:apps/agent-nexus/scripts/design-tokens.mjs:5-9`; `cmp` |
| P6 | Nx 24 and Turborepo were measured equal at package level; Nx also models the Rust relay (no `package.json`); an Nx sub-project without a declared edge selects too little. AC measured its own fine-grained test selection as unsafe (15 of 19 later-red suites not selected) and runs the full Linux suite on every PR. | inbox comparison M6–M9; `AC:docs/contracts/ci-test-selection.md:46-62` |

## Decisions

Answered on 2026-12-01 by an arena of five independent seats (four of the
Claude family, one Codex) and one council seat (OpenAI; the Anthropic seat
failed with an invalid API key). Unanimous unless noted.

| Id | Question | Answer |
|---|---|---|
| E1 | Does AC move into this repository? | **Owner, 2026-12-01:** yes (Source). Replaces "agent-config stays its own repository" in `road-to-one-platform-repo.md`. |
| D1 | Order of fixes and import | Fix AC's root assumptions **in the AC repository first**, layout-neutral, proven by a nested-checkout gate there; then import. The catch-up carries them. |
| D2 | Workspace and lockfile until the cutover | AC stays **outside** the pnpm workspace with its own npm lockfile while the AC repository is the writer; one lockfile after the cutover (6.5). |
| D3 | Base switches | **Separate PRs, merged in sequence:** pnpm, then Node, then Nx (3 of 5 seats; 2 put Node first). Build and CI on Node 24, test floor 22.14, `engines >=22.14`. Nx is a runner only: targets call the existing scripts; no plugins, generators, cloud or Nx Release.<br>Raised to 22.17 on 2026-12-01: Nexus' guarded reads (lstat/fstat dev+ino in `apps/agent-nexus/src/lineage.ts`, `src/bridge/inbox.ts`) fail on Windows before libuv 1.51 (Node 22.17); PR #11 CI. |
| D4 | Test selection | Across product boundaries yes; **inside AC no** (A1/P6): an affected AC runs its own selection as today. |
| D5 | AC's `agents/` tree | **Kept tracked** under `apps/agent-config/agents/`; R18 governs the platform's own `agents/` only. A test pins the count. |
| D6 | Cutover steps | Publishing binding, writer freeze and the channel-repository reduction go to the **owner as one confirmation** naming each object; the agent prepares them. |
| D7 | Required check | The agent builds "Platform result" and proves it red and green; **the owner** makes it required (5 seats; the council seat dissented: set it in-run). |
| D8 | Orchestration (roles, spawn, cross-product contracts) | **Not in this roadmap.** Its two source plans disagree on where it runs; that is decided in its own roadmap after the cutover. |

## Phase 0 — Baselines

- [x] **0.1 Record what must not change**: tarball file lists and sizes of
      Switch and Nexus (`npm pack --dry-run --json`), AC's at `ad6633bfb`, and
      the nested-gate table of A1.
      verify: the values stand at this step with the command used.
      Recorded 2026-12-01: Switch 2.14.3 91 files 285,495 B (list sha1 8e46b05b58d1); Nexus 2.12.0 190 files 575,605 B (74d502f4e7f1); AC 20.11.0 at ad6633bfb 4,062 files 14,879,898 B with `--ignore-scripts` (6d6c34691fcd); command `npm pack --dry-run --json`, sorted `files[].path`, `shasum`. Nested gates: 3 abort, 2 differ, 1 empty (A1).

## Phase 1 — One base for the platform (three PRs, then two)

- [x] **1.1 pnpm** (D3): `pnpm-workspace.yaml` with `apps/*`, `apps/*/gui`,
      `apps/*/starlight`, `packages/*` and `onlyBuiltDependencies`;
      `packageManager`; one `pnpm-lock.yaml` replaces the five lockfiles;
      workflows, Taskfiles, `tests/taskfiles.test.mjs`,
      `tests/workflows.test.mjs`, `apps/*/scripts/release.mjs`,
      `tauri.conf.json` and `sync-line.mjs` follow. `npm publish` stays (OIDC);
      what users type stays `npm`.
      verify: `pnpm install --frozen-lockfile` and every suite green in CI;
      both tarball lists equal 0.1; Switch's tarball has no `dependencies` key
      and no `workspace:`.
      Done in #10: one pnpm-lock.yaml, tarball lists equal 0.1.
- [x] **1.2 Node** (D3): `.node-version` 24; build jobs on 24, test matrix 22.17
      and 24; root and Nexus `engines >=22.17`. Switch keeps `>=20` until the
      bridge release `X` (`road-to-one-platform-repo.md` 3.2).
      verify: CI green on 22.17 and 24; no job on 20.
      Done in #11: build on 24, test 22.17 and 24; floor 22.17 (D3 note).
- [x] **1.3 Nx as runner** (D3): `nx` pinned as root devDependency, `nx.json`
      without plugins; projects per product part (Switch CLI and GUI, Nexus
      CLI, GUI and relay, docs); targets call the existing scripts; tags come
      from `scripts/products.mjs`.
      verify: `nx show projects` lists them; a checked-in graph snapshot and a
      test that goes red when the graph changes unnoticed.
      Done in #12: nx 24.1.0, 7 projects, declared edges, graph snapshot test.
- [x] **1.4 A registry for every product** (P3): entries carry `kind`
      (`tauri`/`cli`), `dir`, `tagPrefix`, `npm`; `check-identity` reads Tauri
      config only for `tauri`; `check-boundaries` checks every product, `.rs`
      and `.css` included; `release-target` names prefixes from the registry;
      `test-isolated` isolates per product.
      verify: a fixture third `cli` product passes identity and release-target
      with no script change; planted imports between products, either way,
      turn the gate red.
      Done in #13: kind/dir/tagPrefix/npm, boundaries across all products incl.
      .rs/.css, fixture third product.
- [x] **1.5 CI by product, one result** (D4): a job computes affected products
      with Nx against the merge base; root files, lockfile, workflows and
      unknown paths select everything; an always-running `Platform result`
      fails unless every selected job passed.
      verify: a Switch-only PR starts 0 Nexus jobs and the reverse; a docs-only
      PR ends green; a throwaway PR with a planted failing test ends red
      (closed, not merged).
      Done in #15: changes job, affected-products, Platform result, nightly; throwaway PRs #16–#18 proved switch-only, docs-only, red.
- [~] **1.6 Make `Platform result` required** (D7, owner): ruleset on `main`
      with that one status check.
      verify: a PR without it cannot merge.
- [ ] **1.7 Branch rules as a file** (`inbox-2026-12-d/m4`): the ruleset of
      `main` as `.github/rulesets/platform.main.json`; a job inside
      `Platform result` and a daily run compare it with GitHub. Bypass actors
      need an admin token and are left out; the job says so in its output.
      verify: a planted difference in the file turns the job red; the daily
      run is green on an unchanged ruleset.
      blocked: 1.6 (owner) — `gh api repos/event4u-app/agent-platform/rulesets`
      returned an empty list on 2026-12-07 and again on 2026-12-09: there is no
      ruleset to snapshot yet.

## Phase 2 — One theme package

- [x] **2.1 `packages/theme`**: the DTCG token source, both generators and the
      contrast check, from `AC:tokens/` and
      `PL:apps/agent-nexus/scripts/design-tokens.mjs`.
      verify: it writes Nexus' checked-in `as-tokens.css` and AC's
      `src/ui/tokens.css` byte-identical.
      Done in #14; GUIs keep 41 own values, 10 text-subtle contrast exceptions recorded — owner decision.
- [x] **2.2 Both GUIs build from it**, bundled at build time; the vendored copy
      in `apps/agent-nexus/gui/design-tokens/` is gone; Switch's GUI gets the
      same tokens.
      verify: a changed token marks theme and both GUIs affected in Nx;
      Switch's tarball list equals 0.1.
      Done in #14; GUIs keep 41 own values, 10 text-subtle contrast exceptions recorded — owner decision.
- [x] **2.3 Themes as data**: every theme sets the same roles; info, warning
      and error keep their meaning in every theme.
      verify: a theme missing a role is rejected; each text role passes the
      contrast check on each surface in light and dark.
      Done in #14; GUIs keep 41 own values, 10 text-subtle contrast exceptions recorded — owner decision.

## Phase 3 — AC works from a subfolder (PRs in `event4u-app/agent-config`)

- [x] **3.1 Nested-checkout gate, red first** (D1): a script and CI job copy
      the tree into `apps/agent-config/` of a scratch repository, run the gate
      list there and at the root, and fail on any abort, any different result
      and any gate that scans nothing in one layout but not the other.
      verify: on `ad6633bfb` it reports exactly the six gates of A1.
      Done in agent-config#3058 (+#3059 cross-spawn); nested gate found more than the six of A1, all fixed.
- [x] **3.2 Git paths relative to the package** (A2): `--relative` on the
      name-only/name-status calls, a helper for `git show <ref>:<path>` from
      the package root, `resolveRepoRoot` where `--show-toplevel` means AC's
      root.
      verify: 3.1 green; full suite green at the root.
      Done in agent-config#3058 (+#3059 cross-spawn); nested gate found more than the six of A1, all fixed.
- [x] **3.3 Release scoped to the package** (A3): commit range, changelog eras
      and latest tag read only the package directory and accept a tag prefix.
      verify: in a fixture repository a commit outside the package does not
      bump; tags `config-v1.2.3` are read like `1.2.3`.
      Done in agent-config#3058 (+#3059 cross-spawn); nested gate found more than the six of A1, all fixed.
- [x] **3.4 Hooks and runner in a subfolder** (A2): `prepare` asks git, not
      `.git`; `install-hooks.sh` installs nothing repository-wide from a
      subfolder and says so; `scripts-run` resolves `tsx` through node
      resolution.
      verify: 3.1 green with dependencies hoisted to the parent.
      Done in agent-config#3058 (+#3059 cross-spawn); nested gate found more than the six of A1, all fixed.
- [x] **3.5 Small debts the probe found**: `ajv` declared; `package-self-orientation.md`
      names today's installers; `tokens/build-as.mjs` reads the platform path
      when it exists.
      verify: typecheck under strict resolution has no undeclared import; a
      test holds the paths the doc names against `git ls-files`.
      Done in agent-config#3058 (+#3059 cross-spawn); nested gate found more than the six of A1, all fixed.

## Phase 4 — Import (one PR here)

- [x] **4.1 `sync-line` for a second source, test first** (P2): each line names
      its source, branch, directory, tag namespace, repo-wide list and
      `agents/` policy; the AC line keeps `package-lock.json`.
      verify: tests import a third line from a second source with tags
      `legacy/config/*`; the existing Switch/Nexus tests stay unchanged.
      Done in #19.
- [x] **4.2 Nothing tracked is lost** (A4, D5): `.gitignore` allows
      `apps/agent-config/agents/**` and the shipped templates.
      verify: a test compares the tracked file count under `apps/agent-config/`
      with the source tree minus the declared repo-wide set; 0 missing.
      Done in #19.
- [x] **4.3 AC beside the workspace** (D2): excluded from `pnpm-workspace.yaml`,
      own `npm ci`; an Nx project whose targets run its scripts in its folder.
      verify: `nx run agent-config:build` and `:test` run AC's own commands.
      Done in #19.
- [x] **4.4 History in, unrewritten**: from a full clone, moved commit, merge,
      tags `legacy/config/<x.y.z>`.
      verify: `git log --follow` reaches pre-import commits; after a catch-up
      `git rev-list <old-tip> --not HEAD` is empty; no imported tag matches a
      workflow tag filter.
      Done 2026-12-01: old tip `b3b4f85ab`, 18,628 AC commits (pack 32.6 → 204.8 MiB); `git log --follow apps/agent-config/package.json` reaches 402 commits back to 2026-04-14; `git rev-list b3b4f85ab --not HEAD` empty; 241 tags `legacy/config/*`, none matches a workflow tag filter here nor a push trigger of the workflows inside the tagged commits. AC's workflow files arrive inert under `apps/agent-config/.github/workflows/` (its gates read them from the package root), not stripped.
- [x] **4.5 Workflows** (A5): AC's 36 as `config-*.yml` with prefixed paths and
      working directory; release and publish run on `workflow_dispatch` with
      `dry_run` only until 6.3; AC's jobs report into `Platform result` when AC
      is affected.
      verify: an AC-only PR starts no Switch/Nexus job and the reverse; AC's
      pipeline green here; no workflow here can publish AC.
      Done 2026-12-01 (#20, merged as `8b75cc0b1`): 37 `config-*.yml` (4 called
      through `config-ci.yml` into `Platform result`, 11 active, 22
      dispatch-only behind `release-gate`). Throwaway #21 changed only AC and
      started 0 Switch/Nexus jobs. Every check on #20's head `90ce56a1f` green.
      Join and catch-up PRs pin AC's diff base (`CONFIG_DIFF_BASE`) and the
      commit range (`CONFIG_COMMIT_BASE`, parents: PR base and AC's old tip).
      The kernel-ratification step is deferred here until 6.0.
- [x] **4.6 Two roles, one tree**: AC's development projection and hooks act
      under `apps/agent-config/` only, never at the platform root.
      verify: after AC's sync there is no `.claude/agents` at the root; a push
      touching only Nexus runs no AC hook.
      Done 2026-12-01: `task sync` in `apps/agent-config` changed nothing at the root (no `.claude/agents`, `.augment`, `AGENTS.md` change); `npm run prepare` there says it installs no hook from a subfolder and the shared hooks folder stayed empty; `tests/two-roles.test.mjs` holds that the root tracks no projection.
- [x] **4.7 Parity**: `npm pack` in `apps/agent-config` lists the files AC
      packs at the imported tip; 3.1's gate list from here: 0 abort, 0 differ,
      0 empty.
      verify: both lists diffed at this step.
      Open, 2026-12-01 at `b3b4f85ab`: `npm pack --dry-run --json` lists 4,583
      files on both sides, sorted lists equal; the one byte difference is
      `dist/discovery/dormancy-report.md` (build timestamp, and the history
      reason: path-limited `git log` here starts at the move commit). Gate list
      (335 leaf gates of `task ci` minus exclusions) run in a clone of this
      branch against a clone of AC at the tip, both with their GitHub origin
      and a local `main`: 324 agree with exit 0, 9 fail identically in both
      (local environment), 0 empty scans, `lint-agent-security` scans one more
      file (`project.json`, the platform's), and **2 abort only here**:
      `check-portability` reads the outer repository's origin
      (`agent-platform` → "platform" flagged 881 times) and `preflight`'s
      `check_kernel_edit_ratified` refuses a package that is not the git top
      level. Both are AC root assumptions the scratch-repository gate of 3.1
      cannot see (no origin there); fixes go to the AC repository (D1) and
      arrive by catch-up.
      Done 2026-12-01: AC #3062 (portability identity from `package.json`,
      git buffers, layout-aware fixtures, nested-layout gate with origin and
      filler) and AC #3064 (release-mix `project.json`, lane-history test, two
      gates set `exitCode` instead of exiting over an unflushed pipe) arrived by
      catch-up to `310d9fbcd`; every config job on #20 green. The one remaining
      abort, `check_kernel_edit_ratified`, is deferred to 6.0 by owner decision.
- [x] **4.8 Catch-up works**: `node scripts/sync-line.mjs` brings the AC
      commits made since 4.4.
      verify: run once in this phase; result noted here.
      Done 2026-12-01: AC `main` moved to `484b74bc5`; the catch-up brought 7 commits (20 files, no workflow change), `git rev-list 484b74bc5 --not HEAD` empty; a second run printed "up to date", exit 0.

## Phase 5 — Seams the platform can close on its own side

- [x] **5.1 Nexus reads what AC writes, tested here**: a contract test pins
      the settings path Nexus reads, the title sidecar, the bracket rubric
      (`PL:apps/agent-nexus/src/bracket.ts:28` equal to
      `apps/agent-config/src/scripts/bracket/engine.ts`) and the token source.
      verify: a planted change on either side turns it red.
      Done 2026-12-01: `tests/nexus-reads-ac.test.mjs` compares four seams read
      as text from both sources: settings root, files and order and the key
      `sessions.auto_title`; the title sidecar `.agent-title.json` and its
      fields; the bracket rubric, run root and `bracket.json`; the token file
      byte for byte. 21 planted changes go red with "differ", a renamed
      constant with "not found"; a real edit of `engine.ts` and of
      `TOKENS_FILE` turned it red and was reverted. Not pinned: the YAML
      layout `settings:set` writes (Nexus reads it with a regex), and an
      `EVENT4U_CONFIG_HOME` given as `~/…` or relative, which AC expands and
      Nexus does not.
- [x] **5.2 Pin the council layouts Nexus reads**: extend
      `tests/nexus-reads-ac.test.mjs` with the council `responses/` and
      `live/` layouts (added 2026-12-02 from
      `road-to-a-memory-that-travels-with-its-owner.md`).
      verify: a planted change to either layout on either side turns it red.
      done (2026-12-07): two seams in `tests/nexus-reads-ac.test.mjs` (13 tests):
      `responses` (dir, `debate-round-N.json`, run and seat fields:
      `NX:src/council-runs.ts` against `AC:src/scripts/council_cli.ts` and
      `ai_council/response_record.ts`) and `live` (dir, `live.jsonl`/`inbox.jsonl`,
      event types and fields, remark cap, inbox types against
      `ai_council/live_table.ts`); compared per payload (run, debate) and per
      live event, inbox types all four, CRLF-safe; every plant turns it red
      (15 tests after review hardening). Fields are a subset check: a field only
      AC writes is not noticed.
- [ ] **5.3 A council seat's id and role survive the response file.** Found by
      5.2: AC's live table writes `metadata.seat` as `{ id, role }`
      (`AC:src/scripts/ai_council/live_table.ts:333`, `:338`), but
      `serializeResponses` stores every metadata value with `String()`
      (`AC:src/scripts/ai_council/response_record.ts:25-26`), so the run file holds
      `"[object Object]"` and Nexus' `toSeat` (`NX:src/council-runs.ts:155-157`)
      loses both on a finished run. Pinned as a KNOWN DIVERGENCE test in
      `tests/nexus-reads-ac.test.mjs`, which goes red the day AC keeps the object.
      verify: that test is replaced by an equality seam on `metadata.seat` and
      a finished run shows its seat ids in Nexus.
      blocked: the fix is in `apps/agent-config/`, writer-frozen until 6.2; it
      lands in AC's own repository and arrives by catch-up. Re-checked
      2026-12-09: `response_record.ts` still stores `String(v)`.
- [ ] **5.4 The live table's exit handler writes into a folder that is gone.**
      Found on PR #214 (CI run 49293124472, attempt 1, job "config / tests /
      Node Tests (ubuntu-latest, shard 1/4)", 2026-12-14; attempt 2 green):
      641 test files passed, then vitest's "Unhandled Errors" failed the shard
      with `ENOENT … open '/tmp/ac-vitest-…/ac-live-r32lzQ/agents/runtime/council/live/x/live.jsonl'`,
      stack `process.onExit` `AC:src/scripts/ai_council/live_table.ts:355` →
      `finish` `:360` → `emit` `:258` (`fs.appendFileSync`). `openLiveTable`
      registers `process.once('exit', onExit)` (`:362`) and only `finish`
      removes it (`:357`); a test that calls a seat (so `started` is true) and
      never calls `finish` leaves the listener, `afterEach` deletes the temp
      root (`AC:tests/scripts/ai_council/live_table.test.ts:41-42`), and the
      worker's exit then appends to the removed folder (`emit` creates the
      folder only on its first call, `:238-240`, so nothing recreates it).
      Stem `x` is the "declared seats" test (`:106-114`); the tests at `:139`,
      `:147`, `:188` and `:206` also call a seat without `finish`. Own reading,
      not measured: it fails only when that worker process ends through its own
      `exit`, which the one red in two attempts fits.
      verify: in AC, `onExit` never throws (a removed live folder is not an
      error at process exit) and each of those tests finishes its table; a
      test opens a table, calls a seat, removes the root, emits `exit`, and
      expects no throw (seen red first); the config shard runs clean.
      blocked: on agent-config's repository — the fix is in `apps/agent-config/`,
      writer-frozen until 6.2; it lands there and arrives by catch-up.

## Phase 6 — Cutover (owner, one confirmation)

Until 6.3 has published, AC keeps releasing from its own repository; its
`main` is tagged `pre-platform-cutover` before 6.2.

- [ ] **6.0 Kernel ratification from a subfolder** (owner decision 2026-12-01,
      gate for 6.2): `check_kernel_edit_ratified` takes its digest over a commit
      and refuses a package that is not the git top level. Until 6.2 it runs in
      the AC repository only; the platform's `config-consistency.yml` replaces
      the step with a notice (`DEFERRED_STEPS` in
      `scripts/port-config-workflows.mjs`). Before 6.2 the gate learns the
      subfolder in AC, as a ratified governance change with its ADR amendment
      (ADR-268/281/282), and the entry leaves `DEFERRED_STEPS`.
      verify: the step runs here on a PR that edits a kernel rule under
      `apps/agent-config` and goes red without a ratification artifact.
      blocked: the gate change is a ratified governance change in the
      agent-config repository (`apps/agent-config/` is writer-frozen here until
      6.2); screened 2026-12-09.
- [~] **6.1 npm**: `@event4u/agent-config` gains the trusted publisher
      `event4u-app/agent-platform` with `config-publish-npm.yml`; the old one
      stays until 6.3.
- [~] **6.2 Writer freeze**: the AC repository takes no further commits; last
      catch-up; this repository becomes the only writer.
- [~] **6.3 First release from here**: `config-v*` with provenance; MCP registry
      entry from here.
      verify: `npx -y @event4u/agent-config init` behaves as before.
- [~] **6.4 Channel repository**: AC's `main` keeps only the root-bound files
      of A6 and a README pointer (PR prepared, merged after 6.3).
      verify: `gemini extensions install event4u-app/agent-config`, the
      `setup.sh` one-liner and `/plugin marketplace add event4u-app/agent-config`
      work on a fresh machine.
- [~] **6.5 One lockfile**: AC joins the pnpm workspace.
- [~] **6.6 GUIs look for AC releases here** (`agent-config.ts:14` in both GUIs).

## Stop rules

| If | Then |
|---|---|
| 1.1 or 1.2 changes a tarball list | revert that PR, find the cause |
| 3.1 still reports a gate after 3.2–3.4 | no import |
| 4.2 finds a missing file | no merge of the import |
| 4.5 starts AC jobs on a Nexus PR or the reverse | fix before Phase 5 |
| a channel of 6.4 fails on a fresh machine | the old repository stays complete |
| an AC measurement run is in progress | no 6.2 |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Nightly full run compared with PR selections for 14 nights | 1.5 merged; the comparison starts that night |
| Published-against-published matrix (AC latest and previous minor beside current Nexus) | 6.3 |
| `packages/contracts` for both directions, then cross-product orchestration | 6.2; orchestration gets its own roadmap (D8) |
| AC's own UI builds its tokens from `packages/theme` (owner: one theme engine for every surface) | 6.2 |
| AC split into Nx sub-projects | 6.2, then only with declared edges and a 14-day shadow comparison |
| AC consumes `packages/harness`; AC's own guard copy is deleted (`road-to-one-harness-under-every-product.md`) | 6.2 |
| AC's store registry becomes its manifest under the platform store check (`road-to-privacy-that-holds-in-every-product.md` 1.3) | 6.2 |
| Switch `engines >=22.14` | bridge release `X` shipped |
| `engines >=24` everywhere | 2027-04-30 (Node 22 EOL) |

## Not in this roadmap

- Orchestration work of any kind (D8).
- Edits inside `apps/agent-config/` from this repository before 6.2: AC's
  repository is the writer; fixes go there and arrive by catch-up.
- Nx plugins, generators, Nx Cloud, Nx Release, Turborepo, Bun.
- Any change to ADR-108 (no commercial tier for AC); the platform cites it
  unchanged (`road-to-paid-that-takes-nothing-back.md` 1.1).

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A gate silently does nothing from the subfolder | AC ships unchecked changes | 3.1 compares both layouts and fails on "scans nothing" |
| AC changes while the import is in review | import is stale | 4.8 catch-up; D2 keeps AC's own lockfile |
| Imported workflow publishes by accident | wrong release | 4.5 dispatch-only dry run until 6.3 |
| pnpm switch breaks another session's open PR | merge conflict | 1.1 lands first and alone; other PRs rebase |
| Hooks of AC act for the whole platform | Nexus pushes run AC gates | 3.4, 4.6 |
| `Platform result` exists but is not required | red PRs mergeable | 1.6 stays open until the owner acts; said in every hand-back |
