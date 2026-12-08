# Clips — the clip store, its guard and the way into a terminal

The contract between the clip code (`src/clips/`, CLI `src/commands/clip.ts`,
MCP `clip_add`) and its callers. Roadmap:
`agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md` (decisions
C1, C2, C4, C7, C8, C10, C14; steps 1.1–1.4, 3.1, 3.2, 3.4, 4.2, 7.2, 8.1, 9.1). No model
is called anywhere in it; nothing listens on a port.

## Where it lives (O1 (a), C1)

The area lives inside Agent Nexus, off until turned on. `src/clips/` imports
only Node built-ins, files inside `src/clips/` and the vendored shared package
`src/vendor/secret-guard/`. SQLite comes in through a small interface the
caller passes, so a second host is a host, not an extraction
(`tests/clips-seam.test.ts` fails on any other import). No `packages/` until a
second host exists.

## Store (C2)

```
<root>/clips/            0700   root = $AGENT_SWITCH_HOME or os.homedir()/.agent-switch (as src/profiles.ts)
  clips.db               0600   SQLite (WAL, secure_delete; -wal and -shm beside it): clips, collections, aliases, stack, marks, full-text index
  blobs/<sha256>         0600   file and image bytes, content-addressed
  settings.json          0600   on, retentionDays, ignoreApps, limits
```

- One writer, and SQLite is the lock: the database runs in WAL mode (so a
  reader never makes a `COMMIT` busy) and every write runs inside
  `BEGIN IMMEDIATE … COMMIT`. A second writer waits up to the busy timeout
  (2 s), then is refused with `busy` (`ClipsBusy`). The OS releases the lock
  when a process dies, so there is no lock file and no stale lock. Reads need
  no lock.
- Blob writes (temp file and rename) run inside the write transaction, before
  `COMMIT`. **No blob is unlinked inside a data transaction**: it only collects
  candidates (the blobs of rows it deleted, and blob files no row names). After
  `COMMIT` — or after a rollback, for the blobs that transaction created — a
  sweep in a fresh `BEGIN IMMEDIATE` unlinks a candidate only if no row names
  it, then commits. So a failed `COMMIT` leaves rows and blobs together, and a
  blob another writer committed in between is kept. A busy or failing sweep
  leaves the files; the next prune finds them unreferenced and sweeps them.
- A blob file is used only when it is a regular file (lstat, opened with
  `O_NOFOLLOW`) of the expected size whose content hashes to its name. An add
  — a new clip, and also a dedupe hit on an existing file clip — that finds
  anything else at the blob path (missing, a symlink, a folder, a short file, a
  same-size file with other bytes) writes the incoming bytes through a temp
  file and rename; a symlink is replaced, its target is never written.
