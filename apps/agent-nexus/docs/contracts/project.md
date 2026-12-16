# Project — `projects.json`

The contract between Agent Nexus, which writes `projects.json`, and its readers:
Agent Nexus itself (the CLI, the window, the doors) and agent-config, which reads
it in place of its own sibling list when it is there. Roadmap:
`agents/roadmaps/road-to-projects-that-know-their-repositories.md` (platform
root; decisions J1–J3, J14–J16; steps 0.4, 1.1–1.5, 5.1).

Status: **draft.** The Nexus half is built (1.1–1.5). The agent-config half is
step 5.1; its maintainer's read of this file is recorded there.

## What a project is

A set of members — repositories and plain folders — with exactly one marked
**main**. The main repository decides where a new session in the project starts
(J4) and nothing else: it is never the target of a Git action because it is
main. A repository may be a member of several projects (owner, J-Q1 = 2). A
repository in no project is its own project, derived as it always was: its main
checkout, else the folder (J2). Nothing has to be set up.

## Where

`<state folder>/projects.json`. The state folder is `$AGENT_SWITCH_HOME`, else
`~/.agent-switch` (`%USERPROFILE%\.agent-switch` on Windows). Store row
`projects` in `apps/agent-nexus/store-manifest.json`. No file means no project.

## Shape (schema 1)

