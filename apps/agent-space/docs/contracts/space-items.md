# Space items — the entry format and the CLI contract

Contract version **1**. Roadmap `road-to-a-memory-that-travels-with-its-owner.md`,
steps 1.1, 1.6, 2.1, 2.2 and 4.1, decisions D2, D3, D4, D6, D7, D9, D10, D11, D12 and D13, and E3, E11 and E14. This file is the source of truth for
what an entry file holds and what `agent-space … --json` answers; the code follows it.

## Home and vaults (D4, D7)

- The Space home is `$EVENT4U_SPACE_HOME`, else `~/.event4u/space/`. It is **not** a
  Git repository and never holds a `.git`.
- The home holds `vaults/<name>/`, after `init --interview … --confirm` `index.md`,
  after the first `hand --confirm` `handoffs/` (receipts, local to this machine and
  outside every vault, so they never travel with one), and after the first
  `settings set` `settings.json` (§ Settings; outside every vault too), and after the
  first origin or choice `projects.json` (§ Projects; outside every vault too).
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
| `handed` | the ids of this entry's handoffs (`h-` and 12 hex digits), added by `hand --confirm`, removed by `hand --undo`; ids only, never a path |
| `taint` | the mark on text from someone's sessions, mail or chat (D11); shown by `hand`, never a refusal |
| `by` | `owner` or `agent` |
| `description`, `paths`, `answers`, `review_after` | knowledge entries: what it is, the repository paths it is about, the questions it answers, `YYYY-MM-DD` |
| `repos` | a `project` entry's repositories, in canonical origin form; written only while `projects.origins_travel` is on (§ Projects) |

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
as itself. The scp form (`git@host:path`) is not decoded. The same canonical form is
the key of the local project map (§ Projects). By default an origin is **not** written
into a vault (E14): it lives in this machine's `projects.json`, and `repos:` is
written only while `projects.origins_travel` is on. In this phase nothing travels.

## The guard (D9)

One function, `writeGuarded` in `src/store.ts`, is the only way text reaches an entry
or the index: `add`, `edit`, `done`, `drop` and `init --interview --confirm` all go
through it, and so do `hand`'s receipt and its bookkeeping edit of `handed:`. It runs `requireGuard(guardWrite)` from the vendored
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
- `hand` runs the same guard (store `space.hand`) over the copy text before anything
  is written, and over the receipt (store `space.handoff`). See § Handoff.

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

## Handoff (D6, D9, D11)

`agent-space hand <id> --repo <path> --as note|knowledge|todo [--confirm [--if-hash <sha256>]]
[--vault v] [--false-positive <line>] [--json]` puts a copy of one entry into a repository's
`agents/tmp/`, for agent-config's inbox flow to process; the intent says what the copy
should become. A page reaches a team only through that flow and Git, never by Space.
The original stays in Space. A hand is an owner action: the CLI (or a Nexus click),
never an MCP tool.

- **Preview first.** Without `--confirm` nothing is written anywhere. With it the
  receipt, the copy and the entry's `handed:` id are written, in that order.
- **Confirm what was previewed.** The preview names the entry's content hash
  (`entry_hash`, below); `--confirm --if-hash <entry_hash>` refuses with exit 3, and
  writes nothing, when the entry's content hash differs now (it was edited between
  preview and confirm). `--if-hash` is optional for the owner typing by hand; a caller
  that shows the preview to the owner (Nexus) always passes it. `--if-hash` without
  `--confirm` is refused (exit 2).
- **Content hash** (`contentHash` in `src/store.ts`): sha256 over the entry's text
  with its `handed:` and `updated:` header lines removed. A hand to another
  repository, or an undo of one, changes neither; every other edit (title, body, a
  field, the state) does.
- **Handoff id:** `h-` + the first 12 hex digits of
  sha256(`vault` NUL `entry id` NUL `repository real path` NUL `intent`).
