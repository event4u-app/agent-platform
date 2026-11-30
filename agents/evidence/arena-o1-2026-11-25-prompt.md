# Arena brief — decision O1 (product shape)

You are one of ten independent assessors. You do not see the others. Read-only:
do not edit, create, commit or push anything in any repository.

## The decision

The owner builds a family of local-first developer tools for AI coding agents
(Claude Code, Codex, Antigravity). Today there is one product, **Agent Switch**
(`@event4u/agent-switch`, MIT): a Node/TypeScript CLI with zero runtime
dependencies plus a Tauri 2 / React desktop GUI with a tray. It manages
provider accounts, limits and routing. Its in-development v3 line adds a much
larger "window program" (hosted sessions in tmux, chat bridges, diff review,
council/arena/court, git/worktrees). A working title for that larger program
is "Agent Nexus". The code will live in one repository (decided), with Agent
Switch as the module `apps/agent-switch/` and shared code under `packages/`
only when an extraction has a real consumer (decided).

Choose between:

- **Option A — three independently installed apps** (Switch, Nexus, later a
  Browser) on shared packages. Each app has its own installer, bundle id,
  update channel and release cadence; a user can install any one alone.
- **Option B — one install, one engine, two faces**: the Switch tray/CLI and a
  window program inside the same app bundle and npm package. A user who only
  wants Switch runs it in a mode where the engine, the session host and the
  window program are not started. A separate Switch-only bundle is deferred
  until measurably needed.

- **Option D — two installers, Nexus is a superset** (added by the owner
  during the arena): a user installs **either** Switch **or** Nexus. Switch is
  the small product (accounts, limits, routing, CLI, compact tray). Nexus
  contains everything Switch can do plus the window program — effectively
  today's v3. Nobody needs both installed; a Switch user who wants more
  replaces Switch with Nexus. Both are built from the shared code in the one
  repository.

You may also answer **C — none of these, with a concrete alternative**, if you
can name it.

## Owner's own words (transcript, 2026-11-24, verbatim)

"Ich überlege … ob wir das eigentliche Agent Switch raus ziehen und updaten
sollten, und die Agents/Chat-Eingabe als eigenes Package veröffentlichen
sollen. Also Agent Orchestrator als das Programm mit dem man die Agents steuert
und Switch als kleines, seperates Programm, dass genutzt wird und mit dem man
sich funktionen teilt. Oder doch lieber ein Programm mit allem, Agent Switch und
Agent Orchestrator nutzen beide ein gemeinsames Package welches den Code für die
Agents, etc. hat und sind beides eigenständige Anwendungen. Agent Switch, für
die die nur das wollen und Orchestrator für die, die das große Paket wollen."

Context: one maintainer. Agent Memory does not exist and will not exist; do
not reference it. Agent Config is a separate, independent repository.

## Facts verified in the tree (`agent-switch`, `dev/v3` at `e37e279`)

- Two release lines: `main` 2.14.3 (75 commits not on dev/v3) and `dev/v3`
  2.12.0 (527 not on main), merge base `293538b`.
- The CLI ships with zero runtime dependencies; the GUI is a client of the
  CLI's `--json` contract; ADR-006 (`docs/adr/ADR-006-v3-module-split.md`)
  sets protocol / engine / host / app in one repo and rejected separate repos.
- `src/commands/shared.ts:56` imports three helpers from `src/daemon.ts`,
  which imports the engine, tmux host and link executor; so the account
  commands reach ~80–90 of 150 source files.
- `src/index.ts` imports every command statically (startup cost; a Linux
  container measured `dir --plain` median 84 ms vs bare node 21 ms).
- `src/daemon.ts` starts the engine by default and builds a tmux host when
  tmux exists, whichever surface the user runs.
- The tray (`gui/src/v3/adapter/V3TrayApp.tsx`, `gui/src/v3/tray.tsx`)
  imports both the old 2.11 window code and the v3 window adapter and shows
  sessions/needs next to accounts; it cannot be built alone today.
- GUI updates come from a hard-coded repo (`src/gui-launch.ts:31`); bundle id
  `com.event4u.agent-switch` (`gui/src-tauri/tauri.conf.json:5`); release
  matrix across three platforms in `.github/workflows/release.yml`.
- The chat driver `src/bridge/` + `src/timeline/` (1,727 lines) has no
  dependency on accounts, host or store.

## Material you may read

- The two plans that disagree (Option A is closer to the first, B to the second):
  `agent-platform/agents/tmp.old/inbox-2026-11-a/agent-platform-roadmap.md`
  `agent-platform/agents/tmp.old/inbox-2026-11-a/road-to-two-faces-on-one-engine.md`
- The repository roadmap: `agent-platform/agents/roadmaps/road-to-one-platform-repo.md`
- The code: `agent-switch` (read-only; `NON-GOALS.md`,
  `README.md`, `docs/adr/`, `src/`, `gui/`).

Verify any claim you lean on. If you could not verify something, say so.

## Your lens

{{LENS}}

Assess both options from this lens first, then overall. Steelman the option
you end up rejecting.

## Answer format (keep it under 400 words)

```
VERDICT: A | B | C | D
CONFIDENCE: low | medium | high
LENS FINDING: 2–4 bullets, each with a file:line or a named source where possible
STRONGEST CASE FOR THE OTHER OPTION: 1–3 bullets
WHAT WOULD FLIP YOUR VERDICT: 1–2 concrete, observable conditions
IF C: the alternative in 2–3 sentences
```
