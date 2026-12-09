# 10 — Cost: one unit, cost per solved task

> Roadmap: [`road-to-a-solved-task-at-the-bare-price`](../roadmaps/road-to-a-solved-task-at-the-bare-price.md)
> (existing, extended). Member `m1`, **third arrival** of the subject.

## 1. What arrived

The owner asked on 2026-12-02 whether anything else in Augment's GitHub organisation is useful
to us. Two answers arrived earlier and became Phase 0.2 and Phase 3 of the bare-price roadmap:
nothing is reusable as code, and two of our own defects became visible (hook tool names for
Auggie 1.x, the researcher's reach to the code graph). This delivery is mostly a repeat:

| File | Status |
|---|---|
| three plan files | byte-identical to the round `inbox-2026-12-c` delivery, already consumed |
| first block of the transcript | byte-identical to the round `inbox-2026-12-b` answer |
| "Revision 4" + its condensed roadmap | **new**: 15 work packages AUG-00 … AUG-14 |

No new owner turn. The earlier disposition held.

## 2. What v4 proposes, and what happens to it

```mermaid
flowchart TD
  V4[v4: 15 work packages] --> X{checked against the tree}
  X -->|exists| E1[rtk with raw-output recovery<br/>blind bracket judging<br/>experiment-loop skill<br/>AC per-host projections]
  X -->|decided elsewhere| E2[billing → paid roadmap<br/>retrieval → not in Space, D2]
  X -->|no owner, no reading| E3[execution backend<br/>reporting · Kubernetes]
  X -->|measurable now| E4[1.5: does rtk change<br/>cost per solved task?]
  X -->|new fact| E5[0.3: the three repo names<br/>the scan missed]
  E3 --> O10[owner O10: park / pick / decline]
  E2 --> D7[D7 maps all 15 packages]
  E1 --> D7
```

| Disposition | Count | Examples |
|---|---:|---|
| adopted | 2 | step 1.5 (rtk arm); D4 extended to multi-candidate runs |
| already satisfied | 6 | rtk recovery, blinded judging, experiments, projections |
| owner decision | 10 | execution backend, GitHub action, reporting … → O10 |
| declined | 1 | AUG-08 connector SDK in Space (Space owns no index or retrieval, D2) |
| decided elsewhere | 1 | billing (paid roadmap) |
| asks nothing here | 2 | — |

## 3. Why the unit matters for the whole round

Every orchestrator in this plan spends more model calls to get a better answer: a swarm runs
N members, a council climbs a tier, a crowd writes a visit. They are worth it only if the
result is solved more often **per dollar**. So all of them report in one unit — dollars per
solved task (D4) — and none of them may raise a default size before that reading exists.

| Consumer | How it uses D4 |
|---|---|
| swarm 0.3 | one pre-registered measurement: swarm vs single session vs in-session arena |
| council | the plan line shows worst-case calls; tiers T3–T4 wait for Q1 |
| crowd | token cost does not grow with visitors (code replays, agents only write) |
| voice | grammar commands and status answers spend no model call |
| rtk | 1.5 decides whether output filtering matters for cost, not only for bytes |

## 4. Open owner questions

1. **O6** — Auggie as a host: follow 1.x, freeze 0.x, or retire.
2. **O10** — the v4 build-out: park until the cost and retrieval readings exist, pick named packages now, or decline.
3. **O8** — software factory incl. a GitHub action and `@agent` mentions, while "no new listener" (platform O6) is open.

Details and recommendations: [06 §1](06-decisions-risks-open.md).
