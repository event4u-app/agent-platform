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
1.4, 2.1–2.3, 3.1, 3.2; decisions R1, R3–R9). No model is called anywhere in it.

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
The items found changed are saved in the entry (`blocked`, with their conflicts)
before any step is reversed: recovery of an undo a killed process left honours them
and never reverses a step of a blocked item. When reversing a step of an item fails,
the steps of that item this undo already reversed go forward again — a rename moves
back, a write gets its new content again — and the item is a conflict; a step's undo
mark is cleared only once it is forward again.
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
bound to the identity the content was shown with (`stale` when it changed).
`moveWith` (same file) is what `files move-apply` writes through: ONE entry holding the
move of one file (a rename; across roots or volumes copy, verify, remove; a case-only
rename through a temporary name) and then a write step per edited file. An edit to the
moved file itself is written at its new place after the move, its pre-image taken from
the old place when the entry begins. Item 0 is the move (its undo check is the moved
file's content after its own edits); each other edited file is its own item, so a file
edited after the apply is a conflict on undo and the others are restored (AC3 with
references). A write replaces a file by a new one (a new inode); the write step records
that identity, so the move step still knows the file it moved as its own on undo and
recovery.

## Find usages (3.1, 3.2)

`files usages --root DIR --path P [--root DIR…] [--members] [--limit N] [--deadline-ms N] [--json]`

What refers to a file or folder, with no model and no write: the built-in text-and-manifest
engine of R8 (`src/files/refs.ts`, `refs-php.ts`, `refs-ts.ts`; plan types `refs-types.ts`).
Find usages in the tree calls it; so does safe delete before the trash confirmation (3.2).

- The **first** `--root` holds `--path` (a file or a folder, checked as a read is: A1–A5;
  the root itself is `root`, and so is a link that leads to the root; nothing there is
  `missing`). Every `--root` is searched.
- A `--path` that is a link (inside the root) is searched under the **link's own path**:
  deleting or moving it breaks what names the link (`./alias`), not what names the file it
  leads to. Only a PHP target's class identity (its declaration) is read through the link;
  a link to a folder stands for the files below the folder it leads to, named under the link.
- `usages` takes only `--root`, one `--path`, `--members`, `--limit`, `--deadline-ms`,
  `--json`. A second `--path`, a word without an option, or another action's option
  (`--to`, `--anyway`, `--include-ignored`, …) is a usage error (exit 1).
- `--members`: also every member of the stored project(s) the first root belongs to
  (`src/projects.ts` + `src/project-resolve.ts` `resolveFolder`; ambiguous → the members of
  every matched project; no stored project → nothing added). A root is searched once (by
  real path). A member that cannot be opened is listed in `roots` as `unreadable` and in
  `unresolved` as `root-unreadable` — never an error for the whole call.
- Read-only: no journal entry, no write, no network, no child process other than git's
  file listing (the same listing as `search`: `.gitignore` respected, the skipped folders
  above, other checkouts and links out of a root not followed). Credentials files are never
  read — a config file's `extends` included; each one is listed as `file-skipped`. A file
  over 2 MiB is `file-skipped`; a binary file is passed over. Every read is confined: after
  the open, the file's folder must still resolve to itself inside its root and the path
  must still name the very file opened (by identity); a file whose folder was swapped for a
  link meanwhile is `file-skipped`, never read through.
- Every text field that carries file content (`preview`, `text`, `reason` — a morph-map
  alias, say) is masked when it holds a credential and cut to 400 characters.
- Bounded: at most about twice `--limit` refs are held per class while scanning; the rest
  are counted (`counts`, `truncated` stay exact). A deadline crossed while the last file
  was read is still reported (`timedOut`, `complete: false`, a `deadline` entry).
- Exit 0 whenever it ran (also with refs found); refusals as everywhere (exit 2).

```ts
{ schema: 1,
  target: { root, path, kind: "file" | "dir", files: number /* target files searched for */, fqcns: string[] },
  roots: { root, state: "searched" | "partial" | "unreadable", reason? }[],
  refs: Ref[],        // exact, persisted, loose — sorted by class, root order, path, line, column
  unresolved: Ref[],  // class "unresolved"
  counts: { exact, loose, persisted, unresolved },  // everything found, also what the limit left out
  truncated: number,  // found but not returned (limit default 2000, max 10000)
  complete: boolean,  // every file of every root was looked at before the deadline (default 20 s)
  timedOut: boolean, scannedFiles: number }

Ref = { class: "exact" | "loose" | "persisted" | "unresolved", kind, root, path /* "" for a call-level entry */,
  line?, column? /* 1-based */, preview? /* ≤ 400 chars, a credential line masked */, text? /* as written */,
  target? /* the target file below its root */, via? /* ts-barrel: the barrel */, needsEdit: boolean, reason? }
```

`complete` never means "every usage was found": it says every file was looked at. The
text output always ends with the unresolved count.

| class | kind | what |
|---|---|---|
| exact | `php-use` | `use App\Models\Post;`, `… as P;`, `use App\Models\{Post, …};` |
| exact | `php-fqcn` | a fully qualified name, or one qualified relative to the file's namespace (`new Models\Post`), in `new`, `::`, type hints (union, intersection and DNF `(A&B)|null` included), `extends`/`implements`, `instanceof`, `catch`, attributes, trait `use` |
| exact | `php-same-namespace` | the short name in a file of the same namespace without an import (a move must add a `use`) |
| exact | `php-name` | a short or aliased name that resolves through an import (`needsEdit: false`: the `use` line is the edit) or a qualified name whose first segment is imported |
| exact | `php-phpdoc` | a name in `@param @return @var @throws @property* @method @mixin @see @uses @extends @implements @template-*` (generics, `Post[]`) |
| persisted | `php-morph-map` | the class inside `Relation::morphMap([…])` / `enforceMorphMap([…])`, the receiver resolved through the file's imports to `Illuminate\Database\Eloquent\Relations\Relation` (`use … as R; R::morphMap` counts, `Other\Relation::morphMap` does not); `reason` names the alias stored in the database; `needsEdit: false` — stored data is shown, never edited |
| loose | `php-class-string` | the FQCN in a PHP string (`'App\Models\Post'`, `"App\\Models\\Post"`), or in any non-PHP text file (Blade included) |
| exact | `ts-import` `ts-reexport` `ts-require` `ts-dynamic-import` `ts-mock` | a specifier that resolves to a target file: `import … from`, `import x = require()`, `export … from` (the file is a barrel), `require()`, `import()` whose whole argument is one string literal, `vi.mock`/`jest.mock` |
| loose | `ts-barrel` | an import of a barrel that re-exports a target (one level); `via` is the barrel |
| loose | `path-string` | the target's path below its root (also without its extension) in any text file |
| unresolved | `ts-unresolved-import` | `import()` of a literal joined with `+`, or of a template with `${…}`, whose fixed start reaches the target; a relative or `paths` specifier that resolves to no listed file and ends in the target's name |
| unresolved | `php-dynamic-class` | a class name concatenated from a string that is any namespace prefix of a target (`'App\\' . $name`, `'App\\Models\\' . $name`) |
| unresolved | `file-skipped` `root-unreadable` `deadline` `limit` | what was not looked at, and why (a folder target over 1000 files is `limit` too) |

Engine rules. **PHP:** PSR-4 from every `composer.json` at the target's root and up to three
folders below it (`autoload` and `autoload-dev`); a target's FQCNs are the class-likes it
declares (the declaration wins), else its PSR-4 name. Names resolve as PHP does: fully
qualified; qualified with an imported first segment; unqualified through an import; else
the file's namespace — so the same short name in another namespace is not a reference.
Class imports only (not `use function`/`use const`, not a closure's `use`). Comments other
than docblocks are skipped; Blade files are text. **TS/JS** (`.ts .tsx .mts .cts .js .jsx .mjs
.cjs .vue`): comments are skipped and a keyword inside a string is not an import; relative
specifiers (`.js`→`.ts`, extensionless, `/index.*`), for an importer that is TypeScript
(`.ts .tsx .mts .cts`) a `.js`/`.mjs`/`.cjs` specifier means the TS source first, as tsc reads
it; and bare ones through the nearest `tsconfig.json`/`jsconfig.json` inside the importing
root (JSON with comments and trailing commas, a local `extends` chain that stays inside that
root, `paths` then `baseUrl`; an exact `paths` key beats a wildcard, and among wildcards the
longest prefix wins), also into another root. A
specifier resolves against the files the roots list, so no path outside them is ever
looked at. **Folder target:** every listed file below it; references from inside the folder
are left out (so are a file target's own lines).

Not resolved (stated, not guessed): `import()`/`require()` of a variable; class names from
container bindings, routes, config keys, serialized jobs and events; `new $var` without a
namespace string; JS `exports` maps and package self-references; a folder target that git
ignores is searched for only by its path; the per-file cut at 4096 characters a line — a
cut line that holds no ref and names the target past the cut (its file name without extension
as a whole name, or a namespace part; a name straddling the cut counts) is listed as
`file-skipped` with its line number, so a long generated line is never dropped silently.

## Move preview (4.1, preview half)

`files move-plan --root DIR [--root DIR…] [--members] [--to-root DIR] FROM TO [--binding TOKEN] [--limit N] [--deadline-ms N] [--json]`

What a move of a file or folder would have to change, as edits, with no model and no write
(`src/files/move-plan.ts`, types `src/files/move-plan-types.ts`). Every answer carries R9's gate
(`src/files/apply-gate.ts`, see "Move apply" below): `gate.apply` says whether `files move-apply`
would apply this plan under the current settings, `gate.reason` the first thing that keeps it
closed.

- `FROM` is a file or folder below the **first** `--root`, `TO` the new path below `--to-root`
  (default: the first root). A rename is a move within one folder. Both are checked as every
  file operation checks a path (R4, A1–A5: resolved, inside the root, not `.git`, not the root
  itself, not another checkout's folder); `TO` must not exist (R6, `exists`); its folder must
  exist (`missing`); a folder cannot move into itself (`bad-path`). The source and the new name
  go through the very functions `move`/`rename` use (`src/files/ops.ts` `source`, `destination`,
  `caseOnlyTarget`): a folder that holds another checkout is `other-checkout`, the new name must
  be a valid name (`bad-name`), and a case-only rename in the same folder (`Post.php` →
  `post.php`) is accepted where the volume reports the old entry under the new spelling.
- It runs find usages (above) over every root (`--members` and `--limit`/`--deadline-ms` as
  there; `--to-root` is searched too) and turns each ref into an edit, reading each touched
  file once more, confined like every read; credentials files are never read.
- Read-only: no journal entry, no write, no child process other than git's file listing and
  `git rev-parse --verify HEAD` per group.

```ts
{ schema: 1,
  from: { root, path, kind: "file" | "dir" }, to: { root, path },
  fqcns: { from: string, to: string | null, reason? }[],   // PHP: each moved class, now and after
  groups: { root, head: string | null /* HEAD, null outside git */, edits: MoveEdit[] }[],
                      // the from root, the to root, then every root with an edit
  unresolved: Ref[],  // find usages' unresolved plus what the preview cannot compute, each with a reason
  counts: { exact, loose, persisted, unresolved },
  truncated: number,  // refs the limit left out: their edits are missing
  complete: boolean,  // every file looked at and nothing cut by a limit; never "every usage was found"
  timedOut: boolean,
  binding: { hash /* sha256 */, token /* what --binding takes */, files: { root, path, sha256, identity?: true }[], heads: { root, head }[] },
  gate: { apply: boolean, reason: string, languages: ("typescript" | "php" | "text")[],
          table: { typescript: GateRow, php: GateRow } /* GateRow = { passed, evidence, open } */ } }

MoveEdit = { id /* 0-based, the order of groups[].edits flattened; what --select/--unselect name */,
  class: "exact" | "loose" | "persisted", kind, root, path /* as it is now */,
  newPath? /* the file moves with it */, line, column /* 1-based, UTF-16 units */,
  before /* the exact text there now; "" for an insert */, after: string | null,
  selected /* exact true, loose false, persisted false */, locked /* persisted */,
  insert?: true /* a new line added at the end of `line` */, preview, target?, via?, reason? }
```

Edits by kind (old name `O`, new name `N`; nothing is guessed — what has no deterministic
answer is `unresolved` with the reason):

| kind | before → after |
|---|---|
| PHP class name | `N` from the destination's `composer.json` PSR-4 (the same three levels as find usages); a destination outside every prefix, a file that declares several classes, or one whose declaration does not match its PSR-4 name → `to: null`, every PHP edit of it `unresolved` |
| `php-use` | `use O` → `use N` (a leading `\` kept); a grouped `use A\{Post, …}`: the member when `N` stays in the group's namespace, the group's prefix when every member moves to one new prefix, else `unresolved` |
| `php-fqcn`, qualified `php-name` | `\O` / `O` (global namespace) / `Models\Post` (relative) → `\N` (or `N` where it was written without `\` in the global namespace) |
| `php-name`, `php-phpdoc` through an import | no edit (the `use` line is the edit), unless the short name changes, it is written as the class's own short name and the import has no explicit `as`: `use App\Models\Post as Post;` becomes `use App\Models\Entry as Post;` and `new Post()` stays |
| `php-same-namespace`, short `php-phpdoc` | the short name stays (or becomes `N`'s short name); when the file's namespace after the move is not `N`'s, one insert per file adds the `use` lines after the last top-level `use` (or after the single `namespace` line, a blank line between); a file with no or several `namespace` lines, or a clash with a name it already has, → `unresolved` |
| `php-namespace` (the moved file) | its single `namespace X;` → the new namespace |
| `php-declaration` (the moved file) | `class Post` → `class Entry` when the short name changes; found not exactly once → `unresolved` |
| moved file's names of its old neighbours | a class of the old folder named by short name gets a `use` insert; relative names to classes elsewhere are not rewritten |
| `php-class-string` (loose) | the same text style: `App\\Models\\Post` in a double-quoted string stays doubled |
| `php-morph-map` (persisted) | `after: null`, `locked: true`: stored data is shown, never edited |
| `ts-import`, `ts-reexport`, `ts-require`, `ts-dynamic-import`, `ts-mock` | a relative specifier recomputed from the importer to the new place, in its written form: extension or none, `.js` for a `.ts`, a folder's `index` elided; `./` kept for the same folder. An alias (`paths`) is rewritten only when a pattern of the importer's tsconfig covers the new place (the same pattern first, TypeScript's precedence checked), a `baseUrl` specifier when the new place is below it; else `unresolved` ("no tsconfig paths alias covers the new place"). A relative import that would cross into another repository, or an importer that gets another tsconfig, → `unresolved`. A new relative specifier always starts with `./` or `../` (a dot folder: `./.internal/post`). Every new specifier is resolved again as it would be after the move (TypeScript's probe order: as written, the `.js`→`.ts` swap, each extension, then `/index.*`): one that lands on another file first — `./legacy` reaching an existing `legacy.ts` before the moved `legacy.js` — is `unresolved`, never `exact` |
| importers of a file the moved one would shadow | when the moved file lands beside a file the resolver probes for the same stem (`post.js` beside the new `post.ts`, `post/index.ts`), find usages runs for that file, and each import whose resolution the move would change is `unresolved` ("after the move ../content/post resolves to src/content/post.ts instead of src/content/post.js") |
| the moved script's own imports | relative ones recomputed from its new place (ones into a moved folder's own files stay); a run-time `import()` → `unresolved` |
| `ts-barrel` (loose) | `after: null`: the barrel's re-export is the edit, the import through it stays |
| `path-string` (loose) | the old path (with or without its extension) → the new one |
| `file-name` (loose) | the target file's name, with or without its extension, as a whole quoted string or a whole config value after `key:` / `key =` — found only for a distinctive name (at least 4 characters with `_`, `-`, `.`, a digit or an inner capital), every occurrence on a line its own ref and edit: the old name → the new name in the same form; a move between folders that keeps the name has no edit |

Two rules hold for every edit, whatever its kind. A file whose bytes do not all round-trip as
UTF-8 (a Windows-1252 byte past the first 8 KiB) gets no edit: each of its edits is `unresolved`
("the file is not UTF-8 text; edit it by hand"), and apply refuses to rewrite such a file too. A
new text that cannot stand inside the literal it replaces — it holds that literal's quote, a
backslash, `${` inside a template literal, or a line break anywhere — is `unresolved` ("the new
text cannot be written inside this string literal …"), never written (`it's.ts` in a
single-quoted import; a double-quoted one takes it). PHP edits keep their backslashes.

**Binding (R12, AC4).** `binding.files` holds every file under a moved folder (git-ignored
ones included; `.git` never entered; at most 100 000, beyond that a `limit` entry), the moved
file, every file with an edit, and every manifest read (`composer.json`, `tsconfig*.json`,
`jsconfig*.json`, extends chains included). Each is hashed over all its bytes, streamed (a large
binary too), confined like every read; a link by what it says; a credentials file by its
identity only (size, mtime, inode: `identity: true`), its bytes never read. `binding.hash` is a
sha256 over those hashes, each group's HEAD, `from`, `to`, the PHP class names (`fqcns`) and the
edit list. `binding.token` is the hash, a dot, then per item a kind (`f` a file, `d` the moved
folder as one item, `h` a HEAD), a 6-hex tag of what it is and a 6-hex tag of its state.

Passing `--binding TOKEN` recomputes the plan; if anything differs it is refused with
`stale-plan` (exit 2), and `changed: { root, path, what: "content" | "head" | "added" | "dropped" }[]`
compares item by item against the old token: a changed file (or the moved folder), a moved
HEAD, a file new in the plan, a file that dropped out of it (named when find usages read it this
time; otherwise counted in the message). A bare `hash` is refused just as well, without the
names. Anything that is neither the hash nor a well-formed token is `bad-binding` (exit 2).
This is the check `files move-apply` runs. The edit ids are not part of the hash (they follow
from the edit list, which is).

Not resolved (stated): everything find usages does not resolve; PHP names of classes outside
the moved file's old folder written relative to its namespace; class names in container
bindings, routes and config keys; a tsconfig `extends` from a package.

## Move apply (4.2, 4.4)

`files move-apply --root DIR [--root DIR…] [--members] [--to-root DIR] FROM TO --binding TOKEN [--select N…] [--unselect N…] [--check] [--limit N] [--deadline-ms N] [--anyway] [--json]`

Applies the preview the person saw (`src/files/move-apply.ts`), in this order: a checkout a live
session works in (the first root, `--to-root`, every `--root`) is `busy` (R5) before anything
runs, a check included; the plan is computed again with `--binding` (required): anything changed
since — a touched file, a manifest, a HEAD — is `stale-plan` and nothing is written (AC4); with
`--check` the approved before-checks run, then the plan is computed and bound again, so whatever a
check changed (a commit, a manifest, a touched file) is `stale-plan` too; then the move. Then:

- **The gate (R9).** Applied only when `gate.apply` is true, else `gate` (exit 2) with the reason.
  `gate.apply` is true only for a move of one **file** (a folder move stays a preview), a plan that
  is `complete`, not `timedOut` and has nothing `truncated`, whose `unresolved` names nothing that
  was not searched (`file-skipped`, `root-unreadable`, `deadline`, `limit`; the reason names the
  first ones; a credentials file, never read and never edited by any plan, does not close it),
  whose languages are all
  `typescript` with TypeScript apply switched on. A language is `typescript` when an editable edit
  is a `ts-*` kind or the moved file is `.ts/.tsx/.mts/.cts/.js/.jsx/.mjs/.cjs`; `php` when an
  editable edit is `php-*`, a class moves (`fqcns`) or the file is `.php`; else `text`.

  | language | gate | evidence | open |
  |---|---|---|---|
  | typescript | passed | `tests/fixtures/refs/golden.json` (ts-app, ts-shared) checked by `tests/files-refs.test.ts`; replay beside it (2026-12-09, n = 6 commits, one repository): 16/16 import specifiers exact, 0 wrongly preselected, 8 non-import path strings loose only, 3 missed | replay on the owner's repositories (AC2); folder moves |
  | php | not passed | golden fixtures only | 0.1's PHP replay and Phpactor not measured |

- **The edits.** The preselected ones (`exact`), plus `--select` ids, minus `--unselect` ids. An
  unknown id (in either), a `--select`ed `locked` edit or edit with `after: null`, or a value that
  is not a whole number is `bad-select` (exit 2); `--unselect` takes any known id (leaving a
  locked or text-less edit is harmless). An edit in a root that is neither a `--root` nor `--to-root` (one
  `--members` added) is not applied and listed in `notApplied` with the reason `attach to edit` (R12).
- **Per file:** its bytes must still hash to the binding's sha256, each `before` must stand at its
  line and column (else `stale-plan`); edits go in bottom-up; every line ending (CRLF, CR, LF) and a
  BOM are kept; an insert is appended at the end of its line.
- **One journal entry** (`moveWith`, above): `files undo --entry ID` reverses it item by item.
  Git's index is never touched; no git command writes anything.
- **Built-in check (R10, runs no project code):** every written script is read again and each
  applied import specifier is resolved (relative, tsconfig `paths`, `baseUrl`) to the file its old
  text reached, where that file is now. Every tsconfig it reads (an `extends` chain included) must
  lie inside a root by its real path; one reached through a linked folder that leaves the checkout
  is not read, and that import is a failure ("not checked: …"). An applied import whose old
  resolution the check cannot reproduce is a failure ("could not check: …"), so `ok` is never true
  unless every applied import was checked. Failures are listed, never thrown.
- **`--check`:** the approved checks (below) of the edited roots run once before and once after the
  apply; `checks` compares them per command. Nothing that is not approved runs.
- **After the move** nothing turns it into a refusal: an error in the built-in check or the
  after-checks (an unreadable approvals store) leaves `ok: true` with `entry` and names the error
  in `checksError`; the CLI prints the Undo line in every case.

```ts
{ ok: true, entry /* journal entry id */,
  moved: { root, path, toRoot, to },
  applied: number[],                                   // edit ids written
  notApplied: { id, root, path, reason: "attach to edit" }[],
  unresolved: Ref[],                                   // the plan's, unchanged
  builtinCheck: { ok: boolean, failures: { root, path, line, specifier, reason }[] },
  checks?: { root, command, outcome: "ok" | "broke" | "still-failing" | "fixed" | "after-only",
             before: CheckResult | null, after: CheckResult }[],
  checksError?: string }                               // the move is applied; a check after it failed
```

`files settings [--json]` → `{ schema: 1, apply: { typescript: boolean, php: false }, gate: { typescript: GateRow, php: GateRow } }`.
`files settings set apply-typescript|apply-php on|off [--json]` → `{ ok: true, apply }`;
`apply-php on` is refused `gate` (exit 2) while PHP's gate has not passed; off is always allowed;
another key or value is a usage error (exit 1). Store: `<state root>/files-settings.json`
(store row `files-settings`, mode 0600, written atomically, unknown keys kept; absent or
unparsable is all off). Way out: `files settings set apply-typescript off`, or delete the file.

### Approved checks (4.3, R10)

`files checks [--root DIR] [--json]` lists, `files checks approve --root DIR --command TEXT`
approves exactly `TEXT` for that root, `files checks revoke --root DIR [--command TEXT]` removes
one or all of a root, `files checks run --root DIR [--root DIR…]` runs them now
(`src/commands/files-checks.ts`, store row `files-checks`). A command runs only as approved for
its root, through the platform shell in the root, stdin closed, with a timeout and capped,
masked output; changed text needs a new approval. The store is read again before each command:
one revoked while an earlier one ran does not start. A command that is empty, too long or carries
a credential is refused `bad-command`.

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
| `stale-plan` | (move-plan `--binding`) a touched file, a manifest or a HEAD changed since the preview, or a file joined or left the plan; `changed` names them |
| `bad-binding` | (move-plan, move-apply `--binding`) not a `binding.hash` or a well-formed `binding.token`; move-apply without one |
| `gate` | (move-apply) R9's gate keeps this plan closed (the reason says why); (settings) a language whose gate has not passed cannot be switched on |
| `bad-select` | (move-apply) an unknown edit id, a `--select`ed locked edit or edit with no new text, or not a whole number |
| `bad-command` | (checks approve) an empty, too long or credential-carrying command |
| `conflict` | a copy did not match its source (the operation was rolled back); (move-apply) a file to rewrite is not UTF-8 text throughout |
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
| `files-usages` | `["files","usages","--root",{"v":"PATH"},"--path",{"v":"TEXT1"},{"opt":["--members"]},"--json"]` |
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
folder), git status colours beyond `--git`, the viewer, applying a move plan (Phase 4:
`move-plan` previews; apply exists only where R9's gate passed, and no adapter has passed it yet), `remote rpc` and MCP (a person's file change is not offered to a remote
or an agent: the agent check of Phase 5 reads, it never writes).
