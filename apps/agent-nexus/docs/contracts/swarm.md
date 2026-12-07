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
  and `endedAt` after `swarm end --yes`;
- per member: `tool`, `model`, `effort`, `account`, `state`
  (`planned`/`started`/`failed`), `key`, `cwd`, `startedAt`, `thread` (Codex),
  `startSha` (the commit its folder was on when it started), `error`;
- per evaluation: `mode`, `at`, `key` or `error`, and `missing` (1-based members
  not done when a `--partial` comparison started).

The task is read back from a member's transcript (its first user message whose
sha matches). A schema-1 file, which held the prompt and the notes, is rewritten
without them by the next `swarm` command. A file that exists but cannot be read
is never written over: the write fails and names the file. Finished swarms
beyond the last 50 are dropped oldest first; running ones (a member started, no
`endedAt`) are kept, at most 200 swarms in all.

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
      "why": "timeline: its turn is running", "change": "patch", "label": "B" }
  ],
  "gate": { "ready": false, "waiting": [{ "n": 1, "state": "working" }] },
  "modes": { "council": "advisory", "arena": "advisory", "panel": "advisory" },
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
`modes`: whether Agent Nexus checks a comparison ran as described — every mode is
`advisory` until Phase 4 of the swarm roadmap. `swarm list --json` carries the
same `modes` next to `hostable` and the stored swarms.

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
of members not done).

## `swarm end <id> [--yes] [--json]`

```json
{ "ended": ["claude/work/…"], "removed": ["/repo/.worktrees/a"],
  "kept": [{ "path": "/repo/.worktrees/b", "reason": "…modified or untracked…" }],
  "plan": [], "bundleRemoved": true }
```

Ends the members' hosted sessions; removes each member's own tree only through
the one removal (`src/worktrees.ts` `removeTree`, ADR-012 9) and names the rest;
removes the bundle and marks the swarm ended. Without `--yes` nothing happens and
`plan` lists what would, the bundle included. `swarm remove <id>` takes the swarm
off the list with its bundle; sessions and trees stay.
