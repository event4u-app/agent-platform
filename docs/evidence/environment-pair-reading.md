# Two environments side by side — reading page

Evidence for `agents/roadmaps/road-to-two-environments-side-by-side.md`. Read from
2026-12-13 on, at `origin/main` 7d977ae265 plus the branch `feat/two-environments-side-by-side`.
Paths are relative to `apps/agent-environment/` unless they say otherwise. The owner's own
project is called "consumer" here; nothing on this page names it otherwise.

Where it ran: the owner's Mac (Apple silicon, OrbStack, engine 29.8.2, 18 CPUs, 16 GiB for the
engine) for the first readings; `ubuntu-latest` GitHub runners for the CI job
(`PL:.github/workflows/environment-engine.yml`).

## Phase 0 — the fixture projects

| Fixture | Folder | What it carries |
|---|---|---|
| Project A, "notes" | `tests/fixtures/project-a` | nginx frontend, PostgREST API, Postgres that sets itself up once on an empty volume (`db/init`), a worker that marks each queued job with the container that ran it; fixed names and host ports. Two broken variants: `compose.variant-404.yaml` (the API answers 404 at `/health`) and `compose.variant-wrong-service.yaml` (a copy of the frontend answers 200 in the API's place). |
| Project B, "shop" | `tests/fixtures/project-b` + `tests/fixtures/project-b-shared` | two repositories (the shared module is cloned into `modules/shared`, which the shop ignores), fixed names and host ports, an external test network created outside the stack plus a private network, the alias `backend` on the external network, a local config file (`config/local.ini`, ignored, copied from its example), a nested start command, two builds, a dev server that reloads on change (`node --watch`) and proxies `/api/` to `http://backend:8080`, PHP with its default session cookie. |

Neither fixture carries anything for Agent Environment. The driver (`tests/pair.ts`) copies a
fixture into a temporary folder as a git repository, adds linked worktrees at
`.worktrees/<tree>` (ignored through `info/exclude`, as a developer would), writes the manifest
into a profile folder outside the project (`up --manifest`), and creates the external test
network and the decoy main stack itself. The fingerprint (`tests/tree-fingerprint.ts`) records
every path of a checkout, ignored and untracked files included, with type, mode, content hash
or link target, plus a linked worktree's git directory and the shared hooks, config, index and
`info/exclude`; `tests/tree-fingerprint.test.ts` proves it notices each kind of change.

The tests (`AE_DOCKER_TESTS=1`): `tests/pair-project-a.test.ts`, `tests/pair-project-b.test.ts`.
A defect that is reproduced but not yet fixed runs as a `todo` case: it executes, its failure
is printed, and it does not fail the run; the lane that fixes it removes the `todo`.

## Phase 1 — faults found on the first starts (R2)

Each fault gets a wrapper answer or a named limit, never a change to the project.

| # | Fault | Where it shows | Answer |
|---|---|---|---|
| F1 | A Compose file that carries a connection string with its password (project A's `PGRST_DB_URI`, a Postgres URL with user and password in it) stops `up` at the model step: the overlay store refuses a credential (`write to environment.overlay refused: secret-found (db-connection-uri)`). Real projects carry such strings for their local database. | `src/environment.ts:389` writes the overlay through the secret guard | **Wrapper answer, today:** name the key in the manifest (`env.<service>.values` or `.secrets`); the overlay then leaves the key out (`src/compose.ts`, `envKeys`) and the value reaches only the rendered env file, a store that may hold secrets. The driver's manifest for A does this. Hint for `init`: propose this entry when the model carries such a value. |
| F2 | The nested module's bind mount (`./modules/shared`) resolves below the shop's worktree, where the module is not checked out (the shop ignores it); the engine creates `.worktrees/a/modules/shared` as an empty folder **inside the shop's tree**, and the backend sees no module. On Linux the folder is created **as root**: the developer cannot delete it from their own tree without root (the CI job's first run failed on exactly that, `EACCES` on cleanup). | fingerprint of project B (`0.3` todo); the backend's `shared: null` (`0.4` todo) | **Fix owed:** `road-to-environments-that-leave-the-project-untouched` 2.1. The case is wider than U5 as first written: with `compose.repository` set, the model is read from the outer repository's *tree*, so the source is below no main checkout and `retarget` (`src/compose.ts:83`) never sees it; the fix must map a source below the outer tree to the nested repository's tree by its relative place, not only sources below a main checkout. Until then: a named limit — a nested repository's mounts in a tree run come from the outer tree. |
| F3 | The alias `backend` on the external network is gone: the frontend lands on `default`, the backend on `private` only, `wget http://backend:8080` from the frontend answers `bad address` and the dev server's `/api/` proxy answers 502. | `0.4` todo | **Fix owed:** untouched 2.2 (U6, reproduced here on the real engine). |
| F4 | On the owner's Mac (OrbStack) a container of an environment reaches a container of another stack **by its address** on a network the environment is not on (names and aliases do not resolve). | `0.4` decoy test, address case | **Named limit:** a desktop engine routes between bridge networks; on Linux the engine isolates them (the CI job asserts it). A network of its own keeps an environment's names apart everywhere and its addresses apart on Linux only. |
| F5 | `remove --data` leaves the images Compose built for the environment (`ae-<project>-<slot>-<service>`, one per built service and slot). | project B after `remove --data` | **Named limit** for now (the README says "everything goes"); the driver removes them. Recorded for 2.5's leftovers column; an answer belongs to the product roadmap's removal rules. |
| F6 | Two broken variants of project A come up `ready`: the gateway probe accepts any answer below 500 (`src/probe.ts:21`), so a 404 at the API's path and a 200 from the wrong service both pass. | `0.1` todo cases | **Fix owed:** `road-to-an-environment-that-says-what-it-runs` 2.2–2.3 (`verified`). The driver's own check (`api/health` must return the notes API's row) tells them apart today. |
| F7 | A second start of an environment with a data server fails at `create` on the real engine (`network ae-<project>-<slot>_default has active endpoints`): the network's labels carry the lifetime's deadline, which every start sets anew, so Compose makes the network again; the database server joined by the start before (a stop leaves it joined, and so does a start cut off after the data step) keeps it in use. Found by 1.4 (a start cut off during and right after a MariaDB copy); `stop` → `start` failed the same way. The FakeEngine does not model networks, so 1.2's cases could not show it. | `AE:tests/cut-real-engine.test.ts` | **Fixed (1.4):** every start lets the database servers (the manifest's and the record's) and the main-stack joins leave each network Compose makes again before it creates (as `remove` does before `down`); the data step and `syncJoins` join them again, a failed create joins exactly those again at once, and a join is recorded before it is made (`AE:src/environment.ts` `runUp`, pinned on the FakeEngine in `AE:tests/resume-repair.test.ts`). |

What held on the first starts: project A's database set itself up exactly once on an empty
volume (`setup_runs = 1`), kept its data over `stop` → `start` and over `remove` → `up` (the
volume stays), and nothing in the checkout, its worktree or the shared git directory changed
during the run or after `remove --data`. A value pointing at the decoy main stack's host
(`forbidden_hosts: [shop-php]`) is refused before anything starts, and the environment does not
resolve the decoy's name or alias.

## 2.1 — Inventory: what the shared-engine mode cannot keep as written

Taken before untouched 2.1–2.2 landed, on purpose: K2 put the inventory first. Each row says
whether its verdict changes once those fixes land. Fixture B's `local.ini` is provided by the
driver, as a developer copies it from the example; it is listed because the project needs it.

**A security point found here, held by `road-to-environments-that-leave-the-project-untouched`
1.4:** today's overlay passes `~/.ssh` binds, Compose secret files and an engine-socket mount
through unchanged. In a shared engine a socket-mounting service sees and can restart every
container of every environment and of the main stack; a `~/.ssh` bind hands the person's keys to
each environment. Until 1.4 lands the manifest must leave such services out.

Read only. AE = Agent Environment. In consumer names and keys the product prefix is written `consumer`. Line numbers are `apps/agent-environment/src/compose.ts`
(`overlay()` 113-207, `retarget()` 83-90, `checkDependencyMounts()` 222-239, `checkOverlay()` 242-260).
Written against the code as it stands; "U5" and "U6" are the not-yet-landed fixes of
`road-to-environments-that-leave-the-project-untouched` 2.1 (one tree per path) and 2.2
(external networks become per-environment networks, aliases kept).

What the overlay does to every service, for reference: drops `container_name` (144), `ports` (145),
`external_links` (146) and a `deploy.restart_policy` (147), sets `restart: "no"` (148), adds ownership
labels (149), drops dependencies on replaced or left-out services (150-153), removes external networks
from services and from the model (129-130, 154-160; a service left with none goes to `default`),
retargets bind sources (161) and build contexts (174), renames/labels own networks and volumes
(131-135, 183-188), refuses `network_mode: host` (143), refuses a bind of a main checkout's
`node_modules`/`vendor`/`.pnpm-store` (190, 222-239). It does NOT touch: `network_mode: service:|container:`,
`extends` (already resolved by `compose config`), `profiles`, `pid`/`ipc`, `devices`, `privileged`,
`cap_add`, `links`, `secrets`, `env_file` paths, `extra_hosts`, `build.dockerfile` / `additional_contexts`,
absolute or `~` bind sources outside a main checkout, socket mounts.

### 2.1 Fixture A (`project-a`)

| Feature | Where | AE today | Verdict |
|---|---|---|---|
| Fixed container names (web, api, db, worker) | `project-a/compose.yaml:8,15,27,38` | Dropped (144). Nothing addresses them: services meet by service name (`db`, line 17/41); the names appear only as page text and a SQL literal | kept by the overlay |
| Published host ports 8080, 3000, 5432 | `compose.yaml:9-10,21-22,31-32` | Dropped (145); the gateway is the only published port (199) | kept by the overlay |
| Named volume `db-data` | `compose.yaml:34,49-50` | Name/labels rewritten per environment (183-188) | kept by the overlay |
| Bind mounts inside the repository (`./web/site`, `./db/init`, `./worker`) | `compose.yaml:12,35,46` | Retargeted to the tree (161) | kept by the overlay |
| `depends_on` list form | `compose.yaml:23-24,47-48` | Kept; filtered only for replaced/left-out services (150-153) | kept |
| Variant override files (image and volumes of `api` replaced) | `compose.variant-404.yaml`, `compose.variant-wrong-service.yaml` | Merged by `compose config` before the overlay is built (273); the overlay sees one model | kept |
| Engine socket, host network, shared volumes, external networks, setup containers, `extends`, `profiles`, `pid`/`ipc`, absolute/`~` binds, `links`, secrets, `devices`/`privileged`/`cap_add` | none present | n/a | not present |

Gaps in A: 0.

### 2.1 Fixture B (`project-b`)

| Feature | Where | AE today | Verdict |
|---|---|---|---|
| Fixed container names (php, node) | `project-b/compose.yaml:9,25` | Dropped (144). Not used for addressing (`BACKEND_URL` uses the alias) | kept by the overlay |
| Published host ports 8081, 5173 | `compose.yaml:11-12,28-29` | Dropped (145) | kept by the overlay |
| External network `shared`, with the name from `${SHOP_SHARED_NETWORK:-shop-shared}` | `compose.yaml:36-38` | Removed from the model (129-130) and from both services (154-155) | **gap today**; kept by the overlay after untouched 2.2 (a per-environment network). The `docker network create shop-shared` step of the README is then not needed |
| Alias `backend` on the external network (node reaches php at `http://backend:8080`) | `compose.yaml:18-21,27` | Lost: `php` still has `private`, so its networks are not empty and `default` is not added (156); `node` falls to `default`; the two no longer share a network (measured, U6) | **gap today** (measured); kept by the overlay after untouched 2.2 |
| Private network (`private`) | `compose.yaml:22,39` | Name dropped, labels added (131-135) | kept by the overlay |
| Nested repository `./modules/shared` (checked out at `modules/shared` as its own repository), bind mounted in both services | `compose.yaml:17,32` | `retarget` (83-90) walks the repositories in key order and takes the first match; the path is mounted from the shop's own tree, where the module is not checked out; the engine creates empty mount-point folders inside the shop's worktree (measured, U5) | **gap today** (measured); kept by the overlay after untouched 2.1. Open: a tree for the module must exist as a repository tree |
| Bind mounts inside the repository (`./php/public`, `./bin`, `./node`) | `compose.yaml:14-15,31` | Retargeted (161) | kept by the overlay |
| Local config file `./config/local.ini` bind mounted, file not in the repository (only `local.ini.example` is) | `compose.yaml:16`; `config/local.ini.example` | Retargeted to the tree, where the file does not exist unless the manifest renders it; the engine would create a directory at that path | **gap** unless the manifest provides the file; not a shared-engine limit, a missing-input problem (the same in any mode) |
| Build contexts `./php`, `./node` | `compose.yaml:8,24` | Retargeted (174) | kept by the overlay |
| Nested start command `cd /srv/app && ./bin/start.sh` | `compose.yaml:10` | Untouched; the script is mounted from the tree | kept |
| Engine socket, host network, shared named volumes, setup containers, `extends`, `profiles`, `pid`/`ipc`, `links`, secrets, `devices`/`privileged`/`cap_add` | none present | n/a | not present |

Gaps in B: 3 today (external network, alias `backend`, nested repository), all expected to close with
untouched 2.1 and 2.2; plus 1 input gap (`local.ini`).

### 2.1 Consumer (`consumer-api`, `consumer-web`)

Two Compose files, one per repository, joined by one external network that both name. Neither file has
`container_name`, `network_mode`, `extends`, `profiles`, `links`, `external_links`, `devices`,
`privileged`, `cap_add`, `pid` or `ipc`. Neither Makefile starts containers with `docker run`; they
call `docker compose` and `exec` into services. Cross-references between the repositories are by
service name.

| Feature | Where | AE today | Verdict |
|---|---|---|---|
| Engine socket mounted read-only into a restarter (watches `autoheal` labels, restarts unhealthy containers) | `consumer-web/docker-compose.yml:213-224` (comment at 210-212) | Not touched by the overlay. In a shared engine the restarter sees every container of every environment and of the main stack and may restart them. The container also does nothing the overlay needs (restart is set to "no", 148) | **gap** in shared-engine mode (baseline G1.7: "not per environment"). The manifest must leave this service out; the services lose auto-restart. In a nested engine it would only see its own environment: kept |
| `network_mode` | none | n/a | not present |
| External network `consumer` named in both files, every service on it | `consumer-api/docker-compose.yml:12-13,167-168,244-247`; `consumer-web/docker-compose.yml:11-12,226-229` | Removed (129-130); services with no other network go to `default` (156-160). Because both repositories use only this network, no alias is lost | kept by the overlay for the network itself. Not verified: both files must be one Compose project (baseline G1.1) so their services share `default`; `readModel` accepts several files (273) but resolves relative paths against one `--project-directory`, so two repositories' files in one project is untested |
| Cross-repository service names (web reaches the API web server and the API database by name; API reaches the web database by name) | `consumer-web` env example keys `CONSUMER_API_URL`, `API_DB_HOST`; `consumer-api` env example key `CUSTOMER_DB_HOST` | Names are service names, kept as long as one project holds both | kept by the overlay, only with the point above |
| Service names that are not in either file (API env example names a `consumer-socket` service) | `consumer-api` env example key `SOCKET_API_BASE_URI` | Nothing provides it; no overlay step names it | **gap** (input): not provided in any mode; belongs in the manifest's effects or is left unused |
| Published host ports: api nginx 8002, api db 3309, db-testing 3319, valkey 6380, mail 8027, gotenberg 3010, grafana 3000, loki 3100; web webpack `${REACT_APP_PORT}`, nginx 80, db 3306, valkey 6379, mail 8026 | `consumer-api/docker-compose.yml:86,107,137,146,157,171,183,209`; `consumer-web/docker-compose.yml:57,157,184,193,202` | Dropped (145) | kept by the overlay |
| Port the web dev server proxies to on the machine: `host.docker.internal:8002` with `host-gateway` | `consumer-web/docker-compose.yml:97-99` | Not touched. It points at the main stack's published API port, not the environment's API (baseline G2.7) | **gap** in either engine mode unless the value comes from the environment (the variable already exists) |
| Restart `unless-stopped` | `consumer-api/docker-compose.yml:16,169`; `consumer-web/docker-compose.yml:13,59,110,217` | `restart: "no"` (148) | kept by the overlay |
| Bind of the whole repository (`./:/var/www/html`), config files, `.storage` folders | api 37-39,60-62,81-82,102,129,152-153,186-188,211; web 35-37,55,137-139,163-165,182,201 | Retargeted to the tree (161) | kept by the overlay |
| Writable paths inside the tree, with the tree read-only | baseline G1.8 | Not an overlay step | kept only with a volume per path (manifest); measured as workable in baseline 0.2 |
| Host bind outside the repository: `~/.ssh` into three PHP services | `consumer-api/docker-compose.yml:41,64,234` | Not retargeted (not under a main checkout); `compose config` makes it an absolute path of the host user. The container reads the user's SSH keys | **gap** (also a security point): not needed at runtime (baseline G1.5); the manifest must drop the mount. In a nested engine it would see the main container's home, not the user's: kept (and empty) |
| Host bind outside the repository: sibling folder `${JAVASCRIPT_MONOREPO_PATH:-../javascript}` (a repository of its own) mounted read-write at `/workspace` | `consumer-web/docker-compose.yml:102` | Retargeted only if that repository is listed in the manifest's trees (83-90); otherwise it is the user's main checkout, writable from every environment (its dependencies are volumes, 104-108, so the 190 check does not fire) | **gap** unless that repository is a tree of the environment; a second repository needs its own tree (untouched 2.1 for nested) |
| Compose secret files named by a variable (`user_ssh_key`) | `consumer-api/docker-compose.yml:44-45,249-251`; `consumer-web/docker-compose.yml:231-233` | Not touched; the file must exist at the path or Compose refuses | **gap** (input): baseline G1.5 says the overlay must drop it; today it does not |
| `env_file: .env` (required) in the API tree | `consumer-api/docker-compose.yml:14-15` | Kept; the path is not retargeted (175-180 only appends a file), so it resolves to the project directory's `.env` | **gap** (input): baseline G1.4: a tree without a copied `.env` does not start; a copied one carries the main checkout's values. The renderer must supply it |
| Optional `.frontend.env` | `consumer-web/docker-compose.yml:29-31,47-49,81-83,154-156` | `required: false` kept | kept |
| Build with a registry token as build argument | `consumer-api/docker-compose.yml:33,55,227`; `consumer-web/docker-compose.yml:19,133` | `build` is kept; contexts retargeted (174). The token comes from an environment variable of the caller | **gap**: baseline G1.6: an environment can only use images already built; it must never build. Same in nested mode (a nested engine has no image cache of the main engine, so the images must be loaded) |
| Image shared by two services, `image: ...-php-dev:latest` with `build` | `consumer-api/docker-compose.yml:26,220` | The image tag is a global name in the engine. Two environments on one engine share the tag; the second build overwrites the first | **gap** in shared-engine mode if environments build; none if they only use prebuilt images |
| Named volumes (api db, grafana data, loki data; web frontend `node_modules` x5; `consumer-web-db` with `external: false`) | `consumer-api/docker-compose.yml:253-256`; `consumer-web/docker-compose.yml:235-242` | Names and labels per environment (183-188). `external: false` is falsy, so it is treated as own (185) | kept by the overlay |
| Setup steps that start containers | Makefiles (`make start` = `up -d`, then `exec -d ... horizon`) | Not a feature of the Compose files. `make start` in the API starts the queue worker by `exec` into an already running container, besides the `consumer-api-horizon` service | kept (an environment starts the service); the `exec` form is not needed |
| Service `labels` read by other tools: `proxy.hostname`, `autoheal` | `consumer-api/docker-compose.yml:18-19`; `consumer-web/docker-compose.yml:60-61,111-112` | Kept and merged with ownership labels (149). Whatever on the machine reads `proxy.hostname` (a host proxy outside the files, not found in the repositories) would see every environment | not determinable from the repositories; named as a check for 2.2 |
| Healthcheck on the vite server with a `host` header carrying the local tenant name | `consumer-web/docker-compose.yml:114-122` | Kept | kept |
| `server_name` values in the nginx templates | `consumer-api/.docker/nginx/templates-local/default.conf.template:76`; `consumer-web/.docker/nginx/templates-local/default.conf.template:109` | Not an overlay concern | see baseline G2 (addresses and hosts) |

Counts for the consumer: gaps in shared-engine mode that need a manifest or a source step (not the
engine): 7 (socket restarter, `~/.ssh`, sibling repository bind, secret files, `.env`, host-gateway
proxy address, `consumer-socket` name). Build/image-tag gaps: 2 (build never, shared image tag).
One unverified point: two repositories' files in one Compose project.

### 2.1 Gaps the engine spike (2.2) could close

- Socket-mounting restarter: in a nested engine it sees only its own environment (consumer).
- `~/.ssh` host bind: in a nested engine it resolves inside the main container (consumer; still better dropped).
- Shared image tag between environments that build: each nested engine has its own image store (consumer).
- The external network and alias `backend` (fixture B): kept with no overlay rewrite at all, since the
  original network inside the main container's engine is the environment's own. This closes U6 for the
  nested mode, but untouched 2.2 closes it for the shared mode anyway.
- Nested repository mount (U5): the engine sees the unmodified tree if the whole tree is mounted into
  the main container; untouched 2.1 closes it for the shared mode.
- Fixed container names, published ports and `unless-stopped`: no longer need rewriting (but the
  published ports still need a way to the gateway).

### 2.1 Gaps no mode closes

- Registry-token builds: an environment needs prebuilt images in both modes (consumer, baseline G1.6).
- Required `.env`, secret files named by variables, `local.ini` (fixture B): inputs the environment
  must provide; no engine mode creates them.
- The web dev server's proxy address to the main stack's published port (`host.docker.internal:8002`
  plus `host-gateway`): in a nested engine `host-gateway` is the main container's gateway; the value
  must still come from the environment (baseline G2.7).
- The service name `consumer-socket` that nothing in the two files provides.
- The sibling repository bind: it must be a tree of the environment (or read-only), in any mode.
- Hard-coded local database shortcut, session cookie names and absolute origins (baseline G2.2, G2.4,
  G2.7): behaviour of the project, not of the Compose files.

### 2.1 Cross-reference to `docs/evidence/environment-baseline-reading.md`

The consumer rows agree with § G1 (items 1-10) and § G2 (2, 4, 7); nothing here contradicts them.
New beyond those lists: the image tag shared by two services when more than one environment builds;
the sibling repository bind at `/workspace`; the `consumer-socket` name; and that today's overlay does
not drop the `~/.ssh` mount or the secret files (G1.5 says the overlay "must", `compose.ts` does not).

## 2.2 — the engine spike, declared before it runs

Declared on 2026-12-13, committed before the first run (council K2: pass and fail are fixed
before results exist).

- **Mode under test:** separate main containers — one privileged container per environment
  with its own container engine inside, the machine model's simulated machine
  (`src/machine.ts` `SIM_CREATE_SH`, `SIM_DOCKERFILE`, image `ae-sim-base:2`, removed with
  `SIM_DESTROY_SH`). Created on the owner's Mac's engine with the same scripts, not on a rented
  host.
- **Time-box:** three working days from the first run. A criterion still open at the end is a
  fail, not a "nearly".
- **Subjects:** fixture project B and the consumer project, both unchanged: their Compose files
  run as their READMEs say, from a copy of the checkout inside the main container.
- **Pass = all of:**
  - **P1** the unmodified Compose files start inside the nested engine;
  - **P2** the services reach each other (project B: the dev server's `/api/` reaches the
    backend by its alias on the external network; consumer: the frontend reaches its API);
  - **P3** two such main containers run at the same time with identical inner container names
    and identical inner ports;
  - **P4** removing main container A leaves B answering;
  - **P5** memory is read at the main container's cgroup (the outer container's
    `memory.current`) and is not 0 B while the stack runs;
  - **P6** teardown leaves nothing on the host: no container, volume or network labelled
    `dev.event4u.environment.simulated` for the spike's names.
- **Fail = any criterion not met in the time-box, or a subject that needs a change to its
  files to pass.**

### 2.2 — result so far (2026-12-13, first run of the time-box)

Run: `AE_ENGINE_SPIKE=1 node --test dist-test/tests/pair-engine-spike.test.js`
(`tests/pair-engine-spike.test.ts`), on the owner's Mac, two simulated machines created with the
machine model's own `SIM_CREATE_SH` (`--memory 3g`), project B copied into each unchanged and
started as its README says (`docker network create shop-shared`, `docker compose up -d --build`).

| Criterion | Project B | Reading |
|---|---|---|
| P1 unmodified Compose file starts | **pass** | 40 s and 42 s to `up -d --build`, cold (both machines pull and build their own images) |
| P2 services reach each other | **pass** | the dev server's `/api/` answers from `shop-php` through the alias `backend` on the external network, and the nested module is the shared repository's own checkout (`shared 1.0`) — the two defects F2/F3 of the shared-engine mode do not arise, since nothing is rewritten |
| P3 identical inner names and ports | **pass** | both machines list `shop-php 0.0.0.0:8081->8080`, `shop-node 0.0.0.0:5173->5173` |
| P4 removing A leaves B | **pass** | `SIM_DESTROY_SH` on A; B's `/api/` answers |
| P5 memory at the main container's cgroup | **pass** | `memory.current` 310 MiB and 397 MiB, `memory.peak` 492 MiB and 556 MiB (the build); `docker stats` of the main container 193 MiB / 174 MiB; the stack itself inside: 48 MiB and 33 MiB. The inner engine's own disk: 343 MiB per machine (its own images) |
| P6 teardown leaves nothing | **pass** | no container, volume or network labelled for the spike's names. The first run did not assert the base image; the test now does, and it refuses to run on an engine that already has simulated machines or an `ae-sim-base` image (the teardown removes every `ae-sim-base` tag with the last machine) |
| Consumer subject | **not run** | its images are built with a registry token as a build argument, it needs its required `.env` and an SSH key file named by a Compose secret (inventory § 2.1): inputs only the owner holds, on the owner's machine. Copying them into a test container is not this lane's to do |

**Verdict: not yet decided.** Project B passes P1–P6; the declaration names two subjects, so the
spike passes only when the consumer run passes too, inside the time-box (until 2026-12-16). Read
already: in this mode the per-environment cost is dominated by the inner engine — about 300 MiB
of memory and 343 MiB of disk per main container before the project's own stack (≈ 40 MiB here)
— which is what 2.3 must weigh against the shared engine's fidelity gaps.

## 2.4 — the matrix, automated

`tests/pair-matrix.test.ts` (`AE_DOCKER_TESTS=1`, in the CI job beside the fixtures): two
environments of one project, A and B, from two worktrees of one checkout.

| Row | Fixture | Today |
|---|---|---|
| routes: frontend and API answer in both | A | pass |
| test data with its own markers | A | pass: a note written in A is only in A and the other way round |
| a job from A runs once, in A | A | pass: `runs = 1`, `done_by` is A's worker container, B's queue never has it |
| a change only in A's tree shows only in A (edit, delete, rename) | A | pass: through the bind-mounted tree, no restart |
| a switch off → on → off | A | pass: A's worker leaves and comes back, B's runs throughout |
| restart (stop, start) | A | pass: data kept, B answers while A is stopped |
| `remove A` while B runs | A | pass: nothing of A is left, B answers with its data |
| connections: browser → web, browser → API, API → database, worker → database | A | pass |
| connections: dev server → API, browser → web → login | B | dev server → API is F3 (U6, `todo` in `pair-project-b.test.ts`); the login row is the next line |
| two logins in **one** browser context at the same time | B | **`todo`**, fails: both environments are `127.0.0.1` with different ports, a browser keeps one `PHPSESSID` for the host, and the second login (which issues a new session id, as frameworks do) replaces the first. Owed by untouched 3.2 (a cookie name per environment by a mounted setting) or the room file's host names |
| logout in A leaves B | B | in one context: **`todo`**, asserted only together with the row above (alice was logged in, her logout ends her session alone). With a context per environment: pass (A logged in, A's logout ends A's session, B stays) |
| a hand-started copy beside B is reported by the collision check | A | **`todo`**: a container started by hand on B's network with B's alias `api`; the case needs one `doctor --json` finding naming a collision, the alias `api` and B's network; there is none yet (untouched 3.3) |
| one deliberately wrong connection fails `verified` | A | **`todo`** in `pair-project-a.test.ts`: project A's two variants are the wrong connections; the case needs `verified: false` in `up --json`, and `verified` does not exist yet (truth file 2.2) |
| queue | A | the jobs table and its worker (the job row above) |
| cache, files, mail connections | — | **missing**: neither fixture has these parts yet, so step 2.4 stays open |

Found on the way: with PHP's defaults (`session.use_strict_mode` off, no new id on login) two
logins in one context **do** hold — the second environment adopts the first one's unknown session
id and keeps its own store under it. A fixture that logs in without a new session id would hide
the collision; project B's login issues a new id, as a framework does.

## 2.5 — measurement rules, and the first ten paired runs

The rules are code: `tests/pair-measure.ts` (what a run records, the alternating order, the
summary: median and maximum per value, machines never pooled, no percentile) with its own test
`tests/pair-measure.test.ts`; `tests/pair-measure-run.test.ts` runs them
(`AE_PAIR_MEASURE=<file.jsonl> AE_PAIR_RUNS=10 AE_PAIR_PROFILES=notes[,shop]`). Each line
records machine, engine and its limit, base load (load average, running containers), profile,
commit per repository, image IDs per service, data class, cold or warm, seconds to `ready`,
memory peak of the environment's containers (sampled with `docker stats` during the start),
disk delta (`docker system df`, which reports in rounded units) and leftovers after
`remove --data` by kind, built images included.

**`ready`, not `verified`:** the roadmap asks for time to `verified`, which does not exist yet
(truth file 2.2); every record names this (`readyMeaning`). When `verified` lands, the same runs
are repeated with it.

Runs: profiles `notes` (project A) and `shop` (project B), ten pairs each in alternating order,
on the owner's Mac (OrbStack 29.8.2, 18 CPUs / 15.7 GiB for the engine) **under heavy foreign
load**: the owner's own stacks ran (25 other containers) and other work shared the machine (load
average 46 at the first `notes` start, 33 at the first `shop` start). The numbers describe that
machine in that state, not a quiet one. Records:
`PL:docs/evidence/environment-pair-runs-2026-12-13.jsonl`. Memory and leftovers count one
environment's own containers and images only (a first run had summed both environments of a pair
for the second start; it was discarded after the independent review).

| Value, per start | `notes` median | `notes` max | `shop` median | `shop` max |
|---|---|---|---|---|
| seconds to `ready` | 9.7 | 17.2 (the cold first start) | 3.5 | 18.2 (cold: both images built) |
| memory peak of one environment | 69 MiB | 73 MiB | 46 MiB | 47 MiB |
| disk delta (`docker system df`, rounded) | 51 MB | 51 MB | 1 MB | 100 MB (the build) |
| leftovers after `remove --data` | 0 | 0 | 2 | 2 (its two built images, F5) |

By order (median seconds to `ready`): `notes` 8.2 / 8.1 for the first start of a pair, 9.9 / 11.0
for the second; `shop` 2.5 / 3.0 first, 5.0 / 3.6 second. The second environment of a pair
starts slower in three of four orders. A Linux machine is not measured yet (step 2.6 asks for two
machines).
