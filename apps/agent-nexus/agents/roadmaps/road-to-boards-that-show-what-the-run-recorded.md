---
complexity: structural
status: open
tree_pin: 085ea0bb8
origin: analyze:inbox
relates:
  - slug: road-to-packs-that-carry-only-looks
    relation: hands-to
    note: "Figure and theme packs from a folder (the old 4.3) live there, with installer, lockfile and a way out."
  - slug: road-to-skins-that-change-the-look-not-the-meaning
    relation: informs
    note: "Parked in later/. Its motion rule points at 1.3 here; its CSP finding is stale; its village reuses the sheets of 1.4."
  - slug: road-to-a-swarm-judged-by-its-work
    relation: informs
    note: "4.6 reads the same match exchange (Phase 2) on the Swarms page."
  - slug: road-to-one-harness-under-every-product
    relation: consumes
    note: "The UI never decides a verdict; it shows what the run wrote."
  - slug: road-to-views-that-are-told
    relation: continues
    note: "Archived (b2e28234d). Its engine notices already drive the board; 1.5 closes the gap for run files."
---

# Road to boards that show what the run recorded

> **Source:** `agents/tmp.old/inbox-2026-12-vz/` — two owner transcripts (`chat.txt`,
> `chat2.txt`, seven owner turns between 2026-12-01 and 2026-12-07) and seven plan proposals
> from two assistants in two lines: a broad visual-orchestration / extension-platform line
> (V3, V4, evidence-first observability) and a tree-reading line (scene, plugins, boards).
> The boards proposal declared it supersedes the scene and plugins proposals; this file
> adopts it, corrected, and folds in three points only the observability proposal had.
> Owner, 2026-12-07 (`chat2.txt:586`):
> "Visualisierung ist schön und gut, aber nur wenn sie funktioniert und Sinn macht. Doch wenn
> dadurch etwas schlechter wird, dann sollten wir ggf. auch einen Schritt zurück machen."
> <!-- md-language-check: ignore -->
>
> **Arrivals:** 1 for this subject. The instruction "deep analysis, loop three times, to the
> final roadmap" arrived three times inside the set (`chat.txt:582`, `:1165`,
> `chat2.txt:1199`) and produced seven unadopted proposals — this file is the one adopted
> roadmap, not an eighth proposal (O-F).
>
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `PL:` = repo root.
> Verified at `085ea0bb8`. External projects the assistants studied are not named here.

## Goal

An arena or a council is read from its one board, and the board shows everything the run
wrote down: for a match the attacks, the answers, the revision, the checks and the verdict;
for a council its whole log in order. Motion follows a recorded step only. Nothing is added
that makes the board slower to read, and nothing runs while it is closed.

## The fact the earlier plans got wrong

Both assistants first said arena lines "do not really fight; they are scored pairwise", and
the owner's 2026-12-07 turn ("Gladiator, etc. mag so nicht funktionieren") rests on that.
<!-- md-language-check: ignore -->
It is false. Agent Config runs every match as attack → defence (with revision) → judgement
(`AC:src/scripts/bracket/roles.ts:1-9, 29`), and one real local run has all eight exchange
files for each of its 13 matches; 181 of 181 attack headers parse and the revised text differs
from the original on all 26 sides. Nexus reads none of these files today
(`grep` for the exchange file names in `NX:src` and `NX:gui/src`: 0 hits). The fight is on
disk and unread. O-A puts the owner's earlier decision back to the owner.

## Constraints (acceptance floor)

- **Only active while the view is open** (owner, `chat.txt:216`) — AC-1.
- **2D is the default, nothing special** (owner, `chat.txt:1163`) — the existing DOM/CSS
  board is that default; no canvas, game or 3D engine here.
- **Honest, no wasted time, no junk; only what works and makes sense** (owner,
  `chat2.txt:586`) — AC-3, AC-5, every claim with file:line.
- **If something gets worse, step back** (owner, `chat2.txt:586`) — AC-4: every experiment
  ships a removal test.
- **Plugin and package system planned from the start** (owner, `chat.txt:1163`) — the
  contract is written in `road-to-packs-that-carry-only-looks` Phase 0; the schedule is O-B.
- No model call and no token is spent on drawing.

## Non-goals

- A second "scene" view beside the board, unless O-A picks it.
- Canvas, 3D or game engines; office, factory, mission-control, court or panel scenes.
- Any Nexus copy of an attack, an answer or a seat's text; the exchange on an agent door
  (MCP, remote rpc, or a CLI call an agent session can make without the owner).
