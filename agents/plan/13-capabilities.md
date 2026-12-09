# 13 — Capabilities: parts that say what they can do

> Roadmap: [`NX: road-to-parts-that-say-what-they-can-do`](../../apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md)
> (new) · verify-line recipes on harness and bare price · step 1.7 on
> `road-to-agent-config-in-the-platform` (keep `main`'s ruleset as a file, check it against
> GitHub). Member `m4`.

## 1. What came in

The owner asked to improve "AP" after an in-depth look at Intent: what can we learn, use,
adapt. Two independent plans came back. One proposed an intent-driven platform (work contract,
task graph, leases, event recovery, remote, plugins, mobile). The other found four defects in
this tree and six recipes. Checked at `3039c6608`:

| Point | Result |
|---|---|
| work contract, adaptive depth, independent goal review | already owned by harness D13–D16 |
| daemon, task graph, leases, plugins, mobile | not taken — no owner demand; no new listener (O6) |
| "remote rpc method list is not pinned" | **never true**: pinned by `NX:tests/remote.test.ts:53` |
| "Agent Memory stays stopped" | superseded: the owner lifted that on 2026-12-02 (memory E2) |
| open root steps | changed: now 174 open, 41 waiting |

## 2. What survives: the capability map

Small and load-bearing — it is the spine the other six topics read instead of each inventing
a probe.

```mermaid
flowchart LR
  subgraph manifest[Capability map]
    H[engine hello:<br/>protocol + capabilities]
    C[catalogue test:<br/>ops + capability keys]
    R[approval event:<br/>rule + typed reach]
    U[ACP usage_update<br/>+ unknown-kind counter]
  end
  H --> C
  subgraph readers[Readers — no new daemon]
    G[GUI loaders]
    CLI[CLI --json]
    HC[harness owner card]
    MCP[MCP facade]
  end
  H --> G & CLI & MCP
  R --> HC
  U --> G
  E[Nexus engine] --> H
  B[ACP / Codex / Claude bridges] --> R & U
```

| Phase | What lands |
|---|---|
| 0 | records: decisions, not-taken table |
| 1 | the engine says what it can do; one test pins the op list and capability keys |
| 2 | what the host reports is read (ACP `usage_update` → feeds bare price 4.1) |
| 3 | the reach of "always allow" is a typed field; unknown reach ⇒ no "always" |
| 4 | beside Intent: where Nexus stands next to it |

## 3. How the other topics use it

| Topic | Reads from the map |
|---|---|
| doors / MCP ([16](16-voice-and-doors.md)) | the MCP tool list is **projected** from the catalogue, never kept twice |
| bar ([14](14-launch-copy-drop-shot.md)) | which verbs a second window may offer |
| browser ([11](11-browser-and-crowd.md)) | the typed reach for any standing browser grant |
| swarm ([15](15-swarm.md)) | which member engines support `send` and status |
| cost ([10](10-cost.md)) | usage readout per bridge |

## 4. Open owner questions

1. **E1 / O10** — Intent's own NOTICE says it "originated as 'Intent by Augment'". Reword E1, keep it, or verify the NOTICE first? Third arrival; the old answer rested on "unverifiable offline".
2. **Required check on `main`** (agent-config step 1.6): set it now so the ruleset check can start?
3. **Nexus beside Intent**: complementary (accounts and limits under any orchestrator), its own remote start and phone after O6, or both?
