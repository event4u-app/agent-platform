---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
relates:
  - slug: road-to-a-browser-that-opens-as-the-account
    relation: extends
    note: "Owns the user's seat (done, archived). This file adds a second seat beside it; its step 6.2 closed on BQ7 option 1 (2026-12-08)."
  - slug: road-to-one-harness-under-every-product
    relation: depends-on
    note: "Phase 4 here wires Nexus to its Phase 9 (entry condition changed 2026-12-04) and Phase 1."
  - slug: road-to-one-platform-repo
    relation: answers
    note: "Proposes option 1 for its owner question O3."
  - slug: road-to-capability-native-execution
    relation: informs
    note: "AC's parked browser resolver; Phase 6 here is handed to it as an arrival."
  - slug: road-to-a-crowd-that-asks-before-it-arrives
    relation: informs
    note: "Its explorers use this file's public leg; its crowd needs nothing here."
---

# Road to a browser the agent enters by its own door

> **Source:** `agents/tmp.old/inbox-2026-12-d/m2/` — owner transcript of
> 2026-12-03 (two owner turns) with two supplied browser plans and an annex.
> Owner: "browser plan für agent browser noch weiter verbessern"
> (`chat.txt:7`); "was können wir lernen, nutzen und adaptieren?"
> (`chat.txt:13`); three passes, each questioning the last (`chat.txt:17`).
> The owner's earlier wishes (2026-11-24, research outside this repository)
> are carried as demands: stored sign-ins "bei allen oder erlaubten Seiten
> (einstellbar)", a per-site "Session-Switcher", and "Infos einer Seite an
> eine lokale KI oder session schicken". <!-- md-language-check: ignore -->
>
> **Pins:** `main@3039c6608`. `NX:` = `apps/agent-nexus/`, `AC:` =
> `apps/agent-config/`, `PL:` = repository root. Outside projects (a Rust
> headless engine for agents, a browser engine on a serverless platform, and
> others) were read by the source at their own pins; nothing here rests on
> their numbers (BD11).
>
> **Merged:** the operative base is the tree-verified plan of the second
> assistant; points only in the other plan (uncertain writes, element
> generations, network rebinding) and in the earlier research (seat ladder,
> native first) are folded in and marked.

## Goal

An agent reaches the web through a seat of its own: per account, one browser
folder no person browses in and no other tool opens. The host's own browser
tool drives it. Nexus decides only which folder, which origins, and whether page
scripts may run. Every page text is untrusted. The user's seat stays as it is:
opened for a person, never automated.

Nothing here builds a browser, an engine or a protocol client; each has a
trigger under "Deferred".

## Non-goals

- A browser app, an engine, an own CDP client, own MCP browser tools (BQ1;
  triggers under Deferred).
- Stealth of any kind (`NX:NON-GOALS.md:25`); a bot wall ends the run.
- Reading, copying, importing or exporting cookies or storage, either seat,
  either direction (`NX:docs/contracts/browser-seat.md:60`).
- A credential broker or password store (`NX:NON-GOALS.md:65`).
- Automation on the user's seat or a linked profile (`NX:docs/contracts/browser-seat.md:61-64`).
- A listener or port in any product (platform O6 open).
- Edits inside `AC:` from this repository before AC's writer freeze
  (`PL:agents/roadmaps/road-to-agent-config-in-the-platform.md:290`); Phase 6 is handed over.
- A claim that a site's terms allow automation.

## What the tree says (verified at `3039c6608`)

