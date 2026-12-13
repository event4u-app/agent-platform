# 02 — Sequence: what comes first, what waits, what runs in parallel

> The order states **priority and dependency**, not exclusivity. Work on several lanes may run
> at the same time. No dates, versions or durations — they depend on who builds. Every
> "Phase 0" in the new roadmaps is answers and spikes only, with no product code; a "no" from
> a spike is a result, not a failure.

## 1. Stages across all roadmaps

| Stage | Platform root | Agent Nexus | agent-config | Gate to leave the stage |
|---|---|---|---|---|
| **A — Answers and floors** | harness Phase 1 (`packages/harness`); privacy Phase 1 registers the new stores (clip store, `swarms.json`, voice, MCP audit log); doors Phase 0; **tree Phase 0** (probe `claude --worktree`, count acts, count the estate) | **views Phases 0–1** (count the polling, reads that cost what changed); **window Phase 0** (headless `/clear`, Codex, AC handoff, five sessions measured); **swarm Phase 1** repairs the floor PR #26 stepped off (no text in `swarms.json`, timeout on `runSelf`, unreadable store refused); capabilities Phase 0–1 (engine hello + catalogue test); every Phase 0 spike (bar 0.13 speed, voice 0.x STT bench, browser seat spike) | council Phase 0: wire the seating resolver that the archive calls done; make the table visible; boots-ready Phases 1–3 beside tree Phase 1 | owner answers for the blocking questions in [06 §1](06-decisions-risks-open.md) · harness package exists · stores registered · capability catalogue test green |
| **B — One core** | doors Phases 1–3: front door from what exists, continue/resume, **`packages/agent-core` + `packages/agent-sdk` (OQ-S3 = 2), session core with `send` and `answer`**; **tree Phases 1–2** (one shape, the default, continuations keep the tree) | views Phase 2 (`watch` notices); **window Phases 1–2** (one conversation per window, one history) after doors 3.1; capabilities Phases 2–3 (usage readout, typed "always" reach); swarm Phases 2–3 (status from facts, result = patch); bar Phases 1–3 (store, capture, keep and find) | council Phases 1–2: one catalogue, plan validator, tier ceiling | every door starts and feeds a session through the core · swarm bundles patches · bar store passes the privacy guard |
| **C — Doors and judging** | doors Phases 4–6 (headless, contract, one MCP convention); **tree Phase 3 (ship)** after harness 2.7; harness Phase 9 browser gate on tool names; crowd Phases 1–2 (`load` effect, run record) | voice Phases 1–4 (own ear, speak instead of type, questions heard, reach without a window); browser Phases 2–4 (agent seat, hand to session, wire the gate); bar Phases 4–5 (into sessions, **the bar on ⌘Space**); swarm Phase 4 (blind comparison by contract) | council Phase 3 (depth climbs on disagreement) | voice turn model passes its acceptance · browser actions on signed-in origins hit class C · swarm pick names its reason |
| **D — Measure, then expand** | cost Phase 1–2 readings (cost per solved task incl. rtk arm 1.5); doors Phases 7–9 (MCP tiers, act, private setups); tree Phase 4 (an end) once AC's inventory is the contract | capabilities Phase 5 (views read capabilities); window Phases 3–4 (clear at the chip, carry-over); window Phase 5 (offer at send, global opt-in) after 0.4; swarm Phases 5–6 only if 0.3 reads "better"; voice Phase 5 "Hey Nexus" only after 0.6; bar Phases 6–9 (drop, shot, transforms, agents); browser Phase 5 fixture course | council Phase 4 (evidence from use); crowd Phase 3 handover | each expansion has its pre-registered measurement on record |
| **E — Outward, by answer only** | crowd Phase 5 (production, every run asked) | voice Phases 6–7 (Siri, Home Assistant; Alexa/Google by fixed phrases); bar Phase 10 (gated) | — | the owner answered the matching question (O3, O6, OQ-V1, OQ-V4) |

