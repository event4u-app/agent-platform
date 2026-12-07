# Files — the project tree's file service

## Changed since first draft (security review, 2026-12-07)

For the GUI: these change shapes or behaviour the first draft described.

- **Move and duplicate results** carry `relinked?: string[]` (relative links in the item
  whose target changes with the move; say so in the confirmation) and `hardLinks?: number`
  (files with several hard links that a copy across roots or volumes makes separate).
  A move that would leave a relative link pointing out of its root is refused (`outside`).
- **New refusal `secret`**: renaming or duplicating a credentials file (`.env`, keys, …) to
  a name that is not a credentials name. A plain duplicate of `.env` is now `.env.copy`
  (it was `.env copy`, which read and search would have shown).
- **New refusals when a folder holds another checkout below it** (`other-checkout`) for
  move, duplicate, rename and delete; the message names the nested `.git`.
- **`files recover`** returns `ok: false` and exits 2 when a conflict stayed or an entry
  was left for later; an entry of a checkout where a session works is left
  (`deferred: [sessions]`) unless `--anyway`. Every write and undo now runs the
  running-turn check (R5) *before* recovering, and recovers only entries of checkouts
  that are not busy.
- **`read`** withholds a file with more than one hard link when its content holds a
  credential (`secret: true`). A whole file that is not valid UTF-8 is `base64`, also
  when only its last byte is wrong.
- **`list --git` / `search`** run git with `--no-optional-locks` and without inherited
  `GIT_*` variables (browsing never writes the index).
- **`search`**: a regular expression stops at the deadline (it runs under a vm timeout);
  `skipped.large` also counts a file that grew past 2 MiB while being read.
- **Windows paths**: a segment with a trailing dot or space, a `:` or an 8.3 short name
  (`GIT~1`) is `bad-path`.

The contract between the file service (`src/files/`, CLI `src/commands/files.ts`)
and its callers — first the GUI's tree panel. Roadmap:
`agents/roadmaps/road-to-a-project-tree-that-keeps-its-references.md` (steps 1.1,
1.4, 2.1–2.3; decisions R1, R3–R7). No model is called anywhere in it.

## Transport and roots

- **Transport: the CLI** (`agent-nexus files …`), chosen in 0.3 (R3; numbers and
  reasons in `agents/evidence/tree-phase0.md`, local). The GUI calls it through the
  CLI allowlist (below).
- **Roots are passed in.** Every call names its root(s) with `--root DIR`, an
  absolute path to a checkout or plain folder. The service discovers no project:
  the caller (the tree) knows its roots — a project's members once projects exist
  (R1, `PL: road-to-projects-that-know-their-repositories`), else one repository
  or folder. A root is opened with `realpathSync.native`; every `path` in a reply
  is relative to that real root and written with `/`, never a bare absolute path.
- **Paths below a root** are relative, `/`-separated. `""` is the root itself
  (listing and searching only).

## Abuse cases (each has a negative test)