```json
{
  "schema": 1,
  "projects": [
    {
      "id": "p-1a2b3c4d",
      "name": "Shop",
      "revision": 3,
      "members": [
        { "kind": "repo", "path": "/Users/me/code/api", "remote": "github.com/org/api", "main": true, "startFolder": "app" },
        { "kind": "repo", "path": "/Users/me/code/web", "remote": null, "main": false },
        { "kind": "folder", "path": "/Users/me/code/notes", "remote": null, "main": false }
      ],
      "pinned": false,
      "archived": false,
      "order": 0,
      "createdAt": "2026-12-07T10:00:00.000Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `schema` | `1`. A reader that finds a higher number reads what it knows and writes nothing. |
| `id` | Opaque, stable, `p-` and 8 hex digits. Never shown as a name; never reused. |
| `name` | What the person called it. One line, 1–120 characters, stored as typed; a credential in it is refused. |
| `revision` | Raised by one on every change of the project. A writer passes the revision it read; a different stored one refuses the write (`stale-revision`). |
| `members[].kind` | `repo` — a git repository, stored by its **main checkout**; `folder` — any folder, which covers its subfolders. |
| `members[].path` | Absolute and normalized: real path (links resolved), the platform's separator, a Windows drive letter upper-case. A linked worktree and a subfolder of a repository are never stored; their main checkout is. |
| `members[].remote` | `origin` as lower-case `host/path`, with no user, password, port, scheme or `.git`; `null` for a folder or a repository without `origin`. Identity for re-linking a moved clone (J16); two clones of one remote stay two members. |
| `members[].main` | Exactly one member is `true`. A reader that finds none or several takes the first marked, else the first. |
| `members[].startFolder` | Optional, only on the main member: where a start lands, relative to it, `/`-separated. |
| `pinned`, `archived`, `order` | Presentation. An archived project takes no part in resolving a folder. |
| `createdAt` | ISO time. |
| `startDefaults` | Optional (step 2.1). What the new-session dialog preselects, written only by an explicit `project set-default` — never from the last pick. See below. |
| `environment` | Optional (environment-repository 4.1). The environment repository the project was imported from: an absolute, normalized folder holding `agent-environment.yml` with a project section. The person's link only; the member list it shares lives in that file. See below. |

### `startDefaults`

```json
"startDefaults": {
  "repo": "/Users/me/code/web",
  "tool": "codex",
  "where": "hosted",
  "tools": {
    "claude": { "model": "opus", "effort": "high", "advisor": "opus", "account": "work", "tree": true },
    "codex": { "model": "gpt-5", "tree": false }
  }
}
```

| Field | Meaning |
|---|---|
| `repo` | A member's `path`: the repository the dialog preselects. `run` and `host start` still land in the main member unless `--repo` names another (J4). Removing that member drops it; re-linking moves it. |
| `tool` | `claude`, `codex` or `antigravity`: the tool the dialog preselects. |
| `where` | `terminal` or `hosted`. |
| `tools.<tool>` | That tool's remembered choice: `model`, `effort` (the thinking level), `advisor` (the advisor model, a name; only a tool whose capability record has `advisor`, today Claude, takes one, and `set-default` refuses it for another; absent: no advisor, the start is as before), `account` (an account name), `tree` (`true`: a worktree of its own; `false`: in the folder; absent: the repository's worktree-default). |

Every field is optional. Only names and switches are stored: no prompt text, no
credential (each value passes the secret guard and a narrow character rule). A
key this build does not know, at any depth, is kept as it was. An older binary
keeps the whole object as an unknown key.

Written by `agent-nexus project set-default <project> --revision N [--repo R]
[--tool T [--model M] [--effort E] [--advisor A] [--account A] [--tree on|off]] [--where
terminal|hosted] [--clear] --json`. A choice (`--model`, `--effort`, `--advisor`,
`--account`, `--tree`) needs `--tool` and is merged into that tool's entry;
naming `--tool` also makes it the default tool. `--clear` alone removes
`startDefaults`; `--clear --tool T` removes that tool's entry (the default tool
then falls back to one still set). Errors: `stale-revision`, `no-member`
(`--repo` is not a member), `bad-value` (an unknown tool, `where` or `tree`, a
value outside its rule, a choice without `--tool`, nothing to set). The answer is
`{ ok: true, project }`, as `project show --json` gives `project`, which carries
`startDefaults` when set.

No account, credential, setting of another store, session or path outside the
members is stored. The three per-repository settings (`mappings.json` account
rules, `worktree-default.json`, the start choice) stay in their own stores (J1,
"not taken").

## Writing (Agent Nexus only)

- One writer: `apps/agent-nexus/src/projects.ts`, through the CLI
  (`agent-nexus project …`). agent-config never writes it.
- Under the file's lock (`projects.json.lock/`), the file is read again, the
  change is made, and the result is written to `projects.json.<pid>.tmp`,
  synced and renamed over the file. A crash leaves the old file or the new one,
  never a mix; a leftover `*.tmp` is not a store and is removed by the next
  write.
- A file that cannot be read (not JSON, no `projects` list) is never taken for
  "no projects": every write is refused until it is repaired or removed.
- Keys, members and projects a writer does not know are kept as they were. A
  project carrying a `kind` is one of a later kind and is kept, not shown.

## Resolving a folder (J3, J14)

`apps/agent-nexus/src/project-resolve.ts` is the one answer for every door:

- Take the folder's repository main checkout (git's common dir; the same value
  `sessions --json` names `git.repoRoot`), else the folder.
- A `repo` member matches when its `path` equals that main checkout; a `folder`
  member when the folder is inside it. Archived projects are skipped.
- One match: that project. None: derived (the main checkout or folder is its
  own project). Several: **ambiguous** — an explicit start asks which
  (`ambiguous-project`); a session typed in a terminal stays unassigned.
- A start in a project lands in the main member, or its `startFolder`. A main
  member that is gone is `missing-main` and blocks; a start folder that is gone
  is `root-unavailable`. Neither falls through to another folder.

## Reach (J5, J6, step 2.3)

A start reaches its start checkout. `run` and `host start` take `--reach <member>`
(repeatable) for further members of the start's project: a member's folder name,
its path, or `main` (`reachMembers` in `src/project-resolve.ts`). Reached means
readable and writable; nothing is offered read-only.

- **Per provider**, from the capability record's `addDir`
  (`src/protocol/provider-capabilities.ts`), never from a provider's name: Claude
  and Antigravity get `--add-dir <folder>` once per reached folder beyond the one
  they run in (`reachArgs` in `src/reach-args.ts`); probe 0.2 found the session id
  and hooks kept. Codex's `addDir` is false: its hook half was not observed, so it
  reaches its start checkout only.
- **Errors**, each printed `error: <code>: <sentence>`, and nothing starts:
  `reach-no-project` (the start is in no project), `reach-unknown-member` (the name
  is no member), `reach-not-supported` (the tool's `addDir` is false). A member that
  is gone is `root-unavailable`. Naming the start checkout itself adds nothing.
- **Recorded once** on the launch (`launch_reach`) or the host registry: the start
  checkout first, then each reached checkout once; with a tree, each reached
  repository's tree (J8). `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` is never set.
- **Continuations pass it again for Claude**, which drops added folders on resume:
  `run -c`/`-r`, `run … -- --resume`, `resume`, `run -p -r`, a takeover, a hosted
  respawn (model change, in-place handoff, back from the chat), a terminal resume
  that lands hosted, `host adopt`, and every agent a chat starts (a clear's successor
  too). The folders come from the session's own record only — its launch record, or
  its host registry entry — never from a carried lineage, and a folder that is gone
  by then is left out.

## agent-config reads it (J15, step 5.1)

agent-config keeps working without Agent Nexus, and Agent Nexus without
agent-config (AC7).

- **When `projects.json` is there and readable:** the siblings of a repository
  are the other members (`repo` and `folder`) of every non-archived project its
  main checkout belongs to. They enter agent-config's existing flow as
  candidates — the same one-time include/decline per sibling, stored in its own
  `linked_projects[]` — never as an automatic grant. A suggested
  `detected_via` value: `nexus_project`.
- **When it is absent, unreadable or of a higher schema:** agent-config falls
  back to `linked_projects` from IDE files, unchanged.
- **Fields agent-config needs:** `projects[].archived`, `projects[].members[].path`
  and `.kind`; `name` and `id` only to say where a sibling came from. It needs
  no `remote`, `revision` or `startFolder`.
- **The current checkout may be a linked worktree.** agent-config's reader
  resolves it to its main checkout (`git rev-parse --git-common-dir`; the main
  checkout owns `<root>/.git`) before matching, as Nexus does.
- **A worktree as a sibling.** agent-config's `linked_projects` checks a
  candidate with `existsSync(<candidate>/.git)`, which a linked worktree's
  `.git` **file** passes as well as a main checkout's folder (probed 2026-12-07
  against `AC:src/scripts/_lib/linked_projects.ts`, a VS Code workspace naming a
  main checkout and its worktree: both returned). Its comment and guide say
  "a `.git/` directory"; they should say "a `.git` entry (a folder, or the file
  a linked worktree has)". That wording change is agent-config's, in 5.1.

## Drift between IDE files and a project

When a member's IDE files (`.idea/modules.xml`, `.idea/vcs.xml`,
`*.code-workspace`) link sibling repositories that are not members, Agent Nexus
shows it once as a Needs you › System item (subject `project-drift:<id>`,
version a hash of that set). **Later** hides it until the set changes; **Import**
runs `project import-ide <id> --expect <version>`, which refuses when the set
changed since it was shown. Nothing is registered or granted from IDE files
unasked.

## An environment repository as a project (environment-repository 4.1)

An environment repository (`<project>-environment`, Agent Environment's
`agent-environment.yml` with a project section) is imported, never parsed here:
`project import-environment [<dir>] [--project P] [--name N] [--expect V]` asks
`agent-environment project --dir <dir> --json` for its members and takes the
checked-out (`present`) ones as members — into `--project`, else the project
already linked to it, else a new project named after the file, its `main`
member main. The others are named (`project setup` clones them).
`environment` records the link; the project's name, pins, order and start
defaults stay personal here. Importing again adds only what is new.

When a stored project's main member lies below such a repository and the
project has no link, Agent Nexus shows it once as a Needs you › System item
(subject `project-environment:<id>`, version the first 16 hex characters of
the SHA-256 of the file's bytes — the version `project init --update` shows).
**Later** hides it until the file changes; **Import** runs
`project import-environment --project <id> --expect <version>`, which refuses
when the file changed since it was shown.

The shared part is edited where it lives: `project share-environment <project>`
hands the project's repository members below the repository that the file does
not list to `agent-environment project init --update`, which shows the change;
`--write --expect <version>` writes it there, appended as text, the rest of the
file as the person wrote it. The change is left uncommitted in the environment
repository (`git checkout -- agent-environment.yml` drops it).

The way out: `project remove` drops the project and its link, no folder and no
file is touched. Errors with `--json`: `environment-absent` (agent-environment
is not installed; the install line), `environment-refused` (its refusal passed
on), `environment-pin-mismatch` (the product refused because the repository is
not the folder it pinned: moved, replaced, or a folder above it swapped for a
link, environment-repository 5.5a; the message carries the product's
`agent-environment project pin --dir …` and `… project unpin --dir …`, both a
person's act there, and the window shows it as its own toast),
`no-environment` (no repository above the main member, or no link to share
through), `no-member`, `changed`.

## Setting up an environment repository (environment-repository 2.1b)

`project setup [<dir> | --project P] [--with M,… | --undo] [--json]` runs
Agent Environment's `setup` through the bridge: one
`agent-environment setup --json --dir=<dir> [--with=<m>]… [--undo]` call, run
in `<dir>` (with `--project`: the repository the project was imported from,
else the one above its main member). The product clones the members the file
names that are missing, fetches the clean present ones, skips the rest with a
reason, and records what it cloned; `--with` adds optional members by name
(`--undo` takes none: it is refused with `bad-value` before any call).
Nexus clones nothing, parses nothing of the file and keeps nothing. The call
waits up to 30 minutes (a clone has no read's 10 s timeout); stdin is never
handed to it. Without `--json` a line on stderr says what the wait is for.

`--json` prints the product's answer as it gave it (its contract's `setup` and
`setup --undo` shapes). Exit 1 when a member failed, with every member's
outcome. The way out: `project setup <dir> --undo` removes only what setup
cloned and names what it kept and why. Errors: `environment-absent`,
`bad-value` (a folder and `--project` together, or `--undo` with `--with`),
`environment-refused` (the product's refusal or no answer, including no
environment repository above `<dir>`), `environment-pin-mismatch` (the
repository is not the folder the product pinned; with its way back, as
above), `no-environment` (`--project` lies in none). The product's first
`setup` in a repository pins its folder (its contract § The root's identity).

Who may: whoever runs the CLI; the caller's environment travels with the call
and the product applies its own rule (`setup` is open to every caller there). No `remote rpc` method, MCP
tool or window action runs it.

## The project's Git (J10, step 3.4)

`agent-nexus project git <project> [--fetch <member>] [--json]` — a read view of
every member, read **on call** (no cache, no watcher). `<project>` is the id or
the name. The only action is `--fetch <member>`: `git fetch` in that one member
(`<member>` is its path, its folder name, or `main`), before the read. No pull,
no fast-forward, no write to any working tree. The fetch runs in the member's own
git directory held as git's working directory, reached from the member folder by
plain names, so a member or git directory swapped for a link is refused and gets
nothing; submodules are not fetched (environment-repository 5.5c). A git directory holding a
link (among its entries, or below `objects`, `refs` or `logs`; a linked tree's own entry and its
repository's git directory both), or a `commondir` file that does not name the member's own
repository, is refused before git starts: git opens those by name and would write behind the link
or in the other repository (5.5d).

```json
{
  "ok": true,
  "schema": 1,
  "project": { "id": "p-1a2b3c4d", "name": "Shop", "revision": 3 },
  "readAt": "2026-12-07T10:00:00.000Z",
  "members": [
    {
      "path": "/Users/me/code/api",
      "name": "api",
      "kind": "repo",
      "main": true,
      "state": "ok",
      "branch": "main",
      "headSha": "0f3c…",
      "upstream": "origin/main",
      "ahead": 0,
      "behind": 2,
      "dirty": true,
      "changed": 3,
      "lastCommit": { "sha": "0f3c…", "subject": "Fix the login", "at": "2026-12-06T18:02:11+01:00" }
    },
    {
      "path": "/Users/me/code/web",
      "name": "web",
      "kind": "repo",
      "main": false,
      "state": "unknown",
      "reason": "missing",
      "branch": null, "headSha": null, "upstream": null,
      "ahead": null, "behind": null, "dirty": null, "changed": null,
      "lastCommit": null
    }
  ],
  "fetched": { "member": "/Users/me/code/api", "ok": true }
}
```

| Field | Meaning |
|---|---|
| `members[]` | One row per member, in the stored order (the main member is wherever it is stored; a view sorts main first). |
| `name` | The folder's base name, for a label. |
| `state` | `ok` — git answered; `unknown` — it did not (see `reason`); `no-git` — a `folder` member that is not in any repository (nothing to show, not an error). |
| `reason` | Only on `unknown`: `missing` (the folder is gone), `not-a-repository` (a `repo` member whose folder holds no repository any more), `git-failed` (git exited non-zero or timed out). |
| `branch` | `null` on a detached HEAD (then `headSha` names the commit) and when not `ok`. |
| `upstream`, `ahead`, `behind` | `null` when the branch tracks nothing; `ahead`/`behind` count against the upstream **as last fetched** — they are not live remote facts until a fetch. |
| `dirty`, `changed` | Staged, unstaged and untracked paths. `null` whenever `state` is not `ok`: **unknown is never shown as clean** (`dirty: false` only comes from git saying so). |
| `lastCommit` | `HEAD`'s commit: `sha`, `subject` (first line), `at` (committer date, ISO 8601). `null` on an empty repository or when not `ok`. |
| `fetched` | Present only with `--fetch`: `{ member, ok, error? }`. A failed fetch still returns the read (exit 0 with `ok: true` overall); `error` is git's last line, credentials stripped. |

Errors are typed like every `project` command:
`{ "ok": false, "error": "<code>", "message": "…" }` with exit 1 — `not-found`
(no such project), `no-member` (`--fetch` names no member of it). Paths in the
answer are only the members' own; nothing outside them is read or named. Open
PRs, trees and the sessions working in a member are not in this answer: a view
takes them from `pr`, `worktrees --json` and `sessions --json` and matches by
`path`.

## What a reader may rely on

- The file changes only by whole replacement.
- An `id` names one project for its whole life.
- A path in it is a path at the time it was written; it may be gone
  (`project show` marks it `present: false`, and offers a clone of its remote).
