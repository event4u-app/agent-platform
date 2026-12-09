---
complexity: structural
status: open
tree_pin: aa5e95ffc
---

# Roadmap: agent-config's repository tooling at the platform root

> **Source:** owner, 2026-12-06: "das gilt eigentlich für alles aus ac, was für
> die interne entwicklung des packages gilt. wir müssen es nun wahrscheinlich auf
> agent platform ziehen oder anpassen. untersuche agent config im detail, in der
> kompletten tiefe und fixe das. ebenso das roadmap-progress sich hier
> aktualisieren muss, sowie vorher in ac." and "können wir tsx auch nutzen? oder
> ist node besser?"
>
> **How this plan was chosen:** AI council 2026-12-06 (claude-sonnet-5-5 +
> codex, two rounds) converged on a narrow plain-Node runner over an allowlist,
> a separate fix for the editor hook, and a measurement of the import closure
> as the deciding fact. The closure of the 11 root entry points measured 43
> files, 0 alias imports, 0 non-erasable syntax, one npm package (`yaml`). A
> 10-line arena (Codex as judge, 4 rounds, one appeal readmitted, one denied)
> then picked this plan; it beat the earlier draft blind in both orders. The
> only `tsx` line went out on an upheld fatal flaw: `tsx` at the root does not
> fix the broken hook, because the installed runtime ships no regenerator.

## Goal

Everything agent-config ("AC") uses to maintain its own repository works for
the whole platform: roadmap dashboards for every roadmap root (platform,
`apps/agent-nexus`, `apps/agent-switch`, `apps/agent-config`), roadmap
structure checks, the source-confidentiality and secret gates, and link
encryption. It runs on plain Node with nothing installed, stays current while
editing, and is checked in CI on every PR, including one that only touches
`agents/`.

## Facts (2026-12-06)

| # | Fact | Evidence |
|---|---|---|
| F1 | AC's devDependencies (incl. `tsx`) are not installed; `apps/agent-config/scripts-run` fails with "tsx not found". | `pnpm-workspace.yaml` excludes `apps/agent-config` |
| F2 | The global `roadmap-progress` hook looks only for a `.ts` regenerator plus `tsx`; the installed runtime ships none, so every roadmap edit at the root logs `prerequisite_missing`. | `apps/agent-config/src/scripts/roadmap_progress_hook.ts`; `~/.event4u/agent-config/runtime/current/dist/` |
| F3 | A change under `agents/` selects no product, so no CI job reads root roadmaps. | `scripts/affected-products.mjs` |
| F4 | AC's source and secret gates and several roadmap linters hardcode AC's root. | `check_no_external_sources.ts`, `check_secret_leak.ts`, `check_roadmap_trackable.ts`, `lint_roadmap_blockers.ts`, `janitor.ts` |
| F5 | AC's sources are written by AC's repository until cutover 6.2. | `road-to-agent-config-in-the-platform.md`, "Not in this roadmap" |
| F6 | The global `agent-config roadmap:progress` always archives; at the root that untracks finished roadmaps (`/agents/roadmaps/*/` is ignored). | its usage error `--archive: not allowed with --check` |
| F7 | Measured findings outside `apps/agent-config/`: 3 deny-list source names and 1 block-tier attribution path in tracked prose, 3 secret-scan false positives in `.rs` files. | measured with AC's detectors, Node 26.7 |

## Decision

- **Runtime:** plain Node with built-in type stripping, a resolve hook
  (`./x.js` → `./x.ts`, only for importers under `apps/agent-config/src/`), and
  one front door `scripts/ac-run.mjs` that runs only allowlisted entry points.
  No `tsx` at the root.
- **What would change it:** an entry's closure gains non-erasable syntax or an
  alias (the closure test turns red on the catch-up PR) → that one entry moves
  to `tsx`; cutover 6.5 puts AC's `tsx` in the workspace → re-evaluate per
  entry, keep Node for hook and CI paths; Node reshapes `registerHooks` or type
  stripping → pin `.node-version`, move affected entries to `tsx`.
- **AC itself is not edited from here** (F5). What only AC can fix goes as one
  PR to `event4u-app/agent-config` (Phase B). Nothing at the root waits for it.

## Phase A — root only