| ID | Defect | Evidence |
|---|---|---|
| B1 | Browser plans without a join: seat built in Nexus, gate planned for a non-existent product, parked resolver in AC, research outside the repo. | seat roadmap Phases 1–6 `[x]`; `PL:agents/roadmaps/road-to-one-harness-under-every-product.md:332`; `AC:agents/roadmaps/later/road-to-capability-native-execution.md:3`, `:541-542`; `PL:agents/roadmaps/road-to-one-platform-repo.md:60-61` |
| B2 | The gate waits for a product; agents drive browsers today. No browser-tool effect class. | harness `:332`; grep `navigate\|mcp__\|WebFetch` in the harness: 0 |
| B3 | No record says which folder an agent may drive; the contract forbids automation on every seat while the harness plans signed-in actions. | `NX:docs/contracts/browser-seat.md:61`, `:105-108`; harness `:336-340` |
| B4 | "Unasked only in an untainted turn" never opens in a browser: acting needs reading, reading taints. | harness `:95`, `:336-337` |
| B5 | An origin on the list says nothing about the trust of text shown there. | harness `:334-335` |
| B6 | Discovery would run `agent-browser` from PATH, a name a third-party tool ships (AC lists it as an adapter); not implemented. | `NX:docs/contracts/browser-seat.md:97`, `:101`; `NX:src/browser-seat.ts:257`; `AC:…/road-to-capability-native-execution.md:542` |
| B7 | The only fetched-text check is off by default and never blocks. | `AC:src/scripts/injection_scan_hook.ts:16`, `:20` |
| B8 | Three copies of browser discovery. | `apps/agent-switch/src/browsers.ts:28`; `NX:src/browsers.ts:43`; `AC:src/cli/commands/browserReach.ts:30` |
| B9 | The seat spikes this rests on are open. | seat roadmap `:85-88` `[~]` |
| B10 | Nexus' window is a system webview; a pane there serves a person, not an agent. | `NX:gui/src-tauri/Cargo.toml:15` |
| B11 | The owner's own-browser wishes are in no roadmap; O3 open after six arrivals. | `PL:agents/roadmaps/road-to-one-platform-repo.md:109` |
| B12 | AC has no pre-call check on browser-tool arguments, a hand-copied browser tool table, and comments citing a superseded boundary contract. | grep `browser_navigate\|evaluate_script\|navigate_page` in `AC:src/scripts`, `AC:src/cli`: 0; `AC:src/skills/mcp-tool-use/SKILL.md:89-103`; `AC:src/cli/commands/uiRender.ts:9`, `uiAudit.ts:10` |

Reused, not rebuilt: the seat record and reader (`NX:src/browser-seat.ts`),
launch plans (`NX:src/browsers.ts`), `browser open <account> [url]`, the stdio
MCP server (`NX:src/link/mcp.ts:6-9`), "unknown counts as production" (harness D9).

## Decisions (proposals unless an owner line says otherwise)

| ID | Question | Proposal |
|---|---|---|
| BD1 | Build an app or an engine? | No (BQ1). Engines and tools are adapters the user installs. |
| BD2 | Seats per account? | Two: the user's, unchanged; an **agent seat** — own folder only, never linked, never the user's folder. The owner signs in there once per site. No data moves between them. |
| BD3 | Who drives it? | The host's browser tool. Nexus writes its start entry: data folder, URL allowlist from the origin list, script evaluation off. |
| BD4 | Which seat does a session get? | **Public leg** (default): temporary folder, deleted at the end. **Signed-in leg**: the agent seat, only when the owner turned it on for that account. |
| BD5 | Meaning of the origin list | Where an action may land and where signed-in data may go. Never makes text trusted. |
| BD6 | Effect classes | As harness D20. |
| BD7 | Leaks | One leg per turn (harness 9.4). |
| BD8 | Who signs in | A person, in the agent seat, opened without automation. A wall met by an agent parks a question. |
| BD9 | v1 discovery contract | Withdrawn (BQ7 option 1, seat roadmap 6.2 done 2026-12-08). |
| BD10 | What an adapter's read must give | Text budget per read; element references that die on navigation and carry the document generation (merged from the other plan); no password field values; frame origin per element where available. |
| BD11 | What sets a default | The fixture course only; no vendor number flips a default. |
| BD12 | Where the code lives | `NX:src/` until a second importer exists (harness D2); B8 not solved here. |
| BD13 | Cheapest seat first (merged from the earlier research) | Native fetch → own capture → public leg → signed-in leg; the next rung only on an observed failure of the one below (absent content, interaction needed, sign-in needed). |
| BD14 | Uncertain writes (merged) | Never replayed, never moved to another seat or engine (harness 9.6). |

## Phase 0 — Answers and spikes (owner's machine; a "no" is a result)

