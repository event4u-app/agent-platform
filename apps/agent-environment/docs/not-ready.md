# Why is my environment not ready?

An environment is `ready` only after every declared link answered from inside
its caller and the gateway answered from this machine. Anything else ends in one
of three states, each with a `reason`:

```bash
agent-environment status <env>            # state, reason, every link
agent-environment status <env> --services # plus each container's state
agent-environment logs <env> <service> --tail 200
```

## `failed`: a step stopped

The reason starts with the step that stopped (`render:`, `model:`, `create:`,
`data:`, `start:`, `probe:`).

| Reason starts with | Usual cause | What to do |
|---|---|---|
| `render: env.<svc>: <KEY> points at …` | a value reaches another stack on this machine (loopback with another port, `host.docker.internal`, a forbidden host) | give it a placeholder (`{{env.url}}`, a service name) or a relative address |
| `render: … the secret <KEY> is not set` | the manifest names a secret the main checkout's `.env` lacks | add it to that `.env` (it stays there) |
| `render: … cannot be read` | the template path is wrong for this tree | check `env.<svc>.template` and `repository` |
| `model: reading the Compose files failed` | Compose itself refuses the files | run the `docker compose config` line from the message in the checkout |
| `model: … not isolated` | a published port, fixed name or missing label survived | report it; the overlay should have removed it |
| `model: … no service …` | a route, link or env entry names a service the files do not have | fix the name in the manifest |
| `create:` / `start:` | an image is missing (environments never build), a port is taken, the engine is out of memory | `docker images`; `agent-environment doctor`; raise the engine's memory |
| `data:` | the shared database server is not running or the template database does not exist | start the main stack's server; build the template |

Exit code 5 everywhere means the container engine does not answer: start Docker.

## `degraded`: it runs, an edge did not answer

The reason names the edge: `broken: web → api` or `this machine → gateway`.

- **A link** ran its `probe` from inside `from` and it did not exit 0 within
  `timeout`. `logs <env> <to>` shows whether the target started; a slow start
  needs a longer `timeout`. A probe command missing from the image (`wget` in a
  slim image) fails the same way: use a tool the image has.
- **The gateway** did not answer `http://127.0.0.1:<port>/`. Check that the route's
  `service` and `port` are the container port the service listens on, not a host
  port from the Compose file.

`agent-environment up` again re-renders, recreates what changed and probes again.
When one part is stuck (the edge's target crashed or hangs), `agent-environment repair
<env> <service>` recreates that part alone and probes again; the other parts and the
data stay.

A start that was cut off (the terminal closed, the machine slept) ends `failed` once
anything reads it. `agent-environment up` again continues it from its record: same
slot and address, no database copied twice; a copy that was cut off is checked
first and kept or copied again with the reason in the `data` step.

## `stopped` or `parked`

- `stopped`: by hand, or the lifetime ran out (`status` shows when it will be
  removed). `agent-environment start <env>` brings it back on the same address.
- `parked`: `remove` without `--data`. Data and slot stay; `up` makes it again.

## It is ready, but the page is wrong

- **It shows another environment's login, or logs you out of one:** two
  environments on one host share a session cookie. Give each a name
  (`SESSION_COOKIE: "<project>_{{env.slot}}"`); `doctor` lists it as
  `default-session-cookie`.
- **Links go to `localhost:<other port>` or a fixed domain:** an absolute address
  in a template or in code; `doctor` lists template values as `absolute-address`.
- **A colleague on a share gets a blank page or errors:** see the share's notices.
  Plain HTTP is not a secure context; `crypto.randomUUID()` and the clipboard do
  not work there. `doctor` checks the share's address and the firewall
  (`shares`, `firewall`).

## Where to look next

`agent-environment doctor` lists what in the Compose files keeps environments
apart, what the manifest leaves open (`undecided`), what a share needs
(`shareReadiness`) and what on the engine this product does not own, an alias two Compose projects share
on one network (`alias-collision`) and a Compose project started by hand in an
environment's tree (`foreign-writer`).
