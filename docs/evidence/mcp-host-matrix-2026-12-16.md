# MCP host matrix, 2026-12-16

Steps: `road-to-one-session-behind-every-door.md` 0.2 (host matrix), 6.3 (protocol
versions), 6.4 (standing cost per host class); `road-to-a-memory-that-travels-with-its-owner.md`
0.6 (per-host half). Read by `docs/contracts/mcp.md` § Host matrix and § Budgets.

## How it was measured

- macOS, Claude Code 2.1.332, Codex CLI 0.172.0, Antigravity CLI 1.5.31.
- Run under the probe protocol of 2026-12-16 (council split, then an arena of 14 seats,
  13 to 1; record in the main checkout's `agents/runtime/council/`, local): each run in a
  throwaway folder, signed in only through an existing Agent Switch profile, the smallest model
  (Claude `haiku`, Codex at low effort, Antigravity's default), at most a few turns, a 14-minute
  wall-clock cap. Nothing was installed and no host configuration of the owner's was written.
- The server was loaded for one session only: Claude Code `--mcp-config <file>
  --strict-mcp-config --no-session-persistence`, hooks off for the run; Codex `codex exec
  --ignore-user-config --ephemeral -c mcp_servers.<name>.…`; Antigravity a workspace plugin
  `.agents/plugins/<name>/{plugin.json,mcp_config.json}` inside the throwaway folder (its
  `--settings` refuses `mcpServers`, and `agy mcp add` writes the profile's global file, so it
  was not used).
- A stand-in stdio server without dependencies: tools `probe_read` (read-only), `probe_write`
  (not read-only, not destructive), `probe_delete` (`destructiveHint: true`), `probe_slow`
  (waits N seconds; logs a cancel), optional padding tools, and a Space mode with `space_list`
  (read) and `space_add` (write). It logs every message with milliseconds since spawn and the
  wall clock. Script and raw runs stay local (`agents/evidence/mcp-host-matrix/`).
- "Asks" is seen in each host's headless mode, where a would-be prompt is reported as a
  denial: Claude Code `permission_denials`; Codex "requires approval, but approval policy is
  never"; Antigravity `denied_actions` and "user denied permission for mcp(…)".

## Results

| | Claude Code 2.1.332 | Codex 0.172.0 | Antigravity CLI 1.5.31 |
|---|---|---|---|
| First request | `server/discover`, `_meta` protocol version `2026-07-28`; after `-32601`, `initialize` | `initialize` | as Claude Code |
| `initialize` protocol version | `2025-11-25` | `2025-06-18` | `2025-11-25` |
| Client capabilities | `roots` (listChanged), `elicitation` (form, url) | `elicitation` (form, url), experimental `codex/auth-change` | `roots` (listChanged), `elicitation` (form, url) |
| `tools/list` | once, at start (15 ms after spawn) | once, at start (3 ms) | once, at start (2 ms) |
| Definitions in the model's context | deferred: the model first called its tool search (`select:mcp__probe__…`) even with 3 tools; 80 padding tools added 1,202 input tokens (≈ 15 a tool) | deferred: 80 padding tools added 2 input tokens | deferred behind one generic `call_mcp_tool`; 80 padding tools added 631 input tokens (≈ 8 a tool) |
| Read-only tool, default mode | asks | runs | asks |
| Non-destructive write, default mode | asks | runs (also with `approval_policy` `on-request`; `untrusted` is no longer accepted) | asks |
| `destructiveHint: true` | asks (every tool asks) | asks (refused in `exec`) | asks (every tool asks) |
| Other modes | `auto` (the profile's default) ran read and write without a prompt | — | per-session allow rule `mcp(probe_probe/probe_read)` ran that tool only; the write still asked |
| Call timeout | none within 600 s (answer delivered at 600 s) | 300 s, `notifications/cancelled` "MCP request cancelled by caller", model sees "timed out awaiting tools/call after 300s" | 180 s, `notifications/cancelled` "context deadline exceeded", model sees "timed out after 3m0s" |

Server names: Antigravity calls a plugin's server `<plugin>_<server>` (`probe_probe`).

## Standing cost of the Nexus default door per host (step 6.4)

One trivial turn ("reply ok, call no tool"), the built `agent-nexus mcp serve` (no switches,
8 tools, link on, a throwaway state folder) against the same turn with no MCP server, one run
each. Input tokens as the host reports them (Claude: input + cache creation + cache read).

| Host | No server | Nexus default door | Difference | Eager estimate (agent-config's method) |
|---|---|---|---|---|
| Claude Code 2.1.332 | 165,174 | 165,485 | +311 | 1,322 tokens of `tools/list` plus 505 bytes of instructions |
| Codex 0.172.0 | 18,736 | 18,798 | +62 | same |
| Antigravity CLI 1.5.31 | 10,698 | 11,114 | +416 | same |

All three hosts are the deferred-loading class; none loads the definitions eagerly. The
difference includes the server's `initialize` instructions where the host shows them. The
Claude baseline is large because the profile carries the owner's global instruction files; the
difference, not the baseline, is the measure. One run per cell: a single-digit difference is
noise.

The earlier rows of `docs/evidence/mcp-standing-cost-nexus.jsonl` carry the sentence that
Claude Code defers only above about 10 % of the context window. That held for the version read
then; Claude Code 2.1.332 deferred a server of three tools.

## Space stand-in, per host (memory 0.6)

Ten runs per host of "call `space_list` once and reply with its result", the read tool allowed
for that session only (Claude `--allowedTools`, Antigravity an allow rule; Codex needs none).
First answer = from the host's start to the server answering `space_list`.

| Host | Tools visible | First answer, median of 10 | Range | Asks before `space_list` | Asks before `space_add` |
|---|---|---|---|---|---|
| Claude Code 2.1.332 | yes (`mcp__probe__space_list`, `…space_add`) | 2.9 s | 2.5–3.8 s | yes | yes |
| Codex 0.172.0 | yes | 8.2 s | 7.2–10.5 s | no | no |
| Antigravity CLI 1.5.31 | yes | 7.1 s | 5.1–146 s | yes | yes |

Antigravity's two slow runs (72 s, 146 s) spent the time before the call in the model's own
steps (a file read and three error messages from its service), not in the server: the server
was spawned at 1.4–2.0 s in every run. The stand-in answered every call in under a
millisecond; the cold-spawn floor without a host was 46 ms on 2026-12-07.

## Not measured

Cursor and claude.ai (loading a server there needs the owner's configuration), interactive
prompts (only the headless denial was seen), MCP prompts, resources and apps (tools only),
and the SSH variant of memory 0.6 (needs the owner's server).