```mermaid
flowchart LR
  subgraph A[A — Answers and floors]
    H1[harness Phase 1<br/>packages/harness]
    P1[privacy Phase 1<br/>register new stores]
    SW1[swarm Phase 1<br/>repair PR #26 floor]
    CA1[capabilities 0–1<br/>engine hello + catalogue]
    CO0[council 0<br/>wire seating]
    TR0[tree 0<br/>probe claude --worktree]
    VW1[views 0–1<br/>count polling, rev]
    SPK[Phase 0 spikes<br/>bar speed · STT bench · browser seat]
  end
  subgraph B[B — One core]
    D3[doors 1–3<br/>session core send/answer]
    CA3[capabilities 2–3]
    SW3[swarm 2–3<br/>status from facts, patch]
    BAR3[bar 1–3<br/>store, capture, find]
    CO2[council 1–2<br/>validator + tier]
    TR2[tree 1–2<br/>one shape + default]
    VW2[views 2<br/>watch notices]
    WN1[window 1–2<br/>one conversation]
  end
  subgraph C[C — Doors and judging]
    V4[voice 1–4]
    BR4[browser 2–4<br/>agent seat + gate]
    BAR5[bar 4–5<br/>the bar on ⌘Space]
    SW4[swarm 4<br/>blind comparison]
    D6[doors 4–6<br/>MCP convention]
    CR2[crowd 1–2<br/>load effect]
    TR3[tree 3<br/>ship: one step]
  end
  subgraph D[D — Measure, then expand]
    COST[cost readings<br/>$ per solved task]
    SW6[swarm 5–6 if 0.3 better]
    V5[voice 5 Hey Nexus if 0.6]
    D9[doors 7–9 MCP tiers]
    TR4[tree 4<br/>an end]
  end
  subgraph E[E — Outward, by answer]
    V7[voice 6–7 Siri, Home Assistant]
    CR5[crowd 5 production]
  end
  H1 --> BR4 & CR2 & V4
  P1 --> BAR3 & SW3 & V4
  CA1 --> CA3 --> D6
  SW1 --> SW3 --> SW4 --> SW6
  CO0 --> CO2 --> SW4
  D3 --> V4 & BAR5 & D6
  SPK --> BAR5 & V4 & BR4
  COST --> SW6 & V5
  D6 --> D9
  V4 --> V5 --> V7
  CR2 --> CR5
  TR0 --> TR2 --> TR3 --> TR4
  H1 --> TR3
  VW1 --> VW2
  D3 --> WN1
  WN1 --> TR2
  D3 --> TR2
```

## 2. The critical path

Four things gate the most work, and all four can start now:

1. **`packages/harness` (harness Phase 1).** Browser, crowd, voice, MCP and the swarm judge
   all attach to it. Without it each would grow its own permission check — the failure this
   plan exists to prevent.
2. **The session core (doors Phase 3).** Voice, the bar's "into a session", MCP act and a
   swarm member started by voice all need `send` and `answer` on a session the app holds.
   Today the CLI starts (`host start --prompt`) and types into hosted sessions (`continue`),
   but cannot put text into a chat the app holds.
3. **The privacy registry entries (privacy Phase 1).** The clip store, `swarms.json`, the
   voice stores and the MCP audit log must be registered before the first byte is written.
   `swarms.json` already breaks the registry's T8 floor today.
4. **One tree shape (tree Phases 0–2).** Every later start, swarm member and ship leans on it;
   it needs the owner only for a few minutes (probe 0.1); OT1 is answered (option 2).

## 3. Parallel lanes

Work that shares no file and no decision can run side by side:

| Lane | Can run beside | Shares nothing with |
|---|---|---|
| swarm Phase 1 repair | everything | — (a defect fix, one PR) |
| council Phases 0–2 | all Nexus work | Nexus code (lives in AC) |
| capabilities Phases 0–1 | bar, voice spikes | swarm, council |
| bar Phase 0 spikes | voice Phase 0 spikes | — (different permissions, different machines) |
| cost readings | all | — (measurement only) |
| views Phases 0–2 | everything | tree, swarm (engine protocol and GUI loops only) |
| tree Phases 0–2 | views, council, bar | doors Phase 3 shares only the attach rule (2.4) |

