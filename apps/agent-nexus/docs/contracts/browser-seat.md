# Browser seat contract

Status: v2 (v1 + the agent seat). Sources: `agents/roadmaps/road-to-a-browser-that-opens-as-the-account.md` (v1),
`agents/roadmaps/road-to-a-browser-the-agent-enters-by-its-own-door.md` (v2, § Agent seat).
Code: `src/browser-seat.ts` (record, reader, guards, planning),
`src/agent-seat.ts` (agent seat record, reader, guards, planning),
`src/browsers.ts` (launch plans, profile list), `src/commands/browser.ts`.

An account's **browser seat** is where its web sign-in lives. Opening the seat
starts the user's own browser as that account. The CLI's OAuth token is never
turned into a web cookie; the user signs in on the web once, in the seat.

## The record: `browser.json`

One file beside `account.json`, in the profile's own agent-nexus folder
(`~/.agent-switch/<provider>/<name>/browser.json`, mode `0600`). It names a
browser and a place; it never holds a cookie, a token or other browser data.

```ts
type Witness = { account: string; at: string /* ISO date */ } | null;

type Seat =
  | { kind: "own-folder"; browser: string | null; path: string; createdBy: string | null; witness: Witness }
  | { kind: "linked"; browser: string; dataDir: string; profileDirectory: string; profileName: string | null; profileEmail: string | null; witness: Witness }
  | { kind: "agent-browser"; browser: "agent-browser"; profile: string; witness: Witness }
  | { kind: "none"; browser: null; witness: null };
```

- `browser`: an id as `agent-nexus browsers` lists it (`chrome`, `brave`, …),
  or `playwright-chromium` for Playwright's Chromium, the last resort.
- `own-folder.path`: relative to the profile folder (default `browser`), so a
  rename moves it along; an absolute path is accepted.
- `own-folder.createdBy`: the brand that made the folder; `null` = unknown.
  Chromium brands encrypt their cookies with their own key, so another brand
  reads the folder as signed out.
- `linked`: one of the user's own Chromium profiles. `profileName` and
  `profileEmail` are what the browser's profile list showed at link time.
- An unknown `kind`, a missing required field or malformed JSON reads as no
  record.

## The reader: `seatOf(provider, name)`

The one reader. It returns the recorded seat, else adopts an existing
`browser/` folder as `{ kind: "own-folder", browser: null, path: "browser",
createdBy: null, witness: null }` (reading writes nothing), else `null`.
The first open of an adopted or new folder records the brand it opened with.

`--browser` and `--isolated` on `add`, `login` and `browser open` are one-run
overrides. They never replace a known `createdBy`.

## The witness rule

What a seat is signed in as is learned only from a sign-in the CLI completed
through it. When a staged sign-in commits (`login`, after the account check
passed) and its `$BROWSER` was the seat, `witness` becomes
`{ account: <committed e-mail>, at: <now> }`. A refused sign-in (another
account, unreadable, unfinished) writes nothing. A seat is opened, never
inspected: nothing reads its cookies to find out.

## Constraints (binding)

1. No cookie is read, copied, exported or written. A seat is opened, never inspected.
2. A seat opened for the user carries no automation: no debugging port, no driver.
3. A linked browser profile belongs to the user: never written, never deleted.
   The only file read is the browser's profile list (`Local State`,
   `profile.info_cache`: directory, name, signed-in e-mail).
4. An own folder is opened only by the browser brand that created it. Another
   brand is refused; `browser new-folder` starts a fresh one.
5. What a seat is signed in as is learned only from a sign-in the CLI completed
   through it — a witness with a date.
6. Browser data separation is a convenience, not a security boundary.
7. Never fall back silently to the browser's default profile when the seat is
   unavailable: a missing browser, folder or profile is a refusal with its fix.

Also: one native profile holds one account per provider; linking a second
account of the same provider to it is refused, and `doctor` reports one found.

## Launch plans

Pure functions in `src/browsers.ts`, a command and its arguments, never a
shell line:

| Seat | macOS | Linux |
| --- | --- | --- |
| Chromium own folder | `open -na <app> --args --user-data-dir=<folder> --no-first-run --no-default-browser-check [--new-window] <url>` | `<binary> <same flags> <url>` |
| Chromium linked profile | `open -na <app> --args --user-data-dir=<dataDir> --profile-directory=<dir> [--new-window] <url>` | `<binary> <same flags> <url>` |
| Other browser (explicit `--browser`) | `open -a <app> <url>` — opens, cannot choose a profile | `<binary> <url>` |