- Temp files (a blob's `.<sha256>.<random>.tmp`, `settings.json.<random>.tmp`)
  get a random name and are opened with `O_CREAT|O_EXCL|O_WRONLY` (and
  `O_NOFOLLOW` where the OS has it), mode 0600, so a name planted in the folder,
  a link included, never redirects a write. `purge` removes leftover ones.
- An add reads `settings.json` again inside its write transaction: an `off`,
  a changed ignore list or changed limits from another process apply, and an
  add after a `purge` (no settings file) is refused `off`. An add never
  creates the folder or the settings file. **Opening never writes
  `settings.json` unless the caller asks for it** (`create: true`); a missing
  file reads as the defaults (clips off). `openClipStore({ create: false })`
  (and `openClips({ create: false })`) refuses a missing folder or database
  with `ClipsError` reason `off` instead of creating it, and never writes
  `settings.json`; an add from it after a purge is refused `off`. An open with
  `create` unset creates the folder and the database, not the settings file.
- A settings change validates, then inside one `BEGIN IMMEDIATE` prunes with
  the new policy, writes `settings.json` (temp file, rename, 0600) and
  commits. The file is published under the lock, so an add that waited for
  the lock reads the new settings: an add after `off` returned is refused
  `off`. A settings change on a handle that finds no `settings.json` (the
  store was purged) is refused `off`; only a fresh open with `create` (`clip
  on`) writes a settings file again. "Purged since this handle opened" is a
  counter in the database (`meta.purges`) the purge raises in its own
  transaction; a handle opened after the purge with `create` unset may write
  the file with its settings change. Once `settings.json` is renamed into
  place under the lock, **it is the setting**: if `COMMIT` then fails, the
  file is not put back (restoring it could undo a later change another
  process made); the change's prune is rolled back, and the next write prunes
  by the published policy.
- `purge` empties the store in place; it never renames or removes the folder
  or `clips.db`. Inside one `BEGIN IMMEDIATE` it deletes every row of every
  table (marks, clips, collections, collection members, aliases, stack), raises the
  purge counter, drops and recreates the full-text index, deletes
  `settings.json` and leftover settings temp files, and commits. The
  AUTOINCREMENT counters stay, so an id is never handed out twice: a
  `clip rm <id>` typed before the purge cannot remove a clip added after it. A
  full-text index that cannot be dropped (a SQLite without `fts5` meeting an
  `fts5` table, whose shadow tables would keep indexed text) fails the purge
  (`ClipsError` reason `incomplete`) and nothing is purged. Then a sweep under a fresh `BEGIN IMMEDIATE`
  unlinks every file in `blobs/` that no row names — after the purge none
  does, unless `clip on` and an add got in between — and
  `PRAGMA wal_checkpoint(TRUNCATE)` empties the WAL. `secure_delete` zeroes
  deleted rows in the database file, so after a purge no byte of a purged
  clip is left in `clips.db`, `-wal` or `-shm`. The folder then holds an empty
  `clips.db` (with an empty `-wal` and `-shm`) and an empty `blobs/`; every add
  is refused `off` because `settings.json` is gone. Because the database lives
  as long as the folder, a handle opened before the purge shares the one
  database and its lock with every store opened after, so its sweep, prune or
  settings change acts on the current rows and can never unlink a blob or
  publish settings over a newer store. `clip on` after a purge starts from
  the default settings and an empty store. If `COMMIT` fails, rows and blobs
  stay together and clips are already off (the settings file went first); a
  retry finishes. A sweep that cannot unlink a blob (busy, or Windows refusing
  a file another process holds open) makes the purge fail (`busy`) instead of
  reporting success; a retry sweeps again. The checkpoint's result row is
  read: when it reports busy, or fewer frames checkpointed than the WAL holds
  (another connection holds an old snapshot, so old page images can stay in
  the `-wal`), the purge fails `busy` (`ClipsBusy`) with a message that every
  clip is already deleted from the database but its file is cleaned only once
  other Agent Nexus processes close it, and to run purge again then. The
  purging handle is closed afterwards.
- Dedupe: an add of the same content (same kind, digest and name) from the
  same source app (no source equals no source) refreshes the earlier clip; the
  same content from another source is a new clip, so an agent learns nothing
  about clips it did not add. `AddInput.dedupe: false` makes every add a new
  clip; the MCP add passes it, since its source app is the client's own claim.
- Full-text search is off only when SQLite reports no `fts5` module; any other
  error while creating the index is thrown. An index with fewer rows than the
  clips table is rebuilt on open.
- Blobs are read with `O_NOFOLLOW` (an `lstat` check on Windows); a symlink or
  anything but a regular file is refused (`bad-blob`), and so is a blob whose
  bytes do not hash to its name.
- An alias that is all digits is refused (`bad-name`): a digit reference is an id.
- Retention: 30 days by default; a starred clip, a clip in a collection, a
  clip with an alias and a clip on the paste stack are exempt. `stack next`
  prunes before it takes the clip off the stack, so the clip it hands out is
  never one its own transaction deleted. Pruning runs on each write and on
  `clip prune`; a blob is removed when no clip names it. (Every write: add,
  star, alias, collection, stack, settings, remove, mark-used.)
- Size caps: text 1 MB, a file 20 MB (the attachments cap). A larger add is
  refused (`too-large`), nothing is written.
- Way out: `agent-nexus clip purge` empties the store and leaves an empty
  database file in the folder; `uninstall --force` removes the folder (with
  the root).

## Marks (C14, step 7.2)

The image editor's marks — its objects (arrows, boxes, text, numbered steps,
crop), not the rendered PNG — are kept with an image clip, so opening that clip
in the editor again brings them back as objects.

- **Where:** a table in `clips.db`, `marks (clip_id PRIMARY KEY REFERENCES
  clips(id) ON DELETE CASCADE, doc TEXT, updated_at)`: one row per clip, the
  editor's JSON as parsed and written again (`JSON.stringify` of the guarded
  value), never the raw text: a repeated key keeps only its last value in the
  parse while every earlier one is still in the text, so storing the text could
  write a value the guard never saw. No new file, so the folder's 0700, the file's 0600,
  WAL, `secure_delete` and the one-writer lock cover it as they cover the clip.
  A store made before this table is given it on open (`CREATE TABLE IF NOT
  EXISTS`).
