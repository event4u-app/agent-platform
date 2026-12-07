# @event4u/agent-core

The one session core of the event4u agent tools (roadmap
`agents/roadmaps/road-to-one-session-behind-every-door.md`, S-D6, steps 3.0 and
3.1). Every door to a session — the CLI, the app's list, Nexus Voice, the SSH
door, MCP — asks the same questions, and this package answers them once:

1. Which session does this ref name? (`resolveRef`, `folderSessions`, `pickFrom`)
2. Is it already running: attach, start, or refuse? (`continueAction`, `continueArgs`)
3. Where does an old session resume, and with which commands? (`preflight`)
4. Which sessions are there, across kinds? (`listAcross`, `matchHostedRows`)
5. What works on this session now? (`whatWorks`)
6. Which way does a `send` or `answer` go, and what does the bridge's answer
   mean? (`routeOf`, `answerRefusal`, `fromAck`, `inboxVerdict`, `bridgeApplier`;
   also `admissionRefusal` for a start and `endRefusal` for `host end`)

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
| `src/list.ts` | the one list across kinds: `listAcross` (sessions on disk joined to the hosted windows; one row per key), `linkHosted`, `hostedAliveFor`, `matchHostedRows` (which rollout a hosted Codex window writes) | 3.1 (from Nexus) |
| `src/works.ts` | "what works now": `whatWorks(facts) → {v:1,key,kind,state,ops}` per kind, state and provider; `WORK_OPS` | 3.1 (new; not yet a CLI verb) |
| `src/act.ts` | the decision halves of the acting operations: `routeOf`, `holdsChat`, `unreachable`, `fromAck`, `doorExit`, `answerRefusal` (send / answer); `INBOX_MAX_AGE_MS`, `OUTSIDE_INPUT`, `inboxVerdict`, `bridgeApplier` and the inbox shapes (the bridge's side); `admissionRefusal` (start); `endRefusal` (`host end`) | 3.1 (from Nexus 3.2, 3.3) |
| `bin/vendor.mjs` | writes the copy Agent Nexus bundles (`apps/agent-nexus/src/vendor/agent-core`) | 3.0 |

Agent Nexus keeps the I/O: `src/commands/session-ref.ts` gathers the candidates
and the running facts and builds its list with `listAcross`, `src/resume.ts`
passes its real git probe and `node:path`, `src/commands/send.ts` reads the lease,
the host and the pending requests, `src/bridge/inbox.ts` keeps the files,
`src/commands/host.ts` asks `endRefusal`. `src/session-ref.ts`, `src/resume.ts`,
`src/program-status.ts`, `src/commands/session-ref.ts`, `src/commands/send.ts`,
`src/bridge/inbox.ts` and `src/start-admission.ts` re-export the copy, so their
callers did not change.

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

`whatWorks` has no door yet: no command answers it, and the bridges still refuse
by trying (`{bridge:"error"}`). The rest of a start (account routing, the
model and worktree choice, the mode ceiling) reads the machine and stays in
Nexus; `interrupt` has no outside door to decide for (session.md § Operations);
`end` in the core proper waits for 1.3. Streaming stays on the bridge (S-D12).
