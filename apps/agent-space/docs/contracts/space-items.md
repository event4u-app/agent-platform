# Space items — the entry format and the CLI contract

Contract version **1**. Roadmap `road-to-a-memory-that-travels-with-its-owner.md`,
step 1.1, decisions D2, D3, D4, D7, D9 and D12. This file is the source of truth for
what an entry file holds and what `agent-space … --json` answers; the code follows it.

## Home and vaults (D4, D7)

- The Space home is `$EVENT4U_SPACE_HOME`, else `~/.event4u/space/`. It is **not** a
  Git repository and never holds a `.git`.
- The home holds `vaults/<name>/` and, after `init --interview … --confirm`, `index.md`.
  A vault name matches `^[a-z0-9][a-z0-9-]{0,39}$`.
- **A vault is one audience** and its own Git repository (`git init` on creation, no
  commit in this phase; sync is Phase 5). The init runs with `init.defaultBranch=main`,
  no template and no system or global Git config, so no branch name, hook path or
  setting of the person's Git reaches the vault. `vault.json` passes the guard (store
  `space.vault`) before the vault is created. It holds `vault.json`
  (`{"schema":1,"name":"…","team":false}`), `items/` and `shared/`.
- The default vault is `personal`, created by `init` or the first `add`. Any other
  vault exists only after `vault add <name>`; a write to a missing vault is refused.
- Who may read an entry is decided by the vault it is in, **never** by a header field.
  Moving an entry between vaults is not offered: `copy` is refused until publish
  (roadmap 7.2).
- Folders are 0700 and files 0600 on POSIX, set explicitly whatever the umask. Every
  write sets 0700 again on the folders between the home and the file it writes (the
  home, `vaults/`, the vault, the zone) when one is wider, so a home restored with
  looser modes is tightened on use; `doctor` still reports what is wider. On Windows
  the home sits under the user profile with its inherited ACL; no mode is claimed
  there.
- Every path the CLI reads or writes of its store lies inside the real path of the
  home. `vaults/`, a vault folder, a zone folder and `vault.json` are never symlinks:
  one that is (to a place out of the home or to another vault or zone inside it) is
  refused before anything is read or written through it (exit 2), and `doctor`
  reports it as `invalid-vault` without listing what lies behind it. A symlinked entry
  file is never followed. Input files the person names (`--body-file`, `--answers`)
  are read where they are.

## Zones (D2)

| Zone | Holds | Who writes |
|---|---|---|
| `items/` | the owner's notes, to-dos, filed text, entries agents make for the owner; never loaded into a session on its own | the CLI |
| `shared/` | what the owner released; every entry carries exactly one binding | only with `--owner` |

Zones are a delivery rule, not secrecy: an agent with a shell in the owner's account
reads both (F17). An entry without a binding is **private** and cannot be in `shared/`.

## Entry (D3)

One Markdown file per entry, `<vault>/<zone>/<id>.md`:

```
---
schema: 1
id: mj3k2p1qa-4f09c2
kind: todo
state: open
title: Renew the domain
created: 2026-12-09T08:00:00.000Z
updated: 2026-12-09T08:00:00.000Z
due: 2026-12-20
---
The body, free Markdown.
```

### Header syntax

- The file starts with a `---` line; the header ends at the next `---` line.
- Each header line is `key: value`, the key matching `^[A-Za-z_][A-Za-z0-9_-]*$`, each
  key at most once. Blank lines and lines starting with `#` are kept as they are.
- A value is a JSON string (`"…"`), a JSON array (`[…]`), `true` / `false`, or a plain
  scalar (the rest of the line, trimmed).
- The writer emits a string plain when it reads back the same: not empty, no leading
  or trailing space, no `: `, no ` #`, not starting with ``"[{'&*!|>%@`#-``, not
  `true` / `false` / `null` / `~`, not number-looking, no control character. Anything
  else is written with JSON quoting. Arrays are written `["a", "b"]`.