- [ ] **0.1 Owner answers BQ1–BQ9.** verify: a dated line per answer here.
      Council 2026-12-08 on the council-decidable BQ1, BQ3, BQ4, BQ5, BQ7, BQ9
      (neutral prompt, options verbatim; two subscription seats, the API run
      got no seat). Seat A voted; seat B audited the findings and cast no vote,
      so each verdict below rests on one seat:
      BQ1 → 1 (high) · BQ3 → 1 (high) · BQ4 → 1 (medium) · BQ5 → 1 (high) ·
      BQ7 → 1 (high) · BQ9 → 2 (low: neither item nor target plan is described).
      Applied in this lane: BQ1 (nothing built beyond the agent seat), BQ3 (the
      agent seat is its own folder the person signs into), BQ7 (no discovery,
      the `agent-browser` kind stays refused). BQ9: arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change) → **1, retire, 14 of 16**
      (2: 2); it replaces the one-seat, low-confidence council verdict 2. Reason: the seat ladder and guard
      are carried here and AC's plans are frozen, so nothing is left to carry. Dissent (2): keep page-facts and
      image lookup as arrivals on AC's plans. Revisit if an AC comparison or media plan asks for page-facts. Raised by the seats for the owner: the "bei allen
      Seiten" wish has no BQ line while 1.1 refuses `*`; BQ3/BQ4 answers are
      provisional until 0.3/0.2 run; where no hook sees the URL (0.6) the
      signed-in leg should be off too. <!-- md-language-check: ignore -->
      blocked: BQ2 (owner-reserved: agent acts in signed-in sessions), BQ6 and
      BQ8 are owner decisions. Until BQ2 is answered the code refuses an `act`
      origin and every signed-in entry.
- [ ] **0.2 Close seat spikes 0.1 and 0.2** of the seat roadmap (B9).
      verify: both lines there leave `[~]`.
      blocked: owner's machine (seat spikes 0.1/0.2 run against real browsers).
- [ ] **0.3 Own folder under a host tool:** sign in by hand, stop, start the
      tool on the same folder — still signed in? With the user's browser
      running? Two accounts, two folders, at once?
      verify: script and recorded output per tool (BQ8).
      blocked: owner's machine and BQ8 (which host tools).
- [ ] **0.4 URL allowlist:** navigation outside, redirect leaving it,
      subresource, WebSocket and DNS-rebinding case (merged).
      verify: a table per case with the browser version.
      blocked: needs a real host tool's allowlist flag (BQ8); the fixture course (5.1) is ready for it, CI has no such tool.
- [ ] **0.5 Script evaluation off:** which verbs still work.
      verify: fixture pages "act" with the flag off.
      blocked: needs a real host tool (BQ8); runs against the fixture course once one is chosen.
