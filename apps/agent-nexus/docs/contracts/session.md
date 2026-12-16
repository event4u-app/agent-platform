# Session contract

Status: v1. Source: `agents/roadmaps/road-to-one-session-behind-every-door.md`
(S-D6 to S-D8, S-D12, S-D13; steps 5.1 and 5.2). Which verb works on which
session kind, and at which MCP tier: [the session matrix](session-matrix.md).

Code today: `src/bridge/claude-bridge.ts`, `codex-bridge.ts`, `acp-bridge.ts`
(the bridges), `src/commands/bridge.ts` (the `bridge` command that writes the
lines), `src/timeline/events.ts` (the event model), `src/bridge/inbox.ts`
(answers from outside the chat). The line check: `src/contract/session-line.ts`.
The pure session rules (refs, the continue decision, the resume preflight, the
list across kinds, what works now, the decision halves of send, answer, start
admission and `host end`): `packages/agent-core`, vendored as `src/vendor/agent-core`. A typed client over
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
per kind. `packages/agent-core` holds their pure decisions (3.1): refs,
continue, the resume preflight, the list across kinds (`listAcross`), what works
now (`whatWorks`), the route and answer of `send` and `answer` and the bridge's
side of the inbox, start admission and `host end`'s refusal. The commands gather
the facts and act; their behaviour did not change. **Planned:** the app, Voice,
the SSH door and MCP call the same core.

| Operation | Today | Planned |
|---|---|---|
| **start** | Hosted: `host start [--prompt T]`. Chat: `bridge --new [profile] --cwd DIR`. Terminal: `run`. Headless: `run -p <prompt\|-> [account] [--idempotency-key K]` (below). | `nexus [prompt]`, `--bg` (1.2); the short name for `-p` waits for OQ-S1; the four-answer key for MCP (8.1) |
| **resume** | `sessions resume <session> [--how continue\|fork\|account\|brief] --yes` (dry run without `--yes`); chat: `bridge <session>`; terminal: `run -c`, `run -r [<session>]`; headless: `run -p <prompt> -r <session>` (below) | `-c`, `-r`, refs (2.1–2.3); a running session is attached, never started twice (2.4) |
| **send** | Chat window: the `send` / `steer` command on the bridge's stdin. From outside: `send <session> <text\|->` (below): a chat through its bridge inbox, between turns only; a hosted session typed through the input lease (`continue` does the same with a fixed text). | The SSH door, Voice and MCP through the same inbox (Phases 7, 8) |
| **answer** | Chat window: `approve`, `deny`, `answer`. From outside (`answer <session> <id> allow\|deny [--reason]`, `needs allow\|deny`, `remote rpc` `approval.allow_once` / `approval.deny`): allow-once and deny only, through the inbox; a request older than 120 s expires. A question can only be skipped from outside. | Questions answered with their answers from outside; "always allow" stays in the app |
| **interrupt** | Chat: `interrupt` on stdin (drops the queue; open approvals: see States). Hosted: `host interrupt <session> [--json]` (`anx stop`, MCP `session_interrupt`): Esc, pressed only while the window shows "esc to interrupt" and no prompt (Claude, Codex); refused between turns, at an open prompt (Esc would answer it: council 2026-12-15) and on a held lease; the session keeps running. `{v:1, op:"interrupt", key, via, status:"interrupted"\|"pressed"\|"refused", reason, code?}`, exit 0 pressed, 1 refused | A chat from outside its window through the inbox |
| **end** | Hosted: `host end <session> [--yes]`. Chat: `close` on stdin, or closing its window. | `end` in the core (1.3) |
| **list** | `sessions --json`, `host list --json`, `needs --json`, `launches --json`. The join across kinds (a hosted window and the transcript it writes are one row; a window before its first turn is a row of its own) is the core's `listAcross` / `matchHostedRows`; the ref resolver and `sessions` use it. | One `list` verb over that join that also carries needs and launches |
| **stream** | Chat only: the bridge's stdout lines (below). History: `timeline <session> --json` pages of the same events. `chat <session>` (5.3) is the reference client: a plain line view over those lines, through the agent SDK copy only (no bridge import). | Unchanged; MCP gets a bounded `wait`, never a stream (S-D12) |
| **what works now** | In the core (not yet a CLI verb): `whatWorks(facts)` answers per session which of the operations above apply in its kind, state and provider (below). A client still learns it by trying: a refused command answers `{bridge:"error"}`. | A door that answers it (a CLI verb, the MCP tier) |

