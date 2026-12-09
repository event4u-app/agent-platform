# 03 — Architecture: the layers the seven capabilities share

> Not a new system. Every layer below either exists in the tree at `3039c6608` or is owned by
> one existing roadmap. The seven capabilities are new **doors**, new **orchestrators** or new
> **stores** on top of it. Paths: `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`.

## 1. Layers

```mermaid
flowchart TB
  subgraph DOORS[Doors]
    GUI[Nexus app GUI]
    CLI["CLI: agent-nexus -c / -r / -p / send / answer"]
    SSH["SSH: agent-nexus remote rpc<br/>(Siri, Home Assistant)"]
    MCP["MCP: agent-nexus mcp serve<br/>tiers 0–3 + never"]
    VOICE[Nexus Voice sidecar]
    BAR[The bar]
  end
  subgraph ORCH[Run many]
    SWARM[Swarm placement]
    COUNCIL[AC council / arena / panel]
    CROWD[Crowd runner]
  end
  CORE["Session core<br/>start · resume · send · answer · interrupt · end · list · stream<br/>every input carries its origin"]
  GATE["Harness gate — packages/harness<br/>taint · owner-quote rule · sized effects · class C"]
  subgraph RUN[Where sessions run]
    BRIDGE[Chat bridges: ACP, Codex, Claude]
    TMUX[tmux host sessions]
    SEAT[Agent browser seat]
  end
  PROV[Provider CLIs on the owner's accounts]
  MAP[(Capability map)]
  PRIV[(Privacy registry)]

  DOORS --> CORE
  ORCH --> CORE
  CORE --> GATE --> RUN --> PROV
  RUN -. publish .-> MAP
  DOORS -. read .-> MAP
  ORCH -. read .-> MAP
  BAR & SWARM & VOICE & MCP -. register stores .-> PRIV
```