A sign-in's `$BROWSER` is the same plan without the URL, wrapped in a script
that appends `"$@"`.

## Agent Browser seat kind — v1 contract (not built)

**Nothing of Agent Browser is built.** The `agent-browser` kind is reserved in
the record; a seat of that kind is refused on open ("cannot open it yet") and
leaves a sign-in on today's behaviour. When Agent Browser exists, it plugs in
through this interface and nothing else:

1. **Discovery** — one command, `agent-browser --json capabilities`, on PATH.
   It prints `{ "contract": 1, "version": string, "profiles": true, "open": true }`.
   A missing binary, a non-zero exit, unparsable output or `contract !== 1`
   means "not installed"; agent-nexus lists no Agent Browser row then.
2. **`profiles`** — `agent-browser --json profiles` prints
   `[{ "id": string, "name": string, "email": string | null }]`: the profiles
   the user made in Agent Browser. agent-nexus shows them; it never creates,
   writes or deletes one.
3. **`open(profile, url)`** — `agent-browser open --profile <id> <url>` opens
   `url` in that profile's window and exits 0 once it is handed over. It
   starts no automation agent-nexus can reach (constraint 2 holds for this
   kind too).
4. **Seat** — `{ kind: "agent-browser", browser: "agent-browser", profile: <id>, witness }`.
   Linking is refused for an `id` that `profiles` does not list. The witness
   rule is unchanged: written only by a sign-in the CLI completed through it.

A change to any of these shapes is a new contract version (`contract: 2`);
agent-nexus keeps reading v1.

## Agent seat (v2)

The **user seat** above is opened for a person and never automated. The
**agent seat** is a second seat per account: one browser folder of its own that
no person browses in, that no other tool opens, and that is never the person's
signed-in profile. A person signs in there once per site; no data moves between
the two seats, in either direction. Everything in v1 stays as written.

### The record: `agent-seat.json`