## 4. What waits on an owner answer

Only the steps the question names wait; the rest of the roadmap proceeds.

| Question | Blocks | Does not block |
|---|---|---|
| Platform **O3** (standalone Agent Browser) | browser app, pane in Nexus | agent seat, browser gate on tool names |
| Platform **O6** (new listener) | relay, phone app, public API, cloud MCP, Alexa free text | SSH reach, local MCP, Siri over SSH |
| Bar **O1** (product cut and home) | seam step 1.1, standalone installer | store, capture, the bar inside Nexus |
| Swarm **O-Q1** (how many shapes) | Phases 5–6 | Phases 1–4 |
| Council **Q1** (tier ceilings) | T3–T4 runs | T0–T2 |
| Voice **OQ-V1** (remote start) | Phase 6 | Phases 1–5 |
| Doors **OQ-S5** (MCP "never" class) | Phase 8 act tiers | Phases 1–7 |

## 5. Projects and the project tree (round `inbox-2026-12-g`)

Both roadmaps need **no** answer to start: Phase 0 of each is probes only, and Phase 1 of the
project roadmap (a stored project, the CLI, the resolver) unblocks everything after it.

| Stage | Projects (platform root) | Project tree (Nexus) | Waits on |
|---|---|---|---|
| **A** | Phase 0: owner's projects as they are · `--add-dir` per provider · store audit · AC contract draft | Phase 0: replay corpus × engines · PhpStorm MCP · listing cost · file-system edges | — |
| **B** | Phase 1: `projects.json`, CLI, resolver; Phase 2: start knows its project | Phase 1: the read-only tree, viewer, find in folder, start here | doors 3.1 (resolver moves into the core, not a blocker) |
| **C** | Phase 3: Projects page, header switcher, project Git read view | Phases 2–3: file operations with journal; find usages, safe delete | harness 2.4 row (a list of roots) for project Phase 2.4 |
| **D** | Phase 4: session Git per checkout, multi-repo Ship, tree sets; Phase 5: AC reads it | Phase 4: move with references where the gate held; Phase 5: agent check | tree 3.4 (push passes the harness) for project 4.3 |
| **E** | deferred rows by trigger (mirrored layout, remote projects, task links) | Phase 6: optional engines for measured misses | measurements, platform O6 |

```mermaid
flowchart LR
  PJ0[projects 0<br/>probes] --> PJ1[projects 1<br/>a project exists]
  PJ1 --> PJ2[projects 2<br/>start knows project]
  PJ1 --> PJ3[projects 3<br/>page · Git read view]
  PJ2 --> PJ4[projects 4<br/>Git per checkout · Ship N]
  PJ3 --> PJ4
  TR34[tree 3.4<br/>push passes harness] --> PJ4
  H24[harness: list of roots] --> PJ2
  PJ1 --> PJ5[projects 5<br/>AC reads it]
  FT0[files 0<br/>corpus × engines] --> FT4
  PJ1 --> FT1[files 1<br/>read-only tree]
  FT1 --> FT2[files 2<br/>operations + journal]
  FT1 --> FT3[files 3<br/>find usages]
  FT2 --> FT4[files 4<br/>move with references]
  FT3 --> FT4
  FT4 --> FT5[files 5<br/>agent check]
```

Lane: the project tree's Phases 0–1 run beside project Phases 2–4; they share only the
resolution module (for "New session here") and the project record.

## 6. The video round (round `inbox-2026-12-h`)

No new lane and no new roadmap on the platform side; six steps join roadmaps already in the
stages above, each in its owner's place:

| Step | Stage | Waits on |
|---|---|---|
| cost 4.3 advisor flag (Nexus) | B | the capability map's provider rows |
| cost 2.5 advisor arm (AC bench) | D | owner budget O2, like 2.2/2.4 |
| tree 4.5 archiving offers the tree | C | nothing (4.2/4.3 are done) |
| memory 1.9 Space start by interview | B, inside memory Phase 1 | E1 = yes, as the rest of Phase 1 |
| harness 3.3 decoy fixture | A, inside harness Phase 3 | nothing beyond 3.3 itself |
| browser 0.9 candidates | A | nothing (a probe) |

