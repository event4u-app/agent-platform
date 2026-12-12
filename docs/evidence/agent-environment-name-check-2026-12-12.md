# Agent Environment — name check (roadmap 1.1), 2026-12-12

Roadmap `road-to-an-environment-every-tree-can-start.md` step 1.1: the package,
the command `agent-environment`, its alias `agent-env` and the manifest name
`agent-environment.yml` (OQ-5), checked before anything is published. Nothing was
published. Registry answers as of 2026-12-12; a name can be taken any day after.

| Name | npm | PyPI | Homebrew formula | crates.io | On this machine's PATH |
|---|---|---|---|---|---|
| `@event4u/agent-environment` (the package) | free (404) | — | — | — | — |
| `agent-environment` (command) | free (404) | **taken**: a Python library, 0.4.0, "Environmental Abstraction for General Agent" | free (404) | free (404) | not found |
| `agent-env` (alias) | **taken**: unscoped package 0.1.0 (published 2026-02-04) whose `bin` is `agent-env` | free (404) | free (404) | **taken**: crate 0.1.0, "Read-only local package and environment inspector" | not found |
| `agent-environment.yml` (manifest file) | free (404, as a package name) | — | — | — | — |

Commands used: `npm view <name> --json`; `https://pypi.org/pypi/<name>/json`;
`https://formulae.brew.sh/api/formula/<name>.json`;
`https://crates.io/api/v1/crates/<name>`; `which <name>`.

## What it means

- **The package and the command `agent-environment` are usable**: the scoped npm
  name is free and no CLI of that name is installed here. The PyPI hit is a
  library of the same name in another ecosystem; whether it installs a command was
  not checked.
- **The alias `agent-env` collides on npm**: the unscoped package installs a
  binary of exactly that name, so a global install of both would fight over
  `agent-env` on `PATH` (npm refuses or overwrites the link). The crate of the
  same name may install one too (not checked). This repository keeps the alias as
  the owner decided (OQ-5) and leaves the rename to the owner.
- **The manifest name** is a file name, not a registry name; no tool found here
  reads a file named `agent-environment.yml`.

Owner question raised in the Phase 1 pull request: keep `agent-env`, or pick
another alias before the first release.
