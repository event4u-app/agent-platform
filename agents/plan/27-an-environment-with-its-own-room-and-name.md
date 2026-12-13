# 27 — An environment with its own room and name

> Round `inbox-2026-12-j` (2026-12-13): one owner transcript and five roadmap drafts in two
> revision chains, each consolidated by an independent final draft, comparing Agent Environment
> with a colleague's Consumer instance manager (GS). Verified at `main@2d89878f53`. Executable
> work:
> [`road-to-an-environment-that-says-what-it-runs`](../roadmaps/road-to-an-environment-that-says-what-it-runs.md)
> (truth),
> [`road-to-two-environments-side-by-side`](../roadmaps/road-to-two-environments-side-by-side.md)
> (protection and the reference) and
> [`road-to-an-environment-with-its-own-room-and-name`](../roadmaps/road-to-an-environment-with-its-own-room-and-name.md)
> (gated growth). The product roadmap
> [`road-to-an-environment-every-tree-can-start`](../roadmaps/road-to-an-environment-every-tree-can-start.md)
> was adjusted. **Nothing here is implemented.**

> **Corrected by round `inbox-2026-12-k` — read [28](28-environments-that-leave-the-project-untouched.md)
> first.** The owner wants neither the project changed nor the reference tool used. Gone since:
> the guard in the owner's project (OQ-J1), upstream tickets, the reference tool as a control
> group and as a PR target (OQ-J2), the room file's Phase 6. The side-by-side file is generic now
> (`road-to-two-environments-side-by-side`). The tables below are this round's record and keep
> their wording; where they name a removed step, § 3 of plan 28 says what replaced it.

![Protect, tell the truth, compare, then grow behind gates](assets/environment-gated-growth.svg)

## 1. What the owner asked

> "Ich will agent platform noch weiter verbessern. also analysiere den aktuellen stand und auch <!-- md-language-check: ignore -->
> [consumer-stacks] einmal in der tiefe. […] was können wir lernen, nutzen und adaptieren? […] <!-- md-language-check: ignore -->
> und basierend auf dieser analyse planst du eine roadmap. im anschluss startest du noch einmal <!-- md-language-check: ignore -->
> von vorne […] hinterfragst entscheidungen und schaust wo wir noch besser werden können. diesen <!-- md-language-check: ignore -->
> loop wiederholst du 3 mal" <!-- md-language-check: ignore -->
>
> "Gehe mit der aktuellen Analyse in die Tiefenanalyse mit allem was Du nun weißt. Loope dort <!-- md-language-check: ignore -->
> auch wieder 3 mal, bis zur finalen Roadmap" <!-- md-language-check: ignore -->

| Want | Where it landed |
|---|---|
| deep analysis of the platform and of GS | two chains of drafts (one per assistant), each three loops, then a deep loop ×3 → two final drafts; this round verified both against the tree (§ 3) |
| what to learn, use, adapt | § 4: name, hand, room, occupancy, env reconciliation, per-component repair — each with a disposition |
| a roadmap, questioned three times | three roadmaps, decisions recorded, conflicts settled by the council (§ 5) |
| (this invocation) new roadmaps, adjust the old one, a plan with diagrams | the three files above; the product roadmap's relates, deferred row, risk row and a findings section; this page |

## 2. Two chains, one answer

```mermaid
flowchart LR
  subgraph C1[Chain one]
    A1[draft v4<br/>risk first:<br/>room, name, hand] --> A2[master v7<br/>18 claims checked,<br/>guard in consumer-api first]
  end
  subgraph C2[Chain two]
    B1[draft v1<br/>no access to GS] --> B2[draft v2<br/>GS read] --> B3[final v5<br/>truth first,<br/>packages A/B/C]
  end
  A2 --> R{this round:<br/>verified at 2d89878f53,<br/>4 conflicts to the council}
  B3 --> R
  R --> T[truth]
  R --> G[two Consumer environments]
  R --> N[room and name, gated]
```

The two final drafts agree on more than they differ: **truth before comfort**, **GS stays the
reference**, **one writing tool per environment**, **no pool, no daemon, no importer without a
measurement**. They differ on four points (§ 5).

## 3. What the tree says

![Three statements instead of one ready](assets/environment-three-statements.svg)

| Claim | Status at `2d89878f53` |
|---|---|
| `ready` counts a 404 as answered | holds — `probe.ts:21` |
| capacity counts only own containers; empty → `go` | holds — `capacity.ts:119-121` |
| one missing stats line halves the estimate | holds — `capacity.ts:124-131` (final v5 reproduced it in isolation) |
| `switch` and a heavier profile skip capacity | holds — `switch.ts:10`, `up.ts:32` |
| a missing tree silently runs `main` | holds — `trees.ts:26` |
| Agent Environment only writes outside the tree | **never true** — `render.ts` writes tree files under a hash guard |
| environments started by Agent Environment drop external networks, refuse forbidden hosts | holds — `compose.ts:129-155`, `render.ts:118` |
| Nexus's native share dialogs name no machine (final v5's package A1) | **already fixed** — PR #196, merged before this round |
| GS appears nowhere in this repository | holds — zero matches |
| a second Consumer checkout started by hand reaches the main customer DB with `--fresh` | **derived** from consumer-api's code by the drafts; never executed — Phase 0 of the Consumer file measures it read-only |