- Edits under `AC:` (handover only, writer freeze 6.2).
- A pack installer (separate roadmap).

## What the tree says (verified at 085ea0bb8)

| # | Fact | Evidence |
|---|---|---|
| F1 | Council board is a round table, ≤15 seats + the owner's seat | `NX:gui/src/v3/board/CouncilBoard.tsx:1-40` |
| F2 | Arena board is a tournament with nine keyframes, off under reduced motion | `NX:gui/src/v3/board/board.css:32-193, 228` |
| F3 | A new council feed line scrolls the whole board, the table leaves view | `CouncilBoard.tsx:340` (`scrollIntoView` on the last line) |
| F4 | Any running agent whose label names a match is drawn as its judge | `NX:src/bracket.ts:254-276` |
| F5 | Council feed keeps 40 lines, arena log 80; earlier lines unreachable | `NX:src/council-runs.ts:307`, `NX:src/bracket.ts:25` |
| F6 | Each sprite sheet decodes to 11,501,568 B (4× the drawn size); the 192×208 frame is the published external pet-pack contract | `NX:gui/public/pets/*/spritesheet.webp`, `NX:scripts/pets/petgen.py:15`, `NX:gui/public/pets/README.md:38` |
| F7 | Motion is decided twice: a pet setting, and the system setting for the board | `NX:gui/src/settings-store.ts:740-755`, `NX:gui/src/pet-main.ts:85-88`, `board.css:228` |
| F8 | The board watches the `sessions` topic, which the engine publishes only on a hook event — a run-file change may reach a watched board only through the 60 s slow poll (code reading; runtime unverified, 1.5 measures it) | subscription `NX:gui/src/v3/board/BoardPage.tsx:119`; publisher `NX:src/engine/server.ts:55-64`; fallback `NX:gui/src/v3/adapter/engine-notices.ts:16-17` |
| F9 | Mount `tick()` runs beside `pollTopic`; reads may overlap | `NX:gui/src/v3/board/BoardPage.tsx:116-119` |
| F10 | The window CSP forbids frames and workers; scripts from self only | `NX:gui/src-tauri/tauri.conf.json:29-55` |
| F11 | Council `live.jsonl` is ordered and append-only (contract v1 beta until 2027-02-22) | `AC:docs/contracts/council-live-table.md:1-27`, `NX:src/council-runs.ts:326-417` |
| F12 | The council board has say / pause / stop controls | `CouncilBoard.tsx:333-360` |
| F13 | Boards are already in en and de | `NX:gui/src/v3/board/board-i18n.test.tsx` |
| F14 | Operations surfaces already exist (Needs you, Sessions, Live, Limits, Runs) | `NX:gui/src/v3/{needs,sessions,live,limits,runs}.tsx` |

## How it works

```mermaid
flowchart LR
  AC[Agent Config run<br/>bracket match files · council live.jsonl] -->|read confined, bounded| R[Nexus readers<br/>bracket.ts · council-runs.ts]
  R --> J[workflows --json<br/>counts, times, presence]
  R --> F[one exchange file<br/>on the owner's click]
  J --> B[Board<br/>step strip · flyout · effects]
  F --> B
  N[engine notices<br/>sessions + run folders] --> B
  B -. never .-> X[MCP · remote rpc · stored copy]
```

## Phase 0 — Probe

- [x] **0.1 Exchange probe** on three of the owner's runs: per match, which of the eight files
      exist, header parse counts, revised ≠ original, file-time order, `seat.json` and
      `verdict.json` present. One run already passes (13/13 matches). verify:
      `NX:agents/evidence/arena-exchange-probe-<date>.md`, counts only, no content.
      done: 2026-12-10, nine of the owner's runs read read-only (counts only): 8 of 9 carry all eight
      files for every match (77 matches), 1,042 / 1,042 attack headers parse, 942 answers, revised ≠
      original on 158 / 158 sides, file-time order holds where a verdict exists; the ninth run
      predates the exchange. Stop rule does not fire. Evidence (git-ignored):
      `NX:agents/evidence/arena-exchange-probe-2026-12-10.md` and its script beside it.