| # | Case | Expected | Test |
|---|---|---|---|
| A1 | a link inside the checkout pointing outside it (file or folder, also a link in a parent segment) | refused for reads, as source and as target (`outside`); listed with `link.inside: false`, never followed by list or search | `tests/files-abuse.test.ts` A1; `files-edges` sibling repository |
| A2 | `..` segments, an absolute path, a drive letter, a UNC path, a NUL byte, an empty or `.` segment | refused (`bad-path`) | A2 |
| A3 | `.git` (any case) as a segment, as source or target, for reads too; a root inside `.git` | refused (`git-dir`); never listed | A3 |
| A4 | another tree's folder: a folder below the root that holds its own `.git` (linked worktree, submodule, nested repository) | refused as source, target and for reads into it (`other-checkout`); listed with `checkout: true`; search skips it | A4 |
| A5 | the checkout root itself as source or target | refused (`root`) | A5 |
| A6 | a target that exists, also by case on a case-folding volume | refused, never overwritten (`exists`) | A6 |
| A7 | a new name with control characters, `"`, `< > : \| ? *`, `/` or `\`, a trailing dot or space, `.`/`..`, a Windows-reserved name (CON, PRN, AUX, NUL, COM0–9, LPT0–9, also with an extension and with ¹²³), `.git`, over 255 bytes | refused on every platform (`bad-name`) | A7 |
| A8 | TOCTOU: the target appears between the check and the write | the name is reserved atomically first (exclusive create for a file, `mkdir` for a folder, renamed over only while still the empty placeholder; a folder that fills is refused by the kernel) → `exists`, nothing overwritten | A8 |
| A9 | a parent folder swapped for a link mid-operation | after each write the result is re-resolved; outside the root it is moved back and the operation fails (`outside`); undo re-checks the way back the same way | A9 |
| A10 | secret files (`.env*` except `.example/.sample/.template/.dist`, `*.pem/.key/.p12/.pfx/.jks/.keystore/.kdbx/.ppk/.gpg`, SSH private keys, `.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `.htpasswd`, `auth.json`) | `read` returns no content (`secret: true`); `search` neither scans nor returns them (counted in `skipped.secret`); a hit line that holds a credential is masked | A10; `files-read` masking |
| R1–R23 | the findings of the independent security review (ownership proven by identity, re-checks before every destructive step, nested checkouts, search and read through links, case-exact containment, trash records, git locks, Windows names, secrets by hard link and rename, journal lock, recovery under R5, budgets, relative links, case-only undo, catastrophic regex, normalisation, `..name`, invalid UTF-8) | as listed in "Changed since first draft" | `tests/files-review.test.ts`, one test per finding |

### How ownership and swaps are handled

- What a step makes it first builds under a unique temporary name beside the target
  (`.<name>.nexus-<entry>-<step>.tmp`), records the temporary's identity (dev + inode) in
  the journal, then moves it into place without replacing anything (a hard link for a
  file on macOS and Linux; on Windows an exclusive placeholder renamed over, because a hard
  link there succeeds on a file another program holds without delete sharing and the old
  name then cannot be removed — the rename needs delete access first and fails cleanly as
  `locked`; for a folder an exclusive `mkdir` placeholder whose identity is recorded, renamed
  over only while still empty). Reversal removes only an entry with such a proof; an
  entry this operation cannot prove it made is left, never inferred from a matching hash.
- Every step re-checks, immediately before writing, that the source is the planned entry
  (identity) and that the folders on both sides resolve to themselves and are the
  planned folders (identity) — a parent swapped for a link, anywhere above, is refused.
  After the write the result is re-resolved. A moved source is hashed again before it is
  removed: an edit made during the move is kept and the move undone.
- Containment compares real paths exactly (realpathSync.native canonicalises case on
  macOS and Windows), so a case-sensitive volume's `Repo` is not `repo`.

### Residual risk, stated

Node has no `openat`, `renameat2(RENAME_NOREPLACE)` or `unlinkat` relative to a held
directory handle. Every destructive step re-checks identities immediately before it acts,
so the remaining window is the few microseconds between that check and the system call
(a recursive remove walks for longer). A process that wins that race could redirect one
write through a freshly swapped link; the result is re-resolved afterwards and moved back,
but a remove cannot be moved back. On Windows, and on a volume without hard links (FAT, some network
shares), a file move uses a placeholder renamed over (`MoveFileEx` replaces it), so a
writer that fills the placeholder in the instant between its re-check and the rename is
overwritten; and the placeholder of a folder move is
unproven for the instant between its `mkdir` and its journal record; a crash exactly
there leaves an empty folder that recovery does not remove. The journal lock's takeover
of a dead owner renames the stale lock aside and re-reads it; two contenders racing a
live owner's very first write of its pid file can still both proceed.

## Commands

Every command takes `--json`. Success prints one JSON object on stdout, exit 0.
A refusal prints `{"ok": false, "error": <code>, "message": <text>, …detail}` on
stdout with `--json` (without it: `error: <text>` on stderr), exit **2**. A usage
error (unknown option, missing value) exits **1** with the usage on stderr.

### Read half (1.1, 1.4)

`files list --root DIR [--path P] [--limit N] [--git] [--json]`

