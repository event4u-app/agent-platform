# Agent Environment — contract 2

What `agent-environment` (alias `agent-env`) reads, writes and prints. Every
`--json` answer carries `"contract": 2`; a change to a shape below raises it.
Contract 2 (road-to-an-environment-that-says-what-it-runs 2.2) adds `sources`,
`reachable`, `verified` and `assets` to the record and narrows what `ready`
means (§ What ready means); every field of contract 1 is unchanged, so a reader
of 1 may read 2 (Agent Nexus reads both).
Roadmap: `agents/roadmaps/road-to-an-environment-every-tree-can-start.md` at the
repository root.

## Names (roadmap 1.1)

Checked against the public npm registry on 2026-12-12, nothing published:

| Name | Registry | Use here |
|---|---|---|
| `@event4u/agent-environment` | free (404) | the package |
| `agent-environment` | free (404) | the command |
| `agent-env` | **taken**: an unscoped package `agent-env` 0.1.0 (last change 2026-02-04, another maintainer) whose `bin` is also `agent-env` | the alias |
| `agent-environment.yml` | a file name, no registry | the manifest |

The scoped package name collides with nothing. The alias does: a person who
installs both packages globally gets one `agent-env` on the PATH, whichever was
installed last. The product stays held back (`notReleased` in
`scripts/products.mjs`) until the owner keeps or drops the alias; dropping it is
one line in `package.json` `bin`.

## The home

