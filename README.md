# Agent Platform

Local-first tools for working with AI coding agents (Claude Code, Codex,
Antigravity) on macOS, Linux and Windows. Two products ship from this repository.

| | [Agent Switch](apps/agent-switch/README.md) | [Agent Nexus](apps/agent-nexus/README.md) |
|---|---|---|
| For | accounts, limits and routing | all of that, plus the window program for running sessions |
| Install | `npm install -g @event4u/agent-switch` | `npm install -g @event4u/agent-nexus` |
| Docs | [Agent Switch docs](https://event4u-app.github.io/agent-platform/agent-switch/) | [Agent Nexus docs](https://event4u-app.github.io/agent-platform/agent-nexus/) |
| Releases | tags `switch-v*` | tags `nexus-v*` |

**Install one of the two, never both.** Agent Nexus is a superset of Agent Switch.
They use the same `~/.agent-switch` folder and the same `agent-switch` command.

## Working in this repository

```bash
npm ci               # installs both modules
npm test             # platform checks, then both modules in an isolated home
npm run test:contract
```

Tests run through `scripts/test-isolated.mjs`, which keeps them away from an
installed product. Starting a service or the desktop app from a checkout needs a
separate user account or a virtual machine.

| Path | Holds |
|---|---|
| `apps/agent-switch/` | Agent Switch, with its own `agents/` planning tree |
| `apps/agent-nexus/` | Agent Nexus, with its own `agents/` planning tree |
| `agents/` | planning for the platform itself |
| `scripts/`, `tests/` | import, release and repository checks |

MIT licensed. Security reports: [SECURITY.md](SECURITY.md).
