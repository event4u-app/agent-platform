# 11 — Browser and crowd: the agent's own door, and a crowd of code

> Roadmaps: [`NX: road-to-a-browser-the-agent-enters-by-its-own-door`](../../apps/agent-nexus/agents/roadmaps/road-to-a-browser-the-agent-enters-by-its-own-door.md)
> (new) · [`road-to-a-crowd-that-asks-before-it-arrives`](../roadmaps/road-to-a-crowd-that-asks-before-it-arrives.md)
> (new) · steps on [`road-to-one-harness-under-every-product`](../roadmaps/road-to-one-harness-under-every-product.md).
> Member `m2`. The browser subject has now arrived **six times in ten days** while platform
> O3 stays open — so O3 is put to the owner as numbered options ([06](06-decisions-risks-open.md)).

## 1. The browser: a second seat, not a new app

Today agents already drive browsers through the host's own tools, with no gate. The plan does
three things that need no app:

1. Every account gets a **second, agent-only browser folder** (the *agent seat*) beside the
   person's (the *user seat*). The person signs in to a site a second time inside the agent
   seat; the user seat is never automated.
2. The host's own browser tool drives the agent seat under an **origin list Nexus writes**.
3. The **harness gate attaches to tool names**, not to a missing product: every page read
   taints the turn; an action on a signed-in origin is class C; a sign-in wall or an unknown
   origin parks a question; an uncertain write is never replayed.

```mermaid
flowchart TD
  U[Owner] -->|task| S[Session started by Nexus]
  S -->|folder, origin list, scripts off| T[Host browser tool]
  T --> L{leg}
  L -->|default| P[Public leg: temporary folder]
  L -->|account switch on| A[Agent seat: own folder,<br/>owner signed in once]
  US[User seat: for a person,<br/>never automated]
  T -->|every call| G[Harness gate]
  G -->|read| TA[taint the turn]
  G -->|act on signed-in origin| C[class C: owner quote or owner]
  G -->|wall / unknown origin| Q[question parked]
```

Engines named in the sources (Obscura, Kitesurf, Lightpanda) contribute **requirements and a
fixture course**, not code. The older `agent-browser` discovery contract is not run while the
name collides.

## 2. The crowd: "browser swarms" become a crowd run

The owner wants 10–20 users on a site before go-live. Sending 20 agents is slow, costly and not
repeatable. A **crowd run** is code: an agent writes one visit, code replays it N times, agents
read the evidence.

```mermaid
flowchart LR
  O["Owner: 20 visitors on area X"] --> W[Agent writes the visit]
  W --> SH[Visit shown, load computed by code]
  SH --> L{harness load table}
  L -->|local, or staging opened with load: yes| R[Runner replays N times<br/>foreign hosts blocked]
  L -->|production or unknown| ASK[Card with the size — every run]
  ASK -->|yes, read-only, small| R
  R --> EV[Evidence: routes, timings, errors<br/>run twice]
  EV --> REP[Ranked report — no capacity claim]
  REP -.optional.-> X[Explorers: a swarm preset<br/>on the public leg]
```

| Rule | Why |
|---|---|
| `load` is its own harness effect, with a size | a read and 500 requests are not the same risk |
| production is asked on **every** run | a staging answer must not carry over |
| no capacity claim from one machine | findings must exceed run-to-run spread |
| no model in the timed path | timings would measure the model, not the site |
| safety stops never a paid feature | paid roadmap floor |

"Swarm" stays the word for agent sessions ([15](15-swarm.md)); the crowd's explorer part is a
swarm preset and is owned there.

## 3. Open owner questions

1. **O3 / BQ1** — standalone Agent Browser: (1) not now, second seat + gate · (2) a person's pane in Nexus · (3) an Electron app · (4) a Chromium fork. Recommendation: (1).
2. **BQ2 + BQ3** — may agents act inside signed-in sessions, only in the agent seat where you sign in a second time per site? Recommendation: yes, `act` origins only, class C.
3. **CQ2 + CQ7** — may staging/review run unasked once marked `load: yes`, and what does each of those systems share with production?
4. Owner decisions from the first delivery: the per-site session switcher, "send page to a session" (its no-app path is in the bar, [14](14-launch-copy-drop-shot.md)), company-wide use, withdrawing the v1 `agent-browser` contract.
