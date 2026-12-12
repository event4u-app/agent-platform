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
  databases: [ { name: main, replaces: db } ]   # replaces: a Compose service left out
  caches: [redis]                # services that stay one container per environment
  class: synthetic               # synthetic | real; missing counts as real when shared (§ Sharing)
links:
  - { from: web, to: api, probe: "wget -q -O- http://api/health", timeout: 60 }
switches:                        # read and kept in the state; enforced in roadmap Phase 6
  gps: { default: off, services: [gps], off: { GPS_URL: "" } }
lifetime: { lifetime: 8h, retention: 7d, share: 2h, maximum: 3d }   # maximum: the longest one run lasts for an agent
forbidden_hosts: [shop.example.com]
debug_keys: [APP_DEBUG]          # a share warns while one of them is on (§ Sharing)
```

Placeholders: `{{env.id}}`, `{{env.project}}`, `{{env.tree}}`, `{{env.slot}}`,
`{{env.port}}`, `{{env.url}}`, `{{env.compose_project}}`, `{{db.<name>.name}}`,
`{{db.<name>.host}}`, `{{db.<name>.port}}`, `{{switch.<name>}}`. An unknown one is
refused.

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
links[{from, to, ok, detail}], switches{name: on|off}, bind{address, shared},
share (§ Sharing), op, rebuilt (only on a record sweep wrote from labels), created, updated`; with
`--services`, `services[{service, state, health}]` from Compose.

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
A resource without the id, project, tree and slot labels stays an orphan:
listed, never removed.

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
| `plan` | `{plan: {id, project, tree, manifest, slot, slotReserved, port, url, composeProject, parts[{repository, dir, source}], services[], routes[], databases[{name, database, template, server}], clocks, maximum, links[]}}` |
| `status` | `{environments: [record…], warnings[]}`; with `<env>`: `{environment: record, warnings[]}` |
| `lifetime` | `{id, state, clocks, maximum, defaultLifetime, changed[], relabelled, warnings[]}` |
| `settings` | `{settings: [{key, value, source: setting\|built-in, describe}]}`; `get`, `set`, `unset`: `{setting: {…}}` |
| `url` | `{env, url, state, shared, shareUrl}` |
| `logs` | `{env, service, logs}` |
| `stop` | `{id, state, retentionDeadline}` |
| `remove` | `{id, data, removed: {containers[], networks[], volumes[], databases[], files[], slot}, kept: {volumes, databases[], files[], slot}}` |
| `init` | `{file, written, project, read[], undecided[]}` (+ `text` with `--print`) |
| `doctor` | `{ok, manifest, findings[{check, file, line, detail}], shareReadiness[], undecided[], shares[], firewall, notOwned[{kind, name}] \| null, engine}` |
| `sweep` | `{actions[{env, action: stopped\|removed\|unshared\|failed-op\|error, detail}], opsDropped, orphans[], rebuilt[]}` |
| `share`, `unshare` | § Sharing |
| any error | `{error: {exit, message, …}}` |

`doctor` checks: `fixed-container-name`, `published-port`, `external-network`,
`external-volume`, `absolute-host-path`, `privileged` (also `network_mode: host`,
`pid: host`), `variable-without-source`, `orphaned`, `unreadable`, and for a running share
`share-address`, `share-open`, `share-unreachable`. `undecided[]` (same shape,
not counted in `ok`) names what the manifest leaves open (roadmap 9.2):
`no-links` (ready proves only the gateway), `data-class` (none declared, so a
share treats it as real), `debug-keys` (a `*DEBUG` key the manifest does not
list), `env-file-in-tree` (a service requires a `.env` a fresh tree lacks),
`builds-image` (a build without an image tag). `notOwned`
lists containers, volumes and networks without the label (sweep never touches
them); `null` with `engine` set when the engine did not answer.

## Who may open

A clock or default of `never`, a lifetime past the manifest's maximum, an
agent's extension beyond § Opening rules, `remove --data`, `share` (every data
class) and lengthening a running share need a person: stdin and stdout are a
terminal and none of `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CODEX_THREAD_ID`,
`CODEX_SANDBOX`, `AGENT_SWITCH_HOST_PANE`, `AGENT_SWITCH_PARENT_SESSION`,
`ANTIGRAVITY_AGENT`, `GEMINI_CLI` is set. No flag claims to be a person; a pipe or
script is refused like an agent. Stopping, `unshare`, and `remove` without
`--data`, are open to every caller. `sweep` removing after the retention is not a caller's act:
the retention was set when the environment started.

## `sweep`

