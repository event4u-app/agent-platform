# Agent Platform — rules for agents

Two products ship from this repository: Agent Switch (`apps/agent-switch/`) and
Agent Nexus (`apps/agent-nexus/`). A third, Agent Space (`apps/agent-space/`), is a
headless CLI with no window of its own and is not released yet; Nexus is its only
graphical surface. Agent Environment (`apps/agent-environment/`) is a headless
CLI of the same shape, also not released yet. `README.md` covers setup and layout; this file holds the rules
every change in any of them follows.

## Languages

The desktop apps ship in several languages (today English and German). A person
sees the whole window in the language they chose, never a mix.

- **Every visible GUI text goes through the translation layer:** `t()` / `tp()` /
  `tx()` from `gui/src/i18n/`. That covers labels, buttons, titles, hints,
  tooltips, `aria-label`s, placeholders, toasts and texts built in an adapter or
  view model (`.ts`) that a component shows.
- **Every key exists in every language**, with the same `{placeholders}`, in
  `gui/src/i18n/<lang>/<namespace>.ts`. A new key goes into all languages in the
  same change. Plurals use the `_one` / `_other` keys with `tp()`.
- **German follows the existing tables:** informal "du", and the terms already in
  use (a turn is an "Antwort"; a session is a "Sitzung").
- **Not translated:** product and tool names, commands, paths, and what a person
  wrote themselves (session titles, folder names). The CLI's output stays English.

Enforced by `gui/src/i18n/lint.test.ts` in each app: it reads every `.tsx` file
under `gui/src/` and fails on inline visible text. Files written before the rule
reached them are listed with their count in `gui/src/i18n/lint-pending.ts`; that
list only shrinks — a new file is never added to it, and a file you touch should
leave it lower. `tests/i18n.test.mjs` keeps every app with a GUI on this setup.
What the lint cannot see is text built in a `.ts` file; that part of the rule is
on the author.

## Every surface

A change to what Agent Nexus or Agent Switch does is done when it reached every
surface that shows or drives that behaviour, not only the one the task named.
Before calling it finished, walk this list and either change the surface or know
why it needs nothing:

| Surface | Where it lives |
|---|---|
| Window (desktop app views) | `apps/agent-nexus/gui/src/v3/`, `apps/agent-switch/gui/src/redesign/`, each app's `gui/src/ipc.ts` |
| Tray | `apps/agent-nexus/gui/src/tray-main.tsx`, each app's `gui/src-tauri/src/tray.rs` |
| Pet | each app's `gui/src/pet/` and `gui/src/pet-main.ts`; `apps/agent-nexus/gui/src-tauri/src/pet.rs` |
| What the app may run | `apps/agent-nexus/gui/src-tauri/cli-allowlist.json` and its cases file; Switch: `gui/src-tauri/capabilities/` against `capabilities.baseline.json` |
| CLI text | `apps/<app>/src/commands/`, help in `src/commands/help.ts` and its snapshots |
| CLI `--json` | the command's `--json` branch; `tests/cli-snapshot.test.ts` pins the shape the app reads |
| `remote rpc` | `apps/agent-nexus/src/remote.ts`, `src/commands/remote.ts` |
| MCP | `apps/<app>/src/link/` (`mcp.ts`, `door.ts`), `docs/contracts/mcp.md` |
| Languages | `apps/<app>/gui/src/i18n/<lang>/`, every key in every language (see Languages) |
| Platforms (macOS, Linux, Windows) | paths via `fileURLToPath`, `realpathSync.native`, CRLF, no `"` in file names; the Windows CI rows |
| Providers (Claude, Codex, Antigravity) | `apps/<app>/src/providers.ts` and each provider's bridge in `src/bridge/` |
| The Switch bridge | `apps/agent-switch/src/nexus-bridge.ts`, `apps/agent-nexus/src/other-product.ts` |
| Stores | `apps/<app>/store-manifest.json`, checked by `node scripts/check-stores.mjs` |
| Docs | `apps/<app>/starlight/src/content/docs/`, `docs/contracts/` |

**Every way in has a way out.** Whatever a change makes appear — a file or store,
a hook, a setting, a login item, a process, a host config entry — has a named way
to remove it: the store's `delete_path`, `uninstall`, or the command that turns it
off. A change that adds the way in without the way out is not finished.

## External sources

A tracked file never carries a readable link to an external source that an
idea came from (a reference repository, a competitor's organisation). Where the
link has to stay, store it as an `ENC1:` token:

```bash
printf '%s' '<link>' | node scripts/link-crypto.mjs encrypt
node scripts/link-crypto.mjs decrypt --value '<token>'
```

The key is `secrets.link_encryption_key`, read from the gitignored
`.agent-settings.yml` of the project, then `~/.event4u/agent-config/agent-settings.yml`
(no leading dot), then `EVENT4U_LINK_KEY`. The script runs on plain Node and
reads and writes the same tokens as agent-config's `link_crypto.ts`
(`node scripts/ac-run.mjs link-crypto …` runs that one; a test keeps both in step).

## Roadmaps and repository tooling

Every roadmap root has its own dashboard, `agents/roadmaps-progress.md`
(gitignored): the platform root, `apps/agent-nexus`, `apps/agent-switch` and
`apps/agent-config`.

- **Dashboards:** `pnpm roadmap:progress` writes them (`--repo <dir>` for one
  root, `--all` for every root including agent-config's), `pnpm roadmap:watch`
  keeps them current, `--check` exits 1 on a stale one. Claude Code refreshes
  them on its own through the tracked `.claude/settings.json` hooks.
- **Never run the global `agent-config roadmap:progress` here.** It always
  archives, and at this root `agents/roadmaps/*/` is gitignored, so archiving
  untracks a finished roadmap. The root's front door refuses `--archive`.
- **Structure:** `pnpm roadmap:check` runs agent-config's trackability and
  blocker checks over the platform, Nexus and Switch roadmaps; `pnpm roadmap:ci`
  is what CI runs for the dashboards.
- **agent-config is edited in agent-config's repository** until cutover 6.2;
  its files arrive here by catch-up. Never edit `apps/agent-config/` from here.
- **agent-config's tools run through `node scripts/ac-run.mjs <entry>`**, on
  plain Node (>= 22.18, built-in type stripping) with no `tsx`. Root scripts
  import agent-config modules only with `loadAc()` from that file, and only the
  files on its allowlist; `tests/ac-tooling.test.mjs` checks their import
  closure.
- **Secret gate:** `pnpm secrets:check` (CI's `platform` job) fails on a
  secret-shaped value in a tracked file; a confirmed false positive gets
  `secret-allow-next-line <rule-id> -- <reason>` in a comment above it, never a
  bare `secret-allow` (grammar: `packages/secret-guard/README.md`).

## Git

- Commit and push only when asked, in the turn it is asked.
- Several sessions share this worktree: stage with explicit paths, never `git add -A`.