- [x] **A1 Engines floor:** root `engines.node` `>=22.18` (first 22.x with
      unflagged type stripping; two root parity tests already need it).
      verify: `node --test tests/*.test.mjs` green.
      done: root `engines.node` `>=22.18`, `tests/workflows.test.mjs` asserts it; `node --test tests/*.test.mjs` green.
- [x] **A2 Resolve hook and runner:** `scripts/ac-ts-loader.mjs`
      (`module.registerHooks`, rewrites only when the sibling `.ts` exists) and
      `scripts/ac-run.mjs` (`ENTRIES` allowlist, `IN_PROCESS` list, `loadAc(rel)`,
      exit 2 on an unknown id or missing type stripping, warning when `yaml` is
      not installed).
      verify: `node scripts/ac-run.mjs roadmap-progress --help` exits 0; `… nope` exits 2.
      done: `scripts/ac-ts-loader.mjs`, `scripts/ac-run.mjs`; `ac-tooling.test.mjs` cases 1-4 (help 0, `nope` 2, no stripping 2, allowlist refuses).
- [x] **A3 Tooling contract test** `tests/ac-tooling.test.mjs`: smoke per entry;
      closure walk over `ENTRIES` and `IN_PROCESS` (no alias, no non-`node:`
      package except `yaml`, every file passes `stripTypeScriptTypes`, spawn sites
      against an allowlist); a bypass check that every in-process AC import goes
      through `loadAc`; a committed fixture repo render; `tsx`/`npx` PATH shims
      that must never fire.
      verify: green, and red when an `enum` is added to a fixture closure file.
      done: `tests/ac-tooling.test.mjs` (walker in `scripts/ac-closure.mjs`, 19 closure files); the enum/alias/package fixture case turns it red.
- [x] **A4a Link encryption tracked:** `scripts/link-crypto.mjs` and
      `tests/link-crypto.test.mjs` (fixed vector minted by AC; review fixes for
      pipe truncation, unreadable settings, placeholder keys, `--value`).
- [x] **A4b Parity both ways:** the test also decrypts through AC's
      `link_crypto.ts` via `loadAc` and compares key resolution order.
      done: `ac-tooling.test.mjs` "A4b" case: AC decrypts a root token, the root decrypts an AC token, both resolve project → global → env.
- [x] **A5 Dashboard front door** `scripts/roadmap-progress.mjs`: discovers
      roadmap roots (platform + every `apps/<x>/agents/roadmaps/`); modes write,
      `--repo`, `--all`, `--check`, `--ci` (render, every tracked roadmap linked,
      `git status` clean), `--estate`, `--hook`, `--stop` (fingerprint per root),
      `--watch`; `--archive` refused (exit 2); generator always `--no-archive`.
      verify: `--all` then `--check --all` exit 0 in the main checkout with no
      tracked change; a ticked box makes `--check` exit 1 until `--stop`.
      done: `scripts/roadmap-progress.mjs`; `tests/roadmap-progress.test.mjs` (8 cases); `--all` then `--check --all` exit 0 in the main checkout, `git status` unchanged.
- [x] **A6 Commands** in `package.json`: `roadmap:progress`, `roadmap:ci`,
      `roadmap:watch`, `roadmap:check`, `sources:check`, `secrets:check`.
      done: `package.json` scripts (`sources:check` / `secrets:check` point at the A9/A10 scripts).
- [x] **A7 Restore AC's dashboard** (local, gitignored):
      `pnpm roadmap:progress --repo apps/agent-config`.
      verify: file exists, `git status --porcelain apps/agent-config` empty.
      done: `pnpm roadmap:progress --repo apps/agent-config`; dashboard written, `git status --porcelain apps/agent-config` empty.
- [x] **A8 Editor bridge for Claude Code:** tracked `.claude/settings.json`,
      `PostToolUse` → `--hook`, `Stop` → `--stop`; always exit 0, never prints.
      verify: editing a root and a Nexus roadmap updates only those dashboards.
      done: `.claude/settings.json` (Edit|MultiEdit|Write → `--hook`, Stop → `--stop`, output discarded, `|| true`); `roadmap-progress.test.mjs` hook cases.
