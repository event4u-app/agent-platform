# The manifest, `agent-environment.yml`

What Compose cannot say about one environment of a project. The service topology
stays in the project's Compose files; this file adds the repositories, the
entry, the values per environment, the data and the links. An unknown key is
refused, never ignored, so a typo never quietly means "default". The contract's
schema is in [`contracts/environment.md`](contracts/environment.md) § The
manifest; this page explains each key.

Where it is found: `--manifest <file>`, else in the current folder or one above,
else from a profile, else in `<checkout>-environment/` beside the main checkout.
`agent-environment init` proposes one.

**A profile** keeps the manifest outside the project, so the project needs no file
of its own: `agent-environment profile set ~/profiles/shop.yml --folder ~/code/shop`
runs `~/code/shop` and every folder below it from that file (the most specific
mapped folder wins; a manifest in the folder itself still wins over it).
`profile list` shows the mappings, `profile unset --folder ~/code/shop` removes
one. A profile names this machine's paths, so its `repositories.*.path` may be
absolute and it never goes into a repository:

```yaml
repositories:
  shop: { path: /home/me/code/shop, main: true }
compose:
  repository: shop
  files: [compose.yml]
```

For another machine (`--machine`), a profile outside Git goes as a package of
logical repository names and paths relative to the trees sent; it then needs
`compose.repository`, and a `repository` on every `env` entry that reads a
template or delivers a file, because its own folder does not travel.

## Top level

