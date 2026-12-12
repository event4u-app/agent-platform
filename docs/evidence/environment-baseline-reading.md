# Environment baseline reading (Phase 0 of `road-to-an-environment-every-tree-can-start`)

Taken on 2026-12-12 on the owner's machine: container engine 29.8.2 in a Linux VM with
**15.66 GiB** of memory and 18 CPUs, overlay storage, volumes on **btrfs**. Every later number in
the roadmap that names a default or a threshold cites this page.

## Method and honesty

- Everything created for the reading lived under a scratch folder outside every repository and
  ran as Compose projects `ae-phase0-1` and `ae-phase0-2` (plus one helper volume and one helper
  network with the same prefix). All of it was removed at the end (`down -v`, then a check that
  no container, volume or network with the prefix or label remains). No existing container,
  volume, network or image was changed, and no file in a Galawork repository was written: both
  repositories were mounted **read-only**.
- No `.env` value was read. Env values were written from the `.env.example` key names and the
  Compose files; the one secret-shaped value (the application key) was generated per environment,
  passed through the shell and deleted with the environments.
- All data was synthetic: the API's tracked schema dump, the tracked schema-only customer fixture
  (287 tables, no rows) and the project's own seeders (fixed development password). The
  data-copy timings use a database generated for this reading.
- **Measured** means run and timed here. **Inferred** means read from configuration or code and
  not run. Each finding says which.
- One machine, one run per number, a warm image cache. Treat the numbers as an order of
  magnitude, not a benchmark.

## 0.1 What runs now (measured, listed only)

Galawork's own Compose projects are the API, web and gps repositories (plus two unrelated
Galawork repositories with their own projects). Everything below belongs to none of them.

**Galawork-shaped instances built by hand** (all on the one shared external network):

| Instance | Containers | Age | State | Published ports |
|---|---|---|---|---|
| A (newest feature) | API PHP, API web server, web PHP, web web server, web dev server | 1 day | running | 2 |
| B (auth feature) | API PHP ×2, API web server, web PHP, web web server, web dev server, plus 2 replaced copies | 3–6 days | 6 running, 2 exited | 2 |
| C (older ticket) | API PHP, web PHP, 2 web servers | 19 days | exited | 2 |
| D (older ticket) | API PHP | 9 days | exited | 0 |
| E (an API copy) | API PHP | 7 months | created, never started | 0 |
| F | a testing database, unlabelled, with its own named volume | 33 days | exited | 0 |
| G | a development-container for the JavaScript repository | 18 days | exited | 0 |

Several of these carry the Compose labels of the main API or web project without being one of
its services, so `docker compose ps` of the main project does not show them and `down` of a
hand-built instance cannot find them. Four of the web servers carry no label at all.

**Containers of other projects:** 23 (five projects; 7 to 11 months old except one at 2 months),
all exited.

**Volumes:** 68 in total. 20 anonymous (16 used by no container), 16 named volumes used by no
container (dependency caches, one container-in-container store, three per-checkout copies of one
other project, a scratch node-modules pair from 18 days ago).

**Networks:** 17. Only the shared external network has members (24 containers); 13 user
networks have no member, among them both Galawork projects' own default networks.

**Disk:** images 107.6 GB (65.8 GB reclaimable), build cache 49.5 GB (25.6 GB), volumes 26.3 GB.

**Exposure found on the way (measured).** The main stacks publish their database, cache and
web ports on **all interfaces**, not loopback: the web database (with a fixed root password
written in its Compose file), the API database and its testing database, the API cache, the gps
databases, both web servers, both mail catchers, and the hand-built instances' web servers. From
a container on a separate network the host's LAN address answered on the web database port and
on port 80. Wherever these databases hold production dumps (S10), they are reachable from the
company network today. This is a `doctor` row (2.9) and needs the owner's attention independent
of this roadmap.

## 0.2 One environment by hand (measured: done)

One Compose file in the scratch folder starts one complete Galawork environment from the
existing images: database, cache, API PHP, API queue worker (Horizon), API web server, web PHP,
web web server and a gateway. No container names, no external network, `restart: "no"`, every
part labelled, and **one** published port: the gateway on loopback, routing by path.

Gateway routes that worked:

| Path | Goes to | Why |
|---|---|---|
| `/_api/…` (prefix stripped) | API web server | the web part owns `/api/` itself (below) |
| `/up` | API web server | the API's health address |
| everything else | web web server | pages, assets, the web's internal `/api/` |

Result: the login page renders through the gateway; a login (API login, then the web's session
handover, the way the login page does it) lands on the planning page; the API's health address
answers 200; the queue worker starts and takes jobs. The `/frontend` dev server and the web dev
server were **not** run (below, 0.4 and 0.6).