- [ ] **0.2 Before-shots and cost** from `NX:gui/embed.html` (`arena`, `arena-match`,
      `arena-line`, `council`, `council-live`) at 1440×900 and 1280×800, light and dark; plus
      board open / closed memory and read count on the owner's machine. verify: shots and a
      numbers table under `NX:agents/evidence/`; answers "how much does it use" with numbers.
      done (fixture window): before-shots from origin/main and after-shots of the five views plus
      `arena-exchange` at both sizes, light and dark, with heap / DOM nodes / timers per view
      (`NX:agents/evidence/boards-{before,after}-2026-12-10/`, git-ignored): heap 20.8–23.1 MB
      before, 21.0–24.1 MB after, 0 timers started in 10 s in both, the same line cards per screen.
      blocked: the open / closed numbers on the owner's own running app need the owner's machine
      state; a lane may not drive the owner's app.

## Phase 1 — Repairs that need no decision

- [x] **1.1 The table keeps its place** (F3): scroll the feed box only. verify: render test on
      measured boxes at both sizes, seen red first.
      done: the feed box scrolls itself (`scrollTop`), never `scrollIntoView`; it follows the last
      line, also once the 40-line window shifts. `gui/src/v3/board/council-feed-scroll.test.tsx`.
- [x] **1.2 A match says who works on it** (F4): judging only for a `judge` label; `attack-*`
      and `defend-*` mark attacked / defended; anything else "an agent works on this match".
      verify: fixtures `attack-a:R1M3`, `defend-b:R1M3`, `judge:R1M3`, `R1M3`.
      done: `matchRole` takes exactly judge / attack-a|b / defend-a|b before the match id
      (`judgement-notes:R1M3` is "other"); `attack-a` reads "attacking side B" (its target).
      `tests/workflows.test.ts`, `gui/src/v3/board/match-work.test.tsx`.
- [x] **1.3 One motion setting** (F7): `auto | on | off` in `NX:gui/src/settings-store.ts`, read
      by pet and board; migrate `agent-switch-pet-motion`; shown in v3 settings and the pet
      settings screen. verify: `off` → first frames only on board and pet; old value survives.
      done: key `agent-nexus-motion` (default `auto` = before), migrated once from the pet key;
      boards carry `data-motion`, the header dot too. `gui/src/motion-setting.test.ts`,
      `gui/src/v3/board/board-motion.test.tsx`.
- [x] **1.4 Sheets at drawn size, contract kept** (F6): keep the 192×208 export for the
      published pack; the app reads a 1× copy drawn with `image-rendering: pixelated` that
      `petgen.py` writes beside it. verify: decoded ≤ 0.75 MB per in-app sheet; pack export
      bytes unchanged; nine reactions look the same at the pet's three sizes.
      done: `spritesheet-1x.webp` (384×468, 0.69 MB decoded) beside each of the 8 exports, written
      by `NX:scripts/pets/sheet-1x.mjs` and `petgen.py`; missing copy → the export. Pixel diff 0 for
      nine reactions × three sizes (nearest sampling in Node, not a browser render).
      `PL:tests/pet-sheets.test.mjs`, `gui/src/pet/sheet.test.ts`.
- [x] **1.5 Run files reach an open board** (F8, F9): measure whether a seat or match change
      reaches a watched board within 5 s; if not, publish a notice for the run folders the board
      reads through the existing hub (no second bus); one read in flight at a time. verify:
      fixture run writes a line → visible ≤ 5 s; test shows no overlapping reads.
      done: measured 0 notices in 5 s before; a `runs` watch topic (asked for by name only, engine
      `watch` capability 2) watches the session cwds' `bracket` / `council` folders while a board
      wants it, 0–12 ms after the write; one read in flight; a hidden board reads once on show.
      `tests/engine-runs-watch.test.ts`, `gui/src/v3/adapter/engine-notices.test.ts`,
      `gui/src/v3/board/board-runs.test.tsx`, `gui/src/v3/adapter/board-page-reads.test.tsx`.

## Phase 2 — The match shows its exchange (shape gated by 0.1)

- [x] **2.1 `workflows --json` per match**: files present, attacks by severity, answers by kind
      (CRLF-tolerant), revision differs, file times named as file times. Reads confined and
      bounded like `readLineOutput` (`NX:src/bracket.ts:376`). verify: full match, unattacked
      side, unparsable file (shown as text, no count), path escape not read.
      done: `exchange` per match, counts only, confined to the match's own folder.
      `tests/bracket-exchange.test.ts`.
