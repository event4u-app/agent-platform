# 25 — An environment every tree can start

> Round `inbox-2026-12-i` (2026-12-11): one owner transcript with three owner turns, three
> drafts answering it, their consolidation, and a local analysis of 45 days of session logs and
> the running Docker state. Verified at `main@ca7462b08`. Executable work:
> [`road-to-an-environment-every-tree-can-start`](../roadmaps/road-to-an-environment-every-tree-can-start.md)
> (the product) and
> `NX: road-to-environments-started-from-nexus` (done, archived: `apps/agent-nexus/agents/roadmaps/archive/road-to-environments-started-from-nexus.md`)
> (the Nexus surface). **Nothing here is implemented.**

![One engine, three doors, one environment per tree](assets/environment-architecture.svg)

## 1. What the owner asked

> "ich will, dass wenn wir 8 sessions haben, wir auch 8 instanzen nebeneinander laufen lassen <!-- md-language-check: ignore -->
> können. und ich will da dinge ein uns aus schalten können. z.b. brauchen wir gps nicht immer <!-- md-language-check: ignore -->
> und es kann default aus." <!-- md-language-check: ignore -->
>
> "dann sollte es auch eine eigene Anwendung sein. Agent Environment, was in Agent Platform ist. <!-- md-language-check: ignore -->
> So dass es andere auch ohne Nexus verwenden können. Ähnlich wie bei Nexus und switch sollte es <!-- md-language-check: ignore -->
> aber auch in Nexus integriert sein […] Und man sollte angeben können wie lange ein environment <!-- md-language-check: ignore -->
> besteht, wenn man es startet. oder eben wenn man es editiert. gerne auch mit einem globalen <!-- md-language-check: ignore -->
> default wert." <!-- md-language-check: ignore -->

| Want | Where it landed |
|---|---|
| eight sessions, eight running copies side by side | product AC-1; slots, a database and a cache per environment (Phases 2, 7) |
| switch parts on and off, gps off by default | product Phase 6, AC-3 |
| api + web + javascript (+ gps) linked, env files present | manifest + renderer + link probe (Phase 2); `ready` only when every edge answered |
| open it in the browser; a colleague by address and port | one gateway per environment (Phase 2), sharing with access protection and a deadline (Phase 8) |
| fits Galawork, variable for others, little setup | `init` proposes the manifest from Compose files (1.5); a second project (Phase 9) |
| quickly local, later the cloud | Compose first; another machine and the cloud deferred with a trigger (Phase 10) |
| its own application, usable without Nexus | `apps/agent-environment`, CLI + MCP (Phases 1–3, 5); own window (Phase 11) |
| integrated into Nexus like Switch: start, end, manage | the Nexus roadmap, all six phases |
| lifetime at start and when editing, global default | three clocks with a value chain (Phase 3; Nexus 2.2–2.5) |

## 2. What the sessions showed

Draft B read 45 days of session logs. The need is real and was **reinvented five times in three
weeks**: a script of `docker run` calls with fixed ports, a Compose file in a scratch folder,
wrappers that read env values out of running containers, a private network with its own test
database, an env file against the shared database. One owner line names the cost: a session
could not do what a parallel session had just done.

```mermaid
flowchart LR
  S1[five self-built<br/>mechanisms] --> P1[knowledge lost<br/>between sessions]
  S2[ports by hand] --> P2[collisions fixed<br/>by sed]
  S3[env read out of<br/>containers] --> P3[secret hook<br/>worked around]
  S4[shared db, cache,<br/>queue workers] --> P4[one branch's migration<br/>hits all others]
  S6[absolute localhost<br/>addresses] --> P6[a colleague's browser<br/>calls its own machine]
  S7[nothing cleaned up] --> P7[containers outlive<br/>their compose file]
  P1 & P2 & P3 & P4 & P6 & P7 --> F[one product with a contract,<br/>a way in and a way out]
```

The container engine had 16 GiB of a 128 GiB machine. That limit, not the machine, decides how
many environments fit — which is why the product reads the engine's limit itself and the
measurement (Phase 0) comes before every default.

## 3. Three drafts, one plan

| Question | A (architecture) | B (local analysis) | C (web research) | Plan |
|---|---|---|---|---|
| where it lives | platform module | concept on the Nexus project | platform building block | **own app** (owner) |
| bound to | workspace | tree set | session | **(project, tree)** — sessions attach |
| browser entry | gateway per host | one port per instance, path routes | router per machine | **gateway container per environment** |
| data | own db volume per env | db per env in a shared server | slices | **shared server, own database; own cache** |
| idle | idle stop | — | idle stop | **owner's lifetime replaces it** |
| real data in LAN | never | ask | — | **data class; `real` is never shared** (OQ-3) |
| own window | yes, shared components | — | — | **yes, after Nexus's** (owner; OQ-10) |

