# Clips — the clip store, its guard and the way into a terminal

The contract between the clip code (`src/clips/`, CLI `src/commands/clip.ts`,
MCP `clip_add`) and its callers. Roadmap:
`agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md` (decisions
C1, C2, C4, C7, C8, C9, C10, C14; steps 1.1–1.4, 3.1, 3.2, 3.4, 4.1, 4.2, 4.4, 4.5, 7.2, 8.1, 9.1). No model
is called anywhere in it; nothing listens on a port.

## Where it lives (O1 (a), C1)

The area lives inside Agent Nexus, off until turned on. `src/clips/` imports
only Node built-ins, files inside `src/clips/`, the vendored shared package
`src/vendor/secret-guard/` and `src/plain-dir.ts` (the folder-confinement
helper, which itself imports only Node built-ins). SQLite comes in through a small interface the
caller passes, so a second host is a host, not an extraction
(`tests/clips-seam.test.ts` fails on any other import). No `packages/` until a
second host exists.

## Store (C2)

```
<root>/clips/            0700   root = $AGENT_SWITCH_HOME or os.homedir()/.agent-switch (as src/profiles.ts)
  clips.db               0600   SQLite (WAL, secure_delete; -wal and -shm beside it): clips, collections, aliases, stack, marks, text checks, collection op log, full-text index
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
  table (marks, clips, collections, collection members, aliases, stack, the
  collection op log and the device id), raises the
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
  pen is part of the picture only once it is rendered, and the marks are not
  rendered for text recognition (§ "Text in pictures" reads the clip's bytes).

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
   write; the message names the category, never the value. A clip's text is
   checked twice: as given, and as a terminal would get it (control
   characters removed, as in C7), so a token split by an ESC is refused too.
   A collection name and an alias are kept in the same store and pass the same
   guard (`ClipsError` `secret`); a refused one leaves no row.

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

## Text in pictures (C4, step 7.5)

A picture can show a credential (a screenshot of a terminal or a token page).
On-device text recognition reads it and feeds C4 (spike 0.11,
`agents/evidence/2026-12-08-on-device-ocr.md`).

- **Which clips:** an `image` clip, a `file` clip whose type is `image/*` or whose
  name ends in an image extension, and any file clip whose bytes start like a
  PNG, JPEG, GIF, WebP, BMP, TIFF or an ISO media file with a HEIF/HEIC/AVIF
  brand as its major brand or among its compatible brands (at most the first 64
  brands of the `ftyp` box are read). The gate follows these formats, not "any
  bytes the recognizer could decode": a format outside the list (a PDF, an ICO,
  a PSD) is a plain file, guarded as text only (stated limit).
- **The recognizer** is given by the host (`OpenOptions.recognizeText`,
  `src/clips-ocr.ts` through `src/clips-host.ts`; `src/clips/` imports nothing
  else). On macOS it runs a precompiled helper (`scripts/nexus-ocr.swift`, Vision
  `accurate`, language correction off) with the picture on **stdin** (never a
  temp file, never on argv), a fixed argument, a small environment, a 20 s
  timeout (SIGKILL) and a 1 MiB output cap; the helper refuses more than 64 MB
  of input and pictures over 80 million pixels. The helper is
  `$AGENT_NEXUS_OCR_HELPER` (an absolute path; `off` for none), else `nexus-ocr`
  beside the compiled `dist/clips-ocr.js`; it is never looked up on `PATH` and
  never compiled on the person's machine. Elsewhere, with no helper, or when it
  fails, times out, says too much or answers anything but
  `{"v":1,"lines":[strings]}`, the answer is **null: not checked**, never "no
  text". More than 2,000 lines or a line over 4,096 characters is also null,
  never cut to fit (a token past the cut would pass as checked); the helper
  exits non-zero instead of dropping lines.
- **At add,** after the cheap refusals (clips off, over the file limit, an
  ignored app, a pasteboard marker: no picture that would not be kept is read)
  and before the write lock (recognition can take seconds): the lines go
  through the guard raw, normalized (look-alike characters mapped: `Ø`/`ø`/`Θ`
  and `@` inside a run of letters and digits to `0`, Cyrillic and Greek
  look-alikes to Latin, dashes to `-`; `AKlA`/`AK1A` to `AKIA`, `Alza` to
  `AIza`), normalized and upper-cased (a base32 key read in the wrong case), and
  as each two neighbouring lines joined with a space (a keyword on the line
  above) and without one (a token wrapped over two lines). A hit refuses the
  add `secret` (category only) and writes nothing: no row, blob, index entry or
  check. Otherwise the clip is kept, and a row in `text_checks` records that
  text recognition read it. With no recognizer it is kept **not checked**. While
  clips are off the recognizer is not run.
- **Before a picture leaves the machine or enters a session** (`clip send`,
  `clip paste --into` a chat, `clip devices sync` on either side): the
  recognizer, when there is one, reads it again (the rules may have grown; a
  picture kept without one may be read now). A credential refuses `secret`
  **also with `--yes`**: C4 sends no hit. The hit is recorded with the clip
  (`text_checks.hit`, its categories only): from then on that clip, and any clip
  with the same bytes, is refused `secret` without reading again, also where
  no recognizer runs and also with `--yes`; a later clean read never clears it. A picture it read clean goes. When
  nothing could read it now, the recorded check decides: a picture not checked
  is refused `unchecked-image` with the command that confirms it (`clip send
  <ID> <HOST> --yes`, `clip paste <ID> --into <SESSION> --yes`, `clip devices
  sync <HOST> --yes`); with `--yes` it goes. The far side of a sync never has a
  confirm: it keeps its unchecked pictures (reported `unchecked-image` in
  `refused.there`); run the sync on that machine with `--yes`. A sync reads at
  most for 60 s per message and side (a read starts only while the time spent
  plus one read's 20 s timeout stays within it), so a side answers well within
  the 120 s ssh call; a picture past the budget is kept, or sent, as not
  checked (`unchecked-image` without `--yes`), and the report counts what was
  really kept and sent. `clip receive`
  and a sync's received clips go through the receiving store's own add, so its
  recognizer applies there.
- **What does not move a picture:** `remote-list` and `devices show` carry
  names and sizes only, never bytes; MCP's `clip_add` keeps text only and no
  tool reads clips; `clip get --out` writes to this machine.
- **`text_checks`:** one row per picture clip read: when, and whether a
  credential was found (`hit`, with the categories only). No recognized text
  is ever stored. A table from before the `hit` column gets it on open.
- **The way out:** `text_checks` rows go with their clip on `rm`, prune and
  purge (and `ON DELETE CASCADE`); a store from before this table gets it on
  open, and its pictures count as not checked.
- **Stated limits:** text recognition is best effort. It misses small, low
  contrast, blurred, rotated, partly covered or split text, unusual fonts, every
  frame but the first, a QR code, and a token mangled past the normalization
  (spike 0.11: 6 of 7 synthetic tokens exact). A picture is "checked as far as
  text recognition sees it", never "clean". No helper ships yet (release work),
  so today every picture is not checked and asks before it leaves. A check
  recorded at add is not redone on a machine without a recognizer, so a guard
  rule added since is applied to a picture only where a recognizer runs.

## Into a hosted terminal (C7)

`InputLeases.paste` puts a clip into a hosted session's input line. Before it
does, `clip paste` passes the text the lease would send (`pasteText`: the
cleaning below, final line feeds stripped) through the guard again
(`ClipStore.checkOutgoing`): a clip kept before the guard learned a pattern is
refused `secret` with its categories, and nothing is sent. The check runs
before the destination is resolved, so such a clip answers `secret` (exit 2)
even for a destination that would answer `not-hosted`.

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

## To another machine (C9)

`agent-nexus clip send <ID|ALIAS> <HOST>` (`src/commands/clip-remote.ts`) puts
one clip into the clips of another machine of the owner, over the owner's own
`ssh`. Nexus never listens, opens no port, makes no account and runs no server:
the other side is `agent-nexus clip receive`, started by the owner's sshd.

- **Off on both sides** until `agent-nexus remote clips on` (`remote.json`
  `clips`, default `false`, shown by `remote status`). The sender refuses `off`
  before it looks up the clip, and reads the switch again right before it starts
  `ssh`; the receiver refuses `off` before it reads stdin or opens the store,
  and reads the switch (and `clip on`) again once the frame is in, right before
  the add — a `remote clips off` while a clip was on its way saves nothing.
  `remote.json` is changed under a writer lock (`remote.json.lock`, created
  exclusively, holding the writer's pid, removed after the write; a lock whose
  pid is gone or that is older than 10 s is cleared), each write through its
  own temp file and one rename, so `remote ssh on` cannot restore `clips: true`
  over a concurrent `remote clips off`. The receiver also needs
  clips on (`clip on`): a store that is off or was never created is refused
  `off` and nothing is created.
- **Host:** `^[A-Za-z0-9][A-Za-z0-9._@:-]{0,253}$`, else `bad-host` before
  anything runs. No leading `-`, so a host can never be read as an ssh option
  (`-oProxyCommand=…`), and no shell, quote, space, slash or URL character.
- **The call:** `ssh -o BatchMode=yes -o ConnectTimeout=15 -- <HOST> agent-nexus
  clip receive --json`, spawned from `PATH` with an argument list, no shell. The
  remote command is fixed; `--` ends ssh's options (and stops OpenSSH from
  reading options after the host). BatchMode never prompts for a password or a
  host key. The whole call is ended after 120 s (`timeout`; the clip may have
  arrived, the message says where to look).
- **The frame:** the clip goes on stdin as one JSON line, never on argv:
  `{v:1, kind: "text"|"file"|"image", name?, mime?, sha256, data}`, `data` the
  clip's bytes in base64 (a text clip's UTF-8). Before it is written the sender
  re-checks the size caps (text 1 MB, a file 20 MB) and runs the clip (text or
  the file's texts, its name and mime) through the guard again — a rule added
  since the clip was kept refuses it `secret`, and nothing leaves.
- **Receive:** reads one line from stdin, at most the base64 of the file cap
  plus 8 KiB (`too-large` beyond it, reading stops). The frame is strict: a line
  that is not UTF-8 (decoded fatally, never repaired), an unknown field, another
  version or kind, bad base64 (canonical and padded, checked by length, one
  character class and a re-encode, never a per-group pattern), bytes that do
  not match the `sha256`, or a text clip that is not UTF-8 is refused
  `bad-input`. The
  name is the sender's claim: only its last path part, control characters
  removed, at most 255 characters. Then the bytes go through this machine's
  own `ClipStore.add` with the source app `remote:ssh`, so every guard layer of
  § Guard runs here, with this machine's ignore list and limits; a refusal
  writes no file, row or index entry and answers the category only. A kept clip
  is put into the collection **Inbox** (created when missing; an existing
  collection of that name is used). The add and the collection are two writes:
  filing finds or makes Inbox and adds the clip, tried up to three times when a
  concurrent delete or create gets between; if it still fails, the clip is kept
  outside Inbox and the reply is a success without `collection` — never a
  refusal for a clip that was kept.
- **Retention:** a clip in a collection is exempt from retention (§ Store), so a
  received clip stays until it is removed — `clip rm`, `clip collection remove
  Inbox <ID>`, `clip collection delete Inbox` (then retention applies again) or
  `clip purge --yes`.
- **Replies:** stdout's last line `{v:1, ok:true, id, kind, bytes, sha256,
  collection?}` (exit 0; `collection: "Inbox"` only when the clip is in it), or
  `{v:1, ok:false, reason, message, categories?}` (exit 2). The text itself is
  never echoed. The sender keeps the last 64 KiB of stdout (earlier output, a
  login banner, is dropped first; a partial first line is never read; more than
  4 MiB past that ends the call, `too-large`) and reads the last line that is a
  `{v:1, ok}` object. It checks the reply strictly: `sha256` equal to what it
  sent, `id` a positive safe integer, `kind` and `bytes` equal to the clip sent
  (`bad-reply` otherwise); `collection` is kept only when it is exactly `Inbox`,
  so no other string of the peer's is shown. A refusal's reason is passed on
  only when it is `[a-z-]{1,40}`, its message with control characters removed
  and the host in front. Its own reasons:
  `off`, `bad-host`, `not-found` (exit 1), `too-large`, `secret`, `no-ssh`
  (ssh not on PATH), `ssh-failed` (exit 255), `no-receiver` (exit 127:
  `agent-nexus` is not on the PATH a command run over ssh gets), `timeout`,
  `bad-reply`.
- **Receiving runs nothing else:** no paste, no send into a session, no model.
  History is not replicated; only the one clip moves. Typing into a session is
  the separate, opt-in call of § Draft into a session on another machine.
- **Way out:** `agent-nexus remote clips off` on a machine stops it sending
  and receiving clips; received clips go as above; `uninstall --force`
  removes `remote.json` with the root.
- **Stated limits:** ssh is the authentication, and an ssh login is the owner;
  `clip receive` is a narrow convenience, not a sandbox. The receiver trusts
  nothing in the frame but checks it as above; the sender trusts the reply only
  for the id it names.

## Draft into a session on another machine (O6)

`agent-nexus clip send <ID|ALIAS> <HOST> --draft <SESSION>` (`src/commands/clip-draft.ts`)
puts the clip into a hosted session on the other machine as a draft that is
sent from there by hand. Decided default (council 2026-12-15, roadmap O6): a setting,
off by default, built on top of the Inbox.

- **Switch:** `agent-nexus remote clip-drafts on|off` on the machine that is
  typed into (`remote.json` `clipDrafts`, default `false`, shown by `remote
  status` and `remote --json`; Settings › Clips › Paired machines has the same
  switch). Turning it on is a raise (`docs/contracts/remote.md`): refused from
  inside an agent session and where the process table cannot be read. It needs
  `remote clips on` on both sides as well.
- **Before anything is sent:** SESSION must be a hosted session key,
  `^[a-z][a-z0-9-]{0,31}/[A-Za-z0-9._@+-]{1,64}/[A-Za-z0-9-]{8,64}$`
  (`bad-session`), and HOST must be in this machine's paired list (`clip devices
  add`, else `not-paired`). The sender writes the target to stderr before it dials.
- **Inbox first:** the clip goes exactly as in § To another machine. Only once
  the receiver answers that the clip is in Inbox does a second call run: `ssh -o
  BatchMode=yes -o ConnectTimeout=15 -- <HOST> agent-nexus clip draft-receive
  --json`, with one JSON line on stdin `{v:1, clip, sha256, session, from}`
  (`clip` the Inbox id the receiver named, `from` this machine's host name cut to
  `[A-Za-z0-9_-]`, else `another-machine`). A file or image clip, or a clip the
  receiver could not file in Inbox, is not drafted (`not-text`, `not-in-inbox`).
  A failed draft never loses the clip: it is in the Inbox either way.
- **The far side decides alone**, in this order, each refusal answering a reason
  and typing nothing: `remote clips` off (`off`), `clip-drafts` off
  (`drafts-off`, before stdin is read), clips off; a frame at most 4 KiB, strict
  (unknown field, version, pattern → `bad-input`); both switches read again; the
  clip must be a text clip in Inbox with the source `remote:ssh` whose UTF-8
  bytes hash to `sha256` (`not-found` otherwise: never any other clip there); the
  guard again (`secret`); a bare menu choice such as `1` or `y` (`choice`); a
  session whose input a chat bridge holds (`chat-open`: the window alone knows
  whether its message box is empty, so it is the Inbox only); a session tmux
  does not host there (`not-hosted`).
- **Typing:** the far side takes the session's input lease itself at that
  moment (holder `remote-draft-<pid>`, kind `remote`); a live holder refuses it
  `lease-held`, and a lease that moves while it waits too. Then
  `InputLeases.paste` with `emptyInput` (§ Into a hosted terminal): the G3 wait
  for a person typing (`typing`), an empty input line only (`not-empty` for a
  draft there or no input line), no open menu, looked for in the screen read and
  by the server in the same command as the paste (`menu`), control characters
  stripped, carriage returns turned into line feeds, final line feeds dropped,
  one bracketed paste, a multi-line clip only where the pane's
  `bracket_paste_flag` is on (`no-multiline`), never Enter. The lease is released
  afterwards.
- **Marker:** the window gets the tmux option `@nexus-draft` = `draft from <from>
  at <ISO time>, not sent`, and the same line as a status message for 8 s to
  clients attached at that moment.
- **Replies:** the far side answers `{v:1, ok:true, session}` or `{v:1,
  ok:false, reason, message}` (exit 2); the sender accepts success only for the
  session it named (`bad-reply`). `clip send` keeps exit 0 once the clip arrived
  and adds `draft: {ok:true, host, session}` or `draft: {ok:false, reason,
  message}`.
- **Way out:** `agent-nexus remote clip-drafts off` there (or `remote clips off`
  on either side, or `clip devices rm <HOST>` here).
- **Stated limits:** the empty-input check reads the screen (Claude Code and
  Codex prompt marks, `src/host/prompt.ts`); a program that draws no such line is
  refused, never guessed. The status message reaches only clients attached at
  that moment; the window option stays until the window closes. An ssh login is
  the owner (§ To another machine): the narrow command limits what this path
  does, not what an ssh login can do.

## Devices and collection merge (C9)

History is not replicated. A **paired device** is a host the owner listed; the
Devices view asks it live, and only **collections** merge
(`src/commands/clip-devices.ts`, `src/clips/oplog.ts`). Everything runs over the
owner's own `ssh` as in § "To another machine": nothing listens, no port, no
account, no server.

- **Pairing is a local list.** `clip devices add <HOST>` (host pattern as `clip
  send`, else `bad-host`; at most 32, else `too-many`) writes
  `<root>/clip-devices.json` (`{v:1, hosts}`, 0600, temp file and rename,
  read-change-write under `clip-devices.json.lock` like `remote.json`, so two
  adds at once keep both);
  `clip devices rm <HOST>` removes it (ok also when it was not there). It grants
  nothing: `show` and `sync` refuse an unpaired host (`not-paired`) and run only
  while `remote clips` is on on this machine (`off`), before ssh starts; the
  other machine needs `remote clips on` and clips on (`clip on`), else it
  answers `off` before it reads stdin or writes anything. Both sides read the
  switch again before each ssh call and before each write (the far side once
  its message is in, this side before it applies the answer), so `remote clips
  off` during a sync stops it before anything more is written.
- **Live query.** `clip devices show <HOST> [--limit N]` (1-200, default 20)
  runs `ssh -o BatchMode=yes -o ConnectTimeout=15 -- <HOST> agent-nexus clip
  remote-list --json --limit <N>`: a fixed command, only a number on argv,
  nothing on stdin. The far side answers its newest clips as metadata: `{id,
  kind, name, bytes, createdAt, starred, collections, preview?}`. Never bytes.
  `preview` is a text clip's first 80 characters on one line (control
  characters as spaces), passed through the far side's guard again and left out
  on a hit: without it the rows could not be told apart, and the owner owns
  both machines. A row names at most 50 collections (the far side cuts there).
  The reply is checked strictly (an unknown field, a wrong type, more rows than
  asked for, more than 50 collections in a row or a longer preview refuse it
  all, `bad-reply`); names lose their control characters, and the human output
  of `show` and `remote-list` prints every C0/C1 control as a space. **Nothing
  received is written on the asking side**: no cache, no row, no file.
- **The op log.** Every collection change — create, rename, delete, add a clip,
  remove a clip — appends one op to `collection_ops` in `clips.db` **inside the
  same write transaction** (a write that fails leaves no op). An op is `{d, s,
  t, o, c, n?, k?}`: `d` this store's device id (16 hex, in `sync_meta`, made on
  first use), `s` its counter, `t` its clock in ms, `c` the collection's uid
  (32 hex, a new `uid` column of `collections`), `n` a name (create, rename),
  `k` a clip key `<kind>:<sha256>` of its bytes (a text clip's UTF-8; add,
  remove). Clips are named by content, never by a store's local id. A
  collection's uid is a hash of its name when it is created (so an `Inbox` made
  on two machines is one collection), a random one when a renamed collection
  here already holds that hash. A collection made before the log gets its uid,
  a create and an add per member once, on its next change or sync; a name of
  such a collection that the guard refuses (kept before names were guarded) is
  never written into the log: the collection gets a random uid and the name
  `Collection <first 6 of its uid>`, here and in the log. `clip rm`
  logs a remove from every collection the clip was in (unless another member
  there has the same content), so a sync does not bring it back. Retention
  never removes a collected clip (§ Store), so it never needs an op.
- **Merge semantics** (`mergeOps`, pure: the collections a store shows are a
  function of the set of ops it holds, so the same ops in any order give the
  same collections). Ops are totally ordered by (`t`, `d`, `s`). Per
  collection, its **name** is the last create or rename (last writer wins); a
  **delete is a tombstone**; the collection exists when its last create, rename
  or add comes after its last delete. Per (collection, clip key) the clip is a
  **member** when the last of its adds, its removes and the collection's
  deletes is an add — so an add after a delete revives the collection with that
  clip only, and the later of a concurrent add and remove wins. Two ops with
  one (`d`, `s`) keep the one whose fields sort last, in the merge **and in the
  stored log** (applying the winner replaces the loser), so both sides end
  with the same log. Two collections ending with one name: the smaller uid
  keeps it, each other gets a bracketed part of its uid (6, 8, 12, 16 or 32
  characters, then a counter after it), allocated against every name the
  result holds, so a suffix never equals another name (a literal `Work
  (abcdef)` included). Applying rebuilds the local `collections` and members
  from the whole log and logs nothing itself; a member is the clip already in
  the collection with that content, else the oldest clip with it.
- **Incoming ops.** Applying refuses, by reason and never the value: an op
  that does not parse (`bad-input`, also a counter above 2^40), one under this
  store's own device id (`own-device`: only this store writes its ops), one
  stamped more than 24 h past this store's clock (`future`), and a name the
  guard refuses (`secret`). **A local op always sorts after what the store
  holds:** its counter is this device's highest + 1, and its time is this
  clock but never at or below the latest op the store holds for that
  collection (+1). So an owner's later local action — recreating a collection
  a peer deleted, a rename — beats every op accepted before it, also one a
  peer stamped up to a day ahead.
- **Sync.** `clip devices sync <HOST>` runs `ssh … -- <HOST> agent-nexus clip
  sync --json` at most twice, one JSON line on stdin each time:
  1. `{v:1, step:"ops", ops}` — every op here. The far side parses every op
     before it applies any, applies them, and answers its ops this side did
     not send (compared by whole content, so one id with two contents goes
     back and both sides keep the winner), the member keys it lacks (`want`)
     and the member keys it may send (`offer`).
  2. Only when a member is missing on either side: `{v:1, step:"clips",
     clips, fetch}` — the frames (§ "To another machine", same shape) for keys
     in `want` this side may send, and every key this side lacks that is in
     `offer` (up to 4096); the far side keeps the frames and answers the
     frames for `fetch`: the first 64 it does not refuse, so a member it
     refuses every time does not keep the ones after it from arriving.

  **What a side may send.** A clip is sendable only when it is a member of a
  live collection through an add **this store's own device wrote** that no
  later remove or delete undid, or when it arrived through a sync (source app
  `remote:sync`: another paired device sent it, so it is collection content).
  Each side fixes that set before it applies the other side's ops in the
  exchange and sends only keys in it (and still in it after): ops a peer
  wrote — under any device id but this store's own, which is refused — never
  make a clip here sendable, so a peer that knows a hash of a clip in this
  machine's history cannot pull it by adding it to a collection.

  A frame leaves only through the sender's `outgoing` check (the size caps and
  the guard again, also when a rule was added since the clip was kept; a hit
  is refused `secret` and nothing leaves) and is kept only through the
  receiver's full `ClipStore.add` (every layer of § Guard, source app
  `remote:sync`); a refusal writes no file, row or index entry and is reported
  by reason and category only (`refused.here`, `refused.there`). A side keeps
  only frames whose key its merged collections name and it lacks (else
  `not-wanted`) and sends only sendable member clips: **history outside
  collections is never sent**. Every frame of a message is decoded and its
  bytes counted before the first is kept: more than 32 MiB refuses them all
  (`too-large`, nothing written); then each is added on its own, and one whose
  add fails is reported while the others are kept. Op names pass the guard on
  the way in (a hit skips that op, `secret`) **and on the way out** (an op
  whose name the guard refuses now — a rule added since — is withheld and
  reported `secret`). Both sides refuse a message with an unknown field or
  step (`bad-input`). Applying ops is refused while clips are off, and then
  nothing is written.
- **Caps.** At most 20 000 ops and 64 clips per message, 32 MiB of clip bytes
  per message (members past it wait for the next sync; `missing` counts what is
  still absent), one stdin line up to the cap that follows from those (not
  UTF-8: `bad-input`), and the same cap on the stdout tail kept (output before
  the answer is dropped first; more than 4 MiB past the cap ends the call,
  `too-large`). The cap is on the **log**, not only on one message: a sync
  whose ops would leave either log over 20 000 is refused `too-large` before
  anything is applied, so two stores never merge into one that cannot start a
  sync again; there is no compaction yet.
- **Replies.** `{v:1, ok:true, host, sent:{ops, clips}, received:{ops,
  clips}, refused:{here, there}, missing, collections}`; refusals as `clip
  send` (`off`, `bad-host`, `not-paired`, `no-ssh`, `ssh-failed`,
  `no-receiver`, `timeout`, `too-large`, `bad-reply`), exit 2.
- **Purge and `rm`.** `clip purge` empties the op log and the device id with
  everything else; a later sync with a paired host brings that host's
  collections (and their clips) back — to stop that, `clip devices rm` or
  `remote clips off` first. A clip removed with `clip rm` leaves a remove op,
  so the other machine drops it from its collections on the next sync (the clip
  itself stays in its history there).
- **The app** (Settings › Clips › Other machines,
  `gui/src/v3/settings-clip-devices.tsx`) lists the paired hosts, pairs and
  unpairs one, shows a host's newest clips (rendered, never kept) and syncs
  collections, through the allowlist entries named in § CLI.
- **Way out:** `clip devices rm <HOST>`; `remote clips off` on either machine
  stops show and sync; `clip purge --yes` empties the log; `uninstall --force`
  removes the root with `clip-devices.json`.
- **Stated limits:** the order is by each machine's clock: a machine whose
  clock runs ahead (up to the 24 h accepted) wins concurrent renames and
  adds/removes, until the owner's next local action on that collection. A
  paired host is trusted as an ssh login is (§ "To another machine") for
  collection **content**: it can add, rename and delete collections, and put
  clips it holds into them, under any device id but this store's own. It
  cannot make this machine send a clip that is not sendable here. Two stores
  that share one device id (a copied `clips.db`) refuse each other's ops. An op
  one side's guard refuses is skipped there, so the two sides can differ by that
  op. A member whose clip neither side has, or that the giving side refuses
  beyond the first 4096 offered keys, stays in the log and is reported as
  `missing`. A clip that arrived through a sync stays sendable while it is a
  member, also to a third paired device.

## Into a chat (C7)

`clip paste <ID> --into <SESSION>` on a session whose chat is open in the
window (its bridge holds the input lease, `bridge:<pid>`, not stale) puts the
clip into that chat's **composer**, never into a turn. The person reads it
there and presses Send.

- **Route.** A chat that holds the session wins, as for `send` (`routeOf`): the
  draft path. Otherwise a hosted session takes the terminal path above,
  unchanged, unless the host registry marks it parked for the chat view: its
  window shows a notice then, so it is `no-bridge` even when the bridge's lease
  is gone or stale (`send` routes such a session to its chat the same way;
  `tests/parked-local-input.test.ts`). Otherwise refused, nothing written: `no-bridge` ("open the chat in
  the window first") when a bridge's lease is left behind or the library knows
  the session as a chat; `not-hosted` for anything else. The route is decided
  before the clip's kind: an image clip into a closed chat is `no-bridge`, and
  `not-text` is only for a hosted terminal.
- **Through the bridge inbox** (`src/bridge/inbox.ts`, kind `draft`): one
  request file, mode 0600 in a 0700 folder, written by temp file and rename.
  The bridge takes it (claimed by rename, so a withdrawal and a take never both
  succeed), writes one `{bridge:"draft", text, attachments}` line on stdout
  (docs/contracts/session.md) and acknowledges `applied` ("handed to the chat
  window, not sent"): the line was written for the window, not shown by it, so
  the CLI says it handed the clip to the chat, never that it is in the message
  box. The applier never
  calls the agent: no `send`, no approval; it is not held back by a running
  turn, since the composer is the person's. The 120 s rule applies: an older
  request is `expired` and never put in.
- **The CLI waits** up to 5 s for the acknowledgement (the bridge reads its
  inbox every 300 ms), then takes the request back; a bridge that
  wakes later finds nothing. The request file is gone once taken (or taken
  back), and the CLI removes the acknowledgement after reading it; old ones are
  swept after 10 minutes. A clip is marked used only on `applied`.
- **Text** has its control characters stripped as for a terminal
  (`cleanForTerminal`: C0 but tab and line feed, DEL, C1; `\r\n` → `\n`), so the
  person sees exactly what will be sent. Over the inbox cap (64 Ki characters,
  `MESSAGE_MAX`) it is refused `too-large` before anything is written. The text
  passes the store guard (`refuseSecrets("bridge-inbox", …)`) before it is
  written, as a `message` does; a hit is refused `secret`, nothing written.
- **Request size.** The bridge checks a request file's size before reading it
  (`lstat`, then `fstat` on the opened file) and reads exactly that many bytes:
  a file over `REQUEST_MAX_BYTES` (64 Ki characters at six JSON bytes each, plus
  64 KiB) or one that is not a regular file is invalid unread and removed. This
  holds for every kind (`answer`, `message`, `draft`).
- **The window** (`gui/src/v3/adapter/useBridge.ts`, `composer.tsx`) appends the
  text to what is typed — after a line break, never over it — and never sends.
  Drafts wait in a queue, numbered in arrival order, so two that arrive in the
  same moment both go in, in order. The composer takes every draft in the queue
  (also one waiting when it mounts) and tells the queue (`takeDrafts`), which
  lets go of it: a composer mounted later never puts it in again. A one-line
  notice says a clip came from outside. Text that came from a draft is never
  run as a local slash action (`/clear`, `/compact`) until the person types in
  the box; Send sends it as text. Send keeps the first line's indent (a pasted
  code block); only blank lines before it and whitespace at the end go, for
  typed text too.
- **Image clips** (an `image` clip, or a `file` clip whose blob starts with PNG,
  JPEG, GIF or WebP bytes, checked by `sniffImage` after `readBlob` verified the
  hash) go as their **blob digest** (`{sha256, name}`), never a path: a request
  carrying anything but a lowercase sha256 is invalid, and a planted `path`
  field is ignored. The bridge builds `<real root>/clips/blobs/<sha256>` itself
  (`clipBlobPath`) when it decides, and takes it only as a regular file whose
  real path (`realpathSync.native`) is exactly that: a link or junction as the
  blob, as `blobs` or as `clips` is refused, and the whole draft is `rejected`
  ("a clip image is not in the store"). Writing the request checks the same.
  Only that checked path goes on the `{bridge:"draft"}` line. The window reads
  that path itself (`image_read`, images only) into
  an **inline image** chip. So the agent gets the picture, never a path into the
  clips folder: a `{path}` attachment inside the session's folder would become
  an `@path` reference, and a chat whose folder is the home folder would then
  point the agent at the clips folder (C8). No byte of the clip is copied
  anywhere new. An image that cannot be read is said in the composer and not
  added.
- **Any other file clip** is refused `not-image`: putting it in would mean
  staging a copy of its bytes for the agent (`src/bridge/attachments.ts`),
  which the store does not do. Copy it instead.
- **Way out:** the request file is removed when taken or taken back, the
  acknowledgement by the CLI after reading (else swept after 10 minutes);
  nothing else is written. The draft lives only in the composer until sent or
  cleared.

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
- **Deny rule in hosted sessions (C8).** Every Claude session the host
  starts or respawns gets `--settings <root>/host/hooks-settings.json`
  (`src/host/tmux-host.ts` `ensureHookSettings`), which carries, beside the
  hooks, `permissions.deny` = `Read(//<root>/clips/**)` and
  `Edit(//<root>/clips/**)` — and the same two for the real path when `<root>`
  is reached through a link (macOS `/var` → `/private/var`). `//` is Claude's
  form for a path from the file-system root; a Windows drive path is written
  `//c/…`. A root whose POSIX path holds `( ) * ? [ ] ! \` or a line break
  gets no rule rather than a wrong one: `\` escapes and `* ? [ ]` match in a
  pattern, so the rule would cover another path, and a rule Claude cannot
  parse could cost the hooks in the same file. The rules are written whether clips are on or
  not, since the folder may appear while a session runs. The file is written
  to a temp name and renamed, so a session starting meanwhile never reads half
  of it. Way out: the file is rewritten on every hosted start, and
  `uninstall --force` removes the root. `tests/tmux-host.test.ts` pins the
  file's shape.
- **What the rule does not cover — a fence, not a wall.** Claude's `Read` and
  `Edit` rules govern its own file tools and the shell commands Claude can
  read a path out of; these paths still reach the folder: a program the
  session runs that opens the files itself (a script, `sqlite3` started
  indirectly); an MCP server or a hook the session runs; a Codex or
  Antigravity session (no `--settings`); a Claude session the person starts
  outside the host; a managed policy that lets Claude use managed rules only;
  any other program running as the same user. Spike 0.7 (2026-12-16, one
  haiku session on Claude 2.1.332 given the file `ensureHookSettings` wrote for
  a root reached through a link): `Read` of the clip through the link and
  through the real path were both refused, a file outside the folder was read.
  Not shown: the shell and MCP paths above, which the rule does not claim.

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
| The clips folder or `blobs/` is (or is swapped for) a link or junction, so clip bytes, settings or deletes reach a folder outside the state root | open, blobs, settings, prune, purge | open makes both as plain folders below the parent's real path and refuses a link (`confineDir`); `clips.db` is created with `O_NOFOLLOW` and the folder checked again after SQLite opens it; every write checks the folder first, blobs and `settings.json` go through `writeConfined` (checked around the temp file and the rename, bytes truncated away on a swap); a blob read checks before and after; a prune lists and a sweep deletes nothing while `blobs/` is not the folder checked (purge fails instead) | `clips-confinement.test.ts` |
| A refusal message leaks the value | add, MCP | messages name the category only (`describeRefusal`) | `clips-guard.test.ts`, `clips-mcp.test.ts` |
| Another local user reads the store | disk | folder 0700, files 0600 (POSIX) | `clips-store.test.ts` |
| Two writers corrupt the store, or both take over a stale lock | concurrency | SQLite `BEGIN IMMEDIATE` (WAL) is the one-writer lock (released by the OS when a process dies); blob writes inside it, blob unlinks in a sweep under it | `clips-store.test.ts` |
| A clip steers a hosted session (escape sequences, ending the bracketed paste, a carriage return) | terminal send | control characters stripped, bracketed paste, never Enter | `clips-terminal.test.ts`, real tmux test (0.8) |
| A remote draft lands in the wrong session or on a machine not the owner's | remote draft | exact session key pattern, paired hosts only, ssh BatchMode and known hosts, the far `clip-drafts` switch (off by default, a raise), the target named before dialing, a marker in the far window | `clips-draft.test.ts`, `clips-draft-sshd.test.ts` (real sshd) |
| A remote draft submits itself or picks a menu option | remote draft | `emptyInput` paste: control characters and carriage returns removed, bracketed paste, never Enter, no menu, no bare choice | `clips-draft-sshd.test.ts` (real sshd and tmux: CR, ETX and an early paste end in the clip arrive as one bracketed paste without CR) |
| A remote draft races a person or another holder | remote draft | the far side takes the lease at typing time; a live holder or a person typing refuses; the clip stays in Inbox | `clips-draft-sshd.test.ts` |
| A remote draft names a clip the far machine had for itself | remote draft | only a `remote:ssh` text clip in Inbox with the sent sha-256 (`not-found`) | `clips-draft.test.ts` |
| A clip's line feeds submit lines in a pane without bracketed paste | terminal send | final line feeds dropped; a multi-line clip is pasted only through one server-side `if-shell -F '#{bracket_paste_flag}'` command, so the check and the paste cannot be split; refused (and the buffer deleted by the server) when the flag is empty or `0`; on a tmux server older than 3.7 (no flag, so an environment variable of that name could answer) or of unknown version a multi-line clip is refused before any buffer — the server's `#{version}` decides, never the client's `tmux -V`; residual: a mode switch the program wrote that tmux has not read yet | `clips-terminal.test.ts`, real tmux tests (0.8 / H1, and a no-terminal server test) |
| The window's active pane changes between resolving it and the paste | terminal send | the pane id is resolved once; the server-side flag check and `paste-buffer` aim at that `%id`; an unreadable id refuses before any buffer; residual: a server restarted on the same socket (see "What the store does not defend against") | `clips-terminal.test.ts` |
| `get --out --force` truncates the store through a hard link | `get --out` | after the open the fd is checked: a file with more than one link is refused (`linked`) before its mode or length changes; a FILE ending in a separator is refused (`bad-path`) | `clips-cli.test.ts` |
| A clip is typed into someone's draft | terminal send | lease holder only, G3 wait; the lease re-checked and renewed on every wait step and once more after the buffer is loaded, so a lease taken over during the wait or before the paste sends nothing and deletes the buffer | `clips-terminal.test.ts` |
| An old holder's renewal overwrites a handover | lease | compare-then-rename renewal, re-read after the rename; residual: a handover renamed in between the compare and the rename | `clips-terminal.test.ts` |
| A clip pasted into a chat is sent as a turn without the person | chat draft | the inbox `draft` kind goes only to the composer line (`{bridge:"draft"}`); the applier never calls `send`; the window appends and never submits | `packages/agent-core/test/act.test.mjs`, `bridge-inbox.test.ts`, `gui/src/v3/composer-draft.test.tsx` |
| A pasted clip overwrites what the person typed | chat draft | appended after a line break; taken once per draft number | `gui/src/v3/composer-draft.test.tsx` |
| A draft is lost while the CLI said it went in | chat draft | drafts queue (no single slot); the composer takes every waiting one, also on mount, and only then does the queue let go; the CLI says "handed to the chat", not "in the message box"; an image the window cannot read is said in the composer | `gui/src/v3/adapter/useBridge.test.tsx`, `gui/src/v3/composer-draft.test.tsx`, `clips-chat.test.ts` |
| A pasted `/clear` or `/compact` runs a local action on Send | chat draft | text from a draft is never a slash action until the person types in the box | `gui/src/v3/composer-draft.test.tsx` |
| A clip steers a chat through control characters | chat draft | `cleanForTerminal` before the inbox; the person sees the text before sending | `clips-chat.test.ts` |
| A credential in a clip sits in the inbox file | chat draft | the store guard before the write (a hit writes nothing); 0600 file in a 0700 folder; removed when taken or taken back, the acknowledgement removed by the CLI | `bridge-inbox.test.ts` |
| A planted draft makes the window read or attach any file | chat draft | a request names an image by sha256 only, never a path; the bridge builds the path and takes only a regular file whose real path is `<real root>/clips/blobs/<sha256>` (no link, no junction, no `..`), checked on write and when it decides (else rejected); the window reads images only (`image_read`); the person sees the chip before sending | `bridge-inbox.test.ts` |
| A planted huge request file stalls the bridge | bridge inbox | size checked before reading (`REQUEST_MAX_BYTES`, regular files only), exactly that many bytes read; over it: invalid unread, removed; every kind | `bridge-inbox.test.ts` |
| The agent learns a path into the clips folder | chat draft | an image goes to the agent inline, read by the window; never as `{path}`, which could become `@path` | `gui/src/v3/composer-draft.test.tsx` |
| A file clip is copied out of the store | chat draft | non-image file clips refused `not-image`; nothing staged | `clips-chat.test.ts` |
| A draft is put in late, or twice | chat draft | 120 s expiry; the CLI takes an unacknowledged request back; claim by rename | `bridge-inbox.test.ts`, `clips-chat.test.ts` |
| An agent reads private clips | MCP, shell | no read tool; deny rule holds for Claude's Read (0.7, 2026-12-16), limit stated above | `clips-mcp.test.ts` |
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
| A host turns into an ssh option (`-oProxyCommand=…`) or a shell word | clip send | host pattern (no leading `-`, no shell or URL characters), `--` before the host, argv without a shell, fixed remote command | `clips-send.test.ts` |
| A clip shows up in `ps`, shell history or the remote's logs | clip send | the clip goes as one frame on stdin; argv holds only the fixed call | `clips-send.test.ts` (fake ssh records argv) |
| A credential leaves the machine | clip send | the guard runs again on the sender before ssh starts; the receiver's own guard runs before any write | `clips-send.test.ts` |
| A received credential, or a refused clip's bytes, land on the receiver's disk | clip receive | the frame goes through `ClipStore.add` (every guard layer, before any write); a refusal leaves no file, row or index entry | `clips-send.test.ts` (corpus fixture, store files scanned) |
| Clips arrive while the owner has it off | clip receive | `remote clips` off refuses before reading stdin or opening the store; clips off refuses `off`; both read again once the frame is in, right before the add | `clips-send.test.ts`, `clips-send-sshd.test.ts` |
| `remote clips off` is lost to a concurrent `remote ssh on` | remote.json | writers serialized by an exclusive lock file (pid, stale after the pid is gone or 10 s), one temp file each, one rename | `remote.test.ts` (two processes) |
| A large legitimate clip crashes the receiver before it answers | clip receive | base64 checked by length, one character class and a re-encode, no repeated-group pattern | `clips-send.test.ts` (near-cap file) |
| A peer's reply puts terminal control sequences or false facts on the sender's screen | clip send, devices show | reply checked strictly (positive id, kind and size as sent, `collection` only `Inbox`); refusal reasons pattern-checked, messages and remote rows stripped of C0/C1 controls | `clips-send.test.ts`, `clips-devices.test.ts` |
| A long login banner hides the reply | clip send, devices show/sync | the stdout tail is kept, not the head; the last reply line is read | `clips-send.test.ts` |
| A sender claims a kept clip was refused, or that it is in Inbox when it is not | clip receive | filing into Inbox retried; a failure after the add is a success without `collection` | `clips-send.test.ts` |
| Invalid UTF-8 in a frame is repaired into a different name | clip receive, clip sync | the line is decoded fatally and refused `bad-input` | `clips-send.test.ts`, `clips-devices.test.ts` |
| A sender's name writes outside the store or carries control characters | clip receive | the name is reduced to its last path part without control characters; blobs are named by sha-256 only | `clips-send.test.ts` |
| A huge or never-ending stdin fills memory | clip receive | one line, read up to the frame cap, then refused `too-large` and reading stops | `clips-send.test.ts` |
| Bytes change on the way | clip send/receive | sha-256 in the frame checked on arrival, returned and checked by the sender | `clips-send.test.ts`, `clips-send-sshd.test.ts` |
| A password prompt hangs `clip send` | clip send | `BatchMode=yes`, `ConnectTimeout=15`, the call ended after 120 s | `clips-send.test.ts` |
| A paired host reads this machine's history | devices show | the far side answers metadata and a guarded 80-character preview only, never bytes, and only while `remote clips` and clips are on there; nothing of the answer is written on the asking side | `clips-devices.test.ts`, `clips-devices-sshd.test.ts` |
| A sync carries history that is not in a collection | devices sync | only clips a merged collection names are sent, and a side keeps only frames for members it lacks (`not-wanted` otherwise) | `clips-devices.test.ts` |
| A peer pulls a clip from this machine's history by adding its hash to a collection | devices sync, either role | a side sends only keys sendable here: a member through this device's own add (or one that arrived by sync), fixed before the peer's ops are applied; the peer's ops never make a clip sendable | `clips-devices.test.ts` (hostile peer as initiator and as responder) |
| A peer forges this store's ops, or breaks its next op with a huge counter | op log | incoming ops under this store's device id refused `own-device`; counters above 2^40 refused | `clips-oplog.test.ts` |
| A delete stamped far in the future hides a collection for good | op log | ops more than 24 h past the receiver's clock refused `future`; a local op is stamped after every op held for that collection, so the owner's recreate wins | `clips-oplog.test.ts` |
| A name from before the guard leaves the machine | devices sync | names guarded on export (withheld, reported `secret`) and in the legacy migration (a refused name never enters the log) | `clips-oplog.test.ts` |
| A name collision rolls the whole merge back for good | merge | suffixes allocated against every final name, longer uid parts then a counter | `clips-oplog.test.ts` |
| One op id with two contents keeps two stores apart | merge, sync | the winner replaces the loser in the stored log; the exchange compares ops by whole content | `clips-oplog.test.ts`, `clips-devices.test.ts` |
| A peer's malformed op is applied and then the sync throws | clip sync | every op parsed (type checks, no implicit conversion) before any is applied; the whole log cap checked before applying | `clips-devices.test.ts` |
| A batch of clips over the byte cap, or one failing add, leaves a half-written sync | devices sync | decoded bytes counted for the whole batch before the first write (`too-large`); each add then on its own, a failure reported per frame | `clips-devices.test.ts` |
| Members the giving side always refuses starve the rest | devices sync | the asking side sends every offered missing key (up to 4096); the giving side sends the first 64 it does not refuse | `clips-devices.test.ts` |
| A credential reaches the other machine through a collection | devices sync | the sender's `outgoing` re-runs the caps and the guard before a frame leaves; the receiver adds through `ClipStore.add`; collection names guarded on apply and on create/rename | `clips-devices.test.ts`, `clips-devices-sshd.test.ts`, `clips-oplog.test.ts` |
| A collection change and its op part ways | op log | the op is written in the same write transaction as the change; a failed write leaves neither | `clips-oplog.test.ts` |
| Two machines end with different collections | merge | `mergeOps` is a pure function of the op set under a total order; convergence checked over every order of the ops; a conflicting op under one id converges to one winner in both logs; residual: clock skew within 24 h (see the section's stated limits) | `clips-oplog.test.ts`, `clips-devices-sshd.test.ts` |
| A removed clip comes back from the other machine | `clip rm`, sync | `rm` logs a remove for each collection it was in | `clips-oplog.test.ts`, `clips-devices-sshd.test.ts` |
| A host turns into an ssh option, or data rides on argv | devices show/sync | host pattern, `--` before it, fixed remote commands, the limit as a number; ops and clips on stdin | `clips-devices.test.ts` |
| An endless or huge sync message fills memory | clip sync | one line up to the message cap, op and clip counts capped, rows per `show` reply capped at the limit asked, the stdout read capped | `clips-devices.test.ts` |
| Two `clip devices add` at once lose a host | devices add/rm | read-change-write under a lock file, as `remote.json` | `clips-devices.test.ts` (two processes) |
| Pairing alone opens a machine | devices add | the list grants nothing: `remote clips on` and clips on are needed on both machines, checked before ssh and before stdin is read | `clips-devices.test.ts`, `clips-devices-sshd.test.ts` |
| A purged op log lingers | purge | `collection_ops` and `sync_meta` emptied in the purge transaction, secure delete, WAL truncated | `clips-oplog.test.ts` |
| A search pattern runs away | search | FTS5 query is passed as a quoted phrase string, never as SQL | `clips-store.test.ts` |
| A picture showing a token is kept | add of a picture | recognized lines guarded raw, normalized, upper-cased and as joined neighbours; a hit writes nothing | `clips-ocr.test.ts` |
| A picture showing a token leaves the machine or enters a chat | send, paste into a chat, sync (both sides) | read again before it goes; a hit is refused even with `--yes`; a picture nothing could read goes only with `--yes`; the far side of a sync keeps its own | `clips-ocr.test.ts`, `clips-chat.test.ts`, `clips-send-sshd.test.ts` |
| No recognizer, a crash or a hang passes a picture as clean | text in pictures | null is "not checked", never "no text"; a throwing recognizer, a non-zero exit, a signal, the timeout, an output over the cap or a bad answer are null | `clips-ocr.test.ts`, `clips-ocr-host.test.ts` |
| A hostile picture makes the helper hang or eat memory | text in pictures | 20 s timeout with SIGKILL, 1 MiB output cap; the helper refuses over 64 MB of input and over 80 million pixels; recognition runs outside the write lock and only after the cheap refusals | `clips-ocr-host.test.ts`, `clips-ocr.test.ts` |
| A token past an output limit passes as checked | text in pictures | over 2,000 lines or a line over 4,096 characters is "not checked", never cut; the helper exits non-zero rather than drop lines | `clips-ocr.test.ts`, `clips-ocr-host.test.ts` |
| A send-time hit is forgotten and an older check lets the picture go later | send | the hit is recorded with the clip and refuses every later send of those bytes, with or without a recognizer, also with `--yes` | `clips-ocr.test.ts` |
| A HEIF named `data.bin` with no type skips the gate | add, send | ISO brands read from the major and compatible brands of `ftyp` | `clips-ocr.test.ts` |
| Slow reads make a sync outlast its ssh call after writes | sync | 60 s of reading per message and side; the rest kept or sent as not checked | `clips-ocr.test.ts` |
| A path or option is injected into the helper | text in pictures | the picture goes on stdin, the only argument is `recognize`, no shell; the helper is an absolute path to an executable regular file, never searched on `PATH` | `clips-ocr-host.test.ts` |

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
- **The clips folder swapped for a link between a confinement check and the
  call after it.** Node has no `openat`, so the checks around a blob write, a
  read and each unlink narrow the window to the gap between a `realpath` and
  the next path-based call; SQLite keeps the database it opened, but a `-wal`
  or `-shm` it creates later is opened by path. On Windows a folder holding an
  open file cannot be renamed, so the swap during a write cannot happen there.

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
- `paste <ID|ALIAS> --into <SESSION> [--yes]` is the C7 path, never Enter, never a turn.
  A chat open in the window (its bridge holds the lease) → the clip goes into
  its composer through the bridge inbox (§ Into a chat): `{v:1, ok:true, clip,
  into, via:"chat"}`; a text clip over 64 Ki characters is `too-large`, a file
  clip that is not an image is `not-image`, a picture with a credential in its
  recognized text is `secret` and one text recognition did not check is
  `unchecked-image` without `--yes` (§ "Text in pictures"), a bridge that does not take it
  within 5 s is `not-applied` (taken back, nothing put in). Else a hosted
  session → resolve the session ref, take the input lease, `InputLeases.paste`,
  release in `finally`: `{v:1, ok:true, clip, into}`; a file clip is
  `not-text`, a held lease `lease-held`. Else refused, nothing written:
  `no-bridge` (a chat session not open in the window: open the chat in the
  window first) or `not-hosted`. A clip is marked used only once it went in.
- `send <ID|ALIAS> <HOST> [--yes]` and `receive`: § "To another machine (C9)";
  `--yes` lets a picture text recognition did not check go (§ "Text in
  pictures"). Not run by the app (no allowlist entry). `--draft SESSION` and
  `draft-receive`: § "Draft into a session on another machine (O6)"; the app runs
  only `remote clip-drafts on|off` (allowlist `remote-clip-drafts`).
- `devices [list]`, `devices add|rm <HOST>`, `devices show <HOST> [--limit N]`,
  `devices sync <HOST> [--yes]` (`--yes`: § "Text in pictures"); on the far side `remote-list [--limit N]` and `sync`:
  § "Devices and collection merge (C9)". The app runs `devices list`, `devices
  add|rm`, `devices show … --limit N` and `devices sync` (allowlist
  `clip-devices`, `clip-devices-set`, `clip-devices-show`, `clip-devices-sync`;
  Settings › Clips › Other machines, `gui/src/v3/settings-clip-devices.tsx`),
  never `remote-list` or `sync`, and never `--yes`: a sync from the app keeps
  this machine's unchecked pictures here and says how many.
- `collection create|rename` refuses a name with control characters
  (`bad-name`) or one the guard refuses (`secret`, category only).