`$EVENT4U_ENVIRONMENT_HOME`, else `~/.event4u/environment/`. Folders 0700, files
0600 on POSIX. It never reads a store of Agent Nexus (the removal claim lies in a
repository's git directory: § Trees Agent Nexus removes). Every store is declared in
`store-manifest.json` with its delete path; `agent-environment home --json`
lists them (`{home, exists, stores[{name, path, secrets, delete_path}]}`) and
creates nothing. The home is never inside a Git work tree: it holds rendered
secrets, so creating it there (also through a symlink) is refused with exit 2;
reading stays allowed.

```
settings.json, settings.json.lock     global settings (agent-environment settings) and their lock
surfaces.json                         surfaces that read status lately (status --surface)
supervisor.pid                        the supervisor's pid while it runs
slots.json, slots.lock                the slot table and its lock
environments/<id>.lock                one lock per environment
environments/<id>/state.json          the environment record
environments/<id>/compose.overlay.json  the model Compose starts
environments/<id>/gateway/default.conf  the gateway's routes
environments/<id>/env/<service>.env   rendered values (may hold secrets, D9)
environments/<id>/env/compose.env     values for the model's own ${VAR}
ops/<op>.json, ops/<op>.events.jsonl  operation records and their events
ops/<op>.worker, ops/<op>.launch      who runs a detached operation, and its launch while unnamed (§ Operations)
templates/<project>.json(.lock)       built templates of a project (roadmap 7.1)
setups/<project>-<12 hex>.json        the members setup cloned into one environment repository (§ Environment repository)
roots/<16 hex>.json                   the pinned device and inode of one environment repository's folder (§ Environment repository)
share-confirm/<id>.json               a window's one-time confirmation of a share, consumed by it (§ Sharing)
profiles.json, profiles.lock          working folder → manifest kept outside the project (§ Profiles) and its lock
sources/.profiles/<project>/agent-environment.yml  on a machine: a profile the laptop sent as a package (§ Another machine)
```

**Secrets (D9).** The manifest names secret keys; this process reads their values
from the main checkout's `.env` and writes them only into `env/*.env`. Every other
file of the home, and every file written into a tree, passes the secret guard
(`packages/secret-guard`, vendored) and is refused on a hit (exit 4). An
operation's event or error text the guard refuses is replaced by
`(withheld: the text looked like it holds a secret)`. A secret never appears in an
engine argument: a database password reaches `docker exec` through `-e NAME` and
the docker process's own environment. Stated limit (roadmap X7): whoever may talk
to the container engine can read a container's environment, so only development
credentials belong in a manifest.

**Locks.** A lock file is created with O_EXCL and holds the holder's pid and a
random token. A lock whose pid is gone is moved aside and taken; one held by a
live pid is waited for (15 s), then refused with exit 3.

## The manifest

`agent-environment.yml`, YAML, parsed with the `yaml` package (2.9.0, the version
the root workspace pins; the one runtime dependency: `init` and `doctor` read the
project's own Compose files, which use the full YAML language). An unknown key is
refused, never ignored. Found by `--manifest`, else in the folder or a folder
above (an environment repository's file above a member is found this way), else
from the profile the home maps the folder to (§ Profiles), else in
`<main>-environment/` beside the main checkout of the folder's repository. An
environment repository's file holds the manifest as its `environment` section
(§ Environment repository); a file with only a project section is refused by
`plan`, `up` and the other commands that need a manifest (exit 2, pointing to
`init`); `doctor` then reports it and reads only the engine.

```yaml
version: 1                       # required; this contract reads 1
project: shop                    # [a-z0-9-], ≤ 40
repositories:                    # default: { main: { path: ., main: true } }
  api: { path: ../shop-api, main: true }   # relative to the manifest; one is main
  web: { path: ../shop-web }
compose:
  repository: api                # whose folder holds the files; default: the manifest's folder
  files: [compose.yml]           # required
  env:                           # values for the model's own ${VAR} (an EnvSpec, below)
    values: { TAG: latest }
gateway:
  image: nginx:alpine            # default
  routes:                        # required, ≥ 1; longest path wins
    - { path: /, service: web, port: 3000 }
    - { path: /api/, service: api, port: 80, strip: true }
env:                             # service → EnvSpec
  api:
    repository: api              # template and file delivery are read in this repository's tree
    template: .env.example       # a dotenv file in that tree
    values:                      # override the template; placeholders below
      APP_URL: "{{env.url}}"
      DB_HOST: "{{db.main.host}}"
      DB_DATABASE: "{{db.main.name}}"
    secrets: [STRIPE_KEY]        # read from the main checkout's .env
    deliver: environment         # default; or { file: <path in the tree>, host: false } (no secrets then): mounted, see § What Agent Environment may touch
data:
  server: { engine: postgres, container: shop-postgres, user: postgres, password_secret: DB_ROOT_PASSWORD, template: shop_template }
  #       engine: postgres | mysql | mariadb; copy: server-side (default) | dump, mysql and mariadb only
  databases: [ { name: main, replaces: db } ]   # replaces: a Compose service left out
  caches: [redis]                # services that stay one container per environment
  template:                      # optional (7.1): built from the seed, keyed by its inputs' content
    repository: api              # default: the compose repository
    inputs: [database/seeders, database/migrations]
    build: { service: api, command: [php, artisan, migrate:fresh, --seed], database_key: DB_DATABASE }
  class: synthetic               # optional (7.5): synthetic | real; else inferred, below (§ Sharing reads the record)
links:
  - { from: web, to: api, probe: "wget -q -O- http://api/health", timeout: 60 }
switches:                        # 6.1, 6.2
  worker: { default: off, services: [horizon], off: { api: { QUEUE_CONNECTION: sync } } }
  gps:                           # a part with its own stack: off | shared | own
    default: off
    services: [gps-api, gps-db]  # run only in own
    off:    { api: { GPS_URL: "" } }            # service → what it sees in that state
    shared: { containers: [gps-api-main], values: { api: { GPS_URL: "http://gps-api-main:8080" } } }
    own:    { api: { GPS_URL: "http://gps-api:8080" } }
    requires: []                 # switches that must be engaged while this one is
dev_servers:                     # 6.3: built | watch
  assets: { repository: web, paths: [resources/js, package.json], services: [vite], watch: { web: { VITE_DEV: "1" } } }
dependencies:                    # 6.4: installed per environment, downloaded once
  vite: { manager: npm, path: /app/node_modules }   # npm | pnpm | yarn | composer
queues:                          # 7.3
  servers: [redis]               # must be in data.caches (one per environment)
  prefix: { api: [REDIS_PREFIX, HORIZON_PREFIX] }   # each gets ae_<project>_<slot>_
mail:                            # 7.3: a catcher of this environment, or off
  catcher: { service: mailpit, port: 1025 }        # or catcher: off
  values: { api: { MAIL_HOST: "{{mail.host}}", MAIL_PORT: "{{mail.port}}" } }
  off: { api: { MAIL_MAILER: log } }               # what the parts see with catcher: off
outbound:                        # 7.4
  catcher: { service: catcher, url: "http://catcher:8080/" }
  keys: { api: { STRIPE_API_BASE: catcher, SLACK_WEBHOOK_URL: block } }
lifetime: { lifetime: 8h, retention: 7d, share: 2h, maximum: 3d }   # maximum: the longest one run lasts for an agent
forbidden_hosts: [shop.example.com]
debug_keys: [APP_DEBUG]          # a share warns while one of them is on (§ Sharing)
mounts:                          # untouched 1.3: rendered files, mounted read-only; nothing in a tree
  php: [ { target: /usr/local/etc/php/conf.d/zz-session.ini, text: "session.name = {{env.prefix}}_sess\n" } ]
host_keys: [deploy]              # untouched 1.4: only these keep ~/.ssh, the SSH agent, build secrets and build ssh
actions:                         # untouched 3.1: run [<env>] <name> (§ Named actions)
  test: { service: api, command: [vendor/bin/phpunit], description: The test suite }
  migrate: { service: api, command: "php artisan migrate --force", mode: run }   # mode: exec (default) | run (a new one-off container)
  shell: { service: api, command: bash }   # optional: overrides the built-in shell (sh in the browser's entry)
```

Placeholders: `{{env.id}}`, `{{env.project}}`, `{{env.tree}}`, `{{env.slot}}`,
`{{env.port}}`, `{{env.url}}`, `{{env.compose_project}}`, `{{db.<name>.name}}`,
`{{db.<name>.host}}`, `{{db.<name>.port}}`, `{{switch.<name>}}` (its state),
`{{env.prefix}}` (`ae_<project>_<slot>`), and with a mail catcher `{{mail.host}}`,
`{{mail.port}}`. An unknown one is refused.

**Order of values.** Template, then `values`, then secrets, then what the switches'
current states give the service, then the effects (queue prefixes, mail, outbound),
which win over everything: no template value sends mail or money out. A service
named only by a switch or an effect gets an env file of its own.

**Forbidden hosts.** A rendered value (template, value or secret) is refused, by
its key, when it holds an `http(s)` address on loopback with a port other than the
environment's own, the engine's host alias (`host.docker.internal`), or a host in
`forbidden_hosts` or below it. A value with a line break or a single quote is
refused (an env file cannot carry it unchanged).

## Profiles (road-to-environments-that-leave-the-project-untouched 4.1)

A project that carries no `agent-environment.yml` runs from a **profile**: a manifest file kept
outside every repository, which the home maps a working folder to. `profiles.json` holds
`{ "schema": 1, "profiles": [{ folder, manifest, set }] }`, folder and manifest as this machine's
real paths; written under `profiles.lock` through the secret guard. A profile names this
machine's paths, so it never goes into a repository; an environment repository stays one option,
not a requirement.

- **Found** for a folder and every folder below it; when several mapped folders hold the current
  one, the most specific (longest) wins. A folder reached through a link matches by its real path
  too. The order: `--manifest`, then an `agent-environment.yml` in the folder or above (what a
  person sees in the folder is never silently shadowed), then the profile (this machine's own
  choice), then `<main>-environment/` beside the checkout. A profile whose manifest file is gone
  is refused with exit 2 and the commands that repair it. CLI, MCP, the window and Nexus reach
  the product through the CLI and resolve it identically.
- `profile set <manifest> [--folder <dir>]` (both relative to the current folder; `--folder`
  defaults to it): the folder must exist and the manifest must load, else exit 2 and nothing is
  written; setting a folder again replaces its entry. `--json`: `{profile: {folder, manifest,
  set}, replaced: {…} | null}`.
- `profile list`: `{profiles: [{folder, manifest, set, exists, applies}]}`; `exists`: the
  manifest file is there; `applies`: it is the profile for the current folder.
- `profile unset [--folder <dir>]` removes the entry of exactly that folder; the manifest file
  stays. `--json`: `{removed: {folder, manifest, set}}`; exit 1 when the folder has none.
- **Way out:** `profile unset`, or removing the home.

## Environment repository

`<project>-environment`, a small Git repository that holds `agent-environment.yml` with a
project section, `env/` (templates with key names), and — only when the project uses
agent-config — `agents/` and `settings/`. The members are cloned below it by `setup`
and are not part of its history. Owned by
`agents/roadmaps/road-to-an-environment-repository-per-project.md` (steps ER 1.1–2.3).

Its file is a **project file**: `schema`, `name`, a `project` section, an `environment`
section, or both. A file is read as a project file when it has `schema`, an
`environment` key or a `project` that is a mapping; otherwise it is the flat manifest
above. The environment section holds the flat manifest's keys except `version` and
`project` (the file's `schema` and `name` stand for them; giving them there is refused).
Without its own `repositories` it takes the project's members as repositories, the
`main` member as main.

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
environment:                       # the manifest above, without version and project
  compose: { repository: api, files: [compose.yml] }
  gateway: { routes: [ { path: /, service: web, port: 80 } ] }
```

Rules the reader enforces (`src/project-file.ts`, `src/manifest.ts`):

- **Member names** match `^[a-z0-9][a-z0-9_-]{0,62}$`; `role` the same pattern. A name of
  digits only is no member name.
- **Member paths** are relative, with forward slashes; `..` only at the start (a main
  repository naming its siblings); no `~`, no colon, no backslash, no segment `.git`, no
  character Windows refuses (`<>:"|?*`, control characters), no device name (`con`,
  `COM1`, `COM¹`…), no segment ending in a dot or space. Two members never share a
  folder or hold one another. `setup` places only members below the repository; one
  outside (or the repository's own folder, or one holding it) is `outside`.
- **Remotes** are an `https`, `http`, `ssh`, `git` or `file` URL, or `user@host:path`.
  Refused: a credential in the URL (user or token for `https`/`http`, a password for
  any, a query or fragment, where tokens hide), a remote helper (`<transport>::…`), a
  leading `-`, whitespace. A remote reaches Git as an argument; Git runs with
  `GIT_ALLOW_PROTOCOL=https:http:ssh:git:file` besides.
- **Branches** match `[A-Za-z0-9._/-]+`, no leading `-`, no `..`, no `//`, not ending in
  `/`, `.` or `.lock`.
- **Modules** are `<member>:<path>` with the path rules of a file reference, once each.
  A module's agents folder lands in the environment repository at
  `agents/<member>/<path>/` (roadmap § Mapping).
- Errors name the key and its line: `{"error": {"exit": 2, "message": "…", "file": "…", "errors": [{"key", "line", "message"}]}}`.

**Finding it** (`project`, `setup`, `init`). From any folder, the reader walks upward
past every member's `.git` to the nearest folder whose `agent-environment.yml` has a
project section. An `agent-environment.yml` without one (a flat manifest) is passed over;
one that does not parse stops the walk (exit 2). An environment repository inside
another is refused (exit 2). None above: `project` and `setup` exit 1; `init` writes as
without one.

**The root's identity** (roadmap 5.5a). The walk reads a path; a folder above the
repository swapped for a link before that read sends it, and everything acting on its
answer, to the link's target, which no path check can tell from a real folder. So the
repository's folder is **pinned** where it is registered on this machine: its device and
inode (`fs.statSync(…, {bigint: true})`; on Windows the volume serial number and the
64-bit file index Windows reports) go into `roots/<16 hex>.json` of the home, written by `setup`'s
first run in the repository and by `project pin`; a repository reached through a link
(or junction) above it also keeps that path (`via`). Every read (`project`, `setup`,
`setup --undo`, `init`, `project init`, and the manifest `plan`, `up` and `doctor` read,
also given by `--manifest`, `--into` or `--out`) then refuses with exit 2 and
`{"error": {"code": "root-pin-mismatch", "kind": "replaced" | "moved", "repository", "pinned": {dir, via?, dev, ino, at}, "repin", "unpin", "repin_dir", "unpin_dir", …}}`
before any file there is read, when a pinned path (or its `via`) on the way to the
starting folder holds another folder now, when the folder found is not the one pinned at
its path (`replaced`), or when the pinned folder is found at another path (`moved`).
`repin` and `unpin` are the commands that resolve it (a path with a space quoted for the
platform's shell), `repin_dir` and `unpin_dir` their paths:

- `project pin [--dir <dir>]` pins the repository above `<dir>` as it is now
  (`{repository, pin: {dir, via?, dev, ino, at}, changed: "new" | "same" | "replaced", dropped}`).
  A first pin is open to every caller (the first registration is trusted) and is published
  only when no pin of that path exists (setup's first pin likewise, and only for the
  folder it read); replacing a pin — after a real move, or of a folder replaced at its
  path — is a person's act, and the new pin is written before an old one is removed.
- `project unpin [--dir <dir>]` removes the pin of that path (also when the folder is
  gone): a person's act (`{dir, removed}`). `setup --undo` leaves the pin.

`project --json` carries `pin` (null when the repository was never pinned), so a caller
acting on the folder later (Agent Nexus's task folders) checks the folder again against
it. A repository never pinned is read as before. A file system without a stable index
(`ino` 0, as FAT/exFAT may give) has nothing to pin: `project pin` refuses and `setup`
pins nothing. A pin store or identity that cannot be read is refused, never taken for
"no pin".

Stated limits: the pins live in the home like every store here, so a process of the same
user that writes the home (or points `EVENT4U_ENVIRONMENT_HOME` elsewhere) can change
them; the pin closes the swap of a folder above the repository between registration and a
read, not a writer of the home. A process started inside the swapped folder gets its real
path from the system, so the spelled path is not seen there; the original folder, when a
shell still holds it, is found at its new place and refused as `moved`. On Windows the
caller check reads no process table and so counts every caller as an agent (as for every
person's act): there the way out is deleting the pin file (`agent-environment home` names
it).

**`init`** without `--out` writes into that environment repository. When its file has
only a project section, the proposal is appended as the environment section (the file's
text stays the prefix, unchanged; the merged text is validated and passes the secret
guard first) and the answer carries `appended: true`. A file that already has a project
section is never replaced, also not with `--force`. A target that is a symlink is
refused.

**`project init --update`** (roadmap 4.1) is the one way a project file is edited by a
tool. It reads the existing file (refused: none, a symlink, no project section, a flow-style
`project.members`), lists the checkouts as `project init` does, and proposes the file with
every checkout whose path the file does not list appended to `project.members` **as text**:
comments, order, quoting and line ends stay byte for byte, and `main`, `modules` and the
environment section are never touched. A checkout whose path the file lists but whose origin
remote or branch differs is reported as `differs` and never rewritten. A new member whose name
the file already uses is a usage error (name it with `--repo <name>=<dir>`). The answer carries
`version`, the first 16 hex characters of the SHA-256 of the file's bytes; `--write` needs
`--expect <version>` and is refused (exit 2) when the file changed since. To replace it, the file
is moved aside to `.agent-environment.yml.<pid>.<time>.old`, checked again, and the new text is published only where no file is (an edit that lands meanwhile is
put back and the update refused). A process stopped inside that window leaves the file at the
`.old` name; the next `--update` refuses and names it, to be renamed back. The updated text passes the secret guard first.
Nothing is committed: the change is the person's to commit in the environment repository
(`git checkout -- agent-environment.yml` drops it).

**Member states** (`project`, read from disk, no process): `present` (a folder with
`.git`), `missing`, `not-a-repository`, `not-a-folder`, `outside` (the path, or its real
path through a symlink, leaves the repository).

**`setup`** reads the file and, per member in file order: clones a missing one into a
fresh folder beside its place and moves it there only while the place is still free
(`git clone --no-recurse-submodules [--branch <b>] -- <remote> <temp>`), fetches a clean
present one whose `origin` is the file's remote (no merge, no checkout; the fetch runs in
the member's `.git` held as git's working directory, reached from the repository by plain
names, so a member or `.git` swapped for a link gets nothing and is skipped), and skips with a
reason every other: dirty (setup never touches a member with uncommitted changes), an
origin that differs, a `.git` file (a linked worktree), optional without `--with`, no
remote, not a repository, outside. Running it again clones nothing new. It writes the
`setups` record before the first clone (so a refused record clones nothing) and again
after, with the identity of each clone (its `.git` folder and remote). A member present
below the repository that the repository's own Git does not ignore is named in
`unignored`; setup never edits `.gitignore`. Git runs without a shell, with
`GIT_TERMINAL_PROMPT=0`; a Git message copied into a reason has URL credentials and
queries masked. `setup` is the one command of this section that starts a process, and
only Git; none of them sweeps.

**`setup --undo`** removes only members the record names that are still the checkout
setup cloned (same `.git` identity and remote), and only when nothing local would be
lost: no uncommitted, untracked or ignored file, no file marked assume-unchanged or
skip-worktree, no stash, no commit on no remote (the reflog included), no other worktree.
It moves the member aside, checks it again there and removes it only then; a check that
fails moves it back. Folders setup created for a member go with it when empty. Every
other member is kept and named with its reason, and stays in the record so a later undo
can remove it; there is no force. The record is keyed by the repository's real path:
after moving the repository, undo finds no record.

The `setups` record: `{schema: 1, repository, name, cloned: [{member, path, dir, remote, branch, at, identity: {dev, ino}, created: [<folder>], pending?}]}`,
`identity` the `.git` folder's device and inode as decimal strings, `created` the folders
the clone created (repository-relative, outermost first), `pending: true` only while a
clone runs. It never holds a secret value; it passes the secret guard (store
`environment.setups`).

## Environments

The key is `(project, tree)`; the id is `<project>.<tree>` (a tree name outside
`[a-z0-9-]` becomes a slug and six hex digits of its hash). The tree is `--tree
<name>`, else the `.worktrees/<name>` folder the command runs in, else `main`.

**Folders per repository** (roadmap 2.2): `--tree <repo>=<dir>`, else
`<repo main>/.worktrees/<tree>` when it exists, else the main checkout. No branch
is looked up. Bind sources and build contexts under a main checkout are moved to
that repository's folder.

**Slot and port.** A slot is the lowest free number, reserved under
`slots.lock`, kept by the environment until `remove --data`. Port =
`ports.base` (setting, default 47100) + slot. Compose project `ae-<project>-<slot>`.
Database `ae_<project>_<slot>_<name>`. Address `http://127.0.0.1:<port>/`.

### States

| State | Meaning |
|---|---|
| `starting` | an up or start operation runs |
| `ready` | reachable (every declared link and the gateway answered) and every required check passed, or the manifest names none |
| `degraded` | it runs, and an edge or a required check named in `reason` did not answer as it must |
| `failed` | the operation stopped at the step named in `reason` |
| `stopped` | containers stopped (by hand or by the lifetime); slot, data and address kept |
| `parked` | removed without `--data`: containers, networks, gateway and rendered files gone; volumes, databases, slot kept |

### State record (`status --json` → `environment`)

`schema, id, project, tree, slot, port, composeProject, manifest, url, state,
reason, trees{repo: {dir, source: flag|tree|main}}, holding[] (only after a start
that left folders: § Trees Agent Nexus removes), clocks, databases[{name,
database, engine, server}], files[{path, sha256}], secretKeys[] (names only),
links[{from, to, ok, detail}], switches{name: state}, switchSources{name: {source,
detail}}, joined[], dataClass, dataClassSource, template{database, key, copy},
bind{address, shared}, share (§ Sharing), op, progress and copying (§ A start cut
off; only while a start runs or after one was cut off), sources, reachable, verified,
assets (§ What ready means; absent on a record written before contract 2),
rebuilt (only on a record sweep
wrote from labels), created, updated` (the fields from `switchSources` to
`template` appear after the first start), `weight: {memoryMiB} | null` (the expected
memory while the state is starting, ready or degraded, else null: 317 MiB for the
environment plus 803 MiB for each dev server in `watch`, from the measured reading page
`docs/evidence/environment-baseline-reading.md` § 0.4); with `--services`,
`services[{service, state, health}]` from Compose and `switchValues{name: values[]}`
(the values each switch takes; null when the environment is not running; absent
without `--services`).

### What ready means (road-to-an-environment-that-says-what-it-runs)

`ready` is three separate statements, each in the record:

| Field | Says | Shape |
|---|---|---|
| `sources` | the sources are the ones asked for | `{repositories[{repository, path, origin: flag\|tree\|main, head, dirty, role: required\|dependency}], mounts[{service, kind: bind\|build, source, repository, tree}], builds[{service, context, dockerfile, dockerfileDigest, lockfiles{name: sha256}, image}], plannedAt}`; `head`/`dirty` null when Git cannot read the tree, `image` null until the engine names it |
| `reachable` | the gateway and every link answered | `{ok, at, detail}` |
| `verified` | every required check the manifest names passed | `{ok, at, checks[{path, required, ok, status, detail}], detail}`; `null` when the manifest names no checks ("not checked"); `ok: false` with no checks run when the environment is not reachable |

A required repository without its tree never starts (exit 2), so a running
environment's `sources` are the trees asked for; a tree whose HEAD moved between
plan and start is planned again. Each bind source and build context names the
deepest tree that holds it, whatever order the manifest lists its repositories
in. `assets[{switch, state, commit, builtAt, head, current, detail}]` says per dev
server which commit its built assets come from (`manifest.md` §
`dev_servers.<name>.marker`). No detail ever quotes a response body or an env
file's value.

The template record adds `createdAt` (when the databases were made; kept while
they exist, renewed by a reset) and `source: seed | server-template`.

### Clocks (roadmap Phase 3)

`clocks.<lifetime|retention|share> = {value, source, deadline}`, and on the
lifetime also `started` (when this run began) and `extensions` (how often an
agent extended it). `value` is a duration (`30m`, `8h`, `7d`), `never`, or an
ISO time; `source` is `flag`, `manifest`, `setting`, `built-in`, or `labels` (a
record rebuilt from the engine); `deadline` is ISO or null. Precedence: `--for`
→ manifest `lifetime:` → setting (`clock.<name>`) → built-in (8h, 7d, 2h; the
share clock of a `real` environment, 30m, is in § Sharing). A default (not a
flag) longer than the manifest's `lifetime.maximum` is cut to it (source
`manifest`). Values resolve once and stay, so a changed setting never touches a
running environment; a start runs the lifetime again from its stored value.
Wall clock, also while the machine sleeps (OQ-8). The share clock's deadline is
set only while shared, and equals `share.until`.

The lifetime stops the environment and starts the retention; the retention
removes it with its data; a stop by hand starts the retention too. The share
clock runs only while shared (Phase 8).

`agent-environment lifetime [<env>]` reads them; it changes them with:

| Flag | Effect |
|---|---|
| `--for <d>` | the lifetime's value (source `flag`); while it runs, its deadline is `<d>` from now |
| `--extend <d>` | a duration added to the running deadline; the value stays for the next start; refused when it is not running |
| `--keep <d>` | the retention's value; while it runs (stopped, parked), its deadline from now |
| `--share-for <d>` | the share's value; while shared, its deadline from now |

`<d>` is a duration, an ISO time or `never` (`--extend`: a duration only). A
change of a running environment rewrites the labels in its overlay and
recreates the gateway alone (`compose up -d --no-deps ae-gateway`), so the
gateway carries the current deadlines; the other services take them at their
next start, and networks and volumes keep the labels of their creation.

### Settings (roadmap 3.2)

`agent-environment settings` lists, `settings get <key>` reads, `settings set
<key> <value>` and `settings unset <key>` write `settings.json` (under
`settings.json.lock`, through the secret guard). Keys: `clock.lifetime`,
`clock.retention`, `clock.share` (a duration, an ISO time or `never`),
`clock.warning` (a duration; built-in 15m), `ports.base` (1024–65000; 47100),
`slots.max` (1–500; 64). A key not set is its built-in value; an unknown or
malformed value in the file is ignored as if not set. A change reaches only
environments started afterwards: their slot, port and clocks resolved at start
stay.

### Warnings (roadmap 3.5)

`status --json` (and `status <env> --json`, `lifetime --json`) carries
`warnings: [{env, clock, deadline, minutes, message}]`: one per running clock
whose deadline is no further away than the warning lead (`clock.warning`, 15m).
The share clock warns only while shared. A surface that shows them (a window, a
tray, a watching terminal) calls `status --json --surface <name>`, which records
it in `surfaces.json`; a surface counts as open for 3 minutes after that. The
supervisor sends the operating system's notification for a warning, once per
clock and deadline, only while no surface is open: macOS `osascript` (title and
body as arguments, never as script text), Linux `notify-send`, Windows none yet
(the warning stays in `status`).

### The supervisor (roadmap 3.3, 3.6)

A detached `agent-environment __supervise`, started by `up` and `start` when an
environment runs and no supervisor is alive. One per home: it takes
`supervisor.pid` with O_EXCL; a pid file whose process is gone is taken over,
one whose process lives wins and the newcomer exits. Every 60 s it runs `sweep`
(its first round with the rebuild below), then warns; it exits as soon as no
environment is `starting`, `ready` or `degraded`, and after 5 rounds in a row
whose sweep failed (an engine that stays down), removing its pid file. It is no
service: nothing starts it at login, and without a running environment it does
not run. After a restart of the machine or the engine (every part has
`restart: "no"`, so nothing comes back on its own), the next command, or the
supervisor's first round, enforces what ran out meanwhile.

### Opening rules (roadmap 3.7, OQ-7)

| Change | A person | An agent |
|---|---|---|
| a lifetime, retention, share or default (`settings`) of `never` | yes | refused |
| shortening a clock | yes | yes |
| a lifetime past `started + lifetime.maximum` (`up --for`, `lifetime --for`, `--extend`) | yes | refused |
| extending without a maximum | yes | once per run, by at most the default lifetime (manifest, else setting, else 8h) |

A refusal exits 2 with `needs: "person"` (and `maximum` when that was the
limit) in the JSON error.

## Switches, stacks and dev servers (roadmap 6.1–6.3, 6.5)

| Kind | States | Its `services` run in | Default |
|---|---|---|---|
| switch | `on`, `off` | `on` | `default`, else `off` |
| stack (`shared` or `own` given) | `off`, `shared`, `own` | `own` | `default`, else `off` |
| dev server (`dev_servers`) | `built`, `watch` | `watch` | decided from the tree, below |

Each state may say, per dependent service, which values it sees then
(`off: { api: { GPS_URL: "" } }`; a stack's `shared.values`). In `shared` the
stack's `containers` (the main stack's, already running) join the environment's
networks the way the database server does, and leave them when the state changes
or the environment is removed.

**A dev server's default (6.3).** A repository that runs from its main checkout
gets `built`. One that runs from a tree gets `watch` when `git diff --name-only
<base>` in the tree, plus its untracked files, names a file under `paths`; `base`
is the merge base of the tree's HEAD and the main checkout's HEAD. Without git
history it is `built`. Decided again at every start unless set by hand. Built
assets are the default from roadmap 0.4: they cost nothing and run on a read-only
tree; an own watcher costs about 0.8 GiB.

**What a selection leaves out.** The services of every switch not in the state its
services run in are left out of the overlay, with the `depends_on` entries naming
them, the gateway routes to them and the links from or to them.

**Refused selections (6.5)**, with every reason, before anything changes: a switch
naming a service the Compose files do not have; a switch engaged (`on`, `shared`,
`own`, `watch`) while one in its `requires` is not; a service that runs and
`depends_on` a left-out one while the switch's current state does not say what it
sees (`switches.<name>.<state>.<service>`); a selection that leaves the gateway no
route.

**Set by** `--switch <name>=<value>` on `up` and `plan` (kept from then on), and
`switch [<env>] <name> <value>`. On a running environment `switch` reads the model,
refuses an impossible selection, renders again, removes the parts now left out,
starts the ones now included, recreates only the parts whose rendered env file or
overlay definition changed (the gateway when its routes changed), and probes again.
On a stopped or parked one it only records the value. Open to every caller.

`state.switches` holds each state; `state.switchSources[name]` is `{source:
default|changes|hand, detail}`.

## Dependencies per tree (roadmap 6.4)

`dependencies.<service>` gives the service a volume of its own, `deps-<service>`,
at `path` (replacing any mount there), and the shared download cache of its manager,
the external volume `ae-cache-<manager>` at `/ae-cache/<manager>`, with the
manager's variable set (`npm_config_cache`, `npm_config_store_dir` for pnpm,
`YARN_CACHE_FOLDER`, `COMPOSER_CACHE_DIR`). Caches carry the label
`dev.event4u.environment.cache=<manager>` and no environment's id, so no removal of
an environment touches them; `caches --remove` removes them.

A bind mount whose real path (symlinks followed) lies in a main checkout's
`node_modules`, `vendor` or `.pnpm-store` is **refused** while that repository runs
from a tree: a tree's environment never gets the main checkout's installed
dependencies. `doctor` names a Compose bind of such a folder (`dependency-mount`)
for a service without `dependencies`.

## Data (roadmap 7.1–7.6)

**Template (7.1).** With `data.template`, the key is the sha256 over every file
under `inputs` (relative path and content, in a fixed order) in the repository's
folder of this environment. The template database is
`<server.template>_<first 10 hex of the key>`. When the server lacks it, an empty
one is made and filled by `docker compose run --rm --no-deps -T -e
<database_key>=<template> <service> <command…>` in the environment's own model; a
failed build drops it. One build per project at a time (`templates/<project>.lock`).
Built templates are recorded in `templates/<project>.json`; beyond the newest 3
they are dropped, and the project's last `remove --data` drops them all. Without
`data.template`, `server.template` is the template, made outside this product.

**Copy (7.2).** Postgres: `CREATE DATABASE … TEMPLATE …`. MySQL and MariaDB
(clients `mysql`/`mysqldump`, `mariadb`/`mariadb-dump`): by default server-side,
table by table (`SET FOREIGN_KEY_CHECKS=0; CREATE TABLE <db>.<t> LIKE
<template>.<t>; INSERT INTO <db>.<t> SELECT * FROM <template>.<t>` in one batch);
a template holding views, routines or triggers, or a table name outside
`[A-Za-z0-9_$]`, is copied by dump into restore instead, as is `copy: dump`.
`state.template` = `{database, key, copy: template|server-side|dump}`.

Roadmap 0.5 measured (MariaDB 11.8, one machine, one run each):

| Strategy | 353 MB / 200 tables | 13.5 MB / 287 tables |
|---|---|---|
| Build from seed | — | ≈ 6.4 s |
| Dump piped into restore | 10.9 s | 3.3 s |
| Server-side copy per table | 10.0 s | 1.8 s |
| Tablespace export, copy-on-write, import | ≈ 3 s | not timed |
| Whole data volume, copy-on-write | 0.9 s (4.3 GB) | — |

At today's size every simple strategy is under 4 s, so **the faster strategy
(7.2) is not built**. The seam is `DatabaseStrategy.create` in `src/data.ts`
(one per server engine, returning how it copied): a tablespace-import strategy
(copy-on-write files inside the shared server) fits there when the data grows by
an order of magnitude; a whole-volume copy fits only an own server per environment.

**Queues and mail (7.3).** A queue server must be one container per environment
(`queues.servers` ⊆ `data.caches`, refused otherwise); `queues.prefix` keys get
`ae_<project>_<slot>_` as well. Workers are a switch, off by default (roadmap 0.4:
the local worker set alone is 1.7 GiB). Mail goes to the environment's catcher, or
with `catcher: off` the parts see `mail.off`.

**Outbound (7.4).** Every key in `outbound.keys` is set to the catcher's `url`
(`catcher`) or to the empty value (`block`); a `catcher` key without
`outbound.catcher` is blocked, and `doctor` says so (`outbound-without-catcher`).

**Data class (7.5).** `state.dataClass` is `synthetic` or `real`,
`state.dataClassSource` says why: the manifest's `data.class`; else `synthetic`
without databases or with a template built from the seed; else `real` (a template
made by hand may be a copy of production, so real is the safe guess).

**Reset (7.6).** `reset [<env>]`, a person's act: under the environment's lock the
template is made current (built again when the inputs changed; the environment must
have its containers then), and every database is dropped and copied again.

## Labels

On every service, network and volume the overlay creates:

| Label | Value |
|---|---|
| `dev.event4u.environment.id` | `<project>.<tree>` |
| `dev.event4u.environment.project` / `.tree` / `.slot` | the key and slot |
| `dev.event4u.environment.lifetime-deadline` / `.retention-deadline` / `.share-deadline` | ISO, or `none` |
| `dev.event4u.environment.lifetime` / `.retention` / `.share` | the clock values |
| `dev.event4u.environment.manifest` | the manifest's path |

The labels decide what runs; the state file decides what is reserved. `doctor`
names a labelled resource without a state (`orphaned`). `sweep` (the command,
and the supervisor's first round) writes such a state again from the labels
(roadmap 3.4): the gateway's labels first (they are the newest), the slot
claimed again (refused when another environment holds it), the port from the
gateway's published port, the clocks with source `labels`, the databases from
the manifest; state `degraded` when a part runs, else `stopped` (`parked` with
no container). Its retention runs from the lifetime's deadline when that passed.
A running gateway that also publishes container port 81 was shared: the record
gets `bind` on that address and `share.until` (and the share clock's deadline)
from `share-deadline`, its data class `real` and `by` unknown. Without a
deadline label the same sweep takes it back to 127.0.0.1 (fail closed); a share
with no overlay to bind back from stops the gateway instead, state `degraded`,
until `up` starts it on loopback.
A resource without the id, project, tree and slot labels stays an orphan:
listed, never removed.

## What Agent Environment may touch

A developer keeps developing and running a project exactly as before. Agent
Environment starts copies of it **without a change to a tracked file of the
project, without a file in the tree that `git status` would show, and without a
request to the project's maintainers**. Everything an environment needs lives
outside the project.

| Allowed (the wrapper) | Not allowed |
|---|---|
| the overlay, outside the tree (in the home) | a change to a versioned file of a project |
| rendered values as `env_file` from the home | a new versioned file |
| files mounted into a container (`mounts`, a file delivery a bind mount holds) | overwriting or shadowing a project's Makefile |
| commands and arguments the wrapper calls (named actions) | a commit, PR or ticket to a project repository as a precondition |
| a volume per environment | a file in the tree that `git status` shows as new or changed |

**The `git status` floor.** The only things an environment may leave in a tree,
and only while it exists, are: a tree file for a host-side tool where `git
check-ignore` confirms git ignores it and no file was there that this environment
did not write; and the empty mount points the engine needs for a volume or a file
mounted below a bind-mounted tree, made by the environment before the engine would
make them (the engine creates them as root on Linux, measured on macOS and Linux,
untouched 1.1b), a file only where git ignores it, a folder anywhere (git shows no
empty folder). Each is recorded in the state before it is made; `remove` takes
each back only while it is unchanged (a hash for a file, empty for a mount point),
and names what it keeps.

**The shared Git directory is protected state.** Hooks, configuration, the index
and `info/exclude` of a tree's shared Git directory (and a linked worktree's own
index and configuration) are read before `up` and again after the containers
started. A change stops the run: the environment is stopped, the paths are named,
nothing is restored on its own.

**Proof.** The fingerprint (`src/fingerprint.ts`) records every path of a tree
with type, mode, content hash or link target, ignored and untracked files
included, plus the protected Git state. The acceptance test runs `up`, work and
`remove` on a disposable clone and finds no difference; during the run only the
recorded writes appear. Its blind spots are stated in the file's header
(timestamps, owners, extended attributes, reads, a write that restores the same
bytes, anything outside the tree and its Git directory).

**Non-binding hints.** Where a project could make an environment's life easier
(a line in its `.gitignore` for a host tool's file, a session setting read from the
environment), the hint is named in the refusal or the docs and never cited as a
precondition. A step that would need a project change is re-planned as a wrapper
answer or filed as such a hint.

## The overlay

`docker compose -f <files> --env-file env/compose.env --project-directory <main>
config --format json --no-interpolate` reads the project's model; no value of a
tree's `.env` reaches the home. Paths resolve as in the developer's checkout
(untouched 2.4): `compose.files` are named from the compose repository's main
checkout; each file belongs to the most specific repository that holds it, is
read from that repository's tree (when `compose.repository` is set) and its
relative paths resolve against that repository's main checkout — with files of
several repositories the model is read once per main checkout and each bind
source, build context, env file and secret or config file is taken from the read
of the last file that sets it. A path written with a variable (`${JS:-../x}:/w`,
`file: ${KEY_FILE}`) is taken from a second read with `env/compose.env`
interpolated (its values outrank a variable of the calling process); nothing
else of that read is kept. The overlay is that whole model, changed:
`name` set to the Compose project; `container_name`, `ports`, `external_links`
and `deploy.restart_policy` removed; `restart: "no"`; each external network
becomes a network of the environment (no `external`, no `name`), and every
service keeps its place and its aliases on it, so names that resolved before
still resolve and nothing outside the environment is on it; an external network
only one service of the environment joins (its peers lived outside the stack) is
named in `plan` under `networks`; bind sources, build contexts, env files and the
files of secrets and configs under a repository's main checkout move to the tree
of the most specific repository that holds them (two repositories with the same
root are refused), so `../javascript` reaches the sibling repository's tree when
the manifest lists it and is mounted as given when it does not; a path in a
tree stands for the same place in its repository's main checkout, so a nested
repository's place in the outer tree reaches the nested repository's tree; a
bind source or build context in a repository's `.worktrees/` folder but in no
tree is refused with the service and the path; the wiring is then
compared with the project's model, and a pair of services that no longer reach
each other, or a service on a network outside the environment, stops `up`
before anything is created; the `name` of every network
and volume removed so Compose names them by the project; labels added;
`data.databases[].replaces` services and the `depends_on` entries naming them
removed; a rendered env file added as `env_file` and its keys removed from the
service's own `environment:`; the gateway `ae-gateway` added, publishing
`127.0.0.1:<port>:80`. `network_mode: host` is refused. `mounts` and the file
deliveries a bind mount holds are added as read-only binds from the home; every
service not in `host_keys` loses `build.secrets`, `build.ssh`, binds of a `.ssh`
folder or the SSH agent's socket, and `SSH_AUTH_SOCK`. Started with `docker
compose -p <project> -f compose.overlay.json --env-file env/compose.env
--project-directory <dir>` after `config` read the overlay back and found no
published port but the gateway's, no fixed name and a label on every service,
network and volume.

A Compose override file passed after the project's files could add to the model
but never take a published port, a fixed name or an external network away, so the
overlay is a whole model, not a patch.

**Data.** With `data.server`, the shared server container joins every network of
the environment (`docker network connect`), so services reach it by its container
name and no service of one environment is visible to another. Per database the
strategy of its engine checks for it and makes it: postgres `CREATE DATABASE …
TEMPLATE …`, mysql `CREATE DATABASE` then `mysqldump <template> | mysql <db>`
inside the server container. Names are checked against `^[a-z][a-z0-9_]{0,62}$`
before they reach a command.

## Operations

`up` and `start` create an operation before any engine call:

```json
{ "schema": 1, "id": "op-20261212090000-a1b2c3", "kind": "up", "env": "shop.main",
  "state": "running", "pid": 12345, "started": "…", "ended": null, "error": null }
```

`state` is `running`, `done` or `failed`; a running one whose pid is gone is
failed by the next reader, unless the worker it names lives. `ops/<op>.worker` is
created once (O_EXCL): the detached worker behind `up --detach` creates it with its
own pid before it takes the operation up, and a reader that finds the recorded
pid gone creates it with `settled` before it ends the operation failed. Whoever
creates it first decides, so a worker never runs an operation a reader already
ended (it refuses), and an operation whose `--detach` parent was cut off before
it recorded the worker's pid is not ended while that worker lives. The parent
writes `ops/<op>.launch` (the time) before it starts the worker and deletes it once
it recorded the worker's pid; while it is there and younger than 30 seconds, and
no worker named itself yet, a reader leaves the operation running, so a worker
still starting is not refused. A marker is put in place whole (written beside it,
then hard-linked to its name; a file system without hard links creates it
exclusively and writes it, and an empty one younger than 5 seconds counts as being
written and decides nothing). Every marker is read without following a link; one
that is no plain file, or holds neither a pid nor `settled`, reads as `settled`. Events, one JSON line each in `<op>.events.jsonl`:
`{op, at, step, status: start|done|failed|info, detail}`. Steps in order:
`render`, `model`, `create`, `data` (only with databases), `start`, `probe`; a start
that continues one cut off begins with `resume` (`info`, below).

A second `up` or `start` while one runs for the same environment joins it: the
same operation id, `joined: true`, and its events as they come. A stop or remove
while one runs is refused (exit 3).

### A start cut off (road-to-two-environments-side-by-side 1.2)

Setup, start, check and repair are four acts; a normal `up` never repeats the whole
setup. The record says how far a start got: `progress{op, done[], at, from?}` names
the acts the running start finished (`reserve`, then each step as it ends), written
as each one ends and removed when the start ends (ready, degraded or failed). A
record whose operation no longer runs and still carries `progress` is a start cut
off there. The next `up` or `start` continues from it: the same slot, port, trees,
files and databases (the slot table reserves nothing twice), `progress.from` names
the start it continues, and its first event is `resume` (`info`): `operation <op>
was cut off after <acts> (<time>); this start continues from the record …`. Every
step checks what is there before it acts: Compose creates only what is missing, a
database that exists is not copied again, a template recorded as built is not
built again.

Data initialisation is never run blindly a second time. `copying[{database, from,
op, at}]` is written before a database copy begins and removed once it returned,
so a copy cut off leaves it. The next start checks such a database against what it
was copied from before it trusts it (`DatabaseStrategy.whole`): Postgres's
`CREATE DATABASE … TEMPLATE` exists whole or not at all; for MySQL and MariaDB the
base tables, the count of views, routines and triggers, every table's row count and
its `CHECKSUM TABLE` (the rows' contents) must equal the template's. Definitions are
not compared: every table, view, routine and trigger a copy makes is one `CREATE`
statement, so a cut-off copy leaves an object missing (which the names and counts
catch), never one half defined. Whole: kept, and the data step says `checked: the copy
into <db> cut off by operation <op> is whole (<n> table(s), <m> row(s)); kept`. Not
whole: dropped and copied again, and the step says why (`made again: the copy from
<template> cut off by operation <op> at <time> is not whole (<what differs>)`). A
template the server holds with no record of a finished build in
`templates/<project>.json` was cut off as well: it is dropped and built again, and
the step says so (`an earlier build of <template> did not finish (no record of it)`).
A copy is never made again without one of these reasons; `reset` stays the only
deliberate re-seed.

Compose makes a network again when its labels changed, and the lifetime's deadline
among them changes on every start; a container joined from outside that is still on it
(left joined by a stop or by a start cut off) keeps it in use and fails the start. So
before Compose creates, the containers joined from outside (the database server the
manifest names, every server the record's databases name, the main-stack joins) leave
each of the environment's own networks (its id label) whose labels differ from the
overlay's, and join again after it (the data step, the joins); a network Compose keeps
keeps its endpoints, and a network of that name another stack owns is never touched. A
create or a join that fails lets exactly the endpoints that left join again and names
any that could not; what Compose itself stopped or removed on the way is not restored. A join is written to `joined`
before it is made, so a start cut off between the two still names it. Proven on the real
engine with the start's process killed during `create`, during a MariaDB copy (empty,
and with the table and one of two rows put in at the hold point) and right after it,
and with a plain `stop` → `start` (two-environments 1.4).

### A command left running (road-to-two-environments-side-by-side 1.5)

Killing the process that runs a start does not end the docker command it began: the
`docker` child runs on, reparented, and a `docker exec` client that dies too leaves its
process in the container running. The operation record cannot see this (it is settled
as failed once its own process is gone), and the environment lock is a pid file a next
taker clears for a dead holder. So the commands are recorded on their own:

- Every docker command an `agent-environment` run makes (CLI, `--json`, MCP and the
  windows all go through the same entry) is recorded under the home as
  `commands/<pid>-<random>.json` — `owner` (this process), `pid` (the command's, written
  the moment it is spawned), `at` (wall clock), `until` (the end of the time the command
  was given, its timeout) and `args` (through the secret guard; withheld arguments name
  every resource). The record is written before the spawn, so a process killed between
  the two still leaves it, and removed when the command returns. A command on the
  terminal (a shell, an action a person follows) is recorded the same way and given 30
  minutes, the longest time a start gives a command. A record that cannot be read was not
  written by a run (records are put in place whole): it is removed once it is a minute old.
- A record whose owner is gone and whose `pid` is still the process recorded is a command
  left running. "Still the process": alive, and on macOS and Linux begun no later than
  `at` (`ps -o etime`), so a pid the system gave to a later process does not count; on
  Windows a live pid counts. A record whose command ended is deleted by the next reader.
  One whose pid was never written (its process killed between the record and the spawn)
  is, on macOS and Linux, the live process running exactly its arguments (`ps -axww -o
  args`), or nothing and deleted at once; on Windows it counts until its `until`.
- A command left running belongs to the environment whose Compose project it names
  (`compose -p <project>`) or one of whose databases its arguments name as a whole word
  (a copy's SQL, a build's `-e <KEY>=<database>`).

A start (`up`, `start`, the worker of `up --detach`) waits for those of its environment
before it acts, with one `wait` event (`info`) per command: `waiting for a docker command
left running by process <owner>, which is gone (process <pid>: docker …); it was given
until <time>, and nothing runs beside it`. The template build waits the same way, under
the project's template lock, for a command naming the template's database (another
environment of the project may have begun it). Before a copy that a cut-off start marked
in `copying` is checked, dropped or made again, the start reads the server container's
processes (`/proc/*/cmdline`, by the container's own shell, with a script that holds no
name) and waits for every one whose command line names that database: `waiting for a
database client in <server> that still works on <db> (process <n> in the container: …)`;
it was given until the mark's time plus the copy's timeout (10 minutes). A server whose
processes cannot be read (no shell or no `/proc` in it) is said in the data step — `the
processes in <server> could not be read (no shell or no /proc there); a client a cut-off
copy left working on <db> there would not be seen` — and the start goes on: refusing there
would keep the environment from starting and from being removed for good.

Past the time it was given, the start refuses with the reason instead of waiting longer,
and nothing beside the command runs: the result is `failed` with `reason` `wait: <env> is
not started: <the command> still runs past the time it was given (<time>); no second
command runs beside it. Let it finish, or end it (kill <pid>), then start again` (`data:`
and `docker exec <server> kill <n>` for a client in the container). A start refused
before it acted puts the cut-off start's `progress` back, so the next start says what it
continues; `copying` stays, so the copy is still checked. `stop`, `remove`, `switch`,
`repair`, `share`, `lifetime` and `reset` refuse at once (exit 3): `<env>: <the command>
still runs; no second command runs beside it. Let it finish, or end it (kill <pid>);
agent-environment up <env> waits for it` — also for a client in the server container on
one of the environment's databases (`… end it (docker exec <server> kill <n>) …`).
`remove --data` drops a database a cut-off start had only begun to copy (named in
`copying`, not yet in `databases`) along with the others. Ending a share is not held back (it ends on
time, a safety floor), nor are the sweep's record-only writes.

Why records and not the engine's own view: Compose keeps no server-side marker of a
running `compose` command, and the processes are this machine's. Why a wait bounded by
the command's own timeout: the killed process would have given up then; a command still
running past it has no parent left to end it, and the person decides. Proven on the
FakeEngine, where the cut is exact (`tests/left-running.test.ts`), and on the real
engine with the start's process killed while its MariaDB copy waits on a table lock the
test holds (the `docker exec` alive, and killed too), and while its template build's
seed waits on a user lock the test holds (`tests/cut-real-engine.test.ts`); in each the
reopen waits, nothing else runs against the database or the Compose project, and once
the test releases the lock the reopen goes on (a copy the command finished is checked and
kept); with the reopen's clock two hours on, it refuses with the reason while the copy is
held and runs nothing.

### A seed whose client died (road-to-two-environments-side-by-side 1.6)

A group kill (a terminal's interrupt) or a broken pipe ends the `docker compose run` client
of a template build together with the start's process. The one-off container the client
began keeps running: the engine owns it, not the client, and no signal of the client's death
reaches it. Its command record is gone (the client's pid is no process), and the seed
connects to the server over the network, so no client works in the server container: neither
check above sees it, and the next build would drop the template under it.

So the engine is asked, not the records. A running one-off container is one `docker ps`
lists with Compose's label `com.docker.compose.oneoff=True` (then `docker inspect` for its
name, labels, `Config.Env` and `State.StartedAt`); one that ends between the two calls no
longer runs (docker answers `No such object: <id>` for it), while an answer that is not the
list, one that leaves a listed container out for any other reason, a non-zero exit docker did
not explain that way, or a running container's answer without its name, Compose's labels or its
env, refuses with the reason. It is given 30 minutes from `State.StartedAt` (the time a build is given, and the
longest a start gives a command), then refused on as above.

- The template build, under the project's template lock, waits for a running one-off
  container of the build service (`com.docker.compose.service=<build.service>`) that was given
  `<database_key>=<template>`, in any Compose project (another environment of the project may
  have begun the build), in the same wait as the commands left running: `waiting for the seed
  container <name> of a template build that still runs on <template> (service <service>, begun
  <time>); it was given until <time>, and nothing runs beside it`. `reset` refuses on it at
  once (exit 3).
- A start waits, before it acts at all (in the same `wait` as the commands left running), for
  every running one-off container in its own Compose project: a seed of its own build named as
  above, any other as `the one-off container <name> of service <service> that still runs in
  <project> (begun <time>)`. Its `create` makes the project's network again (the deadline
  label), which a container still on it refuses (`has active endpoints`). `stop`, `remove`,
  `switch`, `repair`, `share`, `lifetime` and `reset` refuse on one at once (exit 3), with
  `Let it finish, or end it (docker rm -f <name>)`. Named actions and ending a share are not
  held back by it.
- Past its time the start refuses with the reason (`wait:` or `data:`, as above, with
  `docker rm -f <name>`). A listing that fails is not taken as "none": the build refuses with
  the reason; before a start or an act, an engine that does not answer lists nothing there (the
  act meets it in its own calls), any other failure refuses.

Why the engine and not a record or the lock: the record goes with its client, the template
lock is a pid file a next taker clears for a dead holder, and a SIGKILL of the parent never
reaches a container; Compose's own labels mark the container for as long as it runs, whoever
began it. The client's death is not checked: a live client (a build left running, 1.5) shows
both its record and its container, and both are waited for, since ending one need not end the
other. `remove --data` dropping the last environment's templates does not wait: the template
store goes with them, so no build trusts what such a seed leaves, and a later build waits for
the seed before it makes the template again. Proven on the FakeEngine, where a build cut off
before it answers leaves its seed container running (`tests/left-running.test.ts`: another
tree's start waits for it and builds once it ended; a reopen past its time refuses before it
acts and stop and remove refuse; reset refuses), and on the real engine with the start's
process and its `docker compose run` client killed while the seed waits on a user lock the test
holds (`tests/cut-real-engine.test.ts`): the seed container runs on, a reopen two hours on
refuses with the reason and runs nothing, a reopen waits, and once the test releases the lock it
builds the template again and starts.

### Repair one part

`repair [<env>] <service>` works on a `ready` or `degraded` environment (refused
with exit 2 otherwise: a `failed` one is continued by `up`, a stopped one by
`start`). Under the environment's lock it recreates the one part from the overlay
the start wrote (`docker compose … up -d --no-deps --force-recreate <service>`):
the other parts, the databases and the volumes stay, nothing is rendered or seeded
again. A part the overlay does not run is refused with the list of its parts. Then
the links, the gateway and the project's checks are read again as a start reads
them, and the record's `state`, `reachable`, `verified` and `links` follow. Exit 0
once the part was recreated, whatever state it left (as `switch`); `--json`:
`{id, service, recreated[], state, reason, links[]}`. Repair adds nothing to remove:
the container it recreates is the one `remove` already takes.

## `--json` shapes

| Command | Answer |
|---|---|
| `up`, `start` | JSON lines: `{event: "accepted", op, env, kind, joined, url, capacity}` (§ Capacity before a start), then `{event: "progress", op, at, step, status, detail}` per event, then `{event: "result", op, env, state, reason, url, links, lifetime, retention, share, sources, reachable, verified, opState}`. `--detach`: the first line only. |
| `plan` | `{plan: {id, project, tree, manifest, slot, slotReserved, port, url, composeProject, parts[{repository, dir, source, role, missing?}], sources[{repository, path, origin, head, dirty, role}], services[], routes[], databases[{name, database, template, server}], clocks, maximum, links[], switches[{name, kind, value, values[], source, detail}], leftOut[], dependencies[{service, manager, path, cache}], dataClass, dataClassSource, weight: {memoryMiB}, template: {inputs[], build} \| null, effects: {queuePrefixKeys, mail, outbound[{key, to}]}}}` |
| `switch` | `{id, switch, value, was, applied, restarted[], started[], stopped[], state}` |
| `reset` | `{id, databases[{database, from, copy}], template: {database, built}}` |
| `caches` | `{caches[{volume, manager}], removed[]}` |
| `status` | `{environments: [record…], warnings[], capabilities[]}` (`capabilities`: the protocols this product honours that Agent Nexus checks, today `["removal-claim"]`, § Trees Agent Nexus removes; every record carries `weight`; `<env> --services` also `switchValues`); with `<env>`: `{environment: record, warnings[]}`; `--tree <name>` (and `--project <id>`) lists only that tree's environments (the Nexus reader, `road-to-environments-started-from-nexus`); an id together with them is a usage error |
| `lifetime` | `{id, state, clocks, maximum, defaultLifetime, changed[], relabelled, warnings[]}` |
| `settings` | `{settings: [{key, value, source: setting\|built-in, describe}]}`; `get`, `set`, `unset`: `{setting: {…}}` |
| `url` | `{env, url, state, shared, shareUrl}` |
| `logs` | `{env, service, logs}` |
| `actions` | `{env, state, url, shareUrl, actions[{name, service, command[], mode, description, builtIn, interactive}]}`; `state` is `absent` and `url` `null` before the first `up` |
| `run` | `{env, action, service, command[], mode, exit, output: {foreign, source, text, truncated}}`; the process exits with `exit`, the action's own code; a refusal is `{error}` as always |
| `stop` | `{id, state, retentionDeadline}` |
| `remove` | `{id, data, removed: {containers[], networks[], volumes[], databases[], files[], slot}, kept: {volumes, databases[], files[], slot}}` |
| `init` | `{file, written, project, read[], undecided[]}` (+ `text` with `--print`; + `appended: true` when the environment section was added to an environment repository's file, `project` then its `name`) |
| `project` | `{repository, file, name, environment, main, here, members[{name, path, dir, remote, branch, role, optional, main, state}], modules[{member, path, dir, agents}]}`; `environment`: the file has an environment section; `here`: the member the starting folder lies in, else `null` |
| `project init` | `{name, target, written, yaml, members[{name, path, remote, branch}], undecided[{key, reason}], read[]}`; `yaml` holds `schema`, `name` and the project section only; a remote the reader would refuse (a credential, a helper) is left out and named in `undecided`, never echoed |
| `project init --update` | as `project init`, plus `update: true`, `version` and `changes[]`: `{change: "add", member, path}` or `{change: "differs", member, path, key: "remote"\|"branch", file, disk}`; `members` and `undecided` hold the added members only; `yaml` is the whole updated file; `written` is false when nothing is added |
| `setup` | `{repository, file, name, members[{name, path, dir, result: cloned\|fetched\|skipped\|failed, reason}], record, ok, unignored[]}`; exit 1 when a member failed |
| `setup --undo` | `{repository, name, removed[{name, dir}], kept[{name, dir, reason}], record, note}`; `record` is `null` once nothing is left in it |
| `doctor` | `{ok, manifest, collisions: on\|off, findings[{check, file, line, detail}], shareReadiness[], undecided[], shares[], firewall, notOwned[{kind, name}] \| null, engine}` |
| `doctor --collisions` | `{ok, manifest, collisions: on\|off, findings[], engine}`: only the alias check, read from the engine's networks and containers (no Compose file, no share probe, no firewall, and no due sweep: it changes nothing); an engine call that fails sets `engine` and `ok: false`, never a clean result; `off` when the manifest says `doctor: { collisions: false }`, then `findings` is empty. An `alias-collision` finding also carries `alias`, `network`, `projects[]` (Compose project names, `container <name>` for a container outside every Compose project), `services[]` and `environments[]` (the ids among the holders) |
| `sweep` | `{actions[{env, action: stopped\|removed\|unshared\|degraded\|failed-op\|released\|error, detail}], opsDropped, orphans[], rebuilt[]}` |
| `share`, `unshare` | § Sharing |
| `home` | `{home, exists, stores[{name, path, secrets, delete_path}]}` |
| `profile list`, `set`, `unset` | § Profiles |
| `whoami` | `{caller: person\|agent, reason}` |
| `--version` | `{version}`; `help`: `{help}` |
| any error | `{error: {exit, message, …}}` |

Compose files are read with YAML merge keys (`<<: *anchor`; an explicit key
wins). A Compose default or error word (`${NAME:-word}`) may be a value, so no
output of `init` or `doctor` carries one: it is shown as `${NAME:-…}`.
`published-port` counts only a fixed host port (a bare container port, or an
empty host side, publishes nothing fixed).

`doctor` checks: `fixed-container-name`, `published-port`, `external-network`,
`external-volume`, `absolute-host-path`, `privileged` (also `network_mode: host`,
`pid: host`), `variable-without-source`, `dependency-mount`,
`outbound-without-catcher`, `orphaned`, `unreadable`, `alias-collision`, `foreign-writer`, and for a running share
`share-address`, `share-open`, `share-unreachable`. Shared caches are neither
orphaned nor in `notOwned`. `undecided[]` (same shape,
not counted in `ok`) names what the manifest leaves open (roadmap 9.2):
`no-links` (ready proves only the gateway), `data-class` (none declared, so it
is derived, and real unless built from the seed), `debug-keys` (a `*DEBUG` key the manifest does not
list), `env-file-in-tree` (a service requires a `.env` a fresh tree lacks),
`builds-image` (a build without an image tag). `notOwned`
lists containers, volumes and networks without the label (sweep never touches
them); `null` with `engine` set when the engine did not answer.

## Named actions (road-to-environments-that-leave-the-project-untouched 3.1)

`run [<env>] <action> [<service>]` runs a named action in the environment's
containers: `docker compose -p <compose project> -f <overlay> --env-file <home>
--project-directory <tree> exec -T <service> <command>` (`mode: run`: `run --rm
--no-deps -T`, a new one-off container). Agent Environment writes nothing into a
tree for it: the command is the manifest's, the overlay and the env file are the
home's. What the command itself writes runs through the environment's bind
mounts like any process of the project in its containers; `--probe-writes`
(below) lists those writes before anyone relies on them. An
environment id is `<project>.<tree>`; an action name has no dot, so the first word
tells them apart.

- **Declared** under `actions:` (§ The manifest): a service and a command. Only
  those run; an unknown name is refused with the list. A declared action runs
  where the manifest says and takes no service.
- **Built in:** `logs [<service>] [--tail <n>]` (`compose logs`, as `logs`) and
  `shell [<service>]` (`compose exec <service> sh` on this terminal; default service:
  `actions.shell.service`, else the first gateway route's). Declaring either
  replaces it.
- **Running state:** every action but `logs` needs a running environment
  (`starting`, `ready`, `degraded`); otherwise exit 2 with `start <env>`.
- **Exit code:** the action's own, so `run test && …` works; `--json` carries it
  as `exit`, beside the output as a foreign field (masked, newest 4,000
  characters). A person at a terminal follows the output as it runs; elsewhere it
  is captured, at most one hour.
- **shell** needs a terminal: refused with `--json`, without one, over MCP and with
  `--machine` (the forward carries output, not a terminal).
- `actions [<env>]` reads the declared and built-in actions and the addresses,
  with or without a running environment; `--read-only` like `url`.

**Way out:** an action is a manifest field; removing the key removes it.

**What a setup writes (untouched 1.5).** `run [<env>] <action> --probe-writes`
runs a declared action once in a new one-off container (`run --rm --no-deps -T`)
whose bind mounts of the trees point at disposable copies in
`<home>/environments/<id>/probe/`, and compares each copy before and after with
the fingerprint. The developer's tree is never mounted, read-only or otherwise, so
every write is listed, not only the first one a read-only mount would stop (this
replaces the read-only mount the roadmap first named; the safety is the same, the
list is complete). Per path (the topmost new folder, not its content): `change`
(added, changed, removed), whether git ignores it, and the answer: `volume`
(installed dependencies, or an ignored folder the setup fills: a volume per
environment), `mounted-file` (an ignored file: render and mount it), or `limit`
(outside ignored paths: a named limit until the gate-copy decision on a runtime
copy). Setup runs inside the container: a linked worktree's `.git` names a host
folder that does not resolve there, so a step that calls git fails; the output is
read for it (`gitStep`), and it is listed, never fixed by mounting the shared Git
directory. The copies are removed when the run ends (a leftover goes with
`remove`). `--json`: `{ env, action, service, exit, probe: { service, writes:
[ { repository, path, change, ignored, answer, why } ], gitStep }, output }`.

## Who may open

A clock or default of `never`, a lifetime past the manifest's maximum, an
agent's extension beyond § Opening rules, `remove --data`, `reset`, `share`
(every data class) and lengthening a running share need a person. The rule is
Agent Nexus's (D11): none of `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`,
`CODEX_THREAD_ID`, `CODEX_SANDBOX`, `AGENT_SWITCH_HOST_PANE`,
`AGENT_SWITCH_PARENT_SESSION`, `ANTIGRAVITY_AGENT`, `GEMINI_CLI` is set, and no
agent program (`claude`, `codex`, or either one's npm package) is among the
process's parents in the process table (`ps -ax -o pid=,ppid=,args=`). A table
that cannot be read (Windows, no `ps`) counts as an agent. A terminal is not
required: a window the person started is a person. The confirmation of a `real`
share is typed at a terminal, or given in a window as a one-time proof (§ Sharing,
roadmap 8.7); `--from-window` runs this check first and is refused below an agent,
and with an unreadable process table (so on Windows today), before any proof is
read. No flag claims to be a person, and no flag replaces the proof.
`agent-environment whoami --json` answers `{caller: person|agent, reason}`
without a sweep and without writing anything. Stopping, `unshare`, and `remove` without
`--data`, are open to every caller. `sweep` removing after the retention is not a caller's act:
the retention was set when the environment started.

## `sweep`

Runs before every command (except `help`, the detached worker, the supervisor
and `mcp serve`, and a command given `--read-only`) when a deadline passed or an
operation is open, and as `agent-environment sweep`, which also rebuilds lost
state files (§ Labels) and asks the engine what runs. The engine decides: a
`ready` or `degraded` record whose containers are none running (the engine or
the machine restarted before the lifetime ran out; every part has `restart:
"no"`) is stopped as by `stop` (the retention starts, a share ends); one whose
gateway or a part is down becomes `degraded`, naming them (action `degraded`).
`status` does the same for what it reads, with one container listing, and not
with `--read-only`; an engine that does not answer leaves the state as it is. Idempotent; an
engine error on one environment is reported and the others go on. Each stop,
removal, unshare, failed-operation or degraded mark decides again on the record read under
the environment's lock: one another process changed in between (a clock
extended, a start) is left alone, with no action reported. A slot row whose
environment has no record (a start cut off between reserving its slot and
writing its first record, or a rollback cut off between removing a new record
and releasing its slot) is released (action `released`) under that
environment's lock, taken without waiting (a held lock is a start between the
two and is left alone), and only while the engine lists nothing labelled for it
(a record lost while its containers run keeps the port its slot gives; an engine
that does not answer releases nothing). Finished operation records older than 7
days are dropped.

## Capacity before a start

Before `up` or `start` of an environment that does not run, `up` of a running one whose
new selection is heavier, and a `switch` that adds load to a running one (a dev server
to `watch`, a stack to `own`, a part to `on`), two readings:

- **The machine verdict**, read only at the place `PL:docs/contracts/machine-capacity.md`
  § Readers outside Nexus names: `$AGENT_SWITCH_HOME/capacity/verdict.json`, else
  `<home>/.agent-switch/capacity/verdict.json` (the run's `HOME`). A record counts
  only when it is whole and its `sampledAt` is at most 10 s old; absent,
  unreadable, partial or stale is `unknown`. It holds only when `verdict` is
  `hold` and the writer holds starts (`hold: true`; `false` is a shadow readout).
  Nothing else of Nexus is read, nothing is written, and Nexus is never started.
- **The engine's own reading**, because its memory limit binds before the
  machine's (finding S8): `docker info` `MemTotal` and `docker stats --no-stream`
  of the running containers carrying this product's label. One more environment
  is expected to weigh the mean of the running ones; it holds when the running
  ones plus that would leave less than 10 % of the engine's memory free. Nothing
  running, or a reading that fails, does not hold.

Either holding holds; **unknown never holds**. An agent's start (§ Who may open)
is refused with exit 3, `needs: "capacity"` and both readings in
`error.capacity`, before anything is reserved. A person's start never waits: it
starts, the `accepted` line carries `capacity: {verdict, wouldHold[], machine,
engine}`, and stderr says what would have held it.
A switch held this way says "is not switched"; a person's switch warns on stderr and
its `--json` carries the same `capacity` object (`null` when no check ran).

**Counting everything, in shadow** (road-to-an-environment-that-says-what-it-runs
3.1–3.5, decision S3). Beside today's verdict, every check computes a second one that
agents do **not** obey yet: `capacity.shadow: {old, new, binding: false, reasons[],
engine}`, and `capacity.engine.counted` holds its numbers. It counts every running
container of the engine (`usedBytes`), this product's share apart (`ownBytes`), against
the smallest of the engine's memory, the host's and a container limit (`limitBytes`,
`limits: {engine, host, cgroup}`): `availableBytes = limit × 0.90 − usedBytes −
pendingBytes`, where `pendingBytes` are this home's environments in `starting` whose
containers do not run yet. It holds when what the start adds (`estimateBytes`: the
selection's measured weights, the flat baseline for a part not measured) is more. A
missing, duplicate or unreadable stats line, or a container list that changed while it
was measured (read once more first), is `unknown` with the reason, never a lower number.
An engine reporting 0 B for every running container (a nested engine) is read at the
outer container's cgroup `memory.current`; when that cannot be read, `unknown`. A
person's text output names both verdicts. Every check appends both, side by side, to
`<home>/capacity-shadow.jsonl` (one JSON line: numbers, verdicts and reasons; past 1 MiB
it keeps its newest 1000 lines); removing the home removes it.

## Trees Agent Nexus removes (road-to-a-tree-of-its-own-and-one-step-to-ship 4.7)

Agent Nexus keeps a linked tree an environment's record names (its 4.6 rule reads
`status --json --read-only`). A start that begins between that read and the removal
would lose its folder, so both sides write before they read:

- **Agent Nexus** creates its own claim file in the tree's git admin folder,
  `<main>/.git/worktrees/<id>/agent-nexus-removal.<token>.json`
  (`{schema: 1, by: "agent-nexus", pid, host, at, token, tree}`), then reads
  `status`, then removes. One file per removal, never replaced or renamed: a removal
  that finds another removal's claim that still holds drops its own and is refused;
  stale ones it deletes. Nexus begins the removal (agent-config's `apply` or its own)
  only while its file is still there and at most 5 minutes old, and agent-config's
  `apply`, which picks the tree by branch, only while that branch is still checked
  out in the claimed tree. `git worktree remove` and Nexus's own removal delete the
  admin folder with the tree, so a claim never outlives it; on every refusal Nexus
  deletes its own file. When agent-config does not answer in time its git may still
  be removing the tree (also when it ended by a signal): the claim stays until it
  goes stale and Nexus's own removal is not tried. A file there, unlike one in the tree, does not make git refuse the
  removal. Without `--yes` nothing is claimed. A claim Nexus cannot write keeps the
  tree while Agent Environment is installed; one written whose neighbours cannot be
  listed is deleted again. While the removal runs Nexus renews its claim every
  minute, setting `at` to now in the file itself (opened without creating it and
  without following a link, and only while it still carries this removal's
  `token`), so a removal longer than the claim's window keeps it; the renewal stops
  when `removeTree` returns, also when the claim is kept for a slow agent-config.
  Nexus's steps run in the admin folder held as the working directory.
- **Nexus trusts the protocol only when `status --json` names it:** its list form
  carries `capabilities`, and without `"removal-claim"` there (an Agent Environment
  older than this section) Nexus keeps every tree, as when Agent Environment is
  installed but does not answer, and names the update.
- **`up` and `start`** find the admin folder of every linked tree each folder lies in
  first (from each `.git` file on the way up, not only the nearest: a checkout of its
  own inside a tree goes with that tree; a main checkout has none, whatever the
  folder's `source`): a folder that is gone, a linked tree a main checkout still
  registers whose `.git` file is gone, or a `.git` file that cannot be read refuses.
  Then they write the record (`starting`) under the environment's lock, then read
  the admin folder held as the working directory, reached folder by folder from the
  real path of the folder holding the git directory with no link on the way (a git
  directory or its `worktrees` swapped for a link refuses), with its `gitdir` (git's
  back-pointer) naming this tree's `.git` (one naming another refuses), then every
  claim file there, then whether the admin folder and the tree's `.git` file are still
  there (git and Nexus delete the tree before its entry, and the entry's files one by
  one). A claim that holds, an admin folder gone
  meanwhile, or one that cannot be looked at refuses the start with exit 3 and the
  reason. The record is taken back first (a new one removed and its slot released, an
  existing one written back as it was read, only `updated` changed), then the
  operation ends failed. Nothing is started. A start that moves an existing
  environment to other folders names the folders it leaves in `holding` until it ends
  ready or degraded, or the environment is stopped or parked; a failed start keeps
  it, because containers of the earlier start may still use those folders. Nexus
  counts `holding` as the record's folders; a retry keeps what the start before it
  held. A running operation whose process is gone ends failed when `sweep` looks,
  also one no record points at, and a `starting` record whose operation ended failed
  ends failed too.
- **Stale rule.** A claim holds for 10 minutes after its `at` (the file's time when
  it cannot be read), and no longer. No process id frees it earlier: the removal may
  run in a child process (agent-config's git) that outlives Nexus. A claim that
  cannot be read holds while it is young; one that cannot be looked at at all holds.

Whichever side comes second sees the first: Nexus keeps the tree with 4.6's reason,
or the start is refused. The claim is the one file of Agent Nexus this product reads;
it lies in the repository's git directory, not in a store of Nexus. Stated limit
(open as tree 4.8 (1)): agent-config's `apply` takes a branch, so a branch moved to
another tree between Nexus's check and agent-config's own inventory is not seen.

## Exit codes

0 ok · 1 failed, not ready, not found, doctor findings · 2 usage or refused ·
3 busy (a lock held by another live process, an operation running, an agent's
start held on capacity, or a start in a tree Agent Nexus is removing) · 4 refused
by the secret guard · 5 the container engine does not answer.

## Sharing — threat model (roadmap Phase 8)

Written before the code, and the code is built against it. Sharing turns the
one port of an environment from this machine's loopback into an address other
devices of a network can reach (roadmap X11, D14, OQ-3).

**Assets.** The product copy and what it shows (A1), above all an environment
whose data class is `real`, customer data from a dump (S10, A2); the access
credential of a share (A3); the environment's database and cache, which hold
the same data (A4); the person's machine and its other ports (A5).

**Abuse cases and controls.**

| # | Abuse case | Control | Negative test |
|---|---|---|---|
| T1 | An agent session (or a script it starts) shares an environment, or shares `real` data | `share` requires a person for every data class (no agent marker, no agent among the parents; § Who may open); no flag claims to be a person | agent share → exit 2, nothing bound; share under an agent program, or with an unreadable process table → exit 2 |
| T2 | `real` data goes out over plain HTTP without anyone deciding it | a `real` share needs a person's confirmation that names the data class, the plain-HTTP limit and the deadline: the id typed on the terminal, or a window's dialog on the facts of `share --preview` with a one-time proof per act (8.7, T10–T22); no flag replaces either; a class derived from a template made by hand, or no recorded class, counts as `real` | real share without the typed id → exit 2, still on loopback; `--from-window` without a valid proof → exit 2, still on loopback |
| T3 | A share outlives its deadline (forgotten, the person left) | a share clock always runs (`never` refused), defaults 2h, 30m for `real`, never past the lifetime; `sweep` (before every command, and the supervisor) rebinds to loopback and deletes the credential; a stop ends the share | share past its deadline → after the next command, bound to 127.0.0.1, credential file gone |
| T4 | Anyone on the network opens the share (no protection), or guesses the credential | HTTP basic auth on the network-facing listener; a credential of 144 random bits per share, rotated on every share, shown once, never stored in plain text (only a salted hash in the declared secret store, `env/share.htpasswd`); after the rebind the product requests the share address and rolls the share back if it answers without asking | unauthenticated request → 401 (fake: the gateway config; real engine: the address) |
| T5 | The network scans the machine and reaches the database or cache | no service but the gateway publishes a port (overlay, checked before every start and every rebind); the shared database server is reached only over the environment's own networks | after `share`, the overlay publishes only the gateway's port, on the chosen address |
| T6 | A share binds to every interface, e.g. on a public Wi-Fi | the bind is one interface's address: `--interface <name\|address>`, else the one candidate when exactly one exists; `0.0.0.0` / `::` only when the person names them; an address outside the private ranges needs `--interface`; the notice names the network | several candidates and no `--interface` → refused; no `0.0.0.0` without it |
| T7 | Debug pages (stack traces, environment dumps) reach a colleague | `debug_keys` in the manifest; a share warns while one of them is on in the rendered values, and `status` keeps warning while it is shared | `share` with `APP_DEBUG=true` prints the warning |
| T8 | The person's own browser loses the environment, or has to log in to it | the gateway listens twice: loopback without a credential (container port 80) and the shared address with one (container port 81); a share on `0.0.0.0` has only the protected listener | — |
| T9 | The product changes the firewall, or a share silently does not work | `doctor` reads the firewall state (read only) and checks each share: address still on its interface, the address asks for access; nothing on the firewall is changed | — |
| T10 | An agent (or a script it starts) confirms a share as if from a window | `--from-window` runs the person check (§ Who may open) before a proof is read, and before the sweep (T15): an agent marker, an agent among the parents, or an unreadable process table → exit 2 | agent caller (marker, agent parent, unreadable table) with a valid proof and token → exit 2 (`needs: person`), the proof file untouched; the same for a lengthening |
| T11 | A page script, or a process without the token, claims a confirmation | the token (32 random bytes, 64 hex characters) exists only in `AGENT_ENVIRONMENT_SHARE_CONFIRM` of the one act; the CLI reads it once at start and deletes it from its environment on every command, so docker compose never inherits it; only its sha-256 is on disk; a token that does not match leaves the file in place; `--from-window` without the token is refused | `--from-window` without a token, without a proof, with a wrong token → exit 2 (`needs: confirmation`), the wrong token leaves the file; the variable is gone after every command |
| T12 | A proof confirms something other than what the person saw: replayed, another environment, another class, address or deadline, or facts that changed since the dialog | the proof binds the operation (`share` / `share-for`), the environment id, the run or share it was shown for (`instance`, T18), the effective data class, the resolved address and the absolute deadline; the act carries `--for <ISO>` and `--interface <address>`, so nothing is recomputed after the dialog; the facts are recomputed from the record read under the environment's lock and the proof is consumed against them, once (atomic rename, one read, delete) | mismatched operation, environment, class, address or deadline, a replayed proof, a lifetime cut or an address moved since the preview → exit 2; for `share` the gateway stays on 127.0.0.1 with no credential; a refused lengthening keeps the share's binding, credential and deadline |
| T13 | An old confirmation is used later | a proof lives at most 60 s, enforced when it is consumed — `now` is read right before the consume, not when the facts were first read (T21) — (`expires − created ≤ 60000`, `now < expires`, `created ≤ now + 5 s`), whatever the file says; expired and unreadable files are swept after each check | a proof created 61 s ago, or one that would live longer than 60 s → exit 2 |
| T14 | A planted link redirects the proof | `share-confirm/` must be a plain folder (lstat, never followed); the proof is opened `O_NOFOLLOW`, must be a regular file of at most 4 KiB, and is claimed by renaming it inside that folder | a symlinked folder, a proof that is a symlink → exit 2 |
| T15 | A refused window act changes state anyway | on `--from-window` the person check and the token's presence run before the sweep every acting command runs first, so a refused call takes no share back, deletes no credential and stops nothing, here or in another environment | an agent's `--from-window` share or lengthening, or one without a token, while a share's deadline has passed → exit 2, no `sweep:` line, the share and its credential as they were |
| T16 | A confirmed share listens past the deadline the person saw | a window share needs at least 60 s between the consume and `until`, else exit 2 (`needs: confirmation`); after the rebind and the probe, a deadline that has passed takes the share back to 127.0.0.1 and drops its credential, and the act fails | `until` 30 s away → exit 2, still on loopback; a rebind that outlasts `until` → exit 1, back on 127.0.0.1, no credential |
| T17 | A window opens the gateway on every network the machine is on | `--from-window` with an all-interface `--interface` (`0.0.0.0`, `::`), or facts that resolve to one, is refused before anything is bound; every interface is a terminal act | `--from-window --interface 0.0.0.0` or `::` with a matching proof → exit 2, still on loopback |
| T18 | An open dialog confirms a different run or share under the same id | the preview names `instance` and the proof must carry it: for `share` the run's start (`clocks.lifetime.started`, the record's `created` when none is recorded), for `share-for` the running share's `since` | a proof from before a stop and a new start, or from before an unshare and a new share → exit 2; the new share keeps its deadline |
| T19 | Another user steers the proof folder | an existing `share-confirm/` must be a real folder owned by this user with no group or other bits (mode & 077 = 0), for the consumer as for the window; owner and mode are not read on Windows, where the window does not share | a 0755 folder → exit 2 (`not private`) |
| T20 | A planted FIFO holds the act (and the environment's lock) | the proof is lstat-ed as a regular file before it is opened, and opened `O_NONBLOCK` with `O_NOFOLLOW`, so a FIFO is refused at once, never waited on | a FIFO at the proof's path → refused promptly |
| T21 | A stalled read lets an expired proof through | see T13: the consume reads the clock itself | a read of the facts that outlasts the proof → exit 2 (`expired`) |
| T22 | A window's deadline outlives its share | the window's absolute deadline sets only this share's deadline; the share setting (`clocks.share` value and source) stays as it was, for `share` and for a lengthening | after a window share and a window lengthening, `unshare`, and that time passing, a plain `share <id>` succeeds without `--for` |

**Stated limits.** Plain HTTP: the credential and every page travel unencrypted
on the network, and features that need a secure context (`crypto.randomUUID()`,
clipboard, service workers) do not work for the colleague (0.7). Basic auth has
no lockout; the credential's length is the control. Whoever is on the same
network and sees the traffic of a share sees the credential; that is the reason
for the short `real` clock and the per-share confirmation. The window path
(8.7) has the terminal path's residual: a same-user process outside every
agent's tree can write a proof and set the token, as it can type the id on a pty
today; only an operating-system identity would close that. A proof is not bound
to the window that wrote it, only to the facts and the token. For the same
reason a same-user process can race the proof folder between its checks and the
rename (swap it for a symlink, T19's checks are by path), or read the token from
a process's environment while the act runs (Linux `/proc/<pid>/environ` of the
window or the act): that is the residual of forging a proof, not a new one, and
the person check still refuses it below an agent.

## Sharing (roadmap Phase 8)

```
agent-environment share [<env>] [--for <d>] [--interface <name|address>]
agent-environment share [<env>] --preview [--for <d>] [--interface <name|address>]
agent-environment share [<env>] --for <ISO> --interface <address> --from-window
agent-environment lifetime [<env>] --share-for <d> --preview
agent-environment lifetime [<env>] --share-for <ISO> --from-window
agent-environment unshare [<env>]
```

`share` is a person's act for every data class. The environment must be
`ready` or `degraded`. The address: `--interface` names an interface (its first
IPv4 address, else its first IPv6 one that is not link-local) or an address one
of them carries, or `0.0.0.0` / `::` for every interface; without it, the one
private IPv4 address of a non-virtual interface, refused when there are none or
several. Loopback is refused (it is the default already).

The share clock: `--for`, else a value set with `lifetime --share-for`, else the
manifest's `lifetime.share`, else the setting `clock.share`, else 2h; for a
`real` environment without `--for`, at most 30m. `never` is refused. The
deadline is never past the lifetime's.

While shared, `lifetime --share-for <d>` moves the share's deadline to now + d
and a lifetime change that ends earlier cuts it to the lifetime's deadline; both
recreate only the gateway with its share binding, so the share stays open.
Lengthening a running share is a person's act; shortening it is open to everyone.

**Data class**: the record's `dataClass` (§ Data, roadmap 7.5: the manifest's
`data.class`, else derived from the data source). With no `data.class`
declared, sharing keeps `real` as its default and trusts a derived `synthetic`
only for data built from the seed (`data.template`); "no databases" says
nothing about what caches and queues hold. A record without a class counts as
`real`. A `real` share asks on the terminal, after
naming the data class, the plain-HTTP limit and the deadline, for the
environment id to be typed. Anything else refuses (exit 2).

**Confirmed in a window** (roadmap 8.7). A window confirms a share, or the
lengthening of a running one, instead of the terminal:

1. *Preview.* `share --preview` (and `lifetime --share-for <d> --preview`, only
   while shared; `--preview` goes with `--share-for` alone) answers the facts of
   the proposed act and changes nothing: no write, no sweep, no lock, no person
   check, any caller. `address` is the resolved bind address (never only an
   interface name; for a lengthening the running share's); `until` is the
   absolute deadline the act would set, after the 30m `real` cap when `--for` is
   absent and after the lifetime's; `current` is the running share's deadline or
   `null`; `instance` names what the dialog is shown for — the run's start for
   a share, the running share's `since` for a lengthening. A preview of an
   environment whose lifetime has run out is refused.
2. *Dialog.* The window names those facts (environment, data class, plain HTTP,
   address, deadline); only its act-labelled button counts.
3. *Proof.* It writes `share-confirm/<id>.json` (0600 in a 0700 folder):
   `{schema: 1, operation: share|share-for, env, instance, dataClass, address,
   until, created, expires, sha256}`, `expires − created ≤ 60000` ms, `sha256`
   the hex digest of a 64-hex-character token, `instance` copied from the
   preview. An existing folder must be a real folder of this user with no group
   or other bits.
4. *Act.* It runs `share <id> --for <until> --interface <address> --from-window`
   (or `lifetime <id> --share-for <until> --from-window`, with no other change)
   with the token only in `AGENT_ENVIRONMENT_SHARE_CONFIRM`. `--from-window`
   needs an absolute `--for` / `--share-for` and, for `share`, `--interface`
   (else exit 2), so nothing is recomputed after the dialog. An all-interface
   `--interface` (`0.0.0.0`, `::`) is refused with `--from-window`.

The act checks, in this order, before the sweep: the person (§ Who may open);
the token present; then, under the environment's lock, the facts recomputed from
the record read there (operation, environment id, instance, effective data
class, resolved address, absolute deadline after the caps) against the proof,
which is consumed once, its age judged at that moment. A share needs at least
60 s left then; a deadline that passes while the gateway is rebound takes the
share back to 127.0.0.1. The window's deadline is the share's alone: the share
setting (`clocks.share` value and source) stays as it was. Any
of them missing or different → exit 2 (`needs: person` or `needs: confirmation`),
nothing bound and nothing written. The terminal prompt is never asked on this
path. One proof per act, for every data class. Unchanged: the typed id without
the flag, `never` refused, basic auth on the network listener, a fresh
credential per `share`, the rollback when the address answers without asking,
the deadline's rebind to loopback, a lengthening keeps the share's credential,
`unshare` open to all.

The credential: user `ae`, a fresh 24-character password per share, printed once
(human text and `--json`), stored only as a salted SHA-1 (`{SSHA}`) in
`environments/<id>/env/share.htpasswd`, deleted by `unshare`, by the deadline,
by `stop` and by `remove`.

The gateway is recreated alone (`up -d --no-deps --force-recreate ae-gateway`)
from the overlay with a second published port on the share address. A `start` or
`up` of a shared environment keeps the share until its deadline; a `stop` ends it.

`unshare` is open to every caller.

**State** (`status --json` → `environment`): `bind{address, shared}` and
`share: {address, interface, url, by, since, until, dataClass, user, warnings[]}`
or `null`. `by` is the login name of the person who shared; `warnings` are
recomputed on read (debug keys on, address gone or changed).

| Command | `--json` answer |
|---|---|
| `share` | `{id, url, address, interface, user, password, until, by, dataClass, notices[], warnings[], probe}` |
| `share --preview`, `lifetime --share-for <d> --preview` | `{id, operation: share\|share-for, dataClass, dataClassDeclared, address, interface, url, until, capped, current, instance, confirm: {dir, env: "AGENT_ENVIRONMENT_SHARE_CONFIRM", maxAgeMs: 60000}}` (`confirm.dir`: the absolute `<home>/share-confirm`, which may not exist yet) |
| `unshare` | `{id, url, shared: false, was}` (`was`: the share that ended, or `null`) |
| `url` | adds `shareUrl` (`null` unless shared) |

`sweep` actions gain `unshared` (the share clock ran out, or a gateway is bound
off loopback with no known deadline: § Labels). The `share-deadline`
label is set on the gateway at each rebind.

**What the product must read from its environment** (roadmap 8.3, G2): every
address the browser uses is relative or built from the request's host; allowed
origins and the dev server's allowed hosts come from env; the session cookie is
host-only (no fixed domain) with a name per environment. `doctor` reports in
`shareReadiness[]` (same shape as `findings`, not counted in `ok`):

| Check | What it reads |
|---|---|
| `absolute-address` | a template or manifest value that is an `http(s)` address on loopback, `localhost` or a fixed IP (a colleague's browser reaches its own machine); `{{env.url}}` rendered into a browser-facing key counts too |
| `fixed-origin` | an `*ORIGIN*`, `*CORS*`, `*ALLOWED_HOSTS*`, `*TRUSTED_HOSTS*` or `*STATEFUL*` key with a literal host |
| `default-session-cookie` | a session-name key (`SESSION_COOKIE`, `SESSION_NAME`, …) missing a placeholder, or a template using a framework default (`laravel_session`, `PHPSESSID`, `connect.sid`, `session`) |
| `cookie-domain` | a `*SESSION_DOMAIN*` / `*COOKIE_DOMAIN*` key with a value (cookies must be host-only) |

**Diagnostics** (roadmap 8.6): `doctor --json` adds `firewall{platform, state:
on|off|unknown, detail}` (macOS `socketfilterfw --getglobalstate`, Linux `ufw
status` then `firewall-cmd --state`, Windows `netsh advfirewall show
allprofiles state`; read only, never changed) and `shares[{env, url, checks[{check,
ok, detail}]}]` with the checks `address` (still on an interface; `changed` when
its interface has another one now; `gone` when none has it) and `asks-for-access`
(the share address answers 401). A failed share check is a finding too
(`share-address`, `share-open`, `share-unreachable`).

## Agents: `mcp serve` (roadmap 5.1)

`agent-environment mcp serve [--read-only]`: a stdio MCP server, JSON-RPC 2.0
one message per line, no SDK, no port, no network, after the repository's
`docs/contracts/mcp.md` (tool register, annotations, caps). Each tool runs this
CLI in the server's process with `--json`, and its caller is always an agent,
whatever the process looks like: a lifetime of `never` and a lifetime past the
rules of § Opening rules are refused exactly as for an agent in a terminal.

| Tool | Command | Tier |
|---|---|---|
| `environment_plan {tree?, for?}` | `plan --read-only` | 0 |
| `environment_status {env?}` | `status [<env>] --read-only` | 0 |
| `url_get {env?}` | `url [<env>] --read-only` | 0 |
| `logs_read {env?, service?, tail?}` | `logs <env> [<service>] --read-only --tail <n>` (1–2000, default 200); the text as a foreign field, masked, newest lines kept | 0 |
| `actions_list {env?}` | `actions [<env>] --read-only`: the named actions (service, command, mode, built in or declared) and the addresses | 0 |
| `environment_start {for?}` | `up --detach [--for <d>]`: the `accepted` line | 2 |
| `environment_stop {}` | `stop` | 2 |
| `environment_toggle {name, value}` | `switch <env> <name> <value>` (`on\|off`, `off\|shared\|own`, `built\|watch`); recreates only what changes, refuses an impossible selection | 2 |
| `environment_repair {service}` | `repair <env> <service>`: one part recreated, the others, the data and the volumes stay; answers the state it leaves | 2 |
| `environment_run {action, service?}` | `run <env> <action> [<service>]`: its `exit` and its output as a foreign field; a non-zero exit is a result, not `isError`; `shell` is refused (a person's terminal) | 2 |
| `lifetime_extend {by}` | `lifetime --extend <by>` | 2 |

The acting tools take no environment id and no tree: they act on the
environment of the folder the server was started in. Not offered: `share`,
`remove` (with or without `--data`), `reset`, `settings`, a lifetime of `never`.
A refusal is `isError: true` with the CLI's sentence.

## A reviewer reads, never acts (roadmap 5.4)

A reviewer gets the address and the logs of another's environment without
starting or changing anything:

- **CLI:** `plan`, `status`, `url` and `logs` take `--read-only`: the sweep that
  runs before every command is skipped, and nothing is written (`status
  --surface` is refused with it). The command answers what the state file says,
  also for an environment past its deadline.
- **MCP:** `agent-environment mcp serve --read-only` serves the four reads alone
  (with their own instructions); a call of an acting tool answers `isError: true`.
  The full server's reads pass `--read-only` as well.

A reviewer that needs an environment of its own asks for it like every agent:
the full server, or `up`, in its own tree.

## The window (roadmap Phase 11)

`gui/` is a window and a tray over this contract and nothing else: it reads
`status --json` (and `plan`, `settings`) and changes an environment only through
`up`, `start`, `stop`, `lifetime <env> --extend <d>` and `settings set
clock.<name> <d>`, run with an
argument array under a timeout and checked against `gui/src-tauri/cli-allowlist.json`.
It never reads a file of the home, never a store of Agent Nexus, and starts no
engine of its own. It asks `whoami --json` and offers a lifetime of `never` (an
`up --for never`) only when the answer is `person` (§ Who may open); the CLI
decides again on every call. `remove --data` and `share` are not on its list:
the window does not offer them. It lists the selected environment's named actions
(`actions <env> --json`) and runs one (`run <env> <action> --json`, the action's
exit code and output shown); `shell` is never on its list (the allowlist's `ACTION`
class leaves that word out) and the window names the terminal command instead.
When a card opens it reads `doctor --collisions [--manifest <file>] --json` once
(an exit of 1 with a finding is a reading; not for an environment on another
machine, which doctor does not read), and it offers `repair <env> <service>
--machine <name> --json` for each part at either end of a link that did not answer.

Both windows draw the same views from `packages/environment-ui`, whose types
mirror the shapes above; a change to a shape here changes them in the same change.
With Agent Nexus installed as well, both windows show the same environments and
deadlines because both read this CLI; an edit in one shows in the other on its
next read. **Nexus is where environments meet sessions**: which session works in
which environment, and the environment's address in a session's variables, live
there (`apps/agent-nexus/agents/roadmaps/archive/road-to-environments-started-from-nexus.md`, done and archived);
this product and its window know no session.

## Another machine (road-to-an-environment-on-another-machine)

A Linux host runs the same product; the laptop forwards commands to it over the owner's own SSH.

**Machines.** `machine add <name> --ssh <alias> [--tier own-site|own-remote|rented]` stores the
name, the alias (a `Host` of the owner's SSH configuration; letters, digits, `.`, `_`, `-`, never
starting with `-`), the **tier** (road-to-environments-wherever-they-run 1.1: `own-site`, an own
server in the company network; `own-remote`, an own server elsewhere; `rented`, a rented server;
default `rented`, and a record without one reads as `rented`) and, after
`machine install <name>`, what the host is: `{ at, version, user, home, runtime, bin, arch,
docker }`. They live in `machines.json` in the home (`{ "schema": 1, "machines": [...] }`).
`local` is no record: it names this machine. `machine list --json` gives `{ machines }`, each
with its `tier`; with `--reach` each also carries `reachable`, `memoryMiB` (a Linux host's
`MemTotal`, else `null`) and `reason` (why it did not answer, else `null`), read with a 15 s
limit each.
Nothing of the credential is stored; every call is `ssh -o BatchMode=yes -o ConnectTimeout=15
-- <alias> <command>` and never asks, and the host key is checked as the owner's SSH
configuration says.

**Install** (a person's act) runs two scripts with `sh` on the host: Node.js `v22.18.0` from
nodejs.org into `~/.event4u/environment-runtime/node`, refused unless its SHA-256 matches the
value pinned in `src/machine.ts`; then this package (a tar of `package.json`,
`store-manifest.json` and `dist/` on standard input), its one dependency from the registry
(`npm install --omit=dev --ignore-scripts`), the wrapper `bin/agent-environment`, and one
crontab line ending in `# agent-environment sweep` that runs `sweep` every minute. A host whose
account cannot reach the container engine is installed and reported (`docker: false`) with
the command that fixes it.

**`--machine <name>`** runs `plan`, `up`, `start`, `stop`, `remove`, `status`, `url`, `logs`,
`actions`, `run` (never `shell`), `lifetime`, `settings`, `doctor`, `sweep`, `unshare`, `switch`,
`reset`, `caches`, `whoami` and `home` on the machine; their output, `--json` answers and exit codes are the host's own,
unchanged. `share` is forwarded only to an `own-site` machine, whose network is the company
network as on the laptop (1.2); on `own-remote` and `rented` it is refused (exit 2, `tier`), and
`share --from-window` is refused on every machine, because a window's confirmation is a proof file
on the laptop. Any other command with `--machine` is refused (exit 2). Exit 1 with `needs: "ssh"`
when the host does not answer, with `needs: "install"` before `machine install`.

**Simulated machines (road-to-environments-wherever-they-run 2.1-2.3).** `machine add <name>
--on <machine> --simulated [--memory <n>m|g] [--cpus <n>]` (a person's act) creates on the real
machine `<machine>` the image `ae-sim-base:2` once (Ubuntu 24.04 with Docker, Compose, Git, cron;
its start hands every cgroup controller down, so the inner engine measures memory), a network
`ae-sim-<name>`, a volume `ae-sim-<name>-docker` for the inner engine and a privileged container
`ae-sim-<name>` with the given limits, each labelled `dev.event4u.environment.simulated=<name>`.
The record carries `simulated: { on, container, network, volume, memory, cpus }`. Every command
then runs through the real machine's SSH and `docker exec -i`; the trees go through Git's `ext::`
transport, allowed for that push only; `machine connect` relays each connection to the container's
loopback. The machine verdict and `machine list --reach` read the cgroup's `memory.max`. It
isolates environments from each other, **not** from the host. `machine uninstall <name> --data`
removes its environments, then the container, network and volume, and with the last simulated
machine of a host the `ae-sim-base` images; a real machine refuses `uninstall` and `remove` while a
simulated machine runs on it.

**Default machine (1.3).** The setting `machine.default` (`local` unless set; setting it to
anything but `local` is a person's act) is where `plan`, `up`, `start`, `stop`, `remove`,
`status`, `url`, `logs`, `actions`, `run`, `lifetime`, `switch`, `reset`, `unshare` and `share` run without
`--machine`. `settings`, `home`, `whoami`, `doctor`, `caches` and `sweep` always run here, so the
default is read and changed here and this machine's sweep keeps its own environments.
`--machine local` always runs here.

**`status --all-machines` (1.4)** reads this machine's environments and every installed
machine's (`status --json --read-only` there, 15 s each, at once) and answers `{ environments,
warnings, machines }`: each environment and warning carries `machine` (`local` for this one);
`machines` lists `{ machine, tier, answered, reason }` for every machine read, so one that did not
answer is named, never left out. It takes no environment id, `--tree` or `--project`, and no
default machine applies.

- `plan`, `up`, `start`, `doctor` and `switch` run from a folder with a manifest **send the trees
  first** (`up <env>` and `start <env>` naming an environment send nothing; `reset` never sends,
  it starts the trees the host has). Every Git tree the environment reads (the manifest's, each
  repository's main checkout and the folder each repository runs from) becomes one snapshot
  commit with **no parent** — the files of HEAD plus the uncommitted and the
  untracked-but-not-ignored ones, built with a temporary index — so the push carries that one
  tree and none of the history. It goes to `refs/heads/ae/<hash>` of a bare store on the host
  (`<home>/sources/.stores/<project>/<hash>.git`) over a URL pinned against the person's
  `url.*.insteadOf` and `pushInsteadOf`, and is checked out detached at
  `<home>/sources/<project>/<the same path relative to the others>`, one send per project at a
  time. Every `.env` and `.env.*`, tracked or not (not `*.example`, `*.sample`, `*.dist`,
  `*.template`, `*.defaults`), is left out and named. The person's index, branch and files are
  not changed. The command then runs in the host's copy of the folder with `--manifest` and
  `--tree` pointing there; `--tree <repo>=<dir>` is rewritten to the host's copy of `<dir>`.
  Refused before anything is sent: a manifest in Git whose `repositories.*.path` is absolute (it
  would point at the laptop there), and `--read-only` (sending writes to the host).
- **A profile outside Git** (4.2; § Profiles) is not a tree and does not need one. It goes in
  the checkout input as a versioned package, `profile: { version: 1, text, repositories }`:
  `repositories` maps each logical repository name to its path relative to the folder every
  sent tree lies below (`.` for that folder), and `text` is the manifest with exactly those
  paths; no absolute laptop path crosses. Refused on the laptop before anything is sent: a
  project file outside Git, a profile without `compose.repository`, and an `env.*` or
  `compose.env` without `repository` that reads a template or delivers a file (each would read
  the profile's own folder, which does not travel). Before it checks anything out, the host
  compares: the package version (another one is refused with `needs: "same-version"`), the
  project name, every repository path below the project and among the trees sent, and the text
  naming exactly the package's repositories and paths; any difference is refused and nothing is
  written. It then writes the profile to `<home>/sources/.profiles/<project>/agent-environment.yml`,
  beside the trees and never inside one, with each path relative to that file, takes it back
  when it does not load, and answers its path as `manifest`; the forwarded command's
  `--manifest` points there. The trees still travel by snapshot as above.
- The secret keys the manifest names (`env.*.secrets`, `compose.env.secrets`,
  `data.server.password_secret`), and only those, are read from the laptop's `.env` of each
  main checkout and written to the host's copy as `KEY='value'` (mode 0600), on every send and
  empty when none is set, so a key removed on the laptop is gone there too. They travel on SSH's
  standard input, never in a command line. A value with `'` or a line break is refused. The host
  writes no file whose path leads out of the project, by name or through a link.
- `stop`, `remove`, `url`, `lifetime`, `unshare`, `logs`, `actions` and `run` without an
  environment, run from a project folder, are sent with the folder's environment id. `run
  … shell` is refused: the forward carries output, not a terminal.
- A call whose caller is not a person carries `AGENT_ENVIRONMENT_FORWARDED_FOR_AGENT=1`, an agent
  marker (§ Who may open), on the sending steps as on the command, so the host refuses it what it
  refuses an agent here.

**`machine connect <name> [<env>] [--port <n>]`** forwards `127.0.0.1:<port>` on the laptop to
the environment's gateway on the host (`ssh -N -L`), the same port when it is free, until the
process ends (also on SIGTERM and SIGHUP). `--json` prints `{ "event": "connected", "machine",
"env", "url", "remote" }` when the forward starts; an SSH failure after that ends the command
with exit 1.

**Way out.** `machine uninstall <name> [--data]` (a person's act) refuses while the host holds an
environment unless `--data`, which removes each with its data first, and refuses when the host
cannot list them (exit 1, nothing removed); it then removes the crontab line, the runtime and
the host's home — always `~/.event4u/environment` of the account, never a path the laptop sends.
After an install that stopped half way (no runtime recorded) it removes them only while that
home holds no environment. `machine remove <name>` forgets the machine on
the laptop; while it is installed only with `--force`, which leaves the host as it is.

**Trust.** The host's account and root can read the sent trees, the sent secret keys and the
environments' data. Only development credentials belong in a manifest's secrets for a machine.
Evidence of the real path: `docs/evidence/environment-on-another-machine.md`.

## Not in this contract yet

Nothing yet: every phase up to sharing is described above.