```ts
{ schema: 1, root: string, path: string,
  entries: Entry[],          // folders first, then natural order ("file2" < "file10"), case-insensitive
  total: number,             // entries in the folder
  truncated: number,         // left out by --limit (default 2000, max 50000)
  git: boolean }             // marks were read (a repository, and git answered)
Entry = { name, path, kind: "file"|"dir"|"link"|"other", size, mtimeMs, hidden,
  link?: { inside: boolean, target: string|null /* relative, when inside */, to: "file"|"dir"|"missing"|"other" },
  checkout?: true, secret?: true,
  // with --git: one scoped `git status --ignored=matching`
  git?: "modified"|"added"|"deleted"|"renamed"|"untracked"|"conflict", changes?: true /* a folder with changes below */, ignored?: true }
```

`.git` is never an entry. Listing a link that points to a folder inside the root lists that folder.

`files stat --root DIR --path P [--json]` → `{ schema: 1, root, ...Entry, text?: boolean }`.

`files read --root DIR --path P [--max-bytes N] [--json]` (default 1 MiB, max 16 MiB)

```ts
{ schema: 1, root, path, size, mtimeMs,
  encoding: "utf8" | "base64" | null,  // utf8: no NUL and valid UTF-8 in what was read
  content: string | null,              // null for a secret file
  truncated: boolean, binary: boolean, secret: boolean }
```

HTML, SVG and scripts come back as text; the viewer shows them as text and runs nothing.

`files search --root DIR [--root DIR…] --query Q [--mode name|text|regex] [--path P] [--include-ignored] [--case] [--limit N] [--deadline-ms N] [--json]`

```ts
{ schema: 1, mode, query,
  hits: { root, path, line?, column?, preview? }[], // name hits have no line; preview ≤ 400 chars, masked when it holds a credential
  truncated: number,     // matches not returned (limit default 500, max 5000; 20 per file); a lower bound when complete is false
  complete: boolean, timedOut: boolean, scannedFiles: number,
  skipped: { secret, binary, large /* > 2 MiB */, dirs /* ignored/vendor/build folders and other checkouts */ } }
```

`name` matches every space-separated word in the path below the root (case-insensitive).
`text` is a literal; `regex` a JavaScript regular expression (`bad-regex` when it is not one); `--case` makes both case-sensitive.
Without `--include-ignored`: inside a repository `git ls-files --cached --others --exclude-standard` decides, and these folder names are skipped everywhere: `node_modules vendor dist dist-test build out target coverage .next .nuxt .turbo .cache .parcel-cache .svelte-kit .venv venv __pycache__ .gradle .idea .worktrees`.
Cancelling: the deadline (default 10 s) stops it and keeps what was found; the GUI may also kill the process at any time — a read writes nothing.

### Write half (2.2)

| Command | Does |
|---|---|
| `files new-file --root DIR --path P` | an empty file; the parent must exist |
| `files new-folder --root DIR --path P` | one folder |
| `files duplicate --root DIR --path P [--to P2]` | a copy beside it (`name copy.ext`, `name copy 2.ext`, …; a credentials file `name.copy`) or at `P2` |
| `files rename --root DIR --path P --name NAME` | in the same folder; case-only goes through a unique temporary name |
| `files move --root DIR --path P [--path P…] [--to-root DIR2] --to FOLDER` | into `FOLDER` (of `DIR2` when given), keeping names. Same root and volume: a rename. Another root or volume: copy, verify identities, then remove the source (`crossVolume: true`; Git history stays behind) |
| `files delete --root DIR --path P [--path P…]` | to the system trash; refused (`trash-unavailable`) when there is none for that volume — never a permanent delete |

All take `[--anyway] [--json]`. Success:

```ts
{ ok: true, op: "new-file"|"new-folder"|"duplicate"|"rename"|"move"|"delete", entry: string /* journal id */,
  items: { root, path, toRoot?, to?, crossVolume? }[],
  recovered: RecoverResult[] }   // entries a killed process left, brought back first
```

Rules for every write: never over an existing name (A6, A8); Git's index is never
touched (no `git mv`, no `git add`); staging a move stays a separate act in Changes
(R6). Moving a folder into itself is `bad-path`.

**Running turns (R5).** Before any write or undo, the service asks which live
sessions work in the touched checkout(s) — the list a start names
(`src/commands/diff.ts` `sharedCheckout` over `sessionsWithGit`). When there is one,
the write is refused:

```json
{ "ok": false, "error": "busy", "message": "claude/work/abc is working in this checkout; wait for the turn to end, or pass --anyway", "sessions": ["claude/work/abc"] }
```

