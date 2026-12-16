# Remote — `remote rpc`, its doors and starts from outside

The contract between `agent-nexus remote rpc` (`src/remote.ts`, `src/remote-door.ts`,
CLI `src/commands/remote.ts`) and whatever calls it over SSH: your own login, an
iPhone Shortcut, a Home Assistant script. Roadmap:
`agents/roadmaps/road-to-a-voice-that-stops-when-you-do.md` Phase 6 and 7 (decision
D14; owner answers OQ-V1 and OQ-V4 of 2026-12-09). Platform rule O6 holds: no
port, no listener, no relay. SSH is the only way in.

## Two ways in

| Way | How | Answers |
|---|---|---|
| Your own login | `ssh <host> agent-nexus remote rpc` with any key that logs you in | `needs.list`, `approval.allow_once`, `approval.deny`, `capacity.status`, `environment.status`. Nothing else: a start or a send needs a door. An SSH login is you and could run any command; this surface is a convenience, not a sandbox. |
| A door | One key per device, whose `authorized_keys` line forces `agent-nexus remote rpc --door <name>.<id>` | Only the methods its scopes name (below). |

Both need `agent-nexus remote ssh on`; turning it off closes every door too.

## Doors

A door lives in `<root>/remote.json` under `doors`:

```json
{ "name": "siri", "id": "3f9c0a1b2c3d4e5f", "scopes": ["view", "later"], "titles": false, "createdAt": "2026-12-09T10:00:00.000Z" }
```

- **Name:** `[a-z0-9][a-z0-9_-]{0,31}`. No quote, space, shell character, path
  separator or leading dash can appear, so the name is safe inside the forced
  command and on argv. A hand-edited entry that breaks the grammar is not a door.
- **Id:** 16 hex characters drawn at `door add`. The forced command carries
  `<name>.<id>` and every request must match both, so a door removed and added
  again under the same name is a new door: the old key line, and a connection
  still open on it, are refused. An entry without a valid id is not a door.
- **Scopes:** `view`, `later`, `answer`, `approve`, `interrupt`, `send`, `start`. A new door has
  `view` only; every other scope is named (`--scope view,later,answer`).
- **Titles** (OQ-V4): off by default. Off, `needs.summary` answers counts only and
  `needs.list` answers ids, kinds and what an answer needs, never a session title,
  a command or a "what" line. A vendor cloud gets numbers.
- **Read on every request.** `remote door rm <name>` or a scope taken away refuses
  the next request of an open connection. Remove the key's line from
  `authorized_keys` too; Agent Nexus never writes `~/.ssh`.

`agent-nexus remote door add <name>` prints the line to paste, with the device's
public key appended:

```
command="agent-nexus remote rpc --door siri.3f9c0a1b2c3d4e5f",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-user-rc ssh-ed25519 AAAA… iphone
```

`agent-nexus` must be on the PATH sshd gives a command, or the line names its
full path.

## The method table

One JSON object per line in, one per line out: `{"id", "method", "params"?}`. With
a forced command, a device may also send one request as its SSH command
(`ssh host '{"id":1,"method":"needs.summary"}'`): sshd hands it over in
`SSH_ORIGINAL_COMMAND`, and it goes through the same checks.

| Method | Door scope | Params | Does |
|---|---|---|---|
| `needs.list` | `view` | none | The Needs-you list (titles only with `titles`) |
| `needs.summary` | `view` | none | `{total, kinds:{…}}`, plus `titles:[{kind,title}]` only with `titles` |
| `needs.later` | `later` | `id` (12 hex) | Hides one item until it changes, as `needs later` |
| `question.answer` | `answer` | `session`, `question`, `option` (1–99) | Bound to that question id. Today refused with a sentence: the bridge inbox carries approval answers, messages and drafts, so a question's option is chosen in its chat; from outside it can only be skipped (`approval.deny` with its id) |
| `approval.deny` | `answer` | `session`, `approval` | Deny once, through the chat's bridge |
| `approval.allow_once` | `approve` | `session`, `approval` | Allow once. `answer` alone never allows |
| `send` | `send` | `session`, `text` | Text into a running session: a chat gets a `{mode:"remote", seen:false}` turn; a hosted session gets it in its input line without Enter, so only your Enter submits it. Once per door and request id (below) |
| `session.interrupt` | `interrupt` | `session` | Stops the running turn of a hosted session (`host interrupt`: Esc, only while its window shows "esc to interrupt" and no prompt) and keeps the session; refused between turns, at an open prompt and while someone else types there. A door with `send` does not have it: no door has `interrupt` until it is named |
| `session.start` | `start` | `project`, `prompt`, `agent`?, `mode`? | Below |
| `capacity.status` | `view` | none | The machine verdict, read only: what `agent-nexus capacity status --json` prints ([machine-capacity contract](../../../../docs/contracts/machine-capacity.md)) |
| `environment.status` | `view` | none | Agent Environment's environments, read only (below) |

