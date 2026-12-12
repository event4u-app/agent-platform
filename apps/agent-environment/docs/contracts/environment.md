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
| `project [--dir <dir>]` | ER 1.2 | nothing |
| `project init [--repo [<name>=]<dir>]… [--name <id>] [--write [--into <dir>]] [--false-positive <line>]…` | ER 2.3 | with `--write` only: `agent-environment.yml` |
| `setup [--dir <dir>] [--with <member>]…` | ER 2.1 | the members it clones, the remote refs of members it fetches; the `setups` store |
| `setup --undo [--dir <dir>]` | ER 2.2 | removes the members setup cloned; the `setups` store |
| `up`, `status`, `url`, `logs`, `stop`, `start`, `remove`, `sweep` | 2 | the home, the engine |
| `lifetime`, `settings` | 3 | the home |
| `mcp serve` | 5 | — |
| `switch` | 6 | the home, the engine |
| `reset` | 7 | the engine |
| `share` | 8 | the home, the engine |

`ER <n>` marks a step of the environment-repository roadmap
(`agents/roadmaps/road-to-an-environment-repository-per-project.md`), which owns the
project section, its reader and `setup`.

Every command takes `--json` (`--version --json` is `{contract, version}`, help is
`{contract, help}`). Without `--manifest`, `plan` and `doctor` read
`./agent-environment.yml`; when there is none, they read the file of the environment
repository the current folder lies in (§ Environment repository), when that file has an
environment section. A file with only a project section (here or above) is refused by
`plan` (exit 2, pointing to `init`); `doctor` then reads this folder's Compose files.
`init` without `--into` writes into that environment repository too (§ Environment
repository). Without an environment repository nothing changes.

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
- **Sections.** A file has an `environment` section, a `project` section, or both. One
  `schema` covers both. `plan` and `doctor` need the environment section; a file with
  only a project section is an environment repository whose environment is not described
  yet.
- **The project section** is § Environment repository. `plan` reads it only for its
  members (when `environment.repositories` is absent) and its `main`.

An invalid manifest is refused with exit 2 and every error:
`{"error": {"exit": 2, "message": "…", "file": "…", "errors": [{"key", "line", "message"}]}}`.

## Environment repository

`<project>-environment`, a small Git repository that holds `agent-environment.yml` with a
project section, `env/` (templates with key names), and — only when the project uses
agent-config — `agents/` and `settings/`. The members are cloned below it by `setup`
and are not part of its history.

```yaml
schema: 1
name: shop
project:
  main: api                        # a member name; optional
  members:                         # at least one
    api:
      path: shop-api               # relative to this file, forward slashes
      remote: "git@github.com:acme/shop-api.git"
      branch: main                 # the branch setup clones; optional
      role: backend                # a free label; optional
    web:
      path: clients/shop-web
      remote: "https://github.com/acme/shop-web.git"
      optional: true               # setup clones it only with --with web
  modules:                         # folders in a member that carry agent material
    - api:app/Modules/DailyReport  #   <member>:<path inside that member>
```

Rules the reader enforces (`src/manifest.ts`):

- **Member names** match `^[a-z0-9][a-z0-9_-]{0,62}$`; `role` the same pattern.
- **Member paths** are relative, with forward slashes; `..` only at the start (a main
  repository naming its siblings); no `~`, no colon, no backslash, no segment `.git`, no
  character Windows refuses (`<>:"|?*`, control characters), no device name (`con`,
  `COM1`, `COM¹`…), no segment ending in a dot or space. A name of digits only is no
  member name. Two members never share a folder or hold one another.
  `setup` places only members below the repository; one outside (or the repository's
  own folder, or one holding it) is `outside`.
- **Remotes** are an `https`, `http`, `ssh`, `git` or `file` URL, or `user@host:path`.
  Refused: a credential in the URL (user or token for `https`/`http`, a password for any,
  a query or fragment, where tokens hide), a remote helper (`<transport>::…`), a leading `-`, whitespace. A remote reaches Git as
  an argument; Git runs with `GIT_ALLOW_PROTOCOL=https:http:ssh:git:file` besides.
- **Branches** match `[A-Za-z0-9._/-]+`, no leading `-`, no `..`, no `//`, not ending in
  `/`, `.` or `.lock`.
- **Modules** are `<member>:<path>` with the path rules of a file reference, once each.
  A module's agents folder lands in the environment repository at
  `agents/<member>/<path>/` (roadmap § Mapping).