The agent-config share ([22 §5](22-what-the-videos-brought.md)) runs in AC's own sequence.

## 7. Environments (round `inbox-2026-12-i`)

| Stage | Roadmap | Waits on |
|---|---|---|
| Phase 0 — two environments of the real project by hand, reading page | environment | G1 in the Consumer repositories; nothing in this repository |
| Phases 1–3 — CLI, one environment start to gone, three clocks | environment | Phase 0 numbers for the defaults (OQ-1); harness 1.13 lands with the contract (1.4) |
| Nexus 1–2 — bridge and window | NX environments | environment Phase 2 green |
| Phase 5 — MCP for agents | environment | Phase 2; H1 waits on writer freeze 6.2 |
| Phases 6–8 — switches, data, sharing in the LAN | environment | OQ-3 before 8.1 |
| Phase 11 — own window | environment | Nexus Phase 2 (shared components), OQ-10 |
| Phase 10 — another machine | environment | stop rule 3 or OQ-9 |

Parallel lane: spawn 1.5 and tree 4.6 need no product code and can run before environment
Phase 1. The shortest path to the owner's picture (eight, linked, gps off, shareable) is
Phases 0–3, 6, 8.

Environment repository (owner answers OQ-4, WQ-1…5, same round): Phase 0 (inventory, what providers read
from a parent folder) and Phase 1 (contract, reader) need nothing else; `setup` follows. The
move of agents folders waits on agent-config's handover W-H1 (writer freeze 6.2). Agent
Environment's manifest lookup (its 1.5) uses the environment repository's reader once Phase 1 is green and the
main repository until then, so neither roadmap blocks the other.

## 8. Environments that say what they run (round `inbox-2026-12-j`)

| Stage | Roadmap | Waits on |
|---|---|---|
| Phase 0 — read-only chain check, forbidden hosts, warning | Consumer reference | a second Consumer checkout on the owner's machine |
| Phases 1–2 — sources, three statements | truth | nothing |
| Phase 3 — capacity, in shadow | truth | nothing; agents obey it after gate G2 |
| Phases 1–2 — first start, matrix on two machines, named actions | Consumer reference | truth Phases 1–3 |
| Upstream guard in consumer-api | Consumer reference 0.4 | OQ-J1 |
| Control group with GS's author | Consumer reference 2.1 | OQ-J2 (read-only fallback) |
| Name, wrapper, own images, engine, leases | room and name | each its own gate, fed by gate G2 |

Parallel lanes: Consumer Phase 0 and truth Phases 1–2 touch different code and can run at once.
The product roadmap's own two open steps (0.7 second device, 11.3 both windows) stay the owner's.

## 9. Environments that leave the project untouched (round `inbox-2026-12-k`)

Round `-k` corrected section 8: the upstream guard and the control group are gone (their rows
above are history). The order now:

| Stage | Roadmap | Waits on |
|---|---|---|
| Phase 0 — fixture projects A and B, CI with a real engine | side by side | nothing |
| Phases 0–2 — the principle, a clean tree, the transform fixed | untouched | the fixtures for acceptance |
| Phases 1–3 — sources, three statements, capacity | truth | nothing |
| Phases 3–4 — named actions, collision check, profile outside the repositories | untouched | nothing |
| 2.1–2.3 — inventory, three-day engine spike, mode comparison | side by side | untouched 2.1–2.2 |
| 2.4–2.6 — matrix on two machines, gate G-pair | side by side | truth Phases 1–3, untouched Phase 3 |
| Phase 3 — the owner's project, unchanged | side by side | gate G-pair |
| Runtime copy, names, wrapper, own images, engine tier, leases | untouched 1.6, room and name | each its own gate |

Parallel lanes: the fixtures, untouched Phases 0–2 and truth Phases 1–2 touch different code
and can run at once. Nothing waits on an owner answer except OQ-J3–J5, which gate no step.
