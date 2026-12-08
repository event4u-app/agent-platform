---
complexity: structural
status: open
tree_pin: 594af0c
relates:
  - slug: road-to-a-profile-that-stays-its-own-account
    relation: extends
    note: "Same round. Its pin (Phase 2) is what a seat's witness names; its sign-in ladder runs through the seat."
  - slug: road-to-a-chat-that-reads-well
    relation: extends
    note: "Its Phase 5 made the per-account sign-in folder; this makes that folder a record every surface can open."
  - slug: road-to-open-in-with-the-right-account
    relation: extends
    note: "Parked; the same question for IDEs. It should reuse seatOf's shape."
  - slug: road-to-a-browser-the-agent-enters-by-its-own-door
    relation: informs
    note: "Adds an agent seat beside this user seat; its step 6.2 waits on BQ7 there. Never automates this seat."
---

# Road to a browser that opens as the account

> **Source:** `agents/tmp.old/inbox-2026-11-e/`, owner turn 2 of 2026-11-29:
> "Können wir auch den Webbrowser des Users dann allgemein mit diesem Login
> öffnen? Und später auch Agent Browser … über das Tray Menü und ein Icon beim
> Account … So muss man sich auch da nicht mehr umloggen." Designs: the owner
> asked for them in Claude Design, visible online. <!-- md-language-check: ignore -->
>
> **Arrivals:** 2 — `inbox-2026-11-e` (2026-11-29, origin);
> `inbox-2026-12-d/m2` (2026-12-04): the Agent Browser kind's discovery runs a
> binary name a third-party tool already ships, and an automated second seat
> per account is proposed in
> `road-to-a-browser-the-agent-enters-by-its-own-door.md`.

## Goal

Every account has one browser seat — where its web sign-in lives. One click on
the account opens the user's own browser there, without signing out and in.
The same seat is where a CLI sign-in gets its one click. Agent Browser, once
installed, is one more kind of seat.

What cannot be done is the literal reading: the CLI's OAuth token cannot be
turned into a claude.ai cookie (the cookie-snapshot class `EXTENSION-ANALYSIS.md`
rejected). And a Chromium tab cannot carry another login than its window — "a
tab" means a tab in that account's own window.

## Findings (verified at `594af0c`)

| ID | Finding | Where |
|---|---|---|
| G1 | `agent-switch web` exists but is Claude-only, claude.ai-only, Playwright-only, and nothing in the v3 window calls it. | `src/commands/desktop.ts:35-67`, `gui/src/ipc.ts:1038` |
| G2 | The sign-in browser and `web` (Playwright) open the same folder; Chromium brands encrypt cookies with their own key, so the second reads signed-out. | `src/profiles.ts:207-209`, `src/commands/profiles.ts:140,166` |
| G3 | Which browser an account uses is a per-call flag plus one app-local setting the service cannot read. | `src/commands/profiles.ts:75-79`, `gui/src/settings-store.ts` |
| G4 | Nothing records whether a folder is signed in or as whom; the sign-in that knows is thrown away. | `src/staged-login.ts:123-135` |
| G5 | Only an own folder is possible; the user's existing browser profiles cannot be used. | `src/browsers.ts:104-126` |
| G6 | Links from a session open in the system default browser, whatever the account. | `gui/src/v3/adapter/V3App.tsx:347` |

What fits already: the tray's account row opens the account's desktop app
(`gui/src/v3/tray.tsx:66`); the web button is its neighbour.

## How the other switchers do it (eight read by the source, at their pins)

Swap-the-live-login tools (claude-swap, cux, cc-account-switcher, clauth) have
the "profile holds another account" defect as daily business; claude-swap
checks every outgoing login against the slot's recorded identity — the pin of
the sibling roadmap. Folder-per-account tools (ccs, claude-nonstop,
codex-profiles, agent-switch) switch by moving the session. None automates the
browser half of a sign-in, none reads a login mail, none opens the web browser
as an account. Not re-run here; carried as the source's reading.

## Constraints (binding)

1. No cookie is read, copied, exported or written. A seat is opened, never inspected.
2. A seat opened for the user carries no automation: no debugging port, no driver.
3. A linked browser profile belongs to the user: never written, never deleted.
   The only file read is the browser's profile list (name, signed-in e-mail).
