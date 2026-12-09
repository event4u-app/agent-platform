# 12 — Council: a table the question sets

> Roadmap: `AC: road-to-a-table-the-question-sets` (new) — written in the **agent-config
> repository**, because until writer freeze 6.2 that repository is the only writer of
> `apps/agent-config/`; it arrives here by the next `sync-line` catch-up · one step on `AC: road-to-questions-that-reach-the-right-decider` (German necessity
> triggers) · `Arrivals:` lines on five council stubs. Member `m3`.

## 1. What the owner wants

> "Rollen und Denkstile" in the plain `/council`; the agent picks the table by complexity
> unless the user prescribes one; and the owner decides "wie stark das rethinking der models &
> rollen ist". <!-- md-language-check: ignore -->

## 2. What the tree already has — and what is not joined

Every part exists: `seats:` (several roles per provider, own model), five stances, five
advisor personas, effort per mode, rounds, peer review, a balanced reviewer assignment, a
zero-cost disagreement signal, an arena tier rule that stops an agent raising its own budget,
and a frozen seating resolver. None of them is joined:

| Finding | Evidence |
|---|---|
| the seating resolver has **no caller** on the run path, although the archived `road-to-council-seat-selection` marks 2.2 and 2.4 done | `resolveSeating`/`freezeSeating` appear only in `AC:src/scripts/ai_council/seating.ts` and its test (checked 2026-12-04) |
| the agent cannot see `seats:` | lane m3 § C |
| three combinations silently half-work (e.g. seats plus advisors) | lane m3 § C |

## 3. The target flow

```mermaid
flowchart TD
  Q[Question + user flags] --> P{seats named by the user?}
  P -- yes --> V
  P -- no --> H[Host proposes a plan:<br/>roles, style bundle, context, effort, tier]
  H --> V[council:plan validator<br/>catalogue ids · tier ceiling · max_calls<br/>family spread via resolveSeating<br/>required seats kept · no self-chair]
  V --> L[Plan line: seats + worst-case calls]
  L --> R1[Round 1: independent answers]
  R1 --> S{disagreement signal<br/>zero extra calls}
  S -- low --> SY[Chair synthesis, minority kept]
  S -- high, below ceiling --> C[Climb one rung:<br/>reviewer k / extra round / effort / re-seat]
  C --> SY
  SY --> REC[Verdict header names the tier<br/>one closed-schema row per run]
```

| Tier | Meaning | Calls (worst case) | Proposed status |
|---|---|---|---|
| T0 | one seat, no round 2 | today's floor | approve |
| T1 | today's council call count, styles added | unchanged | approve — the simple council gets the feature for free |
| T2 | one climb rung | small | approve |
| T3 | several rungs | up to 19 (default cap 10) | wait for owner Q1 |
| T4 | full re-seat | highest | wait for owner Q1 |

Styles stay off on checkable questions (tests, lint, facts) until data says they help.

## 4. Open owner questions

1. **Q1 — tier ceilings T0–T4** are spend. Recommendation: approve T0–T2 now.
2. **Q2 — "rethinking of models & roles"**: depth only, or depth plus swapping a seat to a stronger model or adding a role within the ceiling. Recommendation: the second.
3. **Q3 — the blind rating** (10 empty slots) and the go/no-go on `council-vs-solo-baseline`, review date 2026-12-15.

Two council stubs are past their own review dates: `cost-truth` and `gate-council-auto-dispatch`.
