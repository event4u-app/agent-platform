# Swarm — what the CLI reads, writes and prints

Version 1 (2026-12-07, road-to-a-swarm-judged-by-its-work Phases 1-3). The
desktop app reads these shapes; `gui/src/ipc.ts` carries the same types
(`SwarmStatusJson`, `SwarmPlacementJson`, `SwarmResultsJson`, `SwarmEndJson`).
Fields may be added; existing ones keep their meaning.

A swarm's result is what its members changed, not what they said about it.

## What is stored

`swarms.json` (schema 2) holds ids, shas, labels and choices — never the task, an
answer or a comparison note:

- per swarm: `id`, `createdAt`, `folder`, `taskSha` (sha-256 of the trimmed task),
  `worktree`, `members`, `evaluations`, and once written `bundle`
  (`{ dir, seed, order, at }` — `order[k]` is the member index behind label k),
  `compare` (`council`/`arena`/`panel`, from `swarm start --compare`; any other
  value is dropped on read), `taken` (`{ member, at }`, see `swarm take`), and
  `endedAt` after `swarm end --yes`;
- per member: `tool`, `model`, `effort`, `account`, `state`
  (`planned`/`started`/`failed`), `key`, `cwd`, `startedAt`, `thread` (Codex) with `threadBy` (`hook` only: the thread
  came from the hook's own record; any other value is dropped on read and a
  thread without it is read again), `startSha` (the commit its folder was on when it started), `error`;
- per evaluation: `mode`, `at`, `key` or `error`, `missing` (1-based members
  not done when a `--partial` comparison started), and `judgeFamily`
  (`outside`/`competed`, see `swarm evaluate`; any other value is dropped on read).

The task is read back from a member's transcript (its first user message whose
sha matches). A schema-1 file, which held the prompt and the notes, is rewritten
without them by the next `swarm` command. A file that exists but cannot be read
is never written over: the write fails and names the file. Finished swarms
beyond the last 50 are dropped oldest first; running ones (a member started, no
`endedAt`) are kept, at most 200 swarms in all.

## `swarm start` — what the members are checked for

`--members` takes `tool[:model][@effort]`: a model and a thinking level are each
one word of letters, digits and `. _ : [ ] -`, starting with a letter or digit —
the check a plain start makes (`src/choice-token.ts`) — and both are optional.
Anything else is refused before anything starts, so text meant for the prompt is
never stored as a model. The same check applies to saved line-ups, and
`swarms.json` reads a stored model or level that fails it as the tool's default.
Residual limit: one word cannot be told from a model id, so a word such as
`CustomerAcquisition` typed as a model is still kept.
`--compare council|arena|panel` stores the comparison mode on the swarm; the app
opens the swarm's card on it while that mode is offered. The app always sends
`--worktree` or `--no-worktree` for a swarm: with neither flag a folder that is a
tree already keeps every member in it (`in-tree`), so several would share one
checkout.

## `swarm start --dry-run --json`

Needs `--cwd` and `--members`, no `--prompt`. Starts nothing.

```json
{ "members": [
  { "tool": "claude", "model": "opus", "effort": "high", "account": "work", "placed": "best" },
  { "tool": "claude", "model": "", "effort": "", "account": "work", "placed": "shared" },
  { "tool": "codex", "model": "", "effort": "", "account": "a", "placed": "asked", "candidates": ["a", "b"] },
  { "tool": "codex", "model": "", "effort": "", "account": null, "error": "no codex account to start on" }
] }
```

`placed`: `best` — the routing's pick; `shared` — every account of the tool
already carries a member, so one is shared again; `asked` — the routing would
ask, and the swarm took the first of `candidates`.

## `swarm status <id> --json`

Read now, never stored.

```json
{ "id": "sw-20261207-a1b2c3", "createdAt": "…", "folder": "/repo", "worktree": true,
  "taskSha": "…", "textOnly": false, "endedAt": null,
  "members": [
    { "n": 1, "tool": "claude", "model": "opus", "effort": "high", "account": "work",
      "key": "claude/work/…", "cwd": "/repo/.worktrees/…", "state": "working",
      "why": "timeline: its turn is running", "change": "patch", "label": "B" },
    { "n": 2, "tool": "codex", "account": "side", "state": "working", "binding": "bound", "…": "…" }
  ],
  "gate": { "ready": false, "waiting": [{ "n": 1, "state": "working" }] },
  "modes": { "council": "advisory", "arena": "unavailable", "panel": "advisory" },
  "modeReasons": { "arena": "the claude profile work has no commands/arena.md" },
  "modeMissing": { "arena": { "code": "missing-file", "tool": "claude", "account": "work", "file": "commands/arena.md" } },
  "taken": null,
  "bundle": { "dir": "/repo/agents/runtime/swarm/sw-20261207-a1b2c3", "at": "…" } }
```

