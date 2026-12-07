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

## What a reader may rely on

- The file changes only by whole replacement.
- An `id` names one project for its whole life.
- A path in it is a path at the time it was written; it may be gone
  (`project show` marks it `present: false`, and offers a clone of its remote).
