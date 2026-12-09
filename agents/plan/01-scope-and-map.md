# 01 — Scope and map: seven capabilities, one platform

> What the owner asked for in round `inbox-2026-12-d`, which product owns each piece, and the
> floors every piece keeps. Detail per capability in [10](10-cost.md)–[16](16-voice-and-doors.md);
> open questions in [06](06-decisions-risks-open.md).

## 1. What was asked

| Member | Owner's ask (short) | Answer in one line |
|---|---|---|
| m1 cost | "Können wir noch andere Dinge von … augmentcode für uns nutzen?" (asked 2026-12-02, third delivery) | nothing reusable as code; measure whether rtk lowers **cost per solved task**; map v4's 15 packages, build none yet |
| m2 browser | a better browser plan; "browser swarms" sending 10–20 users at a site before go-live | a **second, agent-only browser folder** per account under the harness gate; a **crowd run** of code, not agents, behind a sized `load` effect |
| m3 council | roles and thinking styles in the plain `/council`; the agent picks the table by complexity unless told; "wie stark das rethinking der models & rollen ist" | join the parts that already exist (seats, stances, advisors, seating resolver) under **one plan validator and a tier ceiling the agent cannot raise** |
| m4 capabilities | improve "AP" after an in-depth look at Intent; learn, use, adapt | a **capability map** the engine publishes, one catalogue test, a typed reach for "always allow"; no daemon, no task graph |
| m5 bar | Paste-grade clipboard, Dropzone/CleanShot, Raycast-grade launcher "auf jeden Fall über einen Shortcut wie CMD + Space" | **one product, one bar**, hosted by Nexus, local-first, guarded by the platform privacy registry; ⌘Space from the first bar release |
| m6 swarm | "bewerte den pr und die Idee"; likes the swarm variants | PR #26 hardened: status from facts, **patches judged blind**, store without text, more shapes only after one measurement |
| m7 voice and doors | Nexus by voice, push-to-talk, "Hey Nexus", Siri/Alexa/Google; a `claude`-like CLI; everything reachable over MCP | **Nexus Voice** as a local sidecar with a two-stop turn model; **one session core** behind GUI, CLI, SSH, MCP and voice |

<!-- md-language-check: ignore -->

## 2. Which product owns what

```mermaid
flowchart TB
  subgraph PL[Platform root — agents/roadmaps]
    COST[Cost per solved task]
    CROWD[Crowd run + load effect]
    DOORS[One session behind every door]
    HARN[Harness gate]
    PRIV[Privacy registry]
  end
  subgraph NX[Agent Nexus — apps/agent-nexus]
    BROW[Agent browser seat]
    CAP[Capability map]
    BAR[The bar: launch copy drop shot]
    SWARM[Swarm judged by its work]
    VOICE[Nexus Voice]
  end
  subgraph AC[agent-config — apps/agent-config]
    COUNCIL[Council table + validator]
    ARENA[arena / bracket / panel]
  end
  SW[Agent Switch — accounts, limits, routing]

  DOORS --> VOICE & BAR & CAP
  SWARM --> COUNCIL & ARENA
  CROWD --> BROW
  BROW & BAR & VOICE & SWARM --> HARN
  BAR & SWARM & VOICE --> PRIV
  SWARM & COUNCIL & CROWD --> COST
  SW -. accounts and seats .-> BROW & SWARM
```

The rule for placement: a roadmap lives where its code lives. Pieces that span products
(doors, crowd, cost, gate, privacy) live at the platform root; everything else lives in the
product. No new `packages/` until a second product consumes the code (platform rule R5) —
the bar and voice keep their seams ready but start inside Nexus.

## 3. Floors every capability keeps

These are acceptance criteria in every new roadmap, not preferences.

| # | Floor | Where it comes from |
|---|---|---|
| F1 | No new network listener while platform O6 is open; reach between own machines is SSH | `road-to-one-platform-repo` O6 |
| F2 | Every untrusted read taints the turn; voice, remote and MCP turns are never owner quotes | harness D8, D12; new harness step 8.x |
| F3 | No credential, prompt text or audio lands in a store the privacy registry does not know; a detected credential is refused, not masked into storage | privacy D7, T8; memory E10 |
| F4 | No own agent loop or proxy: sessions run in the provider CLIs on the owner's accounts | harness D1; bare-price F9 |
| F5 | Safety stops and per-run questions are never a paid feature | `road-to-paid-that-takes-nothing-back` |
| F6 | Every visible GUI text goes through `t()` in English and German | `AGENTS.md` § Languages |
| F7 | No edit under `apps/agent-config/` that the writer freeze forbids | `road-to-agent-config-in-the-platform` |
| F8 | Expansions with a cost wait for one registered measurement with a threshold fixed before the run | swarm 0.3, council C4, voice 0.6, bar 0.13 |

## 4. Non-goals of this round

- A standalone Agent Browser app, a Chromium fork or an own browser engine (owner question O3, recommendation: not now).
- An Intent-style daemon, task graph, leases or plugin runtime.
- A public HTTP API; it exists only if O6 is answered for vendor clouds that call in.
- A ten-preset swarm runtime or agents that talk to each other.
- Dictation inside the bar (voice owns the microphone).
- Billing or metering — owned by the paid roadmap.

## 5. Glossary

| Term | Meaning here |
|---|---|
| **Seat** | a browser folder bound to one account; the *user seat* is opened for a person and never automated, the *agent seat* is the agent's own |
| **Crowd run** | code replays one written visit N times against a site; agents only write the visit and read the evidence |
| **Swarm** | several agent sessions on one task, each in its own worktree and account; judged by their patches |
| **Table** | the council's seat plan for one question: roles, style bundle, context, effort, tier |
| **Tier** | a ceiling on council calls (T0–T4) the agent may not raise itself |
| **Capability map** | what a part of the engine can do, published by the part; consumers read it instead of probing |
| **Session core** | the one contract that starts, feeds and ends sessions for every door |
| **Door** | any way in: GUI, CLI, SSH `remote rpc`, MCP, voice, the bar |
| **Two stops** | in voice, the end of listening is not a send; sending is a second, explicit step |
| **Project** | a stored record (`projects.json`): name, member repositories, one main repository, start defaults; grants nothing by itself |
| **Main repository** | the member a new session in the project starts in unless another is picked; never a Git target by role |
| **Reach** | the checkouts one session may read and write, recorded on its launch at the start; the harness treats exactly these as inside |
| **Plan classes** | a move's reference edits: `exact` (proven), `loose` (candidate), `persisted` (lives in data, never edited), `unresolved` |
