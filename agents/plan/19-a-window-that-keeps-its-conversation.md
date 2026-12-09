# 19 — A window that keeps its conversation

> Roadmap: [`NX: road-to-a-window-that-keeps-its-conversation`](../../apps/agent-nexus/agents/roadmaps/road-to-a-window-that-keeps-its-conversation.md)
> (new) · tree 1.5 (`gitFacts` in linked worktrees) and 2.3 (a clear is a continuation) ·
> doors estate line. Round `inbox-2026-12-f`, member `m1`. Verified at `main@b605113f0`.

## 1. What the owner wants

> "Ist es möglich, dass chat fenster eine session haben und diese immer halten, auch mit <!-- md-language-check: ignore -->
> jedem clear … eine art automatischen handoff … wenn der verlauf im fenster/chat weiter <!-- md-language-check: ignore -->
> sichtbar bleibt und es für den user wie eine fortlaufende session aussieht." <!-- md-language-check: ignore -->

| Want | Landing |
|---|---|
| one conversation per window across every clear | D1: the chain of `cleared` edges, the window holds its root |
| context stays small | Clear and Compact from the chip; Phase 5 offer at send + **global** opt-in (K2) |
| automatic handoff | D7: carry-over on by default — agent-config's handoff, else a note the agent writes |
| history stays visible, feels continuous | D4 divider, D5 one row, one name, one pin |
| clear button: chat or badge? | **at the badge** (D6); `/clear` in the composer does the same |

## 2. Why it breaks today

```mermaid
flowchart LR
  T[tab id = session key A] --> C[/clear/]
  C --> B[new session id B<br/>same Claude process]
  B -. hook records cleared edge A→B .-> L[(lineage)]
  T -. stays on A (ended) .-> X[window shows a dead session]
  B --> R[B becomes its own list row]
  N[name · pin · tags on A] -. lost .-> B
```

Found in the tree: tab id is the session key (`tabs.ts:36-39`); the bridge takes a session
announcement only once (`claude-bridge.ts:198-204`); the window has no clear (`ipc.ts:1472-1474`);
name and pin live on the key (`store.ts:75-78`); the edge exists but nobody follows it (`hooks.ts:246`).

## 3. The target

```mermaid
sequenceDiagram
  participant U as person
  participant W as window (chip / composer)
  participant B as bridge
  participant AC as agent-config
  participant P as provider
  U->>W: Clear context… (carry-over ticked)
  W->>B: clear (refused if a turn, question or queue is open)
  B->>AC: handoff for the tip (or: one turn, agent writes the note)
  B->>P: /clear or respawn
  P-->>B: init, new id
  B-->>W: successor announced → repoint tab, lease, launch record
  W-->>U: divider: "agent does not have what is above · handoff carried"
```

```mermaid
flowchart TB
  subgraph Window[one tab · one list row · one name]
    P1[part 1<br/>session A] --> D1[divider: cleared · handoff]
    D1 --> P2[part 2<br/>session B]
    P2 --> D2[divider: cleared · note · 2 pins]
    D2 --> P3[part 3<br/>session C = tip]
  end
  P3 -->|timeline reads the chain| TL[(provider transcripts<br/>no Nexus copy)]
```

## 4. Phases

| Phase | What |
|---|---|
| 0 | probes: Claude headless `/clear`, Codex `thread/start`/compact, AC handoff end to end, five real sessions measured |
| 1 | conversation = chain root; tab, row, name, pin, vault follow it; bridge accepts the new id |
| 2 | one history across parts with dividers; "earlier part gone" said, never hidden |
| 3 | bridge `clear`/`compact`; composer commands; **the context chip**; hint strip; hosted terminals |
| 4 | carry-over ladder; fixed-section note; pins |
| 5 | offer at send; **one global opt-in** to do it without asking (K2) |

## 5. Learned from other tools (as the supplied plans read them)

| Tool | Taken |
|---|---|
| Orca | identity by root, "Clear context" wording, never queued, waits for turns |
| Hermes | repoint only after the new transcript exists; fixed note sections, size check |
| t3code | "Compact and send" offer on return |
| OpenCode, Roo, Cline, Cursor | not taken: background summaries and auto-thresholds are model calls and guesses before measurement |

## 6. Decided

- **K2 (owner, 2026-12-05):** offer at send plus an opt-in — **one global setting**, not per account.
- Settled by the owner's words: carry-over on by default; history visible and unchanged; one row.
- Agent's calls: no thread table, no Nexus summary, Claude first, pins only by the person.
