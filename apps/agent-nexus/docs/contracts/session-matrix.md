# Session matrix: verb × session kind × MCP tier

Status: v1 (proposal). Read with [the session contract](session.md).
Source: `agents/roadmaps/road-to-one-session-behind-every-door.md` step 0.1
(S-D9 to S-D11; OQ-S5 answered with its recommendation 1). The tree it was read
from: `agent-nexus help`, `agent-switch help`, `apps/agent-config/src/cli/registry.ts`,
the three MCP servers (`src/link/mcp.ts` in Nexus and Switch,
`apps/agent-config/src/scripts/mcp_server/consumer_tool_catalog.json`).

Every verb and every MCP tool that exists today has one row. A new verb or
tool gets a row in the same change (risk register: "the front door grows into a
second command list"). Nothing in this file is enforced yet; Phase 7 and 8 build
the enforcement and test it against this table (7.4, 8.4).

## Session kinds

| Kind | What it is | Started today by | Its program runs in |
|---|---|---|---|
| **H** hosted | A session Agent Nexus hosts in tmux; the terminal is a view, closing it does not end the session | `host start`, terminal-sync of a typed `claude` | a tmux pane Nexus owns |
| **C** chat | The app's chat view over `agent-nexus bridge` (ADR-009); ends with its window (OQ-S4: never otherwise) | `bridge --new`, `bridge <session>`, `view <session> chat` | a child of the bridge process |
| **T** terminal-typed | The provider's own UI in a terminal Nexus does not host | `run` (without `--tmux`), a `claude`/`codex` typed with terminal-sync off | the person's terminal |
| **P** headless | One prompt, no UI, a result on stdout | `run -p <prompt\|-> [account] [-c\|-r <session>] [--output-format text\|json\|stream-json] [--idempotency-key K]` (Phase 4; session.md § Headless) | the short name waits for OQ-S1 |
| — | The verb acts on no session (accounts, settings, the app) | | |

## Tiers

| Tier | Meaning | Default for a private setup (OQ-S5 = 1) |
|---|---|---|
| **0** read | Reads; changes nothing. Session text in the answer is marked as foreign and capped (S-D13). | on |
| **1** propose | Writes a proposal that shows under "Needs you"; nothing happens until the owner decides (7.5). | on |
| **2** own scope | Acts on the caller's own session and its own children (8.1). | per setup |
| **3** everywhere | Acts on any session inside the registered scope (8.2). | per setup, capped by the setting |
| **never** | Not reachable over MCP at any tier, through no catalog verb (AC8). Fixed class: approvals, accounts, uninstall, mail, remote and tier settings, repository handover. | — |

Two rows below carry **never (+)**: an irreversible loss of the person's own
data. That is this file's proposal to widen the fixed class, not an owner
decision yet.

A tier is not a sandbox: an agent with a shell can call the CLI directly. The
tiers bound what a door offers, not what a process on the machine can do.

## MCP tools that exist today

| Server | Tool | Annotation today | Kinds | Proposed tier | Reason |
|---|---|---|---|---|---|
| Nexus, Switch | `link_status` | read | — | 0 | Version and link switch only |
| Nexus, Switch | `limits_get` | read | — | 0 | Cached limits, no network |
| Nexus, Switch | `session_whoami` | read | H C T | 0 | Names the caller's account and session |
| Nexus, Switch | `switch_list` | read | H C T | 0 | Lists requests; the summary is Nexus's own text |
| Nexus, Switch | `switch_status` | read | H C T | 0 | One request |
| Nexus, Switch | `switch_request` | write, idempotent | H C T | 1 | Opens a request the owner answers; moves nothing |
| Nexus, Switch | `switch_decide` | write, idempotent | H C T | never, pending 6.5 | It records the owner's answer, which is the approvals class. agent-config calls it today and its contract is frozen (R10): 6.5 decides whether it stays behind a trusted confirmation receipt. Until then it keeps today's behaviour. |
| Nexus | `ship_plan` | read | H C | 0 | A plan only (ADR-012 decision 10); shipping itself is never |
| Nexus | `sessions_list` | read | H C T | 0 (foreign text) | Read group (7.3), `--groups sessions`: the `sessions` list; titles marked foreign |
| Nexus | `session_get` | read | H C T | 0 (foreign text) | Read group (7.3): one session |
| Nexus | `needs_list` | read | H C | 0 (foreign text) | Read group (7.3): `needs` without marking anything read |
| Nexus | `history_list` | read | H C | 0 (foreign text) | Read group (7.3): a `timeline` page without tool input; Claude only for now |
| Nexus | `nexus_find` | read | — | 0 | Catalog (7.4): searches the read verbs `nexus_read` calls |
| Nexus | `nexus_read` | read | H C T | 0 (foreign text) | Catalog (7.4): calls one tier-0 read verb by its exact name; its table holds no writing tool |
| Nexus | `mcp_status` (catalog only) | read | — | 0 | Catalog (7.4): `mcp status`, not a main tool |
| Nexus | `nexus_propose` | write, additive | H C | 1 | Proposals (7.5): records a start or a message; nothing happens until the owner accepts |
| Nexus | `proposal_get` | read | — | 0 | Proposals (7.5): the receipt (pending, accepted, declined, expired) |
| Nexus | `session_start` | write, idempotent (key) | P | 2 (own folder, own account), 3 (in `--scope`) | Acting (8.1, 8.2), `--groups act`: one headless turn (`run -p`) labelled `mcp`; a handle, S-D8's four words |
| Nexus | `session_send` | write | P C | 2 (own children, own session), 3 (in `--scope`) | Acting (8.1, 8.2): a child's next turn or a chat's inbox, labelled `mcp`; a hosted terminal is refused (no label) |
| Nexus | `session_wait` | read | P | 2 | Acting (8.1): a child's state and result, at most 5 s; text foreign |
| Nexus | `session_stop` | write, destructive | P H | 2 (own children, own session), 3 (in `--scope`) | Acting (8.1, 8.2): ends a child's turn, or `host end` |
| Nexus | `session_interrupt` | write, idempotent | H | 2, 3 | Acting, `--groups act`: `host interrupt` (Esc) on a hosted session's running turn, keeping the session; 2 on own session, 3 in `--scope`; a child's handle is refused |
| Nexus | `nexus_act` | write, destructive | H C T | 2 (`session_compact` on own session), 3 | Acting catalog (8.4): `session_compact`, `session_pin`, `session_unpin`, `session_archive`, `session_unarchive` by exact name; no never verb in its table |
| agent-config | `chat_history_read`, `conformance_check`, `council_estimate`, `doctor_report`, `graph_area`, `graph_dead`, `graph_estate`, `graph_map_status`, `graph_node`, `graph_path`, `graph_query`, `graph_tests_for`, `lint_skills`, `list_commands`, `list_rules`, `list_skills`, `memory_get`, `memory_lookup`, `memory_status`, `read_resource_body`, `suggest_skill_for_task`, `telemetry_report` | read | — | 0 | `side_effect: ro` |
| agent-config | `graph_impact` | write (`shell`), idempotent | — | 0 | It runs git read-only over a diff; its annotation says shell. agent-config decides (OQ-S8). |
| agent-config | `chat_history_append`, `memory_signal` | write, additive | — | 2 | Appends to the project the server runs in |
| agent-config | `capabilities_index`, `roadmap_progress` | write, idempotent | — | 2 | Regenerates a file in its own project |
| agent-config | `roadmap_archive` | write, destructive | — | 3 | Moves roadmap files (`git mv`); within the registered project only |
| agent-config | `run_tests` | write (`shell`), open world | — | 2 | Fixed argv inside its own project |
| agent-config | `catalog_inspect`, `catalog_load`, `catalog_search`, `mine_session`, `skill_trigger_eval`, `suggest_command` | stub (`ro`, not served) | — | 0 when built | Declared, not implemented on stdio |
| agent-config | `compile_router`, `run_quality_checks`, `sync_agent_settings`, `sync_gitignore`, `update_form_request_messages` | stub (`shell`/`fs-write`, not served) | — | 2 when built | Write their own project only |

agent-config's rows are proposals: its tools change after the writer freeze
(OQ-S8), and its kernel/lite split stays its own (S9).

## Agent Nexus verbs

`json`: the verb answers `--json`. A verb that exists in Agent Switch too keeps
the same row there; the Switch column marks it. A Switch-only install gets no new
command and no new MCP tool (non-goal; AC9).

### Sessions

| Verb | json | Switch | Kinds | Tier | Reason |
|---|---|---|---|---|---|
| `run` | — | yes | T, H with `--tmux` | 2 (own children), 3 | Starts a session; over MCP only as `session_start` (8.1), never as a raw `run` |
| `run -c\|-r [<session>]` (Phase 2, in progress) | — | — | T, H with `--tmux` | 1 propose, 2, 3 | The resume of S-D6; `last` and `-c` only at the keyboard (S-D5), never for voice, the door or MCP |
| `run -p <prompt\|-> [-c\|-r <session>]` (Phase 4) | yes (`--output-format json\|stream-json`) | — | P | 1 propose, 2, 3 | One headless turn; approvals denied and reported; `-c` only at the keyboard (S-D5); over MCP only as `session_start` (8.1) |
| `host start` | — | — | H | 1 propose, 2, 3 | The start path over MCP: propose by default (7.5), act at 2 for children (8.1) |
| `host list` | yes | — | H | 0 | |
| `host attach` | — | — | H | never | Opens a terminal window: a desktop action, no MCP meaning |
| `host adopt` | yes | — | T → H | 3 | Moves a typed session into hosting |
| `host respawn` | — | — | H | 2, 3 | Restarts the program of a hosted session |
| `host interrupt` | yes | — | H | 2, 3 | Stops the running turn with Esc and keeps the session; refused between turns, at an open prompt and on a held lease (`session_interrupt`) |
| `host end` | — | — | H | 2, 3 | Ends a session (`session_stop`, 8.1) |
| `view <session> chat\|terminal` | yes | — | H ↔ C | never | Switches a window's view; the chat belongs to its window (OQ-S4) |
| `bridge` | stream | — | C | never as a tool | The chat's own stream; MCP never streams a session (S-D12) |
| `continue` | — | — | H | 2, 3 | Types one message (the `send` of S-D6 for hosted sessions) |
| `send` | yes | — | H C | 2, 3 | The `send` of S-D6: a chat takes it through its inbox between turns, a hosted session typed; marked as outside input on a chat's turn |
| `answer` | yes | — | C | never | Approvals (allow-once or deny); "always allow" stays in the app |
| `timeline` | yes | — | H C T | 0 (foreign text) | History pages |
| `workflows` (read) | yes | — | H C | 0 (foreign text) | |
| `workflows --council … --say/--pause/--resume/--stop`, `--arena … --name/--decision` | — | — | H C | 2 | Speaks into a run the caller started |
| `arena name\|decide` | — | — | H C | 2 | The agent running the arena names it |
| `deliberation get` | yes | — | H C T | 0 | |
| `deliberation set` | — | — | H C T | 3 | A preference; agent-config owns the setting |
| `changes` | yes | — | H C | 0 | |
| `diff` (read) | yes | — | H C | 0 (foreign text) | |
| `diff stage\|unstage` | yes | — | H C | 2 | Index only, reversible |
| `diff commit` | yes | — | H C | 2 | A local commit in the session's own tree |
| `diff discard`, `diff undo` | yes | — | H C | never (+) | Uncommitted work is lost |
| `files` | yes | — | H C | 0 | |
| `pr status` | yes | — | H C | 0 | |
| `pr create`, `ship` (with `--yes`) | yes | — | H C | never | Repository handover |
| `ship` (without `--yes`) | yes | — | H C | 0 | Exists as `ship_plan` |
| `needs` | yes | — | H C | 0 | |
| `needs later\|seen` | — | — | H C | 3 | The owner's queue view; harmless but not the caller's |
| `needs accept\|decline` | yes | — | H C | never | The owner's decision on a proposal (7.5); over MCP a caller only proposes |
| `needs allow\|deny` | — | — | H C | never | Approvals |
| `needs questions`, `needs question-open` | yes | — | — | never | The owner's questions from files agents write: titles stay out of model inputs (step 3.4, E4) |
| `sessions` | yes | yes | H C T | 0 | |
| `sessions preview` | yes | yes | H C T | 0 (foreign text) | |
| `sessions resume` (dry run) | yes | — | H C T | 0 | |
| `sessions resume --yes` | yes | — | H T | 1 propose, 2, 3 | The resume of S-D6 |
| `sessions pin\|unpin\|name\|tag\|untag\|archive\|unarchive\|keep`, `sessions library\|search` | yes | — | H C T | 3 (writes), 0 (reads) | Library metadata |
| `sessions rm` | yes | yes | H C T | 3 | Moves to the trash; `sessions restore` brings it back |
| `sessions rm --purge`, `sessions vault clear` | yes | — | H C T | never (+) | Deleted for good |
| `sessions restore` | — | yes | H C T | 3 | |
| `sessions vault retention` | yes | — | — | never | A privacy setting |
| `sessions cleanup` | — | — | H C T | 3 | |
| `launches` | yes | — | H C | 0 (list), 3 (dismiss) | |
| `takeover` | — | yes | H C T | never | Moves a session to another account (accounts) |
| `handoff extract\|seed` | yes | yes | H C T | 3 | Writes a brief, starts the target agent |
| `compact` | — | yes | H | 2, 3 | Types `/compact` into a hosted pane |
| `swarm start\|bundle\|end\|remove` | — | — | H | 3 | Starts several hosted agents; writes or removes the result bundle |
| `swarm list\|status\|results\|evaluate` | — | — | H | 0 | `results` writes a bundle when there is none |
| `focus` | — | — | T | never | A desktop action |
| `worktrees` | yes | — | H C | 0 | |
| `worktrees remove` | yes | — | H C | 3 | One clean, merged tree only, never its branch |
| `worktrees delete-branch` | yes | — | H C | 3 | One merged branch Agent Nexus made whose tree is gone, by `git branch -d` only; never `-D`, never the remote branch |
| `worktree-default` | yes | — | — | 3 | A repository preference |
| `desktop` | yes | yes | — | 0 | |

### The short front door `anx` (1.1–1.4)

`anx` adds no verb: each form is one row above, so it has that row's json, kinds
and tier, and nothing new is reachable over MCP. `anx [prompt]` = `host start`
(+ `host attach` without `--bg`), or `run` without tmux; `anx -c|-r|-p` = `run
-c|-r|-p`; `ls` = `host list`; `attach` = `host attach`; `logs` = `timeline`;
`stop` = `host interrupt`; `end` = `host end`; `chat` = `chat`; `app` = `gui`.

### Accounts and limits

| Verb | json | Switch | Kinds | Tier | Reason |
|---|---|---|---|---|---|
| `add`, `login`, `logout`, `remove`, `import`, `mark-shared`, `rename`, `use`, `deactivate`, `disable\|enable`, `rebind`, `reset`, `accounts pin\|repair`, `agent-config-root` (set) | — | most | — | never | Accounts |
| `list`, `--list --json`, `status`, `current`, `whoami`, `auth-status`, `accounts check`, `limits`, `picks`, `usage history`, `dir`, `mappings`, `strategy` (read), `protection` (read), `pool list` | yes | most | — | 0 | Reads; no tokens |
| `label`, `color` | — | yes | — | 3 | Cosmetic |
| `map`, `unmap`, `strategy` (set), `pool create\|rename\|delete\|add\|remove\|suggest` | yes | yes | — | never | They decide which account a start uses (accounts) |
| `protection set\|default\|wait`, `autoswitch`, `guard` | yes | yes | — | never | Limits and guard settings decide what a session may spend or run |
| `switch list\|show` | yes | yes | H C T | 0 | Same as `switch_list` / `switch_status` |
| `switch request` | yes | yes | H C T | 1 | Same as `switch_request` |
| `switch decide` | yes | yes | H C T | never, pending 6.5 | Same as `switch_decide` |
| `exec` | — | yes | P | never | A passthrough to the provider CLI; `-p` over `exec` is in the Kill register |

### Settings, the app, the machine

| Verb | json | Switch | Kinds | Tier | Reason |
|---|---|---|---|---|---|
| `link`, `link executor`, `remote …`, `mcp serve`, `mcp cap` | yes | link: yes | — | never | Remote and tier settings; `mcp serve` is the server itself |
| `mcp status` | yes | — | — | 0 | The cap, recent servers and audit counts; no contents |
| `pace`, `alerts`, `notifications` (read), `notify-mute`, `quiet-hours`, `os-notify`, `keep-signed-in`, `terminal-sync`, `auto-reset`, `prompt-suggestions`, `worktree-branch-offer`, `environment-notices`, `active-cli-repair`, `statusline`, `hooks chat` | yes | most | — | 0 (status), never (set) | Settings change what Nexus does on the owner's behalf; set at the keyboard or in the app |
| `notify` | yes | yes | — | 2 | Records a notification event |
| `notifications clear` | yes | yes | — | 3 | |
| `claude-settings` (read) | yes | — | — | 0 | |
| `claude-settings sync\|set\|unset\|rule` | yes | — | — | never | Permission rules (approvals) |
| `share`, `sync`, `config export\|import`, `app-settings copy` | yes | yes | — | never | Copies settings between accounts (accounts) |
| `hooks install\|uninstall` | — | yes | — | never | Changes the agents' own settings |
| `hooks status` | — | yes | — | 0 | |
| `browsers`, `browser list`, `open-targets`, `apps`, `launcher list`, `agents` (read), `engine status`, `doctor`, `tooling` (read), `tooling notes`, `check-update`, `beside-switch`, `activity`, `debug-log` (read), `privacy status`, `gui-settings` (read) | yes | most | — | 0 | Reads |
| `browser open\|link\|unlink\|new-folder`, `web`, `open`, `open-default`, `open-terminal`, `launcher add\|remove\|repair`, `app-visibility`, `gui-settings set`, `gui`, `sign-in-request`, `resume-request` | — | some | — | never | The desktop app's own half, or a sign-in |
| `agents install\|remove\|on\|off\|add`, `providers …`, `tooling install\|upgrade`, `update`, `activate`, `service …`, `shellenv install`, `engine restart` | — | most | — | never | Installs or changes programs |
| `uninstall`, `replace` | yes | yes | — | never | Uninstall |
| `mail …` | yes | — | — | never | Mail |
| `debug-log on\|off\|clear\|reveal`, `privacy rearm` | yes | — | — | never | Privacy settings |
| `help`, `version`, `shellenv` | — | yes | — | 0 | |
| `nexus-bridge [status]` (Switch only) | yes | only | — | 0 | Whether Switch hands its commands to Nexus; changed by an environment variable, not a verb |

## agent-config verbs

agent-config has no sessions of its own; its session verbs read the agents'
transcripts. Every one of its 133 registry verbs belongs to one row. Its CLI is
not served over MCP today except through its own tools above.

| Verbs | Kinds | Tier | Reason |
|---|---|---|---|
| `sessions:list`, `sessions:catalog`, `analyze-session`, `run:supervise`, `roadmap:context` | H C T | 0 (foreign text) | Read sessions and transcripts |
| `session:title`, `sessions:claim`, `session:recycle` | H C T | 2 | The caller's own session |
| `handoff`, `work`, `implement-ticket` | H C T | 3 | Start or seed agent work |
| `doctor`, `doctor-shell`, `conformance`, `conformance:behavior`, `validate`, `versions`, `settings:check`, `settings:get`, `deliberation:get`, `explain`, `commands`, `help`, `workspaces`, `packs`, `packs:active`, `brand:status`, `closure:scan`, `closure:lint`, `stubs:due`, `gates`, `adr:effective`, `affected`, `graph-explain`, `benchmark`, `code-graph`, `hooks:status`, `hooks:doctor`, `hooks:effect`, `hooks:replay`, `routing:doctor`, `workspace:doctor`, `reach:doctor`, `route:explain`, `route:audit`, `rtk:detect`, `mcp:check`, `mcp:available`, `memory:lookup`, `memory:get`, `memory:hash`, `memory:check`, `memory:check-proposal`, `linked-projects:list`, `proposal:check`, `refine-ticket:detect`, `telemetry:status`, `telemetry:report`, `council:estimate`, `council:status`, `council:quota`, `self-repair:status`, `roadmap:progress-check`, `audit:deps`, `audit:code`, `audit:agents`, `audit:security`, `audit:config`, `git:convention`, `ci:settle`, `ui:audit`, `ui:render`, `verify:surfaces`, `media:bundle`, `retro` (read), `decision:memo`, `analytics` (show) | — | 0 | Reads or local reports |
| `memory:signal`, `memory:learn`, `telemetry:record`, `eval:record`, `roadmap:progress`, `roadmap:set-step`, `capabilities:index`, `knowledge`, `knowledge:local`, `bracket`, `council:run`, `council:render`, `self-repair:release`, `retro` (record), `analytics` (emit, prune, migrate) | — | 2 | Writes inside the project or its own store |
| `roadmap:archive`, `worktree:cleanup`, `prune`, `converge`, `export`, `mcp:render`, `settings:sync`, `deliberation:set`, `use`, `ui:serve` | — | 3 | Rewrites or removes project state |
| `user-data` (delete), `knowledge purge` | — | never (+) | Deleted for good |
| `init`, `sync`, `update`, `upgrade`, `refresh`, `global`, `uninstall`, `migrate`, `install`, `setup`, `first-run`, `config`, `settings`, `settings:migrate`, `settings:set`, `statusline:tap`, `statusline:install`, `statusline:uninstall`, `hooks:install`, `mcp:setup`, `mcp:run`, `mcp-server`, `keys:install-anthropic`, `keys:install-openai`, `council:grant-billing`, `council:revoke-billing` | — | never | Install, keys, billing, settings, or the server itself |
| `chat-history:hook`, `chat-history:checkpoint`, `roadmap-progress:hook`, `onboarding-gate:hook`, `context-hygiene:hook`, `dispatch:hook` | — | never | Hook entry points, called by the agent's own hooks only |

## Gaps this table shows

- Nexus serves 8 tools by default, 16 with link, sessions and catalog, and 13 with link and act; `nexus_propose` asks the owner, and the acting group (Phase 8, `--groups act`, tier 2 or 3) starts, sends to, waits for and stops sessions itself.
- `switch_decide` is the one existing tool in the approvals class; 6.5 decides.
- The headless verb (P) is `run -p`; it runs the tool's own headless mode (`claude -p`, `codex exec --json`) and maps its lines to the contract, not through `bridge`.
- `send` reaches a chat (its inbox, between turns) and a hosted session (typed); a hosted session's text carries no outside-input label. `answer` takes allow-once/deny only; a question is only skipped from outside.