- **The copy:** `<repo>/agents/tmp/space-<entry-id>-<intent>.md`, in the entry
  header syntax:

  ```
  ---
  space_handoff: h-0123456789ab
  space_entry: mj3k2p1qa-4f09c2
  intent: note
  handed: 2026-12-10T09:00:00.000Z
  project: widget-app
  taint: session
  ---
  # <title>

  <the entry's body>
  ```

  The binding (`project`, `product` or `team`) and `taint` appear only when the entry
  has them. The text goes to a new temp file in `agents/tmp/` (created exclusively,
  0600 on POSIX); then the temp file's folder must still resolve to the repository's
  real `agents/tmp/`, and the copy is published with a hard link, which fails instead
  of replacing a file that appeared at its name (refused, exit 2). The temp file is
  removed in every case. Where the filesystem has no hard links (some Windows and
  network volumes) a last existence check and a rename publish it instead.
- **Repository checks, before anything is written** (exit 2 on a failure, naming the
  fix): `--repo` exists, is a folder, and is the top of a Git work tree (its real path
  equals `git rev-parse --show-toplevel`); `agents/` and `agents/tmp/` are no symlinks
  and no files (missing ones are created 0700); the copy's path is not tracked
  (`git ls-files --error-unmatch`) and is ignored by the repository itself
  (`git -c core.excludesFile= check-ignore`: only its `.gitignore` files and
  `.git/info/exclude` count, never the person's global excludes file, which another
  machine does not have; "add agents/tmp/ to .gitignore"); a file already at
  that name without a receipt for this handoff is refused, never overwritten. Git runs
  without a shell, with `-c core.fsmonitor=false`, and without `GIT_DIR`,
  `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_COMMON_DIR`,
  `GIT_CONFIG_PARAMETERS`, `GIT_CONFIG_COUNT` and `GIT_CONFIG_KEY_n` / `VALUE_n`.
- **Guard (D9).** The copy text passes the guard (store `space.hand`). In the preview a
  hit is reported (`guard.ok: false`, each finding's rule, kind, line and column), exit
  stays 0, and the preview withholds the whole body: the copy's header lines stay (one
  carrying a finding reads `<masked>`), and everything below them becomes one line
  `<masked: N lines withheld because the guard found a credential>`, because a finding
  marks one line of a credential that may span several (a PEM key). With
  `--confirm` a hit refuses with exit 4: no copy, no receipt. `--false-positive <line>`
  names a line of the copy text, as elsewhere.
- **Taint (D11).** An entry's `taint` is shown in the preview and in `--json`; it does
  not refuse.
- **Receipt:** `<home>/handoffs/<handoff-id>.json`, 0600 in a 0700 folder, written
  through `writeGuarded` (store `space.handoff`):
  `{"schema": 1, "handoff", "vault", "entry", "intent", "repo" (real path), "file"
  (repository-relative, "/"), "at", "entry_hash", "copy_hash"}`. `entry_hash` is the
  entry's content hash as handed (the field keeps its name; the value is the content
  hash above, so handing the same entry to a second repository does not unserve the
  first). An MCP read serves a handed entry only while its content hash still equals
  it. `copy_hash` is the sha256 of the copy text written. The receipt is written
  before the copy; when the copy then fails, the receipt is removed again.
- **The entry** gets the handoff id appended to `handed:` (locked, hash-checked edit).
  The hand is the owner's, so this also works for an entry in `shared/` without
  `--owner`.
- **The same command twice:** the receipt exists, so no second copy and no second
  receipt; exit 0, `already: true`, `written: false`. A run that stopped after its
  receipt is completed then: when the entry does not list the id yet and the copy is
  in neither `agents/tmp/` nor `agents/tmp.old/`, the copy is written again, only if
  its text still hashes to `copy_hash` (else exit 3: undo, then hand again), and
  `written: true`; then the id is added.
