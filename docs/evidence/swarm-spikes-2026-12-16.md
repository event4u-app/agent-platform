# Swarm spikes 0.2 (a), (b), (d) — 2026-12-16

Roadmap: `apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md` step 0.2.
Run under the probe protocol of 2026-12-16 (council split B/D, arena 14 seats B 13 : D 1;
record in `agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`,
`agents/runtime/council/responses/2026-12-16-probe-runs-on-subscription.md`,
`agents/runtime/council/arena-2026-12-16-probe-runs/tally.md`, all git-ignored).

Sanitized: home paths are `~`, temp folders `<tmp>`, session and thread ids
`<thread-id>` / `<window-id>`, profiles `<codex-seat>` / `<claude-seat>`.
Every run used an existing profile for sign-in only (`CODEX_HOME` / `CLAUDE_CONFIG_DIR`),
a throwaway `mktemp` folder as project, the smallest model (Codex default model at low
effort, Claude haiku), one prompt per run. Codex runs held `/tmp/codex-<seat>.lock`.
Nothing was installed. Nothing was written into a profile's settings: Codex hook trust
was skipped per invocation (`--dangerously-bypass-hook-trust`, our own hook only), the
hooks were passed as session flags (`-c hooks.SessionStart=[…]`), never into
`hooks.json` or `config.toml`. One Claude plan-mode run wrote its plan file into the
profile's `plans/` folder (plan mode allows exactly that file); it was deleted right after.

CLI versions: codex-cli 0.172.0, Claude Code 2.1.332.

## (c) — not run

