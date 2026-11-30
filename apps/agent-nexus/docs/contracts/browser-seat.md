# Browser seat contract

Status: v1. Source: `agents/roadmaps/road-to-a-browser-that-opens-as-the-account.md`.
Code: `src/browser-seat.ts` (record, reader, guards, planning),
`src/browsers.ts` (launch plans, profile list), `src/commands/browser.ts`.

An account's **browser seat** is where its web sign-in lives. Opening the seat
starts the user's own browser as that account. The CLI's OAuth token is never
turned into a web cookie; the user signs in on the web once, in the seat.

## The record: `browser.json`

One file beside `account.json`, in the profile's own agent-switch folder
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

- `browser`: an id as `agent-switch browsers` lists it (`chrome`, `brave`, …),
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
   means "not installed"; agent-switch lists no Agent Browser row then.
2. **`profiles`** — `agent-browser --json profiles` prints
   `[{ "id": string, "name": string, "email": string | null }]`: the profiles
   the user made in Agent Browser. agent-switch shows them; it never creates,
   writes or deletes one.
3. **`open(profile, url)`** — `agent-browser open --profile <id> <url>` opens
   `url` in that profile's window and exits 0 once it is handed over. It
   starts no automation agent-switch can reach (constraint 2 holds for this
   kind too).
4. **Seat** — `{ kind: "agent-browser", browser: "agent-browser", profile: <id>, witness }`.
   Linking is refused for an `id` that `profiles` does not list. The witness
   rule is unchanged: written only by a sign-in the CLI completed through it.

A change to any of these shapes is a new contract version (`contract: 2`);
agent-switch keeps reading v1.