Any other method answers `not_implemented`. Unknown fields at any level, a wrong
type, a control character where one line is expected, or a line over 64 KiB
answer `bad_request`. Errors: `bad_request`, `not_implemented`, `forbidden`
(scope, door, caller), `rejected` (the request was valid and refused or failed),
`off`.

**Reading another machine's verdict** (`src/remote-capacity.ts`, capacity roadmap
2.1; the reader the spawn roadmap's 6.1 reuses). This side runs the owner's own
`ssh -o BatchMode=yes -o ConnectTimeout=15 -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no -o RequestTTY=no -- <host> agent-nexus remote rpc`
(no forwarding the owner's ssh config names opens for a read) and sends
the one line `{"id":1,"method":"capacity.status"}` on stdin. It adds no method and
installs nothing there; the far side answers only while its owner gave `remote ssh on`.
Every failure is an answer, never a throw, and any exit but 0 is a failure whatever
the output says: `no-ssh`, `ssh-failed` (exit 255),
`timeout`, `too-large`, `no-nexus` (exit 127), `off`, `not-answered` (any other
error), `bad-reply`, `bad-host` (a name ssh could read as an option is never dialled).
A reason outside the verdict's codes is kept as `other`. A reading ends at its timeout
(10 s by default), and its pipes are closed then, even when the killed `ssh` leaves
something holding them open. Its only caller today is a crowd run with
`crowd settings set targetRoom on`.

**Environments** (`environment.status`, road-to-environments-started-from-nexus 5.3).
One `agent-environment status --json --read-only` per request: no sweep, nothing
written, nothing kept. The answer is a whitelist. A door without `titles` gets
numbers, `{installed: true, total, states: {ready: n, stopped: n, …}}`; a door with
`titles`, and your own login, get `{installed: true, environments: [{id, state,
url, lifetimeDeadline}]}`, where `url` is the address on this machine only
(loopback, else null) and `lifetimeDeadline` the lifetime clock's ISO deadline,
else null. No secret name, share address or holder, bind address, folder,
database, file, manifest, Compose project or warning text is ever passed on.
Agent Environment not installed answers `{installed: false}`; one that does not
answer, fails or speaks another contract is `rejected` with a sentence naming the
reason, never its output. Opening stays a person's act on the machine itself: no
method starts, stops, extends, shares or removes an environment
([Agent Environment's contract § Who may open](../../../agent-environment/docs/contracts/environment.md)).

## Starting from outside (6.2, 6.4)

Settings in `remote.json` under `start`, all off or empty until you set them:

| Setting | CLI | Default |
|---|---|---|
| `projects` | `remote start allow|deny <project>` | none |
| `productionProjects` | `remote start allow <project> --production`; off only with `remote start unmark <project>` | none |
| `production` | `remote start production on|off` | off |
| `unknown` | `remote start unknown on|off` | off |
| `elevated` | `remote start elevated on|off` | off |

A `session.start` is checked in this order; the first that fails refuses it:

1. The door has `start`, `remote ssh` is on, and the caller is not an agent session.
2. The same door and request id already started: the first start's receipt
   answers (`replay: true`) and nothing starts.
3. `mode`: absent or `default` passes. Above the default needs `elevated`; with it
   on the start is still refused, because `run -p` carries no permission mode and
   a wish is never dropped silently. `plan` is refused for the same reason: the
   start would run above the wish.
4. The project name matches a known, unarchived project (a name no project has is
   always refused; two that fit is a refusal asking for the whole name).
5. A project not in `projects` needs `unknown`.
6. A production target needs `production`. Production: listed in
   `productionProjects`, or a marker (`prod`, `production`, `prd`, `live`) in its
   name or in any folder of its start path, both as stored and as its real path
   (`realpathSync.native`), so `/srv/production/app` and a link to a production
   folder count (the harness's `isMarker`). A start folder that cannot be
   resolved is refused (`not-startable`): whether it is production cannot be told.
   The mark is apart from the registration: `deny` keeps it, so a denied project
   reached through `unknown` is still production; only `remote start unmark`
   takes it off, and that opens more (below).
7. Agent and account resolve as `voice start` resolves them; then the start runs
   through `run -p` with the idempotency key `rd1.<sha256(door name.id, request id)>`, and its first
   prompt is a `{mode:"remote", seen:false}` turn. The answer carries
   `start:"remote"`, `seen:false`.

Each refusal is a sentence in the response and a note in
`<root>/remote-notes.json` (code, door, project id, time; never the prompt or the
name as said), shown as one Needs-you item and under Settings › Remote. The item
carries the count, the last code and door, and the window words it in its own
language. `remote notes clear` is its way out.

## A send, once

A `send` through a door is delivered once per door (`<name>.<id>`) and request id.
A retry with the same id answers the first status with `replay: true` and a
sentence saying it was answered before, and delivers nothing; one arriving while
the first is still being delivered is refused with a sentence. The receipts are in
`<root>/remote-sends.json`: a hash of door and id, the status and the time, never
the text, the session or a reason (a reason can name the session). A receipt lasts a day
(an unfinished one five minutes), at most 200 are kept, newest last; deleting the
file only makes a later retry a new request.

## Who is the caller

`remote rpc` reads the host facts once per connection (`startersHere`). Inside an
agent session it refuses every method, with or without a door: an agent never
reaches a door locally by naming it. Where the process table cannot be read
(Windows today), every method that acts is refused, with or without a door
(`approval.*`, `question.answer`, `needs.later`, `send`, `session.start`); only
the viewing methods answer (`needs.list`, `needs.summary`, `capacity.status`,
`environment.status`). On such a machine doors are view-only
until the table can be read: a local agent could otherwise reach them through
`ssh localhost` with any key that logs in.

The management commands follow one rule: a change that opens more needs a caller
that is not an agent session, and is refused where the process table cannot be
read; a change that closes works for every caller. Opening: `remote ssh on`,
`remote clips on`, `remote clip-drafts on`, `remote rc on`, `door add`, `door set` adding a scope or
`--titles`, `start allow` of a project not yet allowed, `start
production|unknown|elevated on`, `start unmark`. Closing: every `off`, `door rm`,
`door set` narrowing or `--no-titles`, `start deny`, `start allow --production` of
a project already allowed, `notes clear`. The check compares remote.json before
and after the change under its write lock, so a refused change writes nothing. On
a machine whose process table cannot be read, remote access can be turned off but
not on.

## Threat model

| Threat | Answer | Test (`tests/remote-doors.test.ts`) |
|---|---|---|
| (a) A stolen door key | It calls only its door's scopes; `door rm` or a scope taken away refuses the next request; no start without `start`, none outside registered projects unless `unknown`, none into production (marked, or a marker anywhere on its real start path) unless `production`, no elevated mode | "(a) a door answers only its scopes…", "(a) allow-once needs `approve`…", "(a) a removed door is refused…", "(a) a scope taken away…", "(a) `remote ssh off` closes every door too", "switch `unknown`…", "switch `production`…", "switch `elevated`…", "session.start: a door without `start`…", "…matches no known project…", "(a) deny keeps the production mark…", "(a) production is read from every folder of the start path…" |
| (b) Agent output as caller | Refused for every method inside an agent session; where the process table cannot be read, only viewing answers; a management change that opens more is refused for an agent session and an unreadable table | "(b) inside an agent session…", "(b) where the process table cannot be read…", "raising a remote setting from inside an agent session…", "lowering a remote setting always works…" |
| (c) Replay | Door (`<name>.<id>`) and request id are the idempotency key: the same start twice starts one session, the same send twice delivers once; a door added again under its name is a new door | "session.start: a registered project starts once…", "(c) a send with the same door and request id…", "(c) a send still being delivered…", "(a) a door removed and added again…" |
| (d) Injection through names or params | Door name grammar; strict params; 64 KiB line limit | "door names: …", "a door name written into remote.json by hand…", "(d) malformed requests are bad_request…" |
| (e) Titles to a vendor cloud | Numbers only unless the door has `titles` | "(e) needs.summary is numbers only…", "(e) needs.list over a door without titles…" |
| (g) Environment names and addresses to a vendor cloud | `environment.status` is numbers only without `titles`; with them id, state, loopback address and lifetime deadline; never a share address, secret name or folder; no method opens, shares, extends, stops or removes an environment | "(g) environment.status over a door without titles is numbers only…", "(g) environment.status: the owner's own login reads it with titles…", "(g) no remote method opens an environment…", "(g) the reading behind environment.status is one `status --json --read-only`…" |
| (f) A remote turn passing as the owner's | Never `seen`; never counts as owner text; a hosted session gets no Enter | "(f) send through a door reaches a chat…", "(f) … presses no Enter" |

Honest limits: a door key is a file on a device. Anyone holding it can do what its
scopes allow until you remove the door. An agent on this machine that can read a
key in `~/.ssh` can use it through `ssh localhost`; the far side's process has no
agent above it. Keep door keys on the devices they belong to.

## Ways out

`remote door rm <name>` · `remote start deny <project>` (an id whose project is
gone is taken too) · `remote start production|unknown|elevated off` · `remote ssh
off` · `remote notes clear` · deleting `<root>/remote-sends.json` · removing the
key's line from `authorized_keys`. All of them work from any caller.