- **Byte-identical round trip.** A file read and written back unchanged is the same
  bytes. An edit replaces only the lines of the keys it changes, in place; a new key
  goes in before the closing `---`; unknown keys and their lines survive untouched.
- A file with CRLF line ends is read correctly and keeps CRLF on write-back; a new
  entry whose body has CRLF is written with CRLF throughout.

### Fields

| Field | Meaning |
|---|---|
| `schema` | `1` |
| `id` | the key; generated, lower case, sortable: `<base36 ms>-<6 hex>`; any id argument matches `^[a-z0-9][a-z0-9-]{2,63}$` |
| `kind` | `note`, `todo`, `project`, `product` or `knowledge` |
| `state` | `open`, `done` or `dropped` (`drop` never deletes the file) |
| `title` | text |
| `created`, `updated` | ISO time, UTC |
| `due` | optional, `YYYY-MM-DD` |
| `links` | list of `origin#path`, a file in a repository; never fetched |
| `handed`, `taint` | handoff receipt and the mark on text from someone's sessions, mail or chat (D11); used from Phase 2 and 4 |
| `by` | `owner` or `agent` |
| `description`, `paths`, `answers`, `review_after` | knowledge entries: what it is, the repository paths it is about, the questions it answers, `YYYY-MM-DD` |
| `repos` | a `project` entry's repositories, in canonical origin form |

`schema`, `id`, `created` and `updated` are set by the CLI only. There is no field
named `scope`, `visibility` or `private`; the CLI refuses them as input keys.

### Binding

At most one of `project: <id>`, `product: <id>`, `team: true`. Two bindings are
refused. `team: true` is accepted only in a vault whose `vault.json` says
`"team": true`; no such vault can be created before Phase 7, so it is refused. No
binding means private.

### Origins (`repos:`)