- **Which clips:** an `image` clip, or a `file` clip whose type is `image/*`
  or whose name ends in an image extension (`clip add --file` sets no type).
  Anything else is refused `not-image`.
- **Write (`ClipStore.setMarks`):** refused before the lock when the doc is over
  1 MB (`too-large`, `MAX_MARKS_BYTES`) or not a JSON object (`bad-input`). Then
  every string in the parsed doc — object keys included, so a credential in a
  key, behind `\u` escapes or nested in an array is decoded first — passes the
  same guard as a clip (`guardWrite("nexus.clips", …)`, fail-closed), each
  string alone and all of them joined; a hit is refused `secret` with the
  category only and writes nothing. The folder and `blobs/` are set to 0700
  and `clips.db` (with `-wal`/`-shm`) to 0600 again, as the creating open does,
  since `clip marks set` opens the store without creating it (on Windows, which
  has no POSIX modes, nothing changes). Under the write lock, as an add, the
  settings are read again: clips off (or the folder purged) is refused `off`;
  retention runs next, in the same transaction, so a clip past it is removed
  and then not there; a clip that is not there is `ClipsError` `not-found`
  (the CLI: exit 1), never a success for marks that are already gone. Then one
  upsert replaces the clip's earlier marks; `bytes` in the reply is the size
  of the kept doc. A refusal leaves the earlier marks as they were.
- **CLI line:** `clip marks set --stdin` reads one line; its line ending (`\n`
  or `\r\n`) is not counted toward the 1 MB.
- **Read (`getMarks`):** the doc as saved, or null.
- **The app's side** (`gui/src/v3/clip-marks.ts`): a read doc is checked mark
  by mark against what the editor draws (each kind's fields, numbers finite,
  points `{x, y}`); a mark that does not fit is dropped, the rest come back, and
  a doc that is not `{marks: [...], crop}` is none. Saves run one at a time: a
  doc reported while a save is in flight is saved after it (only the newest), so
  an earlier save never lands over a later one, and leaving the editor waits
  for every save.
- **Way out:** `clip marks clear <ID>` deletes the row (also while clips are
  off); removing the clip (`clip rm`), retention (`prune` on every write) and
  `clip purge` delete it with the clip: `deleteRow` deletes the marks row
  explicitly and the foreign key cascades. Marks do not exempt a clip from
  retention. Purge deletes the table's rows in its one transaction, so no byte
  of a mark is left in `clips.db`, `-wal` or `-shm` afterwards; `uninstall
  --force` removes the folder.
- **Stated limit:** the guard sees text; a credential drawn by hand with the
  pen is a picture, not text (text in pictures is step 7.5).

## Guard (C4)

Three layers, all before a byte reaches the disk:

1. **OS markers.** A clip that carries a concealed or transient pasteboard
   marker (`org.nspasteboard.ConcealedType`, `org.nspasteboard.TransientType`,
   `org.nspasteboard.AutoGeneratedType`, `com.agilebits.onepassword`) is never
   written. The CLI accepts the markers the capture side read (`--marker`).
2. **Ignore list.** A clip from an app on the ignore list (bundle id,
   `settings.ignoreApps`, password managers seeded) is never written.
3. **Pattern guard.** The text of a clip, its name, its source app, its mime
   and the contents of a file clip pass the shared `secret-guard`
   (`guardWrite("nexus.clips", …)`, failing closed through `requireGuard`). A
   file is always scanned as lossy UTF-8 (one invalid byte does not skip the
   scan), and also as UTF-16LE and UTF-16BE (whole file) when it holds any NUL
   byte or starts with a UTF-16 BOM — so UTF-16 behind a long prefix of
   characters without a NUL byte (CJK) is still scanned. A hit refuses the
   write; the message names the category, never the value.

Metadata is checked before any of this: `sourceApp` must match
`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` (an `agent:` prefix fits) and a name is
at most 255 characters and a `mime` at most 100, else the add is refused
`bad-input`; a `mime` that is not `type/subtype` (`^[a-z0-9.+-]+/[a-z0-9.+-]+$`,
case-insensitive) is dropped (it is still guarded first).

A refused clip is reported as `{ ok: false, reason: "secret" | "marker" |
"ignored-app" | "too-large" | "busy" | "off" | "bad-input" }` and leaves no
file, row or index entry. **Stated limits:** a password without a format,
copied from an app that sets no marker and is not on the ignore list, is not
recognised; a binary file (an image) is scanned like text and may now and then
be refused when its bytes happen to look like a credential; a token whose body
contains a placeholder word such as "example" is demoted to low confidence by
the shared detector and is not refused. The shared detector does not refuse
every credential format at high confidence: for example an
`Authorization: Bearer` header carrying a 32-hex-character token is not in its
default rule set. The same limit applies to clip text and to names (and to the
source app, mime and file contents). The detector's writer is agent-config
(`packages/secret-guard`, vendored here as `src/vendor/secret-guard/`), not
this product; a missing format is fixed there.