- [x] **A9 Root source gate** `scripts/check-sources.mjs`: AC's deny list
      (`_load_config`) and attribution shape (`shapeHits`, `shapePathHits`,
      `tierFor`) over `git ls-files` outside `apps/agent-config/`; binary by NUL
      byte; no skip list, no baseline. Fix the 4 findings (F7) on this branch,
      never over another session's uncommitted edits; retained names become
      `ENC1:` footnotes.
      verify: exit 1 before the fixes, 0 after; a `> **Source:**` header with an
      unlisted repository URL fails without a deny entry.
      done: 2026-12-07. Reads the deny list as data and imports `shapeHits`,
      `shapePathHits` and `tierFor` from AC's `_lib/source_shape.ts` (no imports,
      so plain type stripping loads it; no runner needed); tiers judged per root
      (`apps/<x>/agents/` blocks like `agents/`). Exit 1 on the 4 findings, then
      0 after the fixes (two roadmaps, both `NON-GOALS.md`; names now `ENC1:`
      footnotes); `tests/check-sources.test.mjs` 8/8.
- [x] **A14 Secret directives, PHPStan-style** (owner decision 2026-12-09; run
      order: before A10): `secret-allow-next-line|-line|-file <rule>[,<rule>] -- <reason>`
      mutes only the named rules; a missing rule id or reason, an unknown rule id
      or directive name, a misplaced or an unused directive fails the gate;
      `secret-deny-next-line|-line|-file` wins over every allow and scans an
      excluded file; the bare `secret-allow` still mutes, printed as deprecated
      with the rules it muted; a directive inside a string literal is refused and
      reported. The detector stays byte-equal to AC's: the gate defuses its line
      mute before scanning.
      verify: a real key with `secret-allow-line` inside the same string still
      fails; an unused directive fails; deny beats a `.secret-allow` entry.
      done: `packages/secret-guard/lib/directives.ts` (outside `src/`, so products
      do not vendor it), `scripts/check-secrets.mjs`;
      `packages/secret-guard/test/directives.test.mjs` 26/26 (both smuggling
      guards seen red when neutralised), `tests/check-secrets.test.mjs` 13/13;
      grammar and precedence in `packages/secret-guard/README.md`. Codex review
      2026-12-09: 10 defects (gate red on its own doc comments, raw-string and
      second-comment bypasses, a key echoed from a rule slot, deny vs `.example`
      demotion, `;//` opener, malformed deny dropped in skipped files, code after
      `*/` as reason, file directive after code, backslash `.secret-allow`
      entries), each reproduced red and fixed.
