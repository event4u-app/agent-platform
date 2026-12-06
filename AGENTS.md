# Agent Platform — rules for agents

Two products ship from this repository: Agent Switch (`apps/agent-switch/`) and
Agent Nexus (`apps/agent-nexus/`). `README.md` covers setup and layout; this file
holds the rules every change in either app follows.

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
reads and writes the same tokens as agent-config's `link_crypto.ts`, which needs
`tsx` and does not run from this root.

## Git

- Commit and push only when asked, in the turn it is asked.
- Several sessions share this worktree: stage with explicit paths, never `git add -A`.
