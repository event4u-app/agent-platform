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

## Environment repository

A project's `<project>-environment` repository holds one `agent-environment.yml`
whose `project` section lists the member repositories (where each sits, its
remote and branch, which modules carry agent material). Planned in
`agents/roadmaps/road-to-an-environment-repository-per-project.md`.

| Command | Does |
|---|---|
| `project [--dir <dir>]` | finds the environment repository above this folder (past each member's `.git`) and lists its members with their state; reads only |
| `project init [--repo [<name>=]<dir>]… [--write [--into <dir>]]` | proposes a project section from a folder of checkouts, their remotes and branches; runs nothing |
| `setup [--with <member>]…` | clones every missing member at its place, fetches clean present ones, never touches one with changes |
| `setup --undo` | removes only what `setup` cloned, and only members with nothing local; names every member it keeps |

`plan` and `doctor` read the environment repository's file when the current
folder has none; `init` writes into it.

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

`agent-environment setup --undo` in each environment repository (removes the
members `setup` cloned that hold nothing local; a member it keeps stays in its
record — commit, push or delete it, then undo again), then
`rm -rf "$EVENT4U_ENVIRONMENT_HOME"` (default `~/.event4u/environment`), delete
`agent-environment.yml` where `init --write` or `project init --write` put it, then
`npm uninstall -g @event4u/agent-environment`.