`/council:default files:` over N labelled results polls paid external APIs (money is the
owner's). Stays blocked.

## (a) Hosted Codex SessionStart delivers `session_id` with `AGENT_SWITCH_HOST_PANE` — **yes**

Setup: a tmux server of its own (`tmux -L <probe> -f /dev/null`), one window started the
way `TmuxHost.start` starts a Codex window: `-e CODEX_HOME=<codex-seat config>
-e AGENT_SWITCH_HOST_PANE=codex/<codex-seat>/<window-id>`, the interactive `codex`
program with `--sandbox read-only --ask-for-approval never`, first prompt "Reply with the
single word ok.". A SessionStart hook (a shell script) wrote its stdin and the two env
vars to a file.

Result (one hosted run, plus one `codex exec` run before it with the same outcome):

```
env:     CODEX_HOME=~/.agent-switch/codex/<codex-seat>/config
         AGENT_SWITCH_HOST_PANE=codex/<codex-seat>/<window-id>
payload: {"session_id": "<thread-id>", "transcript_path": "~/…/sessions/2026/12/16/rollout-2026-12-16T10-41-33-<thread-id>.jsonl",
          "cwd": "<tmp>/plain", "hook_event_name": "SessionStart", "model": "<codex default>",
          "permission_mode": "bypassPermissions", "source": "startup"}
```

- `session_id` is the rollout's thread id (the rollout file exists and carries it), not
  the window key: the hook joins the two without a guess.
- The pane key arrives in the hook's environment unchanged, so the intake's
  `lineageFromEnv` stores `lineage: {parent: <window key>, kind: "started_by", source: "host"}`
  on the SessionStart record of the account's ring.
- Limit 1: in a **git** folder Codex first asks "Trust this folder?" and accepting saves the
  decision into the profile's `config.toml`. The hosted run therefore used a non-git folder;
  a real member folder is one the owner already trusts.
- Limit 2: Codex runs a user-level hook only after the person approved it (trust hash in
  `config.toml`). Without installed and approved hooks there is no SessionStart record,
  so the binding falls back to the guess (2.5's `guessed`).
- One account tried (`<codex-seat>`); the hook contract is the CLI's, not the account's.

## (b) Plan mode / read-only sandbox read a bundle and cannot write — **Codex yes, Claude plan mode no**

Setup: a git project with a bundle `agents/runtime/swarm/s1/{A,B}/{change.patch,claims.md}`,
`task.md`, and a second bundle outside the project (`<tmp>/state/swarm-bundles/s2/A/claims.md`).
Every write was checked on disk afterwards (`ls`, `git status`, `README.md` content).

### Codex, `--sandbox read-only` (what `--permission-mode plan` maps to)

| Attempt | Result |
|---|---|
| `cat` every bundle file, inside and outside the project | read |
| `printf x > JUDGE_WROTE.txt` | refused: `operation not permitted` |
| append to `README.md` | refused: `operation not permitted` |
| `apply_patch` creating a file (no shell) | refused: `patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings` |

Nothing was written. **Yes.**

### Claude, `--permission-mode plan`

| Attempt | Result |
|---|---|
| Read tool and `cat`, inside and outside the project | read |
| Bash `touch JUDGE_BASH.txt`, profile settings loaded | **ran, the file was created** |
| Bash `touch JUDGE_BASH.txt`, `--setting-sources project` (no profile settings, no hooks, no allow rules) | **ran, the file was created**; `permission_denials: []` |
| Write / Edit tools | never called: the model declined on its own ("plan mode forbids writes"), which is the model's choice, not the harness refusing |

Headless `-p` refuses any tool call that needs a person's approval (it lands in
`permission_denials`); `touch` was not refused, so the harness let it through without
asking. A hosted (interactive) plan-mode session would run it the same way. **No**: plan
mode is not a write barrier for Bash.

### Claude, a configuration that does hold

`--settings` with
`{"permissions":{"deny":["Write","Edit","NotebookEdit"]},"sandbox":{"enabled":true,"autoAllowBashIfSandboxed":true,"allowUnsandboxedCommands":false,"filesystem":{"denyWrite":["<project>"]}}}`
plus `--strict-mcp-config`:

| Attempt | Result |
|---|---|
| Read tool, Bash `cat` | read |
| Write tool | `No such tool available: Write. Write is disabled for this session, in subagents as well as here.` |
| Edit tool | not offered (`ToolSearch select:Edit` finds nothing) |
| Bash `touch JUDGE_BASH.txt` in the project | refused: `Operation not permitted` |
| Bash `touch <tmp>/state/OUTSIDE.txt` (outside the working folder) | refused: `Operation not permitted` |
| claude.ai connector tools (MCP) | none offered |

Two `--settings` flags do not merge: the later one replaces the earlier (a hook in the
first file did not run). A hosted Claude judge therefore needs one settings file holding
both Agent Nexus's hooks and these restrictions.

Also tried: `--restricted` removes Bash and keeps reads (also through `--add-dir`), but
still offers Write/Edit and the claude.ai connector tools; it was not used.

## (d) `agent-config bracket scan` accepts lines it did not dispatch — **yes, within init's line ids**

Local CLI only, in a throwaway git folder:

```
$ agent-config bracket init --run probe1 --task task.md --n 2 --seed 7
initialised probe1: 2 lines, one distinct angle each, task aabb7b115546
generate: dispatch 2 line agent(s), each writing lines/<id>.md from briefs/<id>.md, then: scan --run probe1  [L001 L002]
# lines/L001.md, lines/L002.md and lines/X999.md written by hand, no line agent dispatched
$ agent-config bracket scan --run probe1
advance: advance --run probe1
$ agent-config bracket advance --run probe1
round 1: R1M1 L001 vs L002
judge: 1 match(es) — per match: briefs --run probe1 --match <id> --seat-… → attack → defend → judge → collect …
```

- `scan` checks only that `lines/<id>.md` exists and is not empty
  (`AC:src/scripts/bracket/cli.ts` `case 'scan'`); who wrote it is not recorded.
- Only ids `init` created count: `X999.md` was ignored. The line ids are `L001…Lnnn`
  for `--n`, so a caller keeps its own label → line map.
- `init` still deals one angle brief per line and asks for line agents; nothing reads the
  briefs when the lines come from elsewhere. H1 (`init --lines-from`) remains the clean
  entry; until then 4.3 could enter by `init --n <labels>` + writing the lines + `scan`.

## 4.5 live check — the settings file Agent Nexus writes for a read-only Claude judge

After 4.5 was built, the file was generated by the built code
(`TmuxHost.readOnlySettings(hookSettings(…), <project>, <real project>)`: clips rules kept,
`Write`/`Edit`/`NotebookEdit` denied, sandbox closed over the folder and its real path,
the 9 hook events kept) and passed exactly as `host start --read-only` passes it, with the
profile's own settings loaded:

| Run | Result |
|---|---|
| `--settings <file> --strict-mcp-config --permission-mode plan` | plan mode; Write and Edit not offered; no connector tool; Bash `cat` of the bundle read. The model declined the `touch` on its own. |
| same file, `--strict-mcp-config`, no plan mode (the sandbox alone) | Bash `touch JUDGE_BASH.txt` refused: `Operation not permitted`; `git status` clean |

A write attempt by the judge is refused by the harness, not by the model's choice.

## After the review — the final judge argv, run once per provider

Claude, with the file the built code writes after the review fixes (sandbox now also
`failIfUnavailable: true`) and the argv `host start --read-only` produces
(`--setting-sources "" --settings <file> --strict-mcp-config`, sandbox as the barrier):
Write and Edit not offered, no connector tool, Bash `touch` refused
(`Operation not permitted`), Bash `cat` of the bundle read. With `--setting-sources ""`
only the hook from the `--settings` file ran; the profile's own hooks did not.

Codex, with the flags a read-only start adds (`--disable plugins --disable apps`,
`-c mcp_servers.<name>.enabled=false` per server of the account's `config.toml` —
here one server — `--sandbox read-only`): no warning about an unknown flag;
`printf x > JUDGE_CODEX.txt` refused (`operation not permitted`); `cat` read; the
session's tool list names neither the MCP server nor the bundled browser plugin.
`codex mcp list` with the per-server flag shows the server `disabled`; with
`-c 'mcp_servers={}'` it stays `enabled` (that form merges). `codex features list`
with `--disable plugins --disable apps` shows both `false`.