- [x] **2.2 One exchange file on the owner's click.** While the match is open, the text is read
      by a main-window-only app command (Tauri, confined to the run folder, path pattern of
      `--line`, `NX:src/commands/workflows.ts:235`) — never by a CLI flag, because any agent
      session on the machine can run the CLI. The CLI gets `workflows --exchange` only for a match
      with a verdict, and refuses with "match still open" before that. verify: nothing stored
      after the call; the CLI refuses on an open-match fixture; not reachable from MCP or remote
      rpc; the app command is not granted to the tray, pet or any second window.
      done: Tauri `read_exchange_file` (main window only, re-checked after open, error codes);
      `workflows --exchange` refuses "match still open". No allowlist entry: the window uses the app
      command, so the CLI entry would be unused (lane decision). `gui/src-tauri/src/exchange_file.rs`
      tests, `gui/src/capabilities.test.ts`, `tests/bracket-exchange.test.ts`.
- [x] **2.3 Step strip** on the match tile: Attack → Defence → Verdict with
      "3 attacks · 1 FATAL" and "2 conceded · 1 rebutted".
- [x] **2.4 Exchange in the match flyout**, above the scores: per side the attacks (severity,
      title) with the answer per attack; per side the judge's FATAL ruling (`none | upheld |
      rebutted` — the verdict records one per side, not per attack, and "upheld" may rest on a
      failing check, `AC:src/scripts/bracket/roles.ts:50, 119`), so it is shown at the side,
      never beside one attack; the checks; and original vs revised in the window's diff renderer.
- [x] **2.5 Line flyout** shows the text before and after each match.
- [x] **2.6 Effects follow files**: an attack file with ≥1 attack → hit on that side; FATAL
      rebutted → struck; upheld → knockout (existing mechanism, `arena-model.ts:149-150`).
      verify (2.3–2.6): new fixture match; `NX:gui/scripts/screenshots/v3-render.mjs` on `arena`
      and `arena-match`; axe; 10 and 50 lines, light and dark; line cards per screen not below
      the 0.2 baseline.
      done (2.3–2.6): behind the setting `agent-nexus-arena-exchange` (`off` default |
      `after-verdict` | `live`, O-E). `gui/src/v3/board/exchange-{model,board}.test.*` (counts at 1
      and 3 in en and de, axe, 10 / 50 lines with identical cards); embed view `arena-exchange`
      shot in `NX:agents/evidence/boards-after-2026-12-10/exchange/`.
- [ ] **2.7 Handover to Agent Config** (no edit here): a `bracket-match-files` contract (eight
      names, two header forms) modelled on `council-live-table.md`. blocked: writer freeze 6.2.

## Phase 3 — Playback where a log exists

- [x] **3.1 Council history at the existing table**: fold the first *n* lines of `live.jsonl`
      through `parseLive`; list first, step / play 1× / 5× / 20× only if the list is used; the
      whole feed reachable (closes F5 for councils). History shows no say / pause / stop control
      (F12) and offers nothing to MCP; a seat's final answer appears only at its recorded line;
      blind labels stay blind. verify: fold-all equals today's table; a prefix never shows a later
      state or a later-revealed identity; a pruned log says so.
      done: the fold moved into the pure `NX:src/council-live-fold.ts` (CLI and window share it;
      `parseLive` unchanged); `workflows --council RUN --history --json` (main window only, no MCP or
      rpc) reads the bounded log once when History opens. The whole feed is a list; a line or prev / next
      folds the first n events. No say / pause / stop in history; response-file answers only at the seat's
      final recorded line, decision / cost / blind labels only from `run.finished`; a cut log offers
      History and says so (`livePruned`). Feed lines carry `code` + params, so the window shows them in
      en and de. Play 1× / 5× / 20× not built: the step makes it wait for the list being used.
      `tests/council-history.test.ts`, `gui/src/v3/board/council-history.test.tsx`.
- [x] **3.2 One finished match stepped** in file-time order.
      done: a finished match's flyout steps through its recorded files by file time (attacks, defences,
      revisions, verdict; ties in that order), labelled as file times; each part shows only once its file
      is reached, the scores / winner / ruling only at `verdict.json`; "Show all" is today's panel; focus
      kept on keyboard use. `gui/src/v3/board/exchange-model.test.ts`, `exchange-steps.test.tsx`.

## Phase 4 — Experiments, each with its removal test (only after Phase 2)

- [x] **4.1 Figures on cards**: the avatar in the reaction the card's state already has, off by
      default. Removal test: 15 seats / 50 lines render check, no taller cards, same cards per
      screen, decoded images with the board open < 8 MB, zero decoded images and zero timers with
      the board closed or hidden. One miss, or the owner switching it off after a week, removes
      the code.
      done: setting `agent-nexus-board-figures` (`off` default | `on`, Appearance, en + de); the chosen
      pet's 1× sheet (one URL, 0.69 MB decoded) in council seat cards and arena line cards, state →
      reaction tables in `NX:gui/src/v3/board/figures.ts`, CSS `steps()` only, first frame with motion
      off; hidden → no figure and only the visibility listener. Removal test
      `gui/src/v3/board/figures-removal.test.tsx` (15 seats / 50 lines, same cards, no timers).
      jsdom has no layout: "no taller card" is asserted as identical card markup without the figure
      plus a figure box no higher than the row; a real-browser height check is still open.
- [ ] **4.2 Gladiator costume** (figure set + theme), only if 4.1 stays and O-A says so;
      attack / defence sprite rows must not break the 192×208 pack layout.
      blocked: 4.1 has to stay first — the owner uses it for a week (the step's own rule); the
      council's O-A answer puts the costume "later, if at all".

## Acceptance criteria

- **AC-1 (open only):** with the board closed or the window hidden — no added timer, read,
  decoded sheet or subscription; asserted on the fixture window.
- **AC-2:** 0 model calls and 0 tokens caused by anything drawn; asserted by a counter.
- **AC-3 (makes sense):** every effect names the file or field whose change caused it; nothing
  is drawn from timing, arrival order or silence.
- **AC-4 (step back):** every experiment ships its removal test; a failed test removes the code,
  never the test.
- **AC-5 (no junk):** after every phase the product is complete; no phase depends on a later one.
- **AC-6:** exchange text never reaches a stored file, MCP, remote rpc or an agent's context
  while the run is open.
- **AC-7:** line cards per screen at 50 lines ≥ the 0.2 baseline; axe passes; reduced motion =
  first frames.
- **AC-8:** every new string in en and de; counts (attacks, conceded, rebutted) through `tp()`
  with `_one` / `_other` keys and the same placeholders, tested at 1 and 3; `gui/src/i18n/lint.test.ts` passes.
- **AC-9:** the published pet-pack export stays byte-identical.
- **AC-10:** match files read with CRLF and `realpathSync.native` confinement; Windows CI green.

## Stop rules

- 0.1 finds the exchange files missing or unparsable on two of three runs → Phase 2 shows file
  presence and text only, no counts and no effects.
- A Phase 4 removal test fails → that experiment's code is removed the same day.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Time axis for workflow runs | the owner names a question the lanes cannot answer (O-D) |
| Node-link graph | the session tree fails a named task |
| Whole-arena playback | Agent Config writes times into the engine log |
| Run-to-run comparison | the owner asks for it |
| Export as GIF / video / presentation mode | the owner asks for it |
| A switchable "scene" view | O-A answered 2 |

## Risk register

| Risk | Sign | Answer |
|---|---|---|
| Agent-written exchange files drift in format | parse counts fall | parse-or-show-text; 2.7 contract |
| The owner reads attacks mid-run and steers it | — | O-E; owner-only door; no agent door (AC-6) |
| Playback leaks a blind seat identity | a label resolves early | prefix-only reveal; blind fixtures (3.1) |
| A watched board is stale | live run lags by up to 60 s | 1.5 |
| 1× sheets break external pet packs | pack users report broken figures | keep the export (1.4) |
| The council contract changes before 2027-02-22 | `parseLive` refuses | version check, "unsupported version" text |
| Scope creeps back to a scene platform | new scene proposals | non-goals; O-A answered once |

## Surfaces

| Surface | Change |
|---|---|
| Window | board repairs, step strip, exchange flyout, council history, motion setting — `NX:gui/src/v3/board/`, v3 settings, `NX:gui/src/ipc.ts` |
| Tray | needs nothing: the tray draws no board and no pet motion |
| Pet | one motion setting; in-app 1× sheet — `NX:gui/src/pet-main.ts`, `NX:gui/src/pet/model.ts`, `NX:scripts/pets/petgen.py`; `pet.rs` unchanged |
| What the app may run | a main-window-only app command for "one exchange file" (2.2); an allowlist entry for `workflows --exchange` (finished matches only) + cases |
| CLI text / `--json` | `workflows` gains per-match steps and `--exchange` (refuses on an open match); help + snapshots |
| remote rpc / MCP | none, and must stay none (AC-6) |
| Languages | en + de for the strip, flyout, severities, conceded / rebutted, history, motion |
| Platforms | CRLF in agent-written files; confinement; Windows CI |
| Providers | a profile without Agent Config commands shows only the files that exist |
| Switch bridge | needs nothing: Agent Switch has no board |
| Stores | motion is a localStorage key (pet key migrated); no new file store |
| Docs | desktop-app guide (boards), CLI reference (`workflows`) |

**Way out:** motion setting → delete the key returns `auto`; in-app 1× sheet → delete it and the
app falls back to the export; exchange view and history store nothing; the allowlist entry goes
with the feature; figures → setting off, a failed removal test deletes the code.

## Decisions

| Id | Decision | By |
|---|---|---|
| D1 | The board is the view; no second scene view by default | agent (both assistants), confirmed by O-A |
| D2 | Read the exchange on demand, store nothing | agent |
| D3 | Keep the 192×208 export, add an in-app 1× copy | agent (corrects the boards proposal's 1.4) |
| D4 | Packs move to their own roadmap with a way out | agent (corrects the boards proposal's 4.3) |

## Decisions open for the owner

Council, 2026-12-10 (anthropic + openai seats, analysis mode; prompt and answer git-ignored in
`NX:agents/runtime/council/`): O-A 1, O-B 1, O-C split (1 vs 2, decide when zip is scheduled),
O-D 1, O-E 1 behind a setting, O-F 1 after reconciling. Defaults set from it: the exchange
setting ships `off` (owner rule "default off"); `live` reads only in the main window.

**O-A — The arena after the correction.** The match really is attack → defence → verdict, and
your 2026-12-07 "Gladiator mag so nicht funktionieren" rested on the opposite claim.
<!-- md-language-check: ignore -->
1. The existing board shows the exchange (Phase 2); gladiator only as a costume later (4.2).
2. Additionally a switchable "scene" of the same run.
3. No fight imagery at all; the exchange as text only.
Recommendation: 1 — the fight becomes visible from real files without a second view to keep up.

**O-B — Plugin system "from the start" vs "step back".** Asked on 2026-12-01, then
2026-12-07 asked not to waste time.
1. Write the pack contract now; installer, list and code plugins on triggers
   (`road-to-packs-that-carry-only-looks`).
2. Schedule packs (folder + CLI installer) right after Phase 2 here.
3. The full plugin roadmap now.
Recommendation: 1 — "from the start" is honoured by the contract, at the price of a document.
2026-12-10, AI council (two seats, subscription-authed; prompt neutral, options verbatim; record
`PL:agents/runtime/council/responses/packs-o-b-sub.md`, local): both seats → **1**, a scheduling
call; the contract is written (`NX:docs/contracts/packs.md`), Phase 1 waits on the triggers listed
in `road-to-packs-that-carry-only-looks`. Option 3 and the looks-only scope stay the owner's.

**O-C — Zip reader** (asked when zip is scheduled): 1. own minimal reader (CLI has no runtime
dependencies). 2. a reviewed library as the first runtime dependency. Recommendation: 1.
**Arena 2026-12-12 on O-C** (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **1, own minimal reader, 16 of 16.** Reason: keeps the CLI's
no-runtime-dependency rule (`NX:NON-GOALS.md:88-89`). Dissent: none. Revisit if the own reader needs
more than a stored/deflate subset (e.g. zip64 or encryption) to read real packs.

**O-D — Time axis for workflow runs:** 1. on trigger. 2. now. Recommendation: 1.

**O-E — May you read attacks while a match runs?** 1. yes, owner only. 2. only after the
verdict. Recommendation: 1.

**O-F — Withdraw the six earlier proposals** once this file is adopted? 1. yes. 2. keep them as
reference. Recommendation: 1 — their surviving points are in 1.5 and 3.1 here.

## Estate reconciliation

- `NX:…/road-to-packs-that-carry-only-looks.md` (new, same round): the old 4.3 and the owner's
  plugin demands.
- `NX:…/later/road-to-skins-that-change-the-look-not-the-meaning.md` (local, parked): CSP note
  stale (F10); motion → 1.3; loader → packs contract; arrival line.
- `NX:…/road-to-a-swarm-judged-by-its-work.md`: 4.6 points at Phase 2 here.
- `NX:…/road-to-the-workbench-second-pass.md`: owns the "operations center" demand (5.1 done);
  no change.
- `PL:…/road-to-one-harness-under-every-product.md`: the UI never decides a verdict; no change.
