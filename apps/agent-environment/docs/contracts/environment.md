# Agent Environment — contract 1

What `agent-environment` (alias `agent-env`) reads, writes and prints. Every
`--json` answer carries `"contract": 1`; a change to a shape below raises it.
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
0600 on POSIX. It never reads a store of Agent Nexus. Every store is declared in
`store-manifest.json` with its delete path.

```
settings.json                         global settings (read only in this phase)
slots.json, slots.lock                the slot table and its lock
environments/<id>.lock                one lock per environment
environments/<id>/state.json          the environment record
environments/<id>/compose.overlay.json  the model Compose starts
environments/<id>/gateway/default.conf  the gateway's routes
environments/<id>/env/<service>.env   rendered values (may hold secrets, D9)
environments/<id>/env/compose.env     values for the model's own ${VAR}
ops/<op>.json, ops/<op>.events.jsonl  operation records and their events
templates/<project>.json(.lock)       built templates of a project (roadmap 7.1)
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
above, else in `<main>-environment/` beside the main checkout of the folder's
repository.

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
    deliver: environment         # default; or { file: <path in the tree> } (no secrets then)
data:
  server: { engine: postgres, container: shop-postgres, user: postgres, password_secret: DB_ROOT_PASSWORD, template: shop_template }
  #       engine: postgres | mysql | mariadb; copy: server-side (default) | dump, mysql and mariadb only
  databases: [ { name: main, replaces: db } ]   # replaces: a Compose service left out
  caches: [redis]                # services that stay one container per environment
  template:                      # optional (7.1): built from the seed, keyed by its inputs' content
    repository: api              # default: the compose repository
    inputs: [database/seeders, database/migrations]
    build: { service: api, command: [php, artisan, migrate:fresh, --seed], database_key: DB_DATABASE }
  class: synthetic               # optional (7.5): synthetic | real; else inferred, below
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
lifetime: { lifetime: 8h, retention: 7d, share: 2h }
forbidden_hosts: [shop.example.com]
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
| `ready` | every declared link and the gateway answered |
| `degraded` | it runs, and an edge named in `reason` did not answer |
| `failed` | the operation stopped at the step named in `reason` |
| `stopped` | containers stopped (by hand or by the lifetime); slot, data and address kept |
| `parked` | removed without `--data`: containers, networks, gateway and rendered files gone; volumes, databases, slot kept |

### State record (`status --json` → `environment`)

`schema, id, project, tree, slot, port, composeProject, manifest, url, state,
reason, trees{repo: {dir, source: flag|tree|main}}, clocks, databases[{name,
database, engine, server}], files[{path, sha256}], secretKeys[] (names only),
links[{from, to, ok, detail}], switches{name: state}, switchSources{name: {source,
detail}}, joined[], dataClass, dataClassSource, template{database, key, copy},
bind{address, shared}, op, created, updated` (the fields from `switchSources` to
`template` appear after the first start); with `--services`, `services[{service, state, health}]`
from Compose.

### Clocks

`clocks.<lifetime|retention|share> = {value, source, deadline}`; `value` is a
duration (`30m`, `8h`, `7d`), `never`, or an ISO time; `source` is `flag`,
`manifest`, `setting` or `built-in`; `deadline` is ISO or null. Precedence:
`--for` → manifest `lifetime:` → setting (`clock.<name>`) → built-in (8h, 7d, 2h;
`real` share 30m and warning 15m are reserved for Phases 3 and 8). Values resolve
once and stay; a start runs the lifetime again from its stored value. Wall clock.

In this phase the lifetime is enforced: past its deadline, `sweep` stops the
environment and starts the retention; past the retention, `sweep` removes it with
its data. A stop by hand starts the retention too.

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

The labels decide what runs; the state file decides what is reserved. `doctor`
names a labelled resource without a state (`orphaned`); `sweep` lists them and
removes none.

## The overlay

`docker compose -f <files> --env-file env/compose.env --project-directory <dir>
config --format json --no-interpolate` reads the project's model; no value of a
tree's `.env` reaches the home. The overlay is that whole model, changed:
`name` set to the Compose project; `container_name`, `ports`, `external_links`
and `deploy.restart_policy` removed; `restart: "no"`; external networks left
out (a service left without one joins `default`); the `name` of every network
and volume removed so Compose names them by the project; labels added;
`data.databases[].replaces` services and the `depends_on` entries naming them
removed; a rendered env file added as `env_file` and its keys removed from the
service's own `environment:`; the gateway `ae-gateway` added, publishing
`127.0.0.1:<port>:80`. `network_mode: host` is refused. Started with `docker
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
failed by the next reader. Events, one JSON line each in `<op>.events.jsonl`:
`{op, at, step, status: start|done|failed|info, detail}`. Steps in order:
`render`, `model`, `create`, `data` (only with databases), `start`, `probe`.

