# Contract: Agent Environment

Contract number **1** (`"contract": 1` in every `--json` answer) · manifest
`schema: 1` · roadmap `agents/roadmaps/road-to-an-environment-every-tree-can-start.md`.

Agent Environment is a headless CLI, `agent-environment` (alias `agent-env`), that
starts running copies of a project, one per tree, side by side. This page is what
every caller may rely on: the manifest, the environment's identity and states, the
home and its stores, the `--json` shapes, the operation record, the container
labels and the exit codes. Nexus and a later window of its own read only this
contract and the CLI; neither reads the home.

A part of this contract marked **Phase 2** or later is specified now so that the
manifest and the shapes do not change when the step that implements it lands; the
CLI of Phase 1 does not offer it yet. A value marked **set by 0.8** waits for the
roadmap's reading page (`docs/evidence/environment-baseline-reading.md`) and is not
invented here.

## Commands

| Command | Phase | Writes |
|---|---|---|
| `init [--repo [<role>=]<dir>]… [--name <id>] [--write [--into <dir>]] [--false-positive <line>]…` | 1 | with `--write` only: `agent-environment.yml` |
| `plan [--manifest <file\|dir>] [--tree <name>] [--tree-dir <part>=<dir>]… [--switch <part>=on\|off]… [--for <clock>]` | 1 | nothing |
| `doctor [--manifest <file\|dir>] [--repo <dir>]…` | 1 (first rows) | nothing |
| `home` | 1 | nothing |
| `up`, `status`, `url`, `logs`, `stop`, `start`, `remove`, `sweep` | 2 | the home, the engine |
| `lifetime`, `settings` | 3 | the home |
| `mcp serve` | 5 | — |
| `switch` | 6 | the home, the engine |
| `reset` | 7 | the engine |
| `share` | 8 | the home, the engine |

Every command takes `--json` (`--version --json` is `{contract, version}`, help is
`{contract, help}`). Without `--manifest`, `plan` and `doctor` read
`./agent-environment.yml`; the walk up to an environment repository is the
environment-repository roadmap's reader (its step 1.2), not this one's.

## Manifest — `agent-environment.yml`, schema 1

One file says what Compose cannot. It lives in the project's environment
repository (`<project>-environment`, owner answer OQ-4); while a project has none,
in its main repository. It holds key names and relative paths, never a secret value
and never an absolute path, so the same file works on every machine.

```yaml
schema: 1
name: shop                         # project id: ^[a-z0-9][a-z0-9-]{0,39}$
project:                           # optional; owned by road-to-an-environment-repository-per-project 1.1
  main: api
  members:
    api: { path: shop-api, remote: "<git remote>", branch: main, optional: false }
environment:
  repositories:                    # role → main checkout, relative to this file
    api: ../shop-api               #   (absent: project.members are the repositories)
    web: ../shop-web
  compose:                         # the Compose files of one environment, in order
    - api:compose.yaml             #   <role>:<path inside that repository>
  parts:                           # the unit of a switch and of "source per part"
    api: { repository: api, services: [api, worker, db] }
    web: { repository: web, services: [web] }
    maps:
      repository: api
      services: [maps-api]
      switch: off                  # switchable; the default
      when_off: { MAPS_URL: "" }   # what the other parts see while it is off
  entry:
    routes:                        # path → <service>:<container port>
      /: web:5173
      /api/: api:8080
    port_base: 41000               # optional; entry port = port_base + slot
  values:                          # env templates rendered per environment (Phase 2)
    - template: api:.env.example
      parts: [api]
  secrets:
    from: main-checkout            # the only source in schema 1 (roadmap X6)
    keys: [DB_PASSWORD]
  data:
    class: synthetic               # or real (roadmap X10, OQ-3)
  lifetime:                        # project defaults; each 30m | 8h | 7d | never
    default: 8h
    maximum: 3d
    retention: 7d
    share: 2h
```

Rules the reader enforces (`src/manifest.ts`):

- **Strict keys.** An unknown key is an error with its key path and line; a key
  starting with `x-` is left to its owner and ignored.
- **Paths.** `repositories` and `project.members.*.path` are relative to the
  manifest's folder (`..` allowed, so siblings work); absolute and `~` paths are
  refused. A `<role>:<path>` reference is a forward-slash path inside that
  repository: never absolute, never through `..`, no backslash.
- **Names.** Roles, parts, services and members match `^[a-z0-9][a-z0-9_-]{0,62}$`.
  A service belongs to at most one part; a route and a `values` entry name only
  declared services and parts.
- **Switches.** A part without `switch` always runs. `switch: on|off` makes it
  switchable with that default; `when_off` belongs to switchable parts only.
- **Clocks.** `<n>m`, `<n>h`, `<n>d` (n from 1) or `never`.
- **The project section** is read only for its members (when `environment.repositories`
  is absent) and its `main`; its other keys (`modules`, member `role`) belong to the
  environment-repository roadmap and pass unchecked. One `schema` covers both sections.

