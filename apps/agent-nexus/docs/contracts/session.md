# Session contract

Status: v1. Source: `agents/roadmaps/road-to-one-session-behind-every-door.md`
(S-D6 to S-D8, S-D12, S-D13; steps 5.1 and 5.2). Which verb works on which
session kind, and at which MCP tier: [the session matrix](session-matrix.md).

Code today: `src/bridge/claude-bridge.ts`, `codex-bridge.ts`, `acp-bridge.ts`
(the bridges), `src/commands/bridge.ts` (the `bridge` command that writes the
lines), `src/timeline/events.ts` (the event model), `src/bridge/inbox.ts`
(answers from outside the chat). The line check: `src/contract/session-line.ts`.
The pure session rules (refs, the continue decision, the resume preflight):
`packages/agent-core`, vendored as `src/vendor/agent-core`. A typed client over
this page: `packages/agent-sdk`, whose line check a root test holds identical to
Nexus'.
The replay that holds the bridges to this document:
`tests/session-contract.test.ts`.

Every section says what exists **today** and marks what is **planned**, with
the roadmap step that builds it. A planned part is not a promise of its shape
until its step lands; this document changes in the same change as that step.

## One session, many doors

A session started from the app, the terminal, Nexus Voice, the SSH door or an
MCP client is the same session. The doors differ in what they may do, never in
what the session is:

- **The bridge decides alone.** Whatever a door sends, the process that owns the
  session decides whether it applies (spec §13.5). A written request means
  queued, never done.
- **No door widens a permission.** No door bypasses approvals, picks a mode
  outside `default`, `acceptEdits`, `plan`, `auto`, or adds an "always allow"
  rule except the chat view itself.
- **MCP never streams a session** (S-D12): `start` returns a handle, `wait` is
  short-bounded, watching stays on the bridge.
- **A chat belongs to its window** (OQ-S4, answered never): it ends when its
  window closes; a terminal attaches between turns only.

## Session identity

A session is named by its **key**: `provider/account/sessionId`.

| Shape | Meaning |
|---|---|
| `claude/<account>/<uuid>` | A Claude session. For a new chat Nexus mints the id and starts Claude with `--session-id`, so the key is known before the first turn. |
| `claude/<account>/new` | A new Claude chat whose minted id the agent refused: it goes on unnamed until the agent's `init` names it. |
| `codex/<account>/<threadId>`, `codex/<account>/new` | A Codex thread; `new` until `thread/start` answers. |
| `acp/<agent>/<sessionId>`, `acp/<agent>/` | A session of an ACP agent; empty until `session/new` answers. |

The `{bridge:"session"}` line carries the real key once it is known. **Planned
(Phase 2.1):** refs `last` (this folder, at the keyboard only), a unique prefix
and a title resolve to a key; an ambiguous ref answers with a list.

## Operations

The session core (S-D6) offers nine operations. Today they are separate commands
per kind. `packages/agent-core` holds the first pure rules (refs, continue,
resume preflight); **planned (3.1):** the rest of the core there, called by the CLI,
the app, Voice, the SSH door and MCP, with behaviour unchanged.

| Operation | Today | Planned |
|---|---|---|
| **start** | Hosted: `host start [--prompt T]`. Chat: `bridge --new [profile] --cwd DIR`. Terminal: `run`. Headless: none. | `nexus [prompt]`, `--bg` (1.2); `nexus -p` (4.1); an idempotency key (below; 4.4) |
| **resume** | `sessions resume <session> [--how continue\|fork\|account\|brief] --yes` (dry run without `--yes`); chat: `bridge <session>` | `-c`, `-r`, refs (2.1–2.3); a running session is attached, never started twice (2.4) |
| **send** | Chat window: the `send` / `steer` command on the bridge's stdin. From outside: `send <session> <text\|->` (below): a chat through its bridge inbox, between turns only; a hosted session typed through the input lease (`continue` does the same with a fixed text). | The SSH door, Voice and MCP through the same inbox (Phases 7, 8) |
| **answer** | Chat window: `approve`, `deny`, `answer`. From outside (`answer <session> <id> allow\|deny [--reason]`, `needs allow\|deny`, `remote rpc` `approval.allow_once` / `approval.deny`): allow-once and deny only, through the inbox; a request older than 120 s expires. A question can only be skipped from outside. | Questions answered with their answers from outside; "always allow" stays in the app |
| **interrupt** | Chat: `interrupt` on stdin (drops the queue; open approvals: see States) | From any door through the inbox (not built with 3.2) |
| **end** | Hosted: `host end <session> [--yes]`. Chat: `close` on stdin, or closing its window. | `end` in the core (1.3) |
| **list** | `sessions --json`, `host list --json`, `needs --json`, `launches --json` | One list in the core across kinds (3.1) |
| **stream** | Chat only: the bridge's stdout lines (below). History: `timeline <session> --json` pages of the same events. | Unchanged; MCP gets a bounded `wait`, never a stream (S-D12) |
| **what works now** | Not an operation. A client learns it by trying: a refused command answers `{bridge:"error"}`. | An answer per session: which of the operations above apply in its kind, state and provider (below; 3.1) |

