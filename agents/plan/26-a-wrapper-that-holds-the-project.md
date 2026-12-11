# 26 — A wrapper that holds the project

> Owner answer to the environment roadmap's OQ-4 (2026-12-11), round `inbox-2026-12-i`.
> Verified at `main@8769773e7`. Executable work:
> [`road-to-a-wrapper-that-holds-the-project`](../roadmaps/road-to-a-wrapper-that-holds-the-project.md).
> **Nothing here is implemented.**

![Today and with a wrapper](assets/wrapper-layout.svg)

## 1. What the owner asked

Asked only where the environment manifest should live, the owner answered with a standard for
the whole platform:

> "Ich würde ein Wrapper-Repo bauen lassen. DAs muss der Standard sein. […] Alles was für <!-- md-language-check: ignore -->
> platform ist, soll in Zukunft in einem Wrapper liegen, für eine Bessere Trennung, <!-- md-language-check: ignore -->
> einstellungen die man mit anderen teilen kann, etc. […] ihn einfach auschecken und hat lokal <!-- md-language-check: ignore -->
> auf einmal alle Projekte, etc. wie man sie braucht. Also eine Art 1-click setup" <!-- md-language-check: ignore -->

| Want | Where it landed |
|---|---|
| a wrapper repository as the standard | the contract and reader (Phase 1), WA-1 |
| agents folders out of the product repositories | Phase 3, after a measured inventory (0.1) and agent-config's change (W-H1) |
| shared settings | `settings/` in the wrapper; a settings layer (WQ-5) |
| check out, one step, all repositories | `setup` (Phase 2), WA-4 on a clean machine |
| the environment manifest | `agent-environment.yml` in the wrapper |

## 2. What it unlocks — and what it reopens

```mermaid
flowchart TB
  W[(wrapper repository<br/>agent-project.yml)]
  W --> S[setup<br/>all members at their place]
  W --> E[Agent Environment<br/>agent-environment.yml]
  W --> N[Nexus<br/>project import]
  W --> A[agent-config<br/>agents/ and settings/]
  S --> R[5 sibling references<br/>resolve for everyone]
  W -. WQ-4 .-> T[ADR-012 amendment<br/>task folders below the wrapper]
  P[projects roadmap<br/>non-goal: no shared project file] -. reopened by the owner .-> W
  A -. needs .-> H[W-H1: root walk stops<br/>at a member's .git today]
```

Two recorded decisions are touched. The projects roadmap kept a team-shared project file as a
non-goal and deferred "a project file committed to the main repository"; the owner's answer
triggers that row, and the shared half moves here while `projects.json` stays personal. ADR-012's
proposed amendment (task folders that keep members at their relative places) is not decided
here; the wrapper only gives it a natural parent folder (WQ-4).

## 3. The one blocker found in the tree

agent-config finds a project's root by walking upward and stopping at the first `agents/` folder
with a marker or the first `.git`. From inside a member below a wrapper, the walk ends at the
member's own `.git` and never reaches the wrapper. Until agent-config changes that (handover
W-H1, writer freeze 6.2), no agents folder can leave a member without agents losing their
roadmaps and settings — so Phase 3 stops after its move plan if W-H1 has not landed.

## 4. Build order

```mermaid
flowchart LR
  P0[Phase 0<br/>inventory · providers<br/>read from a parent?] --> P1[Phase 1<br/>contract · reader]
  P1 --> P2[Phase 2<br/>setup · undo · init]
  P1 --> P4a[4.2 Agent Environment<br/>reads its manifest]
  P1 --> P4b[4.1 Nexus imports<br/>a wrapper]
  P1 --> H[W-H1 in agent-config<br/>after 6.2]
  H --> P3[Phase 3<br/>agents folders move<br/>one project first]
  P0 --> P3
  P2 -.WQ-4.-> P5[Phase 5<br/>task folders]
```

## 5. Owner questions

| # | Question | Recommendation |
|---|---|---|
| WQ-1 | members as a plain list, submodules, or siblings | plain list cloned by `setup` |
| WQ-2 | which agent material moves | all of `agents/` except what a member's build reads; decided on the 0.1 inventory |
| WQ-3 | names | `<project>-platform`, `agent-project.yml` |
| WQ-4 | wrapper as parent of task folders | decide with ADR-012's amendment |
| WQ-5 | shared settings as a layer of their own | a wrapper layer between user-global and project, after W-H1 |
| WQ-6 | where `setup` lives | one package both CLIs expose; no new product |
