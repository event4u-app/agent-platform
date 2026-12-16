---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
---

# Roadmap: one session behind every door

> **Source:** `agents/tmp.old/inbox-2026-12-d/m7/` (owner transcript of
> 2026-12-04, turns 3 and 4, with two assistants' plans each). Owner:
> "Ich will, dass Nexus über UI geht, aber auch über cli." (`chat.txt:837`);
> "Wie claude cli, soll man nexus-cli haben." (`chat.txt:837`);
> "Da kann man direkt eine session starten, resumen, etc." (`chat.txt:837`);
> "Wir haben ja eh Agent Core und/oder Agent-SDK vor." (`chat.txt:839`);
> "Alles in Agent Platform sollte per MCP erreichbar und steuerbar sein."
> (`chat.txt:1374`); "sollte sein privates Setup unsere Tools nutzen können"
> (`chat.txt:1374`).
>
> **Pins:** `main@3039c6608`; `NX:` = `apps/agent-nexus/`, `SW:` =
> `apps/agent-switch/`, `AC:` = `apps/agent-config/`. Package layouts, TUI
> libraries and SDK shapes in the transcript are assistant proposals.

## Goal

A session started from the app, the terminal, Nexus Voice, the SSH door or an
MCP client is the same session, reached through one session core with one
written contract. In a terminal Nexus feels like `claude` (start, continue,
resume, headless). Every product is reachable over MCP from a private setup:
read by default, propose by default, act only as far as the owner allows. No
door can widen its own permission.

## Non-goals

- No second CLI product: the front door lives in `@event4u/agent-nexus`.
- No port, no listener, no hosted service (platform O6 stays open).
- No Anthropic Agent SDK as the base (ADR-009; archived v3 roadmaps).
- No new package under `packages/` before a second consumer
  (`PL:agents/roadmaps/road-to-one-platform-repo.md:411`), except `packages/agent-core`
  and `packages/agent-sdk`, which the owner ordered now (OQ-S3, answered 2).
- No approval, account, uninstall, mail or tier change over MCP (the "never" class).
- Nothing new for a Switch-only install.

## What the tree says (verified at the pin)

| Id | Finding | Evidence |
|---|---|---|
| S1 | The only bin is `agent-nexus`; bare, it opens the GUI. | `NX:package.json:10-12`; `NX:src/index.ts:331-334` |
| S2 | The app is a thin client of the CLI `--json` contract and calls only allow-listed forms. | `NX:NON-GOALS.md` (~:86); `NX:gui/src-tauri/cli-allowlist.json` |
| S3 | Start, continue and resume exist as separate commands (`host start --prompt`, `continue --text`, `sessions resume … --yes`, `bridge --new`). | `NX:src/commands/host.ts:31`; `continue.ts:1-7` |
| S4 | From outside, a chat takes only allow-once/deny. | `NX:src/bridge/inbox.ts:9-12` |
| S5 | No session contract document exists. | `NX:docs/contracts/` = `browser-seat.md` |
| S6 | `packages/core` is planned as the **account** layer; session shapes stay in Nexus; SDK publishing is deferred. | `one-platform-repo.md` R5, `:402`, `:411` |
| S7 | MCP: stdio, no SDK, 7 tools, one on/off switch, protocols up to 2025-06-18; Switch keeps a near-copy. | `NX:src/link/mcp.ts:1-22`; `SW:src/link/mcp.ts` |
| S8 | `switch_decide` relies on the host asking first (annotation plus description). | `NX:src/link/mcp.ts:12-14`, `:137-139` |
| S9 | agent-config measured its MCP standing cost (25 tools = 4,603 tokens). | `AC:docs/CLAIMS.md:1084-1091` |
| S10 | The engine idempotency cache is in memory only. | `NX:src/engine/server.ts:69-70` |
| S11 | npm `nexus-cli` already ships a bin `nexus` (checked 2026-12-04); "NEXUS" is a prior mark in dev tooling. Re-checked 2026-12-15: the Homebrew formula `nexus` (Sonatype) installs a bin `nexus` too; `anx` has no Homebrew formula, no npm bin and is not on the owner's PATH (npm `anx` is a library without a bin). | npm; Homebrew; `PL:agents/evidence/name-check-agent-nexus-2026-11-25.md:20` |

## Decisions

| Id | Decision | Revisit-if |
|---|---|---|
| S-D1 | A second bin name in the same package, `anx` (OQ-S1, decided default 2026-12-15); bare, it starts a session; `agent-nexus` is unchanged. | the owner overturns OQ-S1 |
| S-D2 | A CLI session runs hosted by default (the terminal is a view); without tmux it runs like `run` and says so. | — |
| S-D3 | The provider's own UI runs in the terminal; Nexus adds a plain line view `chat` over the bridge only (the reference client). | OQ-S2 |
| S-D4 | Headless runs through the bridge (`text|json|stream-json`); open approvals are denied and reported; never a mode outside the bridge's list. | — |
| S-D5 | Refs: `last` (this folder), a unique prefix, a title; ambiguous → a list; `last` only at the keyboard. | — |
| S-D6 | One session core in `packages/agent-core` (start, resume, send, answer, interrupt, end, list, stream, "what works now"); CLI, app list, Voice, the SSH door and MCP call it. Bundled at build time, not published. | owner, OQ-S3 answered 2 (2026-12-05) |
| S-D7 | Contract before package: `NX:docs/contracts/session.md`, a version field per line, CI replay. | — |
| S-D8 | `start` takes an idempotency key and answers accepted/started/failed/unknown. | — |
| S-D9 | MCP: one server per product (`<product> mcp serve`, stdio); a shared convention and conformance test; no aggregate server yet. | two products used together over MCP by one host, measured |
| S-D10 | Tiers: 0 read, 1 propose, 2 own scope, 3 everywhere, plus a fixed "never" class; the tier is chosen at registration and capped by a setting read on every call. | OQ-S5 |
| S-D11 | Main tools plus a catalog (`find`, `read`, `propose`, `act`) so every annotation stays true; ≤12 main tools per group; budget per server. | — |
| S-D12 | MCP never streams a session: `start` returns a handle, `wait` is short-bounded; watching stays on the bridge. | the MCP tasks extension works in two hosts |
| S-D13 | Session text in MCP answers is marked as foreign and capped; every call leaves an audit line. | — |

## Phase 0 — Evidence and answers (no product code)

- [x] **0.1 Matrix verb × session kind × MCP tier** for Nexus, Switch and agent-config.
      verify: every `--json` verb has a kind row and a tier or "never", with a reason.
      done: `NX:docs/contracts/session-matrix.md` (all 8 Nexus, 7 Switch and 40 agent-config
      MCP tools; every verb of both helps and agent-config's 133 registry verbs). Open for the
      owner: `switch_decide` as "never, pending 6.5"; "never (+)" proposes irreversible loss for the fixed class.
- [ ] **0.2 Host matrix** for the owner's hosts (protocol version sent, annotations, lazy tool load, call timeout).
      verify: one dated row per host.
      progress (2026-12-16, probe protocol, record `PL:agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md` and arena `arena-2026-12-16-probe-runs/`, local): three CLI hosts measured, one dated row each in `PL:docs/contracts/mcp.md` § Host matrix and `PL:docs/evidence/mcp-host-matrix-2026-12-16.md` (stand-in server and raw runs `PL:agents/evidence/mcp-host-matrix/`, local; throwaway folders, server loaded for one session only, smallest model). Claude Code 2.1.332 and Antigravity CLI 1.5.31 send `server/discover` (draft `2026-07-28`) first, then `initialize` 2025-11-25 after `-32601`; Codex 0.172.0 sends `initialize` 2025-06-18. All three call `tools/list` once at start and keep the definitions out of the model's context until looked up. Claude Code and Antigravity ask before every tool (annotations change nothing); Codex asks only before `destructiveHint: true`. Call timeout: Claude Code none within 600 s, Codex 300 s, Antigravity 180 s (both send `notifications/cancelled`).
      blocked: Cursor.app and Claude Desktop only — loading a server into either needs an entry in the owner's own configuration (no per-session flag found); they stay unmeasured until the owner loads the stand-in there.
- [x] **0.3 Spikes:** a direct start along the `launch` path without the shell
      wrapper (bounded by road-to-terminal-sessions-in-sync Phase 3); one
      headless turn over `bridge --new` timed against `exec -- -p`.
      verify: findings recorded at the step.
      done (2026-12-16, probe protocol, record `PL:agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md` and arena `arena-2026-12-16-probe-runs/`, local; Claude Code 2.1.332, one profile, haiku, temp folders, throwaway tmux servers and host root; evidence `PL:agents/evidence/session-spikes/`, local):
      (1) `launch()` called directly, no wrapper: hosted window in 25 ms, the view attached in the calling terminal, TUI ready ~2.3 s after the folder-trust answer, `/exit` returned the program's status 0 at 4.9 s, registry empty and env file removed afterwards. Preconditions seen: a TTY on both ends, and `AGENT_SWITCH_HOST_PANE` unset — from inside a hosted window the plan is `plain` (`inside-host`, exit 87), by design. In a new folder Claude 2.1.332's trust dialog defaults to "No, exit"; answered No, the program exits 1 and `launch` returns that 1.
      (2) One headless turn, 2 runs each, wall time: bare `claude -p` 4.3/5.1 s, `agent-nexus exec -- -p` 4.2/4.1 s, `agent-nexus run -p` (the bridge path) 4.1/4.2 s — the bridge adds no measurable cost; model time 0.9–2.3 s of it, the rest is CLI start. `run -p --output-format json` reported `durationMs` 1.0–1.1 s and `costUsd` 0.0086.
- [x] **0.4 Claude's own background sessions** (`claude --bg`, attach) against the tmux host.
      verify: collision or no collision, recorded.
      done (2026-12-16, same protocol and record as 0.3; evidence `PL:agents/evidence/session-spikes/0.4-*`, local): no collision on tmux — `claude --bg` starts its own detached service (`claude daemon run --origin transient`, parent pid 1, own process group, pty hosts under `/tmp/cc-daemon-<uid>/`), never a tmux server; the service ends when its last session is removed; ending or killing a Nexus window never ends a bg session. One collision on the launch path, fixed here: `--bg`/`--background` and `attach`, `logs`, `stop`/`kill`, `rm`, `respawn` (plus `auth`, `auto-mode`, `gateway`, `import`, `purge`) were not in the plain lists, so the wrapper hosted them: `claude --bg` got Nexus' minted `--session-id` ("--bg manages the session id; ignoring --session-id") and its window died after 1.3 s; `claude attach <id>` ran as a view inside a Nexus window. Now they run plain (`NX:src/terminal-sync.ts`; `NX:tests/terminal-sync.test.ts`; reference `NX:starlight/…/reference/cli.mdx`). Naming overlap left as is: `anx --bg`/`anx attach` are Nexus' own (hosted, Nexus keys), Claude's take its 8-hex ids — different refs, same words. `--bg` needs a trusted folder ("Workspace not trusted").
- [ ] **0.5 Billing check** for `claude -p` on a subscription, read and dated on the day.
      verify: a dated quote; headless depends on it.
      blocked: read and dated by the owner on the day (account terms).
- [ ] **0.6 Owner answers** OQ-S1 to OQ-S7.
      progress (2026-12-15): OQ-S1 carries a decided default (`anx`, arena of 13 seats, recorded at the question); OQ-S3 and OQ-S4 are answered by the owner; OQ-S2, S5, S6 and S7 carry a decided default from a two-provider panel (2026-12-11).
      blocked: the owner-reserved parts recorded at OQ-S5 (cap default, split 8 to 8; raising a setup above tier 1; the never class's membership; O6) and OQ-S6 (the NON-GOALS change) stay the owner's; OQ-S1's and the panel's defaults stand until the owner overturns them.

## Phase 1 — Front door from what exists

- [x] **1.1 Second bin name**; the program knows the name it was called by.
      verify: install-time collision check; Switch alone gets nothing.
      done (2026-12-15): `anx` → `NX:dist/anx.js`, its own entry (npm's Windows shim runs `node <file>`, so the file is the name); it runs the long CLI in-process with `argv[1]` = `index.js`, so recorded hook lines are unchanged. Collision: npm refuses another npm package's `anx` (EEXIST); `NX:src/anx-collision.ts` names another `anx` earlier on PATH once in `postinstall` (warn only) and as the `doctor` row `anx-on-path`; `prepack-check.mjs` checks every bin. Switch: no bin added (`tests/side-by-side.test.mjs`). On Windows every `anx.*` in the first folder that has one counts (cmd.exe and PowerShell pick differently), and only a regular file is read (a FIFO named anx cannot block it) — both from the lane's Codex review. Tests: `NX:tests/anx-collision.test.ts` 9, `NX:tests/front-door.test.ts` 24, `NX:tests/identity.test.ts`.
- [x] **1.2 `nexus [prompt]` and `--bg`.**
      verify: the app shows the session; closing the terminal does not end it;
      without tmux one line says it ends with the window.
      done (2026-12-15): as `anx [prompt]` = `host start [--prompt …] --json` then `host attach <key>` (a hosted session: the app lists it, detaching or closing the terminal leaves it running); `--bg` starts and prints how to join and end it; without tmux it runs `run` here after the line "…ends when the window closes", and `--bg` is refused. `NX:tests/front-door.test.ts` (plans, the start executor joining the key `host start` answered, a failed start joining nothing). The check in a real terminal is AC1's and still owed.
- [x] **1.3 `ls`, `attach`, `logs`, `stop`, `end`, `app`** as aliases and compositions.
      verify: a test shows alias and long form call the same function.
      progress (2026-12-15): `ls` = `host list`, `attach` = `host attach`, `logs` = `timeline`, `end` = `host end`, `app` = `gui` (and `chat` = `chat`), each translated to its long form, so both run one function; `NX:tests/front-door.test.ts` (every alias → its long argv; built: `anx ls --json` and `host list --json` answer byte-identically).
      done (2026-12-15): `stop` = `host interrupt <session> [--json]` (`NX:src/host/interrupt.ts`), with its matrix row (H, tier 2/3) and the hosted `interrupt` op in the core's `whatWorks`. It presses Esc only while the window shows the program's own "esc to interrupt" (Claude Code 2.1.332, Codex 0.172.0, read from their binaries) and no menu, both searched by the tmux server in the same command as the key (`InputLeases.pressInterrupt`); refused between turns, on a held lease, for Antigravity (no known key) and without tmux. At an open prompt or question it is refused: Esc there would answer it (AI council 2026-12-15, both seats option 1 "refuse"; prompt and record `agents/runtime/council/responses/2026-12-15-host-interrupt*.md`, local). Exit 0 pressed (`interrupted`, or `pressed` while the hint still shows), 1 refused. Every door: MCP `session_interrupt` (act group, tier 2 own session, 3 in `--scope`), `remote rpc` `session.interrupt` behind a new door scope `interrupt` no door has until named, and the window's session menu. Tests: `NX:tests/host-interrupt.test.ts` (fake program on the test's own tmux socket; menu guard shown red when neutralised), `NX:tests/front-door.test.ts` (alias and built `anx stop` = `host interrupt`), `NX:tests/mcp-act.test.ts`, `NX:tests/remote-doors.test.ts`, `packages/agent-core/test/works.test.mjs`.
- [x] **1.4 Short help** shows only the front door.
      done (2026-12-15): `anx --help` (`SHORT_HELP` in `NX:src/front-door.ts`, ≤ 30 lines, no account, MCP or settings verb); `agent-nexus help` gains one line pointing to it; `NX:tests/front-door.test.ts` short help.

## Phase 2 — Continue and resume

- [x] **2.1 Refs** `last`, prefix and title.
      done: `NX:src/session-ref.ts` (rules) and `NX:src/commands/session-ref.ts` (one resolver, all accounts and hosted sessions); `last` refused without a keyboard; ambiguity lists and exits 1.
- [x] **2.2 `-c`** = the newest session of this folder, across accounts and providers.
      done: on `agent-nexus run -c` (OQ-S1 open, no short bin); `-c` after an account name still goes to Claude.
- [x] **2.3 `-r`** with a numbered picker; the `sessions resume` dry run always shows what does not fit.
      done: picker of 20 at the keyboard, list + exit 1 without; preflight shared as `claudePreflight()`.
- [x] **2.4 Already running** → attach, never a second start; a chat-held session is refused with its holder named.
      verify: C-AC2 below.
      done: `continueAction()`; chat-held and other-terminal cases end-to-end tested; the keyboard path (picker, AC2) is unit-tested only — a check in a real terminal is still owed.

## Phase 3 — Session core, `send` and `answer`

- [x] **3.0 Packages first (OQ-S3 = 2):** `packages/agent-core` and
      `packages/agent-sdk` exist as workspace packages (bundled, not published);
      the planned account layer is renamed `packages/accounts`
      (`road-to-one-platform-repo.md` R5 and 6.3). Names are the agent's
      proposal; the split is the owner's.
      verify: `pnpm -r build` and the Switch tarball check of platform 6.3 green;
      no `workspace:` in a published manifest.
      done: `packages/agent-core` and `packages/agent-sdk` (private, vendored); the account layer was already renamed `packages/accounts` in the platform roadmap; `pnpm -r build` green, the Switch pack holds neither package, no `workspace:` in any manifest.
- [x] **3.1 Session core in `packages/agent-core`** (S-D6); existing commands call it; behaviour unchanged.
      verify: all existing tests are green.
      done: `packages/agent-core/src/list.ts` (`listAcross`, `matchHostedRows`, `linkHosted`), `works.ts` (`whatWorks`, per kind × provider × state), `act.ts` (send/answer route and refusals, the 120 s inbox verdict, admission and `end` refusals); Nexus re-exports the vendored copy, so no caller changed; core tests `list|works|act.test.mjs`, Nexus suite green. `whatWorks` has no CLI verb yet (no door asks for it); start's account, model and worktree choice stay in Nexus as I/O.
- [x] **3.2 Bridge inbox** gains "message" and "answer"; the bridge still decides alone; 120 s expiry; "always allow" stays in the app.
      verify: a stale answer is refused; the source shows in the chat.
      done: `NX:src/bridge/inbox.ts` kinds `answer` and `message`; a message waits while a turn runs; `expired` after 120 s, never late; no field sets always-allow; the chat shows "sent from outside this window" under a message (an answer's source is not shown yet).
- [x] **3.3 `send` and `answer`** for hosted and chat sessions, with
      `input:{mode:"typed"|"voice"|"remote"|"mcp",seen,…}`.
      verify: typed messages stay byte-identical.
      done: `NX:src/commands/send.ts`: chat via the inbox, hosted via the input lease; outside text is labelled `{mode:"remote",seen:false}` (the CLI cannot prove a person typed it); text reaches the turn byte-identical; exit 0/1/2. Hosted delivery carries no label (keystrokes).
- [x] **3.4 App allow-list** entries for the new verbs.
      done: none needed: the GUI calls neither verb; `NX:tests/send-answer.test.ts` keeps the allow-list free of them.

## Phase 4 — Headless

- [x] **4.1 `nexus -p`** with `--output-format text|json|stream-json`; stdin as input.
      verify: Claude and Codex give the same JSON shape, naming the account.
      done: as `agent-nexus run -p` until 1.1 adds the short name; `NX:tests/headless.test.ts` (claude turn / codex turn, one result shape).
- [x] **4.2 Exit codes** (success, error, approval denied, refused by guard), documented.
      done: 0 / 1 / 4 / 86 in help and cli.mdx; `NX:tests/headless.test.ts` exit codes.
- [x] **4.3 `-p -c` and `-p -r`.**
      done: `-r` needs a session (no picker without a keyboard), `-c` at the keyboard only; `NX:tests/headless-cli.test.ts`.
- [x] **4.4 Start idempotency key** (S-D8).
      verify: a second start with the same key is refused.
      done: store `headless-starts` (hash only, 24 h window, file lock); `NX:tests/headless.test.ts` idempotency.

## Phase 5 — Contract and line view

- [x] **5.1 `NX:docs/contracts/session.md`** (operations, events, states, errors, versioning).
      done: today and planned marked per section; its last section lists the gaps.
- [x] **5.2 CI replay** of recorded streams against the schema.
      done: `NX:src/contract/session-line.ts` (the line check, no dependency) and
      `NX:tests/session-contract.test.ts` (Claude 2.1.316 stream, Codex 0.166.0 thread, the ACP
      fake agent, history pages; a planted line turns it red).
- [x] **5.3 `nexus chat`** using only the contract.
      verify: no import from bridge internals.
      done: as `agent-nexus chat <ref>|--new` until OQ-S1 names the short bin; `NX:src/chat-view.ts` (pure) and `NX:src/commands/chat.ts` over the SDK copy; allow-once/deny only, the four modes only; `NX:tests/chat-view|chat-loop|chat-imports.test.ts` (the last fails on any bridge, host or sessions import).
- [x] **5.4 `packages/agent-sdk`:** a typed client over 5.1's contract (start,
      resume, send, answer, list, stream), talking to `agent-nexus … --json`; no
      second implementation of the session core.
      verify: `nexus chat` (5.3) is rebuilt on it; a sample client imports only
      `@event4u/agent-sdk`.
      done: Nexus bundles `src/vendor/agent-sdk` (`tests/agent-sdk-vendor.test.mjs`: drift, no copy in Switch, no `dependencies`); `chat` is built on it; the sample client imports only `@event4u/agent-sdk`. Re-checked 2026-12-07: `tests/agent-sdk-vendor.test.mjs` 6, `tests/agent-sdk-contract-parity.test.mjs` 4, `NX:tests/chat-imports.test.ts` 3, `chat-view` 9, `chat-loop` 15, `packages/agent-sdk` 37 green.

## Phase 6 — One MCP convention

- [x] **6.1 `docs/contracts/mcp.md`** at the root (names `<area>_<verb>`, required true annotations, answer shape, caps, tiers, budgets, protocol versions).
- [x] **6.2 Conformance test** run against Nexus, Switch and agent-config servers (handshake, `tools/list`, annotations, stdout only JSON-RPC, budget).
      verify: a missing annotation turns it red; agent-config tests stay green (after the writer freeze, OQ-S8).
      done: `tests/contract/mcp-conformance.test.mjs` with a fixture server planting each fault; agent-config's server skipped with its reason until its writer freeze.
- [x] **6.3 Protocol versions** per the 0.2 findings, still without an SDK.
      done (2026-12-16): `2025-11-25` added as the newest of `PROTOCOLS` in Nexus, Switch, Space and Environment (an unknown version is answered with it); its one ask of a stdio tools-only server — a wrong argument is an `isError` answer, not a protocol error — was already met (checked on the four built servers; an unknown tool stays `-32602`). `server/discover` before `initialize` is answered `-32601`, the answer that makes Claude Code and Antigravity fall back. `PL:docs/contracts/mcp.md` § Protocol versions. Tests: `tests/contract/mcp-conformance.test.mjs` (every listed version echoed, an unknown one gets the newest, `server/discover` → `-32601`; each version's session also checked for exit status and stray stdout; a wrong argument answered `isError` on all four servers; planted faults `old-protocols`, `discover-answered`, `stray-on-newest` and `wrong-arg-protocol-error` turn it red — the last three from the lane's Codex review), `NX:tests/link-mcp.test.ts`, `SW:tests/link-mcp.test.ts`, `apps/agent-space/tests/mcp.test.ts`, `apps/agent-environment/tests/mcp.test.ts`.
- [x] **6.4 Standing cost** of the 7 existing tools per host class, measured with agent-config's method.
      progress: `PL:docs/evidence/mcp-standing-cost-nexus.jsonl` (default door 8 tools, 5,297 bytes ≈ 1,322 tokens; every group and Switch recorded) and `NX:tests/mcp-standing-cost.test.ts` (drift red; every group in `GROUPS` measured); recorded as the upfront cost for eager hosts; which class each owner host is waits for 0.2.
      done (2026-12-16, probe protocol, same record as 0.2): every measured host is the deferred class. The built Nexus default door (8 tools) against no server, one trivial turn each: Claude Code +311 input tokens, Antigravity +416, Codex +62, against 1,322 eager; padding 80 tools cost ≈ 15 (Claude Code), ≈ 8 (Antigravity) and ≈ 0 (Codex) tokens a tool. `PL:docs/evidence/mcp-host-matrix-2026-12-16.md`; `PL:docs/contracts/mcp.md` § Budgets (the earlier "defers only above ~10 %" corrected: Claude Code 2.1.332 deferred three tools).
- [x] **6.5 `switch_decide` audit:** who can call it, what a host does with
      the annotation (0.2), and whether it needs a trusted confirmation receipt.
      verify: the finding is recorded; any change keeps agent-config's contract (R10).
      done: recorded in `docs/contracts/mcp.md` § `switch_decide` audit; no change to the tool.

## Phase 7 — Tiers, read, propose (Nexus)

- [x] **7.1 `mcp serve` switches:** tier, groups, read-only, scope; without switches it behaves as today.
      done: `NX:src/link/door.ts`; without switches tier 2, group `link`, `tools/list` byte-identical (5,297 bytes); `--scope` binds the read group (acting tiers: 8.2).
- [x] **7.2 Cap in settings**, read on every call; enforcement at the call, independent of `tools/list`.
      verify: lowering the cap acts on a running server without a restart.
      done: `<state>/mcp.json` `{v:1,cap}` written only by `agent-nexus mcp cap`; read on every list and call; a refusal is `isError` naming the cap (mcp.md: never a JSON-RPC error); tested against a running server.
- [x] **7.3 Read group:** `sessions_list`, `session_get`, `needs_list`, a history page; foreign text marked and capped.
      done: `sessions_list`, `session_get`, `needs_list`, `history_list`, tier 0, in the register; foreign text `{foreign:true,…}` capped at 4,000 chars and 16 KiB with a cursor; Codex history over MCP not yet (async reader).
- [x] **7.4 Catalog:** `nexus_find`, `nexus_read` over the read verbs of 0.1.
      verify: no writing verb is reachable through `nexus_read`.
      done: `NX:src/link/catalog.ts`, group `catalog`; the dispatch table holds only tier-0 read-only tools, looked up by exact name (`NX:tests/mcp-catalog.test.ts` refuses every write, act and never name, also by case and whitespace); `mcp_status` is catalog-only; the other tier-0 CLI verbs of 0.1 (`host list`, `worktrees`, `pr status`, …) are not entries yet.
- [x] **7.5 Propose:** `nexus_propose` for start and message; it appears under "Needs you"; the caller can poll a receipt.
      verify: a proposal from another setup does nothing without a decision.
      done: `NX:src/link/proposals.ts` (store `mcp-proposals`, 24 h expiry, 20 pending at most), `proposal_get`, `needs accept|decline`; accept runs `host start --prompt` or `send` (chat turn labelled `mcp`); no MCP tool decides (`proposal_decide` never). Open: the app lists the item but has no accept/decline wiring (CLI only); a hosted start's first prompt carries no input label.
- [x] **7.6 Audit line per call** and `mcp status --json`.
      done: `<state>/mcp/audit.jsonl` (store `mcp-audit`, no arguments or answers) and `agent-nexus mcp status [--json]`.

## Phase 8 — Act (tiers 2 and 3)

- [x] **8.1 `session_start|send|wait|stop`** at tier 2: own session and own children only.
      verify: a handle within 2 s; the same key starts once.
      Done 2026-12-07: `NX:src/link/act.ts` (`--groups act`, never a default; beside at most one other group for the byte budget); ownership is a handle held in the server process only; store `mcp-starts`; threat model in `PL:docs/contracts/mcp.md` § Acting tiers; `NX:tests/mcp-act.test.ts`.
- [x] **8.2 Tier 3** behind the cap and only in the registered scope.
      Done 2026-12-07: tier 3 needs `--scope` (none: refused) and compares real paths; the cap is read on every call and again before `session_wait` answers.
- [x] **8.3 Origin:** an MCP call counts as not typed by the owner (harness 8.4).
      Done 2026-12-07: `run -p` labels its turn `mcp` from `AGENT_NEXUS_TURN_INPUT`; a chat gets `mcp` through its inbox; a hosted terminal is refused over MCP (keystrokes carry no label).
- [x] **8.4 `nexus_act`** for the other acting verbs of the matrix.
      verify: no "never" verb is reachable at any tier.
      Done 2026-12-07: a fixed Map (`session_compact`, `session_pin|unpin|archive|unarchive`) looked up by exact name; the test calls every never verb in seven spellings at tiers 0–3, through `nexus_act`, `nexus_read` and by name.

## Phase 9 — Private setups

- [x] **9.1 `agent-nexus mcp config --host <h>`** prints the entry with tier and groups; Nexus writes no host configs.
      done: `NX:src/link/host-config.ts`; hosts `claude|codex|cursor|antigravity|ssh` (`antigravity` added 2026-12-16 from 0.2: the `agy mcp add` line with its `agy mcp remove`, or a project plugin `.agents/plugins/agent-nexus/mcp_config.json` beside a `plugin.json`, as measured; a Windows path with `!` is now refused for the shell forms like `%` and `"`, from the same review; a second review pass found that the refusal dropped the JSON entry too, so `claude` and `antigravity` now print their entry without the terminal command and say why, while `ssh`, which has no form without a shell, still refuses), default tier 1; `NX:tests/host-config.test.ts` (no file created under a temp home; Windows paths with spaces in every format).
- [ ] **9.2 agent-config writes the entry** where it is installed.
      blocked: an edit under `apps/agent-config/`, which is writer-frozen (OQ-S8).
- [x] **9.3 SSH variant** `ssh <host> agent-nexus mcp serve` with its own key and a forced command.
      done: `mcp config --host ssh` prints the `authorized_keys` line (`command=…`, `restrict`, no pty, no forwarding, a dedicated key) and the `ssh -i <key> -T` client entry; running it on a real server is 9.4's verify.
- [ ] **9.4 One page per host** from the 0.2 matrix.
      verify: a host without a shell reads sessions over MCP in five minutes, locally and on a server.
      progress (2026-12-16): `NX:starlight/src/content/docs/guides/mcp-hosts.mdx` — one section per host (Claude Code, Codex, Antigravity from the 0.2 matrix; Cursor printed but unmeasured; the SSH door), each with its `mcp config` line, its way out, what the host asks, how it loads and how long it waits.
      blocked: the verify — a person reading sessions over MCP in five minutes, locally and on a real server of the owner's.

## Phase 10 — dropped

The owner answered OQ-S4 "never" (2026-12-05): a chat stays owned by its window
(ADR-009 stands). The detached-bridge plan from `inbox-2026-12-e/m1` is in the Kill
register; terminal attach stays between turns (2.4, AC3).

## Acceptance criteria

- [ ] **AC1** `nexus` in a project folder starts a session on the folder-rule account; the app shows it.
      open (2026-12-15): `anx` exists (1.1, 1.2) and starts a hosted session on the folder-rule account; a run in a real terminal with a real session, seen in the app, is still owed (the owner's machine).
- [ ] **AC2** Close the terminal, run `nexus -c` in the same folder: the same session at the same state.
      open (2026-12-15): `anx -c` = `agent-nexus run -c` (`NX:tests/front-door.test.ts`, `NX:tests/continue.test.ts`, `session-ref` 18); the real-terminal close-and-continue check of 2.4 is still owed.
- [ ] **AC3** A session opens in the app as a chat and continues in the terminal, between turns.
      open (2026-12-07): the between-turns rules are tested (`NX:tests/bridge-inbox.test.ts` 18, `send-answer` 10, `continue` 1), but no app-to-terminal run with a real session is recorded; needs the owner's machine.
- [x] **AC4** `nexus -p … --output-format json` has the same shape for Claude and Codex.
      done: as `agent-nexus run -p` (OQ-S1); `NX:tests/headless.test.ts` claude turn / codex turn.
- [x] **AC5** `send` reaches a hosted and a chat session; a stale answer is refused.
      evidence: `NX:tests/send-answer.test.ts` (10: route chat holder → host → refused, byte-identical delivery between turns, answer allow/deny), `NX:tests/continue.test.ts` (`typeIntoHosted` against a tmux echoer), `NX:tests/bridge-inbox.test.ts` (18: expired after 120 s, second answer and withdrawn request refused), `packages/agent-core` 51.
      done (2026-12-09): `NX:tests/send-hosted.test.ts` runs the built `agent-nexus send <key> <text> --json` against two hosted echo sessions on the test's own tmux socket: `via:"host"`, `delivered`, the text shows in the named session only (both panes ready, the bystander captured and clean); while another live viewer holds the lease the send fails and types nothing; afterwards no lease remains. Red with the target swapped to the other session.
- [x] **AC6** No headless run and no MCP call widens permissions; denied approvals appear in the result.
      done: `NX:tests/headless.test.ts` (denied approvals in the result, no elevated mode) and `NX:tests/mcp-act.test.ts` (no mode, model or force in the start argv; no tool answers an approval; tier, cap and scope at every call).
- [x] **AC7** `nexus chat` uses only the contract document.
      done: as `agent-nexus chat`; `NX:tests/chat-imports.test.ts`.
- [x] **AC8** No "never" verb is reachable over MCP; a proposal does nothing without the owner.
      done: `NX:tests/mcp-act.test.ts` (every never verb, seven spellings, tiers 0–3); `mcp-catalog.test.ts` for 7.5 (a proposal waits for `needs accept`).
- [x] **AC9** `agent-nexus` behaves unchanged; a Switch-only install gets no new command; agent-config connects as before.
      done (2026-12-07): `NX:tests/cli-snapshot.test.ts` 33, `docs-cli-reference` 2, `single-load` 28, `built-artifact` 14; no new bin in either `package.json`, no agent-core/agent-sdk copy in Switch (`tests/boundaries.test.mjs` 41, `tests/agent-core-vendor.test.mjs` 6); `tests/contract/agent-config-link.test.mjs` 12, `tests/nexus-reads-ac.test.mjs` 13, `tests/contract/mcp-conformance.test.mjs` 15 (+1 skipped, AC's server until its writer freeze).
- [x] **AC10** No new package beyond `agent-core`, `agent-sdk` and the `accounts` rename (OQ-S3), no port, service or runtime dependency; management-command startup regresses ≤10 % or 30 ms.
      done (2026-12-07): this roadmap adds only `agent-core`, `agent-sdk` and the `accounts` rename (`harness`, `harness-seats`, `protocol`, `secret-guard` come from other roadmaps); Nexus has no `dependencies` key; no listener in agent-core, agent-sdk, `src/link` or chat/send (MCP is stdio). Startup against the pin `3039c6608` rebuilt (no recorded baseline), 40 alternating runs, isolated HOME, median: `--version` 74.9 → 43.1 ms, `help` 79.3 → 44.4, `accounts list` 95.2 → 69.3, `mcp status --json` 84.1 → 66.1, `sessions --json` 87.0 → 97.2 (+10.2 ms, within 30 ms); the last three exit 1 in the empty HOME, so they time load plus the error path.

## Stop rules

- 0.5 shows headless runs are not covered by the subscription → Phase 4 stops; the result names the account path.
- 6.2 cannot hold all servers to one convention without renaming frozen tools (R10) → stop at the convention and ask.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Full-screen TUI | OQ-S2 option 2, or two regularly used providers without a usable UI of their own |
| ACP agent mode (`agent-nexus acp`) | spike after Phase 5 |
| Aggregate platform MCP facade | S-D9 trigger |
| Cloud MCP hosts (claude.ai, ChatGPT, Alexa+) | OQ-S5 and platform O6 |
| Our own SDK package | a consumer outside Nexus imports the contract |
| Outbound MCP management | OQ-S6 |
| MCP prompts, resources, apps | 0.2 shows hosts use them |

## Kill register

A separate "nexus-cli" package or repo · a bridge that outlives its window
(OQ-S4 answered never) · Anthropic's Agent SDK as the base ·
bare `agent-nexus` starts a session · one generic `command --json` envelope ·
a daemon that holds sessions · `-p` over `exec` · headless with an elevated
mode · `last` for voice or the door · renaming verbs or frozen MCP tools ·
every CLI verb as its own MCP tool · one generic execute tool · annotations as
protection · streaming a session over MCP · approvals over MCP · changing the
tier by tool · the MCP SDK as a dependency.

## Decisions the owner holds (numbered options; recommendation under each)

**OQ-S1 — Short command name.** npm `nexus-cli` already ships a bin `nexus`, and "NEXUS" is a prior mark in dev tooling.
1. `nexus`, with an install-time collision check.
2. Another short name (for example `anx`).
3. No short name; `agent-nexus chat|-c|-r|-p` only.
Recommendation: 1.
**Decided default 2026-12-15: 2, `anx`** (arena, 13 seats, each alone, neutral
prompt, options verbatim, no recommendation shown: 8 Claude over three profiles
— Opus, Sonnet, Fable —, 3 Codex, 2 Antigravity; ≥ 60 % decides; record
`agents/runtime/council/arena-2026-12-15-oq-s1/` with `prompt.md` and
`tally.json`, local). **13 of 13 for `2: anx`.** Reason: `nexus` collides with
the Homebrew formula `nexus` (Sonatype, a bin `nexus`) and npm `nexus-cli` and is a
prior mark; `anx` is free on PATH, Homebrew and npm bins, and keeps the bare start
and the short verbs. Dissent: none. Caveat: the prompt checked only `anx` (the
option's own example), so the name is anchored on it. Reversible: `agent-nexus`
stays, and dropping or renaming `anx` touches one `bin` entry and its docs. Built
2026-12-15 (1.1–1.4; `stop` = `host interrupt`). Revisit if the owner names
another short name, or a widely used `anx` appears on npm or Homebrew.

**OQ-S2 — What runs in the terminal.**
1. The provider's own UI, plus a plain line view `nexus chat` for cases without one.
2. A Nexus full-screen TUI for every provider.
Recommendation: 1.
**Decided default 2026-12-11: 1** (two-provider panel, both seats; record:
`agents/runtime/council/responses/2026-12-11-one-session-oq-s2-s5-s6-s7-panel.md`,
local only — `council:run` seated no member that day). Built as it stands:
the provider's own UI plus `agent-nexus chat` over the session contract. No setting:
`chat` is an explicit command, so nothing turns on by itself; if a default attach
view is ever added it is `terminal.view` = `provider`. Owner-reserved: only a wish
for a Nexus TUI of its own (product meaning). The deferred row "Full-screen TUI"
keeps both its triggers, so two regularly used providers without a usable UI
reopen it even without the owner choosing 2.

**OQ-S3 — "Agent Core / Agent SDK".** The tree already plans `packages/core` as the account layer and defers publishing an SDK.
> **Arrivals:** 4 — `inbox-2026-12-e/m1` (2026-12-05: Core / Runtime / SDK as
> three layers, an assistant's proposal, not the owner's words); earlier
> `inbox-2026-12-d/m7`, `inbox-2026-12-b` m3, `inbox-2026-11-a`.
1. Two names: `core` stays accounts; the session core stays a Nexus module until a second consumer; the "SDK" until then is `agent-nexus … --json` plus the contract document.
2. Rename the account layer and create a session-core package now.
Recommendation: 1.
**Answered by the owner 2026-12-05: 2** ("Jetzt umbenennen + Pakete") — Phase 3.0, 3.1, 5.4; platform R5 and 6.3 follow. <!-- md-language-check: ignore -->

**OQ-S4 — Live attach across app and terminal.**
> **Arrivals:** 2 — `inbox-2026-12-e/m1` (2026-12-05, a supplied plan that puts
> it before every unstarted plan because voice and the terminal door lean on it);
> earlier `inbox-2026-12-d/m7`. Its plan was Phase 10, dropped by the answer below.
1. Between turns only (ADR-009 stands).
2. Reopen ADR-009 so a chat outlives its window (Phase 10); a chat with no open
   turn and no view keeps its agent process for 30 minutes (0 = ends with the
   last view, as today).
Recommendation: 1 now; 2 after Phase 5.
**Answered by the owner 2026-12-05: never** — a chat belongs to its window for good; attach between turns only; Phase 10 is dropped (Kill register). A later arrival of this subject meets this answer, not an open question.

**OQ-S5 — MCP control.** You asked for "alles … steuerbar".
1. Tiers 0–3 plus a fixed "never" class (approvals, accounts, uninstall, mail, remote and tier settings, repository handover); default for a private setup: tiers 0 and 1; tier 2 per setup; cloud hosts no.
2. The same, with cloud hosts via a public endpoint (decides O6).
3. Everything, including the "never" class.
Recommendation: 1. If a door can turn its own switches, the tiers mean nothing.
**Decided default 2026-12-11: 1** (the same panel, both seats); it is what
`docs/contracts/mcp.md` § Tiers and `NX:src/link/door.ts` already enforce. The
settings, as they stand: no MCP door exists until a host config registers
`mcp serve` (Nexus writes no host config); once registered, Nexus's link setting
"Let agent-config connect" (`linkAutoConnect`) ships **off** (arena of 2026-12-12 below; built 2026-12-12) and is read on every
request, as "default off" asks;
`agent-nexus mcp config` prints a new entry at tier 1; tier 2 is
a per-setup choice at registration; the cap (`agent-nexus mcp cap`,
`<root>/mcp.json`) defaults to no cap and is read on every call; the never class
is fixed in code, no setting; cloud hosts get no door. One divergence, left to the
owner: both seats proposed a cap default of 1, while a server without `--tier`
runs at tier 2 so agent-config's existing link entry keeps `switch_decide`
approve (§ `switch_decide` audit, recommendation 2) — shipping cap 1 would refuse
approve while decline and snooze stay (they are tier 1).
Owner-reserved (2026-12-11; the arena of 2026-12-12 below decided the link default and the
never-verb proposals, the cap stays open): whether the link setting and the cap ship as they are or
default off / at 1, raising a setup above tier 1, the never class's membership,
reopening O6 (public endpoint), and whether a proposal counts as "controllable"
for the never verbs.
**Arena 2026-12-12** (the council's seats unanswered since 2026-12-07; 16 seats — 12 Claude over
six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no
recommendation shown; ≥ 60 % decides, a split stays the owner's; record
`agents/runtime/council/arena-2026-12-12/`, local). Each verdict is a default the owner can change.
Three of the owner-reserved parts above were put to it because none lowers a floor: switching a
setting off or keeping the never class closed strengthens one.
- *`linkAutoConnect` default* — "Ships on, as today" / "Ships off; a person turns it on":
  **off, 16 of 16.** Reason: the owner's own line "everything configurable, default off"; an
  outside connection is a person's opt-in. Dissent: none. Done 2026-12-12: the shipped
  default is off in Nexus and Switch (they share `<root>/state.json`); a stored `linkAutoConnectChosen`
  marks a choice made with this version, so an earlier explicit off is kept and an old default `true`
  reads off (it cannot be told from a person's on). Tests: `tests/profiles.test.ts` in both apps, the
  CLI help snapshots, and the settings GUI tests. Revisit if the link turns out
  to be needed before any person can act (e.g. a first-run wizard that cannot ask).
- *Cap default* — "No cap by default, as today" / "Cap 1 by default; a person raises it":
  **split, 8 to 8** — stays the owner's. For no cap: cap 1 would refuse agent-config's existing
  `switch_decide` approve, and new entries already print at tier 1. For cap 1: least privilege
  by default, decline and snooze still work.
- *Never verbs as proposals* — "No: a never-class verb is not reachable over MCP in any form,
  proposals included" / "Yes: a tier-1 door may propose a never-class action, which a person then
  performs in the app": **no, 13 of 16.** Reason: a door that may propose never-class actions
  pushes a person toward them; the class loses its boundary. Dissent (3): proposals keep
  "alles steuerbar" while a person still acts. Revisit if the owner asks for proposals by name.
Still owner-reserved: the cap default, raising a setup above tier 1, the never class's
membership, and O6.

**OQ-S6 — Nexus manages your outbound MCP servers** (one registry projected into Claude, Codex, Cursor)?
1. No; Nexus keeps reading them only.
2. Yes, as opt-in; needs a NON-GOALS change.
Recommendation: 1.
**Decided default 2026-12-11: 1** (the same panel, both seats): Nexus keeps reading
outbound MCP configs and does not manage them as one registry. (Copying Claude
Desktop settings between accounts already carries their `mcpServers` along; that
is account transfer, not management, and is unchanged.) No setting now; if the owner ever
chooses 2, it ships as `mcp.manage_outbound` = off, per host, with a backup and an
un-project path (every way in has a way out). Owner-reserved: the NON-GOALS change
and writing into other vendors' configs on the owner's machine.

**OQ-S7 — "MCP readiness" rule:** every new feature records its MCP tier, or "never", when it is built?
1. Yes, as a line in the roadmap template.
2. No.
Recommendation: 1.
**Decided default 2026-12-11: 1** (the same panel, both seats). A process rule, no
setting. Its carrier, the roadmap template, is agent-config's and waits for the
writer freeze (OQ-S8); until then each new feature step in this repository names
its MCP tier or "never" by hand. Owner-reserved: none for the rule; a feature that
records "never" adds to the never class (OQ-S5).

**OQ-S8 — Do agent-config changes wait for the writer freeze?**
1. Yes.
Recommendation: 1.

## Risk register

| Risk | Answer |
|---|---|
| `claude -p` billing changes | 0.5; the result names the account |
| The front door grows into a second command list | 1.4; new verbs only with a row in the matrix |
| Alias and long command drift apart | 1.3 test |
| The short-name collision | OQ-S1, install check |
| Tiers are read as a sandbox | a sentence in the contract and help: an agent with a shell can call the CLI |
| The catalog becomes a back door | 7.4 and 8.4 check the whole matrix; "never" is in code |
| Hosts ignore annotations | enforcement in the server; 0.2 measured (2026-12-16): Claude Code and Antigravity ask before every tool alike, Codex runs every non-destructive tool unasked |
| Standing cost grows | budget test (6.2) |
| Foreign text in answers steers the caller | marking and caps (7.3) |
| The contract freezes too early | version field and replay before any outward door (Phase 5 before 6) |

## Estate reconciliation

- **New:** this file at the root (spans Nexus, Switch, agent-config and Space).
- **Steps added:** harness Phase 8 step 8.4 (origin `mcp`/`remote`/`voice`); privacy Phase 1 step 1.7 (MCP audit log, receipt ledger).
- **Arrivals lines:** one-platform-repo (O6, R5 naming); nexus-beside-switch Phase 3 (server name, duplicate `mcp.ts`); memory roadmap (`space mcp serve` convention); `road-to-terminal-sessions-in-sync` Phase 3 (launch path); `later/road-to-sessions-that-hold-wherever-they-run` Phase 7 (`send` overlap; not promoted).
- **Consumed by:** `apps/agent-nexus/agents/roadmaps/road-to-a-voice-that-stops-when-you-do.md` (needs Phase 3).
- **Recurrence closed:** "Agent Core / Agent SDK" (inbox-2026-11-a, inbox-2026-12-b m3) → OQ-S3; the disposition is recorded here so it is reachable.
- **inbox-2026-12-f:** the conversation chain (`conversationOf`, `tipOf` over `cleared` edges) of `NX:…/road-to-a-window-that-keeps-its-conversation.md` D1 lives in the session core (3.0/3.1), not in the GUI.
- **inbox-2026-12-e:** Phase 10 added, then dropped by the owner's OQ-S4 answer (never); OQ-S3 answered 2 (packages now); OQ-S4 and OQ-S3 carry Arrivals; `ship` over MCP is a plan only (`road-to-a-tree-of-its-own-and-one-step-to-ship.md` W12, its 3.6 adds the 0.1 matrix row).