An invalid manifest is refused with exit 2 and every error:
`{"error": {"exit": 2, "message": "…", "file": "…", "errors": [{"key", "line", "message"}]}}`.

## Identity

- An **environment** is one running copy of one project for one tree. Its key is
  `(project, tree)`; its id is `<project>@<tree>`. The main checkouts are the tree
  `main`. Sessions attach to an environment; they never own one.
- A **tree name** matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.
- **Source per part.** A part runs from `--tree-dir <part>=<dir>` when given (for
  every tree, `main` included), else
  from `<main checkout>/.worktrees/<tree>` when that folder exists, else from the
  main checkout. Never from a branch with a similar name. A part that runs from its
  tree, or any part of the tree `main`, runs in `development` mode; a part running
  from the main checkout for another tree runs `built` (no watcher).
- A **slot** is a whole number from 1, reserved in the home until `remove`
  (Phase 2.1). Every name comes from it: the Compose project `<project>-env<slot>`,
  the entry port `port_base + slot` (`port_base` default 41000), database and file
  names (Phase 2.6). `plan` names the slot the environment holds, else the lowest
  free one, without reserving it. Only keys of `slots.json` that are positive whole
  numbers are slots; any other key is a `plan` problem (`slots`) and is ignored.
- **How many slots fit** on a machine is **set by 0.8** (and read from the machine
  verdict, spawn roadmap step 1.5); Phase 1 sets no limit.

## States

`planned → starting → ready | broken → stopped → removed`, with `stopped → starting`
on `start` (same slot, same address). `ready` only after every declared edge was
probed from inside the calling service (Phase 2.8); `broken` names the edge that
failed. A lifetime that runs out stops (data, slot and address kept, OQ-2); a
retention that runs out removes.

## Lifetime — three clocks

| Clock | Starts | Runs out | Chain |
|---|---|---|---|
| `lifetime` | at `up`, or when edited | the environment stops | `--for` → manifest `lifetime.default` → global setting (Phase 3.2) → built-in |
| `retention` | when it stops | the environment is removed with its data | manifest `lifetime.retention` → global setting → built-in |
| `share` | when sharing is turned on (Phase 8) | the entry binds to loopback again | manifest `lifetime.share` → global setting → built-in; never longer than the lifetime |

Built-in values (owner, OQ-1): lifetime **8h**, retention **7d**, share **2h**
(**30m** for data class `real`, OQ-3), warning **15m** before a clock strikes. They
stay until the reading page (0.8) argues for others. Clocks count wall time
(OQ-8). A changed default never touches a running environment: it keeps the values
it resolved at start. `plan` names each value's source.

`lifetime.maximum` caps what `--for` and `--extend` may reach. Past it, and for
`never`, the caller must be a person (Phase 3.7, OQ-7); `plan` reports the excess as
a problem and still writes nothing.

## Home and stores

The home is `$EVENT4U_ENVIRONMENT_HOME`, else `~/.event4u/environment`; folders
0700, files 0600 on POSIX; every path is built from checked names below the
home's real path and never through a symlink (`src/home.ts`). It is no Git
repository and never inside a tree. `agent-environment home --json` lists it.

| Store | Path below the home | From step | May hold a secret | Delete path |
|---|---|---|---|---|
| `environments` | `environments/<env>/environment.json` | 2.1 | no | `remove <env>`; or remove the home |
| `slots` | `slots.json` | 2.1 | no | `remove <env>` releases a slot; or remove the home |
| `operations` | `operations/<operation>.json` | 2.7 | no | delete the file; or remove the home |
| `settings` | `settings.json` | 3.2 | no | delete the file; or remove the home |
| `rendered-env` | `environments/<env>/env/<part>.env` | 2.3 | **yes** (D9) | `remove <env>`; or remove the home |
| `templates` | `templates/<project>.json` | 7.1 | no | delete the file; or remove the home |

Every store is written through one function that runs the secret guard over the
full text first (exit 4 on a hit) — except `rendered-env`, the one store declared
to hold the named secret values, outside every tree (D9). The stated limit (X7):
whoever may talk to the container engine can read a container's environment, so
only development credentials belong in it. Outside the home, the product writes one
file: `agent-environment.yml`, by `init --write` only, never over an existing file,
guarded the same way. `store-manifest.json` declares all of them.

## `--json` shapes

Every answer is one JSON object with `"contract": 1`. An error is
`{"contract": 1, "error": {"exit": <code>, "message": "<text>", …detail}}` on
stdout, with the message on stderr too.

**`home`** — `{home, exists, stores: [{name, path, step, secrets, holds, delete_path}]}`.

**`init`** —