**Finding it.** From any folder, the reader walks upward past every member's `.git` to
the nearest folder whose `agent-environment.yml` has a project section. A
`agent-environment.yml` without one (a main repository's manifest) is passed over; one
that does not parse stops the walk (exit 2). An environment repository inside another is
refused (exit 2). None above: `project` exits 1; `plan`, `doctor` and `init` behave as
without one.

**Member states** (`project`, read from disk, no process): `present` (a folder with
`.git`), `missing`, `not-a-repository`, `not-a-folder`, `outside` (the path, or its real
path through a symlink, leaves the repository).

**`setup`** reads the file and, per member in file order: clones a missing one into a
fresh folder beside its place and moves it there only while the place is still free
(`git clone --no-recurse-submodules [--branch <b>] -- <remote> <temp>`), fetches a clean
present one whose `origin` is the file's remote (no merge, no checkout), and skips with a
reason every other: dirty (setup never touches a member with uncommitted changes), an
origin that differs, a `.git` file (a linked worktree), optional without `--with`, no
remote, not a repository, outside. Running it again clones nothing new. It writes the
`setups` record before the first clone (so a refused record clones nothing) and again
after, with the identity of each clone (its `.git` folder and remote). A member present
below the repository that the repository's own Git does not ignore is named in
`unignored`; setup never edits `.gitignore`. Git runs without a shell, with
`GIT_TERMINAL_PROMPT=0`; a Git message copied into a reason has URL credentials and
queries masked.

**`setup --undo`** removes only members the record names that are still the checkout
setup cloned (same `.git` identity and remote), and only when nothing local would be
lost: no uncommitted, untracked or ignored file, no file marked assume-unchanged or
skip-worktree, no stash, no commit on no remote (the reflog included), no other worktree.
It moves the member aside, checks it again there and removes it only then; a check that
fails moves it back. Folders setup created for a member go with it when empty. Every
other member is kept and named with its reason, and stays in the record so a later undo
can remove it; there is no force. The record is keyed by the repository's real path:
after moving the repository, undo finds no record.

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
| `setups` | `setups/<project>-<12 hex>.json` | ER 2.2 | no | `setup --undo`; else delete the file; or remove the home |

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

**`project`** —

```json
{
  "contract": 1,
  "repository": "/abs/shop-environment",
  "file": "/abs/shop-environment/agent-environment.yml",
  "name": "shop",
  "environment": false,
  "main": "api",
  "here": "api",
  "members": [
    { "name": "api", "path": "shop-api", "dir": "/abs/shop-environment/shop-api", "remote": "git@github.com:acme/shop-api.git", "branch": "main", "role": "backend", "optional": false, "main": true, "state": "present" }
  ],
  "modules": [{ "member": "api", "path": "app/Modules/DailyReport", "dir": "/abs/…/DailyReport", "agents": "agents/api/app/Modules/DailyReport" }]
}
```

`environment` says whether the file has an environment section; `here` is the member
the starting folder lies in, else `null`.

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

`appended` is `true` when `--write` added the environment section to an environment
repository's file that had only a project section (the file's text stays the prefix,
unchanged); absent otherwise. `--false-positive` lines then count in the written
file. A target that is a symlink is refused.

`lines` has one entry per line of `yaml`; `source` is `<role>:<path>:<line>` for a
line init read, `null` for one it decided itself. The same source stands as a
`# from <role>:<path>:<line>` comment at the end of that line in `yaml`. `undecided`
lists what init could not decide, with the files that made it undecidable; it is
also the comment block at the end of `yaml`. Env templates are read for key names
only; no value is copied.

**`project init`** — `{name, target, written, yaml, members: [{name, path, remote, branch}], undecided: [{key, reason}], read}`.
`yaml` holds `schema`, `name` and the project section only. A remote the reader would
refuse (a credential in it, a helper) is left out and named in `undecided`, never echoed.

**`setup`** — `{repository, file, name, members: [{name, path, dir, result, reason}], record, ok}`.
`result` is `cloned`, `fetched`, `skipped` or `failed`; `reason` says why for every
result but a plain clone or fetch. `record` is the `setups` file, else `null`. `ok` is
false when a member failed, and the exit code is then 1. `unignored` lists member paths
the environment repository's Git does not ignore.

The `setups` record: `{schema: 1, repository, name, cloned: [{member, path, dir, remote, branch, at, identity: {dev, ino}, created: [<folder>], pending?}]}`,
`identity` the `.git` folder's device and inode as decimal strings, `created` the folders
the clone created (repository-relative, outermost first), `pending: true` only while a
clone runs. It never holds a secret value.

**`setup --undo`** — `{repository, name, removed: [{name, dir}], kept: [{name, dir, reason}], record, note}`.
`record` is `null` once nothing is left in it; `note` says so when there was no record.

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
