# Start

Agent Environment starts a running copy of your project for one tree: its own
Compose project, its own data, and one address on this machine. This page takes
a project from nothing to an open browser and back to nothing.

You need Docker with Compose v2 and Node.js 22.18 or newer. The project needs a
Compose file that starts it; nothing in that file has to change.

## 1. Propose a manifest

In the project's main checkout:

```bash
agent-environment init
```

`init` reads the Compose files, the env template (`.env.example` and its
siblings), `package.json` / `composer.json` and a development-container file. It
runs nothing. It writes `agent-environment.yml` with the source of every line
(`# from: compose.yaml:4`) and a list of what it could not decide at the end. When
the project has an environment repository (`<checkout>-environment` beside the
checkout), the file goes there.

Read the list at the end. The usual open points:

- **`links`** — which service calls which, and a command that proves it from
  inside the caller. Without links, `ready` means only that the gateway answered.
- **`data.class`** — `synthetic` (made-up data) or `real` (a copy of customer
  data). Until it is set, sharing treats the environment as `real`.
- **secrets** — keys the services need from the main checkout's `.env`. Name them
  under `env.<service>.secrets`; the values are never copied into the manifest.

The full list of keys is in [the manifest reference](manifest.md).

## 2. See what it would do

```bash
agent-environment plan
```

The names, the port, the folder each repository runs from, the databases and the
lifetime. It writes nothing. `agent-environment doctor` lists what in the Compose
files keeps two copies from running side by side; the overlay handles most of it
(fixed names and published ports are dropped), and doctor says which rows are
handled and which need a change.

## 3. Start it

```bash
agent-environment up --for 4h
```

`up` prints an operation id, then each step: render, model, create, data, start,
probe. It ends with `ready at http://127.0.0.1:<port>/`, or with the edge that did
not answer ([why it is not ready](not-ready.md)). Open the address.

From a tree at `<checkout>/.worktrees/<name>`, the same command starts a second
copy named `<project>.<name>` on the next port. Each copy has its own database,
cache and files.

## 4. While it runs

```bash
agent-environment status               # every environment, its state and deadline
agent-environment logs <env> web --tail 100
agent-environment stop                 # stop; data and address stay
agent-environment start <env>          # the same address again
```

When the lifetime runs out, the environment stops and keeps its data and address.
Seven days later (the retention), it is removed with its data. Every command runs
that check first.

## 5. Show it to a colleague (optional)

```bash
agent-environment share --for 1h
```

Only a person can share, at a terminal or in a window; an agent session is refused. The address
becomes reachable on this machine's network address, behind a user (`ae`) and a
password printed once. Your own browser keeps using `127.0.0.1` without a
password. The share ends at its deadline, at `stop`, or with
`agent-environment unshare`.

It is plain HTTP: pages and the password travel unencrypted on the network, and
browser features that need a secure context do not work for the colleague. For an
environment whose data is `real` (or undeclared), `share` asks you to type its
name and ends after 30 minutes by default. A window confirms it in its own dialog
instead: it shows what `agent-environment share --preview` answers (the data
class, the address and the exact end time), and only the act you confirmed there
runs, once. A window never shares on every interface, and a share it confirms
needs at least a minute left. `doctor` lists what the product must
read from its environment for a colleague's browser to work (relative addresses,
a session cookie name per environment, no fixed cookie domain).

## 6. Remove it

```bash
agent-environment remove               # containers go; data and slot stay
agent-environment remove --data        # everything goes (a person's act)
```

`remove --data` names every container, network, volume, database and file it
deleted. To remove the product itself, see the README's last section.
