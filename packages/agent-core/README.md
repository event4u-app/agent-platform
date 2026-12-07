# @event4u/agent-core

The one session core of the event4u agent tools (roadmap
`agents/roadmaps/road-to-one-session-behind-every-door.md`, S-D6, steps 3.0 and
3.1). Every door to a session — the CLI, the app's list, Nexus Voice, the SSH
door, MCP — asks the same questions, and this package answers them once:

1. Which session does this ref name? (`resolveRef`, `folderSessions`, `pickFrom`)
2. Is it already running: attach, start, or refuse? (`continueAction`, `continueArgs`)
3. Where does an old session resume, and with which commands? (`preflight`)

A private workspace package: pure, no I/O, no network, no dependencies. The host
gathers the facts (the sessions on disk, the input lease, a live pid, a git
probe, its path rules) and does what the answer says. The contract the doors
speak is `apps/agent-nexus/docs/contracts/session.md`; its types and line check
are `packages/agent-sdk`'s.

## What is here

| Path | What | Step |
|---|---|---|
| `src/ref.ts` | session refs (`last`, a unique id prefix, a title), the numbered list for an ambiguous ref, the picker, `continueAction` (attach / start / refuse), `continueArgs`, `parseContinueFlags` (`run -c` / `run -r [ref]`) | 3.1 (from Nexus 2.1–2.4) |
| `src/preflight.ts` | the resume preflight (`preflight(input, git, paths)`), `codexResumeCommand`, `shellLine` | 3.1 |
| `bin/vendor.mjs` | writes the copy Agent Nexus bundles (`apps/agent-nexus/src/vendor/agent-core`) | 3.0 |

Agent Nexus keeps the I/O: `src/commands/session-ref.ts` gathers the candidates
and the running facts, `src/resume.ts` passes its real git probe and `node:path`.
`src/session-ref.ts` and `src/resume.ts` re-export the copy, so their callers
did not change.

## Bundling (S-D6)

Agent Nexus is built with plain `tsc` and ships `dist/` only, so it carries a
generated copy, as with `packages/harness`:

```bash
node packages/agent-core/bin/vendor.mjs apps/agent-nexus          # write the copy
node packages/agent-core/bin/vendor.mjs apps/agent-nexus --check  # fail on drift
```

`tests/agent-core-vendor.test.mjs` fails on drift, on a copy in Agent Switch
(nothing for a Switch-only install) and on a `dependencies` key in either product.

## Not here yet

The other operations of S-D6 (start, send, answer, interrupt, end, one list
across kinds, "what works now") join as their steps land (1.3, 3.2, 3.3, 5.x).