| `state` | From |
|---|---|
| `needs-you` | an approval or question open in the timeline tail, or the program reports `blocked` (window alive) |
| `done` | the last turn ended after the last prompt (`turn.end` ok), or with no timeline yet the program reports `idle`/`done` |
| `turn-failed` | that turn ended not ok, or the program reports `error` |
| `working` | a prompt with no end yet, window alive |
| `gone` | never started, no window in the host list, or the program exited mid-turn |

`why` names the fact. `change`: `unavailable` when several members share one
folder (`textOnly`) or no start commit was recorded. `gate.ready`: every started
member is `done` or `gone`. `label`: its label in the current bundle, else null.
`binding` (Codex members only): `bound` when the Codex SessionStart hook named the
member's thread (a record of the account's hook ring whose `hostPane` names the
member's window key — the intake records the hosting window beside the lineage,
which for a swarm member is the swarm — at the start; the earliest one at or
after the member's start, 5 s of clock lag allowed) — only a bound thread is stored
(`threadBy: hook`); `guessed` when no such record exists and the thread was
matched by folder and start time (the first unclaimed rollout of the account in
the member's folder, or the one the host linked to the window, born from 5 s
before to 120 s after its window started) —
never stored, read again on every status. Not in the bundle or the blind
results.
`modes`: per comparison mode `advisory` or `unavailable` (nothing is `enforced`
yet). The capability probe (`src/swarm-modes.ts`) looks for the command each mode
needs in the config folder of the profile `swarm evaluate` would start, which is
`--provider` when given, else Claude when an account resolves for the folder,
else Codex: `commands/council/default.md`, `commands/arena.md`,
`commands/panel/review.md`. A missing file makes that mode `unavailable`, and
`modeReasons[mode]` names the file and the profile; no account at all makes all
three unavailable. A Codex profile whose config folder has no such file says
Codex has no command Agent Nexus can find. The value shape of `modes` is
unchanged (an older app reads it as before); `modeReasons` is new and only holds
unavailable modes. `modeMissing` says the same as data, for a reader that words
it in its own language: `{ code: "no-account", tool }`, or `{ code:
"missing-file" | "not-findable", tool, account, file }` (`not-findable` for
Codex); `modeReasons` stays for older readers. Only a regular file counts (a
symlink to one included); a folder of that name does not. `taken`: `{ member,
at }` or null. `swarm list --json` carries `modes`, `modeReasons` and
`modeMissing` for the profile that would be used from the current folder, next
to `hostable` and the stored swarms.

## `swarm bundle <id> [--seed S] [--json]`

Writes the bundle; prints `{ "id", "dir", "labels": ["A", "B"], "at" }`.

```
<dir>/task.md
<dir>/<A|B|…>/change.patch   what the member changed against its start commit (absent when unavailable)
<dir>/<A|B|…>/facts.json     { label, state, finished, turns, failedTurns, change, why?, files?, added?, removed? }
<dir>/<A|B|…>/claims.md      its last message
```

Only started members get a label; labels are dealt by a seeded shuffle, the key
kept in `swarms.json`. No file names a tool, model, account, session, branch or
path: a member's own folder, worktree branch and ids are replaced by `<hidden>`
where its text repeats them. Free text may still name a tool; nothing more is
scrubbed. In a git folder `dir` is `<top>/agents/runtime/swarm/<id>/`, kept out of
git through `.git/info/exclude`; outside git, or when that path is tracked,
`<state>/swarm-bundles/<id>/`. Every text passes the credential guard.

## `swarm results <id> [--blind] [--json]`

Reads the bundle, writing one first when there is none. For the owner:

```json
{ "id": "…", "task": "…\n", "bundle": { "dir": "…", "at": "…" },
  "results": [ { "n": 1, "label": "B", "tool": "claude", "model": "opus", "account": "work",
    "key": "…", "cwd": "…", "branch": "worktree-…", "answer": "…\n", "patch": "diff --git …",
    "facts": { "state": "done", "change": "patch", "files": 1, "added": 3, "removed": 1 } },
    { "n": 3, "label": null, "tool": "codex", "…": "…", "note": "did not start: …" } ] }
```

`--blind` (for a judge): `{ "id", "task", "labels": [{ "label", "facts", "claims", "patch" }] }`
— the same files, so the owner and the judge see the same change.

## `swarm evaluate <id> --mode council|arena|panel [--message TEXT] [--partial] --json`