### What works now (in the core, not yet a CLI verb)

`whatWorks` in `packages/agent-core` (`src/works.ts`) gives this answer; the
facts it takes are the key, the kind, the state, the provider, whether the asker
is the chat's own window or a door outside it, and who holds a hosted session's
input lease. Every operation is named, `true` or a reason.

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

What the bridges offer in a chat's window, which this answer reports (from
outside the window only `send` and, while an approval waits, `answer` go through
the inbox (a waiting question can only be skipped from outside, so `answer` says so
when the asker passes `waitingOn: "question"`); the rest is "held by the chat in Agent Nexus"; `answer` and
`interrupt` need a waiting or running turn; a hosted session takes typed `send`,
`interrupt` (Claude and Codex) and `end`, the rest in its terminal; a session in its own terminal, a headless
turn, and one that is paused, ended or failed take nothing):

| Command | Claude | Codex | ACP |
|---|---|---|---|
| `steer` | queued like `send` | added to the running turn (`turn/steer`) | queued like `send` |
| `answer` | answers the question | sent as the next message | sent as the next message |
| `review` | refused | `review/start` | refused |
| `set-model` | `set_model` | taken by the next turn | refused |
| `set-mode` | `set_permission_mode`, the four modes only | taken by the next turn | refused |

## Headless (`run -p`; 4.1–4.4)

`agent-nexus run -p <prompt|-> [account] [-c | -r <session>] [--output-format text|json|stream-json] [--idempotency-key K] [--provider claude|codex] [--cwd DIR] [--model M] [--effort E] [--force]`
runs one turn without a window. Code: `src/commands/headless.ts` (the command),
`src/headless.ts` (the turn's lines, the result, the key store's rules).

- **Read only in front of an account name.** `run work -p …` hands `-p` to
  Claude as before; `run -p …` is this. `-p` takes the next word as the prompt
  unless it is a flag (`run -p -c "go on"`); `-` reads the prompt from stdin.
- **What runs.** Claude: `claude -p --output-format stream-json --verbose`
  with `--session-id <minted uuid>` (a start, so the key is known before the
  first line) or `--resume <id>`. Codex: `codex exec --json [resume <id>] -`.
  The prompt goes in on stdin, never on the command line. The account is the one
  named, else the one a plain start picks for the folder (its folder rules and
  pick record). The tool keeps its default permission mode: `-p` takes no tool
  flags after `--`, and no switch picks a mode (S-D4).
- **Approvals.** Nobody can be asked: Claude denies every tool that needs an
  approval and lists it in its result (`permission_denials`). Each becomes
  `approval.requested` + `approval.resolved` `deny` on the stream and a row in
  `denied`; the run ends `denied`. `codex exec` asks for none.
- **Continue.** `-r <session>` (a ref, an id or a key) continues that session
  in the folder it ran in, on its own account and tool; there is no picker, so
  `-r` without a session is refused. `-c` is `last`, so it works at the keyboard
  only (S-D5) and is refused from a script or with `-` as the prompt. A full key
  opens its own profile and no other; an account after `-r` scopes the lookup.
  A session that already runs (hosted, or in its chat window) is refused,
  naming `send`; it is never started twice.

### Output

- `text`: the final answer only, on stdout; a refusal, a denial or a failure
  also says why on stderr.
- `json`: one object, every field always present, the same for Claude and Codex:

