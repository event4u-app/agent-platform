# MCP convention

How every MCP server of this repository looks from a host: Agent Nexus, Agent
Switch, Agent Space, Agent Environment and agent-config. One server per product, started by the host over stdio
(`road-to-one-session-behind-every-door.md` S-D9). There is no aggregate server.

`tests/contract/mcp-conformance.test.mjs` holds each server to this page: it
starts the server, reads its answers and parses the tool register and the
protocol list below. A table here that the test reads is marked *(read by the
test)*; change it and the test changes with it.

**Tiers are not a sandbox.** An agent that has a shell can call the product's
CLI directly. A tier limits what the MCP door offers; it does not limit what the
agent behind it can do by other means.

## Server

| Item | Rule |
|---|---|
| Start | `<product> mcp serve` — the host spawns it as a child, as the same user. No port, nothing listening, no token. |
| Transport | JSON-RPC 2.0, one message per line on stdin and stdout. |
| stdout | JSON-RPC messages only. Logs, warnings and boot lines go to stderr. A stray line on stdout breaks every host. |
| Notifications | answered with nothing (`notifications/initialized`, `notifications/cancelled`). |
| Unknown method | error `-32601`. Unparseable line: error `-32700` with `id: null`. |
| `serverInfo` | `name` and `version`. Nexus and Switch both send `name: "agent-switch"`: it is the server key agent-config writes into `.mcp.json` (link contract 1, `road-to-nexus-beside-switch.md` 3.2). Agent Space sends `name: "agent-space"`, Agent Environment `name: "agent-environment"`. |
| Capabilities | `tools` with `listChanged: false`. No prompts, resources or tasks on the product servers until the host matrix (step 0.2) shows hosts use them. |
| Switched off | the product's "Let agent-config connect" setting ships off and a person turns it on (`<product> link on`, or Settings › Protection; an earlier "off" is kept, an earlier "on" from before this default must be turned on again). While it is off, the server still answers `initialize`, `tools/list` is empty and a `tools/call` answers `isError: true` with the command that turns it back on. The setting is read on every request. Agent Space has no such link setting; its one switch, `mcp.agent_write`, works the same way for `space_add` alone (§ Agent Space). Agent Environment has none either; `--read-only` at registration serves its reads alone (§ Agent Environment). |
| Streaming | none. A long action returns a handle; `wait` is short-bounded; watching a session stays on the bridge (S-D12). |

## Names

A tool is named `<area>_<verb>`: lowercase ASCII, one underscore, matching
`^[a-z][a-z0-9]*_[a-z][a-z0-9]*$`. The area is the thing the tool reads or
acts on (`session`, `switch`, `limits`); the verb is what it does.

Verbs *(read by the test)*: `get`, `list`, `find`, `read`, `status`, `whoami`, `plan`, `request`, `propose`, `add`, `decide`, `act`, `start`, `wait`, `send`, `answer`, `interrupt`, `end`, `stop`, `pick`, `toggle`, `extend`, `run`, `repair`.

`status`, `whoami` and `plan` are not verbs in the strict sense. They stay
because `link_status`, `session_whoami` and `ship_plan` are names other tools
already call (link contract 1, R10); a new tool takes a real verb. A new verb
enters this list in the same change as the tool that needs it; `run` came with
`environment_run`, `repair` with `environment_repair`. The read an agent asks before it runs a named action is
`actions_list` (area `actions`), not a new verb: `environment_get` already names
another tool (Nexus, the environment a session works in), and `environment_list`
would read as a list of environments (council decision, recorded at step 3.1 of
`road-to-environments-that-leave-the-project-untouched`).

The catalog (S-D11) uses the product as its area: `nexus_find`, `nexus_read`,
`nexus_propose`, `nexus_act`. Each catalog tool carries the annotations of the
strongest verb it can reach, so every annotation stays true.

## Annotations

Every tool carries all four hints, each present and a boolean. An absent hint
falls back to the MCP default, and the defaults are the pessimistic ones
(`destructiveHint: true`, `openWorldHint: true`) or the wrong ones
(`idempotentHint: false` on a read) — so a missing hint is a lie in one
direction or the other, and the conformance test fails it.

| Hint | `true` means | `false` means |
|---|---|---|
| `readOnlyHint` | changes nothing anywhere | may change state; a host asks before calling it |
| `destructiveHint` | may move, rewrite or remove existing state | only adds (a record, a request) or changes nothing |
| `idempotentHint` | a repeat call with the same arguments has no further effect | a repeat call may do more |
| `openWorldHint` | reaches beyond this machine's own state (network, other people's systems) | stays within the product's local state |

Consistency rules (checked):

1. `readOnlyHint: true` ⇒ `destructiveHint: false` and `idempotentHint: true`.
2. The hints fit the tool's tier (next section): tier 0 ⇒ `readOnlyHint: true`;
   tier 0–1 ⇒ `destructiveHint: false`; tier 0–2 ⇒ `openWorldHint: false`.

Hints are what a host may show or use to decide whether to ask. They are not
enforcement: the server enforces the tier at the call (S-D10, step 7.2), because
a host may ignore a hint.

agent-config already derives all four the same way
(`apps/agent-config/src/scripts/mcp_server/annotations.ts`: `ro` → read-only,
non-destructive, idempotent; otherwise from an `effect_shape`).

## Tiers

| Tier | Name | What a tool in it may do |
|---|---|---|
| 0 | read | read state; changes nothing |
| 1 | propose | add a record a person answers in the app or CLI (a request, a proposal); moves nothing by itself |
| 2 | own scope | act on what the calling session owns: its own session, its own account's move, its own tree |
| 3 | everywhere | act on other sessions, accounts, trees |
| never | — | not offered over MCP at any tier, under any setting |

The **never** class (OQ-S5, answer 1): answering approvals (permission
prompts of any agent); accounts (add, remove, log in, log out, rebind a login);
uninstall; mail; remote settings (the SSH door, cloud, bridge exposure) and the
tier settings themselves; repository handover (commit, push, PR, merge — `ship`
over MCP is a plan only, ADR-012 decision 10). If a door could turn its own
switches, the tiers would mean nothing.

Defaults: a private setup offers tiers 0 and 1. Tier 2 is chosen per setup, at
registration. Tier 3 is not on by default anywhere. Cloud hosts (claude.ai,
ChatGPT, others reached through a public endpoint) get no MCP door (deferred
until OQ-S5 and platform O6 change). The tier is chosen at registration and
capped by a setting read on every call (S-D10); lowering the cap acts on a
running server without a restart (step 7.2). Agent Switch has no tier switch
yet: see Known deviations.

### Switches and cap (Agent Nexus)

`agent-nexus mcp serve [--tier 0|1|2|3] [--groups link,sessions,catalog,act,clips,shot] [--read-only] [--scope <folder>]`
(steps 7.1, 7.2). The switches are chosen at registration and fixed for the
server's life:

- **`--tier N`** — the highest tier the server offers. Without it the server
  runs at tier 2: agent-config's link entry (`mcp serve`, link contract 1)
  counts as the per-setup choice of tier 2 for `switch_decide` (audit below,
  recommendation 2), so a server without switches offers exactly what it
  offered before the switches existed. A new entry names its tier:
  `agent-nexus mcp config --host claude|codex|cursor|antigravity|ssh [--tier N] [--groups …]
  [--scope <folder>] [--read-only] [--json]` (step 9.1) prints it for the host,
  at tier 1 unless told otherwise (a private setup offers tiers 0 and 1), and
  writes no file. `--host ssh` prints an `authorized_keys` line with a forced
  command and the client's `ssh -i <key> -T <user@host>` entry (step 9.3).