```json
{
  "contract": 1,
  "name": "shop",
  "target": "/abs/path/agent-environment.yml",
  "written": false,
  "yaml": "<the proposed file>",
  "lines": [{ "line": 7, "source": "api:compose.yaml:3" }],
  "undecided": [{ "key": "environment.entry.routes", "reason": "…", "sources": ["web:compose.yaml:5"] }],
  "read": ["api:compose.yaml", "api:.env.example", "web:package.json"]
}
```

`lines` has one entry per line of `yaml`; `source` is `<role>:<path>:<line>` for a
line init read, `null` for one it decided itself. The same source stands as a
`# from <role>:<path>:<line>` comment at the end of that line in `yaml`. `undecided`
lists what init could not decide, with the files that made it undecidable; it is
also the comment block at the end of `yaml`. Env templates are read for key names
only; no value is copied.

**`plan`** —

```json
{
  "contract": 1,
  "manifest": "/abs/agent-environment.yml",
  "environment": "shop@feature-x",
  "project": "shop",
  "tree": "feature-x",
  "slot": { "number": 1, "reserved": false },
  "compose_project": "shop-env1",
  "entry": { "host": "127.0.0.1", "port": 41001, "url": "http://127.0.0.1:41001/", "routes": [{ "path": "/", "service": "web", "port": 5173 }] },
  "compose_files": ["/abs/shop-api/compose.yaml"],
  "parts": [
    { "name": "api", "repository": "api", "on": true, "switch": null, "source": { "kind": "tree", "dir": "/abs/shop-api/.worktrees/feature-x" }, "mode": "development", "services": ["api", "worker", "db"] }
  ],
  "clocks": {
    "lifetime": { "value": "8h", "source": "built-in" },
    "retention": { "value": "7d", "source": "manifest" },
    "share": { "value": "2h", "source": "built-in" },
    "warning": { "value": "15m", "source": "built-in" }
  },
  "data": { "class": "synthetic" },
  "problems": [],
  "written": false
}
```

`source.kind` is `flag` (from `--tree-dir`), `tree` or `checkout`; `switch` is `null`
for an always-on part, else the switch's default; `on` is the value after
`--switch`. A clock's `source` is `flag`, `manifest` or `built-in` (`setting` from
Phase 3.2). `problems` are `{key, message}`.

**`doctor`** —

```json
{
  "contract": 1,
  "ok": false,
  "files": ["/abs/shop-api/compose.yaml"],
  "findings": [{ "check": "container-name", "file": "/abs/shop-api/compose.yaml", "line": 5, "service": "api", "detail": "…" }]
}
```

`check` is one of `container-name`, `published-port`, `external-network`,
`absolute-host-path`, `privileged`, `variable-without-source` (the first rows,
step 1.7). `variable-without-source` counts only what supplies a value: with a
manifest, the key names of the env templates its `values` declare and `secrets.keys`
(not `when_off` keys, which are values while a part is off); with `--repo`, the
repository's env templates. A default in a Compose interpolation is shown as
`${NAME:-…}` in every detail. Later phases add checks; a caller shows an unknown `check` as text.

## Operation record (Phase 2.7)

`operations/<operation>.json`:
`{schema: 1, id, environment, kind: "up" | "start" | "stop" | "remove" | "sweep", by: "person" | "agent", started_at, ended_at | null, state: "running" | "done" | "failed", steps: [{name, state, at, detail}], error: null | {message}}`.
Times are ISO 8601 in UTC. A record never holds an env value.

## Container labels (Phase 2.4)

Every container, volume and network the product creates carries:

| Label | Value |
|---|---|
| `com.event4u.environment.schema` | `1` |
| `com.event4u.environment.project` | project id |
| `com.event4u.environment.tree` | tree name |
| `com.event4u.environment.id` | `<project>@<tree>` |
| `com.event4u.environment.slot` | slot number |
| `com.event4u.environment.part` | part name (containers only) |
| `com.event4u.environment.data-class` | `synthetic` or `real` |
| `com.event4u.environment.lifetime-until` | ISO 8601 UTC or `never` |
| `com.event4u.environment.retention` | the retention clock as written (`7d`) |

The labels decide what runs; the home decides what is reserved. `sweep` rebuilds a
lost state file from them (Phase 3.4); `doctor` lists what carries no label and
removes none of it.

## Who may do what

`plan`, `up`, `status`, `url`, `logs`, `switch`, `stop` and shortening a clock are
open to every caller. A lifetime of `never`, extending past the project's maximum,
sharing (and sharing `real` data, with a confirmation per share), removing data and
`reset` need a caller that is not an agent session (roadmap D11, OQ-3, OQ-7). Phase
1 commands change nothing, so none of them asks.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | `doctor` found something, or a file or environment was not found |
| 2 | usage error, or refused input (invalid manifest, an existing file, a path outside its place) |
| 3 | the home is busy (another call holds its lock; Phase 2) |
| 4 | refused by the secret guard |
