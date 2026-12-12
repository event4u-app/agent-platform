# Agent Environment

Running copies of a project, one per tree, side by side: each with its own data,
one address and a lifetime. A headless CLI, `agent-environment` (alias
`agent-env`), usable without Agent Nexus; Nexus drives it through a bridge
later. **Not released yet**: the name check (roadmap step 1.1) waits on the
owner.

Planned in `agents/roadmaps/road-to-an-environment-every-tree-can-start.md`.
The contract every caller relies on: [`docs/contracts/environment.md`](docs/contracts/environment.md).

## What works now (Phase 1)

| Command | Does |
|---|---|
| `init [--repo [<role>=]<dir>]…` | reads Compose files, env templates, package manifests and a development-container file; prints a proposed `agent-environment.yml` with the source of every line and what it could not decide; runs nothing |
| `init … --write [--into <dir>]` | writes that proposal, never over an existing file |
| `plan [--tree <name>] …` | what `up` would start: names, slot, port, the tree or checkout each part runs from, switches, clocks; writes nothing |
| `doctor [--repo <dir>]…` | what keeps two environments from running side by side: fixed container names, published ports, external networks, absolute host paths, privileged services, variables without a source |
| `home` | the home and every store in it, with its delete path |

Every command takes `--json` (`"contract": 1`). Starting, stopping and removing
environments is Phase 2.

## Development

```bash
pnpm install --frozen-lockfile        # at the repository root
cd apps/agent-environment
npm run build
npm test                              # isolated home, fake fixture projects only
UPDATE_SNAPSHOTS=1 npm test           # refresh tests/snapshots/help.txt
```

`src/vendor/secret-guard/` is generated: `node packages/secret-guard/bin/vendor.mjs apps/agent-environment`.

## Remove everything

`rm -rf "$EVENT4U_ENVIRONMENT_HOME"` (default `~/.event4u/environment`), delete
`agent-environment.yml` where `init --write` put it, then
`npm uninstall -g @event4u/agent-environment`.
