# The manifest, `agent-environment.yml`

What Compose cannot say about one environment of a project. The service topology
stays in the project's Compose files; this file adds the repositories, the
entry, the values per environment, the data and the links. An unknown key is
refused, never ignored, so a typo never quietly means "default". The contract's
schema is in [`contracts/environment.md`](contracts/environment.md) § The
manifest; this page explains each key.

Where it is found: `--manifest <file>`, else in the current folder or one above,
else in `<checkout>-environment/` beside the main checkout. `agent-environment
init` proposes one.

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
| `links` | no | none | The edges `ready` proves (below). |
| `switches` | no | none | Parts that can be switched off; kept in the state now, enforced in roadmap Phase 6. |
| `lifetime` | no | the global setting, else 8h / 7d / 2h | `{ lifetime, retention, share }`: each a duration (`30m`, `8h`, `7d`), an ISO time, or `never` (`never` is refused for `share`). |
| `forbidden_hosts` | no | none | Hosts no rendered value may point at (the main stack's domain, production). |
| `debug_keys` | no | none | Keys that turn debug pages on (`APP_DEBUG`). A share warns while one is on. |
| `actions` | no | `logs` and `shell` built in | Named actions run in the environment's containers: `agent-environment run <env> <name>` (below). |

## `repositories`

```yaml
repositories:
  api: { path: ../shop-api, main: true }
  web: { path: ../shop-web }
```

`path` is the main checkout, relative to the manifest. Exactly one is `main`.
For a tree name, each repository runs from `--tree <repo>=<dir>`, else
`<path>/.worktrees/<tree>` when it exists, else its main checkout.

## `compose`

```yaml
compose:
  repository: api            # whose folder holds the files; default the manifest's folder
  files: [compose.yml]       # in order, as docker compose -f
  env:                       # values for the files' own ${VAR}; an env spec (below)
    values: { TAG: latest }
```

The files are read with `docker compose config --no-interpolate` and turned into
one environment's model: no published port but the gateway's, no fixed names, no
external networks, `restart: "no"`, ownership labels on everything.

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
    deliver: environment     # default; or { file: <path in the tree> }
```

The template, then `values` over it, then `secrets` (read by the product from the
main checkout's `.env`; the values reach only the rendered files in the home). A
value pointing at another stack on this machine (loopback with another port,
`host.docker.internal`, a `forbidden_hosts` entry) is refused. A file delivery
carries no secrets.

Placeholders: `{{env.id}}`, `{{env.project}}`, `{{env.tree}}`, `{{env.slot}}`,
`{{env.port}}`, `{{env.url}}`, `{{env.compose_project}}`,
`{{db.<name>.name|host|port}}`, `{{switch.<name>}}`.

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

`ready` only after every probe exited 0 from inside its `from` service (and the
gateway answered). A broken link is named in `status` and makes the environment
`degraded`.

## `actions` — named actions

```yaml
actions:
  test:    { service: app, command: [vendor/bin/phpunit], description: The test suite }
  migrate: { service: app, command: "php artisan migrate --force", mode: run }
```

`agent-environment run <env> test` runs the command in the environment's own
containers (`docker compose … exec -T app vendor/bin/phpunit`) and exits with its
code; `--json` gives the code and the output. An agent reaches the same through
MCP (`environment_howto`, `environment_run`), so it never needs the project's own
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
