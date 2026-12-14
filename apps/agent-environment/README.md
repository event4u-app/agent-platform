# Agent Environment

A running copy of a project for every tree: one command starts it beside the
others, with its own Compose project, its own database and one gateway on one port
of this machine, for a lifetime you set. A command-line tool with a small window over it
(`gui/`); it works without Agent Nexus and reads none of its stores. Not released yet: the names are
checked first (see the contract § Names).

- [Start](docs/start.md): from a project to an open browser and back.
- [The manifest](docs/manifest.md): every key of `agent-environment.yml`.
- [Why is my environment not ready?](docs/not-ready.md)
- [The contract](docs/contracts/environment.md): the manifest schema, the states,
  the `--json` shapes, sharing and its threat model, the exit codes.

## Commands

```bash
agent-environment init                  # propose agent-environment.yml from the project's files; runs nothing
agent-environment plan                  # what up would start, where and for how long; writes nothing
agent-environment up                    # start the environment of this tree (operation id, then progress)
agent-environment up --for 4h --detach  # a lifetime, and return after the operation id
agent-environment status                # every environment with its state and deadline
agent-environment url                   # http://127.0.0.1:<port>/
agent-environment logs shop.main web --tail 100
agent-environment actions               # the named actions of this tree's environment and its address
agent-environment run test              # a named action in the environment's containers; exits with its code
agent-environment run shop.main shell   # a shell in the browser's entry service (a terminal)
agent-environment stop                  # stop; slot, data and address stay
agent-environment start shop.main       # the same address again
agent-environment remove                # containers go, data and slot stay
agent-environment remove --data         # everything goes (a person's act)
agent-environment doctor                # what keeps environments apart; what it does not own
agent-environment sweep                 # stop what ran out, remove what is past its retention, rebuild a lost state
agent-environment share --for 1h        # open it to the network behind a password (a person's act)
agent-environment unshare               # back to 127.0.0.1 only
agent-environment lifetime              # the three clocks of this tree's environment
agent-environment lifetime --extend 1h  # later; --for, --keep and --share-for set a clock
agent-environment settings set clock.lifetime 4h   # a default for environments started from now on
agent-environment url shop.main --read-only         # a reviewer's read: no sweep, nothing written
agent-environment mcp serve             # the MCP server for agents (--read-only: reads alone)
agent-environment switch gps shared     # a switch, a part with its own stack, or a dev server
agent-environment up --switch worker=on # a switch's state from this start on
agent-environment reset                 # a fresh copy of the template (a person's act)
agent-environment repair web            # recreate one part; the others and the data stay
agent-environment caches --remove       # the shared npm/pnpm/yarn/composer download caches
agent-environment home                  # where the home is, every store in it and how to delete it
agent-environment project               # the environment repository above this folder and its members
agent-environment project init --write  # propose its project section from a folder of checkouts
agent-environment setup                 # clone the missing members, fetch the clean present ones
agent-environment setup --undo          # remove only what setup cloned and holds nothing local
agent-environment project pin           # pin the repository's folder again after you moved it (setup pins it first)
agent-environment project unpin         # drop that pin (a person's act)
agent-environment profile set ~/profiles/shop.yml  # run this folder from a manifest kept outside the project
agent-environment profile list          # the folders mapped to a profile, and which applies here
agent-environment profile unset         # remove this folder's mapping (the file stays)
agent-environment help
```

`agent-env` is the same command. Every command takes `--json`.

## How it works

