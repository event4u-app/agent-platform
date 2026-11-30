---
complexity: structural
status: open
tree_pin: 594af0c
relates:
  - slug: road-to-a-browser-that-opens-as-the-account
    relation: extends
    note: "Same round. That roadmap owns the browser seat; Phase 5 here (sign-in in one click) uses it, and it replaces this file's former LoginBrowser step and Agent Browser phase."
  - slug: road-to-a-chat-that-reads-well
    relation: extends
    note: "Its Phase 5 built the per-account sign-in browser; its open probe 5.1 (Google SSO) is the same question as 0.7 here."
  - slug: road-to-sessions-that-hold-wherever-they-run
    relation: extends
    note: "Parked. Its Phase 1 (a resumed session lands on its own account) is the read side of Phase 3 here."
---

# Road to a profile that stays its own account

> **Source:** `agents/tmp.old/inbox-2026-11-e/` — the owner's two-turn chat of
> 2026-11-29 plus four supplied plans (two per turn, from two assistants).
> Owner, turn 1: "1. Logins verfallen 2. Wenn Sessions switchen sollen, dann
> ändern sich aktuell Profile … meine Account-Verwaltung ist dann
> durcheinander/kaputt. 3. Es kann sich nicht 100% automatisch anmelden …
> liest es den Code aus und löscht danach diese eine EMail." Owner, this run:
> "arbeite diese am Ende automatisch ab … und erstelle dann einen PR".
> <!-- md-language-check: ignore -->
>
> **Verified at** `origin/dev/v3` @ `594af0c` (the supplied plans' own pin) and
> re-checked at local `dev/v3` @ `f5c003f`; the files named below did not move
> in a way that changes a finding.

## Goal

A profile is one account and stays that account. A switch moves the
conversation, not the login. A login that is about to end says so in the app
before it ends, and getting it back costs one click.

## Why the three symptoms are one design

| ID | Finding (verified) | Where |
|---|---|---|
| F1 | No profile knows which account it should be. `login` compares a fresh sign-in against the identity Claude Code last stamped into the profile's `.claude.json`; a profile with no stamp takes any account. While a profile is rebound the stamp names the borrowed account, so the real account is refused as "wrong account" and the borrowed one is committed. | `src/commands/profiles.ts:222`, `src/staged-login.ts:45-52`, `src/profiles.ts:257-260` |
| F2 | A rebind has no end. `restoreRebind` runs only from `rebind --restore`, a second switch, a hand-over to another borrower and `remove`. | `src/rebind.ts:721,865,941,951`, `src/commands/rebind.ts:205` |
| F3 | Only `remove` reads the binding. Auth status, usage, `run` and `login` do not, so a lent profile reads as "No stored login" — an expired login to the eye. | `src/commands/profiles.ts:582,592`, `src/auth-status.ts:88` |
| F4 | The borrower's own login waits in a Keychain stash nobody refreshes; a late restore puts back a dead login. | `src/rebind.ts:814`, `src/token-freshen.ts:220-229` |
| F5 | The borrower's own credential is read before the lock and stashed under it without a re-read; a refresh in between stashes a spent token. | `src/rebind.ts:724` → `:814` |
| F8 | A Claude switch defaults to the credential move. The session move (`takeover`, no store written) is taken only when the target runs a session itself. | `src/link/execute.ts:79-87` |
| F9 | An ended login is a service-log line; `expiring` exists but reaches no surface. | `src/login-keepalive.ts:309`, `src/auth-status.ts` |
| F11 | The delegated refresh passes the caller's whole environment to `claude doctor`, auth overrides (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, …) included. | `src/token-freshen.ts:135-137` |
| F12 | A staged sign-in clears the old Keychain entry before the new credential file is written; a failed write leaves the profile with nothing. | `src/staged-login.ts:132-134` |

## Constraints (binding)

1. `NON-GOALS.md` stands: no token leaves the machine, nothing is proxied.
2. ADR-003 stays the only sanctioned write into Claude Code's store. This
   roadmap narrows its use; it adds no second writer.
3. ADR-004 stays: agent-switch never performs the refresh grant itself.
4. Sign-in happens in a real browser on the provider's own pages. No embedded
   webview, no page of ours that takes an e-mail address.
5. No step solves, bypasses or waits out a CAPTCHA or challenge, or hides that
   a browser is automated. A challenge ends the automatic path.
6. The mail reader is code, not an agent: fixed query, fixed sender, link-host
   allow-list. No model reads the mailbox, nothing of it reaches agent-config,
   a subagent or a log.
7. Every automatic step is off until the owner turns it on.
8. No pin, journal, ledger or log line holds token material.

## Threat model (written before the first edit)

| Abuse / failure | Control | Negative test |
|---|---|---|
| A sign-in to the wrong account is committed into a profile | the pin decides, not the stamp (2.3) | borrowed account into a rebound profile → refused |
| A switch overwrites another account's login | hosted sessions move by takeover (3.1); a lease ends (3.2–3.3) | hosted switch plans no `rebind` |
| A repair guesses an owner for a credential | `repair` only restores a recorded binding; everything else becomes "sign in again" | foreign stamp without a binding → no write planned |
| A shell override leaks into the refresh | sanitised env (4.7) | `ANTHROPIC_API_KEY` in the parent → absent in the child env |
| A crash mid-commit loses the login | write before clear (4.8) | write throws → old Keychain entry still there |
| A mail link opens somewhere else | host allow-list, account's own seat only (6.3) | non-Anthropic host → dropped |
| A token in a ledger/pin/log | types without token fields (2.1, 4.1) | serialized ledger line has no `token`/`secret` substring |

## Decisions (owner-delegated by the invocation, recorded here)

| ID | Question | Decision | Rung |
|---|---|---|---|
| DP1 | Where does the pin live, who writes it? | `account.json` in agent-switch's own profile folder; written only by a committed staged sign-in and by one-time adoption. | delegated, reversible |
| DP2 | Default move for a hosted Claude session? | Takeover. It already exists and writes no store; 0.5 measures what it costs. | delegated, reversible (falls back by one line) |
| DP3 | Keep rebind? | Keep, as a lease for sessions agent-switch cannot type into; retired if 0.2 or `r05` fails (3.7). | delegated, conditional |
| DP4 | Mail source? | Fixed code against Microsoft Graph on a dedicated mailbox. Not an Outlook MCP server, not an agent driving Outlook (both assistants of the source agree). "Delete" is Graph's delete, which moves the message to Deleted Items — the owner's "löscht diese eine EMail" and the no-hard-delete rule both hold. <!-- md-language-check: ignore --> | delegated |
| DP5 | Unattended sign-in (6.5)? | **Owner decision, open.** Anthropic's Consumer Terms §3 bear on automated access; the account is at stake. Nothing in this roadmap builds it; assisted mode (6.4) is the default. | owner-reserved |
| DP6 | Early refresh for busy profiles (4.6)? | Only on a measured drop in 0.6. | delegated, conditional |

## Phase 0 — Live spikes (need real or throwaway accounts on the owner's Mac)

- [~] **0.2** Live `r02`–`r04` rebind spikes on the installed Claude Code.
- [~] **0.3** New `r05` (restore while the borrower runs, token in its refresh
      buffer) and `r06` (bind while the running profile's own token is in it).
- [~] **0.4** `refreshTokenExpiresAt` of one idle and one busy profile over ten days.
- [~] **0.5** Hosted takeover: seconds to "carries on", what does not survive.
- [~] **0.6** Four live sessions on one throwaway profile over five token cycles,
      with and without one early `claude doctor`.
- [~] **0.7** In an account's own browser seat: what `claude auth login` still
      asks for; whether the login-mail link signs in without a code; Google SSO.
- [~] **0.8** A dedicated mailbox receiving only login mail; Graph device-code
      sign-in; filtered list, get, delete → 204. Needs the owner's app registration.
- [~] **0.9** `CLAUDE_CODE_OAUTH_TOKEN` on one worker profile: what stops working.

## Phase 1 — Untangle what is tangled now

- [x] **1.1 `agent-switch accounts check [--json]`.** Read-only, no secret
      printed. One row per profile with one verdict: `own` · `lent to X` ·
      `serves X (lease)` · `foreign account, no lease` · `shares an account
      with X` · `stash ends <date>` · `unpinned` · `unknown`.
      verify: `tests/accounts.test.ts` (fixture profiles, every verdict).
- [x] **1.2 `agent-switch accounts repair [--yes]`.** Prints a plan from 1.1;
      applies only with `--yes`. The only write it ever plans is the ordinary
      `restoreRebind` of a recorded binding, under its own guards. Every other
      non-`own` row becomes "sign in again with `agent-switch login …`" —
      never a guessed credential move. A second run plans nothing.
      verify: `tests/accounts.test.ts` (binding → restore planned; foreign stamp → no write; second run plans nothing).
- [x] **1.3 `doctor` shows the non-`own` rows of 1.1 as findings.**
      verify: `tests/accounts.test.ts` (`accountChecks`).

## Phase 2 — A profile knows who it is

- [x] **2.1 `account.json`** beside the profile's `config/`: `accountUuid`,
      `email`, `orgUuid`, `pinnedAt`, `pinnedBy` (`sign-in` | `adopted`). No token.
      verify: `tests/account-pin.test.ts`.
- [x] **2.2 Two writers only:** a committed staged sign-in, and one-time
      adoption where stamp and credential agree and no binding exists.
      verify: `tests/account-pin.test.ts` (`pinSignIn`, `adoptPin`).
- [x] **2.3 `login` judges against the pin** (F1). Unpinned and unbound: the
      stamp is adopted first. Bound (lent or borrowing): refused, with
      `rebind --restore` as the offered action.
      verify: `tests/account-pin.test.ts` (`loginGate`).
- [x] **2.4 `identity()` returns the pin**, the stamp only where none exists;
      stamp ≠ pin without a lease is 1.1's `foreign account`.
      verify: `tests/account-pin.test.ts` (`identity()`), `tests/accounts.test.ts`.
- [x] **2.5 Codex pins from its own identity source; Antigravity** reports a
      changed account against the pin instead of the stamp.
      verify: `tests/account-pin.test.ts` (gate and pin writers are provider-neutral); wiring in `src/commands/profiles.ts` (`loginGateDeps`, `loginInPlace`) has no unit test — it spawns the provider CLI.
- [x] **2.6 Property test:** random sequences of sign-in, rebind, restore and
      refresh never change a profile's pin.
      verify: `tests/account-pin-property.test.ts` (200 seeds × 40 steps).

## Phase 3 — A switch moves the session; a credential move is a lease

- [x] **3.1 Hosted Claude sessions move by takeover** (F8, DP2): `planMove`
      takes the takeover branch first when the session is hosted. No store is
      written. "After the turn" stays the armed rebind: no takeover arm exists,
      and an in-place respawn mid-turn would cut the turn off. The app's
      `moveOne` plans the same.
      verify: `tests/link-execute.test.ts` (3.1), `tests/daemon-requests.test.ts`, `gui/src/v3/adapter/actions.test.ts`.
- [x] **3.2 A rebind is a lease.** The marker gains the session id it was made
      for and `endsAt` = the stash's refresh end minus a day (F4), capped at
      seven days when that end is unknown.
      verify: `tests/rebind.test.ts` (3.2 ×3: endsAt, cap, old marker), `tests/rebind-arm.test.ts`, `tests/link-execute.test.ts`.
- [x] **3.3 The service ends leases** on its tick: the borrowing session gone,
      or `endsAt` passed → ordinary `restoreRebind` with every guard. A refused
      restore is logged once with the reason and not retried blind.
      verify: `tests/lease.test.ts` (`leaseDecision`, `endLeasesOnce`: 10 min grace, hourly retry, log once).
- [x] **3.4 Re-read under the lock** the running profile's own credential
      before it is stashed (F5).
      verify: `tests/rebind.test.ts` (3.4 ×3: rotated → fresh stash, other account / emptied → refused, nothing moved).
- [x] **3.5 Readers learn the lease** through one `effectiveAccount(profile)` →
      `{ via: "own" | "lease", lentTo, borrowedFrom }`: auth status says "lent
      to X" instead of "No stored login"; `run` on a lent profile refuses with
      the restore command.
      verify: `tests/lease.test.ts` (`effectiveAccount`, `runRefusal`), `tests/auth-endings.test.ts` (`withAccountContext`), `gui/src/vm/build.test.ts` (lent never demotes).
- [x] **3.6 The v3 window shows a lease** on both account rows (the existing
      attention pattern, text in the tooltip) and offers "End now".
      verify: `leaseOf` (data.ts), `LeaseNote` on tray / Limits / Accounts rows, End now in the Limits popover and Accounts page → `ipc.endLease`; test "a lease on both account rows (3.6)".
- [~] **3.7** If 0.2 or `r05` fails: rebind off by default behind the existing
      kill switch. Gated on Phase 0.

## Phase 4 — Logins that last, and say when they will not

- [x] **4.1 Login ledger**, `~/.agent-switch/login-ledger.jsonl`: one line per
      observed change of a profile's login state — state, live sessions, lease
      state, last delegated refresh outcome, refresh end. No token material.
      verify: `tests/login-ledger.test.ts` (change-only lines, restart, serialized line has no token/secret/refresh_token).
- [x] **4.2 Typed endings** in auth status: `lent`, `refresh window ended`,
      `cleared by the provider`, `shares the default install's login`,
      `never signed in`.
      verify: `tests/auth-endings.test.ts`.
- [x] **4.3 Needs you, days ahead:** `expiring` and every typed ending become a
      Needs-you item with the one action that fixes it. Engine side done
      (`needs --json` items carry `ending`); the window's `signin` action still
      opens the sign-in sheet for a `lent` item instead of the restore
      (`gui/src/v3/adapter/actions.ts` `onAct`, with 3.6).
      verify: `tests/needs-auth.test.ts`; GUI: a `lent` item runs `rebind --restore --profile <borrower>` (test "a lent login's Needs-you item ends the lease").
- [x] **4.4 A profile sharing the default install's login** gets a standing
      item "give it its own login".
      verify: `tests/needs-auth.test.ts`.
- [~] **4.6** One early delegated refresh for profiles with several live
      sessions — gated on 0.6 and an ADR-004 amendment (DP6).
- [x] **4.7 Sanitised refresh environment** (F11): `doctorEnv` drops
      `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`,
      `ANTHROPIC_BASE_URL` and inherited `CLAUDE_CONFIG_DIR`; after a refresh the
      store is re-read and must still resolve to the pin, else the outcome is
      `identity-changed`.
      verify: `tests/token-freshen.test.ts` (`doctorEnv`, `identity-changed`).
- [x] **4.8 Write before clear** (F12) in `commitStaged`.
      verify: `tests/account-pin.test.ts` (`commitStaged`).

## Phase 5 — Sign-in costs one click

- [x] **5.1 "Sign in again"** from Needs you runs the staged sign-in against
      the pin in the account's browser seat
      (`road-to-a-browser-that-opens-as-the-account` Phase 3).
      verify: Needs you and the web menu open the existing sign-in (`login`, seat-routed by the CLI) through `openSignIn`; tests in `actions.test.ts`, `web-button.test.tsx`.
- [~] **5.2 The ladder** (nothing to do · seat still signed in, one click ·
      link needed · Google once) written from 0.7 into the sign-in sheet.
- [x] **5.3 Sign-in windows queue,** one at a time per provider.
      verify: `gui/src/sign-in-queue.ts` held by `ReauthDialog` while a sign-in runs; test "sign-in windows queue one at a time per provider". Window-only: a `login` from a terminal is not queued.

## Phase 6 — The login mail, read by code

- [x] **6.1 `LoginMailSource` interface** `waitForLink(address, since)` /
      `remove(messageId)` and a Graph implementation over an injected fetch,
      off until configured. Its token lives in the OS keychain under an
      agent-switch name.
      verify: `tests/login-mail.test.ts` (fixed query, bounded poll, abort, DELETE of exactly the id, device code, refresh into the vault only, no source → fetch never called); `src/login-mail.ts`, `agent-switch mail status|setup|forget`.
- [x] **6.2 Message selection is pure and tested:** sender on Anthropic's
      domain, addressed to the account, received after the request, newest;
      link must be https on an allow-listed Anthropic host.
      verify: `tests/login-mail.test.ts` (`pickLoginLink`/`extractLoginLink`: foreign and look-alike senders, older than `since`, other address, non-allow-listed host, first sign-in link only).
- [~] **6.3 Setup** on the owner's tenant: app registration, dedicated mailbox
      confirmed to hold only login mail (0.8).
- [x] **6.4 Assisted mode:** the user starts the sign-in; agent-switch waits
      for the link and opens it in the account's seat; the message is removed
      after the sign-in commits or after ten minutes. Each use is an activity
      line naming the account, never the link.
      verify: `tests/login-mail.test.ts` (`startMailLink`, `sweepUsed`: commit removes only the used id, 10-minute timer, next run sweeps the record, activity line without link); wiring `login --mail-link` in `src/commands/profiles.ts` / `src/commands/mail.ts` has no unit test — it spawns `claude auth login`.
- [~] **6.5 Unattended mode** — exists only if the owner decides DP5.
- [x] **6.6 Manual paste** stays the path that always works.
      verify: `prepareMailLink` returns null (no source, not signed in, no e-mail, not Claude) and the sign-in runs unchanged with the reason printed; timeout says so (test "no mail in time").

## Read and deliberately not taken

- Refreshing tokens ourselves, an operation journal in SQLite, Gmail/IMAP
  adapters, a mini browser, 10,000-interleaving simulation gates, fixing Claude
  Code's own refresh race. Reasons in the run's ledger (PR body); the short
  form: ADR-004, the marker files already journal the one cross-store write,
  one mailbox source first, Google refuses embedded views, a property test (2.6)
  carries the invariant at proportionate cost, not ours to fix.
- Codex keep-alive firing earlier and Antigravity's weekly cadence: the cadence
  is argued in `src/login-keepalive.ts:40-51`; the ledger (4.1) measures it.