Runs before every command (except `help`, the detached worker, the supervisor
and `mcp serve`, and a command given `--read-only`) when a deadline passed or an
operation is open, and as `agent-environment sweep`, which also rebuilds lost
state files (§ Labels). Idempotent; an
engine error on one environment is reported and the others go on. Finished
operation records older than 7 days are dropped.

## Exit codes

0 ok · 1 failed, not ready, not found, doctor findings · 2 usage or refused ·
3 busy (a lock held by another live process, or an operation running) · 4 refused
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
| T1 | An agent session (or a script it starts) shares an environment, or shares `real` data | `share` requires a person for every data class (a terminal, no agent marker; § Who may open); no flag claims to be a person | agent share → exit 2, nothing bound; pipe share → exit 2 |
| T2 | `real` data goes out over plain HTTP without anyone deciding it | a `real` share needs a typed confirmation on the terminal that names the data class, the plain-HTTP limit and the deadline; no flag replaces the prompt; a manifest without `data.class` counts as `real` | real share without the typed id → exit 2, still on loopback |
| T3 | A share outlives its deadline (forgotten, the person left) | a share clock always runs (`never` refused), defaults 2h, 30m for `real`, never past the lifetime; `sweep` (before every command, and the supervisor) rebinds to loopback and deletes the credential; a stop ends the share | share past its deadline → after the next command, bound to 127.0.0.1, credential file gone |
| T4 | Anyone on the network opens the share (no protection), or guesses the credential | HTTP basic auth on the network-facing listener; a credential of 144 random bits per share, rotated on every share, shown once, never stored in plain text (only a salted hash in the declared secret store, `env/share.htpasswd`); after the rebind the product requests the share address and rolls the share back if it answers without asking | unauthenticated request → 401 (fake: the gateway config; real engine: the address) |
| T5 | The network scans the machine and reaches the database or cache | no service but the gateway publishes a port (overlay, checked before every start and every rebind); the shared database server is reached only over the environment's own networks | after `share`, the overlay publishes only the gateway's port, on the chosen address |
| T6 | A share binds to every interface, e.g. on a public Wi-Fi | the bind is one interface's address: `--interface <name\|address>`, else the one candidate when exactly one exists; `0.0.0.0` / `::` only when the person names them; an address outside the private ranges needs `--interface`; the notice names the network | several candidates and no `--interface` → refused; no `0.0.0.0` without it |
| T7 | Debug pages (stack traces, environment dumps) reach a colleague | `debug_keys` in the manifest; a share warns while one of them is on in the rendered values, and `status` keeps warning while it is shared | `share` with `APP_DEBUG=true` prints the warning |
| T8 | The person's own browser loses the environment, or has to log in to it | the gateway listens twice: loopback without a credential (container port 80) and the shared address with one (container port 81); a share on `0.0.0.0` has only the protected listener | — |
| T9 | The product changes the firewall, or a share silently does not work | `doctor` reads the firewall state (read only) and checks each share: address still on its interface, the address asks for access; nothing on the firewall is changed | — |

**Stated limits.** Plain HTTP: the credential and every page travel unencrypted
on the network, and features that need a secure context (`crypto.randomUUID()`,
clipboard, service workers) do not work for the colleague (0.7). Basic auth has
no lockout; the credential's length is the control. Whoever is on the same
network and sees the traffic of a share sees the credential; that is the reason
for the short `real` clock and the per-share confirmation.

## Sharing (roadmap Phase 8)

```
agent-environment share [<env>] [--for <d>] [--interface <name|address>]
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

**Data class** (`data.class` in the manifest: `synthetic` or `real`; missing
counts as `real` and says so): a `real` share asks on the terminal, after
naming the data class, the plain-HTTP limit and the deadline, for the
environment id to be typed. Anything else refuses (exit 2).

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
| `unshare` | `{id, url, shared: false, was}` (`was`: the share that ended, or `null`) |
| `url` | adds `shareUrl` (`null` unless shared) |

`sweep` actions gain `unshared` (the share clock ran out). The `share-deadline`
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
| `environment_start {for?}` | `up --detach [--for <d>]`: the `accepted` line | 2 |
| `environment_stop {}` | `stop` | 2 |
| `environment_toggle {name, value}` | `switch <env> <name> on\|off` once that command exists (roadmap Phase 6); until then `isError: true`, "not available until switches land" | 2 |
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

## Not in this contract yet

Switching a running environment (Phase 6); `reset` and the data class taken
from the data source (Phase 7; sharing reads `data.class` from the manifest
until then). Their seams: the three clocks in every record, `switches` in the
manifest and the state.