## Into a hosted terminal (C7)

`InputLeases.paste` puts a clip into a hosted session's input line:

- only as the input-lease holder, after the same "someone is typing" wait as
  `type` (G3). The wait can last up to 60 s, longer than the lease's 15 s: on
  every step of it the holder re-reads the lease and renews it, and if the
  lease moved to another viewer or went stale, nothing is sent (`NotHolder`).
  `type` shares this check;
- the text is cleaned first: every C0 control character except tab and line
  feed, DEL and every C1 control character are removed, `\r\n` and `\r` become
  `\n`; so no escape sequence (also no early end of a bracketed paste) and no
  carriage return reaches the program. Final line feeds are then dropped, so a
  clip never ends in a newline (nothing left → "nothing to paste");
- after the wait the window's active pane and the tmux server's version are
  read in one call (`display-message -p -t <window> '#{pane_id} #{version}'`;
  on tmux 3.7b `#{version}` prints `3.7b`), and every later call aims at
  that `%id`, never at the window: a pane switch in between cannot redirect the
  paste. A pane id that does not read as `%<digits>` is refused before any
  buffer is made (`nothing was sent: the pane of <key> could not be found`);
- the clip goes in on stdin into a uniquely named tmux buffer
  (`nexus-clip-<16 hex>`), then the lease is re-checked (and renewed) — a lease
  handed over or gone stale since the wait sends nothing (`NotHolder`); with
  `emptyInput` (`voice send`) a key pressed since the wait refuses it here too.
  Every check that is not the screen read runs before it: the pane's screen is
  read (`capture-pane -p -e -J -t <%id>`) and the very next tmux call delivers
  it. A screen showing an open menu (a permission or a question) refuses
  the paste (`nothing was sent: <key> is waiting for an answer …`): pasted
  characters there can be taken as a choice. On any failure or refusal along the
  way the buffer is deleted;
- that delivering call looks for the menu again, on the server, in the same
  command as the paste:
  `if-shell -F -t <%id> '#{?#{C/r:<selected option>},#{C/r:<other option>},0}' 'display-message -p nexus-clip-menu ; delete-buffer -b <buffer>' '<paste>'`.
  `#{C/r:…}` searches the pane's visible lines with a regular expression (tmux
  3.0 and later): `<selected option>` is a line with the prompt mark before a
  numbered option (`❯ 1. Yes`), `<other option>` a line holding a numbered option
  (`  2. No`). Found, the server prints `nexus-clip-menu` and deletes the buffer,
  and the caller reports the menu sentence above. The search cannot ask for the
  two lines to be close, as the screen read does, so a draft that starts with
  `1. ` under a numbered list is refused as a menu. A server older than 3.0 reads
  the search as no menu; the screen read before it still stands;
- `<paste>` for a single-line clip (no line feed left after cleaning) is
  `paste-buffer -p -r -d -b <buffer> -t <%id>`: it cannot submit, bracketed or
  not. `-p` brackets it whenever the program asked for bracketed paste, so a
  program that did gets a paste, not keystrokes; what a menu does with a paste
  is the program's own;
- tmux brackets a paste only when the program behind the pane turned bracketed
  paste on; without it every line feed arrives as a typed Enter. So a clip that
  still has a line feed has as `<paste>` a second check that the tmux server
  evaluates in the same command:
  `if-shell -F -t <%id> '#{bracket_paste_flag}' 'paste-buffer -p -r -d -b <buffer> -t <%id>' 'display-message -p nexus-clip-refused ; delete-buffer -b <buffer>'`.
  `-F` makes the condition a format, never a shell command; it holds when the
  flag is neither empty nor `0`. Bracketed (`-p`), the clip arrives as one
  paste; `-r` keeps each line feed a line feed, where tmux would otherwise turn
  it into a carriage return; `-d` deletes the buffer. Otherwise the server
  prints `nexus-clip-refused` and deletes the buffer itself, and the caller
  reports `nothing was sent: <key> does not take a multi-line paste; copy the
  clip instead`. The buffer name and the pane id inside the command strings
  are generated or validated (`nexus-clip-<hex>`, `%<digits>`), so they need no
  quoting;