One file beside `browser.json` (`~/.agent-switch/<provider>/<name>/agent-seat.json`,
mode `0600`, its folder `0700`, written atomically: a temp file with a unique
name created exclusively (`wx`, `0600`, removed on any failure), then rename).
An edit (`origins add|rm`, the open's `createdBy` / `openedByUser`) reads the
record, then writes under `agent-seat.json.edit` (created exclusively, removed
afterwards; one older than 10 seconds was left by an edit that died and is
cleared) only when the file still holds what was read; otherwise the edit runs
again on the fresh record, so two concurrent edits both land.

```ts
type AgentSeat = {
  browser: string;            // a Chromium brand id that takes --user-data-dir
  path: "agent-browser";      // relative to the profile folder; always this
  createdBy: string | null;   // the brand that made the folder; null until the first open
  origins: { origin: string; mode: "read" | "act" }[];
  evaluate: false;            // page script evaluation: always off
  openedByUser: string | null; // ISO date a person last opened it to sign in; null = never
};
```

- The record is normalized field by field: any other field a caller passes
  (`cookies`, `token`, `password`, `localStorage`, a `dataDir`, …) never lands
  in the file. It has no cookie, token, password, storage or credential field,
  and a test fails if one is ever added.
- Malformed JSON or a missing `browser` / `path` reads as no agent seat.
- `evaluate` reads as `false` whatever the file says.

### Constraints (binding)

1. **Own folder only, at a fixed place:** `<profileDir>/agent-browser`. The
   record holds the relative path; an absolute path or one with `..` is
   refused by the writer and the reader (`path-absolute`, `path-escapes`), any
   other relative path too (`path-not-fixed`). Never a silent fallback.
2. **Never the person's profile.** The agent folder is never equal to, inside,
   or containing the user seat's own folder (`user-seat-folder`), the user
   seat's linked native profile or its data dir, or any Chromium brand's own
   data dir (`native-profile`). Compared after resolving links
   (`realpathSync.native`; for a path that does not exist yet, its nearest
   existing ancestor is resolved and the rest appended), case-insensitively on
   macOS and Windows.
3. **Never linked, never a link.** There is no linked kind of agent seat. A
   symbolic link or junction in place of the folder is refused
   (`agent-folder-symlink`).
4. **One brand per folder**, as v1 constraint 4: `createdBy` is settled by the
   first open and never replaced; a different `browser` is refused
   (`brand-mismatch`). Only a browser that takes `--user-data-dir` may hold it
   (`browser-not-isolatable`).
5. **Opened for a person without automation.** Opening the agent folder to sign
   in uses the own-folder launch plan above: no `--remote-debugging-port`, no
   `--remote-debugging-pipe`, no `--enable-automation`, no `--headless`, no
   `--load-extension`, no driver. The open records `openedByUser`.
6. **Origins:** `http(s)://host[:port]` only, lowercased; a trailing `/` is
   dropped. Refused (`origin-refused`): `*` alone, `https://*`, a wildcard other
   than a leading `*.`, a `*.` over fewer than two labels (`*.com`), a path,
   query or fragment, user info, any other scheme. Without a public suffix
   list `*.co.uk` passes the two-label rule; the editor shows what a wildcard
   covers. An origin on the list never makes the text shown there trusted.
7. **`act` is refused until owner decision BQ2 is answered.** BQ2 (may an agent
   act inside signed-in sessions) is open, so `ACT_ALLOWED = false` in
   `src/agent-seat.ts`: the writer refuses an `act` origin with
   "owner decision BQ2 is open" (`act-refused`), and the reader reads a
   hand-written `act` as `read` and reports it. The owner's answer flips that
   one constant.
8. **One driver.** At most one process drives the folder; the lock is
   `agent-browser.lock` in the profile folder (`src/agent-seat-lock.ts`),
   holding `{ pid, session, startedAt, nonce }` (mode `0600`; the nonce is
   random per acquisition; `show --json` leaves it out). It is published
   complete: written to a unique temp file (`agent-browser.lock.<pid>.<random>.tmp`,
   created exclusively, `0600`), hard-linked into place (atomic, and it fails
   when a lock exists), then the temp file is removed. No reader ever sees the
   lock empty or half-written. On a filesystem without hard links (`link`
   answers EPERM or ENOTSUP) it falls back to an exclusive create followed by
   the write, so there a reader can catch it empty for that instant; it then
   reads as unreadable, so held.
   A second start is told who holds it. A lock whose pid no longer runs is
   **stale**, and a lock that cannot be read counts as held: in both cases a
   start fails closed, names the holder and the fix. Nothing clears a lock on
   its own. Only a person does, with `agent-nexus browser agent-seat unlock
   <account>` (asks; refuses off a terminal without `--yes`) or as part of
   `agent-seat remove`, and only a lock whose pid no longer runs or that cannot
   be read, never a live one. The clear moves the lock to a unique tombstone
   (`agent-browser.lock.<random>.tomb`) and re-reads the tombstone; when it is
   not the lock that was judged (a start published a new one in between), it
   is linked back into place and the holder named. Only the holder (same pid
   and nonce) releases a lock.
   A holder checks it still holds the seat (pid and nonce) right before
   anything destructive: `agent-seat remove` before it deletes, `agent-seat
   open`, which holds the seat from the browser start to its record, before it
   records, and removing the account, which takes the seat itself after its
   last question and check and holds it until the profile folder is gone
   (not taken: refused).
   What is left, stated plainly: (a) two people clearing the same stale lock at
   once while a start publishes can still leave two holders: clear A judges
   the stale lock, clear B removes it, a start publishes, clear A moves that
   new lock aside, and a second start publishes before A puts it back; A then
   drops the displaced lock and the first start's own re-check before anything
   destructive fails. It takes two simultaneous manual clears. (b) On a
   filesystem without hard links a clear can meet a start in the instant
   between its create and its write. (c) Liveness is by pid: a dead holder's
   pid that the system gave to another process makes the lock count as held
   (fail closed). (d) Temp files and tombstones a process left when it died
   stay until `agent-seat remove` or the account's removal clears them; they
   hold a pid, a session and a time, nothing else. (e) A start that resolved
   the profile folder before the account's removal deleted it can find the
   folder gone under it.
   `agent-seat open` is refused while the lock is held, stale or unreadable;
   `agent-seat remove` while it is held, and removing the account while it is
   held, stale or unreadable. Both removals check again after the question.
9. **Every way in has a way out:** `agent-nexus browser agent-seat remove
   <account>` asks, then deletes the folder, the record and the lock; removing
   the account removes them with it (also after a question); `uninstall
   --force` removes the whole root. Off a terminal, `agent-seat remove` without
   `--yes` refuses ("pass --yes") and deletes nothing. It works on a record
   that is missing, malformed or refused. Whatever that record holds, the fixed
   folder is checked against the account's user seat, the user seat of every
   other account of every provider (its own folder, absolute paths included,
   and its linked profile) and the native profiles (constraint 2) before the
   question and again after it, under the seat lock it takes for the deletion;
   when it overlaps, or any account's `browser.json` exists but cannot be
   read, only the record and the lock are deleted and the output says the
   folder was left and which account's seat it overlaps. Removing the account
   deletes its whole profile folder, so it is refused (before the question and
   again after it) while another account's user seat folder or linked profile
   is, is inside or contains that profile folder, or another account's
   `browser.json` cannot be read; the refusal names that account. Accounts
   whose profile folder is a link to a folder count too, as the commands
   accept them. Before either recursive delete (the agent folder, the profile
   folder) the top-level entries of every Chromium brand's own data dir and of
   every recorded linked seat's data dir (this account's own included) are
   listed and lstat'ed: when that data dir, or an entry that is a link,
   resolves into, onto or around the folder, the folder is left (agent seat)
   or the removal refused (account), naming it. Only names and link targets
   are read, never file contents. When the agent folder is itself a link,
   `agent-seat remove` removes only the link, and keeps it when any account's
   user seat names the link path, a path through it, or the folder it points
   to. `agent-seat
   new`, `open` and `show` check the agent folder against every account's
   user seat too.

