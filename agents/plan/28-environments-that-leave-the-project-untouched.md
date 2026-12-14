# 28 — Environments that leave the project untouched

> Round `inbox-2026-12-k` (2026-12-13): the owner reviewed PR #199 (plan
> [27](27-an-environment-with-its-own-room-and-name.md)) with two assistants and handed back the
> chat and two final drafts, each three loops deep. Verified at `main@9e52c1cd9c`. Executable
> work:
> [`road-to-environments-that-leave-the-project-untouched`](../roadmaps/road-to-environments-that-leave-the-project-untouched.md)
> (new) and the three round `-j` files, corrected:
> [`road-to-two-environments-side-by-side`](../roadmaps/road-to-two-environments-side-by-side.md)
> (rewritten, generic),
> [`road-to-an-environment-with-its-own-room-and-name`](../roadmaps/road-to-an-environment-with-its-own-room-and-name.md)
> (Phase 6 gone, wrapper outside the tree) and
> [`road-to-an-environment-that-says-what-it-runs`](../roadmaps/road-to-an-environment-that-says-what-it-runs.md)
> (two regression cases). The product roadmap
> [`road-to-an-environment-every-tree-can-start`](../roadmaps/road-to-an-environment-every-tree-can-start.md)
> lost its handover list to the projects. **Nothing here is implemented.**

![The project stays untouched, the wrapper does the work](assets/environment-untouched-boundary.svg)

## 1. What the owner asked

> "Was genau macht die Roadmap in dem PR? Ich will ja weder [das Projekt] umbauen, noch [das Vergleichswerkzeug] nutzen. Ich will nur wissen was wir nutzen und bei uns einbauen können" <!-- md-language-check: ignore -->
>
> "Wichtig ist, dass wir an den Projekten nichts umbauen müssen. Ein Wrapper aussen drum, wie schon geplant ist ok. Aber wir wollen ja die eigentlichen Projekte nicht mehr verändern als nötig. Durch getrennte Haupt-Container sollte das ja problemlos möglich sein." <!-- md-language-check: ignore -->
>
> "Gehe mit der aktuellen Analyse in die Tiefenanalyse mit allem was Du nun weißt. Loope dort auch wieder 3 mal, bis zur finalen Roadmap" <!-- md-language-check: ignore -->

And, the same day, about the plan itself: the company and its repositories are not to be named
in this repository. They are called "consumer" in the tracked tree since this round.

| Want | Where it landed |
|---|---|
| neither change the project nor use the reference tool | every step that did either removed (§ 3); the constraint written into all four files |
| only what we can use and build in | § 4: every idea kept, made generic, with its owner step |
| a wrapper around the projects is fine, change them no more than necessary | the new file's floor: no file in the tree that `git status` shows; the handover list to the projects replaced by "What the wrapper does" |
| separate main containers should make it work | tested, not assumed: an inventory, then a time-boxed engine spike (§ 5, K2) |
| a deep analysis, three loops | the two final drafts did; this round verified them, reproduced two defects and settled two conflicts in the council |
| (invocation) new roadmaps, adjust the old ones, a plan with diagrams, ship it | this page, two graphics, the files above |

## 2. Where each draft went

```mermaid
flowchart LR
  PR[PR 199<br/>three roadmaps,<br/>plan 27] --> C[owner review<br/>with two assistants]
  C --> M[master v3<br/>project untouched:<br/>18 of 18 items need<br/>no project change]
  C --> V[v6 zero change:<br/>runtime copy,<br/>two modes, two bugs]
  M --> K{this round<br/>verified at 9e52c1cd9c,<br/>2 defects reproduced,<br/>K1 and K2 to the council}
  V --> K
  K --> U[untouched: new]
  K --> P[side by side: generic]
  K --> R[room and name: trimmed]
  K --> T[says what it runs: +2 cases]
  K --> E[product roadmap:<br/>no handovers to projects]
```

## 3. What came out of PR #199

| Step (round `-j`) | Why it went | What replaced it |
|---|---|---|
| side by side 0.4 — a guard patched into the owner's project, OQ-J1 | changes the project | nothing; the collision check warns (untouched 3.3) |
| side by side 1.1 — upstream tickets per setup fault | asks the project for changes | a wrapper answer or a named limit per fault (R2) |
| side by side 2.1 — the reference tool as a control group, OQ-J2 | uses the tool | the engine spike and the mode comparison |
| side by side 0.1 — a database-identity query against the owner's stack | project-specific, needs credentials, and one database flavour may not know `@@server_uuid` | the generic, read-only collision check (untouched 3.3) |
| room and name Phase 6 — a PR to the tool, keep or replace it with its author | uses and changes the tool | removed; the one-writer rule went generic (untouched 3.4) |
| room and name 2.2 — `./stack` in the tree via `info/exclude` | a file in the tree, shared by every linked worktree | a wrapper on the `PATH`, nothing in the tree |
| room and name Deferred — the tool's instances in Nexus | uses the tool | removed |
| product roadmap handovers G1–G4 — changes the project delivers | changes the project | "What the wrapper does", one row per measured item |