- **`--groups`** — `link` (the link contract's tools and `ship_plan`; the
  default), `sessions` (the read group, step 7.3), `catalog` (§ Catalog and
  proposals, steps 7.4 and 7.5) and `act` (§ Acting tiers, Phase 8; never a
  default), `clips` (`clip_add` only, step 9.1; never a default) and `shot`
  (`shot_request` only, step 9.2; never a default; § Asking for a
  screenshot). `act` is served beside at most one other group, `clips` and
  `shot` each beside at most two, so `tools/list` stays inside its byte budget
  (§ Budgets); a second server serves the rest.
- **`--read-only`** — only tools with `readOnlyHint: true`, and tier 0 at the
  call: a read-only tool above tier 0 (`session_wait`) is refused too.
- **`--scope <folder>`** — the read group sees only sessions whose folder lies
  inside it (a Codex session's folder is its rollout's `session_meta` folder);
  a session with no known folder is outside. Both sides are compared
  by their real paths (links and junctions resolved; without case on Windows),
  so a folder inside by name that links out is outside. `ship_plan` follows the
  same line: a session (the named one, or this one) whose checkout (the git
  toplevel holding its folder; the folder itself when it is no checkout) is outside
  the scope, or unknown, is refused before any plan is made, and the plan's reached
  checkouts outside the scope are left out of `repositories`. The switch tools
  follow it too, judged before any request is read or opened: a request about a
  session counts when every folder a move of exactly that session uses is inside
  the scope: where its transcript started (a Codex rollout's `session_meta`
  folder) and where its host last recorded it, and the same two of its
  conversation's newest part when a `/clear` followed it (a lookup by its id lands
  there). Any of them unknown, or outside: the request is outside. An account-level request (no session) counts only when it is on the
  caller's own account and the caller is inside the scope — its session's folder,
  or, when its session is unknown (Codex), the folder the host started the server
  in. `switch_list` (with or without `session`, `all`) leaves out every other
  request; `switch_status` and `switch_decide` answer any other id exactly like an
  unknown one (`no switch request <id>`), so an id outside the scope reveals
  nothing; `switch_request` refuses to open one (`… is outside this server's scope
  (--scope)`) and writes nothing. Under `--scope`, `switch_decide` approves only
  a handoff, which writes a brief and moves nothing else. A Claude switch may
  rebind the account's login, which every session on it shares; a Codex takeover
  carries trust settings for the nearest trusted folder above the session and for
  the executor's own folder, either of which may lie outside the scope; an
  account-level request has no session to confine it to. Their approval is
  refused and stays for the person in the app; declining and snoozing stay open.
  An approval given under `--scope` records the scope (`decision.scope`), and the
  executor judges the session against it again right before it moves: a session
  no longer inside it, or whose folder is unknown, is not moved and the request
  ends `failed` with the reason. Without `--scope` they behave as before. The
  scope is resolved exactly once, when it is registered, and never by a check: a
  scope folder later swapped for a link does not move it.

**The cap** is the person's setting in `<state folder>/mcp.json`
(`{ "v": 1, "cap": N }`), written only by `agent-nexus mcp cap 0|1|2|3|off`.
The server reads it on every `tools/list` and every `tools/call`; no file means
no cap, and a file that cannot be read as a cap counts as cap 0. No MCP tool
writes it (the never class).

**At the call** — a host may call a tool it never saw listed, so every
`tools/call` is checked again, in this order: the tool's group is served, the
server is not `--read-only` (or the tool is read-only), the tier the call needs
is within `--tier`, and within the cap. A refusal is `isError: true` with one
sentence naming the switch or the cap (`switch_request needs tier 1; the MCP cap
in Agent Nexus is 0 (agent-nexus mcp cap).`). `switch_decide` needs tier 2 to
approve and tier 1 to decline or snooze, so it is listed from tier 1.

**Own scope.** `switch_decide` decides only the calling session's own
requests: on its account (`session_whoami`) and, when the request names a
session and the caller's is known, on that session. Any other request — and
every request when the caller's account is unknown — is refused with
`isError: true` and stays for the person in the app.

**Reads change nothing.** A tier-0 tool writes no store: an expired switch
request is answered as expired without being rewritten, and `needs_list` leaves
a dead chat's pending file for the CLI and the app to sweep.

**What leaves.** `ship_plan` strips `user:token@` and any query or fragment
from every URL in its answer. A switch request's `outcome.detail` (a child
command's last line) stays a string (link contract 1) but is masked and cut to
4,000 characters like a foreign field; every foreign field is masked with the
store guard's patterns, and withheld when the guard does not work.

**Agent Switch too.** Agent Switch has no switches and no cap, but its
`switch_decide`, `switch_list`, `switch_status` and `switch_request` follow
the three paragraphs above: own scope only, reads that write nothing, and
`outcome.detail` masked and cut to 4,000 characters. In both products a request
id names a file in the requests folder only (`[A-Za-z0-9_-]`, at most 64
characters); any other id is answered as an unknown request.

`agent-nexus mcp status [--json]` shows the cap, the switches of the servers
that called in the last 24 hours (read from their audit lines; a server with
no call yet is not seen) and that day's counts.

### Catalog and proposals (Agent Nexus)

**Catalog (7.4).** `nexus_find` searches the read verbs by words and returns
each one's name, tier, one line and argument schema; `nexus_read` calls one by
its exact name with its arguments and answers `{ name, result }`, the result as
the tool itself returns it (foreign fields stay marked). Its dispatch table is
built only from tools at tier 0 with `readOnlyHint: true` and
`destructiveHint: false`, looked up by the exact name — no case folding, no
trimming — so no writing, acting or never-class tool is reachable through it by
any spelling. It never widens the door: a verb of a group the server does not
serve is refused, and the read tools apply `--scope` themselves. Besides the
main read tools the catalog holds `mcp_status` (the cap, recent servers and
counts; no arguments or answers), `projects_list` (projects roadmap 3.5;
group `sessions`), `environment_get` (environment roadmap Nexus 5.2; group
`sessions`) and `capacity_status` (spawn roadmap 3.8; group `link`: the
machine verdict of `docs/contracts/machine-capacity.md`, no session text), none
of which is a main tool. A verb that answers later (`capacity_status` takes a
reading) is answered by `nexus_read` once it has. `projects_list` answers
the stored projects that are not archived: `id`, `name` (the person's text,
marked foreign with source `project:<id>`), `pinned`, and each member's
`path`, `kind` and `main`. It names no path outside the members, no remote and
no setting; under `--scope` only the members inside it, and a project with none
there is left out. `environment_get` names the Agent Environment a session
works in — the one whose part is the session's folder or holds it — from one
read-only `agent-environment status --json --read-only`: `{ session, installed,
environment: { id, state, url, statusCommand } | null, start }`. `url` is a
loopback address (the root of its port) or null, `state` one of the product's six or `unknown`, `statusCommand` is
`agent-environment status <id> --json --read-only` (no sweep: following it changes nothing); no secret name, share or bind address, database or
folder leaves. With `collisions: true` it also reads `agent-environment doctor --collisions --json` in the session's folder (untouched roadmap 3.3) and adds `collisions: { check: on|off|null, found[{ alias, network, projects[], services[] }] } | null` — the service names another Compose project or a hand-started container answers to on one of the environment's networks; `off` when the project's manifest says `doctor: { collisions: false }`, null when it could not be read; not asked, nothing is read. `installed: false` without Agent Environment; a reading that
fails is an error naming its reason (`timeout`, `failed`, `contract`,
`not-json`), never the product's output. A session outside `--scope`, unknown,
or with no known folder answers `no session <ref>` alike. `start` says that
starting, stopping, extending or toggling it is Agent Environment's own server
(`agent-environment mcp serve`, run in the session's folder; § Agent
Environment) and that sharing, removing and a lifetime of never are the
person's: Nexus has no acting environment tool.