### The commands

| Command | Does |
|---|---|
| `browser agent-seat new <account> [--browser B] [--json]` | the record (first isolatable browser unless `--browser`) and the folder (`0700`); refused when one exists or a guard refuses |
| `browser agent-seat show <account> [--json]` | `{ provider, account, seat, recordExists, folder, folderExists, problems: [{ code, message }], lock, actAllowed }`; `recordExists` is true when `agent-seat.json` exists, also when it is invalid (`seat` null, `problems` says why) |
| `browser agent-seat remove <account> [--yes] [--json]` | asks (refuses off a terminal without `--yes`), then deletes the folder (a link only as a link; never a folder that is the person's, constraint 9), the record and the lock; `{ provider, account, removed: { folder, record, lock } }` |
| `browser agent-seat unlock <account> [--yes] [--json]` | asks (refuses off a terminal without `--yes`), then clears a lock whose pid no longer runs or that cannot be read (constraint 8); a live one is refused; `{ provider, account, cleared, was: { pid, session, startedAt } \| null }` |
| `browser agent-seat open <account> [url] [--new-window]` | starts the browser for a person to sign in (constraint 5); makes the folder when missing; records `createdBy` and `openedByUser` only once the browser process started (a failed start records nothing) |
| `browser agent-seat origins add\|rm <account> <origin> [--json]` | `add` checks the origin (constraint 6) and refuses `--act` (constraint 7); `rm` of an origin not on the list is an error, a hand-written refused one is dropped; a refused origin is shown and logged only as `scheme://host[:port]` (no user info, path or query) or `<refused origin>` |

### The reader and the guards

`agentSeatOf(provider, name)` is the one reader. `agentSeatProblems(seat, dir,
userSeat, deps)` returns the guards' refusals (pure over injected deps), and
`doctor` shows one warn row per problem with its fix
(`agent-nexus browser agent-seat open <account>` for a missing folder, which
makes it,
`… origins rm <account> <origin>` for a refused origin, else
`… agent-seat remove <account>`).

Refusal codes: `agent-seat-none`, `record-malformed`, `path-absolute`,
`path-escapes`, `path-not-fixed`, `origin-refused`, `act-refused`,
`browser-not-isolatable`, `browser-missing`, `brand-mismatch`,
`agent-folder-missing`, `agent-folder-symlink`, `user-seat-folder`,
`native-profile`.

### The tool entry (roadmap step 3.1) and the session start (3.2)

`toolEntry({ tool, leg, account, seat, sessionDir, platform })` in
`src/agent-seat-entry.ts` is pure: it returns the start entry of a host's
browser tool, `{ name, command, args, pin, verified: false, gaps }`, in the
shape a `--mcp-config` file takes (`{ "mcpServers": { <name>: { command, args } } }`),
or a refusal (`signed-in-refused`, `unknown-tool`, `unknown-leg`,
`session-dir-relative`).

- **Tools:** a small table, each row pinned to the package version its flags
  were read from (`npx -y <pkg>@<pin>`), each `verified: false`. Owner decision
  BQ8 is open: no tool is a default, and none has passed spikes 0.3–0.5. A flag
  the package does not have is listed under `gaps`, never invented.
- **Public leg:** a temporary browser folder `<session>/browser`, no origin list,
  nothing from the account or its agent seat; script evaluation off where the
  tool has a flag for it.
- **Signed-in leg:** refused, "owner decision BQ2 is open"
  (`SIGNED_IN_LEG_ALLOWED = false`).

`agent-nexus browser tool-entry <account> [--leg public|signed-in] [--tool ID] [--json]`
prints the entries (`SESSION` stands for the session folder) and writes nothing.

**Session start.** The setting `browser.publicLeg`
(`<ROOT>/browser-tool.json`, `0600`; `agent-nexus browser tool-entry
--public-leg off|<tool>|status [--json]`) names the tool; default off. When on,
`host start` of a **Claude** session writes the public entry to
`<ROOT>/host/browser/<session>/mcp.json` (`0600`, folder `0700`) and passes
`--mcp-config=<file>`. Every restart of the hosted program passes it again
(`host respawn`, a chat handing the window back, a takeover: `TmuxHost.respawn`
adds it when the caller did not). A chat on a hosted Claude session
(`agent-nexus bridge <session>`) passes the same file, found through the
conversation's hosted window, and only when it exists; the tool's calls then
pass the bridge's approval interposer. Codex and Antigravity
have no per-session MCP flag and get nothing (stop rule 0.7: the printed entry
only). No global host file is written (`~/.claude.json`, a `settings.json`, a
project `.mcp.json`), so a session started outside Nexus is unchanged. The
signed-in entry is never written.

**Way out:** `host end` removes the session's folder (file and temporary browser
folder); a session whose program ended keeps its registry row until then, and
every `host start` removes the folders of sessions the registry no longer knows
(older than ten minutes). `uninstall --force` removes the whole root.
A start that fails before the session registers (a worktree that cannot be
made, a refused entry) removes the session's folder at once; the file is
written only after the worktree exists.