| Key | Required | Default | Meaning |
|---|---|---|---|
| `version` | yes | — | `1`. A newer manifest is refused by an older product. |
| `project` | yes | — | `[a-z0-9-]`, at most 40 characters. Every name derives from it: `ae-<project>-<slot>`, `<project>.<tree>`. |
| `repositories` | no | the manifest's folder as `main` | The checkouts that form one environment (below). |
| `compose` | yes | — | The Compose files (below). |
| `gateway` | yes | — | The browser's entry (below). |
| `env` | no | none | Values per service (below). |
| `data` | no | none | Shared database server, databases, caches, data class (below). |
| `links` | no | none | The edges `reachable` proves (below). |
| `checks` | no | none | What a route must answer for the environment to be `verified` (below). |
| `switches` | no | none | Parts that can be switched off; kept in the state now, enforced in roadmap Phase 6. |
| `lifetime` | no | the global setting, else 8h / 7d / 2h | `{ lifetime, retention, share }`: each a duration (`30m`, `8h`, `7d`), an ISO time, or `never` (`never` is refused for `share`). |
| `forbidden_hosts` | no | none | Hosts no rendered value may point at (the main stack's domain, production). |
| `debug_keys` | no | none | Keys that turn debug pages on (`APP_DEBUG`). A share warns while one is on. |
| `mounts` | no | none | Rendered files mounted read-only at a container path, per service (below). Nothing is written into a tree. |
| `host_keys` | no | none | Services whose running container needs the host's keys; every other service starts without build secrets, build SSH forwarding, `~/.ssh` mounts and the SSH agent (below). |
| `doctor` | no | `{ collisions: true }` | `doctor: { collisions: false }` turns off the alias-collision check (below) for this project. |
| `actions` | no | `logs` and `shell` built in | Named actions run in the environment's containers: `agent-environment run <env> <name>` (below). |

`agent-environment doctor` reads the engine's networks and reports an alias that more than one Compose project answers to on one network (`alias-collision`: project, service, network); a container started outside every Compose project (`docker run --network-alias`) counts as a holder of its own. Replicas of one project with the same alias are not a collision. `doctor --collisions` reads only this check; Agent Nexus uses it for the card of a session's environment. It starts nothing and needs no credential.

## `repositories`

```yaml
repositories:
  api: { path: ../shop-api, main: true }
  web: { path: ../shop-web }
```

`path` is the main checkout, relative to the manifest (absolute in a profile outside
every repository, above). Exactly one is `main`.
For a tree name, each repository runs from `--tree <repo>=<dir>`, else
`<path>/.worktrees/<tree>` when it exists.

`role` is `required` (the default) or `dependency`. When the tree of a `required`
repository is missing, `up` refuses the start (exit 2) and names the tree; the
environment never runs other code than the tree asked for. A `dependency` may run
from its main checkout instead, and `plan` and `status` say so:

```yaml
repositories:
  api: { path: ../shop-api, main: true }
  design: { path: ../design-system, role: dependency }
```

## `compose`

```yaml
compose:
  repository: api            # whose folder holds the files; default the manifest's folder
  files: [compose.yml]       # in order, as docker compose -f
  env:                       # values for the files' own ${VAR}; an env spec (below)
    values: { TAG: latest }
```

The files are read with `docker compose config --no-interpolate` and turned into
one environment's model: no published port but the gateway's, no fixed names,
every external network turned into a network of this environment with the same
aliases (so services that met over it still meet, and nothing outside joins it),
`restart: "no"`, ownership labels on everything. Bind sources and build contexts
of nested repositories go to the tree of the most specific repository that holds
them, whatever the order of `repositories`; Compose reads the files from the
tree, so `./modules/shared` in the outer tree counts as that place in the outer
main checkout and still reaches the nested repository's tree. Paths resolve as
in the developer's checkout: the names in `files` are taken from the compose
repository's main checkout, and each file's relative paths from the main
checkout of the repository that holds it, then mapped into the trees. So
`../javascript` reaches the `javascript` repository's tree when `repositories`
lists it (its main checkout, shared by every environment, when it does not),
and a second repository's file (`files: [compose.yml, ../api/compose.yml]`)
keeps its `./`, `env_file` and build context in its own tree. Env files and the
files of secrets and configs move into the trees like bind sources. A path
written with a variable (`${JS:-../javascript}:/workspace`, a secret's
`file: ${KEY_FILE}`) takes its value from `compose.env` (which outranks a
variable of the calling shell; else that variable, else the variable's
default) and is then treated like any other path. Before the start the wiring is
compared: every service that reached another by name in the project's model still
does; a lost pair stops `up` with the pair and the network.

## `gateway`

```yaml
gateway:
  image: nginx:alpine        # default
  routes:
    - { path: /, service: web, port: 3000 }
    - { path: /api/, service: api, port: 80, strip: true }
```

One container per environment, the only published port, on 127.0.0.1 unless
shared. Longest path wins. `strip: true` removes the path before passing on.
Two parts that both want `/api/` on one origin need different paths here (and the
browser's address for one of them from env).

## `env` — values per service

```yaml
env:
  api:
    repository: api          # where the template is read and a file is delivered
    template: .env.example   # a dotenv file in that tree
    values:
      APP_URL: "{{env.url}}"
      DB_DATABASE: "{{db.main.name}}"
      SESSION_COOKIE: "shop_{{env.slot}}"
    secrets: [STRIPE_KEY]
    deliver: environment     # default; or { file: <path in the tree> }, or { file: <path>, host: true }
```

The template, then `values` over it, then `secrets` (read by the product from the
main checkout's `.env`; the values reach only the rendered files in the home). A
value pointing at another stack on this machine (loopback with another port,
`host.docker.internal`, a `forbidden_hosts` entry) is refused. A file delivery
carries no secrets.

**A file delivery is mounted, not written.** When a bind mount of the service holds
the file's path in the tree (`./api:/app` holds `api/.env.local`), the rendered
file stays in the home and is mounted read-only at the matching container path
(`/app/.env.local`). Only when no bind mount holds it, or with `host: true` (a tool
on the host reads it), is it written into the tree, and then only where `git
check-ignore` confirms git ignores it, never over a file this environment did not
write, recorded before it is written and removed by `remove` only while unchanged.
Otherwise `up` is refused with the file and the reason. `plan` says which way each
file goes as the main checkout's Compose files have it; `up` decides on the tree's
own resolved model, which wins where a tree changed its bind mounts. See [What Agent Environment may touch](contracts/environment.md#what-agent-environment-may-touch).

Placeholders: `{{env.id}}`, `{{env.project}}`, `{{env.tree}}`, `{{env.slot}}`,
`{{env.port}}`, `{{env.url}}`, `{{env.compose_project}}`,
`{{db.<name>.name|host|port}}`, `{{switch.<name>}}`.

## `mounts` — rendered files at a container path

```yaml
mounts:
  php:                                             # PHP: session settings per environment
    - { target: /usr/local/etc/php/conf.d/zz-session.ini, text: "session.name = {{env.prefix}}_sess\n" }
  web:                                             # Node: a config file from a template in the tree
    - { target: /etc/app/config.json, repository: web, template: deploy/config.tpl.json }
  api:                                             # Python: a settings module
    - { target: /app/settings_local.py, text: "BASE_URL = '{{env.url}}'\n" }
```

Each entry is rendered with the same placeholders as `env` values (`text`, or a
`template` file read from a repository's tree) into the home and mounted read-only
at `target`. The forbidden-hosts check applies. No value appears in a diagnosis, a
log or `--json`; `plan` lists the targets. A target below a bind-mounted tree
(`/app/...` above) needs an empty mount point there: the engine would make it
itself, as root on Linux, so the environment makes it first, only where git ignores
the path, and `remove` takes it back while it is empty. A target outside every
tree needs nothing in the tree. Take the key away to stop mounting.

### Two environments on one host name: a session each

Every environment answers on `127.0.0.1:<its port>`. Browsers keep cookies per host
name, not per port, so two environments of one project share a session cookie
unless each names its own. A mounted setting does that without a change to the
project:

```yaml
mounts:
  php:   # PHP: one session cookie per environment; an unknown session id is refused
    - target: /usr/local/etc/php/conf.d/zz-agent-environment-session.ini
      text: "session.name = {{env.prefix}}_sess\nsession.use_strict_mode = 1\n"
  web:   # Node with the `config` package: config/local.json overrides the shipped files
    - target: /app/config/local.json
      text: '{ "session": { "name": "{{env.prefix}}_sid" } }'
```

The Node example works where the application takes its cookie name from its
configuration (express-session's `name` option read from `config`); an
application that hard-codes the name cannot be separated by a mount, and host
names per environment are the answer then. `/app/config/local.json` lies in the
bind-mounted tree, so its empty mount point is made only where git ignores
`config/local.json` (the `config` package's convention); otherwise `up` refuses
and says so. `{{env.prefix}}` is
`ae_<project>_<slot>`, unique per environment on this machine.

## `host_keys`

```yaml
host_keys: [deploy]
```

Every service not listed starts without `build.secrets`, `build.ssh`, a bind mount
of a `.ssh` folder or of the SSH agent's socket, and `SSH_AUTH_SOCK`: an
environment of a tree has no reason to carry the developer's keys. List a service
here only when its running container needs them.

## `data`

```yaml
data:
  server: { engine: postgres, container: shop-postgres, user: postgres, password_secret: DB_ROOT_PASSWORD, template: shop_template }
  databases: [ { name: main, replaces: db } ]
  caches: [redis]
  class: synthetic
```

- `server`: a running database server (postgres or mysql) shared by every
  environment; each environment gets its own database in it, made from
  `template`. The server joins each environment's networks.
- `databases[].replaces`: a Compose service the database stands in for; it is left
  out of the model.
- `caches`: services that stay one container per environment.
- `class`: `synthetic` or `real`. Undeclared counts as `real` when shared: a
  typed confirmation per share and a 30-minute share clock.

## `links`

```yaml
links:
  - { from: web, to: api, probe: "wget -q -O- http://api/health", timeout: 60 }
```

`reachable` only after every probe exited 0 from inside its `from` service (and
the gateway answered). A broken link is named in `status` and makes the
environment `degraded`.

## `checks`

```yaml
checks:
  - { path: /, status: 200, text: "shop-web", timeout: 10 }
  - { path: /api/health, text: "ok" }
  - { path: /admin, status: [302], location: /login }
  - { path: /beta, status: 200, required: false }
```

Each check asks one path behind a gateway route, from this machine, once the
environment is reachable; the checks run in parallel, each within its `timeout`
(seconds, 1 to 300, default 10). An answer that says "not yet" — none at all, or
a 502, 503 or 504 the check does not list in `status` — is asked again once a
second until the timeout ends (a service still starting behind a gateway that
already answers); the last answer decides.

| Key | Default | Meaning |
|---|---|---|
| `path` | — | A path behind one of `gateway.routes`. |
| `status` | `[200]` | The status codes that pass. A redirect passes only when its code is listed. |
| `text` | none | Text the body must contain: a marker only the right service prints, so a 200 from the wrong service fails. |
| `location` | none | With a listed 3xx: where the redirect must point (a path prefix, or a URL prefix). |
| `required` | `true` | A required check that fails makes the environment `degraded`; an optional one is only shown. |

Without `checks` an environment is reachable and "not checked" (`verified: null`);
it still starts.

## `dev_servers.<name>.marker`

```yaml
dev_servers:
  assets: { paths: [resources/js], services: [vite], marker: /build/marker.json }
```

A path behind the gateway where the asset build wrote the commit and time it was
built from (JSON `{ "commit": "…", "builtAt": "…" }` or `commit=…` / `time=…`
lines). It is read once per start while the dev server is `built`, and `status`
says when the assets are older than the tree. In `watch` nothing is read and
nothing restarts.

## `actions` — named actions

```yaml
actions:
  test:    { service: app, command: [vendor/bin/phpunit], description: The test suite }
  migrate: { service: app, command: "php artisan migrate --force", mode: run }
```

`agent-environment run <env> test` runs the command in the environment's own
containers (`docker compose … exec -T app vendor/bin/phpunit`) and exits with its
code; `--json` gives the code and the output. An agent reaches the same through
MCP (`actions_list`, `environment_run`), so it never needs the project's own
`make test` or `npm test`, which would reach the main stack instead. Nothing is
written into the project's tree for this.

| Key | Required | Default | Meaning |
|---|---|---|---|
| `service` | yes (not for `shell`) | — | The Compose service the command runs in. |
| `command` | yes (not for `shell`) | `sh` for `shell` | A list, or one line split at spaces (no shell quoting). |
| `mode` | no | `exec` | `exec`: in the running container. `run`: a new one-off container of the service (`compose run --rm --no-deps`), for a step that must not share the running one. |
| `description` | no | none | One line, at most 200 characters, shown in `actions`, the window and to agents. |

A name is lowercase letters, digits, `-` and `_`, starting with a letter. Two
actions are built in and may be declared to replace them: `logs [<service>]`
(the containers' logs) and `shell [<service>]` (an interactive shell on your
terminal, by default in the first gateway route's service; never over MCP or in
the window). Only `logs` and `shell` take a service on the command line.

The same idea in other stacks (the command is the project's own, unchanged):

```yaml
actions:                                   # Node
  test:    { service: web, command: [npm, test] }
  migrate: { service: web, command: [npx, prisma, migrate, deploy] }
---
actions:                                   # Python
  test:    { service: api, command: [pytest, -q] }
  migrate: { service: api, command: [python, manage.py, migrate], mode: run }
  shell:   { service: api, command: bash }
```

To remove an action, remove its key; nothing else holds it.

## What the product must read from its environment

For the copy to work at another address (a second environment, a colleague's
browser), the project reads these from env rather than from code:

- addresses the browser uses: relative paths, or built from the request's host;
- allowed origins and a dev server's allowed hosts;
- the session cookie: no fixed domain (host-only), and a name per environment
  (`SESSION_COOKIE: "shop_{{env.slot}}"`), since cookies are scoped by host, not
  port.

`agent-environment doctor` lists each value that does not (`shareReadiness`).