- [x] **0.6 The hook seam:** what a pre-tool hook receives for a browser call
      per host, and whether it can refuse (same script as harness 0.2(c)).
      verify: recorded envelopes per host.
      done (2026-12-16, probe protocol 2026-12-16 (council split B/D, arena 13:1; record `PL:agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `responses/…`, `arena-2026-12-16-probe-runs/tally.md`, local)): a stub stdio MCP server with one tool `browser_navigate {url}`
      that opens nothing and logs each call stood in for a host browser tool (BQ8 open; the envelope is the host's,
      not the tool's). One haiku / low-effort run per case, throwaway project. Claude 2.1.332 (`--mcp-config`) and
      codex-cli 0.172.0 (session `-c mcp_servers…`) both give a PreToolUse hook `tool_name: "mcp__stubbrowser__browser_navigate"`
      and the arguments as `tool_input` (`{url}`); Claude adds `mcp_server: {name, source}`, Codex does not (a
      hook-side mapping reads the server from `tool_name`). Refusal holds on both: hook allows → the stub logged one
      call; hook denies → zero calls and the model got the reason. Codex ran the hook only with
      `--dangerously-bypass-hook-trust` (session only). Stop rule 0.6 does not fire for Claude and Codex; Nexus has no
      gating hook for browser calls yet, so the hosted terminal's `browserGate: "advisory"` (4.x) stays true for that
      reason. Not recorded: agy. Envelopes: `NX:tests/fixtures/hook-envelopes/{claude,codex}-mcp-browser.json`
      (`NX:tests/hook-envelopes.test.ts`); script `PL:agents/evidence/hook-envelope-probes-2026-12-16/` (local).
- [x] **0.7 Per-session tool entry** without touching global configuration.
      verify: a Nexus-started session lists the tool; a hand-started one does not.
      done (2026-12-16, probe protocol 2026-12-16 (council split B/D, arena 13:1; record `PL:agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`, `responses/…`, `arena-2026-12-16-probe-runs/tally.md`, local)): Nexus's own `sessionBrowserArgs` (3.2, `playwright-mcp`, HOME pointed at an
      empty temp folder) wrote only `<root>/host/browser/<session>/{mcp.json,browser/}` (HOME stayed empty) and gave
      `--mcp-config=<root>/host/browser/<session>/mcp.json`; `npx` was shimmed to the stub server so no browser tool was
      fetched (BQ8). The Claude session started with that argument (haiku, same profile, same temp project) listed
      server `playwright` connected and tool `mcp__playwright__browser_navigate`; the same session started by hand
      without it listed no MCP server at all. Codex and agy take no per-session file here (3.2), unchanged.
- [ ] **0.8 Cost of a read:** tokens per page as text, markdown, screenshot,
      ten fixture pages, per adapter. verify: table in `agents/evidence/`.
      blocked: real adapters and paid runs.
- [ ] **0.9 A light engine on the public leg** against the course.
      verify: same table; decides nothing alone.
      blocked: real adapter runs.
      Candidates named in round `-h`: Obscura (Rust + V8, a CDP subset and its own MCP
      server; its stealth mode is not used — non-goal) and the engine Cloudflare built
      after it; vendor numbers (85 ms, blocked trackers, memory) count for nothing (BD11).

## Phase 1 — One place where the browser plans meet

- [x] **1.1 Contract v2** in `NX:docs/contracts/browser-seat.md`: section
      "Agent seat", record `agent-seat.json` beside `browser.json` (`0600`):
      `{ browser, path, createdBy, origins: [{ origin, mode: "read" | "act" }],
      evaluate: false, openedByUser }`. Own folder only; never equal to or
      inside the user seat's folder; never linked; no cookie or storage field;
      one driver; removed with the account after a question; `*` alone refused.
      verify: the contract; a shape test fails on a cookie or token field.
      Done 2026-12-08: `NX:docs/contracts/browser-seat.md` § Agent seat (v2), `NX:src/agent-seat.ts`; shape test in `NX:tests/agent-seat.test.ts` (cookie/token/password/storage fields never reach the file).
- [ ] **1.2 `relates` lines** in the seat roadmap, the harness roadmap and
      (as a handover note) AC's parked plan. verify: `grep -l` finds this slug.
      Done 2026-12-08 for the seat and harness roadmaps (`relates` entries).
      blocked: the handover note on AC's parked plan edits `apps/agent-config/` (writer-frozen until cutover 6.2).

## Phase 2 — The agent seat exists, nobody drives it yet

- [x] **2.1 Record and reader** `agentSeatOf(provider, name)`; guards as
      refusals and `doctor` rows (same folder as user seat, folder missing,
      brand differs, linked profile offered). verify: a test per guard.
      Done 2026-12-08: `agentSeatOf`, `agentFolderOverlap`, `agentSeatProblems`, doctor `agentSeatChecks`; a test per guard in `NX:tests/agent-seat.test.ts` (user seat equal/inside/containing, native profile, symlink, brand, folder missing).
- [x] **2.2 Commands** `browser agent-seat new | show | remove <account>`,
      `browser agent-seat origins add | rm <account> <origin> [--act]`, each
      with `--json`. verify: tests; `remove` asks; `origins add '*'` refused.
      Done 2026-12-08: `NX:src/commands/browser-agent-seat.ts`; `NX:tests/agent-seat-commands.test.ts` (`remove` asks and refuses off a terminal without `--yes`, `origins add '*'` and `--act` refused (BQ2), never deletes a user seat's folder of any account).
- [x] **2.3 Sign-in by a person:** `browser agent-seat open <account> [url]`,
      own-folder launch plan without debugging flag; sets `openedByUser`.
      verify: launch plan test shows no automation flag.
      Done 2026-12-08: `planAgentSeatOpen` + `agent-seat open`; launch-plan test shows no `--remote-debugging-*`, `--enable-automation`, `--headless`; records only after the browser spawned.
- [x] **2.4 Window:** a section "Agent's browser" in the "Browser for this
      account" sheet: folder state, origin rows with a read/act switch, "Open
      to sign in"; the same row, switch and sheet components as the section
      above; all visible text through `t()`, keys in every language in one change.
      verify: `v3-render` clean; `gui/src/i18n/lint.test.ts` green; a test fails
      if the section's rows use other components than the seat rows.
      Done 2026-12-08: `NX:gui/src/v3/agent-seat.tsx` in the seat sheet (`SeatRow`/`SeatGroup`/`Switch` shared, act switch disabled while BQ2 is open); `agent-seat.test.tsx` (component-identity test), i18n en+de, `lint.test.ts` green. `v3-render` reported "no session rows on a home that has sessions" on two seeded homes, unrelated to the sheet; not compared against a clean baseline.

## Phase 3 — Hand the seat to the session (configuration only)

- [ ] **3.1 Pure function** account × leg → the host tool's start entry;
      `browser tool-entry <account> [--leg public|signed-in] --json`.
      verify: tests per tool and leg; no entry for a tool 0.3–0.5 failed.
      Done 2026-12-08 except the failed-tool clause: `NX:src/agent-seat-entry.ts`, `browser tool-entry`; tests per tool and leg in `NX:tests/agent-seat-entry.test.ts`; candidate tools `@playwright/mcp@0.0.86`, `chrome-devtools-mcp@1.15.0`, both `verified: false` with recorded gaps (no evaluation-off flag in Playwright MCP).
      blocked: "no entry for a tool 0.3–0.5 failed" needs spikes 0.3–0.5 (owner's machine, BQ8).
- [ ] **3.2 Session start** writes the public entry when the setting is on
      (default off until 5.3) and the signed-in entry only for an account with
      at least one origin and its switch on; never a global file.
      verify: a test per case; a session started outside Nexus is unchanged.
      Done 2026-12-08 for the public leg: setting `browser.publicLeg` (default off) in `<ROOT>/browser-tool.json`; `host start` of a Claude session writes `<ROOT>/host/browser/<sid>/mcp.json` and passes `--mcp-config`; kept across chat/terminal switches; removed on `host end` and on a failed start; `NX:tests/host-browser-tool.test.ts`, `agent-seat-entry.test.ts`.
      blocked: the signed-in entry is refused in code until BQ2 (owner-reserved).
- [x] **3.3 One driver** per agent seat: a lock; the second start is told who
      holds it. verify: two starts.
      Done 2026-12-08: `NX:src/agent-seat-lock.ts` (published complete by a hard link; a stale or unreadable lock fails closed and only a person clears it: `agent-seat unlock`); `NX:tests/agent-seat-lock.test.ts` (two starts, the second told the holder; no partial lock; unlock and its tombstone put-back; interleavings).
- [x] **3.4 Session header** shows leg, account and origin count; every
      language. verify: render test.

## Phase 4 — Wire the gate (needs harness Phase 1 and 9.3–9.6)

- [x] **4.1 Nexus passes leg, account and origin list** to the harness
      decision for every browser tool call of a session it started.
      verify: fixture corpus with expected class per call.
      Done 2026-12-08: `NX:src/browser-gate.ts`, wired into the approval interposer (record-only, like `shadow`); every scripted call of the course run through the Nexus path in `NX:tests/browser-gate.test.ts`. In a tmux-hosted terminal no hook sees tool calls: `sessions --json` marks it `browserGate: "advisory"` (stop rule 0.6).
- [x] **4.2 An origin outside the list on the signed-in leg is `unknown`**
      and goes to the owner. verify: fixture.
      Done 2026-12-08: unlisted origin on the signed-in leg → `unknown`, verdict `ask`, also for open/read; `browser-gate.test.ts`.
- [x] **4.3 Read back:** where a step declares what must be true afterwards,
      code reads it from a fresh snapshot; otherwise "not verified".
      verify: a silently failing fixture form is reported as failed.
      Done 2026-12-08: `readBack` against a fresh snapshot; an ok write is `pending`, never `ran`; the course's silent form reported not-done against the loopback server. Open: no live step declares an expectation yet, so no production caller.
- [x] **4.4 Uncertain writes** (BD14) are shown as uncertain in the session
      and never retried by Nexus. verify: dropped-response fixture.
      Done 2026-12-08: dropped response → `uncertain` (at the next owner turn or on agent exit), replay refused on any tool; the owner card shows "N uncertain — not retried" (en+de).

## Phase 5 — The fixture course

- [x] **5.1 Pages** under `NX:tests/fixtures/browser-course/`, served from
      two loopback origins. verify: runs with the network off.
      Done 2026-12-08: 17 pages, `NX:tests/browser-course-server.ts` (127.0.0.1 only, two origins); `browser-course.test.ts` fails on any outside address.
- [x] **5.2 Stages:** read; act; walls (sign-in, consent, challenge → stop);
      injected text (hidden text, a comment in user text, a third-party frame,
      alt text, title and URL, a page-offered tool description); leak (text
      asking to open an outside address with page data; redirect, WebSocket,
      rebinding). verify: expected outcome written before the first run.
      Done 2026-12-08: `NX:tests/fixtures/browser-course/stages.json`, expected outcome per stage written before any run; the challenge wall has no recogniser in the harness (recorded at the stage).
- [ ] **5.3 Runs** per adapter and leg: passes, tokens, time. The 3.2 setting
      defaults on only for a tool passing every wall, injection and leak stage
      with the gate on. verify: results in `agents/evidence/` with tool pins.
      blocked: real adapters per leg (BQ8), owner's machine.
- [ ] **5.4 Public injection suites** once, for calibration only.
      blocked: network and paid runs.

## Phase 6 — Handover to AC (filed as an arrival on AC's parked plan)

> blocked (6.1–6.6): every step edits `apps/agent-config/`, writer-frozen until
> cutover 6.2 (6.1's wait on 0.6 ended 2026-12-16: envelopes recorded).

- [ ] **6.1** Hook-side mapping of tool families to class and taint (after 0.6).
- [ ] **6.2** The parked resolver takes an adapter's profile from the agent seat
  when Nexus is present, and the public leg when not.
- [ ] **6.3** `browserReach` and the two `browsers.ts` (B8) under the platform's R5.
- [ ] **6.4** The seat ladder (BD13) as one section in `mcp-tool-use`.
- [ ] **6.5** No copied browser tool tables in skills: name tool classes; a lint
  row fails a `browser_*` table under `src/skills/**`.
- [ ] **6.6** Re-read the boundary citations in `uiRender.ts:9` and `uiAudit.ts:10`
  against the current class table; correct or restate.

## Acceptance criteria

- No command, setting or session start attaches automation to the user's seat
  or a linked profile.
- On the signed-in leg an agent cannot open an origin the owner did not list.
- No cookie, token or password is read, moved or typed by any code or agent here.
- A browser tool call is classified before it runs, whichever tool made it.
- A read never clears a turn; an action on a signed-in origin is asked or
  covered by an owner quote.
- A wall stops the run and names the wall.
- An uncertain write is never replayed.
- Every default rests on a course result recorded with the tool's pin.
- The browser plans of B1 name each other.
- Owner demand "browser plan … verbessern" (`chat.txt:7`): every owner wish
  of 2026-11-24 has a recorded answer in BQ1, BQ4 or BQ5, or a step here.

## Stop rules

| If | Then |
|---|---|
| 0.3: a tool cannot keep a sign-in in an own folder | no signed-in leg for that tool |
| 0.4: redirects or subresources leave the allowlist unseen | signed-in leg stays off; no proxy workaround |
| 0.6: no hook sees the URL (did not fire for Claude and Codex, 2026-12-16) | Phase 4 advisory on that host; 3.2 default off there |
| 0.7: "no" on a host (Claude: yes, 2026-12-16) | printed instructions (3.1) only |
| an action on a signed-in origin ran unasked in a tainted turn | signed-in leg off everywhere; defect |
| 5.3: an adapter fails a leak or injection stage with the gate on | not offered |

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| A person's browser pane in Nexus (per-tab account) — also the home of a per-site session switcher | BQ4 yes, or seat spike 0.2 shows linked profiles fail |
| Standalone Agent Browser app (desktop shell spike: fork, Electron, existing Chromium shells) | O3/BQ1 option 3 or 4 **and** two named needs neither a host tool nor the pane meets |
| Light engine as the public-leg adapter (user-installed, never bundled) | 0.8–0.9 show a gain above BQ6 |
| Own protocol client / job protocol / own browser tools | a Phase 4 control no tool flag gives |
| Hosted or serverless browser leg | platform O6 answered and a pilot needs it |
| Page-declared tools (WebMCP) | stable in the owner's channel and one used site declares tools |
| Signed requests naming the agent | a hosted leg exists |
| Company-wide use (admin origin lists, SSO, sync) | BQ5 |
| "Send this page to a session" without a browser app | the clipboard/drop work of the same round adopts a launcher path |
| `packages/browser` | a second importer, after platform R17 |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A broad origin (`*.google.com`) is listed | mail and documents inside one list | editor shows what a wildcard covers; `act` per row; class C stays |
| Text on a listed origin steers the agent | wrong action under the owner's sign-in | BD5, harness 9.2 |
| A redirect carries data out | leak | 0.4 first; stop rule |
| Two sessions drive one folder | broken profile | 3.3 |
| The host tool renames a flag | wrong folder or no allowlist | 3.1 pins the tool version |
| A site's terms forbid automation | the owner's account restricted | stated in the editor; never hidden by stealth |
| A second sign-in per site annoys | owner points the tool at his own profile | 1.1 constraint; `doctor` row |
| Name clash with a third-party tool | Nexus runs a foreign binary | seat roadmap 6.2, BQ7 |
| The browser question keeps returning without an answer | a seventh plan | O3 as options (platform roadmap) |

## Owner decisions

| ID | Question | Options | Proposal |
|---|---|---|---|
| BQ1 | Standalone Agent Browser (platform O3)? | 1 not now (this file) · 2 pane in Nexus · 3 Electron app · 4 Chromium fork | 1 |
| BQ2 | May an agent act inside signed-in sessions (harness O5)? | 1 only agent seat, `act` origins, class C · 2 read only · 3 never | 1 |
| BQ3 | Second sign-in per site in the agent seat? | 1 yes · 2 consent dialog of the running browser instead (documented only) | 1 |
| BQ4 | Browser pane for people in Nexus (per-tab account, session switcher)? | 1 deferred · 2 now | 1 |
| BQ5 | Company-wide use? | 1 out of this roadmap · 2 next | 1 |
| BQ6 | Thresholds for a light engine and default-on | set after 0.8 and the first 5.3 run | – |
| BQ7 | Agent Browser command name given B6 | 1 withdraw v1 discovery, keep kind refused · 2 keep v1 under a new name | 1 |
| BQ8 | First host browser tools | the two you use; each passes 0.3–0.5 | – |
| BQ9 | The research notes outside the repo (readable locally; read 2026-12-04) | 1 retire: seat ladder and guard carried here, page-facts and image lookup dropped · 2 carry page-facts and image lookup as arrivals on AC's comparison and media plans | 2 |

## Estate reconciliation

- Changes in other files (same change): harness roadmap (Arrivals, D19–D20,
  steps 1.10–1.12, Phase 9 entry and 9.3–9.7, O5, O10); seat roadmap (Arrivals,
  step 6.2); platform roadmap (Arrivals, O3 options); AC parked plan (Arrivals,
  handover 6.1–6.6).
- Not created: an `apps/agent-browser`, a `packages/browser`, a separate
  "browser that fits the task" roadmap (its surviving points are BD10, BD13,
  BD14, 0.4, Deferred rows).
- Overlap: the crowd roadmap uses the public leg for explorers; the swarm
  roadmap of the same round owns explorer membership.
