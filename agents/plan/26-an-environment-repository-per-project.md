# 26 — An environment repository per project

> Owner answers of 2026-12-11 (environment OQ-4, WQ-1…5), round `inbox-2026-12-i`. Verified at
> `main@e8ed621ff`. Executable work:
> [`road-to-an-environment-repository-per-project`](../roadmaps/road-to-an-environment-repository-per-project.md).
> **Nothing here is implemented.**

![Today and with an environment repository](assets/environment-repository-layout.svg)

## 1. What the owner asked

> "Ich würde ein Wrapper-Repo bauen lassen. DAs muss der Standard sein. […] Alles was für <!-- md-language-check: ignore -->
> platform ist, soll in Zukunft in einem Wrapper liegen […] ihn einfach auschecken und hat lokal <!-- md-language-check: ignore -->
> auf einmal alle Projekte, etc. wie man sie braucht. Also eine Art 1-click setup" <!-- md-language-check: ignore -->
>
> "Der Wrapper ist die Environment Umgebung. Und da können agent folder sein, wenn man die <!-- md-language-check: ignore -->
> agent-config nutzt oder eben nicht." <!-- md-language-check: ignore -->

| Want | Where it landed |
|---|---|
| one repository per project as the standard | `<project>-environment`, owned by Agent Environment |
| one file | `agent-environment.yml`: a `project` section (members, modules) and an `environment` section |
| agents folders out of the product repositories, `CLAUDE.md` / `AGENTS.md` stay | Phase 3, after the inventory and agent-config's W-H1 |
| modules and packages mapped | `agents/<member>/<member path>/` (e.g. `agents/galawork-api/app/Modules/DailyReport/`) |
| shared settings | a layer of their own: user-global → environment repository → member |
| check out, one step | `agent-env setup`, `--undo` as the way out |
| clean up what an agents folder holds; `tmp` → `inbox` | Phase 6, a handover to agent-config's layout contract |
| task trees below it | ADR-012 option B, only where members point at each other |

## 2. What the checkouts show

Read by name only on 2026-12-11:

- 11 module agents folders under `galawork-api/app/Modules/`. Two folders named `agents` in
  `javascript` packages hold code, not agent material — the inventory tells them apart by content.
- Whole `agents/` trees copied under `.tmp/` (8 in api, 5 in web) — the clutter Phase 0.1 marks
  for deletion.
- Folders at the agents root that agent-config's layout contract has no row for (`plan/`,
  `docs/`).
- About 80 sibling checkouts next to the four repositories, kept by hand so that `../sibling`
  paths resolve.

## 3. One file, three readers

```mermaid
flowchart TB
  F[(galawork-environment<br/>agent-environment.yml)]
  F --> P[project section<br/>members · main · modules]
  F --> E[environment section<br/>switches · routes · lifetime]
  P --> S[agent-env setup<br/>clones every member]
  P --> N[Nexus<br/>imports the project]
  P --> A[agent-config<br/>agents/&lt;member&gt;/&lt;path&gt;/ · settings layer]
  E --> R[Agent Environment<br/>starts a running copy]
  P --> T[task folders<br/>.worktrees/&lt;task&gt;/ where members point at each other]
  A -. needs .-> H[W-H1 · W-H2 · W-H3<br/>agent-config changes]
```

Without agent-config the repository holds only the file and `env/`; everything up to `setup` and
a running environment works.

## 4. The agents folder, reorganised

```mermaid
flowchart LR
  subgraph today[agents/ today]
    T1[tmp/ = inbox]
    T2[tmp.old/ = processed]
    T3[loose files at the root]
    T4[plan/ · docs/ — no contract row]
  end
  subgraph proposed[agents/ proposed — W-H3]
    P1[inbox/]
    P2[inbox.old/]
    P3[tmp/ — everything else temporary]
    P4[every folder has a contract row<br/>or is merged / dropped]
  end
  T1 --> P1
  T2 --> P2
  T3 --> P3
  T4 --> P4
```

The layout is agent-config's contract; this roadmap names the change and hands it over. One
release reads both names before the old ones are migrated.

## 5. Build order

```mermaid
flowchart LR
  P0[Phase 0<br/>inventory · providers · refs] --> P1[Phase 1<br/>project section · reader]
  P1 --> P2[Phase 2<br/>setup · undo · init]
  P1 --> P4[Phase 4<br/>Nexus · Agent Environment]
  P0 --> P3[Phase 3<br/>agent material moves]
  H1[W-H1 root walk] --> P3
  H2[W-H2 settings layer] --> P4
  P0 --> P6[Phase 6<br/>agents layout · W-H3]
  P1 --> P5[Phase 5<br/>task folders · ADR-012 B]
```

Phases 0–2 need nothing from agent-config; the move (3) waits on W-H1.

## 6. Owner answers

WQ-1 plain list · WQ-2 all agent material except build files, `CLAUDE.md` / `AGENTS.md` stay,
plus layout clean-up and module mapping · WQ-3 `<project>-environment`, one file · WQ-4 task
folders below it, option B · WQ-5 own settings layer · WQ-6 settled by WQ-3: `agent-env setup`.