| Layer | Exists today | New in this round | Owner roadmap |
|---|---|---|---|
| Doors | GUI; CLI `host start --prompt`, `continue`; `ssh … remote rpc` (port-less) | front door aliases, `send`/`answer`, headless `-p`; MCP tiers; voice; the bar | doors, voice, bar |
| Run many | `NX:src/commands/swarm.ts` (PR #26); AC council, arena, bracket, panel | swarm status from facts, blind bundle; council plan validator + tier; crowd runner | swarm, council, crowd |
| Session core | spread over host, bridge and chat code | one module and one contract | doors Phase 3 |
| Harness gate | planned (`packages/harness`, harness Phase 1) | voice/remote/MCP turns are not owner quotes (8.x); `load` effect; browser gate on tool names (Phase 9) | harness |
| Where sessions run | bridges, tmux host, per-account sign-in folder | a second, agent-only browser folder per account | browser |
| Capability map | `remote rpc` op list pinned by test (`NX:tests/remote.test.ts:53`) | engine hello with a capability map, catalogue test, typed "always" reach, ACP `usage_update` read | capabilities |
| Privacy registry | planned (privacy Phase 1) | entries for clip store, `swarms.json`, voice, MCP audit log | privacy |

## 2. One turn, end to end

A spoken request that starts a swarm shows every layer once:

```mermaid
sequenceDiagram
  autonumber
  actor O as Owner
  participant V as Nexus Voice
  participant C as Session core
  participant G as Harness gate
  participant S as Swarm placement
  participant M as Members (own worktrees)
  participant J as AC judge (blind)
  O->>V: "Start two reviewers on this branch"
  V->>V: end of listening (stop 1) — text only, no audio on disk
  V->>O: reads back the command
  O->>V: "senden" (stop 2)
  V->>C: start(origin=voice, text)
  C->>G: turn is not an owner quote → effect check
  G-->>C: allowed: start own children (tier 2)
  C->>S: swarm-plan, dry run shown
  S->>M: one session per member, own account
  M-->>S: status from facts: working / needs-you / done
  S->>J: bundle: patch + facts, shuffled labels, no tool names
  J-->>S: pick + reason (judge tainted, read-only)
  S-->>C: card: label → member
  C-->>V: announce result
  V-->>O: "Member B, reason: …"
```

## 3. The capability map

Every door and orchestrator above needs to know what a part can do: does this engine take
`send`? Does this bridge report usage? Is "always allow" scoped to a path or to everything?
Today each consumer would probe or guess. The map makes the part say it once.

```mermaid
flowchart LR
  E[Nexus engine] -->|hello: protocol + capabilities| MAPX[(map)]
  B[ACP / Codex / Claude bridges] -->|usage_update, approval reach| MAPX
  SWX[Agent Switch bridge] -. capability probe .-> MAPX
  MAPX --> T[catalogue test:<br/>new op without entry = red]
  MAPX --> GUIX[GUI loaders]
  MAPX --> CLIX[CLI --json]
  MAPX --> MCPX[MCP tool list<br/>projected, not kept twice]
  MAPX --> HC[harness owner card]
```

Rules: capabilities, not versions · unknown means not offered · an unknown "always" reach
means no "always" · the MCP server projects the map instead of keeping its own list.

## 4. Stores and what they may hold

| Store | Holds | Never holds | Floor |
|---|---|---|---|
| clip store (bar) | clean clips, personal, mode `0600` | anything the guard hit (OS markers, ignore list, credential patterns, OCR text); kept masked in memory only | privacy step for the clip store; credential refused |
| `swarms.json` | placement, member ids, status, labels | prompt text, comparison notes — **today it holds both** | swarm Phase 1 restores privacy T8 |
| voice | settings, grammar, optional transcripts by opt-in | audio | "audio never on disk" acceptance |
| MCP audit log | tool, tier, origin, outcome | arguments with untrusted text unmarked | doors Phase 7, privacy step |
| browser agent seat | the agent's own sign-ins | the user seat's cookies | one folder per seat, never shared |

## 5. Reach between machines

```mermaid
flowchart LR
  subgraph Own[Own machines]
    A[Laptop: Nexus] -- SSH remote rpc --> B[Desk: Nexus]
    P[iPhone Shortcut / Siri] -- SSH --> A
    HA[Home Assistant] -- SSH --> A
  end
  subgraph Later[Only if platform O6 = yes]
    R[Relay / public API]
    AL[Alexa / Google free text]
    CM[Cloud MCP hosts]
  end
  R -. blocked .-> A
  AL -. blocked .-> A
  CM -. blocked .-> A
```

Nothing listens on a port. Everything that needs a vendor cloud to call in stays behind O6.

## 6. Trees and views (round `inbox-2026-12-e`)

Two additions sit beside the layers above, not on top of them:

```mermaid
flowchart LR
  subgraph Doors
    APP[app]
    CLI[terminal door]
    SW[swarm]
    ACX[agent-config]
  end
  Doors --> START[session start]
  START --> TREE[one tree shape<br/>repo/.worktrees/name]
  TREE --> CORE[session core]
  CORE --> SHIP[ship: one preview<br/>commit · push · PR]
  SHIP --> GATE[harness push check]
  ENG[engine] -- watch: topic notices --> SHELL[Tauri shell] --> VIEWS[view loops<br/>re-read on notice]
  VIEWS -- if-rev --> READ[CLI reads<br/>unchanged = no parse]
```

- **Trees** are a property of the start, not a new layer: git and the provider make them; the
  removal rule is agent-config's. See [17](17-worktrees-and-ship.md).
- **Views** stay readers of the CLI's `--json`; the engine only says *which topic changed*. No
  view, notice or attach snapshot holds prompt text on disk. See [18](18-views-that-are-told.md).

## 7. Projects and files (round `inbox-2026-12-g`)

A project is configuration, not a layer: it decides *where a start lands* and *what a view
shows*; what an agent may change is the reach written on the launch, and the harness reads that.

```mermaid
flowchart LR
  REG[(projects.json<br/>CLI writes)] --> RES[resolution module<br/>→ session core]
  ACX[agent-config<br/>linked_projects fallback] -. reads .-> REG
  Doors[every door] --> RES
  RES --> START[session start<br/>cwd = main repo or pick]
  START --> L[(launch record<br/>project · revision · reach)]
  L --> GATE[harness: inside = reach]
  L --> GIT[Git per checkout<br/>flyout · Changes · Ship]
  REG --> PG[Projects page<br/>project Git read view]
  REG --> TREE[project tree<br/>members at the root]
  TREE --> FS[file service<br/>resolved paths · journal]
  FS --> REF[find usages · move plan]
  REF -. on request .-> AGENT[agent check<br/>read-only, under the gate]
```

- **One writer, two readers.** Nexus's CLI writes `projects.json`; the window and agent-config
  read it. No second database, no daemon. See [20](20-projects-that-know-their-repositories.md).
- **Files are a service, not a renderer feature.** File references carry a checkout and a
  relative path; every write is journaled first; nothing touches Git's index. See
  [21](21-a-project-tree-that-keeps-its-references.md).
