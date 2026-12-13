# Agent Platform — plan for seven capabilities, worktrees and views

> **Agent Platform** (AP) is the monorepo behind Agent Switch, Agent Nexus, agent-config (AC)
> and the shared packages. This plan maps seven capabilities the owner asked for between
> 2026-12-02 and 2026-12-04 — cost, browser, council, capabilities, clipboard bar, swarms,
> voice and doors — onto the products, the existing roadmaps and one build sequence.
> Status 2026-12-05: plan draft from inbox rounds `inbox-2026-12-d` (members `m1`–`m7`,
> verified against `main@3039c6608`) and `inbox-2026-12-e` (member `m1`: worktrees as the base,
> one-step ship, views that are told; verified against `main@f88c7479c`) and `inbox-2026-12-f`
> (a window that keeps its conversation across clears; verified against `main@b605113f0`) and `inbox-2026-12-g`
> (projects with a main repository, project-aware Git, a project tree that keeps its references;
> verified against `main@aa5e95ffc`) and `inbox-2026-12-h` (37 short videos, checked tool by tool;
> verified against `main@5aa7015fc`) and `inbox-2026-12-ra` / `inbox-2026-12-vz` (machine-aware
spawning; boards that show the recorded run and packs for looks; verified against
`main@085ea0bb8`) and `inbox-2026-12-i` (Agent Environment: a running copy of a project per
tree, its own app and driven from Nexus, with a lifetime; verified against `main@ca7462b08`) and
`inbox-2026-12-j` (Agent Environment against a colleague's Consumer instance manager: truth before
comfort, two environments as the reference, name, hand and room behind gates; verified against
`main@2d89878f53`).
**Nothing here is implemented.** The executable work
> lives in the roadmaps listed below; this folder is the readable picture above them.
> Prose is English; German owner quotes are kept verbatim.

![Platform map](assets/platform-map.svg)

## Read in this order

| # | File | What it answers |
|---|---|---|
| 1 | [01-scope-and-map.md](01-scope-and-map.md) | the seven capabilities, which product owns each, the floors every one of them keeps |
| 2 | [02-sequence.md](02-sequence.md) | build order across all roadmaps, what waits on which owner answer, parallel lanes |
| 3 | [03-architecture.md](03-architecture.md) | the layers they share: doors → session core → harness gate → bridges → providers; the capability map; stores and privacy |
| 4 | [06-decisions-risks-open.md](06-decisions-risks-open.md) | every open owner question with options and a recommendation, defects found in the tree, risks, recurrences |
| 5a | [10-cost.md](10-cost.md) | **cost per solved task** — the third Augment delivery, rtk measured, v4's 15 packages mapped |
| 5b | [11-browser-and-crowd.md](11-browser-and-crowd.md) | **a browser the agent enters by its own door** and **a crowd run** instead of a "browser swarm" |
| 5c | [12-council.md](12-council.md) | **a table the question sets** — roles and thinking styles in the plain `/council`, a tier the agent cannot raise |
| 5d | [13-capabilities.md](13-capabilities.md) | **parts that say what they can do** — the capability map every other topic reads instead of guessing |
| 5e | [14-launch-copy-drop-shot.md](14-launch-copy-drop-shot.md) | **one bar for launch, copy, drop and shot** — clipboard, drop shelf, screenshot, ⌘Space launcher |
| 5f | [15-swarm.md](15-swarm.md) | **a swarm judged by its work** — PR #26 hardened, blind judging of patches, measure before more shapes |
| 5g | [16-voice-and-doors.md](16-voice-and-doors.md) | **a voice that stops when you do** and **one session behind every door** (CLI, SSH, MCP, Siri) |
| 5h | [17-worktrees-and-ship.md](17-worktrees-and-ship.md) | **a tree of its own, one step to ship** — worktrees as the base, one button for commit/push/PR, one removal rule |
| 5i | [18-views-that-are-told.md](18-views-that-are-told.md) | **views that are told** — notices instead of polling, reads that cost what changed, a chat no window owns |
| 5j | [19-a-window-that-keeps-its-conversation.md](19-a-window-that-keeps-its-conversation.md) | **a window that keeps its conversation** — clear and compact at the context chip, automatic handoff, history visible across clears |
| 5k | [20-projects-that-know-their-repositories.md](20-projects-that-know-their-repositories.md) | **projects that know their repositories** — a stored project, a main repository where starts land, reach per session, Git and Ship per checkout |
| 5l | [21-a-project-tree-that-keeps-its-references.md](21-a-project-tree-that-keeps-its-references.md) | **a project tree that keeps its references** — every repository at the root, native file operations with undo, find usages, agent check that never writes |
| 5m | [22-what-the-videos-brought.md](22-what-the-videos-brought.md) | **what 37 short videos brought** — every tool pinned and checked, claims judged, 6 platform steps, 18 agent-config steps, 12 declined with reasons |
| 5n | [23-a-spawn-the-machine-can-carry.md](23-a-spawn-the-machine-can-carry.md) | **a spawn the machine can carry** — one machine verdict AC and Nexus both read, holds that never drop a review, the owner's 80/90 % as candidates |
| 5o | [24-boards-that-show-what-the-run-recorded.md](24-boards-that-show-what-the-run-recorded.md) | **boards that show what the run recorded** — the arena is a recorded fight nobody reads yet; council history; packs that carry only looks |
| 5p | [25-an-environment-every-tree-can-start.md](25-an-environment-every-tree-can-start.md) | **an environment every tree can start** — Agent Environment as its own app: eight linked copies side by side, gps off by default, one address per copy, three clocks for its lifetime, driven from Nexus; all eleven owner questions answered |
| 5q | [26-an-environment-repository-per-project.md](26-an-environment-repository-per-project.md) | **an environment repository per project** — `<project>-environment` with one `agent-environment.yml`: members, modules, the environment; agents folders and shared settings when agent-config is used; `agent-env setup` gives every repository in one step; task folders where members point at each other |
| 5r | [27-an-environment-with-its-own-room-and-name.md](27-an-environment-with-its-own-room-and-name.md) | **an environment with its own room and name** — what a colleague's Consumer instance manager teaches; `ready` split into sources / reachable / verified, capacity that counts the whole engine, a read-only check of the second-checkout data-loss chain, two Consumer environments as the reference, names, wrappers, own images, an engine per environment and leases each behind a gate |
| 5s | [28-environments-that-leave-the-project-untouched.md](28-environments-that-leave-the-project-untouched.md) | **environments that leave the project untouched** — the owner's correction of plan 27: no change to a project, no use of the reference tool; the handover list to the projects replaced by what the wrapper does; a clean-tree floor proven on a disposable clone; two reproduced transform defects; fixture projects as the gate; an engine spike for separate main containers |
| 6 | [00-inbox-analysis.md](00-inbox-analysis.md) | how this plan was derived: triage, ledgers, verification, what was dropped and why |