Every value is the canonical origin of a remote, with agent-config's
`canonicalOrigin` semantics (`src/origin.ts`, checked against AC's by
`tests/space-origin-parity.test.mjs`): host in lower case, a non-default port kept,
path without `.git` and slashes at either end; userinfo, tokens, query and fragment
stripped; the https, ssh, scp and `git+ssh` spellings of one repository give one value
(`github.com/Acme/widget`). A local path, a `file:` URL, a drive path and a 12-hex
string (agent-config's machine-keyed `repoId`) are refused. The path of a URL is
percent-decoded (as in agent-config); a value whose canonical form then holds a space
or a control character (`https://host/team/my%20repo.git`) is refused at input
("this origin has a space after decoding"), and so is any value whose canonical form
is not one the header validator accepts: what `add --repos` stores always reads back
as itself. The scp form (`git@host:path`) is not decoded. Whether origins travel
to a remote is open (E14); in this phase nothing travels.

## The guard (D9)

One function, `writeGuarded` in `src/store.ts`, is the only way text reaches an entry
or the index: `add`, `edit`, `done`, `drop` and `init --interview --confirm` all go
through it. It runs `requireGuard(guardWrite)` from the vendored
`@event4u/secret-guard` (store `space.items`, `space.shared` or `space.index`) over
the full file text before the first byte is written. The same check (`guardCheck` in
`src/guard.ts`) runs over `vault.json` (store `space.vault`) before a vault is created.

- A high-confidence hit refuses with exit 4. The message names the store, rule,
  category, line and column, never the value.
- A missing or throwing guard refuses (`guard-missing`, `guard-failed`).
- The only override is on the CLI: `--false-positive <line>` (repeatable) drops the
  findings on exactly those 1-based lines of the full file text. Nothing else
  overrides a hit.
- `add` checks the input and runs the guard before it creates the default vault, so a
  refused add leaves no file behind.

## Edits (D3)

Read the file → sha256 of its bytes → compute the new text → take the lock → read
again and compare the hash → write a temp file → right before the rename, check that
the lock is still this writer's and the hash still the one read → rename, or abort
with exit 3: `entry <id> changed since it was read; nothing written`.

The lock is the folder `<file>.lock/` holding one file, `owner`, with a random token
of the writer that made it. A lock untouched for 30 s is taken over: it is moved
aside under a name of the new writer's own and removed. A writer that was paused past
that finds its token gone at the last check and aborts (exit 3), and it releases a
lock only while it still holds its token, so it never removes the new holder's. A
lock path that is a symlink, not a folder, or a folder holding anything besides
`owner` is no lock agent-space made: it is refused (exit 3) and never followed or
removed. A writer waits for another one's lock at most 10 s, then exits 3. `edit --if-hash <hex>` binds the edit to a caller's own
earlier read (`show --json` gives `hash`). An entry in `shared/` is edited only with
`--owner`.

## Commands and `--json`

Every command takes `--vault <name>` (default `personal`) and `--json`. Every JSON
answer is one object with a top-level `"contract": 1`.

An option that takes a value takes the next argument, unless that starts with `--`:
then it is refused as a missing value (exit 2). A value that starts with `--` is
given as `--name=--value`. A command refuses a positional argument it does not take
(exit 2, with the usage line).

| Command | JSON answer, besides `contract` |
|---|---|
| `init` | `home`, `vault` |
| `init --interview` | `questions: [{key, question}]`, `written: false` |
| `init --interview --answers <f> [--confirm]` | `proposal: {vaults, entries, index}`, `written` |
| `add`, `show`, `edit`, `done`, `drop` | the entry: `vault`, `zone`, `id`, `hash`, `header` (all fields), `body` |
| `list` | `vault`, `entries: [{id, zone, kind, state, title, updated, due?, project?, product?, team?}]` (no body), `unreadable` |
| `vault add <name>` | `vault`, `team` |
| `vault list` | `vaults: [{name, team}]` |
| `doctor` | `ok`, `entries`, `findings: [{check, file, detail}]` |
| any error | `error: {exit, message, …}`; a guard refusal adds `store`, `reason`, `findings` (rule, kind, line, column, confidence, `masked`) |

The answers file of `init --interview --answers` is
`{"who": "…", "work": ["…"], "vaults": ["…"], "projects": [{"title": "…", "vault": "…", "repos": ["<remote>"]}]}`.
A project with `repos` becomes a `project` entry; one without becomes a note asking for
them, because a project entry names its repositories (doctor).

### `doctor` checks

`unparsable-header`, `invalid-entry`, `missing-link-target` (a `links:` value that is
not `origin#path` with a path), `project-without-repos`, `knowledge-without-paths`,
`past-review-after`, `duplicate-answers` (two entries of one vault answer one question),
`mode-too-wide` (POSIX), `git-in-home`, `invalid-vault`. It writes nothing and does not
create the home.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | doctor findings; an entry or vault not found; an unexpected error |
| 2 | usage, or refused input (bad id, two bindings, a path out of the home, a symlinked Space folder or `vault.json`, `copy`, no Git) |
| 3 | the entry changed since it was read, another writer holds or took over its lock, or its lock path is no lock agent-space made |
| 4 | refused by the secret guard |

## Limits (D12)

Stated here and in every guide:

1. An agent with a shell in the owner's account reads that account's files, the
   Space home included; zones and vaults do not hide anything from it.
2. The detector misses a password without a format and without a keyword nearby
   (`tests/fixtures/secrets/limits.txt` names what it misses).
3. What was pushed cannot be recalled; a leaked credential is rotated, not deleted.
4. A Git host's push protection depends on the plan and can be bypassed by a member.

No network, no listener, no daemon: the CLI imports none of Node's network modules.

## Fixtures

- `tests/fixtures/entries/`: `note-basic.md`, `todo-unknown-fields.md` (unknown keys,
  a comment line, odd spacing), `note-crlf.md` (CRLF), `knowledge-widget.md`,
  `project-widget.md`. Each is written back byte-identical (`tests/entry.test.ts`).
- `tests/fixtures/doctor/`: one fixture per entry check of `doctor`.
- `tests/fixtures/secrets/` at the repository root: the shared corpus the guard test
  reads (`tests/guard.test.ts`), the same one agent-config's detector test reads.