## 4. What we use and build in

| Idea (from the analysis) | Generic form here | Owner step |
|---|---|---|
| a project-specific list of changes | none of 18 items needs one | product roadmap § Handovers |
| the tree stays clean | fingerprint test on a disposable clone; mounts instead of tree files | untouched 1.1–1.3 |
| setup writes into the tree | found read-only first, answered with volumes; a runtime copy only if that fails | untouched 1.5–1.6 |
| nested repositories, external networks | unambiguous mapping, networks and aliases kept, wiring compared | untouched 2.1–2.3 |
| a terminal that hits the right stack | named actions, MCP `actions_list` and `environment_run` | untouched 3.1 |
| separate logins on one host | a mounted session setting; host names only if that fails | untouched 3.2, room Phase 1 |
| a second stack started by hand | detected and warned about, never prevented | untouched 3.3–3.4 |
| a profile outside every repository | found from the folder, shipped without git | untouched 4.1–4.2 |
| fixture projects instead of a real one as the gate | Project A and B, in CI against a real engine | side by side Phase 0 |
| separate main containers | inventory, spike, comparison | side by side 2.1–2.3 |
| per-component repair, abort and resume | four acts; a reopen continues its own state | side by side 1.2 |
| names, own images, an engine, leases, warm environments | each behind a measured gate | room and name |
| capacity that counts everything | plus a nested engine at 0 B reads `unknown` | says what it runs 3.1 |

## 5. Two conflicts, settled by the council

| # | Conflict | master v3 | v6 | Council (2 of 2, nothing billed) |
|---|---|---|---|---|
| K1 | where the wrapper may write | mount rendered files; a tree file only if git ignores it | no write into the checkout at all; a private runtime copy with sync | **mount by default, tree file only if ignored and never over a file AE did not create**; prove it on a disposable clone, use it as a tripwire on the live tree; find what setup writes with a read-only tree first; a runtime copy only as an opt-in mode and not before the engine spike |
| K2 | when an engine per environment is tried | only behind a measured gap | a prototype in the first comparison | both seats: inventory first, a bounded spike, no per-project promise before results; **split** on whether the spike waits for a gap. Chair: it does not — the owner named separate main containers; dissent recorded |

![Two runtime modes, chosen by measurement](assets/environment-two-modes.svg)

## 6. The order

```mermaid
flowchart TD
  F[side by side Phase 0<br/>fixture projects A and B,<br/>CI with a real engine] --> U1
  U1[untouched Phase 1<br/>fingerprint, mounts,<br/>what setup writes] --> U2
  U2[untouched Phase 2<br/>one tree per path,<br/>networks kept, wiring checked] --> I
  T[says what it runs<br/>Phases 1–3] --> G
  I[side by side 2.1<br/>inventory] --> S[2.2 engine spike,<br/>3 days]
  S --> CMP[2.3 compare modes]
  U3[untouched Phase 3<br/>named actions,<br/>collision check] --> G
  CMP --> G{gate G-pair:<br/>matrix on two machines}
  G --> RP[side by side Phase 3<br/>real project, unchanged]
  G -->|concurrent login fails| N[room: names]
  CMP -->|engine picked or gap| E[room: engine tier]
  U1 -.->|setup writes outside<br/>ignored paths| CP[untouched 1.6<br/>runtime copy]
  S -.-> CP
```

| Lane | Can start now | Waits on |
|---|---|---|
| side by side Phase 0 (fixtures) | yes | nothing |
| untouched Phases 0–2 | yes | fixtures for acceptance |
| says what it runs Phases 1–2 | yes | nothing |
| untouched Phase 3, 4 | yes | nothing |
| engine spike | after untouched 2.1–2.2 and the inventory | nothing outside the platform |
| real project touchstone | after gate G-pair | the owner's machine |
| room phases, runtime copy | no | their gates |

## 7. Effort, as v6 estimated it

v6 priced packages 0–3 (clean the plan, test projects, the external wrapper, the mode
comparison) at 9–15 person-days and the whole base at 21–35. These are a draft's estimates, not
measurements; this plan uses them only for order. A production engine tier on several operating
systems, a company DNS zone and warm pools are priced separately; a pass on a Linux host proves
nothing for macOS or Windows.

## 8. Owner questions

Dropped: OQ-J1 (a guard in the owner's project) and OQ-J2 (the reference tool's author). Still
open from round `-j`, unchanged in substance; both assistants' recommendations in the chat are
listed beside this round's:

| ID | Question | Recommendation |
|---|---|---|
| OQ-J3 | LAN with a secure context: a company certificate and DNS zone, or LAN sharing stays plain HTTP with a stated limit? | not before host mode is proven locally; one assistant: yes once LAN previews are needed |
| OQ-J4 | Is Safari a required browser? | treat as yes until answered (`path` stays the default); one assistant: yes |
| OQ-J5 | "Eight": previews or fully active stacks? | decide after the profile table (side by side 4.1); one assistant: eight parallel, two of them fully active |