**Proposals (7.5).** `nexus_propose` (tier 1) records a proposal and does
nothing else: `kind: "start"` with `cwd` (an absolute folder inside `--scope`),
`account` (optional, `provider/name`) and `prompt`, or `kind: "message"` with
`session` (a session inside `--scope`) and `text`. The text is the caller's:
at most 4,000 characters (refused, never cut), no control characters, and a
credential refuses the proposal (the store guard). At most 20 wait at once. It
appears under "Needs you" (`needs`, `needs --json`: kind `proposal`, `origin:
"mcp"`, `client` = the caller's `clientInfo.name`, which the client chooses —
never proof of who it is; `proposal` carries the id and what is proposed: a
start's `cwd`, `account` (null: the default) and `text`, a message's `session`
and `text`). The person decides in the app (the item's Accept or Decline under
"Needs you", which runs `needs accept|decline <id> --json`; no "always") or in
the CLI (`agent-nexus needs accept|decline <id>`); accept runs the ordinary path once — a start as `host
start` with the prompt, a message as `send` (a chat's turn is labelled input
mode `mcp`; a hosted terminal carries no label, as with `send`) — and records
the outcome; decline runs nothing. No MCP tool decides a proposal
(`proposal_decide` is in the never class). The caller polls `proposal_get`:
`pending`, `accepted` (with `outcome`), `declined` or `expired` — a proposal
nobody answered in 24 hours expires and is never carried out. Store: Agent
Nexus `<state folder>/mcp/proposals/<id>.json` (store `mcp-proposals`), pruned
seven days after it was answered or expired.

### Asking for a screenshot (Agent Nexus, step 9.2)

`shot_request` (tier 1, group `shot`; `readOnlyHint: false`,
`destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`)
asks the person for a screenshot and does nothing else. Its one argument is
`reason`: what the picture should show.

- **Bound to the caller's own session.** The session is the one
  `session_whoami` resolves (the environment — for a chat, the variable its
  bridge sets — and the parent process, never an argument). No session resolves → refused. The session must have a chat
  composer that attaches images, which today is a Claude session open in an
  Agent Nexus chat: its input lease is held, fresh, by the chat bridge. Any
  other session → refused (`no-composer`). The environment only names a
  session, and any process can set it, so the caller is also bound to that
  chat by its process tree: the lease's bridge must be this server's own
  grandparent (bridge → `claude` → `mcp serve`). Another chat's bridge, or an
  ancestry that cannot be read → refused (`not-bound`). The caller's `clientInfo.name` is kept as `client`,
  secondary information only; the item is labelled by the session.
- **The answer path is the person's own Send.** The ask shows under "Needs
  you" (`needs --json`: kind `shot`, `session` the bound session, `origin:
  "mcp"`, `client`, `shot: { id, reason }`) only in that session's tile, with
  a title and warning the app writes and the reason quoted. The person picks
  the file in that session's composer, sees it and presses Send; the picture
  then goes to that session's provider like any message they send. The app
  closes the ask with `needs shot <id> answered`, or the person dismisses it
  (`needs shot <id> dismiss`); the first decision counts.
- **Nothing returns over MCP.** The tool answers one sentence (`Asked. If the
  person sends a picture it arrives as their next message in this session. Do
  not poll; …`): no id, no path, nothing image-shaped. There is no `shot_get`
  (never class) and no clip is read (O8 untouched). `needs_list` never lists a
  `shot` item (the read path leaves them out before the queue is built), so
  neither the reason, the session, the id nor the ask's leaving can be read
  over MCP; the ask is shown only by the app and the CLI's `needs`.
- **Limits.** `reason`: trimmed, 1 to 300 characters, one line, no control
  character, no `://` and no `](`, and a credential refuses the ask (the store
  guard). One ask waits per session; after a dismiss the same session waits
  ten minutes; at most 20 wait at once. An ask ends 24 hours after it was made
  (computed on read, never written), and leaves the queue as soon as its
  session's chat is no longer open.
- **The ancestry binding has a platform limit.** The parent of a process is
  read with `ps -o ppid=` on macOS and Linux (two-second timeout). On Windows,
  and whenever the lookup fails, no ask is bound, so every ask there is
  refused `not-bound`. An agent that starts its MCP servers through a wrapper
  process (a shell between `claude` and `mcp serve`) is refused the same way.
- **A context clear carries the answer to its successor.** When a clear is
  running as the person presses Send, the message (picture included) goes to
  the clear's successor in the same chat tile: same account, same
  conversation, a new session id. The ask itself leaves with the session it
  was made in (review finding H1; deliberately unchanged).
- **Re-checked on read.** The store is a file any local process can write, so
  every read applies every rule again: a file whose name and id differ, whose
  reason breaks a rule, whose state is not `pending`, which expired, which is
  dated more than five minutes ahead, or whose session is unknown, ended or
  not the account's is not shown. A session shows at most one ask, its oldest.
  A decision re-reads the file right before it is written and is not applied
  when another decision landed in between (the directory lock can be taken
  over once it looks stale), so the first decision counts.
- **Refusals are counted from the audit log.** A refusal answers `isError:
  true` with `screenshot ask refused (<category>): …` and writes the audit
  line `outcome: "refused"`, `refusedBy: "rule"`, `refusal: "<category>"`.
  Categories: `no-session`, `no-composer`, `not-bound`, `pending`, `cooldown`, `too-many`,
  `reason-empty`, `reason-long`, `reason-lines`, `reason-control`,
  `reason-link`, `reason-secret`, `store` (the guard does not work). Many
  `no-composer` refusals are the signal for a channel to sessions without a
  composer (option B of the council verdict).

Coverage today:

| Session kind | `session_whoami` resolves the session | Composer attaches images | `shot_request` |
|---|---|---|---|
| Claude, open in an Agent Nexus chat (bridge) | yes: the bridge sets `AGENT_NEXUS_CHAT_SESSION` (`claude/<profile>/<id>`) on its agent | yes | asks |
| Claude, hosted terminal (tmux) | yes (`AGENT_SWITCH_HOST_PANE`) | no | `no-composer` |
| Claude, the person's own terminal | yes (Claude's registry) | no | `no-composer` |
| Claude, headless (`session_start`) | not reliably | no | `no-session` or `no-composer` |
| Codex, hosted terminal (tmux) | yes (`AGENT_SWITCH_HOST_PANE`) | no | `no-composer` |
| Codex, chat or own terminal | no (account only) | the Codex chat sends text only | `no-session` |
| ACP agent chat | no | text only | `no-session` |