## The roadmaps this plan sits on

| Capability | Roadmap (executable) | Kind |
|---|---|---|
| Cost | [`road-to-a-solved-task-at-the-bare-price`](../roadmaps/road-to-a-solved-task-at-the-bare-price.md) | existing, extended |
| Browser | [`NX: road-to-a-browser-the-agent-enters-by-its-own-door`](../../apps/agent-nexus/agents/roadmaps/road-to-a-browser-the-agent-enters-by-its-own-door.md) | **new** |
| Crowd run | [`road-to-a-crowd-that-asks-before-it-arrives`](../roadmaps/road-to-a-crowd-that-asks-before-it-arrives.md) | **new** |
| Council | `AC: road-to-a-table-the-question-sets` (in the agent-config repository until writer freeze 6.2, then here by catch-up) | **new** |
| Capabilities | [`NX: road-to-parts-that-say-what-they-can-do`](../../apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md) | **new** |
| Bar | [`NX: road-to-one-bar-for-launch-copy-drop-and-shot`](../../apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md) | **new** |
| Swarm | [`NX: road-to-a-swarm-judged-by-its-work`](../../apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md) | **new** |
| Voice | [`NX: road-to-a-voice-that-stops-when-you-do`](../../apps/agent-nexus/agents/roadmaps/road-to-a-voice-that-stops-when-you-do.md) | **new** |
| Doors | [`road-to-one-session-behind-every-door`](../roadmaps/road-to-one-session-behind-every-door.md) | **new**; round `-e`: packages now (OQ-S3 = 2), Phase 10 dropped (OQ-S4 = never) |
| Worktrees + ship | [`road-to-a-tree-of-its-own-and-one-step-to-ship`](../roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md) | **new** (round `-e`) |
| Conversation across clears | [`NX: road-to-a-window-that-keeps-its-conversation`](../../apps/agent-nexus/agents/roadmaps/road-to-a-window-that-keeps-its-conversation.md) | **new** (round `-f`) |
| Views | `NX: road-to-views-that-are-told` (archived; the archive folder is not tracked) | **new** (round `-e`) |
| Projects | [`road-to-projects-that-know-their-repositories`](../roadmaps/road-to-projects-that-know-their-repositories.md) | **new** (round `-g`); takes the multi-repository half of the tree roadmap's Deferred row |
| Project tree | [`NX: road-to-a-project-tree-that-keeps-its-references`](../../apps/agent-nexus/agents/roadmaps/road-to-a-project-tree-that-keeps-its-references.md) | **new** (round `-g`) |
| Machine-aware spawning | [`road-to-a-spawn-the-machine-can-carry`](../roadmaps/road-to-a-spawn-the-machine-can-carry.md) | **new** (round `-ra`); swarm 2.7 and harness D18 touched |
| Boards | [`NX: road-to-boards-that-show-what-the-run-recorded`](../../apps/agent-nexus/agents/roadmaps/road-to-boards-that-show-what-the-run-recorded.md) | **new** (round `-vz`); swarm 4.6 note |
| Packs | [`NX: road-to-packs-that-carry-only-looks`](../../apps/agent-nexus/agents/roadmaps/road-to-packs-that-carry-only-looks.md) | **new** (round `-vz`); skins (`later/`) re-pointed |
| Environments | [`road-to-an-environment-every-tree-can-start`](../roadmaps/road-to-an-environment-every-tree-can-start.md) | **new** (round `-i`); harness 1.13, spawn 1.5, tree 4.6 added |
| Environments in Nexus | `NX: road-to-environments-started-from-nexus` (done, archived: `apps/agent-nexus/agents/roadmaps/archive/road-to-environments-started-from-nexus.md`) | **new** (round `-i`) |
| Environment repository | [`road-to-an-environment-repository-per-project`](../roadmaps/road-to-an-environment-repository-per-project.md) | **new** (owner answers OQ-4, WQ-1…5, round `-i`); projects roadmap's shared-file row re-pointed; ADR-012 amendment answered (B) |
| Environment truth | [`road-to-an-environment-that-says-what-it-runs`](../roadmaps/road-to-an-environment-that-says-what-it-runs.md) | **new** (round `-j`); product roadmap's `ready` and capacity amended |
| Consumer reference | [`road-to-two-environments-side-by-side`](../roadmaps/road-to-two-environments-side-by-side.md) | **new** (round `-j`); second-checkout chain, control group, matrix on two machines |
| Room and name | [`road-to-an-environment-with-its-own-room-and-name`](../roadmaps/road-to-an-environment-with-its-own-room-and-name.md) | **new** (round `-j`); takes the product roadmap's host-gateway Deferred row; every phase gated |
| Worktree birth | `AC: road-to-a-worktree-that-boots-ready` (agent-config repository) | existing, Phase 6 added |
| Gate for all | [`road-to-one-harness-under-every-product`](../roadmaps/road-to-one-harness-under-every-product.md) | existing, extended |
| Privacy for all | `road-to-privacy-that-holds-in-every-product` (archived; the archive folder is not tracked) | existing, extended; archived, open items in [`…-carried`](../roadmaps/road-to-privacy-that-holds-in-every-product-carried.md) |
| Platform frame | [`road-to-one-platform-repo`](../roadmaps/road-to-one-platform-repo.md) | existing, O3/O5/O6 touched |

`NX:` = `apps/agent-nexus/agents/roadmaps/`, `AC:` = `apps/agent-config/agents/roadmaps/`.

## Seven sentences that hold the plan together

1. **One gate.** Every capability that reads untrusted text or acts for the owner goes
   through the harness gate; none brings its own permission model.
2. **One session core.** Voice, CLI, SSH, MCP, the bar and the swarm start and feed the same
   sessions through one contract; no capability starts a session its own way.
3. **Capabilities, not versions.** A part says what it can do in one map; a consumer asks the
   map instead of probing or guessing.
4. **Nothing new listens.** No new network listener while platform O6 is open; reach between
   own machines is SSH.
5. **Measure before more.** Every expansion with a cost (more swarm shapes, deeper council
   tiers, a wake word, a launcher replacing Raycast) waits for one registered measurement.
6. **One tree per task.** A session that changes code works in a worktree of one shape; a
   continuation keeps it; ship is one preview and one confirmation; removal has one rule.
7. **A project decides the start, a checkout decides the change.** A session starts in its
   project's main repository unless another is picked; what it may change is the reach recorded
   at the start; every Git action names the checkout it acts on, never "main" by role.
