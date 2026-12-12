# @event4u/app-support

Small modules Agent Switch and Agent Nexus share (roadmap
`agents/roadmaps/road-to-one-platform-repo.md`, step 6.3). They were byte-identical
in both products; this package holds them once.

A private workspace package with no dependencies: the sources import only node
built-ins and each other. It is bundled into each product at build time and is
never a runtime dependency (R5) — Agent Switch keeps zero runtime
`dependencies`.

## What is here

| Path | What | Step |
|---|---|---|
| `src/keep-unknown.ts` | `keepUnknown`, `readStored`, `forget`: a writer rebuilds the value it saves over the stored one, so the other product's data in a shared file survives | 6.3 |
| `src/notify.ts` | per-session context-threshold detection and the alert config in `telemetry-config.json` | 6.3 |
| `src/release-notes.ts` | the release-body normaliser a card or a terminal shows (pure, no node imports) | 6.3 |
| `src/index.ts` | the package entry | 6.3 |
| `bin/vendor.mjs` | writes the copies each product bundles | 6.3 |

Each product's `src/keep-unknown.ts`, `src/notify.ts` and `src/release-notes.ts`
re-export the copy, so their callers did not change. `release-notes` also lands in
each GUI (`gui/src/vendor/app-support`), whose `gui/src/release-notes.ts`
re-exports it; the GUI is a browser bundle, so that target holds only
`release-notes.ts` and never a file importing `node:`.

## A change here reaches both products

The next vendor run carries a change into Agent Switch **and** Agent Nexus, CLI
and GUI. So a change here is done only when both products' tests are green, not
only this package's:

```bash
cd packages/app-support && npm test
cd apps/agent-switch && npm run build && npm test
cd apps/agent-nexus && npm run build && npm test
```

## Bundling (R5)

The products are built with plain `tsc` and ship `dist/` only, so each carries a
generated copy, as with `packages/accounts` and `packages/protocol`:

```bash
node packages/app-support/bin/vendor.mjs apps/agent-switch          # write both copies
node packages/app-support/bin/vendor.mjs apps/agent-nexus
node packages/app-support/bin/vendor.mjs apps/agent-nexus --check   # fail on drift
```

`tests/app-support-vendor.test.mjs` fails on drift in either target and on a
product file that is more than the re-export.
