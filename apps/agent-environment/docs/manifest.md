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
| `links` | no | none | The edges `reachable` proves (below). |
| `checks` | no | none | What a route must answer for the environment to be `verified` (below). |
| `switches` | no | none | Parts that can be switched off; kept in the state now, enforced in roadmap Phase 6. |
| `lifetime` | no | the global setting, else 8h / 7d / 2h | `{ lifetime, retention, share }`: each a duration (`30m`, `8h`, `7d`), an ISO time, or `never` (`never` is refused for `share`). |
| `forbidden_hosts` | no | none | Hosts no rendered value may point at (the main stack's domain, production). |
| `debug_keys` | no | none | Keys that turn debug pages on (`APP_DEBUG`). A share warns while one is on. |

## `repositories`

```yaml
repositories:
  api: { path: ../shop-api, main: true }
  web: { path: ../shop-web }
```

`path` is the main checkout, relative to the manifest. Exactly one is `main`.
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
(seconds, 1 to 300, default 10).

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

## What the product must read from its environment

For the copy to work at another address (a second environment, a colleague's
browser), the project reads these from env rather than from code:

- addresses the browser uses: relative paths, or built from the request's host;
- allowed origins and a dev server's allowed hosts;
- the session cookie: no fixed domain (host-only), and a name per environment
  (`SESSION_COOKIE: "shop_{{env.slot}}"`), since cookies are scoped by host, not
  port.

`agent-environment doctor` lists each value that does not (`shareReadiness`).