The GUI shows the session(s) named and offers to wait or to go ahead; going ahead
repeats the same call with `--anyway`. The CLI has no `--wait`: waiting is the
caller's (it already watches sessions). A plain folder outside git has no sessions
to name.

### Open in, Reveal, Terminal here (1.3, 1.5)

`files open --root DIR [--path P] --with vscode|cursor|phpstorm|idea|finder|terminal [--dry-run] [--json]`
→ `{ ok: true, target, path }` (with `--dry-run` also `program`, `args`, and nothing starts).

The path is checked as a read is (A1–A5: a link out, `.git`, another checkout are
refused; the root itself is allowed). The launcher is the one `open <session>` uses
(`src/open-in.ts` `plan`): an editor opens the folder (a file: its folder and the
file), `finder` reveals a file or opens a folder, `terminal` opens the terminal from
Settings › Open in at the folder (a file: its folder). A target that is not installed
is refused (`not-installed`, exit 2). It writes nothing and records nothing in the journal.

### Undo and the journal (2.1, 2.3)

`files undo [--entry ID] [--anyway] [--json]` — the newest applied entry, or `ID`.

```ts
{ ok: boolean /* false when anything stayed a conflict */, entry, op,
  state: "undone" | "conflict",
  restored: { root, path }[],            // items put back by this call
  conflicts: { item, root, path, reason, changed?: string[] /* files below a folder that changed */ }[],
  recovered: RecoverResult[] }
```

Exit 2 when `ok` is false. Each item is checked first by content identity (sha256
of bytes; a folder by its entries; links by their text): an item that changed since
(`"it changed since"`), was moved away (`"it is no longer where it was left"`), or
whose old place is taken (`"something is at its old place again"`) is a conflict and
stays exactly as it is; the others are restored (AC3). Undo of a conflict entry can
be repeated once the person resolved it; restored items are not touched again.
Nothing is overwritten, the index is untouched.

`files recover [--anyway] [--json]` → `{ ok: boolean, recovered: { entry, state: "rolled-back"|"undone"|"conflict"|"applying"|"undoing", conflicts, deferred?: string[] }[] }`;
`ok` is false (exit 2) when a conflict stayed or an entry was left for later because a
session works in its checkout (`deferred` names them; `--anyway` recovers it now). Every
write and undo recovers first anyway, after its own running-turn check.

`files journal [--json]` → `{ schema: 1, entries: { id, op, state, createdAt, items: { root, path, toRoot?, to? }[], conflicts }[] }`
newest first; states `prepared | applying | applied | undoing | undone | rolled-back | conflict`.
`files journal drop ID` → `{ ok: true, dropped }` (refused for an unfinished entry: `busy`);
`files journal clear` → `{ ok: true, cleared: n }` (ended entries only).

The journal (store row `file-journal`): `<state root>/file-journal/<id>/entry.json`
plus pre-images under `pre/`. An entry with its pre-images is saved before the first
write; each step's progress is saved before and after its write. Recovery reads each
step's state from disk: as before, as left, half-done in a way only this service
makes (its placeholder, a partial copy, a partly removed source whose copy is
intact — cleaned), or changed by someone else (a conflict, left as it is). A killed
process at any write point leaves the files as they were, the operation finished,
or an explicit conflict (tests: `files-ops` "2.1 kill points: …", `files-cli` real
SIGKILL). Retention: ended entries older than 30 days or past the newest 100 are
pruned on each new entry. Writers are serialised by `file-journal/.lock/`; a dead
holder's lock is taken over.

Undo of a delete takes the item back out of the trash (macOS `~/.Trash`, Linux
`$XDG_DATA_HOME/Trash` and its `.trashinfo`). Windows' Recycle Bin does not say where
an item went, so there the journal keeps a pre-image (refused above 512 MB:
`too-large`). An emptied trash makes that undo a conflict.

`writeFiles` (`src/files/ops.ts`) replaces file content through the same journal,
bound to the identity the content was shown with (`stale` when it changed). No CLI
command calls it yet; it is the base Phase 4's reference edits apply through.

## Error codes