- [x] **A10 Root secret gate** `scripts/check-secrets.mjs` over
      `packages/secret-guard`; the 3 false positives get a reasoned
      `secret-allow` marker after a human confirms them.
      verify: exit 1 before, 0 after; a fake key in a temp file fails.
      progress: 2026-12-07 gate built (AC's `check_secret_leak --all` contract
      and excludes, `apps/agent-config/` left to AC's gate);
      `tests/check-secrets.test.mjs` 5/5. Exit 1 on exactly the 3 false
      positives, all `db-connection-uri`: `apps/agent-nexus/gui/src-tauri/src/ac.rs:684`
      and `apps/agent-switch/gui/src-tauri/src/ac.rs:611` (a comment naming the
      URI shape `redact_word` strips), `apps/agent-nexus/gui/src-tauri/src/signin.rs:261`
      (a test URL with literal user and pw). Markers wait for the owner's
      confirmation of these three lines.
      done: 2026-12-09, owner confirmed all three as false positives; each got a
      reasoned `secret-allow-next-line db-connection-uri -- …` (A14). Exit 1 on the
      three lines before, 0 after; `tests/check-secrets.test.mjs` fake key red.
- [x] **A11 CI:** in the always-running `platform` job: `roadmap-progress --ci`,
      `check-roadmaps`, `check-sources`, `check-secrets`, plus a Node 22.18 leg on
      Ubuntu.
      verify: the PR shows the steps green on Node 24 and 22.18.
      done: PR #36, run 47753355075: `platform scripts` green on macos and ubuntu (Node 24) and
      ubuntu · node 22.18, running `roadmap-progress --ci --all`, `check-roadmaps`, `check-sources`.
      2026-12-09: `check-secrets` joined the job with A10; pinned by `tests/workflows.test.mjs`
      ("the platform job runs the root source and secret gates").
- [x] **A12 Docs:** `AGENTS.md` section "Roadmaps and repository tooling"
      (dashboards per root, never the global `roadmap:progress` here, AC edited in
      AC's repository until 6.2, AC tools via `ac-run`); one README line.
      verify: `node --test tests/links.test.mjs` green.
      done: `AGENTS.md` "Roadmaps and repository tooling", README line; `node --test tests/links.test.mjs` green.
- [x] **A13 Roadmap structure checks** `scripts/check-roadmaps.mjs`:
      trackability and blockers through AC's exports for root, Nexus and Switch;
      a root with zero roadmaps is an error. Run order: after A3, before A11.
      verify: exit 0 on the branch; fixture cases red for a zero-checkbox phase
      and an incomplete blocker.
      done: `scripts/check-roadmaps.mjs`, `tests/check-roadmaps.test.mjs` (6 cases); two handover phases without checkboxes (crowd Phase 3, Nexus browser-door Phase 6) made trackable.

Scope check for Phase A: `git diff --name-only origin/main...HEAD -- apps/agent-config` is empty.

## Phase B — one PR to `event4u-app/agent-config`

- [ ] **B1 Hook without `tsx`:** bundle the regenerator to
      `dist/hooks/regen/update_roadmap_progress.js` (already staged with
      `dist/hooks`); the hook runs it with `process.execPath`; a relative nested
      path (`apps/<x>/agents/roadmaps/…`) targets that app's root; the
      `prerequisite_missing` detail lists every searched path.
- [ ] **B2 `--repo-root`** for `check_roadmap_trackable`, `lint_roadmap_blockers`,
      `lint_roadmap_later_disposition`, `lint_roadmap_ci_steps`, `janitor`;
      default and baselines unchanged for AC.
- [ ] **B3 Contract test** in AC for every export the root imports.
- [ ] **B4 Archival sweep without `tsx`** (`archival_sweep.ts`,
      `archive_completed_roadmaps.ts`).

blocked (B1–B4): a pull request in the external repository `event4u-app/agent-config`; AC's sources are not edited from here before cutover 6.2 (F5) (2026-12-09 screen).

Owner: whoever merges Phase A opens the PR the same day; review-by 14 days
later. On decline or expiry, record one fallback here: (a) wait for cutover 6.2
and apply B1–B4 under `apps/agent-config/src/` then (recommended), or (b) lift
the 6.2 exclusion for exactly these files in
`road-to-agent-config-in-the-platform.md` and apply them here in their own PR.

## Phase C — after the catch-up that brings B in

- [ ] **C1** `ac-run` gains the B2 linters and the janitor (dry run);
      `pnpm roadmap:lint`; CI may switch A13 to the CLIs.
- [ ] **C2 Retire the bridge** once
      `~/.event4u/agent-config/runtime/current/dist/hooks/regen/update_roadmap_progress.js`
      exists and the A8 edit test passes without it.
- [ ] **C3** Opt-in `--archive` for platform, Nexus and Switch roots (AC's root
      still refuses until 6.2).

blocked (C1–C3): wait for Phase B to arrive here by catch-up (2026-12-09 screen).

## Phase D — after cutover 6.5

- [ ] **D1** Re-run the decision per entry; keep Node for `--hook`, `--stop` and
      `--ci`. If `link-crypto.mjs` ever needs a change to stay in parity, replace
      it with an `ac-run` entry instead.
      blocked: waits for cutover 6.5 (2026-12-09 screen).

## Risks

| Risk | Containment |
|---|---|
| A catch-up brings non-erasable syntax into a root-run closure | A3 turns red on that PR; the entry moves to `tsx`. |
| AC renames an export the root imports | Root scripts exit 2 on a missing export; B3 catches it in AC first. |
| The shape gate misses a bare `owner/repo` slug with no URL or label | Same recall as AC's gate; the deny list grows when one is found. |
| The tracked `.claude/settings.json` runs for every Claude Code user | Scoped to edits, ~50 ms, exits 0; removed in C2. |
| Someone runs the global `agent-config roadmap:progress` here | Documented in A12; the deletion shows in `git status`. |
| Source names stay in published git history | Out of scope; rewriting history is the owner's decision. |

## Not in this roadmap

- AC's product gates (skills, rules, release, council, code-graph): they already
  run for `apps/agent-config/` through `config-*.yml`.
- Tracking root `agents/tmp*`, `agents/evidence/` or archives: they stay local.
- Per-host project hooks other than Claude Code: added when the owner names a host.
