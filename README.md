# Agent Platform

Local-first tools for working with AI coding agents (Claude Code, Codex,
Antigravity) on macOS, Linux and Windows. Two products ship from this repository.

| | [Agent Switch](apps/agent-switch/README.md) | [Agent Nexus](apps/agent-nexus/README.md) |
|---|---|---|
| For | accounts, limits and routing | all of that, plus the window program for running sessions |
| Install | `npm install -g @event4u/agent-switch` | `npm install -g @event4u/agent-nexus` |
| Docs | [Agent Switch docs](https://event4u-app.github.io/agent-platform/agent-switch/) | [Agent Nexus docs](https://event4u-app.github.io/agent-platform/agent-nexus/) |
| Releases | tags `switch-v*` | tags `nexus-v*` |

**Install one, or both.** Agent Nexus is a superset of Agent Switch, and both keep
their accounts in the same `~/.agent-switch` folder.

- **Agent Switch alone:** the `agent-switch` command.
- **Agent Nexus alone:** the `agent-nexus` command, with every Agent Switch command
  under that name plus the ones only Nexus has.
- **Both:** Agent Nexus does the switching and runs the background service. Agent
  Switch becomes a bridge: every `agent-switch` command is passed on to
  `agent-nexus`, so scripts and tools that call `agent-switch` keep working. This
  needs an Agent Switch that has the bridge (`agent-switch nexus-bridge` answers);
  Agent Nexus refuses to set up beside an older one.

## Working in this repository

```bash
pnpm install         # one workspace: both modules, their GUIs and docs
pnpm test            # platform checks, then both modules in an isolated home
pnpm run test:contract
pnpm run build:all   # every Nx project: CLIs, GUIs, docs, relay
pnpm run nx:graph    # after changing a project.json: rewrite the graph snapshot
pnpm roadmap:progress # roadmap dashboards for every roadmap root (see AGENTS.md)
```

Nx only runs tasks here: each product part has a `project.json` whose targets
call the existing scripts, and every edge between parts is declared there
(`implicitDependencies`).

Tests run through `scripts/test-isolated.mjs`, which keeps them away from an
installed product. Starting a service or the desktop app from a checkout needs a
separate user account or a virtual machine.

| Path | Holds |
|---|---|
| `apps/agent-switch/` | Agent Switch, with its own `agents/` planning tree |
| `apps/agent-nexus/` | Agent Nexus, with its own `agents/` planning tree |
| `apps/agent-space/` | Agent Space, the owner's memory as files: a headless CLI, not released yet (name check first); planned in `agents/roadmaps/road-to-a-memory-that-travels-with-its-owner.md` ([README](apps/agent-space/README.md)) |
| `apps/agent-environment/` | Agent Environment, a running copy of a project for every tree: a CLI with a small window and tray (`gui/`), not released yet (name check first); planned in `agents/roadmaps/road-to-an-environment-every-tree-can-start.md` ([README](apps/agent-environment/README.md)) |
| `packages/theme/` | design tokens, their generators and the theme contract; both GUIs build from it ([README](packages/theme/README.md)) |
| `packages/environment-ui/` | the environment views (card, start dialog with the lifetime picker, overview, settings page) Agent Environment's window imports and Agent Nexus's window consumes; pure React over `agent-environment --json`, English and German ([README](packages/environment-ui/README.md)) |
| `packages/secret-guard/` | the one secret detector, ported from agent-config, and the write guard in front of every store ([README](packages/secret-guard/README.md)); its fixture corpus is `tests/fixtures/secrets/` |
| `packages/harness/` | the one harness core: effect classes, loss, targets, the gate's decisions, quote and taint, the order check's depth; pure, bundled into Agent Nexus ([README](packages/harness/README.md)) |
| `packages/harness-seats/` | the harness's seats: the closed seat packet, byte-pinned seat and brief texts, a shell-less seat runner, convergence, the seat breaker, the verdict record, and the fresh closer against verdict shopping ([README](packages/harness-seats/README.md)) |
| `packages/agent-core/` | the one session core: the pure decisions every door shares (session refs, continue / attach / refuse, the resume preflight); bundled into Agent Nexus ([README](packages/agent-core/README.md)) |
| `packages/agent-sdk/` | the typed client over the Agent Nexus session contract (start, resume, send, answer, list, stream) through `agent-nexus … --json` and the bridge's lines; owns the contract's types and line check ([README](packages/agent-sdk/README.md)) |
| `packages/protocol/` | the CLI `--json` shapes both GUIs read, types only; vendored into each GUI and imported type-only ([README](packages/protocol/README.md)) |
| `packages/capacity/` | the machine-capacity readers (sampler, verdict, verdict file, hold check); vendored into Agent Nexus, imported by `packages/harness-seats` ([README](packages/capacity/README.md)) |
| `packages/accounts/` | the shared account layer, module by module (keychain, credential store, locks so far); vendored into both products, never a runtime dependency ([README](packages/accounts/README.md)) |
| `packages/app-support/` | the small modules both products share (keep-unknown, notify, release-notes); vendored into both products, `release-notes` into each GUI too, never a runtime dependency ([README](packages/app-support/README.md)) |
| `agents/` | planning for the platform itself |
| `scripts/`, `tests/` | import, release and repository checks |

MIT licensed. Security reports: [SECURITY.md](SECURITY.md).