```ts
type PrintResult = {
  v: 1;
  op: "print";
  provider: "claude" | "codex";
  account: string | null;
  key: string | null;                  // provider/account/sessionId
  status: "done" | "failed" | "denied" | "refused";
  answer: string | null;               // the final answer
  denied: { tool: string; summary: string }[];
  reason: string | null;               // a sentence for a person
  code: "approval_denied" | "agent_failed" | "guard" | "duplicate_start" | "held_elsewhere" | null;
  durationMs: number | null;
  costUsd: number | null;              // Claude: the session's total so far (after -r too); Codex: null
  input: { mode: "remote" | "mcp"; seen: false } | null; // the turn's label; null when refused before a turn
};
```

- `stream-json`: contract lines, each with `"v":1`: `bridge:"ready"` (the key;
  a new Codex thread is `codex/<account>/new` until it is named), the prompt as
  `turn` (`input:{mode:"remote",seen:false}`, as `send` labels outside text;
  `mcp` when an MCP server started the run) and
  a user `message`, `bridge:"session"` for a new session, the events, and
  `bridge:"exit"` with the tool's exit code last. A refusal is one
  `bridge:"error"` line.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | done |
| 1 | an error: a bad argument, no such session or account, the tool failed or exited without a result |
| 4 | done, but an approval was denied (the answer may be partial) |
| 86 | refused before anything ran: the single-load guard, a folder rule that refuses starts, a lent account, a used idempotency key, a session held elsewhere (the single-load guard's own code) |

An argument or lookup error prints `error: …` on stderr and exits 1 in every
format; everything after the target is known answers in the chosen format.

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
  | { cmd: "close"; reason?: "user" }                             // "user": closed on purpose, reads as done
  | { cmd: "clear"; carry?: BridgeCarry }                          // Claude, Codex, ACP; a new session goes on the conversation
  | { cmd: "compact" };                                            // Claude, Codex (ACP: compact-refused, unsupported)

interface BridgeCarry {
  kind: "handoff" | "note" | "none";
  notePrompt?: string;        // note: this one turn runs first; the clear follows its end
  notePath?: string;          // the file the note turn writes; read for its size only
  maxNoteBytes?: number;      // a larger (or empty) note is not carried: kind "none"
  firstPromptPrefix?: string; // in memory only, put in front of the first message to the successor
  pins?: number;              // a count, for the divider
  automatic?: boolean;        // cleared by the global setting, not by a click
}
```

**Clear** (road-to-a-window-that-keeps-its-conversation 3.1, D3). Refused — never
queued — while a turn runs, an approval or a question is open, messages wait,
subagents run, or the input is held elsewhere (`clear-refused`). Otherwise, for
`note` the note turn runs on the session first, and the clear goes on only when
that turn succeeded and wrote the note file (a note left from an earlier clear is
not this one); otherwise it answers `clear-failed`. Then a successor session starts
under a new id, in the folder the session works in now (a linked worktree stays).
Nothing moves until the successor is confirmed: once it stayed up for 3 s it gets the
first message typed meanwhile (or the next one) as its first turn, and its `init`
confirms it, under the id it names. The old agent runs on, untouched, until then.
On confirmation the bridge takes the successor's input lease, moves its launch
record, records the `cleared` edge (docs/lineage-contract.md) — in that order, each
undone if a later one fails — then lets the old session's lease and pending file go,
writes `session` with `clearedFrom` and `carry`, and ends the old agent. Text sent
meanwhile waits in memory (the prefix in front of the first message to the
successor). A successor that exits or refuses its first turn before its `init`, or a
hand-over that fails, answers `clear-failed`; the chat goes on in the old session and
gets that text, as it was typed. A clear with nothing typed after it stays under way
until the first message, and says so with `clear-waiting`; the window shows a line
("Clear waits for your next message") from then until `session` or `clear-failed`. An earlier part's inbox is still read for the chat, until
another bridge takes that part's lease.
**Compact** sends the agent's own `/compact` as a command: it runs as a turn, with no
user message in the timeline, and keeps the session id. Refused the same way, as
`compact-refused`.
**Codex** (probe 0.2, codex-cli 0.172.0): a clear is refused the same way, runs the
note turn first the same way, then starts the successor with `thread/start` on the
same app-server (the old thread stays loaded and untouched); the lease, launch and
edge move before `session` is written, as for Claude, and a refused `thread/start` or
a failed hand-over answers `clear-failed`. There is no grace and no `clear-waiting`:
the thread exists when `thread/start` answers. A compaction is `thread/compact/start`,
which runs as a turn of its own and draws one `compacted` notice.
**ACP** (probe 0.2, Antigravity `agy acp` 1.5.31): a clear is `session/new` on the open
connection, with the same refusals, note turn, order and `clear-failed`; the edge goes
to the agent's own event ring (`acp/<agent>`). ACP has no compaction:
`compact-refused`, reason `unsupported`. Any other agent answers both with
`unsupported`.
The Claude bridge clears by starting a successor under a minted id even though Claude
Code's own `/clear` works over `-p` stream-json from 2.1.128 on (probe 0.1: absent at
2.1.105, versions between unmeasured): an in-process clear drops the old context before
the new id is known, so it cannot keep "write before repoint" (D3), and the respawn
works on every version. A `/clear` that reaches the agent some other way is still
followed: its second `init` is a successor (`conversation_reset`, sent by 2.1.332, draws
nothing). `/compact` over stream-json works on every version probed (2.1.0 to 2.1.332);
the summary that follows arrives as a synthetic user line and is drawn as the
`compacted` notice, never as a prompt.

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
| `{bridge:"session", key, model, mode, commands, clearedFrom?, carry?}` | The agent named the session: Claude at its first `init`; the same id again (a resume, a compaction) writes nothing. Claude again when the session is followed by another — a clear the bridge started, or a new id the agent named itself. Codex and ACP for a new session, and for a clear the bridge started. A resumed Codex or ACP session gets none. | `model`, `mode`: string or null; `commands`: the agent's slash commands (Claude), else `[]`; `clearedFrom`: the key of the session before (a successor only); `carry`: `{kind: handoff\|note\|none, pins?, automatic?}`, what a clear carried (a clear the bridge started only) |
| `{bridge:"clear-refused", reason}` | A `clear` cannot run now; nothing was queued | `reason`: `turn`, `approval`, `question`, `queued`, `subagents` or `lease` |
| `{bridge:"clear-failed", message}` | The successor of a `clear` did not start, was not confirmed, or could not be handed over; the chat stays on the session it had | `message`: a sentence for a person |
| `{bridge:"clear-waiting"}` | The successor of a `clear` stood up and nothing was typed after it: the clear waits for the first message. Once per clear; ends with `session` or `clear-failed` | |
| `{bridge:"compact-refused", reason}` | A `compact` cannot run now; nothing was queued | `reason`: a `clear-refused` reason, or `unsupported` (an agent whose chat has no compaction: ACP, and any agent without a clear) |
| `{bridge:"queued", count}` | A message waits for the turn to end, or the queue changed after a turn | `count`: whole number ≥ 0 |
| `{bridge:"suggestion", text}` | Claude predicted the next prompt (`--prompt-suggestions`); shown greyed, never stored | |
| `{bridge:"draft", text, attachments}` | The bridge took a `draft` from its inbox (`clip paste --into`, clips C7): the window appends `text` to what is typed and adds each attachment as an image chip; nothing is sent | `text`: string (may be empty); `attachments`: `[{path, name}]`, each the real path of a stored clip blob `<real root>/clips/blobs/<sha256>`, built and checked by the bridge from the request's digest (the request itself carries `{sha256, name}`, never a path) |
| `{bridge:"error", message}` | A command was refused, the agent failed to start, or the session could not be opened | `message`: a sentence for a person (see Errors) |
| `{bridge:"exit", code}` | The agent ended; the last line | `code`: its exit code, or null for a signal or a start that failed |

### Event lines

`{event: E}`, where `E` is one of the events below (`src/timeline/events.ts`,
the event model v1). The same events make up the pages of
`timeline <session> --json`. Nothing is dropped: an item the mapper does not
know becomes `unknown` with its kind. Optional fields are absent, never `null`,
unless the table says null.

Any event may carry `part` (a session key): `timeline` sets it on every event of
a conversation read across clears, naming the part the event came from (a
`cleared` notice names the part it opens, `part-missing` the part that is gone).
It is absent on a one-part read and on every live bridge line. A client names
that part when it pins a message or asks for its image.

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
| `approval.requested` | `id`, `tool`, `summary`, `input`, `rule?`, `reach?`, `card?` | `rule`: what "Always allow" adds, in words. `reach`: how far that "always" reaches — `session`, `project` (this project, this person), `shared-project` (the project's shared settings) or `user` (every project of this person) — read from the same source as `rule`: Claude's suggestion destinations (`session`/`cliArg` → `session`, `localSettings` → `project`, `projectSettings` → `shared-project`, `userSettings` → `user`; several: the widest), Codex `acceptForSession` → `session`. Absent when it cannot be read: an unknown Claude destination or suggestion shape, and every ACP request (ACP names no reach for `allow_always`). **No reach, no "always":** a client offers allow once and deny only, and the Claude bridge answers an `always` on such a request once. `card`: the harness's owner card; its shape belongs to the harness (4.1, 4.6) and is not versioned here. |
| `approval.card` | `id`, `card` | Live only: the card of an open request changed |
| `approval.resolved` | `id`, `decision` (`allow`\|`deny`) | |
| `question.requested` | `id`, `toolId?`, `questions` | Each question: `question`, `options` (strings), `multiSelect?` |
| `question.resolved` | `id`, `answers` (object of strings, or null: skipped) | |
| `subagent.started` | `id`, `type`, `description` | |
| `subagent.finished` | `id`, `ok`, `agentId?` | |
| `limits` | `status`, `resetsAt` (ISO or null) | |
| `turn.end` | `ok`, `durationMs` (or null), `costUsd` (or null) | `costUsd`: only what the host states — Claude's `total_cost_usd`; an ACP agent's `usage_update.cost` sent during the turn when its currency is USD. Both are the session's cost so far, not the turn's: Claude Code restores its total on `--resume`, and states it at list price (`costBasis: "list"`) on a subscription too. A reader shows the latest value and never adds turns up. Null otherwise; never estimated, never converted. |
| `usage` | `id`, `input`, `output`, `cacheRead`, `cacheWrite` | Claude: once per assistant message. ACP: once per turn, from the prompt response's `usage` (`id`: the turn's), only when the agent reports `inputTokens` and `outputTokens`. |
| `error` | `message` | An error the agent reported inside the conversation |
| `notice` | `id`, `kind` (`task`\|`compacted`\|`cleared`\|`part-missing`), `text`, `carry?` | `task`, `compacted`: a line the agent's program adds in the user role. `cleared`, `part-missing`: written by `timeline` for a conversation across clears, never stored — `cleared` between two parts (the context was cleared there; `carry`, on this kind only: `{kind: handoff\|note\|none, pins?, automatic?}` from the recorded edge), `part-missing` in place of a part whose transcript is gone |
| `unknown` | `kind` | E.g. `unparsable`, `codex-request:<method>`, `acp:<sessionUpdate>`. The ACP bridge counts its `acp:*` and `acp-request:*` kinds per agent (`<root>/acp-unknown.json`, counts only); `agent-nexus doctor` lists them. |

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
- **`seen: true` comes only from the window's own bridge.** The chat window
  writes it on the bridge's stdin when the owner sent a transcript by key or
  button after it was on screen (the composer's send). No CLI verb takes it, and
  the inbox never carries it: any local process can run the CLI or write a file
  into an inbox, so a request's `seen` field is ignored for every mode and a
  message from the inbox is always `seen: false` (`messageInput` in
  `packages/agent-core/src/act.ts`, `labelOf` in `src/bridge/inbox.ts`).
- **Today** the bridges accept `input` on `send` and `steer` and write it on the
  `turn`. `agent-nexus send` into a chat sets `{mode:"remote", seen:false}`: the
  CLI cannot show that a person typed it (any process with a shell can run it),
  so it is outside input and never the owner's words, and it never claims the
  window typed it. `packages/agent-sdk` labels every message it sends the same
  way unless its caller declares another outside label; it never sends one
  unlabelled. A Codex `steer` into a running turn does not carry it (the
  agent's `turn/steer` has no field for it). Text typed into a **hosted**
  session reaches a terminal program as keystrokes and carries no `input`. So
  `agent-nexus voice send` into a hosted session presses no Enter: it puts the
  text into the input line and the owner submits it there, and no CLI verb
  submits spoken text where its label cannot follow. `voice send` into a chat and
  `voice start` produce `{mode:"voice", seen:false}`, which grants nothing beyond
  plain `send` and `run -p` (docs/contracts/voice.md, Who may call).
- **Live only.** The label exists on the bridge's stream and nowhere else: the
  agent's transcript records every message the bridge sent as an ordinary user
  prompt, and Nexus keeps no record of its own (the approvals record holds no
  turn). History (`timeline --json`, a reopened chat) is rebuilt from the
  transcript, so a message sent from outside reads as typed there and loses the
  "sent from outside" mark it had live. The quote check is not weakened by it:
  it reads only the bridge's own stream, where a Claude bridge writes no history
  and a Codex or ACP bridge counts a replayed turn it did not send in this run as
  echoed, never as the owner's words.
- **MCP (8.3):** every turn an MCP caller starts or sends is `{mode:"mcp",
  seen:false}`: a `session_start` runs `run -p` with `AGENT_NEXUS_TURN_INPUT=mcp`
  (the only value `run -p` honours; it is taken out of the environment before
  the tool starts), which writes the label on the `turn` line in `stream-json`
  and as `input` in the `json` result the MCP server reads (`session_wait`
  passes it on as `result.input`), and `session_send` reaches a chat through its inbox with
  that label. A hosted terminal takes keystrokes, which carry no label, so
  `session_send` refuses it (`code:"not_offered"`); an accepted proposal (7.5)
  still types into one, because the person accepted it.
- **Voice (Nexus Voice 2.6, 2.7):** `agent-nexus voice send` reaches a chat
  through the same inbox with `{mode:"voice", seen:false}` (the message's
  `mode: "voice"`; it has no `seen` flag, see above). The verb is also refused
  when the process table or the environment shows it runs inside an agent
  session (`startersFrom` in `src/start-mode.ts`). A hosted session gets
  keystrokes and no label. The window calls it for a session other than the
  open chat only with the `sendOthers` voice setting on, after naming the target
  and a spoken yes (`docs/contracts/voice.md`). `voice start` runs `run -p` with
  `AGENT_NEXUS_TURN_INPUT=voice`, which `run -p` does not honour (only `mcp`),
  so that first turn is labelled `remote` today.
- **Planned:** the SSH door sets its own mode through the same inbox.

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
`host list --json` is `{mode, hosted, legacy, unregistered}`: `unregistered`
lists windows on the private tmux server the registry has no record of
(`{window, name, cwd, command, alive, end}`, `end` the command that stops one);
a reader of `hosted` never meets them.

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
| An ACP `approve` with `always` where the agent offered no `allow_always` | `the agent offered no allow_always option for this request — allow once or deny it`; the approval stays open | goes on |
| An attachment refused | the attachment's own sentence | goes on |
| An agent-side failure (Codex or ACP JSON-RPC error) | the agent's message | goes on |

A request from outside the chat gets an acknowledgement in the inbox:
`applied` (an answer: it was still open, now answered; a message: sent as the
next turn; a draft: handed to the window for its composer, not sent), `rejected` with a reason (answered elsewhere, not open, or not a
valid request) or `expired` (older than 120 s before the bridge could take it;
never applied or delivered late). `needs allow|deny` exits 2 when it was not
applied.

### From outside the window: `send` and `answer` (3.2, 3.3)

The bridge inbox (`src/bridge/inbox.ts`) holds three kinds: `answer` (allow-once or
deny an open approval by its id, with an optional deny reason the agent gets),
`message` (text for the next turn) and `draft` (text and clip images for the
composer, from `clip paste --into`; never a turn, not held back by a running
turn, written out as `{bridge:"draft"}`; its images by sha256, never a path;
docs/contracts/clips.md § Into a chat). A request file over `REQUEST_MAX_BYTES`
or not a regular file is invalid unread and removed, whatever its kind. The bridge decides alone: an answer applies
only while its approval is open; a message is sent only between turns, so while a
turn runs it waits in the inbox, and at 120 s it expires. No field asks for
"always allow"; a planted one is ignored.

`agent-nexus send <session> <text|->` and `agent-nexus answer <session> <id>
allow|deny [--reason T]` route by who holds the session: a chat window (its
bridge's input lease) → the inbox; else a hosted session → `send` types through
the input lease, `answer` is refused (approvals are answered in its terminal);
a hosted session that waits for the person at a prompt or a question takes
`send` only with `--answer` (the person's own answer); without it, and from
any other sender, it is refused with `not_offered` and nothing is typed. The
state is read again right before Enter, after the lease's wait for quiet, so
a prompt that opens meanwhile is never answered. `continue` and `compact`
never type into such a session, `compact --force` neither;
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

## Start idempotency (S-D8; headless 4.4; MCP 8.1)

`start` takes an **idempotency key** chosen by the caller. The same key always
gets the answer of its first start, never a second session.

| Answer | Meaning | The caller |
|---|---|---|
| `accepted` | The key is recorded; the start is under way; no session key yet | polls with the same key |
| `started` | The session runs; the answer carries its key | uses the key |
| `failed` | It did not start; the answer carries the reason; nothing runs | may start again with a new key |
| `unknown` | The key is recorded but its outcome is lost (a crash between the record and the result) | lists sessions before anything else; never retries blindly |

The record survives a restart of the process that answered: the engine's
idempotency cache is in memory only (S10) and is not enough.

**Today** `run -p --idempotency-key K` takes a key on a headless start (not
with `-c`/`-r`, which start nothing new). The store is
`<state>/headless/starts.json` (`{v:1, starts:[{hash, key, status, at}]}`,
written under its lock): a salted SHA-256 of the key, the session key, the
answer above (`accepted` before the tool runs, then `started` or `failed`) and
the time. Never the key itself, never prompt text. A key answers for 24 hours.
A second start with a recorded key starts nothing: it is refused (exit 86,
`code:"duplicate_start"`) and its result carries the first session's key and,
in `reason`, that start's answer and time. An `accepted` row that never settled
is the table's `unknown`. **MCP (8.1):** `session_start` takes `idempotency_key`
and answers the four words of the table instead of a refusal, within 2 seconds,
with a handle. Its store is `<state>/mcp/act-starts.json` (store `mcp-starts`,
the same shape; the hash covers the caller's `clientInfo.name` and the key, so
two callers' keys do not collide). A replay in the server that started it
answers its handle; a replay in another server (or after a restart) answers the
session key and no handle, so it owns nothing, and an unsettled row there is
`unknown` (docs/contracts/mcp.md § Acting tiers).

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
- `input` is not in history: a reopened chat shows a message sent from outside
  as typed (above, "Live only").
- `send` into a hosted session carries no `input` label: a terminal program
  takes keystrokes, and its transcript records the text as typed.
- A question cannot be answered with its answers from outside, only skipped.
- `start` from outside the chat window over MCP and "what works now" do not
  exist yet (Phases 3 and 8); the idempotency key exists for `run -p` only.
- `run -p` with Codex reports no denied approvals (`codex exec` asks for none),
  and its `costUsd` is null.