### What works now (planned shape)

```ts
type WhatWorks = {
  v: 1;
  key: string;
  kind: "hosted" | "chat" | "terminal" | "headless";
  state: ChatState | LaunchStatus;          // see States
  ops: Partial<Record<"send" | "steer" | "answer" | "interrupt" | "end" | "review" | "set-model" | "set-mode", true | string>>;
  // `true`: offered; a string: not offered, and why ("held by the chat in Agent Nexus").
};
```

What the bridges offer today, which this answer will report:

| Command | Claude | Codex | ACP |
|---|---|---|---|
| `steer` | queued like `send` | added to the running turn (`turn/steer`) | queued like `send` |
| `answer` | answers the question | sent as the next message | sent as the next message |
| `review` | refused | `review/start` | refused |
| `set-model` | `set_model` | taken by the next turn | refused |
| `set-mode` | `set_permission_mode`, the four modes only | taken by the next turn | refused |

## Commands (stdin of `agent-nexus bridge`)

One JSON object per line. Today only the chat window writes them.

```ts
type TurnInput = { mode: "typed" | "voice" | "remote" | "mcp"; seen: boolean };

type Command =
  | { cmd: "send"; text: string; attachments?: Attachment[]; input?: TurnInput }
  | { cmd: "steer"; text: string; input?: TurnInput }
  | { cmd: "approve"; id: string; always?: boolean }
  | { cmd: "deny"; id: string; message?: string }
  | { cmd: "answer"; id: string; answers: Record<string, string> }   // by question text
  | { cmd: "interrupt" }
  | { cmd: "review"; target: "uncommitted" | { baseBranch: string } }
  | { cmd: "set-model"; model: string }
  | { cmd: "set-mode"; mode: "default" | "acceptEdits" | "plan" | "auto" }
  | { cmd: "close"; reason?: "user" };                            // "user": closed on purpose, reads as done
```

A line that is not JSON answers `{bridge:"error", message:"not a JSON command"}`.

## Lines (stdout of `agent-nexus bridge`)