Refused while a started member is not `done` or `gone`, naming each one, unless
`--partial`. Writes a fresh bundle, then starts one hosted session in the swarm's
folder whose prompt names labels only and points at `swarm results <id> --blind`
and the bundle folder; it asks for `/council:default`, `/arena` or
`/panel:review` and says the mode is advisory. `--message` goes into that prompt
and is never stored. Prints `{ "key", "labels", "missing"? }` (`missing`: labels
of members not done). A mode that is `unavailable` for the evaluating profile is
refused with its reason before anything is written: no bundle, no session, no
stored evaluation. The session starts on the account the modes were probed for
(`host start <account> --provider <tool>`), so it runs where its command was
found, and in the swarm's folder itself (`--no-worktree`): a fresh tree would not
hold the ignored bundle, and nothing would clean it up. A start that fails is
refused with the child's first error line on the console; the stored evaluation
holds only `"error": "start-failed"`, never that line (it may carry the prompt or
a path), and an older record's text reads as that word too.

**The judge cannot write** (4.5; measured in `docs/evidence/swarm-spikes-2026-12-16.md` (b)).
It starts with `host start … --read-only`, which implies plan mode:

- **Codex**: `--sandbox read-only --ask-for-approval never`. The sandbox refuses every
  write, from the shell and from `apply_patch`. An MCP server runs in its own process,
  outside that sandbox, so every server named by a `[mcp_servers.<name>]` table (or a
  sub-table of it) in the account's `config.toml` or the folder's `.codex/config.toml`
  is turned off with `-c mcp_servers.<name>.enabled=false` (`-c 'mcp_servers={}'`
  merges and removes nothing). Fails closed: a file that exists but cannot be read, or
  an entry that names a server in any form but a bare name (`[A-Za-z0-9_-]+`; a quoted
  name, a bare `[mcp_servers]` table, a dotted or inline `mcp_servers` key, an array
  table), refuses the start with the reason. Plugins and apps, whose tools are in
  neither file, are turned off with `--disable plugins --disable apps` (Codex feature
  switches, per invocation; measured on codex-cli 0.172.0). The start leaves a marker
  `<root>/host/read-only/<session>.json` (`{"readOnly":true,"provider":"codex"}`).
- **Claude**: plan mode alone does not stop a Bash write, so the session runs on its own
  settings file `<root>/host/read-only/<session>.json` (folder 0700, file 0600) and no
  other: Agent Nexus's hooks and clips deny rules, plus `Write`, `Edit` and
  `NotebookEdit` denied, plus a sandbox (`enabled`, `failIfUnavailable`, so a machine
  without a working sandbox refuses to start the judge instead of running it
  unsandboxed, `autoAllowBashIfSandboxed`, `allowUnsandboxedCommands: false`) whose
  `filesystem.denyWrite` names the folder and its real path. Two `--settings` flags do
  not merge, so it is one file. The command line adds `--strict-mcp-config` (no MCP
  server), `--setting-sources ""` (no account, project or local settings: none of their
  allow rules, sandbox exclusions or hooks apply; sign-in still works, and Agent
  Nexus's hooks come from the judge's own file) and `--permission-mode plan`; a
  `--settings`, `--mcp-config`, `--setting-sources`, other mode or skip flag a caller
  passes is dropped, and no browser tool is added. A restart keeps all of it. If the
  file cannot be written, the start fails; it never falls back to the shared hooks file.
  The file goes at `host end`, or at the next `host start` once the registry no longer
  knows its session (and it is older than ten minutes); that sweep looks at regular
  files only, never follows a link, and skips an entry it cannot remove, so it never
  stops a start. Codex markers go the same way.
- **Claude's temporary folder**: its sandbox may still let the judge write its own temp
  folder. The project and the members' trees are outside what it can write: a write
  outside the folder was refused (evidence § (b)).
- Any other tool is refused with `--read-only`: nothing keeps it from writing.
- **It stays a judge.** A rebuilt registry (an unreadable `sessions.json`) reads the
  files under `<root>/host/read-only/`: a judge's entry comes back `readOnly` with
  `startMode: plan`, a Codex judge included, so no later restart reopens it. A judge
  cannot be taken over or moved (`takeover`, in place or not, for Claude and Codex) or
  switched to the chat (`view <key> chat`, and `bridge <key>` even once its program
  ended); each refuses with "a judge's window stays read-only; end it and evaluate
  again" before anything is stopped, parked or moved. `host list --json` carries
  `readOnly: true` on its row.