What it took, as the handover list for the project:

**G1 — one Compose file for one environment**

1. The two repositories reach each other by service name over one shared external network
   (the API names the web database host, the web names the API web server and the API database).
   One environment needs both repositories' services in one Compose project, or a network per
   environment that both join. The manifest must say which services form one environment.
2. Fixed host ports on nearly every service (12 in the two files), several on all interfaces.
   The overlay strips them.
3. `restart: unless-stopped` everywhere. The overlay sets `"no"`.
4. The API Compose file requires `env_file: .env` in the tree (not optional): a fresh tree
   without a copied `.env` does not start, and a copied one brings the main checkout's values.
5. Both files require a Compose secret file named by a variable (an SSH key) and mount `~/.ssh`
   into every PHP container. Not needed at runtime; the overlay must drop both.
6. The images are built with a registry token as a build argument. An environment can only use
   images already built locally; it must never build.
7. The web project runs a restarter that mounts the container engine's socket. Not per
   environment.
8. Writable paths sit in the tree: the API's `storage/`, `bootstrap/cache/`, its file storage
   (default under a dot-folder in the tree), the shell history of the API console (also in that
   dot-folder; with a read-only tree its output is silently swallowed until `HOME` points
   elsewhere), the web's private file storage, the mail catcher's database, and the web dev
   server's build manifest. With the tree mounted read-only and a volume per environment on
   each of these, API, queue worker and web ran unchanged — except the console, which needed
   `HOME` set.
9. The xdebug twins of both PHP services double the PHP containers. With both routing targets
   pointed at the plain PHP container, nothing broke. A switch, off by default.
10. Grafana, Loki, the PDF service and both mail catchers are not needed for an environment to
    start. Switches, off by default.

**G2 — addresses, origins, cookies**

1. **Path collision.** The web's own internal API lives at `/api/…` on the web origin; the
   Laravel API's routes also start with `/api/…`. On one origin they cannot both have `/api/`.
   Placing the Laravel API under `/_api/` at the gateway works **without a code change**,
   because in the local environment the browser's API address comes from a runtime variable
   (it was set to the relative `/_api`). Outside the local and review environments that address
   is baked in at build time.
2. **Hard-coded local shortcut.** When the request host contains `localhost` and no tenant is
   forced, the web connects to a hard-coded database host, user, password and database name
   instead of asking the API database. Forcing the tenant by variable avoids it; the shortcut
   should go.
3. **One key, two spellings.** The API stores the customer database credentials encrypted with
   its application key (`base64:` prefix); the web decrypts them with the same key **without** the
   prefix. The renderer must derive one value from the other. Not a project change, but the
   manifest must be able to say it.
4. **Session cookie names.** The web uses PHP's default session cookie name; the API's name
   comes from a variable. Cookies are scoped by host, not by port, so every environment on
   `127.0.0.1:<port>` shares one web session cookie (0.3). The web needs its session name from
   the environment and PHP's strict session mode on.
5. The API's session cookie domain in the example env is `localhost`; it has to be empty (host
   only) to work on an address.
6. The API's allowed-origin list names fixed hosts and one fixed port. With one origin it is not
   needed: a same-origin login with an origin outside the list succeeded.
7. The `/frontend` dev server's allowed hosts default to the local tenant domain, and its API
   proxy points at the **main** stack's published API port on the host; its embed API address is
   an absolute `localhost` address. All three are variables already; per environment they must
   be the gateway's relative path and the environment's own API.
