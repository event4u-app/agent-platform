# Evidence: an environment on another machine (2026-12-12)

Roadmap `agents/roadmaps/road-to-an-environment-on-another-machine.md`, steps 1.1 and 1.2,
against the real host the owner named — not a stand-in. The stand-in tests
(`apps/agent-environment/tests/machine.test.ts`) pin the laptop's half; this page is the real path.

## The host

The owner's rented Linux server, reached as the SSH alias `hostinger-ac`, named by the owner in
this session:
"hostinger-ac verwenden" <!-- md-language-check: ignore -->
Ubuntu 24.04, x86_64, 8 cores, 31 GiB, Docker 29.9.2 with Compose v5.6.0, account `agent`.

Two steps only a person could take, taken by the owner in their own terminal: adding the
account to the `docker` group (`sudo` asks for a password), and `machine add hostinger --ssh
hostinger-ac` plus `machine install hostinger` (a person's act: it decides which host receives
code and secret keys). Install put Node.js v22.18.0 (pinned checksum) and the package under
`~/.event4u/environment-runtime/`, and one crontab line `… sweep --json … # agent-environment
sweep`. It reported `docker: true`.

## The project

`apps/agent-environment/tests/fixtures/second-project` (a Python visit counter and Redis, fixed
container names and host ports) copied to a scratch folder, made a Git repository with two
commits, `agent-environment init`, one secret named in the manifest (`env.web.secrets:
[DEMO_TOKEN]`), a `.env` holding that key and one more (`OTHER_KEY`), and one untracked file
(`app/untracked-marker.txt`). Every command below ran from that folder **as an agent session**,
so every forwarded call carried the agent marker.

## AC-1 — the same commands as locally

| Step | Command | Result |
|---|---|---|
| start | `up --for 30m --machine hostinger` | sent 1 tree and 1 named secret key; render, model, create, start, probe; `counter.main ready at http://127.0.0.1:47100/` |
| what arrived | on the host | the untracked file is there; the checkout is one parentless snapshot commit; the web container sees `DEMO_TOKEN` and not `OTHER_KEY`; the gateway listens on the host's 127.0.0.1 only |
| reach | `machine connect hostinger counter.main` | `visits 2 …`, `visits 3 …` through `http://127.0.0.1:47100/` on the laptop |
| extend | `lifetime --extend 30m --machine hostinger` | `lifetime 30m (flag)`, new deadline |
| stop | `stop --machine hostinger` | `stopped; slot, data and address stay` |
| start again | `up --for 2m --machine hostinger` | `ready` (after the engine fix below) |
| remove | `remove --machine hostinger` | `counter.main removed`, kept volumes and slot (parked) |
| opening rule | `remove --data --machine hostinger` | refused on the host: `… a person's act; … (AGENT_ENVIRONMENT_FORWARDED_FOR_AGENT is set)`, exit 2 |

## AC-2 — the host keeps the clocks with the laptop out of it

The host's retention default was set to 2 minutes for the run (`settings set clock.retention 2m
--machine hostinger`, unset afterwards), and a fresh environment started with `up --tree demo2
--for 2m --machine hostinger` at 18:37:09 UTC. From then on the laptop ran nothing of the product:
a loop read only the host's state file and `docker ps` / `docker volume ls` every 30 seconds.

| UTC | State on the host |
|---|---|
| 18:37:15 | `ready`; three containers running; volume `ae-counter-1_redis-data` |
| 18:39:19 | `stopped`, "the lifetime ran out at 18:39:07"; retention deadline 18:41:08; containers exited, volume kept |
| 18:42:23 | state file gone; no container, no volume carrying the environment's label |

The same held for the first environment (`counter.main`): its lifetime ran out at 18:31:24 and
the host had it `stopped` at 18:31:38.

## Defects the real path found, fixed in the same change

1. **`docker compose up --no-start` waited for ever** on the second start of an environment: the
   engine's standard input was an open pipe and Compose asked whether to recreate. The `up` held
   for ten minutes until the stuck Compose process was killed. Fixed in `src/engine.ts` (standard
   input closed at once); `tests/engine.test.ts` was red before the fix (hung to its 5 s
   timeout) and green after (157 ms). Repeated on the host: the next start was `ready` in seconds.
2. **`machine connect` left its ssh behind** when ended with SIGTERM, holding the port. Fixed in
   `src/machine.ts` (SIGTERM, SIGHUP and exit end the forward); seen red, then `connect exit=0`
   and no ssh left.

An independent review (another model) of the whole delta found further gaps in the laptop's and
the host's half; each is fixed with a test that was seen red with its guard removed
(`tests/machine.test.ts`), see the contract's § Another machine.

## What is left on the host

`counter.main` parked (removed without data; its retention removes it on 2026-12-19, or a person
runs `agent-environment remove counter.main --data --machine hostinger`). The runtime and the
sweep line stay installed for use; `agent-environment machine uninstall hostinger --data` removes
everything there.