| Code | Meaning |
|---|---|
| `bad-root` | `--root` is not an absolute path of an existing folder |
| `bad-path` | not a plain relative path (A2); nothing to move; a folder into itself; empty query |
| `bad-name` | not a name a new file or folder may get (A7) |
| `outside` | through a link out of the root (A1), or it landed outside (A9) |
| `git-dir` | `.git` (A3) |
| `other-checkout` | another checkout's folder (A4) |
| `root` | the root itself as source or target (A5) |
| `exists` | the target exists or appeared (A6, A8) |
| `missing` | nothing at the path, or a parent folder is missing |
| `not-dir` | a folder was expected (or a file, for `read`) |
| `busy` | a live session works in that checkout (`sessions` lists them), another file operation holds the lock, or a journal entry is unfinished |
| `secret` | a credentials file would get a name that is not a credentials name (rename, duplicate `--to`) |
| `locked` | a file another program holds (Windows) or a folder without write permission |
| `trash-unavailable` | no system trash for that volume; nothing was deleted |
| `too-large` | a pre-image for undo would be over 512 MB (Windows delete) |
| `no-entry` | no such journal entry, or nothing to undo |
| `bad-regex` | `--mode regex` with an invalid expression |
| `stale` | (writeFiles) a file changed since it was shown |
| `conflict` | a copy did not match its source (the operation was rolled back) |
| `not-installed` | (open) the target is not installed here |

## The GUI's calls (CLI allowlist entries)

`gui/src-tauri/cli-allowlist.json` (window `main` only) holds these shapes, with their
cases in `cli-allowlist.cases.json`; `gui/src/cli-allowlist.test.ts` and
`src-tauri/src/cli.rs` both check them. `PATH` is the allowlist class for an absolute
path; `TEXT1` for a relative path or name (the service checks them itself).

| id | args |
|---|---|
| `files-list` | `["files","list","--root",{"v":"PATH"},{"opt":["--path",{"v":"TEXT1"}]},{"opt":["--limit",{"v":"NUM"}]},{"opt":["--git"]},"--json"]` |
| `files-read` | `["files","read","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--max-bytes",{"v":"NUM"}]},"--json"]` |
| `files-search` | `["files","search","--root",{"v":"PATH"},"--query",{"v":"TEXT1"},"--mode",{"one":["name","text","regex"]},{"opt":["--path",{"v":"TEXT1"}]},{"opt":["--include-ignored"]},{"opt":["--case"]},{"opt":["--limit",{"v":"NUM"}]},"--json"]` |
| `files-new` | `["files",{"one":["new-file","new-folder"]},"--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--anyway"]},"--json"]` |
| `files-duplicate` | `["files","duplicate","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--anyway"]},"--json"]` |
| `files-rename` | `["files","rename","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},"--name",{"v":"TEXT1"},{"opt":["--anyway"]},"--json"]` |
| `files-move` | `["files","move","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--to-root",{"v":"PATH"}]},"--to",{"v":"TEXT"},{"opt":["--anyway"]},"--json"]` (`--to ""` is the root folder) |
| `files-delete` | `["files","delete","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--anyway"]},"--json"]` |
| `files-undo` | `["files","undo",{"opt":["--entry",{"v":"ID"}]},{"opt":["--anyway"]},"--json"]` |
| `files-open` | `["files","open","--root",{"v":"PATH"},{"opt":["--path",{"v":"TEXT1"}]},"--with",{"one":["vscode","cursor","phpstorm","idea","finder","terminal"]},"--json"]` |

Repeated `--path`/`--root` pairs: the allowlist's `{rest}` matches a run of values of
one class, not alternating words, and its grammar was not widened for this. So the GUI
sends **one item per call**: a search over several roots is one call per root, the
answers added up (hits joined, `truncated` summed, `complete` only when every call was);
a move or delete is one item, one journal entry. The CLI accepts both. `files stat`,
`files journal` and `files recover` have no GUI shape: the tree does not call them
(every write and undo recovers first; Undo uses the entry id a write returned).

## Not here

Watching folders (the GUI watches open folders; 0.3 measured ~2 KiB per watched
folder), git status colours beyond `--git`, the viewer, reference search and plans
(Phase 3+), `remote rpc` and MCP (a person's file change is not offered to a remote
or an agent: the agent check of Phase 5 reads, it never writes).
