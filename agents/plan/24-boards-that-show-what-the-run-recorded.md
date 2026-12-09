# 24 — Boards that show what the run recorded

> Round `inbox-2026-12-vz` (2026-12-09): two owner transcripts (seven turns, 2026-12-01 to
> 2026-12-07) and seven plan proposals about visualising agents — an agent office, a
> gladiator arena, a plugin system with 3D. Verified at `main@085ea0bb8`. Executable work:
> [`NX: road-to-boards-that-show-what-the-run-recorded`](../../apps/agent-nexus/agents/roadmaps/road-to-boards-that-show-what-the-run-recorded.md)
> and [`NX: road-to-packs-that-carry-only-looks`](../../apps/agent-nexus/agents/roadmaps/road-to-packs-that-carry-only-looks.md).
> **Nothing here is implemented.**

![An arena match is a recorded fight](assets/arena-exchange.svg)

## 1. What the owner asked, in order

| Turn | Owner (short) | Kind |
|---|---|---|
| T1 | animated "software agency" views of agents exist online | want |
| T2 | how much does it use? — only active while the view is open; a real arena where bots fight, gladiator-style; same for council | question · **constraint** · want |
| T3 | deep analysis, loop three times, final roadmap | instruction |
| T4 | a module/plugin system: 2D default, 3D as plugin; install from our repo, from other repos listed by PR against a backlink, or as zip; plan it **from the start** | want · **constraint** |
| T5 | how do you rate the feature? | question |
| T6 | "Gladiator mag so nicht funktionieren"; plan it differently; honest, critical; no wasted time, no junk; only if it works and makes sense; **step back if something gets worse** | decision · **constraints** | <!-- md-language-check: ignore -->
| T7 | deep analysis, loop three times, final roadmap | instruction (third time) |

The loop instruction arrived three times and produced seven proposals, none adopted. This
round ends that: one adopted roadmap, one contract-first packs roadmap, and O-F withdraws the
rest.

## 2. The finding that changes T6

```mermaid
flowchart LR
  C1["Assistants, 12-01:<br/>lines don't really fight"] --> T6["Owner, 12-07:<br/>Gladiator won't work"]
  T6 --> P[plans drop the fight]
  V["Tree at 085ea0bb8:<br/>attack → defence → revision → verdict<br/>8 files per match, 13/13 present"] -.contradicts.-> C1
  V --> OA[O-A back to the owner]
```

The arena **is** a fight, recorded file by file; Nexus just never reads it. So the first
thing worth building is not a new scene — it is showing the exchange that already exists.

## 3. Lineage of the proposals

```mermaid
flowchart TB
  subgraph G[Broad line]
    G1[chat answers] --> G2[visual orchestration V3] --> G3[extension platform V4] --> G4[evidence-first observability]
  end
  subgraph T[Tree-reading line]
    T1[scene] --> T3[boards]
    T2[plugins] --> T3
  end
  T3 --> R[adopted, corrected:<br/>boards roadmap]
  G4 -->|freshness · read-only history · blind seats| R
  T2 -->|installer · lock · frame test| K[packs roadmap]
  G3 -->|install sources · manifest| K
```

What the adopted roadmap corrects in the boards proposal: its 1.4 (sheets at 1×) would break
the published 192×208 pet-pack layout, so the app gets a 1× copy and the export stays; its
4.3 (packs from a folder) had no way out, so it moved to the packs roadmap with `pack remove`
and `delete_path`. Three points only the observability proposal had are folded in: run-file
freshness (a watched board can lag up to 60 s today), history without live controls, and blind
seats staying blind during playback.

Dropped silently between proposals and now named: run-to-run comparison, export / presentation
mode, a time axis — each in the roadmap's Deferred table with a trigger. Office, factory,
mission control, court and panel scenes: non-goals (the operations surfaces already exist).

## 4. Build order

```mermaid
flowchart LR
  B0[0 probe<br/>3 runs · cost open/closed] --> B1[1 repairs<br/>table stays · roles · one motion · sheets · freshness]
  B1 --> B2[2 exchange<br/>strip · flyout · effects]
  B2 --> B3[3 playback<br/>council history · one match]
  B2 --> B4[4 experiments<br/>figures · gladiator costume<br/>each with removal test]
  K0[packs 0<br/>contract now] --> K1[packs 1<br/>add · list · remove<br/>after O-B]
  K1 --> K2[2 list by PR + backlink] --> K3[3 frame test, 3 OS] --> K4[4 renderer plugins, 3D]
```

## 5. The owner's constraints, as tests

| Constraint | Acceptance |
|---|---|
| only active while open | closed or hidden: no timer, read, decoded sheet or subscription |
| 2D default | the DOM board stays; no canvas / game / 3D engine in the core |
| works and makes sense | every effect names the file that caused it |
| no junk, no wasted time | each phase complete on its own |
| step back if worse | each experiment ships a removal test that deletes the code on failure |
| plugin system from the start | `NX:docs/contracts/packs.md` before the first pack |

## 6. Owner questions

O-A arena after the correction · O-B plugin schedule · O-C zip reader · O-D time axis ·
O-E reading attacks mid-run · O-F withdraw the old proposals — options and recommendations in
the roadmaps and in [06](06-decisions-risks-open.md) § Round ra/vz.
