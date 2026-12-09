# 23 — A spawn the machine can carry

> Round `inbox-2026-12-ra` (2026-12-09): one owner turn and two assistant drafts on starting
> subagents with the machine in mind. Verified at `main@085ea0bb8`. Executable work:
> [`road-to-a-spawn-the-machine-can-carry`](../roadmaps/road-to-a-spawn-the-machine-can-carry.md).
> **Nothing here is implemented.**

![One sampler, one verdict, two readers](assets/spawn-admission.svg)

## 1. What the owner asked

> "Aktuell starten und verteilen wir Subagents einfach so. Wie wäre es, wenn AC und Nexus aber <!-- md-language-check: ignore -->
> die aktuelle Systemleistung und Ressourcen dabei beachten, und z.B. nur 80 oder 90% nutzen, <!-- md-language-check: ignore -->
> damit das System stabil bleibt." <!-- md-language-check: ignore -->

| Want | Where it landed |
|---|---|
| AC **and** Nexus look at the machine before a start | one verdict file both read (Phase 1–4) |
| "only 80 or 90 %" | both numbers run as shadow candidates; the dial's shape is OQ-RA1 |
| the system stays stable | acceptance AC-1, measured on the owner's own case |
| learn from other systems | both drafts' research, described without names; their documented failures become reader fixtures |
| a roadmap, looped three times | the drafts did; this round merged them into one |

This is the **third arrival** of the same complaint (2026-10-20: "five sessions, four subagents
each, machine stays usable, no loss of agent quality"; two arrivals on AC's orchestration stub).
The earlier answer was right and recorded but unreachable: admission stayed gated behind a
measurement nobody ran. Phase 0 is that measurement.

## 2. What the tree says

```mermaid
flowchart TB
  subgraph AC[Agent Config — today]
    A1[subagents.max_parallel = 3<br/>blind to machine and other sessions]
    A2[spawn guard: shadow only<br/>counts open dispatches per repo]
    A3["pressure" = plan quota,<br/>not memory or CPU]
  end
  subgraph NX[Agent Nexus — today]
    N1[swarm starts up to 12 sessions<br/>in sequence, no waiting state]
    N2[start admission checks the account only]
    N3[crowd runs already read a process tree<br/>pid + start time]
  end
  F[(no product code reads<br/>the machine before a start)]
  A1 & A2 & A3 & N1 & N2 --> F
  N3 -. reused by Phase 0 .-> M[tree weight per agent]
```

Also on record: a fourteen-lane run saturated CI, and "tmux could not fork (pty limit reached)"
— the machine has already run out twice.

## 3. Two drafts, one plan

The two drafts answer the same turn in parallel; they are not revisions. Where they disagree:

| Question | Draft A | Draft B | Plan |
|---|---|---|---|
| unknown reading | never holds | defers starts | never holds (OQ-RA4) |
| override | "start anyway" | no force-start | start anyway lifts only the machine hold |
| how much | fixed reserve | percentage profiles | owner's 80 / 90 % as candidates (OQ-RA1) |
| running processes | never touched | cgroups, Job Objects | owner-gated (OQ-RA3) |
| state | one verdict file | SQLite lease store | verdict file; leases stay parked |
| AC | after the writer freeze | edits directly | freeze holds; AC steps are handovers |

## 4. Build order

```mermaid
flowchart LR
  P0[Phase 0<br/>measure 5×4<br/>owner's machine] --> P1[Phase 1<br/>contract · readers<br/>pure verdict]
  P1 --> P3[Phase 3<br/>Nexus holds<br/>swarm `waiting`]
  P1 --> P2[Phase 2<br/>AC shadow<br/>after 6.2]
  P2 --> P4[Phase 4<br/>AC holds<br/>owner ruling]
  P0 -->|tool children dominate| P5[Phase 5<br/>heavy children]
  P3 -.trigger: remote start.-> P6[Phase 6<br/>remote capacity]
```

Phase 1 and Phase 3 need no owner answer and can run before Phase 0 lands, but no threshold
is set until Phase 0 does.

## 5. Owner questions

OQ-RA1 dial · OQ-RA2 may AC hold · OQ-RA3 lower start priority · OQ-RA4 stale reading ·
OQ-RA5 start anyway per tier · OQ-RA6 where readers live · OQ-RA7 recorded failure — options
and recommendations in the roadmap and in [06](06-decisions-risks-open.md) § Round ra/vz.