The consolidation had put the own window behind "a named user without Nexus". The owner's turn
names Switch as the model, and Switch has a window; the round restored it as Phase 11.

## 4. Lifetime — three clocks

![Three clocks](assets/environment-lifetime.svg)

```mermaid
stateDiagram-v2
  [*] --> planned: plan
  planned --> starting: up --for
  starting --> ready: every edge probed
  starting --> broken: an edge failed
  ready --> ready: extend · switch · share
  ready --> stopped: lifetime ran out · stop
  broken --> stopped: stop
  stopped --> starting: start (same slot, same address)
  stopped --> removed: retention ran out · remove
  removed --> [*]
```

A changed global default never touches a running environment. A stopped one keeps its database,
slot and address; only the retention removes data. Nobody has to keep a service running:
`sweep` runs on every call, in a supervisor that lives only while something runs, and in the
Nexus service when Nexus is installed.

## 5. Who may do what

| Action | Person | Agent (MCP) |
|---|---|---|
| plan, up, status, url, logs, switch, stop | yes | yes |
| extend | yes | up to the project's maximum (OQ-7) |
| lifetime `never` | yes | no |
| share in the company network | yes, `synthetic` data only (OQ-3) | no |
| remove with data, reset | yes | no |

## 6. Build order

```mermaid
flowchart LR
  P0[Phase 0<br/>measure · two by hand] --> P1[Phase 1<br/>contract · init · plan]
  P1 --> P2[Phase 2<br/>one environment<br/>start to gone]
  P2 --> P3[Phase 3<br/>three clocks]
  P2 --> NX1[Nexus 1–2<br/>bridge · window]
  P2 --> P5[Phase 5<br/>MCP · H1]
  P3 --> NX3[Nexus 3–5<br/>tray · service · sessions]
  P2 --> P6[Phase 6<br/>switches · gps]
  P6 --> P7[Phase 7<br/>data]
  P7 --> P8[Phase 8<br/>share in LAN]
  P8 --> P9[Phase 9<br/>second project]
  NX1 --> P11[Phase 11<br/>own window]
  P0 -.stop rule 3.-> P10[Phase 10<br/>another machine]
  H[harness 1.13 · spawn 1.5 · tree 4.6] -.-> P2
```

Phase 0 is two environments of the real project by hand, before any product code: every number
in the plan (defaults, weights, how many fit) comes from its reading page. The shortest path to
"runs locally, linked, shareable, gps off" is Phases 0–3, then 6 and 8.

## 7. What Galawork changes once

| # | Change | Why |
|---|---|---|
| G1 | one Compose file for one environment: no fixed names, no fixed ports, no shared external network | today's five scripts become one file the product can start eight times |
| G2 | relative addresses; origins and the dev server's allowed hosts from env; host-only cookie with a name per environment | a colleague's browser and two environments in one browser |
| G3 | a template database or a reproducible seed | a database per environment in minutes |
| G4 | a health address for web and API | `ready` means linked |

## 8. Touched roadmaps

| Roadmap | Change by this round |
|---|---|
| `road-to-one-harness-under-every-product` | step 1.13: classifier rows for the new CLI |
| `road-to-a-spawn-the-machine-can-carry` | step 1.5: how a product outside Nexus finds the verdict; OQ-RA6 note |
| `road-to-a-tree-of-its-own-and-one-step-to-ship` | step 4.6: a tree whose environment exists stays (one removal rule) |

## 9. Owner answers (2026-12-11)

All eleven were asked one per turn and answered the same day.

| # | Answer |
|---|---|
| OQ-1 | lifetime 8 h · retention 7 days · share 2 h · warning 15 min |
| OQ-2 | at the lifetime: stop, keep data, slot and address |
| OQ-3 | **real data may be shared** — by a person, with a confirmation per share, 30 min share clock; never by an agent |
| OQ-4 | **an environment repository per project (`<project>-environment`)** holds the manifest — and, by default, everything platform-related: [26](26-an-environment-repository-per-project.md) |
| OQ-5 | alias `agent-env`; manifest `agent-environment.yml` |
| OQ-6 | engine memory decided after Phase 0 |
| OQ-7 | an agent may extend up to the project's maximum, never to `never` |
| OQ-8 | wall clock |
| OQ-9 | another machine only if Phase 0 demands it |
| OQ-10 | own window after Nexus's |
| OQ-11 | environments start on request only |

Two answers went beyond the recommendation (OQ-3, OQ-4); both are written into the roadmaps as
owner decisions D13 and D14.