An environment is the pair (project, tree), named `<project>.<tree>`. The
manifest, `agent-environment.yml`, sits in the project's environment repository
(`<main>-environment` beside the main checkout), in the main checkout, or outside
every repository as a profile the home maps the folder to (`profile set
<manifest> [--folder <dir>]`; [manifest reference](docs/manifest.md)), and says
what Compose cannot: the repositories, the Compose files, the gateway's routes,
the values each service gets, the secret keys, the shared database server and the
links that prove the parts reach each other. It never changes the project: no
tracked file, no file `git status` would show, no request to its maintainers
([What Agent Environment may touch](docs/contracts/environment.md#what-agent-environment-may-touch)).

## Named actions

`agent-environment run [<env>] <action>` runs a command the manifest declares
under `actions:` (`test`, `migrate`, anything you name) in that environment's own
containers, through its own Compose project; `logs` and `shell` are built in.
The exit code is the action's, `--json` adds its output. Agents get the same over
MCP (`actions_list`, `environment_run`, never a shell), so nobody needs the
project's own `make test`, which would reach the main stack. Agent Environment
writes nothing into the project's tree for it (what the command itself writes
through the bind mounts, `--probe-writes` below lists); to drop an action, remove
its key from the manifest.
See [the manifest § actions](docs/manifest.md#actions--named-actions).

Before building anything for a project's setup, `agent-environment run <action>
--probe-writes` runs it once against copies of the trees and lists every file it
writes there, with the answer for each (a volume per environment, a mounted file,
or a named limit). The tree itself is never mounted for this.

### What ready means

`ready` means three things, and `status` shows each one apart:

- **Sources**: the environment runs the trees asked for. A required repository
  without its tree refuses the start instead of running its main checkout; the
  record names each repository's folder, HEAD and uncommitted work, and what each
  built image was built from.
- **Reachable**: the gateway and every declared link answered.
- **Verified**: every required check the manifest names (`checks`: a path, the
  status codes and a text only the right service prints) passed. Without checks
  the environment is "not checked", never verified. A 404, a 200 from the wrong
  service or an unexpected redirect makes it `degraded`.

## Environment repository

A project's `<project>-environment` repository holds one `agent-environment.yml`
whose `project` section lists the member repositories (where each sits below it,
its remote and branch, which modules carry agent material) and whose `environment`
section is the manifest above without `version` and `project`. Planned in
`agents/roadmaps/road-to-an-environment-repository-per-project.md`.

| Command | Does |
|---|---|
| `project [--dir <dir>]` | finds the environment repository above this folder (past each member's `.git`) and lists its members with their state; reads only |
| `project init [--repo [<name>=]<dir>]… [--write [--into <dir>]]` | proposes a project section from a folder of checkouts, their remotes and branches; runs nothing |
| `project init --update [--write --expect <version>]` | shows the members an existing file does not list and what differs on disk; `--write` adds them at the version shown, the rest of the file stays as written (the change is yours to commit) |
| `setup [--with <member>]…` | clones every missing member at its place, fetches clean present ones, never touches one with changes |
| `setup --undo` | removes only what `setup` cloned, and only members with nothing local; names every member it keeps |
| `project pin [--dir <dir>]` | pins the environment repository's folder (device and inode); every read then refuses another folder at its path, or the folder found elsewhere; `setup` pins on its first run; replacing a pin is a person's act |
| `project unpin [--dir <dir>]` | removes that pin, also when the folder is gone (a person's act); `setup --undo` leaves it |

Every command finds the manifest in an environment repository above the folder;
`init` writes into it, and appends the environment section to a file that has
only a project section.

`up` reserves a slot (port 47100 + slot), renders each service's values into the
home, reads the project's Compose model and turns it into one environment's
(`ae-<project>-<slot>`, no published port but the gateway's on 127.0.0.1, no fixed
names, external networks turned into the environment's own with their aliases,
labels on everything), makes the databases
from the template, starts it, and probes every link. It is `ready` only then.

Three clocks keep it from running forever: the lifetime stops it (8 h), the
retention then removes it with its data (7 days), the share clock ends a share
(Phase 8). Fifteen minutes before one strikes, `status --json` carries a warning.
While an environment runs, a small supervisor process sweeps once a minute and
sends a notification when no window shows the warnings; it exits with the last
running environment, so nothing runs in the background when nothing is up. A
lifetime of `never`, and one past the manifest's `lifetime.maximum`, are a
person's act.

Switches leave parts out (a queue worker, a part with its own stack, a dev server)
and say what the others see then; `switch` on a running environment recreates
only the parts whose values changed, and refuses a selection that cannot run. A
dev server watches only when the tree changed the front end; otherwise the
environment runs built assets. Dependencies install into a volume of each
environment from a download cache all of them share. The template is built once
from the seed and again when the seed or the migrations change; every environment
gets its own copy, says whether its data is synthetic or real, sends mail to its
own catcher and outbound requests to a catcher or nowhere.

## Another machine

The same environments can run on a Linux host you reach over your own SSH:

```bash
agent-environment machine add box --ssh <your-ssh-host> --tier rented   # a Host of ~/.ssh/config; no key is stored
agent-environment machine install box                     # Node.js and this package there, a sweep every minute
agent-environment up --for 4h --machine box               # sends the tree by Git, then starts it there
agent-environment machine connect box                     # http://127.0.0.1:<port>/ on this laptop, until Ctrl-C
agent-environment stop --machine box
```

The tree travels as a Git snapshot without history (uncommitted work included, a
`.env` never); the secret keys the manifest names go separately and only those. The
host's own sweep keeps the clocks while the laptop sleeps.

The window does the same: its **Machines** tab adds, installs and uninstalls a
machine and sets the default (uninstalling there never deletes data), the start
dialog asks where, and the overview shows every machine's environments.

To try several setups on one server, `agent-environment machine add s1 --on box
--simulated --memory 4g` adds a simulated machine there: a container with its own
engine, used like any machine; `machine uninstall s1 --data` leaves nothing of it.

A machine has a tier: `own-site` (your company network — `share` works there as on
the laptop), `own-remote` or `rented` (the internet — reach it with `machine connect`);
without `--tier` it is `rented`. `agent-environment settings set machine.default box`
makes the commands on an environment run there without `--machine`;
`--machine local` stays here. `agent-environment status --all-machines` shows every
machine's environments and names a machine that does not answer. Details and the
trust boundary: `docs/contracts/environment.md` § Another machine.

## Where it keeps things

`$EVENT4U_ENVIRONMENT_HOME`, else `~/.event4u/environment/`. Folders 0700, files
0600 on macOS and Linux. Only `environments/<id>/env/*.env` may hold a secret
(and, on a machine, the `.env` of a sent main checkout under `sources/`, with the
keys the manifest names); every other file is scanned first and refused on a hit.

## One writer per Compose project

Never start a stack by hand (`docker compose up`) in a tree that an environment runs
from: two writers on one Compose project undo each other's containers, networks and
volumes. `doctor` reports a Compose project whose working folder is an environment's
tree and that this product did not start (`foreign-writer`); it never touches it.
Start the stack through `agent-environment up`.

## Window and tray

`gui/` is a small window and a tray over the same CLI (`--json`), with the views
Agent Nexus shows too (`packages/environment-ui`). It reads no store; it runs only
the calls in `gui/src-tauri/cli-allowlist.json`. See [`gui/README.md`](gui/README.md),
also for how to remove it.

## Develop

```bash
pnpm --filter @event4u/agent-environment test       # unit and end-to-end tests against a fake engine
pnpm --filter agent-environment-gui test             # the window: views, a stubbed CLI, the allowlist
DOCKER_CONFIG=~/.docker AE_DOCKER_TESTS=1 pnpm --filter @event4u/agent-environment test   # plus one run on the real engine
```

The test runner gives every run a temporary home, so `DOCKER_CONFIG` points the
docker command back at its own configuration (where Compose is installed). The
real-engine tests pull `nginx:alpine`, `busybox` and `mariadb:11`: one starts an
environment through the gateway; the other starts a MariaDB server of its own,
builds a template from a seed container, gives two environments their own copy,
resets one, and removes the server and everything carrying its labels.

## Remove everything

`agent-environment machine uninstall <name> --data` for each machine
(`agent-environment machine list` lists them), then
`agent-environment remove <env> --data` for each environment
(`agent-environment status` lists them; the project's last one also drops its
built templates, and the supervisor exits by itself once none runs), then
`agent-environment caches --remove`, then `agent-environment setup --undo` in each
environment repository (removes the members `setup` cloned that hold nothing local;
a member it keeps stays in its record — commit, push or delete it, then undo
again), then
`rm -rf "$EVENT4U_ENVIRONMENT_HOME"` (default `~/.event4u/environment`;
`agent-environment home` lists what is in it), delete `agent-environment.yml`
where `init` or `project init --write` wrote it (members `--update` added are lines in it: `git checkout -- agent-environment.yml` in the environment repository drops an uncommitted update) if you no longer want it, then
`npm uninstall -g @event4u/agent-environment`.
