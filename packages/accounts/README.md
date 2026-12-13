# @event4u/accounts

The shared account layer of Agent Switch and Agent Nexus (roadmap
`agents/roadmaps/road-to-one-platform-repo.md`, step 6.3). Both products read
Claude Code's credentials, keep a per-profile keychain for the Antigravity CLI
and take Claude Code's lock the same way; this package holds that code once.

A private workspace package with no dependencies: the sources import only node
built-ins and each other. It is bundled into each product at build time and is
never a runtime dependency (R5) — Agent Switch keeps zero runtime
`dependencies`.

## What is here

| Path | What | Step |
|---|---|---|
| `src/keychain.ts` | macOS Keychain access for Claude Code credentials: the hashed service name per `CLAUDE_CONFIG_DIR`, read / list / delete / upsert of a generic password | 6.3 |
| `src/agy-keychain.ts` | the per-profile macOS keychain for the Antigravity CLI (`agy`), its password kept in the login keychain, and its state | 6.3 |
| `src/credentials.ts` | the read-only credential store per OS (Keychain then file on darwin, file elsewhere); it has no `write()` | 6.3 |
| `src/locks.ts` | Claude Code's proper-lockfile-compatible lock (`withProperLock`) and its synchronous twin for the products' own stores (`withFileLockSync`) | 6.3 |
| `src/session-pin.ts` | which profile holds a session a start names (Claude's `--resume` / `--continue`, Codex's `resume <id>`), for routing to prefer that account (or to report the holder as unusable); pure, declares its own `ProviderId` so it imports nothing outside the package | 6.3 |
| `src/index.ts` | the package entry | 6.3 |
| `bin/vendor.mjs` | writes the copy each product bundles (`apps/<product>/src/vendor/accounts`) | 6.3 |

Each product's `src/keychain.ts`, `src/agy-keychain.ts`, `src/credentials.ts`,
`src/locks.ts` and `src/session-pin.ts` re-export the copy, so their callers did
not change.

## A change here reaches both products

The next vendor run carries a change into Agent Switch **and** Agent Nexus. So a
change here is done only when both products' tests are green, not only this
package's:

```bash
cd packages/accounts && npm test
cd apps/agent-switch && npm run build && npm test
cd apps/agent-nexus && npm run build && npm test
```

## Bundling (R5)

The products are built with plain `tsc` and ship `dist/` only, so each carries a
generated copy, as with `packages/agent-core` and `packages/secret-guard`:

```bash
node packages/accounts/bin/vendor.mjs apps/agent-switch          # write the copy
node packages/accounts/bin/vendor.mjs apps/agent-nexus
node packages/accounts/bin/vendor.mjs apps/agent-nexus --check   # fail on drift
```

`tests/accounts-vendor.test.mjs` fails on drift and on a product's
`src/<module>.ts` that is more than the re-export.

## Not here yet

The account modules that differ between the two products wait for a pending
release before they move.