**Not a contestant where avoidable.** Without `--provider`, the judge runs on a family
(Claude or Codex) that no started member used, when an account resolves for it and its
probe offers the mode; otherwise Claude when an account resolves, else Codex, as before.
`--provider` always wins. The evaluation stores `judgeFamily`: `competed` when a started
member ran on the judge's tool, else `outside`. `swarm list --json` carries it on each
stored evaluation and adds `everyFamilyCompeted` per swarm (`true` when the started
members cover both Claude and Codex, so no judge could come from outside);
`swarm status --json` carries `everyFamilyCompeted` and `judgeFamily` (the newest
evaluation's, `null` before one ran). The window says "The judge's family also competed",
or "Every family competed" when that is why.

## `swarm end <id> [--yes] [--keep N] [--json]`

```json
{ "ended": ["claude/work/…"], "removed": ["/repo/.worktrees/a"],
  "kept": [{ "path": "/repo/.worktrees/b", "reason": "…modified or untracked…" }],
  "plan": [], "bundleRemoved": true }
```

Without `--yes` it also prints `steps`: `{ "end": [session keys], "remove":
[tree paths], "bundle": path | null }`, the same plan as `plan` as data, so the
app can word it in its own language.

Ends the members' hosted sessions; removes each member's own tree only through
the one removal (`src/worktrees.ts` `removeTree`, ADR-012 9) and names the rest;
removes the bundle and marks the swarm ended. Without `--yes` nothing happens and
`plan` lists what would, the bundle included. `swarm remove <id>` takes the swarm
off the list with its bundle; sessions and trees stay.

`--keep N` (after `swarm take`) leaves member `N` alone: its session is not ended
and its tree is not removed, however clean; without the flag the whole swarm is
ended, as before. `N` must be the stored taken member: when it is not (it was
taken again elsewhere since the caller showed it), or no member was taken, it is
refused and nothing is ended. The app sends the member it shows as taken. The
check and the claim (the swarm marked ended) happen under one lock of
`swarms.json`, the lock `swarm take` writes under; ending sessions and removing
trees follow outside it. So a take that lands after the caller's check refuses
the end, and a take after the claim is refused (`take` takes no member of an
ended swarm): the member ended is never one taken since. The two refusals lead
with a code the app words itself: `not-taken: …` and `keep-stale: …`. The swarm is
still marked ended, so retention may trim its record; the taken member's session
and tree are the owner's from then on.

## `swarm take <id> <n> [--json]`

The owner took member `n` (1-based, the `n` of `swarm status`; it must have
started). Stores `taken: { member: n, at: <iso time> }` on the swarm and nothing
else; taking again replaces it. Nothing is learned from it and nothing routes by
it (D7). It offers ending the rest and does not do it:

```json
{ "id": "sw-…", "taken": { "member": 2, "at": "2026-12-07T10:00:00.000Z" },
  "rest": ["would end claude/work/…", "would remove its bundle /repo/agents/runtime/swarm/sw-…"],
  "steps": { "end": ["claude/work/…"], "remove": [], "bundle": "/repo/agents/runtime/swarm/sw-…" } }
```

`rest` is exactly the plan of `swarm end <id> --keep <n>` without `--yes`, from
the same code: the other members' sessions and trees, and the bundle. `steps` is
that plan as data (see `swarm end`). Run `swarm end <id> --keep <n> --yes` to do
it.

## Saved line-ups

`swarm-lineups.json` (schema 1) holds `{ name, shape: "compete", members:
[{ tool, model, effort }], mode }` per line-up, in the order saved. No prompt, no
role, no account, no folder: any other key is dropped on read and on write. The
`name` is the one free text: typed by the owner, one line, at most 40 characters,
trimmed, not starting with `-` (it could not be removed: the CLI would read it as
a flag) and holding no tab or other control character (the app's allowlist would
refuse it on remove), refused otherwise, and a credential in it refuses the write. `model` and
`effort` are checked as for `swarm start`; a stored member that fails the check
drops its line-up on read. The app's dialog keeps one thinking level per tool:
loading a line-up whose agents of one tool saved different levels says so,
naming the tool and the level used; an empty saved level sets the tool back to
its default, and a level the dialog does not offer is said on screen with the
level kept. A file that
exists but cannot be read is never written over.

| Command | Does |
|---|---|
| `swarm lineup list [--json]` | `{ "lineups": [{ "name", "shape", "members", "mode" }] }` |
| `swarm lineup save --name N --members tool[:model][@effort],… --mode council\|arena\|panel [--json]` | saves (the same name replaces) and prints the line-up |
| `swarm lineup remove <name>` | removes it; refused when there is none |

`lineup list` does not mark a model that a provider no longer offers: the CLI has
no list of a provider's models. The app compares each member's model with the
model list it already shows and marks a missing one as gone; an empty model (the
tool's own default) is never gone.
