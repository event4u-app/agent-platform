# 16 — Voice and doors: a voice that stops when you do, one session behind every door

> Roadmaps: [`NX: road-to-a-voice-that-stops-when-you-do`](../../apps/agent-nexus/agents/roadmaps/road-to-a-voice-that-stops-when-you-do.md)
> (new) · [`road-to-one-session-behind-every-door`](../roadmaps/road-to-one-session-behind-every-door.md)
> (new, root: spans Nexus, Switch, agent-config and Space) · harness step 8.x (voice, remote
> and MCP turns are not owner quotes) · privacy step (voice stores, MCP audit log).
> Member `m7`: four owner turns, 13 files, ~525 KB.

## 1. Four owner turns

| Turn | Ask |
|---|---|
| U1 | Nexus by voice: push-to-talk, listening that ends when the owner stops, agent questions spoken and answered, "Hey Nexus", Siri / Alexa / Google Home |
| U2 | this works with sessions the owner can start — and "CLI or API?" |
| U3 | a `claude`-like Nexus CLI that starts and resumes sessions; is "Agent Core / Agent SDK" the right base? |
| U4 | every product reachable and controllable over MCP, also from private setups — "alles steuerbar" |

<!-- md-language-check: ignore -->

Each turn also asked for three revision loops; the sources did that.

## 2. CLI, not API

The tree already does more than the plans assumed: the CLI starts sessions
(`host start --prompt`), types into hosted sessions (`continue`) and offers a door with no
port (`ssh … agent-nexus remote rpc`). What is missing is text into a chat the app holds, one
session core with a contract, a front door, MCP tiers — and all of voice. So **an API is only
needed for vendor clouds that call in** (Alexa, cloud MCP hosts), which is platform O6.

## 3. Nexus Voice

```mermaid
flowchart LR
  subgraph Voice[Nexus Voice — local sidecar]
    MIC[mic · key · button · 'Hey Nexus'] --> VAD[VAD + end of turn]
    VAD -->|final text only,<br/>audio never on disk| STT[STT: sherpa-onnx or Apple,<br/>chosen by benchmark]
    STT --> GR{fixed grammar?}
    TTS[OS TTS, sentence by sentence] -->|'stopp' stops speaking only| SPK[speaker]
    SPK -. half duplex, tail, self-echo check .-> VAD
  end
  GR -->|command: status, start,<br/>answer, later, deny| CORE[Session core]
  GR -->|else: dictation<br/>to target session| CORE
  CORE -->|question asked, turn end| TTS
```

| Rule | Why |
|---|---|
| **two stops**: the end of listening is not a send | a pause must never send half a sentence |
| a turn of only noise-hallucinated phrases is empty | STT invents "Thank you." in silence |
| approvals by voice are limited; a voice turn is never an owner quote | anyone in the room can speak |
| a measured package, a separate process; no assistant framework, no LLM dispatcher | speed and cost; grammar commands spend no model call |
| "Hey Nexus" only after its false-accept measurement (0.6) | an always-on wake word is a privacy and annoyance risk |

The plain and master revisions differed in five points; the master dropped them. Three were
put back (Apple SpeechAnalyzer as a no-download candidate, the voice hint to the agent at
start, the empty-turn rule). Two became owner question OQ-V1: the "no remote start" rule and
its acceptance criterion.

## 4. One session behind every door

```mermaid
flowchart LR
  subgraph Doors
    GUI[App GUI]
    CLI["nexus / agent-nexus CLI<br/>-c -r -p send answer"]
    SSH["ssh host agent-nexus remote rpc<br/>Siri, Home Assistant"]
    MCP["agent-nexus mcp serve<br/>tiers 0–3, never"]
    V[Nexus Voice]
  end
  GUI & CLI & SSH & MCP & V --> CORE["Session core: start · resume · send ·<br/>answer · interrupt · end · list · stream<br/>+ input origin"]
  CORE --> H[Harness gate:<br/>voice / remote / MCP ≠ owner quote]
  H --> BR[chat bridges] & HOST[tmux host]
  BR & HOST --> AG[Claude Code · Codex · ACP]
```

| MCP tier | May |
|---|---|
| 0 | read status |
| 1 | read content, propose |
| 2 | start own children, send drafts |
| 3 | act on the owner's behalf |
| never | a class no client reaches, enforced in the server |

## 5. Open owner questions

1. **OQ-V1 / O6** — may Siri or Home Assistant **start** sessions? That changes the "no remote start" invariant in `NX:src/remote.ts:14-15`, cited in two roadmaps.
2. **OQ-S5** — the MCP "never" class against the literal "alles steuerbar", and whether cloud hosts (claude.ai, ChatGPT) get reach through a public endpoint.
3. **OQ-S1 – S3** — CLI shape: npm `nexus-cli` already ships a `nexus` bin; the provider's own UI or a Nexus TUI; and "Agent Core" versus the existing `packages/core` account layer.
4. **OQ-V4** — Alexa and Google: fixed phrases through Home Assistant only, or free text (needs O6).

<!-- md-language-check: ignore -->