One JSON object per line: a **bridge line** (`bridge`: the connection's own
status) or an **event line** (`event`: the session's timeline). A line is never
both.

### Version field (S-D7)

Every line may carry `v`, the contract's major version.

- **Today** no line carries it; a missing `v` reads as `1`.
- **Planned (before any outward door, Phase 5 before 6):** the bridge writes
  `"v":1` on every line.
- A reader that meets a `v` it does not know refuses the line and says so; it
  never guesses.

### Bridge lines

| Line | When | Fields |
|---|---|---|
| `{bridge:"ready", key, mode}` | The agent is started. Claude: first line. Codex, ACP: after the history and after `session` for a new thread. | `key`: the key it started under; `mode`: the permission mode (`default` for Codex and ACP) |
| `{bridge:"session", key, model, mode, commands}` | The agent named the session: Claude at its first `init`, once; Codex and ACP for a new session only. A resumed Codex or ACP session gets none. | `model`, `mode`: string or null; `commands`: the agent's slash commands (Claude), else `[]` |
| `{bridge:"queued", count}` | A message waits for the turn to end, or the queue changed after a turn | `count`: whole number ≥ 0 |
| `{bridge:"suggestion", text}` | Claude predicted the next prompt (`--prompt-suggestions`); shown greyed, never stored | |
| `{bridge:"error", message}` | A command was refused, the agent failed to start, or the session could not be opened | `message`: a sentence for a person (see Errors) |
| `{bridge:"exit", code}` | The agent ended; the last line | `code`: its exit code, or null for a signal or a start that failed |

### Event lines

`{event: E}`, where `E` is one of the events below (`src/timeline/events.ts`,
the event model v1). The same events make up the pages of
`timeline <session> --json`. Nothing is dropped: an item the mapper does not
know becomes `unknown` with its kind. Optional fields are absent, never `null`,
unless the table says null.

| `t` | Fields | Notes |
|---|---|---|
| `turn` | `id`, `at` (ISO or null), `input?` | A prompt starts a turn. The bridge writes it with `message` when it sends the prompt (the agent does not echo it). |
| `message` | `id`, `role` (`user`\|`assistant`), `text`, `images` (count) | |
| `message.delta` | `id`, `text` | Live only: text before message `id` is complete |
| `thinking` | `id` | |
| `tool.started` | `id`, `name`, `summary`, `input` (object), `parentToolId` (string or null) | |
| `tool.finished` | `id`, `ok`, `summary` | |
| `diff` | `toolId`, `path`, `added`, `removed`, `hunks` | Each hunk: `oldStart`, `newStart`, `lines` (each starting with " ", "+" or "-") |
| `plan` | `id`, `text` | |
| `approval.requested` | `id`, `tool`, `summary`, `input`, `rule?`, `card?` | `rule`: what "Always allow" adds, in words. `card`: the harness's owner card; its shape belongs to the harness (4.1, 4.6) and is not versioned here. |
| `approval.card` | `id`, `card` | Live only: the card of an open request changed |
| `approval.resolved` | `id`, `decision` (`allow`\|`deny`) | |
| `question.requested` | `id`, `toolId?`, `questions` | Each question: `question`, `options` (strings), `multiSelect?` |
| `question.resolved` | `id`, `answers` (object of strings, or null: skipped) | |
| `subagent.started` | `id`, `type`, `description` | |
| `subagent.finished` | `id`, `ok`, `agentId?` | |
| `limits` | `status`, `resetsAt` (ISO or null) | |
| `turn.end` | `ok`, `durationMs` (or null), `costUsd` (or null) | |
| `usage` | `id`, `input`, `output`, `cacheRead`, `cacheWrite` | Once per assistant message |
| `error` | `message` | An error the agent reported inside the conversation |
| `notice` | `id`, `kind` (`task`\|`compacted`), `text` | A line the agent's program adds in the user role |
| `unknown` | `kind` | E.g. `unparsable`, `codex-request:<method>` |

### Input provenance

A turn's `input` says how its text arrived when the owner did not type it
(harness 8.4; Nexus Voice D7):

- `mode`: `voice`, `remote` (the SSH door, Remote Control) or `mcp`; `seen`: the
  person saw the text on screen before it was sent (a voice transcript they read).
- **A typed turn carries no `input`**, so it stays byte-identical to what it was
  before provenance existed. `{mode:"typed"}` is never written.
- Only `voice` with `seen: true` counts as the owner's words for a consequential
  action (`countsAsOwner` in `src/approvals.ts`); `remote`, `mcp` and unseen voice
  never do.
- **Today** the bridges accept `input` on `send` and `steer` and write it on the
  `turn`. `agent-nexus send` into a chat sets `{mode:"remote", seen:false}`: the
  CLI cannot show that a person typed it (any process with a shell can run it),
  so it is outside input and never the owner's words, and it never claims the
  window typed it. A Codex `steer` into a running turn does not carry it (the
  agent's `turn/steer` has no field for it). Text typed into a **hosted**
  session reaches a terminal program as keystrokes and carries no `input`.
- **Planned:** Voice, the SSH door and MCP set their own mode through the same
  inbox; an MCP call always counts as not typed by the owner (8.3).

## States

### A chat, read from its lines

| State | Entered on | Left on |
|---|---|---|
| `starting` | the bridge process starts | `ready`, or `error` + `exit` |
| `idle` | `ready`; `turn.end` with `queued` count 0 | a `turn` |
| `running` | a `turn` | `turn.end` |
| `waiting` | `approval.requested` or `question.requested` while running | the matching `approval.resolved` / `question.resolved`, or an `interrupt` |
| `ended` | `exit` | — |

`queued` counts messages waiting behind the running turn. An interrupt drops
the queue. **Today the bridges differ on the open approvals:** ACP answers each
as cancelled and writes `approval.resolved` with `deny`; Claude drops them
without a line; Codex leaves them to the agent. A client clears its open cards
itself on interrupt until this is one behaviour.

### A session Nexus started, read from its launch record

`sessions --json` → `launch.status` (`src/launches.ts`): `live`, `unknown` (no
proof either way yet), `paused` (stopped with a transcript), `interrupted`
(stopped before a transcript), `failed` (did not start: `failReason`), `ended`
(closed on purpose). A hosted session also has `alive` in `host list --json`.

## Errors

**Today** an error is a sentence for a person in `{bridge:"error", message}`;
there is no machine code. The situations:

| Situation | Message (shape) | The process |
|---|---|---|
| No such session | `no Claude or Codex session <ref>` | exit code 1 |
| The session runs in its terminal in Agent Nexus, in another terminal, or from an earlier start | `<key> is open in its terminal…`, `…is running in a terminal…`, `…is still running from an earlier start…` | exit code 1 |
| Another holder has the input lease | the lease's own sentence | exit code 3 |
| The agent failed to start | the spawn error, then `{bridge:"exit", code:null}` | |
| A command line is not JSON | `not a JSON command` | goes on |
| Approve, deny or answer an id that is not open | `no open approval <id>`, `no open question <id>` | goes on |
| A mode outside the four | `permission mode <m> is not offered in the client` | goes on |
| A command the agent does not offer | `Claude has no review command here…`, `<cmd> is not offered for ACP agents…` | goes on |
| An attachment refused | the attachment's own sentence | goes on |
| An agent-side failure (Codex or ACP JSON-RPC error) | the agent's message | goes on |

A request from outside the chat gets an acknowledgement in the inbox:
`applied` (an answer: it was still open, now answered; a message: sent as the
next turn), `rejected` with a reason (answered elsewhere, not open, or not a
valid request) or `expired` (older than 120 s before the bridge could take it;
never applied or delivered late). `needs allow|deny` exits 2 when it was not
applied.

### From outside the window: `send` and `answer` (3.2, 3.3)

The bridge inbox (`src/bridge/inbox.ts`) holds two kinds: `answer` (allow-once or
deny an open approval by its id, with an optional deny reason the agent gets) and
`message` (text for the next turn). The bridge decides alone: an answer applies
only while its approval is open; a message is sent only between turns, so while a
turn runs it waits in the inbox, and at 120 s it expires. No field asks for
"always allow"; a planted one is ignored.

`agent-nexus send <session> <text|->` and `agent-nexus answer <session> <id>
allow|deny [--reason T]` route by who holds the session: a chat window (its
bridge's input lease) → the inbox; else a hosted session → `send` types through
the input lease, `answer` is refused (approvals are answered in its terminal);
else refused with the command that hosts it. `--json` prints one line:

```ts
type DoorResult = {
  v: 1;
  op: "send" | "answer";
  key: string;
  via: "chat" | "host" | null;      // null: refused before a route
  id?: string;                      // answer: the approval id
  status: "delivered" | "applied" | "queued" | "refused" | "expired";
  reason: string;                   // a sentence for a person
  code?: "not_offered" | "not_open" | "lease_held" | "bad_command";  // the planned codes above
  input?: TurnInput | null;         // send: the label on the turn; null through a terminal
};
```

Exit codes: 0 delivered, applied or queued (`--no-wait`), 1 refused, 2 expired.
Without `--no-wait`, `send` waits for the chat's acknowledgement; when no bridge
takes the message within 120 s it is withdrawn from the inbox and reported
expired.

**Planned:** every `bridge:"error"` gains an optional `code` beside its message
(`not_found`, `held_elsewhere`, `lease_held`, `not_open`, `not_offered`,
`refused_attachment`, `bad_command`, `agent_failed`). The message stays the
person's text; a client branches on `code` only. Until then a client shows the
message and does not parse it.

## Start idempotency (S-D8; planned, 4.4 and 8.1)

`start` takes an **idempotency key** chosen by the caller. The same key always
gets the answer of its first start, never a second session.

| Answer | Meaning | The caller |
|---|---|---|
| `accepted` | The key is recorded; the start is under way; no session key yet | polls with the same key |
| `started` | The session runs; the answer carries its key | uses the key |
| `failed` | It did not start; the answer carries the reason; nothing runs | may start again with a new key |
| `unknown` | The key is recorded but its outcome is lost (a crash between the record and the result) | lists sessions before anything else; never retries blindly |

The record survives a restart of the process that answered: the engine's
idempotency cache is in memory only (S10) and is not enough. **Today** the
nearest thing is the minted Claude session id of a new chat and its launch
record (`origin`, `startedAt`); no door takes a key.

## Versioning

- One major version per line (`v`). Version 1 is this document.
- **Within a version** a writer may add an optional field or a new event or
  bridge kind, in the same change as this document and the line check.
  Removing or renaming a field, changing its type or meaning, or making an
  optional field required is a new major version.
- **A writer is strict:** every line it writes passes `checkLine` in
  `src/contract/session-line.ts`; CI replays recorded streams through each
  bridge's own mapping and fails on one line that does not
  (`tests/session-contract.test.ts`).
- **A reader is tolerant within its version:** it ignores a field it does not
  know, treats an event `t` it does not know as `unknown`, and ignores a bridge
  kind it does not know. It refuses a line whose `v` it does not know.

## Gaps between today's lines and this contract

- No line carries `v` yet (planned before any outward door).
- `bridge:"error"` has no machine `code` (planned).
- `ready` comes first for Claude but after the history (and after `session`)
  for Codex and ACP; a client must not take `ready` as "nothing came before".
- A resumed Codex or ACP session writes no `session` line; its key is the one
  it was started with.
- On interrupt only ACP writes `approval.resolved` for the open approvals;
  Claude and Codex write none.
- A Codex `steer` into a running turn loses its `input`.
- `send` into a hosted session carries no `input` label: a terminal program
  takes keystrokes, and its transcript records the text as typed.
- A question cannot be answered with its answers from outside, only skipped.
- `start` from outside the chat window, the idempotency key and "what works now"
  do not exist yet (Phases 3 and 4).