**Session header (3.4).** `sessions --json` gives a Claude row whose session has
its own `mcp.json` the fields `browserLeg: "public"` and `browserOrigins` (the
account's agent-seat origin count, `null` without an agent seat); a row without
one has neither field, and `browserLeg` is never `"signed-in"` (BQ2). The
window's session header shows a chip with leg, account and site count
(`gui/src/v3/browser-chip.tsx`) only when `browserLeg` is present.
With `browserLeg` the row also carries `browserGate`: `"recorded"` while the
hosted window is parked for a chat (the interposer classifies and records every
browser call, record-only), `"advisory"` while it runs in its terminal, where no
hook hands Nexus the tool call (the hosted hook file carries no tool events).
Phase 4 is therefore advisory in the terminal until spike 0.6 records what a
pre-tool hook receives (stop rule 0.6); the chip says "not checked" there.

**Outcomes (4.3).** A browser call that changes state and answers ok is not
verified: its effects go into the session ledger as `pending`, never `ran` (an
ok without a read-back proves nothing). It is not `uncertain`, which is for a
call with no response and refuses every replay. A read-back from a fresh
snapshot (`readBack`) closes it with the gate's own `ran` or `failed` line.
Open: no live step declares an expectation and no snapshot reaches the bridge,
so `readBack` has no production caller yet.

**Uncertain writes in the window (4.4).** The owner card the bridge sends with
an approval carries the browser part (`OwnerCard.browser`, `BrowserCard`); when
its `openUncertain` is above zero the card shows "N uncertain — not retried"
(`gui/src/v3/owner-card.tsx`). The `uncertain` lines of the approvals record
stay in the record; the window does not read the record.
A call started and left unanswered becomes uncertain at the next owner turn or
when the chat's agent exits, whichever comes first (`ApprovalInterposer.end()`,
called by every bridge on exit).