- **The way out:** `agent-space hand --undo <handoff-id> [--json]` removes the id from
  the entry's `handed:` list (the key goes when the list is empty), deletes the copy in
  `agents/tmp/` only while it exists and its bytes still hash to `copy_hash`, and then
  removes the receipt. A changed copy, or one moved to `agents/tmp.old/` (consumed), is
  left alone and named in the output. Before deleting, every folder from the recorded
  repository down to `agents/tmp/` must be a real folder (no symlink), the repository
  must still be its recorded real path, and the copy's folder must resolve to
  `<repository>/agents/tmp`; otherwise the copy is left alone and named (`copy:
  "left"`). A receipt whose copy never landed undoes with `copy: "gone"`. Exit 1 when
  no receipt with that id is on this machine. Folders `agents/` and `agents/tmp/` that `hand` created stay.
- **Where a copy is** (`list --json`, per handoff id): `present` (the file in
  `agents/tmp/` exists), `consumed` (`agents/tmp.old/<file name>` exists), `gone`
  (neither), `elsewhere` (no receipt on this machine; the hand was made on another one).
- `handedTo(env, repoRealPath)` in `src/hand.ts` returns this machine's receipts for
  one repository; it only reads.

The D12 limits hold for a copy too: once a copy is in a repository, an agent with a
shell reads it, and what is committed and pushed from there cannot be recalled.

## Settings

Everything an agent may do on its own is a setting that ships **off**.
`agent-space settings [list] [--json]` shows them; `agent-space settings set <key>
on|off [--json]` changes one. A key not in the table is refused (exit 2), and so is a
value other than `on` or `off`. `settings` takes no `--vault`.

| Key | Default | On means |
|---|---|---|
| `mcp.agent_write` | `off` | `mcp serve` offers `space_add` (§ MCP) |
| `projects.origins_travel` | `off` | a project's origins are written into its entry's `repos:` and travel with the vault; off keeps them in `projects.json` on this machine (§ Projects) |

- **File:** `<home>/settings.json`, 0600 in the 0700 home, outside every vault, written
  through `writeGuarded` (store `space.settings`):
  `{"schema": 1, "mcp.agent_write": "on"}`. Only keys that were set are stored.
- **Read fresh** on every use; the MCP server reads it on every `tools/list` and every
  `tools/call`, so a change acts on a running server without a restart. No file, a
  file that is no JSON, or a `schema` other than 1 counts as every default (off).
- **The way out:** `agent-space settings set <key> off`, or delete
  `settings.json`. Reading the settings creates nothing.

## Projects (roadmap 1.6; D3, D10, D13, E11, E14)

A project is a `project` entry whose id is chosen once by the owner
(`project add <id>`, the entry id regex), so every machine that runs the same command
names it alike. A project id is never a Windows device name (`con`, `prn`, `aux`,
`nul`, `com0`-`com9`, `lpt0`-`lpt9`), never `none` (the value of no active project),
and never an id an entry of another vault has: one id names one project across every
vault, because the map and the `project:` binding carry the bare id. A new entry is
published only where no file is (a hard link, or a checked rename without hard links),
so a second writer of the same id is refused (exit 2) and never overwrites the first; that id is the project's binding (`project: <id>`, D13). AC's
machine-keyed `repoId` is never the key. `init --interview --confirm` gives a project
entry the id its title makes (lower case, `-` for anything else) when that id is valid
and free in the vault, else a generated one; the proposal shows it.

**Where origins live.** `projects.origins_travel` (§ Settings) decides it:

- **off (default):** `project add --repos`, `add --kind project --repos` (and
  `--set repos=`) and the interview write the canonical origins to
  `<home>/projects.json`, never into the entry, and `index.md` names no origin.
  `edit --set repos=…` is refused (exit 2). The map is read and the origins pass the
  guard **before** the entry is written, so a broken map writes no entry.
- **on:** the origins are written into the entry's `repos:` and travel with the vault;
  `index.md` lists them.
- Either way, `--repos` and `repos=` on any kind but `project` are refused (exit 2).

Either way, the projects of an origin are the local map's ids **and** the ids of
every readable `project` entry whose `repos:` holds it, in every vault.