4. An own folder is opened only by the browser brand that created it.
5. What a seat is signed in as is learned only from a sign-in the CLI completed
   through it — a witness with a date.
6. Browser data separation is a convenience, not a security boundary; the help says so.
7. Never fall back silently to the browser's default profile when the seat is unavailable.

## Decisions (owner-delegated by the invocation, recorded here)

| ID | Decision |
|---|---|
| DP-a | Default seat for a new account: its own folder in the user's default Chromium-family browser; a linked profile is one choice away. |
| DP-b | Playwright's Chromium stays only as the last resort, with its own folder. |
| DP-c | Session links in the account's browser: a setting, off by default. |
| DP-d | One native profile for two accounts of one provider: refused. |
| DP-e | Firefox: listed as "opens, cannot choose a profile" until 0.3 is clean. |

## Phase 0 — Spikes on the owner's machine

- [~] **0.1** claude.ai signed in in a Chrome-made folder, opened by Brave/Edge/Playwright.
- [~] **0.2** `--profile-directory=<dir>` with a URL, browser running / not / in another profile.
- [~] **0.3** Firefox `-P <name>` with a URL while another profile runs.
- [~] **0.4** Safari, Arc, Dia: any way to open a URL in a named profile.

## Phase 1 — The seat is a record

- [x] **1.1 `browser.json`** in the account's own agent-switch folder: `kind`
      (`own-folder` | `linked` | `agent-browser` | `none`), `browser` id, the
      folder and its creating brand, or the linked data dir + profile directory
      + name/e-mail shown at link time, and `witness` (account, date).
      verify: `src/browser-seat.ts` Seat union; tests/browser-seat.test.ts "browser.json: …" (shape, 0600, no cookie/token fields).
- [x] **1.2 One reader `seatOf(provider, name)`**; `--browser`/`--isolated`
      stay one-run overrides.
      verify: `seatOf` in `src/browser-seat.ts`; flags stay overrides in `planOpen`/`signInBrowser`; test "seatOf reads the profile's own record".
- [x] **1.3 Adoption:** an existing `browser/` folder becomes an `own-folder`
      seat with an unknown brand, settled on first open.
      verify: `readSeatAt` adopts `browser/` (writes nothing), `settleBrand` on first open; tests "adoption", "settleBrand".
- [x] **1.4 Guards** (refusals and `doctor` rows): seat browser missing, own
      folder gone, own folder asked to open in another brand, two accounts of
      one provider on one native profile.
      verify: `planOpen`/`seatProblems`/`planLink` refusals + `doctor` `browserSeatChecks`; tests "planOpen: …", "seatProblems", "DP-d", "doctor: …".

## Phase 2 — Open it

- [x] **2.1 `agent-switch browser open <account> [url] [--usage] [--new-window]`**
      for every provider; default URL the provider's web home. Launch plans are
      pure functions beside `isolatedWrapperScript`.
      verify: `browser open` in `src/commands/browser.ts`; pure `ownFolderLaunchPlan`/`linkedLaunchPlan`/`plainLaunchPlan` in `src/browsers.ts`; tests "launch plan: …", "web URLs".
- [x] **2.2 `web` becomes this command**; Playwright only when no supported browser exists.
      verify: `cmdWeb` = `cmdBrowserOpen("claude")`; Playwright via `lastResort`; test "planOpen: Playwright's Chromium only as the last resort".
- [x] **2.3 `browser list [--json]`** (seats + native profiles per installed
      browser) and **`browser link <account> <browser> <profile-dir>` / `unlink`**.
      verify: `browser list|link|unlink|new-folder`; `parseLocalState`/`nativeProfiles` read only `Local State`; tests "Local State", "native profiles", "planLink".
- [x] **2.4 `remove`** asks before deleting an own folder; never touches a linked one.
      verify: `remove` question carries `removalNote` (own folder named, linked untouched); test "removalNote (2.4)".

## Phase 3 — Sign-in goes through the seat

- [x] **3.1 `add` and `login`** build `$BROWSER` from the seat when no flag is given.
      verify: `signInBrowser` in `src/commands/profiles.ts` via `planSignIn`; test "planSignIn (3.1)".
- [x] **3.2 The witness** is written when a staged sign-in commits through the seat.
      verify: `witnessSeatAt` after the committed `login` when `viaSeat`; test "witness: written for an existing seat, never creates one".

