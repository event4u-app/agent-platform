# 18 — Views that are told, and a chat no window owns

> Roadmap: [`NX: road-to-views-that-are-told`](../../apps/agent-nexus/agents/roadmaps/road-to-views-that-are-told.md)
> (new) · capabilities Phase 5 (views read
> capabilities, not provider names). Round `inbox-2026-12-e`, member `m1`, owner turn 1.
> Verified at `main@f88c7479c`.

## 1. What the owner asked

> "Ich will agent platform und nexus noch weiter verbessern … was können wir lernen, nutzen <!-- md-language-check: ignore -->
> und adaptieren?" <!-- md-language-check: ignore -->

The reference app is built around a server that owns provider processes and the whole
conversation. That is **not** taken: the Nexus store never holds prompt or answer text. What is
taken are two properties in their smallest form — a view is **told** instead of polling, and a
chat **belongs to no window**.

## 2. Where the cost sits today

```mermaid
flowchart LR
  subgraph Window
    F[useFeeds 10 s]
    T[useTimeline 4 s]
    R[Review · Board · resume ·<br/>swarms · notifications ·<br/>sign-in · sessions-poll]
  end
  F & T & R -->|one new CLI process<br/>per read| CLI[agent-nexus … --json]
  CLI -->|Claude: whole transcript parsed| TR[(transcript)]
  CLI -->|Codex: spawns codex app-server<br/>thread/read with all turns| CX[(rollout)]
  E[engine socket<br/>5 ops, none keeps a connection] -.unused by the GUI.- Window
```

## 3. The target

```mermaid
sequenceDiagram
  participant H as hook / usage refresh
  participant E as engine
  participant S as Tauri shell
  participant V as view loop
  participant C as CLI read
  V->>S: subscribe once (watch)
  H->>E: hook ingest
  E-->>S: {topic:"needs"}
  S-->>V: event
  V->>C: needs --json (one read)
  C-->>V: rows
  Note over V: no notice → slow poll (D2)<br/>no engine → today's interval
  V->>C: timeline --json --if-rev r
  C-->>V: {unchanged:true} (no parse, no app-server)
```

| Phase | What | Where |
|---|---|---|
| 0 | count CLI calls per idle minute; time a 5/20/50 MB read; count Codex processes | VIEWS 0.1–0.3 |
| 1 | `rev` + `--if-rev`: unchanged answers without reading; Codex without a process | VIEWS 1.1–1.3 |
| 2 | a sixth op `watch` sending topic notices; the app listens once; a budget test | VIEWS 2.1–2.4 |
| 3 | "every surface" list in `AGENTS.md`; a store copy before the first schema change | VIEWS 3.1–3.2 |
| — | views ask capabilities, not provider names (103 comparisons in 36 files) | capabilities 5.1–5.3 |
| — | ~~a detached bridge~~ — refused by the owner (OQ-S4 = never) | — |

## 4. A chat no window owns — refused

The owner answered doors OQ-S4 on 2026-12-05: **never**. A chat stays owned by its window
(ADR-009 stands); the terminal attaches between turns only (doors 2.4). The detached-bridge plan
of the source is in the doors Kill register, so a later arrival meets this answer.

## 5. Open

- Gate GA1 (200 ms for a 20 MB read) is decided by the agent with a revisit-if; not asked.