8. Six calls to `crypto.randomUUID()` without a fallback (one in the web's data-transfer
   confirmation, five in the frontend app's capacity planning). They fail in a non-secure
   context such as plain HTTP on a LAN address (0.7). The project already has the fallback in
   one helper; the others should use it.

**G3 (template database) already exists**: the API schema dump, the schema-only customer
fixture and the seeders make a full synthetic environment (0.5). **G4 (health) already
exists**: the API's `/up` and the web's `/health`.

## 0.3 A second one beside it (measured: done)

The same file started a second environment on the next port. Both ran together.

| Crossing | Test | Result |
|---|---|---|
| Database rows | a marker table with a different row in each API database | **no crossing** |
| Cache keys | a key set through the cache client and through the application's cache in each | **no crossing** (the second environment reads nothing) |
| Queued jobs | a job pushed in environment 1 | **no crossing**: recorded and run only by environment 1's worker |
| Logins, one browser (one cookie jar for both ports) | log into 1, visit 2, log into 2, back to 1 | **one shared cookie, no lost login**: both stay logged in, because the web adopts an unknown session id and each environment stores its session in its own cache |
| Files | a file written in environment 1's storage | **no crossing** |

Every isolation above comes from **separate servers per environment**, not from names. The
login result is luck in two places: the web adopts a session id it did not issue (no strict
mode), and the two caches are separate. With one shared cache — which is what the hand-built
instances of 0.1 run with, by their configuration (inferred) — one browser's logins cross
completely, and so do the queues and caches. Stop rule 1 therefore applies to the session
cookie: G2.4 comes before a phase that shares a cache server between environments.

## 0.4 Weight (measured)

Per service, after a login and a few page views, both environments running together:

| Part | Memory |
|---|---|
| API queue worker (Horizon, local profile: 15 worker processes) | **1.70 GiB** |
| Database server (own per environment, small data) | 151–162 MiB |
| API PHP | 67–70 MiB |
| Web PHP | 31–33 MiB |
| Three web servers (API, web, gateway) | 12–14 MiB each |
| Cache | 6–7 MiB |
| **One environment, built assets** | **≈ 2.05 GiB**; without the queue worker **≈ 0.31 GiB** |

Idle CPU per environment stayed under 3 % of one core (database and queue worker).

Setting `HORIZON_ENV=testing` did **not** shrink the worker set: every queue keeps its default
supervisor. A smaller worker set needs a project change (a small local profile) or the worker
as a switch.

Dev servers were not started in the scratch environments: the web dev server writes its build
manifest into the tree and reads its port from the tree's `.env` file (0.6), so it cannot run on
a read-only tree. Their weight was read from the running hand-built instances, without touching
them: the web dev server **803 MiB** after a compile (one idle one at 112 MiB), the `/frontend`
dev server **253 MiB**. Own dev servers therefore add about **1.05 GiB** per environment.

Start times (images present locally; building them is not possible from an environment, G1.6):

| Step | Time |
|---|---|
| Cold: `up` until every container started | 7.6–8.0 s |
| Cold: until the API health address answers | 7.9–8.4 s |
| Load the customer schema | 3.5–3.9 s |
| API schema, migrations and seed | 2.3–2.5 s |
| **Cold, to a usable environment with data** | **≈ 14.3 s** |
| Warm: `stop` | 11.2 s (PHP and the worker wait out the 10 s grace period) |
| Warm: `start` until a logged-in page answers again | **3.2 s** (data and login survive) |

**Eight side by side, against 15.66 GiB** (the main stacks used about 4.6 GiB at the time):

| Mode per environment | Each | Eight | Fits? |
|---|---|---|---|
| Built assets + queue worker as today | 2.05 GiB | 16.4 GiB | **no** |
| Built assets, queue worker off | 0.31 GiB | 2.5 GiB | yes |
| Built assets, queue worker off, one shared database server | ≈ 0.15 GiB + one server | ≈ 1.4 GiB | yes |
| Own dev servers, queue worker off | ≈ 1.36 GiB | 10.9 GiB | only with the main stacks stopped |
| Own dev servers + queue worker | ≈ 3.1 GiB | 24.8 GiB | no |

## 0.5 Data (measured)

The engine is **MariaDB 11.8**; there is no `CREATE DATABASE … TEMPLATE`. Two sources were
timed: a synthetic database generated for this reading (200 tables, 1 M rows, 353 MB) and the
synthetic customer database the seeders produce (287 tables, 13.5 MB).

| Strategy | 353 MB / 200 tables | 13.5 MB / 287 tables |
|---|---|---|
| Build from seed (schema fixture + migrations + seeders) | — | ≈ 6.4 s |
| Dump piped into restore, same server | 10.9 s | 3.3 s |
| Server-side copy per table (`CREATE … LIKE` + `INSERT … SELECT`, tables only) | 10.0 s | 1.8 s |
| Tablespace export, copy-on-write file copy, import, same server | **≈ 3 s** (prepare 1.2 s + copy under 1 s + import 1.3 s) | not timed |
| Whole data volume, copy-on-write (server stopped), 4.3 GB | **0.9 s** | — |
| Whole data volume, full copy forced, 4.3 GB | 2.6 s | — |

**A copy at volume level is possible on this engine**: the volumes sit on btrfs and
`cp --reflink=always` works inside and across volumes; a server started on the copied volume
answered after 1.2 s. It copies a whole server, though, which fits an own server per
environment, not a database per environment in a shared server. Inside a shared server the fast
path is the tablespace route, which with copy-on-write files was about three times faster than a
dump at 353 MB. The copy itself was not timed apart: it ran inside a fixed 4 s window in which a
second session held the export lock. At today's data size (13.5 MB) every strategy is under 4 s and the simple one is
fast enough.

## 0.6 Env delivery (measured unless noted)

| Service | Container environment alone? | Note |
|---|---|---|
| API PHP and queue worker (Laravel) | **yes** | ran with the tree's `.env` masked by an empty file. Without the mask, Laravel fills every unset key from the tree's `.env` (it never overrides a set one), so a tree with a copied `.env` leaks the main checkout's values into the environment. |
| Web PHP | **yes** | PHP takes the container environment into `$_ENV` here (`variables_order` includes `E`, FPM keeps the environment). The web also loads the tree's `.env` without overriding set keys — same mask needed. |
| API and web web servers | **yes** | templates rendered from container environment at start. |
| Web dev server | **no — needs a file** (inferred) | reads its port from the parsed `.env` file directly and bakes `.env` values into the bundle from the file only; writes its build manifest into the tree. |
| `/frontend` dev server | yes for its own settings (inferred) | variables from the container environment win over the tracked development file; its dependency install needs two registry tokens (named secret keys). |
| Database, cache | yes | |

So Phase 2's renderer can deliver container environment for everything except the web dev
server; that one needs the marked file in its tree (2.3's file fallback) and a writable tree.

## 0.7 A second device (substitute; no second device was used)

**A real second device was not used.** The closest substitute that could be run: a container on
a separate network reached the gateway by the host's LAN address and port.

Measured:

- With the gateway bound to loopback, the LAN address refused the connection. The default is
  safe.
- Bound for under a minute to the LAN address (synthetic data only): the gateway answered; the
  login page built every absolute address from the request's host and port (the LAN address),
  the API login and the web session handover worked, the session cookie was host-only and not
  `Secure`, and the logged-in page redirected to the LAN address.
- The environment's database and cache ports did not answer from the network (they publish
  none). The main stack's did (0.1).

Inferred from the configuration, for a real browser on another device:

- **Addresses:** fine with the relative API path (G2.1); broken with the example's absolute
  `localhost:<port>` API address (it would reach the colleague's own machine).
- **Origins:** not needed on one origin.
- **Cookies:** host-only, plain HTTP: they work. Two shared environments on one address share
  the web session cookie (G2.4).
- **Host check:** the web dev server allows every host; the `/frontend` dev server allows only
  the local tenant domain until its allowed hosts come from the environment (G2.7).
- **Secure context:** plain HTTP on a LAN address is not a secure context. The six unguarded
  `crypto.randomUUID()` calls fail there (G2.8); anything else needing a secure context
  (clipboard, service worker, geolocation) was not found in the two front ends by a search.
- Both web servers send a long-lived HSTS header; browsers ignore it over plain HTTP, so it does
  not break sharing by address, but it would pin HTTPS for a host name served once over HTTPS.

## Recommendations

**Engine memory (OQ-6).** 16 GiB carries eight environments only with the queue worker off by
default; then eight take about 2.5 GiB (own database each) or 1.4 GiB (shared server), beside the
main stacks. With own dev servers in every environment, 16 GiB is exactly full. Recommend
**raising the engine to 24 GiB** (the machine has 128 GiB) and keeping the queue worker a switch:
that leaves room for eight environments with dev servers in about half of them, the main stacks
and a build.

**Dev-server mode default (6.3).** **Built assets by default; own dev servers only for a part
whose tree changed the front end.** Built assets cost 0 MiB extra and run on a read-only tree;
an own web dev server costs about 0.8 GiB, needs a writable tree and a file in it, and its
compile is the slowest step.

**Data strategy (D10 / 7.2).** **D10 holds**: one shared database server with a database per
environment, made by the simple strategy (dump into restore, or server-side copy) from a
template built once from the seed — under 4 s at today's size. **7.2 is not needed now.** If the
data grows by an order of magnitude, the fast path on this engine is tablespace import with
copy-on-write files (inside the shared server); a whole-volume copy fits only an own server per
environment.

**Do eight fit (stop rule 3)?** **Yes, on this machine, under conditions**: queue worker off by
default (or a small worker profile, a project change), built assets by default, and either a
shared database server or an engine above 16 GiB. Stop rule 3 does **not** fire; Phase 10.1
stays deferred. The rule fires if the owner wants the full local worker set in every environment.

**Before Phase 2.** The exposure in 0.1 (databases published on all interfaces) is outside this
roadmap but should be raised with the owner now. G2.4 (session cookie name and strict mode)
comes before anything that shares a cache server between environments (stop rule 1).