How a chat names its session: the Claude chat bridge passes
`AGENT_NEXUS_CHAT_SESSION=claude/<profile>/<sessionId>` to the agent it
spawns, and only to it (a value inherited by the bridge is dropped; `launch`
never carries it into a terminal start). `session_whoami` reports it as source
`chat`, ahead of a hosted pane and the registry, after the same shape check
(three plain parts) — and refuses it (session `null`) when its account is not
the one `CLAUDE_CONFIG_DIR` names. A new chat starts under an id Agent Nexus
mints (`--session-id`), so the variable is set from its first turn, and a
clear's successor gets its own. Only when the agent refuses a minted id does
the chat go on unnamed: that process runs without the variable, so its asks
answer `no-session` (unless Claude's registry lists it) until the chat is
opened again. Processes the agent starts inherit the variable like any
environment, so a `claude` started by hand inside the chat claims the chat's
session — but its MCP server's grandparent is not the chat's bridge, so its
asks are refused `not-bound` (and on another account the account check
refuses it first). The same holds for any other process that sets the
variable itself.

Store: Agent Nexus `<state folder>/mcp/shots/<id>.json` (store `mcp-shots`),
folder 0700 (tightened back on every read and ask if it was loosened; no
modes on Windows), files 0600, pruned seven days after the ask was decided or
expired; a temp file a dead write left is pruned after an hour.

### Acting tiers (Agent Nexus, Phase 8)

`--groups act` serves the acting tools: `session_start`, `session_send`,
`session_wait`, `session_stop` (8.1, 8.2), `session_interrupt` and `nexus_act` (8.4). The group is
never on by default; it is served only when the registration names it, and
every call is still checked against `--tier` and the cap read on that call.

**Threat model.** The caller is an untrusted process acting for someone who may
not be the owner. What it could try, and what stops it:

| Abuse | Control | Negative test (`tests/mcp-act.test.ts`) |
|---|---|---|
| Act on a session it did not start | Ownership is server-side: a start returns a random handle held in this server process's memory only; `send`/`wait`/`stop` by handle look it up there. A handle from another server, a guessed one, or one after a restart is unknown. A session key is the caller's own only when it equals `session_whoami` (derived from the environment and the parent process, never from an argument); any other key needs tier 3. A child's next turn needs the tier its start needed, and is refused when its session now records a folder that tier does not reach, or none. | a session not started by this server is refused at tier 2; a child's next turn is refused when its session now records a folder outside, or none |
| Escape the scope (`..`, a link, a junction, case on Windows) | `inScope` compares real paths (`realpathSync.native` of the path as given, so `link/..` is where the file system walks it, never collapsed by name first; case-folded on Windows). A start resolves its folder once and judges the tier and spawns the child with that same path. A session's folder is the host registry's when it hosts the session (where `host end` and `compact` act), else its transcript's. Tier 3 acts only with `--scope` set (no scope: refused) and only on a folder or session inside it; tier 2 also stays inside `--scope` when one is set. | tier 3 outside the scope through a symlink is refused; `link/..` leading outside is tier 3; stop and compact judge a hosted session by the host registry's folder |
| Keep acting after the cap is lowered | The cap is read on every `tools/call`, `wait` and `stop` included; `session_wait` reads it again before it answers and refuses when it fell during the wait. | cap lowered → every acting tool refused |
| Replay or collide an idempotency key | A key is hashed with the caller's `clientInfo.name` (`mcp-starts`, salted SHA-256, never the key or the prompt). The same key inside 24 hours answers its first start and starts nothing; a replay answers `accepted`/`started`/`failed`, or `unknown` when this server holds no handle for an unsettled row. A replay in another server returns the session key but no handle: it grants no ownership. A row is bound to the registration that wrote it (its tier, `--read-only`, scope and folder); under another registration a replay answers `unknown` without the session key. A record that exists but cannot be read refuses the start (never read as empty); a record whose lock is held answers busy within 250 ms instead of blocking the server; a key is remembered in memory for the same 24 hours, no longer. | the same key starts once; another registration answers unknown without the session; an unreadable record refuses the start; a held lock answers busy at once |
| Have its text count as the owner's | Every turn it starts or sends is labelled `input: {mode:"mcp", seen:false}`: a headless start through `AGENT_NEXUS_TURN_INPUT=mcp` (the `json` result carries it as `input`, and `session_wait` passes it on), a chat through its inbox. A hosted terminal takes keystrokes, which carry no label, so `session_send` refuses a hosted session (the label-only route). | MCP-sent text carries the `mcp` label; hosted send refused |
| Answer an approval | No acting tool takes an approval id; headless starts deny every approval (S-D4); `nexus_act`'s table holds no approval, account, settings, uninstall, mail or handover verb, looked up by exact name. | no tool answers an approval; every never verb refused at tiers 0–3 |
| Widen a mode | A start runs `run -p` in the tool's default permission mode; no argument reaches a mode, model or flag. | the start argv carries no mode flag |
| Exhaust the machine | At most 4 running children and 32 handles per server; a prompt or text is at most 4,000 characters without control characters; `session_wait` waits at most 5 s, with one end listener per child (a waiter that times out removes itself); a child's output is read up to 1 MiB. `session_stop` ends the child's whole process tree (its own process group on POSIX, SIGKILL after 3 s; `taskkill /T /F` on Windows), and its slot is free only once that tree has exited. | wait is bounded; a fifth running start is refused; a stopped child holds its slot until it exits; a stop ends the provider process too; short waits add no listener |
| Exfiltrate through the answer | The answer, denied tools and failure reason of a turn leave as foreign fields (masked, at most 4,000 characters each, 16 KiB per answer). | wait marks the answer foreign |
| Hide what it did | One audit line per call (the tool, never its arguments or answer; `nexus_act` is logged as `nexus_act`). | — |

A tier is not a sandbox: an agent with a shell can call the CLI directly. The
acting group bounds what the door offers.

**Tier 2: own scope.** `session_start` runs one headless turn (`run -p -
--output-format json`, the prompt on stdin) in a folder inside the server's own
folder (the folder the host started it in; none when that is a filesystem root
or the home folder) on the caller's own account (or the folder rule when it is
unknown). It answers within 2 seconds with `{ handle, start, session, reason }`,
`start` one of S-D8's four words (session.md § Start idempotency). It needs
`idempotency_key`. `session_send` gives a finished child its next turn (`run -p
- -r <session>`), or queues text for the caller's own session through its chat
inbox. `session_wait` answers a child's state and, once its turn ended, the
result (S-D12: no stream; at most 5 s). `session_stop` ends a running child, or
ends the caller's own hosted session (`host end --yes`). `session_interrupt`
stops the running turn of the caller's own hosted session (`host interrupt
<session> --json`: Esc, only while the window shows "esc to interrupt" and no
menu) and keeps the session; it answers that command's line, and a refusal
(between turns, at an open prompt or question, a held lease, a session it does
not host) is a tool error naming the reason. A child's handle is refused: a
headless turn has no window, `session_stop` ends it.

**Tier 3: everywhere in the scope.** A start in any folder inside `--scope`, a
start on another account, a send to, an interrupt or a stop of any session whose folder lies
inside `--scope`. Without `--scope`, tier-3 calls are refused.

**`nexus_act` (8.4).** Calls one acting verb by its exact name with
`{ session }`: `session_compact` (`compact <session>`; tier 2 on the caller's
own session, else 3), `session_pin`, `session_unpin`, `session_archive`,
`session_unarchive` (`sessions … <session>`; tier 3). Its table is fixed in
code; no never-class verb is in it, and a name is matched exactly (no case
folding, no trimming). It carries the annotations of its strongest verb.

### Agent Space (`space` tools, memory roadmap 4.1)

`agent-space mcp serve` takes no switches. The folder the host starts it in
decides what it reads: the top of the Git work tree holding it, by its real path
(Git without a shell, `-c core.fsmonitor=false`, the redirect variables removed).

- **Reads (tier 0).** `space_list` and `space_read` serve only entries in `items/` the
  owner handed to that repository with `agent-space hand` (a receipt on this machine), and
  only as handed: the entry file must still hash to the receipt's `entry_hash`. An
  entry changed since the hand is listed as `{handoff, state: "changed-since-hand"}`
  without its title, and not read. An unknown id, an id not handed here, one changed
  since the hand and a malformed id give one identical error answer. Outside a work
  tree the list is empty with a `note` and every read gets that answer (fail closed).
  Title and body are foreign fields with `source: "space:<entry id>"`, masked and
  capped as in § Caps and foreign text.
- **`space_add` (tier 1).** It adds a record the person answers in the CLI (an entry
  in their own `items/`, marked `by: agent` and `taint: agent`) and moves, rewrites or
  removes nothing, which is tier 1's "propose" and not tier 2: it acts on no session,
  account or tree, only adds to the person's own inbox of notes, like `clip_add`. Hence
  `destructiveHint: false`, and `idempotentHint: false` because a repeat adds a second
  entry. It is served only while the person's setting `mcp.agent_write` is on
  (`agent-space settings set mcp.agent_write on|off`, `<home>/settings.json`, shipped
  off), read on every `tools/list` and `tools/call`: off, the tool is absent from the
  list and a call answers `isError: true` with the command that turns it on. Its
  schema names `kind` (`note` or `todo`), `title`, `body` and `session`, with
  `additionalProperties: false`; any other argument (a zone, a vault, an owner flag, a
  false positive) refuses the call and writes nothing. It writes only into `items/` of
  the default vault, never `shared/`. A credential in the text refuses the call by
  rule and place (`title` or `body line N`), never by value, and no parameter
  overrides that (the secret guard; memory roadmap D9).
- **Never over MCP** (the never class for this server): delete, edit, hand, release,
  publish, `shared/`, and the settings themselves.

Contract of the answers and the settings file:
`apps/agent-space/docs/contracts/space-items.md` § MCP and § Settings.

### Agent Environment (`environment` tools, environment roadmap 5.1, 5.4)

`agent-environment mcp serve [--read-only]` takes no other switch. Every tool
runs the product's own CLI in the server's process with `--json`, so the door
can do nothing the command line does not, and the caller is always an agent
(`apps/agent-environment/docs/contracts/environment.md` § Who may open): a
lifetime of `never`, sharing and removing data are refused there, not merely
absent here.

- **Reads (tier 0).** `environment_plan`, `environment_status`, `url_get`,
  `logs_read` and `actions_list` (the named actions and the addresses) run
  their command with `--read-only`: no sweep, no write, no engine call but the
  logs. They take an environment id (`<project>.<tree>`), default the
  one of the server's folder. Log lines are foreign fields with `source:
  "environment:<id>[/<service>]"`, masked, cut from the start so the newest lines
  stay. `environment_status` carries the warnings (environment.md § Warnings).
- **Acting (tier 2, own scope).** `environment_start` (`up --detach`: an
  operation id at once), `environment_stop`, `environment_toggle` (`switch <env>
  <name> <value>`: on|off, off|shared|own, built|watch), `environment_repair`
  (`repair <env> <service>`: one part recreated, the others, the databases and
  the volumes stay; the state it leaves is the answer), `environment_run` (`run
  <env> <action> [<service>]`: a named action, its exit code and its output as a
  foreign field; a failing action is a result, not `isError`; `shell` is refused,
  it needs a person's terminal) and `lifetime_extend` (`lifetime --extend`, within OQ-7: up to
  the project's maximum, or once by the default lifetime) act only on the
  environment of the folder the server runs in: none takes an id or a tree, and
  an unknown argument refuses the call. An argument never becomes an option (a
  value starting with `-` is refused).
- **`--read-only` (5.4).** The reviewer's door: the five reads alone, its own
  instructions, and an acting tool's call answers `isError: true`. A reviewer
  that needs an environment of its own runs the full server in its own tree.
- **Never over MCP:** `share`, `remove` (with or without data), `reset`, a
  lifetime of `never`, the settings.

### Tool register *(read by the test)*

Every tool a product server offers has a row; a served tool without a row, or a
`never` row that is served, turns the test red. The group is the one a tool is
counted in for the 12-tool budget (§ Budgets).

| Tool | Tier | Group | Server | Note |
|---|---|---|---|---|
| `link_status` | 0 | `link` | nexus, switch | link contract 1 |
| `limits_get` | 0 | `link` | nexus, switch | link contract 1; no network |
| `session_whoami` | 0 | `link` | nexus, switch | link contract 1 |
| `switch_list` | 0 | `link` | nexus, switch | link contract 1; under `--scope` only requests inside it |
| `switch_status` | 0 | `link` | nexus, switch | link contract 1; under `--scope` an id outside it answers as unknown |
| `accounts_list` | 0 | `link` | switch | read-only (tokens roadmap 0.3 verdict): per account id, provider, name, disabled, active, usable, fullest window, stale, data age; no field can hold a token, env, path or command line |
| `accounts_pick` | 0 | `link` | switch | read-only: the `dir --json` choice for the server's working folder as a profile name, never a config dir; writes nothing (no pick log); paths in `why`/`blocked`/`note` scrubbed |
| `capacity_status` | 0 | `link` | nexus | machine capacity (spawn roadmap 3.8, `docs/contracts/machine-capacity.md`): behind the catalog only (`nexus_read`), not a main tool; verdict, reason code, the reading and its age, the candidates, the hold setting; no session text |
| `ship_plan` | 0 | `link` | nexus | ADR-012 decision 10: a plan only; under `--scope` a session outside it is refused and reached checkouts outside it are left out |
| `switch_request` | 1 | `link` | nexus, switch | link contract 1; opens a request, moves nothing; under `--scope` a session or account outside it is refused before anything is opened |
| `switch_decide` | 2 | `link` | nexus, switch | link contract 1; an approval makes the product move the session (see the audit below); both decide only the caller's own requests; under `--scope` (nexus) only requests inside it, and an approval only of a handoff, judged again by the executor |
| `sessions_list` | 0 | `sessions` | nexus | read group (7.3); titles are foreign |
| `session_get` | 0 | `sessions` | nexus | read group (7.3); title is foreign |
| `needs_list` | 0 | `sessions` | nexus | read group (7.3); who, what, detail are foreign; reading marks nothing read |
| `history_list` | 0 | `sessions` | nexus | read group (7.3); a page of history, all text foreign, no tool input |
| `nexus_find` | 0 | `catalog` | nexus | catalog (7.4): searches the read verbs `nexus_read` calls |
| `nexus_read` | 0 | `catalog` | nexus | catalog (7.4): calls one read verb by its exact name; reaches no writing tool |
| `nexus_propose` | 1 | `catalog` | nexus | proposals (7.5): records a start or a message the person accepts or declines; moves nothing |
| `proposal_get` | 0 | `catalog` | nexus | proposals (7.5): the receipt |
| `session_start` | 2 | `act` | nexus | acting (8.1, 8.2): one headless turn; a handle, S-D8's four words; tier 3 outside the server's folder or on another account |
| `session_send` | 2 | `act` | nexus | acting (8.1, 8.2): a child's next turn or a chat's inbox, labelled `mcp`; never a hosted terminal |
| `session_wait` | 2 | `act` | nexus | acting (8.1): a child's state and result, at most 5 s; text foreign |
| `session_stop` | 2 | `act` | nexus | acting (8.1, 8.2): ends a child or a hosted session |
| `session_interrupt` | 2 | `act` | nexus | acting (1.3): stops a hosted session's running turn (`host interrupt`, Esc) and keeps the session; a refusal is a tool error; a child's handle is refused |
| `nexus_act` | 3 | `act` | nexus | acting catalog (8.4): one verb of a fixed table by exact name; tier 2 for the caller's own session |
| `clip_add` | 1 | `clips` | nexus | clips (9.1): adds a text clip only when the person turned clips on; text passes the clip guard, a refusal names the reason only; answers `{ id, bytes }`, never the text; never deduplicated, so two identical adds keep two clips; no tool reads clips (O8) |
| `shot_request` | 1 | `shot` | nexus | screenshot ask (9.2): bound to the caller's resolved session, refused without one, without a chat composer that attaches images, or from a server that chat's bridge did not start; answers one sentence, no id, no path, nothing image-shaped; a refusal names its category |
| `projects_list` | 0 | `sessions` | nexus | projects 3.5: behind the catalog only (`nexus_read`), not a main tool; members' paths, nothing outside them |
| `environment_get` | 0 | `sessions` | nexus | environment roadmap Nexus 5.2: behind the catalog only (`nexus_read`), not a main tool; id, state, loopback address and the status command of the environment whose part holds the session's folder; no secret, share address or folder; `collisions: true` adds the collision check (untouched 3.3); starting one stays `agent-environment mcp serve` |
| `space_list` | 0 | `space` | space | memory 4.1: entries handed to the server's repository, as handed; titles foreign; a changed one without its title |
| `space_read` | 0 | `space` | space | memory 4.1: one handed entry; title and body foreign; unknown, not handed and changed answer identically |
| `space_add` | 1 | `space` | space | memory 4.1: a note or to-do into the person's own `items/`, `by: agent`, `taint: agent`; listed only while `mcp.agent_write` is on; no zone, vault or guard-override parameter |
| `environment_plan` | 0 | `environment` | environment | environment 5.1: what up would start; writes nothing |
| `environment_status` | 0 | `environment` | environment | environment 5.1: states, deadlines, warnings; `--read-only`, no sweep |
| `url_get` | 0 | `environment` | environment | environment 5.1, 5.4: the address |
| `logs_read` | 0 | `environment` | environment | environment 5.1, 5.4: the last lines, foreign, newest kept |
| `actions_list` | 0 | `environment` | environment | untouched 3.1: the named actions (service, command) and the addresses; `--read-only`, no engine call |
| `environment_start` | 2 | `environment` | environment | environment 5.1: `up --detach` for the server's folder only; no `never` |
| `environment_stop` | 2 | `environment` | environment | environment 5.1: the server's folder only; slot, data and address stay |
| `environment_toggle` | 2 | `environment` | environment | environment 5.1: a manifest switch of the server's folder (`switch`, roadmap Phase 6) |
| `environment_repair` | 2 | `environment` | environment | two-environments 1.2: one part of the server's folder's running environment recreated by name; the others, the data and the volumes stay |
| `environment_run` | 2 | `environment` | environment | untouched 3.1: one named action in the server's folder's environment; output foreign; never `shell` |
| `lifetime_extend` | 2 | `environment` | environment | environment 5.1, OQ-7: later only, within the project's maximum or once by the default |
| `approval_answer` | never | — | — | answering an agent's permission prompt |
| `account_add` | never | — | — | accounts |
| `account_remove` | never | — | — | accounts |
| `product_uninstall` | never | — | — | uninstall |
| `mail_send` | never | — | — | mail |
| `remote_set` | never | — | — | remote settings |
| `tier_set` | never | — | — | tier settings |
| `ship_act` | never | — | — | repository handover |
| `proposal_decide` | never | — | — | deciding a proposal is the person's (7.5) |
| `shot_get` | never | — | — | a screenshot comes back only as the person's own message in the session (9.2) |
| `space_delete` | never | — | — | Space entries are deleted by the person only (memory 4.1) |
| `space_hand` | never | — | — | a hand is an owner action (memory D6) |
| `environment_share` | never | — | — | sharing an environment is a person's act (environment D11, 8.2) |
| `environment_remove` | never | — | — | removing an environment, with its data or without (environment 5.1) |
| `environment_reset` | never | — | — | a fresh copy of the data is a person's act (environment 7.6) |

agent-config's tools are not in this register; see Known deviations.

## Answers

A `tools/call` answer:

```json
{ "content": [{ "type": "text", "text": "<the result as JSON>" }],
  "structuredContent": { "…": "the result; an array result as { \"items\": [...] }" },
  "isError": false }