## 4. What GS teaches

| GS has | Disposition | Where |
|---|---|---|
| a host name per instance (proxy + resolver) | adapt, gated: `gateway.mode: host` with `*.localhost`, tenant follows the name | room file Phase 1 |
| wrappers so `make` / `docker compose` in a tree hit the instance | adapt differently: named actions and `environment.howto` first; a `./stack` wrapper only on a counted bypass; a generated `GNUmakefile` declined | Consumer file 2.4, room file Phase 2 |
| an engine per instance | adapt, gated, on the machine model's simulated machine; memory limit mandatory; Sysbox on Linux | room file Phase 4 |
| claim / release / orphan detection | adapt as leases with generation, provider-neutral (GS sees Claude sessions only) | room file Phase 5 |
| env reconciliation with seven states | adapt per key, only where a project needs the tree's `.env` | room file 2.3 |
| per-component diagnosis and repair | adopt: setup, start, check, repair as four acts | Consumer file 1.2 |
| release keeps the database | **declined** for a pool: data always fresh from the template | room file, Deferred |
| clones the main DB silently when it runs | **declined**: real data only explicitly, shown in status | truth file 4.1 |
| three setup faults worked around | test one by one; only reproduced faults go upstream | Consumer file 1.1 |

## 5. Four conflicts, settled by the council

| # | Conflict | Chain one | Chain two | Council (2 of 2) |
|---|---|---|---|---|
| D1 | the second-checkout chain | a guard in consumer-api first | not reproduced, measure first | **measure read-only** (`@@server_uuid`), then propose the guard (owner: OQ-J1), warn meanwhile; plus: AE refuses `up` when a forbidden host resolves outside its project |
| D2 | the terminal | wrappers + `GNUmakefile` in the tree | named actions, no generated Makefiles | **named actions first**; a wrapper only on ergonomics with a counted bypass and a timebox; fail closed on a missing tree before any wrapper (shared `info/exclude`) |
| D3 | host names | a phase after the reference | only if the path profile fails | **only if it fails** — and the deciding test (two logins in one browser context) goes into the reference matrix |
| D4 | three upstream PRs | three PRs | test each | **test each**; `MARIADB_USER` is omitted on purpose; "customer DB missing" may share D1's root cause |

## 6. The order

```mermaid
flowchart TD
  P0[Consumer file Phase 0<br/>read-only chain check,<br/>forbidden hosts, warning] --> T1
  T1[truth file Phases 1–3<br/>sources, three statements,<br/>capacity that counts everything] --> G1
  G1[Consumer file Phases 1–2<br/>first start, matrix on two machines,<br/>named actions] --> G2{gate G2}
  G2 -->|concurrent login fails| N1[room: names]
  G2 -->|bypass counted| N2[room: wrapper]
  G2 -->|stale image| N3[room: own images]
  G2 -->|gap left| N4[room: engine per environment]
  G2 -->|control group done| N6[room: keep, replace or adopt GS — with its author]
  T1 -.->|two starts for one slot| N5[room: leases]
```

| Lane | Can start now | Waits on |
|---|---|---|
| Consumer 0.1–0.3 | yes | a second checkout on the owner's machine |
| Truth Phases 1–2 | yes | nothing |
| Truth Phase 3 | yes, shadow only | the pilot before agents obey it |
| Consumer 0.4 (upstream guard) | — removed in round `-k` | — |
| Consumer 2.1 (control group) | — removed in round `-k` | — |
| Room phases | no | their gates |

## 7. Effort, as the drafts estimated it

Final v5 priced its three packages: A reliability and capacity 5–8 person-days, B Consumer parity
and two environments 7–13, C capacity and allocation 8–14 — 20–35 in total. A1 is already done
(PR #196). These are the drafts' estimates, not measurements; this plan uses them only for order.

## 8. Owner questions

| ID | Question | Recommendation |
|---|---|---|
| OQ-J1 | a guard in consumer-api (`--fresh` refused outside its own project, one `AGENTS.md` line) | **dropped** in round `-k`: the project is not changed |
| OQ-J2 | invite GS's author to the comparison and a small `details` PR | **dropped** in round `-k`: the tool is not used |
| OQ-J3 | a company DNS wildcard zone and certificate | not before host mode is proven locally |
| OQ-J4 | Safari as a required browser | treat as yes until answered (`path` stays the default) |
| OQ-J5 | "eight": previews or fully active stacks | decide after the profile table (Consumer 3.1) |

Answered before this round and not asked again: real customer data may be shared by a person,
one confirmation per share (2026-12-11, OQ-3 of round `-i`).