- `bracket_paste_flag` exists from tmux 3.7 on. An older tmux does not expand
  an unknown format name empty: it falls back to an environment variable of that
  name, so the condition could hold with bracketed paste off. What decides is
  the version of the **server** that evaluates the format, read with the pane
  id above, never the client binary's `tmux -V`: a 3.6 server left running
  after the client was upgraded to 3.7 still resolves the name from its
  environment. A release such as `3.6a` or a `next-3.8` build reads; anything
  else such as `master` or `openbsd-7.5` counts as unknown. On a server older
  than 3.7 or of unknown version a multi-line clip is refused
  before any buffer is made, with `nothing was sent: <key> does not take a
  multi-line paste; copy the clip instead (needs tmux 3.7 or later)`:
  fail-closed, the person copies it instead. Single-line clips are unaffected;
- **Residual:** the checks and the paste run in one command on the server, and
  tmux reads no pane output while it runs one command, so no tmux state can
  change between them. What remains is the terminal's own lag, for both
  checks: a program that has written a menu, or "bracketed paste off", to its
  terminal while tmux has not read it yet is not seen; and a program reads its
  input when it likes, so a menu it opens after the paste arrived but before
  it read the paste gets the pasted characters. No format can see a program's
  state, and no terminal multiplexer can close that gap; `voice send` narrows
  it by refusing text that is nothing but a menu choice (voice.md);
- renewing the lease replaces the lease file only while it still holds what
  was read (written to a temporary file, compared, renamed, re-read): a
  handover that landed after the read is not overwritten, and one that lands
  after the rename is seen on the re-read; both end in `NotHolder`.
  **Residual:** the compare and the rename are two steps, so a handover renamed
  into place exactly between them is overwritten by the renewal; the filesystem
  offers no compare-and-swap rename;
- **Enter is never sent.** The person submits.

## Agents (C8, O8)

- Agents may **add** a clip (`clip_add` on the stdio MCP server, group
  `clips`, tier 1; served only with `mcp serve --groups clips`). While clips
  are off — the setting off, or no clips folder yet — it is refused and
  creates nothing. Its text passes the same guard, and text over the 1 MB cap
  is refused before the store is asked; a refused add tells the agent the
  reason and the store's category-only message, never the value. A kept clip
  is answered `{ id, bytes }` only: never the text, never another clip. An
  agent's add is never deduplicated (`dedupe: false`): the source app comes
  from the client's own name, so an identical earlier clip, the agent's or
  anyone's, never shapes the answer; two identical adds keep two clips, and
  the tool is not marked idempotent. Its
  source is `agent:<the MCP client's name>` (`agent:mcp` when unknown or when the name is
  not made of `[A-Za-z0-9._:-]` and at most 100 characters in all). `name` is at
  most 255 characters; a longer one is a tool error.
- No tool reads clips (O8 is the owner's; until it is answered the answer is
  "never"). The clips folder is not exposed through any MCP read source.
- A deny rule for the clips folder in hosted sessions' `--settings` is spike
  0.7 (open): until then an agent with a shell on the same account can read
  the folder. A fence, not a wall.

## Threat model