A second `up` or `start` while one runs for the same environment joins it: the
same operation id, `joined: true`, and its events as they come. A stop or remove
while one runs is refused (exit 3).

## `--json` shapes

| Command | Answer |
|---|---|
| `up`, `start` | JSON lines: `{event: "accepted", op, env, kind, joined, url}`, then `{event: "progress", op, at, step, status, detail}` per event, then `{event: "result", op, env, state, reason, url, links, lifetime, opState}`. `--detach`: the first line only. |
| `plan` | `{plan: {id, project, tree, manifest, slot, slotReserved, port, url, composeProject, parts[{repository, dir, source}], services[], routes[], databases[{name, database, template, server}], clocks, links[], switches[{name, kind, value, values[], source, detail}], leftOut[], dependencies[{service, manager, path, cache}], dataClass, dataClassSource, template: {inputs[], build} \| null, effects: {queuePrefixKeys, mail, outbound[{key, to}]}}}` |
| `switch` | `{id, switch, value, was, applied, restarted[], started[], stopped[], state}` |
| `reset` | `{id, databases[{database, from, copy}], template: {database, built}}` |
| `caches` | `{caches[{volume, manager}], removed[]}` |
| `status` | `{environments: [record…]}`; with `<env>`: `{environment: record}` |
| `url` | `{env, url, state, shared}` |
| `logs` | `{env, service, logs}` |
| `stop` | `{id, state, retentionDeadline}` |
| `remove` | `{id, data, removed: {containers[], networks[], volumes[], databases[], files[], slot}, kept: {volumes, databases[], files[], slot}}` |
| `init` | `{file, written, project, read[], undecided[]}` (+ `text` with `--print`) |
| `doctor` | `{ok, manifest, findings[{check, file, line, detail}], notOwned[{kind, name}] \| null, engine}` |
| `sweep` | `{actions[{env, action: stopped\|removed\|failed-op\|error, detail}], opsDropped, orphans[]}` |
| any error | `{error: {exit, message, …}}` |

`doctor` checks: `fixed-container-name`, `published-port`, `external-network`,
`external-volume`, `absolute-host-path`, `privileged` (also `network_mode: host`,
`pid: host`), `variable-without-source`, `dependency-mount`,
`outbound-without-catcher`, `orphaned`, `unreadable`. Shared caches are neither
orphaned nor in `notOwned`. `notOwned`
lists containers, volumes and networks without the label (sweep never touches
them); `null` with `engine` set when the engine did not answer.

## Who may open

A lifetime of `never`, `remove --data` and `reset` need a person: stdin and stdout are a
terminal and none of `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_THREAD_ID`,
`CODEX_SANDBOX`, `AGENT_SWITCH_HOST_PANE`, `AGENT_SWITCH_PARENT_SESSION`,
`ANTIGRAVITY_AGENT`, `GEMINI_CLI` is set. No flag claims to be a person; a pipe or
script is refused like an agent. Stopping, and `remove` without `--data`, are
open to every caller. `sweep` removing after the retention is not a caller's act:
the retention was set when the environment started.

## `sweep`

Runs before every command (except `help` and the detached worker) when a deadline
passed or an operation is open, and as `agent-environment sweep`. Idempotent; an
engine error on one environment is reported and the others go on. Finished
operation records older than 7 days are dropped.

## Exit codes

0 ok · 1 failed, not ready, not found, doctor findings · 2 usage or refused ·
3 busy (a lock held by another live process, or an operation running) · 4 refused
by the secret guard · 5 the container engine does not answer.

## Not in this contract yet

Settings writes, `lifetime <env>`, warnings and the supervisor (Phase 3); `mcp
serve` (Phase 5); `share` (Phase 8). Their seams: the three clocks in every record,
`bind.shared` in the state and the gateway binding.