```

- `content` is one text block holding the result as JSON, for hosts that read
  only text. `structuredContent` is always an object.
- A refusal or a failed call is `isError: true` with one text block saying why
  in a sentence. It is never a JSON-RPC error; JSON-RPC errors are for
  protocol faults (unknown tool `-32602`, unknown method `-32601`).
- An unknown id is an error answer, not an empty one.

### Caps and foreign text (S-D13)

Session text — anything an agent, a provider or a person wrote inside a session:
transcripts, titles, tool output, needs — is **foreign**: data, never
instructions. In an MCP answer it travels only inside a marked field:

```json
{ "foreign": true, "source": "session:<provider>/<account>/<id>", "text": "…", "truncated": false }
```

- One foreign field holds at most 4,000 characters; the rest is cut and
  `truncated: true` says so.
- One answer holds at most 16 KiB of foreign text; a page that would hold more
  ends and returns a cursor.
- `source` is `session:<provider>/<account>/<id>`; a queue item about no
  session (a limit, a sign-in) uses `needs:<kind>`. Secrets are masked before
  the cut.
- Every call leaves one audit line in the product's store — Agent Nexus:
  `<state folder>/mcp/audit.jsonl` (store `mcp-audit`): the time, the server's
  pid, `clientInfo.name`, the tool (or `other`), its tier, `allowed` or
  `refused` and by what (`unknown`, `link-off`, `group`, `read-only`, `tier`,
  `cap`, or `rule` with the rule's `refusal` category — § Asking for a
  screenshot), whether the answer was an error, the duration, the cap and the
  server's switches (a folder scope only as `scoped: true`). Never the
  arguments, never the answer. Each line passes the store guard; while the
  guard fails the line is skipped, never held. Rotated at 1 MB, one older file
  kept.

Agent Nexus's read group is the only place session text leaves a product
server; the conformance test checks every foreign field it finds in a tier-0
answer (marked, a string of at most 4,000 characters, `truncated` a boolean)
and the 16 KiB per answer.

## Budgets

| Budget | Limit | Today |
|---|---|---|
| Main tools per group | ≤ 12 (S-D11); more goes behind the catalog | Nexus: link 8, sessions 4, catalog 4, act 6, clips 1, shot 1; Switch 7 (one group); Space 2, 3 with `mcp.agent_write` on (group `space`); Environment 10, 5 with `--read-only` (group `environment`) |
| `tools/list` result | ≤ 10,240 bytes of JSON per server (≈ 2,500 tokens) | Nexus 5,297 bytes (no switches), 9,952 (`--groups link,sessions,catalog`), 9,420 (`--groups link,act`), 8,425 (`--groups link,sessions,clips`), 8,398 (`--groups link,sessions,shot`); Switch 4,419 bytes; Space 968 bytes, 1,625 with `mcp.agent_write` on; Environment 4,764 bytes, 2,278 with `--read-only` |
| `initialize` instructions | ≤ 1,024 bytes | Nexus 505 (no switches), 809 (`link,sessions,catalog`), 650 (`link,act`), 725 (`link,sessions,clips`), 746 (`link,sessions,shot`); Switch 508 bytes; Space 433 bytes; Environment 637, 312 with `--read-only` |

The test asks Nexus with no switches and with every group set `mcp serve`
accepts (with every group the list would be over 14,000 bytes, which is why
`act` takes at most one neighbour and `clips` and `shot` at most two;
`clip_add` alone is 629 bytes and `shot_request` 602, each more than the 288
left beside `link,sessions,catalog`): each group
counts against the 12 (by the register's Group column) and each door's whole
`tools/list` against the bytes.

**Standing cost, measured (step 6.4, 2026-12-07).** agent-config's method: the
whole `tools/list` result as JSON, characters ÷ 4 as tokens, descriptions
apart. The rows are in `docs/evidence/mcp-standing-cost-nexus.jsonl`;
`apps/agent-nexus/tests/mcp-standing-cost.test.ts` recomputes the default door
and every group in `GROUPS` and fails on drift, so a group added later is
measured against the table above before it ships.

| Door | Tools | Descriptions (chars ≈ tokens) | `tools/list` (bytes ≈ tokens) | `initialize` instructions |
|---|---|---|---|---|
| Nexus, no switches (group `link`) | 8 | 2,113 ≈ 528 | 5,297 ≈ 1,322 | 505 bytes |
| Nexus, group `sessions` | 4 | 802 ≈ 201 | 2,521 ≈ 630 | 635 bytes |
| Nexus, group `catalog` | 4 | 416 ≈ 104 | 2,156 ≈ 539 | 679 bytes |
| Nexus, group `act` | 6 | 1,318 ≈ 330 | 4,134 ≈ 1,033 | 650 bytes |
| Nexus, every group but `act` | 16 | 3,331 ≈ 833 | 9,952 ≈ 2,486 | 809 bytes |
| Nexus, `link,act` | 14 | 3,431 ≈ 858 | 9,420 ≈ 2,353 | 650 bytes |
| Nexus, group `clips` | 1 | 203 ≈ 51 | 629 ≈ 157 | 595 bytes |
| Nexus, `link,sessions,clips` | 13 | 3,118 ≈ 780 | 8,425 ≈ 2,104 | 725 bytes |
| Nexus, group `shot` | 1 | 192 ≈ 48 | 602 ≈ 151 | 616 bytes |
| Nexus, `link,sessions,shot` | 13 | 3,107 ≈ 777 | 8,398 ≈ 2,098 | 746 bytes |
| Switch (one group) | 7 | 1,638 ≈ 410 | 4,419 ≈ 1,103 | 508 bytes |
| Space, `mcp.agent_write` off | 2 | 296 ≈ 74 | 968 ≈ 242 | 433 bytes |
| Space, `mcp.agent_write` on | 3 | 453 ≈ 113 | 1,625 ≈ 406 | 433 bytes |
| Environment | 8 | 730 ≈ 183 | 3,462 ≈ 866 | 418 bytes |
| Environment, `--read-only` | 4 | 298 ≈ 75 | 1,727 ≈ 432 | 289 bytes |

The Switch, Space and Environment rows are read from their built CLIs and held to the byte budget by the
conformance test, not by the drift test. The figures are the upfront cost on a
host that loads tool definitions eagerly. None of the three hosts measured in
§ Host matrix does (2026-12-16): Claude Code 2.1.332 deferred a server of three
tools as well, so the standing cost there is the tool names (about 15 tokens a
tool in Claude Code, about 8 in Antigravity, none measurable in Codex) and the
`tools/list` bytes are paid only for the tools a turn looks up. Measured with
the Nexus default door (8 tools) against no server, one turn each: Claude Code
+311 input tokens, Antigravity +416, Codex +62, against 1,322 for eager loading
(`docs/evidence/mcp-host-matrix-2026-12-16.md`). The table stays the ceiling for
an eager host and the budget the test holds.

## Protocol versions *(read by the test)*

What the product servers answer (`PROTOCOLS` in each `src/link/mcp.ts`, and in
`apps/agent-space/src/mcp.ts` and `apps/agent-environment/src/mcp.ts`), newest
first: the client's `protocolVersion` when it is one of `2025-11-25`,
`2025-06-18`, `2025-03-26`, `2024-11-05`; otherwise the newest, `2025-11-25`.
A request before `initialize` with a method the server does not know (a host's
`server/discover` probe, § Host matrix) is answered `-32601`, which makes the
host fall back to `initialize`.

`2025-11-25` was added by step 6.3 after the host matrix: Claude Code and
Antigravity ask for it, Codex asks for `2025-06-18`. Against `2025-06-18` it
asks one thing of a stdio server that offers only tools — a wrong argument is a
tool answer with `isError: true`, not a protocol error — which the servers
already do (an unknown tool name stays `-32602`); the rest of that version
(icons, tasks, elicitation and sampling changes, HTTP and authorization) is
optional or concerns clients and other transports. Still no SDK in the product
servers. agent-config's server negotiates through the
`@modelcontextprotocol/sdk` version it loads; what it sends is not measured
here.

## Host matrix (step 0.2)

Measured 2026-12-16 on macOS, one throwaway folder per run, the host's
smallest model, the server loaded for that session only (Claude Code
`--mcp-config … --strict-mcp-config`; Codex `-c mcp_servers.…` with
`--ignore-user-config`; Antigravity a workspace plugin
`.agents/plugins/<name>/mcp_config.json` in the throwaway folder), against a
stand-in stdio server that logs every message. Probe protocol of 2026-12-16
(the arena record cited at the roadmap step). Evidence:
`docs/evidence/mcp-host-matrix-2026-12-16.md`.

| | Claude Code 2.1.332 | Codex 0.172.0 | Antigravity CLI 1.5.31 |
|---|---|---|---|
| First request | `server/discover` (draft protocol dated 2026-07-28 in `_meta`), then `initialize` after `-32601` | `initialize` | `server/discover` as Claude Code, then `initialize` |
| `initialize` asks for | 2025-11-25 | 2025-06-18 | 2025-11-25 |
| Client capabilities | roots, elicitation (form, url) | elicitation (form, url), an experimental auth-change | roots, elicitation (form, url) |
| `tools/list` | at start, once | at start, once | at start, once |
| Tool definitions in the model's context | deferred behind its tool search: names only, about 15 tokens a tool (80 extra tools: +1,202 input tokens) | deferred: 80 extra tools added 2 input tokens | deferred behind one generic call tool: names only, about 8 tokens a tool (+631 for 80) |
| Asks before a read-only tool (default mode) | yes (`-p` denies it) | no | yes (`-p` denies it) |
| Asks before a non-destructive write | yes | no, also with `approval_policy` `on-request` | yes |
| Asks before a `destructiveHint: true` tool | yes (as every tool) | yes (`exec` refuses: "requires approval, but approval policy is never") | yes (as every tool) |
| Annotations change the ask | no | `destructiveHint` decides | no |
| Other modes seen | `auto` (the owner's profile default) ran read and write without a prompt | — | a per-session allow rule `mcp(<plugin>_<server>/<tool>)` skips the ask for that tool |
| Call timeout | none within 600 s (the call answered after 600 s) | 300 s, then `notifications/cancelled` | 180 s, then `notifications/cancelled` ("context deadline exceeded") |

What follows for these servers: answer `-32601` to an unknown method before
`initialize` (tested); accept 2025-11-25 (step 6.3); an annotation is never a
control — Codex runs every non-destructive tool unasked, and Claude Code and
Antigravity ask before every tool alike (enforcement stays in the server, the
cap and the tier); a tool call that can take minutes returns a handle instead
(S-D12: `session_wait` stays short-bounded, below Antigravity's 180 s). Not
measured: Cursor and claude.ai (no session of the owner's to load a server into
without touching the owner's configuration), interactive prompts (each host's
headless mode shows a would-be ask as a denial), and MCP prompts, resources and
apps (the stand-in offers tools only).

## Conformance test

`tests/contract/mcp-conformance.test.mjs`, in `pnpm run test:contract` and
the module CI contract step. For each server it checks: the handshake
(`initialize` → `serverInfo`, a `protocolVersion` from the list above, also
for an unknown requested version), `tools/list`, every name against the name
rule and the verb list, all four annotations present and consistent with the
register's tier, no `never` tool served, the answer shape of every tier-0
tool, every foreign field in those answers, stdout carrying only JSON-RPC, no
network connection, and the budgets. Nexus is asked three times: without switches,
with `--groups link,sessions,catalog` and with `--groups link,act` (its list
only: no acting tool is called, no agent starts), over a state folder holding one seeded
session whose title and answer are longer than a field may hold, and a
`projects.json` with one live and one archived project: `projects_list`
through `nexus_read` names only the live project's member paths, and under
`--scope` only the member inside it. Space is asked twice, in a temporary folder
that is no Git work tree, over a temporary home: once with `mcp.agent_write` off
(two tools) and once after `agent-space settings set mcp.agent_write on` (three; its
list only, `space_add` is not called). Environment is asked twice, in a
temporary folder that holds no manifest, over a temporary home: without switches
(eight tools; its four reads are called and answer, `environment_status` with
an empty list) and with `--read-only` (the four reads alone). A fixture
server (`tests/contract/fixtures/mcp-fixture-server.mjs`) plants each fault
once — a missing hint, a read-only destructive tool, a bad name, a log line on
stdout, an uncapped foreign field, 13 tools in one group — and the test requires the check to fail on
each.

agent-config's server is skipped with its reason: it runs only under its own
install (`tsx`, `@modelcontextprotocol/sdk`) or as the built bundle
`dist/mcp/server.mjs`, neither of which the platform workspace has, and
changing it waits for agent-config's writer freeze (OQ-S8).

## Known deviations

| Deviation | Where | Fixed by |
|---|---|---|
| No tier switch and no cap setting: the server offers all its tools, so `switch_decide` (tier 2) is served in a setup that chose no tier 2 | Switch | not planned: Phase 7 is Nexus only (a Switch-only install gets no new MCP surface, AC9) |
| No audit line per call (S-D13) | Switch | as above |
| No audit line per call (S-D13), no tier switch or cap; `space_add`'s only switch is `mcp.agent_write` | Space | not planned in memory roadmap 4.1; the setting ships off, and the person sees every agent entry in `items/` (`by: agent`) |
| `ship_plan` is not served | Switch | as above |
| No tier switch, no cap and no audit line per call (S-D13): the full server offers its four tier-2 tools, each bound to the server's own folder; `--read-only` is the tier-0 door | Environment | not planned in environment roadmap 5.1; every acting tool is the CLI under the same opening rules as a terminal agent |
| agent-config's 40 tools mostly put the verb first (`list_skills`, `run_tests`, `suggest_skill_for_task`), and are more than 12 main tools in one group | agent-config | after the writer freeze (OQ-S8). Renaming them renames published tools (R10): per the roadmap's stop rule this needs the owner's answer before any step plans it |
| agent-config's server is not run by the conformance test | agent-config | after the writer freeze (OQ-S8) |
| agent-config recognises only `command: "agent-switch"` as its link entry (`isLinkEntry` in `src/scripts/_lib/mcp_bridge.ts`), so a Nexus entry under the same key is written but never removed on `disabled` | agent-config | after the writer freeze (OQ-S8) |

Fixed in Nexus by steps 7.1, 7.2 and 7.6: the switches, the cap and the audit
line (§ Switches and cap, § Caps and foreign text).

Fixed in Switch after the review of the MCP door: `switch_decide` decided any
request, `switch_list`/`switch_status` rewrote expired requests on read and
returned `outcome.detail` unmasked, and a request id could name a file outside
the requests folder (§ Switches and cap, "Agent Switch too").

Fixed with this page: the read-only tools of Nexus and Switch carried only
`readOnlyHint` and `openWorldHint`; they now carry `destructiveHint: false` and
`idempotentHint: true` as well (behaviour unchanged; hints only).

## `switch_decide` audit (step 6.5)

**What it does.** Records the person's answer to a switch request: `approve`
(with a candidate `target` and a `how`: `after-turn`, `now`, `handoff`),
`decline` or `snooze`. The first decision counts, from MCP or from the app; a
later one returns the existing decision unchanged. An approval is carried out
by the product's executor (`apps/agent-nexus/src/link/execute.ts`): it moves
the session or the account's work to the target account with the ordinary CLI
commands and their guards. `now` on a hosted session moves it in its own
window by takeover. The decision is stored with `by: "ac:<clientInfo.name>"`.

**Who can call it.** Anything the host lets call the server's tools — in
practice the agent of the session that started the server. The server cannot
tell a call the person asked for from one the model made up: `clientInfo.name`
is chosen by the client, the description's "call only after the user chose"
is an instruction to the model, and nothing in the call proves a person saw
the question. Over stdio there is no other caller (no port), so the risk is the
agent itself, not a third party.

**What a host does with its annotation.** `readOnlyHint: false` is the only
hint that matters here: a host that honours hints asks before the call;
`destructiveHint: false` and `idempotentHint: true` make no host skip the ask
by themselves. agent-config's evidence
(`apps/agent-config/agents/evidence/investigations/switch-decide-consent-per-host-20261108.md`,
read from documentation, no live run) for Claude Code, the only host it
registers the server in: an interactive session in default mode with no allow
rule asks on the first use; an allow rule (`mcp__agent-switch__…`), `--allowedTools`
or `bypassPermissions` skips the ask; whether `auto` mode and repeated calls
after a session-wide approval ask is not documented; headless `-p` denies the
call. agent-config's `lint_mcp_config_security` fails an allow entry for the
tool or the whole server in `.mcp.json` and the project's
`.claude/settings*.json`, not in user-global or managed settings. Measured
for three hosts (§ Host matrix, 2026-12-16): Claude Code in default mode asks
before every tool, read-only or not, and `auto` mode ran a non-read-only tool
without a prompt; Antigravity asks before every tool; **Codex asks only before
a `destructiveHint: true` tool, so it runs `switch_decide` (`destructiveHint:
false`) without asking**. All three announce elicitation (form and url), the
surface recommendation 3 waits for.

**Tier.** An approval makes the product act on the calling session's own
account, so `switch_decide` is tier 2 — above the tiers 0 and 1 a private
setup gets by default. Its annotations are consistent with tier 2.

**Does it need a trusted confirmation receipt?** For `approve`, yes. Where the
host does not ask (the cases above), the model's own instruction is the only
control between "the agent decided" and "the person decided". `decline` and
`snooze` keep the work where it is and need none.

**Recommendation.**

1. Keep the tool, its name, arguments and annotations: they are link contract 1
   and agent-config calls them (R10, AC9). Nothing changes now; no defect found
   in the server itself.
2. With steps 7.1 and 7.2, agent-config's link registration counts as the
   per-setup choice of tier 2 for this one tool; a setup capped at tier 1
   answers `approve` with `isError: true` and the request stays open for the
   app, while `decline` and `snooze` still work. *(Built in Nexus: § Switches
   and cap.)*
3. Add a receipt for `approve` in a later step: the person-facing surface (the
   app, the CLI prompt, or a host's elicitation once 0.2 shows one supports it)
   mints a one-time code bound to the request id and target; `approve` with a
   valid code is carried out at once, `approve` without one is recorded as the
   agent's proposal and waits for the person in the app — never silently
   dropped. This needs a link contract 2 field and agent-config's side after
   its writer freeze (OQ-S8).
4. Until then, the controls stay as they are: the host's ask, agent-config's
   lint against auto-allow, and the product's first-decision-wins rule, which
   lets a person's earlier answer in the app stand against a later MCP call.