| Threat | Where | Control | Test |
|---|---|---|---|
| A copied credential lands on disk | add | marker, ignore list, pattern guard before any write; refusal leaves nothing | `clips-guard.test.ts` (corpus `tests/fixtures/secrets/`, password-manager fixture) |
| A credential reaches the full-text index or a blob | add of a file | file contents guarded as lossy UTF-8 and, when any NUL byte or a BOM is present, as UTF-16LE and UTF-16BE; the index row and the blob are written in the same transaction as the clip | `clips-guard.test.ts` |
| A credential arrives as metadata | add (`--from-app`, MCP client name, name, mime) | source app pattern-checked and guarded, name and mime capped and guarded, a bad mime dropped; residual: formats outside the shared detector's high-confidence rules (stated in Guard) | `clips-guard.test.ts` |
| An add in flight defeats `off` or recreates a purged store | concurrency | settings re-read inside the write transaction; settings published inside the same lock (so an add right after `off`'s `COMMIT` reads off); no folder, no settings or `on: false` refuses `off`; an add never creates the folder or settings | `clips-store.test.ts` |
| A handle opened before a purge acts on a store made after it (its sweep unlinks a new blob, its settings land in the new folder) | purge, concurrency | purge empties the one database in place, never replaces it: every handle shares the same rows and lock; a stale handle's settings change finds no settings file and is refused `off` | `clips-store.test.ts` |
| A purged clip survives in the database file, the WAL or a blob | purge | `secure_delete`, every table emptied and the index dropped in one transaction, blobs swept after `COMMIT` (a sweep that cannot finish fails the purge), WAL truncated (a checkpoint that cannot finish fails the purge); scanned for a marker string in `clips.db`, `-wal`, `-shm` | `clips-store.test.ts` |
| A failed write leaves a row without its blob, or removes a blob another writer just committed | concurrency | no unlink inside a data transaction; a sweep after `COMMIT` (or rollback) in its own transaction unlinks only blobs no row names | `clips-store.test.ts` |
| A failed settings change is undone over a later change by another process | settings | the file renamed into place under the lock is the setting; a failed `COMMIT` rolls back only its prune, the next write prunes by the published policy | `clips-store.test.ts` |
| A read in flight writes `settings.json` back after a purge, re-arming stale handles | open, purge | opening writes `settings.json` only with `create: true`; a missing file reads as off; a settings change on a handle opened before a purge (purge counter) or with `create: false` is refused `off` | `clips-store.test.ts` |
| A `clip rm <id>` typed before a purge removes a clip added after it | purge | the AUTOINCREMENT counters are not reset, so ids are never reused | `clips-store.test.ts` |
| A purged clip's page images stay in the `-wal` while another connection is open | purge | the checkpoint result is read; busy or incomplete fails the purge `busy` with a "run purge again" message | `clips-store.test.ts` |
| A planted name in the clips folder redirects a temp-file write | blobs, settings | random temp names, `O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW`, 0600; purge removes leftover temps; residual: see "What the store does not defend against" | `clips-store.test.ts` |
| Indexed text survives a purge in fts5 shadow tables | purge | a failing `DROP TABLE clips_fts` fails the purge (`incomplete`) instead of reporting success | `clips-store.test.ts` |
| A planted or damaged file at a blob path makes a clip unreadable or wrong | blobs | on every add (also a dedupe hit) anything but a regular file whose sha256 matches its name is replaced by temp + rename; a read refuses a mismatch (`bad-blob`) | `clips-store.test.ts` |
| An agent learns that text is already kept, or keeps someone's clip alive | MCP add | dedupe only within one source app, and none for MCP (`dedupe: false`) | `clips-store.test.ts` |
| A planted symlink in `blobs/` reads a file outside the store | blobs | `O_NOFOLLOW` / `lstat`, regular files only | `clips-store.test.ts` |
| A refusal message leaks the value | add, MCP | messages name the category only (`describeRefusal`) | `clips-guard.test.ts`, `clips-mcp.test.ts` |
| Another local user reads the store | disk | folder 0700, files 0600 (POSIX) | `clips-store.test.ts` |
| Two writers corrupt the store, or both take over a stale lock | concurrency | SQLite `BEGIN IMMEDIATE` (WAL) is the one-writer lock (released by the OS when a process dies); blob writes inside it, blob unlinks in a sweep under it | `clips-store.test.ts` |
| A clip steers a hosted session (escape sequences, ending the bracketed paste, a carriage return) | terminal send | control characters stripped, bracketed paste, never Enter | `clips-terminal.test.ts`, real tmux test (0.8) |
| A clip's line feeds submit lines in a pane without bracketed paste | terminal send | final line feeds dropped; a multi-line clip is pasted only through one server-side `if-shell -F '#{bracket_paste_flag}'` command, so the check and the paste cannot be split; refused (and the buffer deleted by the server) when the flag is empty or `0`; on a tmux server older than 3.7 (no flag, so an environment variable of that name could answer) or of unknown version a multi-line clip is refused before any buffer — the server's `#{version}` decides, never the client's `tmux -V`; residual: a mode switch the program wrote that tmux has not read yet | `clips-terminal.test.ts`, real tmux tests (0.8 / H1, and a no-terminal server test) |
| The window's active pane changes between resolving it and the paste | terminal send | the pane id is resolved once; the server-side flag check and `paste-buffer` aim at that `%id`; an unreadable id refuses before any buffer; residual: a server restarted on the same socket (see "What the store does not defend against") | `clips-terminal.test.ts` |
| `get --out --force` truncates the store through a hard link | `get --out` | after the open the fd is checked: a file with more than one link is refused (`linked`) before its mode or length changes; a FILE ending in a separator is refused (`bad-path`) | `clips-cli.test.ts` |
| A clip is typed into someone's draft | terminal send | lease holder only, G3 wait; the lease re-checked and renewed on every wait step and once more after the buffer is loaded, so a lease taken over during the wait or before the paste sends nothing and deletes the buffer | `clips-terminal.test.ts` |
| An old holder's renewal overwrites a handover | lease | compare-then-rename renewal, re-read after the rename; residual: a handover renamed in between the compare and the rename | `clips-terminal.test.ts` |
| An agent reads private clips | MCP, shell | no read tool; deny rule open (0.7), limit stated above | `clips-mcp.test.ts` |
| The store grows without bound | disk | retention, size caps, prune | `clips-store.test.ts` |
| `stack next` hands out a clip its own write pruned | stack | stacked clips are exempt from retention; `stack next` prunes before it pops | `clips-store.test.ts` |
| Path tricks through a blob name | blobs | names are sha256 hex only, checked on read | `clips-store.test.ts` |
| A credential typed into a text mark lands on disk | marks set | every string of the doc (keys too, escapes decoded) guarded before the lock; a hit writes nothing and keeps the earlier marks | `clips-marks.test.ts` |
| Marks outlive their clip | rm, prune, purge | marks row deleted with the clip (explicit delete and `ON DELETE CASCADE`); purge empties the table in its transaction, secure delete, WAL truncated | `clips-marks.test.ts` |
| Marks written while clips are off | marks set | settings re-read under the write lock, refused `off` | `clips-marks.test.ts` |
| A credential in an earlier copy of a repeated key | marks set | the parsed, guarded value is what is stored, never the raw text | `clips-marks.test.ts` |
| Marks saved onto a clip that retention removes in the same write | marks set | retention runs before the clip is looked up: `not-found`, not ok | `clips-marks.test.ts` |
| A restored store with loose modes | marks set | folder and `blobs/` 0700, `clips.db`/`-wal`/`-shm` 0600 again (POSIX) | `clips-marks.test.ts` |
| Malformed marks crash the editor | app read | each mark checked against what the editor draws; bad ones dropped | `gui/src/v3/clip-marks.test.ts` |
| A search pattern runs away | search | FTS5 query is passed as a quoted phrase string, never as SQL | `clips-store.test.ts` |

## What the store does not defend against

Another process running as the same user can race the store on the file
system: swap a folder for a link between a check and an open, plant files
inside the 0700 clips folder, or hand the input lease over between the last
check and the delivery. The controls draw a different line: the folder's 0700
mode keeps other users out, the guard keeps credentials out of the store, and
C8 already states that an agent with a shell on the same account is fenced,
not walled. The races the reviews raised, each left open on purpose:

- **`get --out` parent swapped for a link after the check.** The path is refused
  with a `..` step, its parent is resolved to its real path and checked to lie
  outside the clips folder, then the file itself is opened with `O_NOFOLLOW`;
  a same-user process that replaces a parent folder with a link between the
  check and the open redirects the write (also into the clips folder).
- **tmux server restarted on the same socket between the pane-id read and the
  paste.** Pane ids restart at `%0` on a new server, so the `%id` read before
  the paste can then name a pane of another session on that server.
- **Lease handed over between the last re-read and the tmux command.** The
  lease is re-read and renewed after the buffer is loaded; a handover renamed
  into place after that re-read and before tmux runs the paste still gets the
  paste.
- **Planted names in the clips folder.** A same-user process can create files
  in `clips/` and `blobs/`. Temp files use random names opened with
  `O_CREAT|O_EXCL` (and `O_NOFOLLOW`), so a planted name cannot redirect a
  write; a planted blob is used only when its content hashes to its name; a
  planted settings file is read as settings (it can only change what the
  person could change with `clip settings set`, and the guard still runs).

## CLI

`agent-nexus clip <command>` (`src/commands/clip.ts`); every command takes
`--json`. Success is `{v:1, ok:true, …}`; a refusal is `{v:1, ok:false, reason,
message, categories?}` and exits 2, a clip, alias or collection that is not
there exits 1, a usage error exits 2.

- `add [TEXT] [--stdin] [--file PATH] [--name N] [--from-app ID] [--marker M]...`
  keeps one clip; exactly one of TEXT, `--stdin`, `--file`. While `settings.on` is
  false it is refused with reason `off` before anything is created. Prefer
  `--stdin` over a positional TEXT: shell history keeps positional arguments,
  even when the guard refuses them. An error never repeats the text or the
  `--file` value. `--stdin` stops reading once the text cap is passed and
  `--file` takes only a regular file (no FIFO, device or directory), reading at
  most the file cap plus one byte; both answer `too-large` before the store is
  opened.
- `list [--limit N] [--starred] [--collection NAME]` → `{clips}`;
  `get <ID|ALIAS> [--out FILE [--force]]` (prints a text clip; a file clip
  needs `--out` to get its bytes, and `get ID --json` without `--out` answers
  the clip's metadata only, never the bytes. An existing file is never
  overwritten without `--force`, reason `exists`; a new file is created
  exclusively with mode 0600. Refused with or without `--force`: a FILE with a
  `..` segment, split on both `/` and `\` on every platform (`bad-path`; a
  lexical `..` on Windows and `link/..` elsewhere name different folders), a
  symbolic link at the destination (`symlink`), a destination inside the clips
  folder (`inside-store`), a name that is `.` (`not-a-file`), and anything but
  a regular file, such as a FIFO or a directory, which is never waited on
  (`not-a-file`, decided before `exists`), a FILE that ends in a path
  separator, `/` or `\` (`bad-path`; the name before it would otherwise be
  written), and a regular file with more than one name, a hard link such as one
  to `clips.db` (`linked`, checked on the open fd before its mode or length
  changes; nothing is written). The destination is the real path of
  FILE's parent, resolved by the OS, plus FILE's name; it is inside when its
  path relative to the real clips folder is empty or does not step out of it
  (`..` alone, `..` plus a separator, or absolute), so a name like `..backup` in
  the folder is inside. That checked path is the one opened. An overwrite sets
  mode 0600 before it truncates and writes. **Not defended:** another process
  of the same user that swaps a folder on FILE's path for a link between the
  check and the open; see § "What the store does not defend against");
  `search <QUERY>` → `{mode, clips}`; `star <ID> [--off]`; `rm <ID>`; `prune` →
  `{removed}`.
- `purge --yes` empties the store whenever the clips folder exists, also when it
  has no `settings.json`: every clip, collection, alias and stack row, every blob
  and `settings.json` are deleted (secure delete, WAL truncated); an empty
  `clips.db` and `blobs/` stay in the folder until `agent-nexus uninstall
  --force`. Afterwards a read is empty and does not recreate `settings.json`
  (a read opens the store with `create: false`), and `add` refuses `off`.
  An absent folder is ok and untouched; without `--yes` it refuses (reason
  `confirm`).
- `alias set NAME ID`: a NAME of digits only is refused (`bad-name`), it would be
  read as a clip id.
- `on`, `off`, `settings`, `settings set <KEY> <VALUE>` (keys `on`,
  `retentionDays`, `ignoreApps` as a comma list, `limits.textBytes`,
  `limits.fileBytes`). The app reads exactly
  `{v:1, on, retentionDays, ignoreApps:string[], limits:{textBytes, fileBytes}}`;
  a bad set is `{v:1, ok:false, error}` with exit 2. Only `on`, `settings set`,
  `collection create` and `purge` open the store with create (`purge` only to
  empty it, and its `settings.json` goes with it). Every other command, also
  `add`, `off`, `prune`, `stack push` and `alias set`, opens it with
  `create: false` and reads a missing folder, `blobs/`, `settings.json` or
  `clips.db` as an empty store with default settings: a read returns the
  defaults or an empty list and creates nothing, and `off` without a store
  changes nothing.
- `collection list|create|rename|delete|add|remove`, `alias list|set|rm`,
  `stack list|push|next|clear`. `stack next` takes the oldest clip off the stack
  and prints its text, or the stored path of a file clip.
- `marks get <ID|ALIAS>` → `{v:1, ok:true, id, marks: <object>|null}`;
  `marks set <ID|ALIAS> --stdin` reads the marks as one JSON line from stdin
  (the app writes one line and cannot close the pipe; without a line break it
  reads to the end; never on argv) → `{v:1, ok:true, id, bytes}`, a refusal
  `{v:1, ok:false, reason: "secret"|"too-large"|"bad-input"|"off"|"busy"|"not-image",
  message, categories?}` exit 2; `marks clear <ID|ALIAS>` → `{v:1, ok:true, id,
  cleared}`. All three open the store with `create: false`: a missing store is
  `not-found` (exit 1) and nothing is created. The app runs `marks get` and
  `marks set` (allowlist `clip-marks-get`, `clip-marks-set`).
- `transforms`, `transform <ID|ALIAS> <TRANSFORM> [--sep S]` print a preview and
  write nothing; a non-text clip is refused with `not-text`.
- `paste <ID|ALIAS> --into <SESSION>` is the C7 path: resolve the session ref, take
  the input lease, `InputLeases.paste`, release in `finally`; never Enter. Only
  hosted sessions: anything else is `not-hosted` (chat sessions are not supported
  yet); a file clip is `not-text`; a held lease is `lease-held`. A pasted clip is
  marked used.