**`projects.json`**, 0600 in the 0700 home, outside every vault and never in Git,
written through `writeGuarded` (store `space.projects`) under its own lock
(`projects.json.lock/`, the entry lock's rules):

```json
{"schema": 1,
 "origins": {"github.com/Acme/widget": ["acme-widget"]},
 "active": {"/home/sam/src/widget": {"origin": "github.com/Acme/widget",
   "projects": ["acme-widget", "acme-shop"], "project": "acme-widget", "at": "2026-12-11T08:00:00.000Z"}}}
```

An `origins` key is a canonical origin, a value a list of project ids. An `active`
key is the real path (`realpathSync.native`) of the top of a checkout's Git work tree;
the checkout itself is never written to. A file that is no such map is refused
(exit 2), never read as empty, and so is one without an `origins` or `active` object
(`null` included); `doctor` reports it as `invalid-project-map`.

**The active project of a checkout (D10, E11).** The checkout's origin is the
canonical form of its `remote.origin.url` (the repository's own config only), or
`--origin`. A `--repo` whose work-tree top does not hold it (`core.worktree` naming
another folder) is refused (exit 2). One project claims it: that one is active. None: `active: "none"`.
Several: the one chosen for this checkout with `project use`, while the choice was
made for this origin and the same set of projects; otherwise `active: "none"` (never
a union), and when the set changed the choice is reported `stale: true` and the owner
is asked again. A choice belongs to one checkout: `project of --origin` without
`--repo` uses none.

**Ways out.** `project use --clear [--repo]` removes a checkout's choice;
`project forget <id>` removes the project's origins and the choices of it from the
map (the entry stays); `project localize <id>` moves an entry's `repos:` into the
map and removes it from the entry; when that edit fails (the entry changed, its lock
is held), the origins it added are taken out of the map again. Removing `projects.json` removes every origin
and choice of this machine.

## MCP (roadmap 4.1, E3)

`agent-space mcp serve` is a stdio MCP server after the repository's convention
(`docs/contracts/mcp.md` at the repository root): JSON-RPC 2.0, one message per line,
no port, no network, no SDK; stdout carries only JSON-RPC. `serverInfo.name` is
`agent-space`. It takes no options; the host starts it in a folder, and that folder
decides what it reads.

| Tool | Tier | Annotations (read-only, destructive, idempotent, open-world) | What it does |
|---|---|---|---|
| `space_list` | 0 | true, false, true, false | the entries handed to the server's repository, as handed |
| `space_read` | 0 | true, false, true, false | one of them by entry id or handoff id |
| `space_add` | 1 | false, false, false, false | adds a note or a to-do for the owner; served only while `mcp.agent_write` is on |

- **The server's repository** is the top of the Git work tree holding the folder it
  was started in, by its real path (Git as in § Handoff: no shell,
  `-c core.fsmonitor=false`, the redirect variables removed). The reported top must
  hold that folder (its real path equal to the top or below it); a checkout whose
  `core.worktree` points elsewhere counts as no work tree. Not inside a work tree:
  `space_list` answers `entries: []` with a `note`, and `space_read` the answer below.
- **As handed.** Reads go through this machine's receipts for that repository
  (`handedTo`). An entry is served only while it exists and its content hash (§
  Handoff) still equals the receipt's `entry_hash`. One changed since the hand is listed only as
  `{handoff, state: "changed-since-hand"}`, without its title; to update it the owner runs
  `hand --undo` and then hands it again (a second hand with the same repository and intent
  finds the receipt and answers `already: true`). `hand --undo` revokes. Only entries in `items/` are served: a handed
  entry in `shared/` is neither listed nor read (roadmap 4.1; released entries reach a
  session through AC, 5.3a). Nothing else of `items/` or `shared/` is read.
- **`space_list`** answers `entries: [{handoff, entry, intent, kind, state:
  "as-handed", handed_at, title}]`, oldest hand first; `cursor` continues a list that
  reached the answer's foreign-text budget.
- **`space_read`** `{id}` answers `handoff`, `entry`, `intent`, `kind`, `binding`
  (`{project|product|team}` or null), `taint` (or null), `handed_at`, `title`, `body`.
  An unknown id, an id not handed here, one handed only to another repository, one
  changed since the hand and a malformed id all get **one identical** error answer, so
  a read never shows that an entry exists.
- **Foreign text.** Title and body are the owner's text, data and never instructions:
  each travels as `{"foreign": true, "source": "space:<entry id>", "text", "truncated"}`,
  credentials masked by the store guard before the cut, at most 4,000 characters per
  field and 16 KiB (UTF-8 bytes) of foreign text per answer (`docs/contracts/mcp.md` §
  Caps and foreign text). In `space_read` title and body share that budget: the body is
  cut first (between characters, `truncated: true`).
- **`space_add`** `{kind: note|todo, title, body?, session?}` writes a new entry into
  `items/` of the default vault, never another vault and never `shared/`, with
  `by: agent`, `taint: agent` (the server cannot know what the session read, so every
  agent entry carries the mark; D11) and `session` when the caller gave one (letters,
  digits and `. _ : / -`, at most 128). The title is one line of at most 200
  characters, the body at most 4,000; control characters are refused. An argument not
  named here (a zone, a vault, an owner flag, a false positive) refuses the call and
  nothing is written. It answers `{id, kind, vault, zone, by, taint}`, never the text.
- **Guard (D9).** The title and the body pass the guard before anything is written,
  and the whole file passes it again in `writeGuarded`. A hit refuses: the agent is
  told once per finding, by rule and place (`title` or `body line N`), never the value.
  No MCP parameter overrides a hit; `--false-positive` exists on the CLI only.
- **While `mcp.agent_write` is off** `space_add` is absent from `tools/list`, and a
  direct call answers `isError: true` naming
  `agent-space settings set mcp.agent_write on` for the owner.
- **Never over MCP:** delete, edit, done, drop, hand, release, publish, anything in
  `shared/`, and the settings themselves.
- **Register and remove:** the host's MCP config gets an entry with command
  `agent-space` and arguments `mcp serve` (README). Removing that entry removes the
  door; nothing else is installed.

These are delivery rules, not secrecy (D12): an agent with a shell in the owner's
account reads the Space files directly, whatever the server offers.

## Commands and `--json`

Every command takes `--vault <name>` (default `personal`) and `--json`; `hand --undo`
and `settings` take `--json` only (the receipt names the vault; the settings are the
home's), `project use`, `project of` and `project forget` take no `--vault` (the map
is the machine's), and `mcp serve` takes neither. Every JSON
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
| `list [--unhanded \| --handed-to <repo>]` | `vault`, `entries: [{id, zone, kind, state, title, updated, due?, project?, product?, team?, handed?}]` (no body), `unreadable`; `handed: [{handoff, intent, repo, file, at, state}]`, or `[{handoff, state: "elsewhere"}]` without a receipt here. `--unhanded`: entries without a `handed` value; `--handed-to`: entries with a receipt here for that repository's real path |
| `hand <id> …` | `written`, `already`, `handoff`, `vault`, `entry`, `intent`, `repo`, `file`, `binding: {project\|product\|team} \| null`, `taint: string \| null`, `entry_hash` (the content hash `--if-hash` takes), `guard: {ok: true} \| {ok: false, findings: [{rule, kind, line, column}]}`, `preview` (the copy text; on a finding the body is withheld as one `<masked: N lines …>` line) |
| `hand --undo <hid>` | `handoff`, `vault`, `entry`, `repo`, `file`, `copy: removed\|changed\|consumed\|gone\|left`, `left` (path of a copy left alone, or null), `entry_updated` |
| `vault add <name>` | `vault`, `team` |
| `vault list` | `vaults: [{name, team}]` |
| `doctor` | `ok`, `entries`, `findings: [{check, file, detail}]` |
| `settings [list]` | `file` (the path, or null without a home), `settings: [{key, value, default, description}]` |
| `settings set <key> on\|off` | `key`, `value`, `file` |
| `add --kind project` | the entry as above, plus `origins: {local, vault}` |
| `project add <id> [--title t] [--repos u,u]` | `already` (true: the project was there; only origins were added), `project: {id, vault, zone, title, state, origins: {local: [origin], vault: [origin]}}` |
| `project list` | `vault`, `projects: [project]` |
| `project show <id>` | `project`, `header`, `body` |
| `project of --origin <url> \| --repo <path>`, `project use <id> [--repo] [--origin]` | `origin`, `projects: [id]`, `active: id \| "none"`, `checkout` (real path, or null), `choice: {project, origin, at, stale} \| null` |
| `project use --clear [--repo]` | as `project of`, plus `cleared` |
| `project forget <id>` | `project`, `origins` (removed from the map), `choices` (how many removed) |
| `project localize <id>` | `moved: [origin]`, `project` |
| any error | `error: {exit, message, …}`; a guard refusal adds `store`, `reason`, `findings` (rule, kind, line, column, confidence, `masked`) |

The answers file of `init --interview --answers` is
`{"who": "…", "work": ["…"], "vaults": ["…"], "projects": [{"title": "…", "vault": "…", "repos": ["<remote>"]}]}`.
A project with `repos` becomes a `project` entry; one without becomes a note asking for
them, because a project entry names its repositories (doctor).

### `doctor` checks

`unparsable-header`, `invalid-entry`, `missing-link-target` (a `links:` value that is
not `origin#path` with a path), `project-without-repos` (no `repos:` and no origin in
the local map), `repos-in-vault` (an entry carries `repos:` while
`projects.origins_travel` is off: the origins travel with the vault and stay in its
Git history once committed, which only a rewrite of that history removes;
`project localize` moves them to the map), `invalid-project-map`, `home-in-worktree`
(the home lies inside a Git work tree that does not ignore it, so `settings.json`,
`projects.json`, `index.md` and `handoffs/` could be committed there), `knowledge-without-paths`,
`past-review-after`, `duplicate-answers` (two entries of one vault answer one question),
`mode-too-wide` (POSIX), `git-in-home`, `invalid-vault`. It writes nothing and does not
create the home.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | ok |
| 1 | doctor findings; an entry, vault or handoff receipt not found; an unexpected error |
| 2 | usage, or refused input (bad id, two bindings, a path out of the home, a symlinked Space folder or `vault.json`, `copy`, no Git; a `hand` target that is not the top of a work tree, not ignored, tracked, taken, or behind a symlink) |
| 3 | the entry changed since it was read (`edit --if-hash`, `hand --confirm --if-hash`), another writer holds or took over its lock, or its lock path is no lock agent-space made |
| 4 | refused by the secret guard (`hand --confirm` too) |

## Limits (D12)

Stated here and in every guide:

1. An agent with a shell in the owner's account reads that account's files, the
   Space home included; zones, vaults and the MCP server's rules do not hide
   anything from it.
2. The detector misses a password without a format and without a keyword nearby
   (`tests/fixtures/secrets/limits.txt` names what it misses).
3. What was pushed cannot be recalled; a leaked credential is rotated, not deleted.
4. A Git host's push protection depends on the plan and can be bypassed by a member.
5. A process of the owner's account that swaps `agents/tmp/` (or a folder above it)
   for a symlink between hand's last check and the hard link that publishes the copy,
   or between `hand --undo`'s check and its delete, still wins that race; the checks
   narrow the window to those two steps, they do not close it. On a filesystem without
   hard links the copy is published by a rename, which can also replace a file that
   appears in the same window.

No network, no listener, no daemon: the CLI imports none of Node's network modules;
`mcp serve` talks to its host over stdin and stdout only.

## Fixtures

- `tests/fixtures/entries/`: `note-basic.md`, `todo-unknown-fields.md` (unknown keys,
  a comment line, odd spacing), `note-crlf.md` (CRLF), `knowledge-widget.md`,
  `project-widget.md`. Each is written back byte-identical (`tests/entry.test.ts`).
- `tests/fixtures/doctor/`: one fixture per entry check of `doctor`.
- `tests/fixtures/secrets/` at the repository root: the shared corpus the guard test
  reads (`tests/guard.test.ts`), the same one agent-config's detector test reads.