## Phase 4 — One button on every account row

- [x] **4.1 A web button** beside the desktop-app button, same icon, same place,
      on the tray row, the Limits row, the accounts page and the account sheet.
      Tooltip "Open <web home> as <e-mail>".
      verify: `WebButton` (`gui/src/v3/web-seat.tsx`) → `ipc.browserOpen`; tray forwards via `TRAY_WEB_EVENT`; `gui/src/v3/web-button.test.tsx`.
- [x] **4.2 Its menu:** Open usage page · Open in new window · Sign in again ·
      Browser for this account….
      verify: right-click menu (`webMenuItems`); test "right-click offers the four entries". No row has a menu of its own (the Limits popover is a dialog).
- [x] **4.3 "Browser for this account"** sheet: installed browsers, under each
      "its own folder" and the native profiles found with their e-mails; Agent
      Browser as a row when present; rows a browser cannot do shown as such.
      verify: `BrowserSeatSheet` + `BrowserSeatHost` (`browser link` / `browser new-folder`, replace asks twice); tests "Browser for this account (4.3)". No Agent Browser row: nothing discovers it yet (Phase 6 is contract only).
- [x] **4.4 States** in the existing colours: no seat → opens 4.3; no witness →
      opens, blue note "not signed in here yet"; browser missing → orange.
      verify: `seatStateOf` / `clickAction` / `webTitle`; test "no seat → the sheet; no witness → …; browser missing → orange".
- [x] **4.5 Claude Design:** the row with the button and the sheet as boards,
      rendered from the real v3 window on the seeded demo home (`npm --prefix gui
      run v3-render`), on their own canvas "Agent Switch – Account & Browser".
      Not on the main v3 canvas: a rebuild of its bundle from this branch would
      drop the boards of the open design-session branches; it gets them once this
      lands on `dev/v3`.
      verify: v3-render Accounts page clean of new findings (the one "no session
      rows" finding exists on `origin/dev/v3` too); `gui/src/v3/web-button.test.tsx`.
- [x] **4.6 A test fails** if one of the four surfaces lacks the button.
      verify: `web-button.test.tsx` "the web button is on every account surface" (fails with the Limits-row button removed, checked).

## Phase 5 — Links from a session open as its account (opt-in)

- [x] **5.1 Setting, default off:** "Open a session's links in its account's
      browser"; the link opener then uses the session account's seat.
      verify: Settings › Open in switch (`getLinksAsAccount`); `openSessionLink` in `gui/src/v3/adapter/actions.ts`; test "a session's links open in its account's browser only with the setting on".

## Phase 6 — Agent Browser is a seat kind

- [x] **6.1 A written, versioned contract** (`docs/contracts/browser-seat.md`):
      discovery (`agent-browser --json` capabilities), `profiles`, `open(profile,
      url)`, the witness rule. Nothing of Agent Browser is built here.

      verify: `docs/contracts/browser-seat.md` (record, seatOf, witness, constraints, Agent Browser v1, not built).
- [ ] **6.2 The discovery contract after BQ7** of
      `road-to-a-browser-the-agent-enters-by-its-own-door`: either the v1
      section is withdrawn (the `agent-browser` kind stays reserved and refused)
      or it is kept under the command name the owner picks. Nothing runs a
      binary called `agent-browser` from PATH until then.
      verify: no `agent-browser --json` line in `docs/`, or the new name in
      every line; the refusal at `src/browser-seat.ts:257` unchanged.
      note for the owner 2026-12-07 (lane swarm): checked. Nothing runs `agent-browser`: no spawn or exec of that name in `NX:src/` (the kind is parsed in `browser-seat.ts:99-101`, refused in `planOpen` at `:257` with `agent-browser-unbuilt`, skipped at `:300`, named in `commands/browser.ts:133`). The four `agent-browser` lines in `NX:docs/contracts/browser-seat.md:97-109` describe a contract, and the section says "not built" (`:90-95`), so they are not a false description of something that exists; withdrawing them is BQ7 option 1 (`road-to-a-browser-the-agent-enters-by-its-own-door.md` § Owner decisions, proposal 1), an owner decision, so the docs were not edited. Closes once BQ7 is answered.
      blocked: BQ7 (owner) in road-to-a-browser-the-agent-enters-by-its-own-door.
