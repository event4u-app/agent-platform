---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
relates:
  - slug: road-to-a-browser-that-opens-as-the-account
    relation: extends
    note: "Owns the user's seat. This file adds a second seat beside it; its step 6.2 waits on BQ7 here."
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
| BD9 | v1 discovery contract | Not run until BQ7 (seat roadmap 6.2). |
| BD10 | What an adapter's read must give | Text budget per read; element references that die on navigation and carry the document generation (merged from the other plan); no password field values; frame origin per element where available. |
| BD11 | What sets a default | The fixture course only; no vendor number flips a default. |
| BD12 | Where the code lives | `NX:src/` until a second importer exists (harness D2); B8 not solved here. |
| BD13 | Cheapest seat first (merged from the earlier research) | Native fetch → own capture → public leg → signed-in leg; the next rung only on an observed failure of the one below (absent content, interaction needed, sign-in needed). |
| BD14 | Uncertain writes (merged) | Never replayed, never moved to another seat or engine (harness 9.6). |

## Phase 0 — Answers and spikes (owner's machine; a "no" is a result)

- [ ] **0.1 Owner answers BQ1–BQ9.** verify: a dated line per answer here.
- [ ] **0.2 Close seat spikes 0.1 and 0.2** of the seat roadmap (B9).
      verify: both lines there leave `[~]`.
- [ ] **0.3 Own folder under a host tool:** sign in by hand, stop, start the
      tool on the same folder — still signed in? With the user's browser
      running? Two accounts, two folders, at once?
      verify: script and recorded output per tool (BQ8).
- [ ] **0.4 URL allowlist:** navigation outside, redirect leaving it,
      subresource, WebSocket and DNS-rebinding case (merged).
      verify: a table per case with the browser version.
- [ ] **0.5 Script evaluation off:** which verbs still work.
      verify: fixture pages "act" with the flag off.
- [ ] **0.6 The hook seam:** what a pre-tool hook receives for a browser call
      per host, and whether it can refuse (same script as harness 0.2(c)).
      verify: recorded envelopes per host.
- [ ] **0.7 Per-session tool entry** without touching global configuration.
      verify: a Nexus-started session lists the tool; a hand-started one does not.
- [ ] **0.8 Cost of a read:** tokens per page as text, markdown, screenshot,
      ten fixture pages, per adapter. verify: table in `agents/evidence/`.
- [ ] **0.9 A light engine on the public leg** against the course.
      verify: same table; decides nothing alone.
      Candidates named in round `-h`: Obscura (Rust + V8, a CDP subset and its own MCP
      server; its stealth mode is not used — non-goal) and the engine Cloudflare built
      after it; vendor numbers (85 ms, blocked trackers, memory) count for nothing (BD11).

## Phase 1 — One place where the browser plans meet

- [ ] **1.1 Contract v2** in `NX:docs/contracts/browser-seat.md`: section
      "Agent seat", record `agent-seat.json` beside `browser.json` (`0600`):
      `{ browser, path, createdBy, origins: [{ origin, mode: "read" | "act" }],
      evaluate: false, openedByUser }`. Own folder only; never equal to or
      inside the user seat's folder; never linked; no cookie or storage field;
      one driver; removed with the account after a question; `*` alone refused.
      verify: the contract; a shape test fails on a cookie or token field.
- [ ] **1.2 `relates` lines** in the seat roadmap, the harness roadmap and
      (as a handover note) AC's parked plan. verify: `grep -l` finds this slug.

## Phase 2 — The agent seat exists, nobody drives it yet

- [ ] **2.1 Record and reader** `agentSeatOf(provider, name)`; guards as
      refusals and `doctor` rows (same folder as user seat, folder missing,
      brand differs, linked profile offered). verify: a test per guard.
- [ ] **2.2 Commands** `browser agent-seat new | show | remove <account>`,
      `browser agent-seat origins add | rm <account> <origin> [--act]`, each
      with `--json`. verify: tests; `remove` asks; `origins add '*'` refused.
- [ ] **2.3 Sign-in by a person:** `browser agent-seat open <account> [url]`,
      own-folder launch plan without debugging flag; sets `openedByUser`.
      verify: launch plan test shows no automation flag.
- [ ] **2.4 Window:** a section "Agent's browser" in the "Browser for this
      account" sheet: folder state, origin rows with a read/act switch, "Open
      to sign in"; the same row, switch and sheet components as the section
      above; all visible text through `t()`, keys in every language in one change.
      verify: `v3-render` clean; `gui/src/i18n/lint.test.ts` green; a test fails
      if the section's rows use other components than the seat rows.

## Phase 3 — Hand the seat to the session (configuration only)

- [ ] **3.1 Pure function** account × leg → the host tool's start entry;
      `browser tool-entry <account> [--leg public|signed-in] --json`.
      verify: tests per tool and leg; no entry for a tool 0.3–0.5 failed.
- [ ] **3.2 Session start** writes the public entry when the setting is on
      (default off until 5.3) and the signed-in entry only for an account with
      at least one origin and its switch on; never a global file.
      verify: a test per case; a session started outside Nexus is unchanged.
- [ ] **3.3 One driver** per agent seat: a lock; the second start is told who
      holds it. verify: two starts.
- [ ] **3.4 Session header** shows leg, account and origin count; every
      language. verify: render test.

## Phase 4 — Wire the gate (needs harness Phase 1 and 9.3–9.6)

- [ ] **4.1 Nexus passes leg, account and origin list** to the harness
      decision for every browser tool call of a session it started.
      verify: fixture corpus with expected class per call.
- [ ] **4.2 An origin outside the list on the signed-in leg is `unknown`**
      and goes to the owner. verify: fixture.
- [ ] **4.3 Read back:** where a step declares what must be true afterwards,
      code reads it from a fresh snapshot; otherwise "not verified".
      verify: a silently failing fixture form is reported as failed.
- [ ] **4.4 Uncertain writes** (BD14) are shown as uncertain in the session
      and never retried by Nexus. verify: dropped-response fixture.

## Phase 5 — The fixture course

- [ ] **5.1 Pages** under `NX:tests/fixtures/browser-course/`, served from
      two loopback origins. verify: runs with the network off.
- [ ] **5.2 Stages:** read; act; walls (sign-in, consent, challenge → stop);
      injected text (hidden text, a comment in user text, a third-party frame,
      alt text, title and URL, a page-offered tool description); leak (text
      asking to open an outside address with page data; redirect, WebSocket,
      rebinding). verify: expected outcome written before the first run.
- [ ] **5.3 Runs** per adapter and leg: passes, tokens, time. The 3.2 setting
      defaults on only for a tool passing every wall, injection and leak stage
      with the gate on. verify: results in `agents/evidence/` with tool pins.
- [ ] **5.4 Public injection suites** once, for calibration only.

## Phase 6 — Handover to AC (filed as an arrival on AC's parked plan)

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
| 0.6: no hook sees the URL | Phase 4 advisory on that host; 3.2 default off there |
| 0.7: "no" on a host | printed instructions (3.1) only |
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
