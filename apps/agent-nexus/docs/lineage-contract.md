# Lineage contract — telling Agent Nexus who started a session

Version 1 (2026-11-02). Stable: new fields may be added, existing ones keep their
meaning. Read by Agent Nexus ≥ the v3 engine; written by anything that starts an
agent session on behalf of another one — an agent-config council, an arena, a
script.

Agent Nexus never guesses a parent. A session appears under another one only
when it says so itself, through these environment variables, or when Agent
Switch started it (ADR-007).

## The variables

Set them in the environment of the process that starts the child session
(`claude -p …`, `codex exec …`). Child processes inherit them; Claude Code passes
its environment on to the hooks Agent Nexus installs, which read them once, at
the child's `SessionStart`. Verified with Claude Code 2.1.316: a child `claude
-p` sees the variables its parent was started with
(`agents/evidence/v3-phase0-spikes-2026-11.md`, T-S3).

| Variable | Required | Value |
|---|---|---|
| `AGENT_SWITCH_PARENT_SESSION` | yes | The parent session: `<provider>/<account>/<session-id>` when known, else the bare session id. Letters, digits and `-` in the id. |
| `AGENT_SWITCH_PARENT_KIND` | no | One of `subagent`, `council`, `arena`, `court`, `helper`, `swarm`, `other`. Anything else reads as `other`. |
| `AGENT_SWITCH_PARENT_LABEL` | no | What to show for the child, up to 80 characters, e.g. `seat 2 of 3`. Control characters become spaces. Never put secrets or prompt text here: it is stored and displayed. |
| `AGENT_SWITCH_PARENT_AGENT` | no | The parent's tool, lowercase, e.g. `claude`, `codex`. |

A malformed `AGENT_SWITCH_PARENT_SESSION` is ignored — the child then shows as
a root, never under a guessed parent. A session never becomes its own parent.

## What Agent Nexus sets itself

| Situation | Edge | Source shown |
|---|---|---|
| A session started inside an Agent Nexus hosted window (`AGENT_SWITCH_HOST_PANE` holds the window's session key) | `started_by` that session | "via host" |
| A swarm member (`swarm start`, through `host start --parent-swarm`): the swarm's id (`sw-YYYYMMDD-xxxxxx`) as a bare parent, label `member N of M` | `swarm` of that swarm; every member groups under the swarm as one head, which is not a session itself | "lineage" |
| `takeover` resuming a session on another account (same id or a fork) | `continued_from` the original | "via host" |
| A subagent (`SubagentStart` hook) | `subagent` of its session | "via hook" |
| `/clear` in the same Claude process (`CLAUDE_PID`) | `cleared` from the session before | "via hook" |
| A clear the bridge started (the chat window's "Clear context"): it starts the successor itself, under a new id, and writes a `SessionStart` of source `clear` with the edge once the successor is confirmed by its own `init` (with `claude -p`, that comes with its first turn); a successor that fails before that leaves no edge and the window stays on the old session. The edge carries `carry` — `{kind: handoff\|note\|none, pins?, automatic?}`, what was carried over, never its text | `cleared` from the session before | "via bridge" |
| A subagent the hooks did not report: Claude Code's own `agent-<id>.jsonl` (and `agent-<id>.meta.json`) under the session's `<sessionId>/subagents/` folder | `subagent` of that session | "files" |
| A subagent file that cannot be read safely: a link out of the session's folder, not a regular file (a FIFO, a device), or a name that is not a plain agent id | a count only | "counted" |

`continued_from` is drawn apart from `started_by`. A compaction keeps the
session id and is shown as an event on that session, not as an edge. A `/clear`
starts a new session id in the same Claude process: Claude Code gives its hooks
that process as `CLAUDE_PID`, so the new session is linked as `cleared` from the
last session of the same process ("via hook"). Without a pid on both sides there
is no link. A clear from the chat window starts the successor in the bridge, which
records the edge itself ("via bridge"). `cleared` is not an
`AGENT_SWITCH_PARENT_KIND` value: a process that only inherited variables cannot
claim to be a clear, and reads as `other`. The kind is open to every provider's
bridge; the Claude, Codex and ACP bridges record it for a clear they started
(an ACP edge goes to the agent's own ring, `acp/<agent>`, which no list reads yet).

## Where it shows

`agent-nexus sessions --json` lists, per session, `children` (each with `kind`,
`state` and `source`), `childCount`, `childSource`, and for a child its `parent`.
A hook subagent also carries `startedAt` / `endedAt` (its hook times),
`description` (the first line of its Task call's description, from Claude Code's
`agent-<id>.meta.json` or, failing that, from the session transcript's Task call
joined by its tool-use id or the agent id its result names — never by order) and,
while it runs, `doing` (its last tool call without a result, from the newest
256 KB of its transcript). A subagent from files (`"source": "files"`) carries
the same fields from its meta file: `type`, `description`, its worktree as
`cwd`, the Task call that started it as `toolUseId`, and `done` when the meta
file says `finished` — otherwise `running` while its session is live and `done`
when it is not. Its `startedAt` / `endedAt` are its transcript file's creation
and last-write times. Prompts and answers are never read into this output.
`agent-nexus timeline <session> --subagent <id>` shows that subagent's own
transcript, read-only. Every subagent read stays inside the session's own
folder once links are followed, and reads regular files only.
A session in a temp folder that no one claims carries `"relation": "unknown"`.
`agent-nexus sessions --tree --json` nests children under their parent; counts
of sessions count roots only.

## For agent-config

agent-config adopts this contract in its own change: its council and arena
runners set the variables above when they start seats. Agent Nexus reads no
agent-config files and no agent-config-specific variables.
