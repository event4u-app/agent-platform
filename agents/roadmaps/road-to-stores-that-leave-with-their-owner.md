---
complexity: structural
status: open
tree_pin: 6dc404e3c
---

# Roadmap: stores that leave with their owner

> **Source:** findings of `road-to-privacy-that-holds-in-every-product.md`
> steps 0.2-0.3 and 2.2-2.4 (2026-12-05), which that roadmap's run named but
> did not fix: they change what a product keeps, copies or deletes, not whether
> a credential reaches a store. Evidence: the store manifests
> (`apps/agent-nexus/store-manifest.json`, `apps/agent-switch/store-manifest.json`,
> each finding in a row's `note` or `delete_path`) and the local inventory
> `agents/evidence/privacy-store-inventory-2026-12-05.md`.

## Goal

What a product copies stays as small as its purpose, every store it writes
has a way out, and an uninstall leaves nothing of the product behind except
what the person chose to keep.

## Non-goals

- No change to the guard of the privacy roadmap; this roadmap is about
  retention and copies.
- No deletion of provider-owned files (Claude Code's, Codex's) beyond what the
  product itself copied or moved.

## What the tree says (2026-12-05)

| # | Finding | Evidence |
|---|---|---|
| F1 | `import` copies the whole default `~/.claude` into the new profile, settings `env` values included; Nexus' `claude-settings status` says `env.GITHUB_TOKEN` is kept out of profiles, yet the imported copy holds it. | manifest rows `import-copy`, `claude-settings` (both products) |
| F2 | Stores that survive `uninstall`: the agy and login-mail keychain entries, the signing search-list entry, the shell rc line, the autostart plist, webview storage, writes into `~/.claude`, `.pre-*` backups and `.rebind-quarantine`. | `delete_path` of those rows ("none today") |
| F3 | Nexus' `vault/` (verbatim transcript copies) and the webview snapshot have no delete path short of removing the root. | rows `vault`, `webview-storage` |
| F4 | A Node crash trace or another module's print reaches the launchd-redirected `daemon.log` unguarded. | row `daemon-log` (both products) |
| F5 | The tail of agent-config's `ui:serve` stderr travels unscanned into the app's spawn error. | row `ac-spawn-log` (both products) |
| F6 | `sessions preview <id>` without `--from` reads the first profile that holds the id, not the active one (both products). | `tests/contract/privacy-profiles.test.mjs` (two `todo` tests) |
| F7 | Nexus `timeline --json` prints a token-shaped string unredacted that `sessions preview` and `notifications` show as `[redacted]`. | privacy 3.2 run, 2026-12-05 |

## Phase 1 — Copies no larger than their purpose

- [ ] **1.1 `import` leaves settings `env` behind** (F1), or copies only the
      keys the profile needs; the person is told which keys stayed.
      verify: an import from a home whose settings carry a planted `env` token
      leaves the token in no file under the new profile; transcripts copied
      unchanged.

## Phase 2 — A way out for every store

- [ ] **2.1 Vault retention** (F3): a cap or age and a command that deletes
      one account's or all vault copies.
      verify: the command removes the copies and the manifest row names it as
      the delete path.
- [ ] **2.2 Webview snapshot cleared** on sign-out and from the app's settings
      (F3).
      verify: GUI test; every visible text through `t()`.
- [ ] **2.3 `uninstall` removes what the product created** (F2), with
      `--keep` naming what stays.
      verify: after `uninstall --force` in a fresh home, a sweep finds none of
      the F2 entries; every row's `delete_path` names the step that removes it.

## Phase 3 — Output the product does not write itself

- [ ] **3.1 The daemon's process output passes the guard** (F4): crash traces
      and stray prints go through the daemon's cleaned logger, or the redirect
      is replaced by the product's own log file.
      verify: a planted token in a thrown error is in no file under the root.
- [ ] **3.2 agent-config's stderr tail is cleaned before an app shows it**
      (F5), in both apps' `ac.rs`, or the tail is dropped.
      verify: a planted token in a fake `ui:serve` stderr is in no spawn error.

## Phase 4 — Reads that stay with the active profile

- [ ] **4.1 `sessions preview` prefers the active profile** (F6), and says so
      when the id exists in another.
      verify: the two `todo` tests in `tests/contract/privacy-profiles.test.mjs`
      pass as plain tests.
- [ ] **4.2 `timeline` redacts like `sessions preview`** (F7).
      verify: a planted token in a transcript is `[redacted]` in
      `timeline --json`.

## Acceptance criteria

- Every row of both manifests has a `delete_path` other than "none today".
- No credential the person kept out of profiles reaches a profile by import.

## Handovers

| To | What |
|---|---|
| `road-to-privacy-that-holds-in-every-product.md` | its manifests and guard are this roadmap's base |
