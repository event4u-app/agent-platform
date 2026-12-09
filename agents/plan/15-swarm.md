# 15 — Swarm: judged by its work

> Roadmap: [`NX: road-to-a-swarm-judged-by-its-work`](../../apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md)
> (new; continues the archived `road-to-swarm-sessions`, shipped as PR #26) · steps on privacy,
> harness, bare price · `Arrivals:` on `NX: later/road-to-session-orchestration` (5th arrival).
> Member `m6`.

## 1. Owner's ask

"bewerte den pr und die Idee" — and, quoted in one plan, "Die Idee mit den unterschiedlichen
Swarm Varianten, etc. finde ich gut". <!-- md-language-check: ignore -->

## 2. The verdict on PR #26

PR #26 shipped a parallel ensemble: one prompt, up to 12 Claude/Codex sessions spread over
accounts, then a council, arena or panel prompt. **The idea is right for Nexus; the judging is
not.** It compares what members *say* they did, unblinded, often on a judge from a contestant's
family. Every finding re-verifies at HEAD — no swarm file changed since the merge.

| Defect | Evidence | Fixed in |
|---|---|---|
| `swarms.json` stores the full prompt and every comparison note — privacy T8 ("Nexus stores no prompt or answer text") is false since PR #26 | `NX:src/swarms.ts` | Phase 1 |
| `runSelf` is a synchronous spawn with no timeout | `NX:src/commands/swarm.ts:34-35` | Phase 1 |
| an existing `swarms.json` whose read fails (permission denied, I/O error) reads as empty, so the next write replaces it; a file that does not parse is already kept aside | `NX:src/swarms.ts:113-118`, `:125` | Phase 1 |
| the judge reads self-reports, not patches | lane m6 § C | Phases 3–4 |

## 3. Target flow

```mermaid
flowchart LR
  O[Owner: task + shape + members] --> P[Nexus placement<br/>swarm-plan, dry run shown]
  P --> W1[Member A<br/>own worktree, own account]
  P --> W2[Member B]
  P --> W3[Member C]
  W1 & W2 & W3 --> S{status from facts<br/>working · needs-you · done · gone}
  S -->|all done or --partial| B[bundle by code<br/>patch + facts + claims<br/>shuffled labels, no tool names]
  B --> J[judge: AC council / arena / panel<br/>read-only, other family if possible, tainted]
  J --> V[pick + reason on the card<br/>label → member]
  V --> T[Owner: take this one]
  T --> E[swarm end<br/>clean worktrees removed, dirty kept]
```

## 4. Decisions

| # | Decision |
|---|---|
| D1 | the result is the patch, not the message |
| D2 | three shapes now; members never talk to each other |
| D3 | the owner shapes the swarm; AC slices the task |
| D4 | the judge is blind and read-only, entered through AC's documented inputs |
| D5 | no recommended swarm size before measurement |
| D8 | no text in `swarms.json` |
| 0.3 | one pre-registered measurement against a single session and an in-session arena, in dollars per solved task ([10](10-cost.md)), before any new shape |

Deferred with triggers: the ten-preset runtime, a message bus between members, capacity
reservations (stay in `later/road-to-session-orchestration`), pricing tiers (not adopted),
learning into Space.

The browser crowd ([11](11-browser-and-crowd.md)) is a different thing — synthetic browser
users, not agent sessions. They share only run cards and harness authorization.

## 5. Open owner questions

1. **O-Q1** — how many shapes: three now with the rest behind triggers, or ten presets on a shared runtime? Recommendation: three.
2. **O-Q3** — what gain in solved tasks justifies what price? The number is written down before 0.3 runs.
3. **O-Q6** — when every signed-in model family competed, is a blind judge from one of them enough, or must a paid third family judge?
