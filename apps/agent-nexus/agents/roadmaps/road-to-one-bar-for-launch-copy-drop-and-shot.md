---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
---

# Roadmap: one bar for launch, copy, drop and shot

> **Source:** `agents/tmp.old/inbox-2026-12-d/m5/` (owner transcript of
> 2026-12-03 with three owner turns, six supplied plans in two revision
> lines). Owner: "Nexus soll mein eigener Clipboard manager werden, so
> einstellbar und einfach zu nutzen wie paste" (`chat.txt:13`); "Vielleicht
> sollte Clipboard und Dropzone bei uns ein neues Product werden"
> (second message, not in `chat.txt`; quoted in the supplied plan
> `road-to-copy-drop-and-shot-in-one-flow.md:20`); "Raycast ist eines meiner
> Lieblingstools … Auch das will ich drin haben" (`chat.txt:1518`).
>
> **Pins:** `event4u-app/agent-platform` `main@3039c6608`. `NX:` prefixes
> `file:line` under `apps/agent-nexus/`, `PL:` the repository root.
> The supplied plans' evidence (pin `956e488c3`) was re-read at this pin.
> Their decisions, prices and outside claims are proposals, not owner
> decisions; the full analysis (Paste, Maccy, Dropzone, CleanShot, Raycast,
> sources read 2026-12-03) stays in the source folder.

## Goal

One shortcut opens one bar from anywhere. It starts apps, finds files, runs
commands, reaches every Nexus session, and holds whatever the owner took from
one place — a copied text, a dragged file, a screenshot — in one list that he
finds again by keyboard in under a second. A taken thing lands where the work
is: in the app in front, in an agent session, or on another of his machines
over his own SSH. He can change it on the way (a fixed transform, marks on a
picture, a model) and sees the result before it lands. Nothing shaped like a
credential is written to disk or leaves the machine, and the app always says
whether it is recording. Nexus hosts it and stays in the middle.

## Non-goals

- No clone of Paste, Dropzone, CleanShot or Raycast; their ease is the bar.
- No account, no cloud sync, no hosted service, no new listener
  (`PL:agents/roadmaps/road-to-one-platform-repo.md:112`, `NX:NON-GOALS.md:84-95`).
- No runtime for Raycast extensions; no extension store.
- No own file index; Spotlight indexing is never switched off.
- No keystroke watching (no text expansion while typing elsewhere).
- No screen reading in the background; no capture an agent starts.
- No screen recording or video editor (O7).
- No model call while typing; no AI credits; models run on the owner's own
  accounts, payer shown (`NX:NON-GOALS.md:18-23`).
- None of this in Agent Switch.

## What the tree says (verified at 3039c6608)

| # | Finding | Evidence |
|---|---|---|
| T1 | Nexus only writes the clipboard; there is no reader, no history. | `git grep 'readText\|clipboard.read'` over `NX:src`, `NX:gui/src`: none |
| T2 | No global-shortcut or clipboard plugin in the shell; Rust MSRV 1.77. | `NX:gui/src-tauri/Cargo.toml:6`, `:15-26` |
| T3 | Shortcuts work only in the window; `⌘K` palette, `⌘N` new session, `⌘1-9` tabs. | `NX:gui/src/v3/keys.ts:10-23` |
| T4 | The event store forbids content; clips need their own store. | `NX:src/store/store.ts:14-16` |
| T5 | Text reaches a hosted session by `tmux send-keys -l` then `Enter`; no bracketed paste, no control-character filter. | `NX:src/host/lease.ts:196`, `:203` |
| T6 | Nexus never dials another machine; `remote rpc` receives three methods. | `NX:src/remote.ts:84-88` |
| T7 | The `⌘K` palette knows three kinds (sessions, branches, commands). | `NX:gui/src/v3/overlays.tsx:36-47` |
| T8 | Apps are found by bundle id through the OS index. | `NX:src/apps.ts:148-150` |
| T9 | An image editor with annotation exists; four imports tie it to Nexus; marks survive only in memory (12 drafts). | `NX:gui/src/v3/image-editor/ImageEditor.tsx:10-13`, `:210-220` |
| T10 | Nexus cannot capture the screen; three image commands. | `NX:gui/src-tauri/src/main.rs:233-235` |
| T11 | Names taken: Shelf and Stash (Changes window). | `NX:src/commands/shelf.ts:1-11` |
| T12 | A secret pattern helper exists; the platform wants one guard before every store write. | `NX:gui/src/redact.ts:9-14`; `PL:agents/roadmaps/archive/road-to-privacy-that-holds-in-every-product.md:27-31` |
| T13 | A stdio MCP server with seven tools; no port. | `NX:src/link/mcp.ts:60-136` |
| T14 | Terminal handles OSC 7771 only. | `NX:gui/src/terminal.ts:25`, `:111` |
| T15 | A further product is an open owner question; packages only for code both products run. | `PL:agents/roadmaps/road-to-one-platform-repo.md:93`, `:111` |
| T16 | Positioning addresses people with several AI coding subscriptions. | `NX:docs/positioning.md:1-12` |
| T17 | `! <command>` lines are found on the terminal screen and in chat with a run menu. | `NX:gui/src/v3/bang-commands.ts`, `NX:gui/src/v3/command-menu.tsx` |

## Decisions

Agent's calls, reversible; owner-reserved questions are Phase 0.

| Id | Question | Answer |
|---|---|---|
| C1 | Where does it run first? | Inside Nexus, off until turned on; one window, one menu-bar icon, one owner of hotkeys and permissions. Code kept free of Nexus imports in its own folders so a later standalone host is a host, not an extraction (seam per O1). |
| C2 | Store | Own state folder, `clips.db` (same SQLite driver as the event store) plus content-addressed blobs; files `0600`, folder `0700`; one writer. Never the event store (T4). Declared `personal` in the privacy registry. |
| C3 | Capture | The Rust shell watches the pasteboard, checks OS markers before reading content, hands clips to the CLI through a spool; the app stays a client of the CLI contract. |
| C4 | Credentials | OS markers, app ignore list, pattern guard (seeded from T12, replaced by the platform guard): a hit stays in memory, masked, never written, sent or offered to a model or agent. Stated limit: a formatless password without marker is not recognised. |
| C5 | Keys | Paste's model: hotkey, arrows, typing searches, Return paste/copy, ⇧Return plain, ⌘1-9 quick, Space preview, ⌘Return "Paste through…", ⌥Return "Send to…", ⌘N new session on this clip, ⌘P star, ⌘T pause. Rebind through the existing table (T3). |
| C6 | Honest state | Icon and window show capture on, paused or blocked; every stretch without capture is a row ("not recording 14:02–15:10"). |
| C7 | Into a session | Chat bridge where open; hosted terminal by tmux buffer and bracketed paste under the input lease, control characters stripped, **never Enter** (T5). Images through the attachments module, by path. |
| C8 | Agents on the same account | A deny rule for the clips folder in hosted sessions' `--settings`; a fence, not a wall; the docs say so. |
| C9 | Other machine | `agent-nexus clip send <host>` over the owner's `ssh`; receiver `ssh <host> agent-nexus clip receive` into an inbox; off until `remote clips on`. History is not replicated: a "Devices" view asks a paired host live; only collections merge. |
| C10 | Transforms | Built in, instant, no model: plain, trim, join/split, case, JSON, URL cleanup, shell-quote, path ↔ `@path`. |
| C11 | Model actions | Named prompts, one-shot on an owner account without tools, clip passed as data; preview shows before/after, account and model; nothing pasted before Return. |
| C12 | Words | Clips, Collections, Starred, Drop, Targets, Shot, Devices. Not Board, Shelf, Stash, Library, Vault. |
| C13 | Drop | A floating non-activating holder; drag in and out; survives restart; one list of targets (app, session, host, folder, collection, transform, model action) feeds its tiles and ⌥Return. |
| C14 | Shot | Step A without new permission: OS screenshots through a watched folder, overlay after capture, the existing editor (T9) with marks stored beside the clip, pin, on-device OCR feeding C4. Own capture engine only per O7. |
| C15 | The bar | The clip window is the bar. `⌘K` in the Nexus window and the global hotkey open one list from one provider registry with one ranking (exact alias, alias prefix, fuzzy title, keywords, learned frequency). Built-in rows: apps (T8), system commands (destructive ones confirm), calculator and units offline, quicklinks, files by name through the OS index, emoji, Nexus sessions/accounts/branches. Model row only on Tab or ⌘N. |
| C16 | ⌘Space | A button opens the system keyboard-shortcut settings, notices by round trip when ⌘Space is free and takes it; a second button gives it back and says what to re-enable. Indexing untouched; no silent write to the system's shortcut file unless spike 0.14 finds a supported way. When the button is offered: O3. |
| C17 | Raycast as neighbour | Script commands calling the CLI put Clips and sessions into Raycast from Phase 3; quicklinks/aliases imported from the owner's export where readable, each listed before adding. No extension runs. |
| C18 | Which supplied line wins | The Claude line (single product, verified tree) where the two differ; the ChatGPT line's encrypted store, E2EE sync, companions, plugin SDK and team boards are declined or deferred (§ Deferred). |

## Phase 0 — Owner decisions and spikes

Owner decisions; nothing in the phase each gates starts before its answer.

- [x] **O1 Product cut and home.** Options: (a) one product inside Nexus,
      no `packages/` until a second host exists (fits platform R5);
      (b) one product inside Nexus, code in `packages/` from the first commit
      and a standalone installer on a trigger (supplied plan's D1/D29; needs
      R5 amended); (c) a new product now in `apps/<name>/` (answers platform
      O5); (d) separate products for clipboard/drop and for capture (supplied
      CW). Agent's recommendation: (a), moving to (b) when a user without
      Nexus is named. Gates the seam step 1.1 and Phase 11.
      **Council 2026-12-07, 2 of 2 (subscription seats, `clips-o1-o10-b`):
      (a).** R5 already describes this path (Switch is excluded, so
      `packages/` would have one consumer); (b) amends a platform decision for
      a host that does not exist; (c) pays for an installer before anyone used
      the area; (d) splits the one bar. Strongest counter: a Paste-like history
      must run with the window closed. Revisit if: Nexus cannot keep the
      history running without its main window → (c); a second host gets a
      dated decision or the Switch non-goal is dropped → (b). Platform O5 stays
      open, not answered. Seam enforced by `tests/clips-seam.test.ts`.
- [~] **O2 Name.** "Agent Shelf" and "Stash" collide (T11); "Agent Clip"
      reads as video. Working title in code only; trademark check before
      anything user-visible.
- [x] **O3 When the ⌘Space button appears — settled by the owner's own words.**
      Owner: "auf jeden Fall über einen Shortcut wie CMD + Space". The button
      is in Settings from the first bar release; the local fall-back counter
      (openings that end in Raycast/Spotlight) is shown as information only and
      gates nothing. The supplied plan's two-week gate (D37/O21) is not taken:
      it would defer an owner demand on a measurement the owner did not ask for.
      <!-- md-language-check: ignore -->
- [x] **O4 Paste into the app in front** (Accessibility permission) or copy
      only; and a credential-shaped copy held 2 minutes masked or dropped.
      decided: arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **paste into the app in front, behind a setting that ships off, 15 of 16**;
      **a credential-shaped copy is dropped (never stored), 16 of 16.** Reason: paste is the bar's
      everyday use and Accessibility is asked only on opt-in; dropping keeps secrets out of the history
      entirely. Dissent (1): copy only, no new permission. Revisit if paste misfires into the wrong app,
      or if people lose copies the detector wrongly marked as credentials.
- [~] **O5 Beyond own machines over SSH:** Apple Shortcut over SSH only, or
      a relay (waits for platform listener O6 and paid M1) or a phone app.
- [x] **O6 Draft into a session on another machine** over SSH (no Enter,
      lease respected), or inbox only.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **split, 9 to 7** (draft behind an off setting / inbox only) — stays the owner's.
      decided default (council, 2026-12-15), owner can overturn: **draft behind a setting, default off, built on top of the inbox** (subscription seats, 2 of 2 present, neutral prompt with the question and the earlier 9-to-7 split verbatim; local record `PL:agents/runtime/council/responses/q1215-splits.md` S1, prompt `PL:agents/runtime/council/q1215-splits-prompt.md`). Both seats choose this; with the setting off, delivery is inbox only. One seat (Codex) adds that the remote guarantees below must be shown to hold before the draft path is built. Conditions named by the seats: every clip is written to the remote inbox first, and the draft is an extra delivery, so a failed or misplaced draft never loses a clip. The lease is checked on the remote machine at the moment of typing. The draft goes only into an empty input prompt; when anything is uncertain, it is inbox only. The text is inserted so that newlines cannot submit it (for example a bracketed paste). The target machine and session are shown before sending, and the session shows a marker with the draft's source and time. Revisit if no-submit or the empty-input check cannot be guaranteed remotely, or if a draft ever submits itself or lands in a leased session.
- [~] **O7 Own capture engine and recording.** Own engine with Screen
      Recording permission after spike 0.9, or OS capture only; recording
      (video/GIF): no, or its own roadmap.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): capture — **OS capture only, 11 of 16** (own engine after 0.9: 5); reason: no Screen
      Recording permission and no engine to maintain; dissent: decide after the spike measures the engine;
      revisit if OS capture cannot serve a needed case (e.g. a region on a second display). Recording —
      **split, 9 to 7** (own roadmap / no) — stays the owner's.
- [x] **O8 Agents reading clips:** never (`clip_add` only), or collections
      marked "agents may read".
      decided: arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **never (`clip_add` only), 12 of 16.** Reason: clipboard history is where
      secrets land; write-only keeps them off MCP. Dissent (4): opt-in collections marked readable.
      Revisit if the owner asks for agent-readable collections (that widens a floor: the owner's call).
- [x] **O9 Own code:** script commands from one named folder as rows (off by
      default) — yes or no; shell transforms on clips — yes or no.
      decided: arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim; ≥ 60 % decides, a split stays the owner's; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **script commands — yes, off by default, 15 of 16; shell transforms — no,
      13 of 16.** Reason: the person's own scripts from one folder are opt-in extensibility; piping
      arbitrary clip text through a shell invites injection, and script commands already cover custom
      actions. Dissent: one seat no scripts; three seats allow transforms under the same trust model.
      Revisit if a script command is wanted that needs the clip as input (then transforms reopen).
- [x] **O10 Positioning:** one paragraph in `NX:docs/positioning.md` and a
      line in `NX:NON-GOALS.md` for a clipboard/bar area (T16).
      **Council 2026-12-07, 2 of 2: (i), add both now, marked in progress.**
      Not (ii): the non-goal does its work while the area is built; not (iii):
      an off-by-default area is no headline. The non-goal defers the
      standalone question instead of closing it. done: § Optional area in
      `docs/positioning.md`, § No clipboard service in `NON-GOALS.md`.
- [~] **O11 The weekly Raycast list:** which commands and extensions the
      owner uses each week; this list is the bar the launcher must clear.

Spikes, each ending in a note under `NX:agents/evidence/` with a stop rule:

blocked (0.1, 0.2, 0.6, 0.9, 0.10, 0.13, 0.15, and 0.14's button): each is
measured on the owner's macOS with his apps, keys, permissions or Raycast
export, or needs a person at the screen; 0.7 needs a real hosted agent session
to show the deny rule holds. 0.11 and 0.16 were measured without a person
(synthetic images; counts and times only).

- [ ] **0.1 Non-activating panel** over a full-screen app keeps the front
      app's caret. stop: not reachable → focused window, direct paste
      re-activates the target.
- [ ] **0.2 Background pasteboard reads** on the owner's macOS: prompts,
      latency. stop: prompts → capture on demand only.
- [x] **0.3 Read path speed:** window shows the newest 50 clips of 50,000
      within budget. stop: over budget → change the read path before 2.3.
      done (2026-12-08, `scripts/measure-clips-read.mjs`, temp store of 50,000
      text clips, this Mac under load): the newest 50 read in process cost a
      median 0.09 ms (p90 0.25); `clip list --json --limit 50` as a new process
      a median 376 ms, of which ~210 ms is starting the CLI at all; a search
      with 6,250 hits a median 19 ms in process but p90 195 ms. Stop rule
      taken: the store is not the cost, a process per read is — 2.3 reads
      through a resident reader, never a CLI spawn per keystroke, and a broad
      search gets a bounded ranking before the bar uses it.
      Budget fixed 2026-12-08 (evidence
      `agents/evidence/2026-12-08-clips-read-path.md`): newest 50 ≤ 2 ms and a
      search ≤ 16 ms (one frame), in process and warm, since 0.13 gives the
      whole key-down-to-list path 50 ms and IPC and drawing take most of it.
      Measured under load 37–49: newest 50 a median 0.06 ms (in budget); a
      search with 6,250 hits 8–12 ms (in); a search every clip matches
      25–33 ms (over: `bm25` sorts every hit before the limit — the bounded
      ranking above). `tests/clips-read-bench.test.ts` seeds 50,000 clips
      through the guarded add and holds the list median to budget × 5 and
      both search medians to 250 ms.
- [x] **0.4 Full-text search** in the installed `node:sqlite`.
      done: FTS5 present in `node:sqlite` (Node 26.7.0); the store runs in
      `fts` mode and falls back to an escaped `LIKE` without it
      (`tests/clips-store.test.ts`).
- [x] **0.5 OSC 52 in the Nexus terminal** (red test on T14).
      done: only OSC 7771 has a handler; an OSC 52 set is passed to xterm
      unchanged, which ignores it, and the clipboard is never touched
      (`gui/src/terminal.test.ts` "OSC 52 clipboard escape"). No handler was
      added: it would let any program in the terminal set the clipboard.
- [ ] **0.6 Apple Shortcut over SSH** with a restricted key.
- [x] **0.7 Deny rule** in `--settings` keeps a hosted session out of the
      clips folder; residual paths listed.
      rule written (2026-12-09, C8): the hosted `--settings` file carries
      `Read`/`Edit` deny rules for `//<root>/clips/**` and its real path;
      residual paths (shell, MCP, hooks, Codex/Antigravity, sessions outside
      the host, other same-user programs) listed in `docs/contracts/clips.md`
      § Agents (`tests/tmux-host.test.ts`).
      done (2026-12-16, probe protocol: council split B/D, arena 13:1; record
      `PL:agents/runtime/council/2026-12-16-probe-runs-on-subscription.prompt.md`,
      `responses/…`, `arena-2026-12-16-probe-runs/tally.md`, local): the file
      `TmuxHost.ensureHookSettings` writes for a hosted session, for a throwaway
      host root reached through a link (deny rules for both the link and the real
      path), passed with `--settings` to one haiku Claude 2.1.332 session in a temp
      project, Read tool only. Control file read; `<link>/clips/clip.txt` and
      `<real>/clips/clip.txt` both refused ("File is in a directory that is denied
      by your permission settings", two `permission_denials`); the clip's text is
      nowhere in the output. The session ran `claude -p` with that file rather than
      inside a tmux window: the rule rides on `--settings` either way. Hook entries
      in the file pointed at a wrapper with its own state root. Script and raw run
      `PL:agents/evidence/hook-envelope-probes-2026-12-16/` (local). Residual paths
      unchanged (`docs/contracts/clips.md` § Agents).
- [x] **0.8 Multi-line into tmux:** red test for T5 (three lines arrive as
      one paste, nothing submitted).
      done (tmux 3.7b): `send-keys -l` delivers the lines without paste
      markers (red, kept as a description of `type()`); `paste-buffer -p -r`
      delivers `ESC[200~…ESC[201~` with no carriage return, also for a clip
      that tries to end the paste early (`tests/clips-terminal.test.ts`,
      real tmux on a private socket). `-r` is required: without it tmux turns
      each line feed into a carriage return.
- [ ] **0.9 What reading the screen costs** on the owner's macOS (watched
      folder, system tool, own engine): which permission prompts recur.
- [ ] **0.10 Drag out of a non-activating window** into Finder, browser,
      chat, terminal.
- [x] **0.11 On-device text recognition** from the shell: time per image.
      done (2026-12-08, `scripts/measure-ocr.mjs` + `scripts/ocr-probe.swift`,
      synthetic images only, machine under load 25–35; evidence
      `agents/evidence/2026-12-08-on-device-ocr.md`): Vision accurate with
      language correction off costs 45–185 ms warm per image, 0.3–4 s for the
      first call in a fresh process; a compiled helper starts in 8 ms, the
      interpreter in 3–6 s (unusable). 6 of 7 synthetic tokens read exactly
      (fast level 0 of 7; correction on loses one more); confusions 0→O/Ø/@,
      W/w. Viable for 7.5 before a send, or at capture from a warm recogniser;
      a picture is checked as far as text recognition sees, never "clean".
- [ ] **0.13 Web view fast enough for the bar:** key-down to focused,
      filled list vs Raycast on the owner's machine (target ≤ 50 ms warm).
      stop: missed → Raycast stays the launcher and Phase 5 is struck; the
      bridge (3.7) stays.
- [ ] **0.14 Handing over ⌘Space:** which supported ways open the right
      settings pane and detect the key is free.
      probed (2026-12-08, `scripts/probe-cmd-space.mjs`, evidence
      `agents/evidence/2026-12-08-cmd-space-handover.md`, macOS 26.6): "free"
      is read without a prompt from `com.apple.symbolichotkeys` (18 ms): id 64
      and any enabled entry with char 32, key 49 and the Command bit; only
      `enabled` counts (a disabled entry keeps stale parameters; a missing one
      means the default, on). Pane:
      `x-apple.systempreferences:com.apple.Keyboard-Settings.extension`; no
      deep link to the Spotlight row exists. No supported API changes the
      binding (`defaults write` + `activateSettings -u` is what C16 forbids).
      blocked: the button end to end (pane opens, the person turns Spotlight's
      key off, the app notices and registers ⌘Space, the give-back round trip)
      needs a person at the screen and changes a system setting; which app
      holds ⌘Space is not readable, only a failed own registration shows it.
- [ ] **0.15 The owner's Raycast export:** what is readable (quicklinks,
      aliases, hotkeys, extension list).
- [x] **0.16 Apps and files:** all apps with icons < 200 ms cold; a file-name
      query against the OS index.
      done (2026-12-08, `scripts/measure-apps-files.mjs` +
      `scripts/app-icons-probe.swift`, counts and times only, machine under
      load 23–47; evidence `agents/evidence/2026-12-08-apps-and-files.md`):
      the app list costs 1–4 ms from a scan of the three app folders, 70–150 ms
      from the index; icons for all 162 apps miss 200 ms in a fresh process
      (0.6–6.6 s, a fixed warm-up of the icon service) and take 45–110 ms warm,
      ten visible rows 2–4 ms. Stop rule taken for 5.3: icons in the running
      app (or one resident helper), warmed at start, visible rows only, cached
      by bundle path and mtime. `mdfind -name` takes 1–87 s and is unbounded:
      5.4 streams with a cap, debounce and `-onlyin`, filled in later. A file
      just made in the temp folder was not indexed within 10 s. Re-run on a
      quiet machine to confirm the cold figure.
- [x] **0.17 Global-shortcut plugin MSRV** against `rust-version = "1.77"`
      (T2): pin a compatible release or raise the MSRV in CI deliberately.
      done (crates.io `rust_version`, 2026-12-07): newest fitting releases are
      `tauri-plugin-global-shortcut` 2.3.2 and `tauri-plugin-clipboard-manager`
      2.3.3, both declaring 1.77.2; 2.4+ need 1.90. The locked `tauri` 2.11.5
      already declares 1.77.2, so the app is at 1.77.2 today. When 2.3 adds
      the plugin: pin `~2.3` (a caret `2` resolves to the 1.90 releases) and
      write `rust-version = "1.77.2"`.

## Phase 1 — Store and commands (macOS and Linux, no GUI)

- [x] **1.1 Seam** per O1: the clip code imports nothing from the rest of
      Nexus; a lint fails on such an import.
      done: `src/clips/` imports Node built-ins, its own files and the
      vendored `secret-guard` only; SQLite comes in through `ClipsDb`, opened
      outside the seam by `src/clips-host.ts` (`tests/clips-seam.test.ts`).
- [x] **1.2 Store** per C2 with retention (30 days default, starred and
      collected exempt), size caps (text 1 MB, files 20 MB like attachments),
      one-writer test.
      done: `src/clips/store.ts`, `docs/contracts/clips.md`; folder 0700,
      files 0600, one writer through SQLite `BEGIN IMMEDIATE`, aliased clips also exempt, way out
      `clip purge`; five rows in `store-manifest.json`
      (`tests/clips-store.test.ts`, `node scripts/check-stores.mjs`).
- [x] **1.3 Guard** per C4 with the shared fixture corpus. verify: a copy
      from a password manager fixture is in no file of the store.
      done: markers, ignore list (12 password managers seeded), `secret-guard`
      on text, file name and UTF-8 file content before any write; every
      high-confidence `found/` fixture and the concealed-marker copy leave no
      byte on disk or in the index (`tests/clips-guard.test.ts`). Binary
      content (images) is not text-checked; text in pictures is 7.5.
- [x] **1.4 CLI** `agent-nexus clip add|list|get|search|star|rm` with `--json`.
      done: `src/commands/clip.ts` with add, list, get, search, star, rm,
      prune, purge, on/off, settings, collection, alias, stack, transform(s),
      paste; reads never create the folder, add is refused while off
      (`tests/clips-cli.test.ts`, help snapshots, `reference/cli.mdx`; shapes
      in `docs/contracts/clips.md` § CLI).

## Phase 2 — Capture and the window (macOS)

- [ ] **2.1 Design** of the window drawn on the design canvas first; every
      visible text through `t()` in English and German.
- [ ] **2.2 Capture** per C3 and spike 0.2; honest state per C6.
- [ ] **2.3 Window** per C5 behind a global hotkey (registration verified by
      round trip, conflicts shown) and its own capability file.
      carries (7.2, PR #70 review): opening an image clip in the editor passes
      `loadClipMarks(id)` as `seed`, `onMarks` → `keepClipMarks(id, …).save`,
      and flushes on back, apply, send and unmount; today no window opens a
      clip in the editor, so the marks save has no production caller.
- [ ] **2.4 Paste/copy** per O4 (arena 2026-12-12: paste into the app in front behind a setting that ships
      off; a credential-shaped copy is dropped).

blocked (2.1–2.4): the design is drawn for the owner to approve, and capture
and the window stand on spikes 0.1, 0.2 and 0.3's resident reader, measured
on the owner's macOS (O4 is decided, arena 2026-12-12).

## Phase 3 — Keep, find, configure

- [x] **3.1 Starred, collections, aliases.**
      done: store API (`tests/clips-store.test.ts`); CLI below.
- [x] **3.2 Search** per 0.4.
      done: FTS5 with every word bound as a quoted phrase, `bm25` ranking,
      no query syntax reaches SQL (`tests/clips-store.test.ts`).
- [x] **3.3 Settings section** "Clips": on/off, hotkeys, retention, ignore
      list, limits.
      done without hotkeys (they come with 2.3, blocked): on/off, retention,
      ignore list, limits that only lower, the stated guard limit; English
      and German; two allowlist entries with cases
      (`gui/src/v3/settings-clips.test.tsx`, `cli-allowlist.cases.json`).
- [x] **3.4 Paste in order** (stack consumed by "paste next").
      done: `pushStack` / `nextStack` oldest first (`tests/clips-store.test.ts`);
      the keyboard "paste next" in the window follows 2.3/2.4.
- [ ] **3.5 Raycast bridge** per C17.
      blocked: script commands are tested against the owner's Raycast and
      export (0.15, owner's machine).

## Phase 4 — Into sessions and across machines

- [x] **4.1 Send to session (chat)** through the bridge.
      done (2026-12-08): `clip paste --into <chat>` writes an inbox request of
      the new kind `draft` (`packages/agent-core` act.ts); the bridge that holds
      the chat's input lease emits `{bridge:"draft"}` and the composer appends
      it to what is typed, never replaces it, never sends. Text cleaned like
      the terminal path; an image clip travels as its exact blob path, the
      window reads it into an inline image chip (no `@path` into the clips
      folder, C8); other file clips `not-image`; no bridge → `no-bridge`,
      nothing written (`tests/clips-chat.test.ts`, `bridge-inbox.test.ts`,
      `gui/src/v3/composer-draft.test.tsx`, `useBridge.test.tsx`,
      agent-core `act.test.mjs`; contract § Into a chat).
- [x] **4.2 Send to hosted terminal** per C7 and 0.8.
      done: `InputLeases.paste` (`src/host/lease.ts`): lease holder only, G3
      wait, `cleanForTerminal` (`src/clips/terminal-text.ts`) strips C0 except
      tab/line feed, DEL and C1, text on stdin into a unique buffer,
      `paste-buffer -p -r -d`, never Enter (`tests/clips-terminal.test.ts`).
- [ ] **4.3 New session on a clip** (⌘N).
      blocked: a key in the clip window, which is 2.3 (owner's machine,
      spikes 0.1/0.2).
- [x] **4.4 `clip send|receive`** per C9, against a local `sshd` in tests.
      done (2026-12-08): `remote clips on|off` (off by default, both sides);
      `clip send <ID> <HOST>` checks the host (no option injection), caps and
      the guard again, then `ssh -o BatchMode=yes -- HOST agent-nexus clip
      receive --json` with the clip on stdin only; the receiver checks frame,
      sha256 and UTF-8, adds through its own guarded store as `remote:ssh`
      into the collection "Inbox"; refusals by category only. A user-level
      `sshd` on loopback with a temp host key is the fixture; CI installs
      `openssh-server` on Linux and a missing sshd fails on CI
      (`tests/clips-send.test.ts`, `clips-send-sshd.test.ts`, `remote.test.ts`;
      contract § To another machine).
- [x] **4.5 Devices view** (live query); collections merged by an operation log.
      done (2026-12-08): `clip devices list|add|rm|show|sync`, paired hosts in
      `clip-devices.json` (0600; pairing grants nothing, both sides still need
      `remote clips on`); `show` asks the host live (`clip remote-list`,
      metadata and an 80-character guarded preview, nothing cached); every
      collection change writes an op in its own transaction (`collection_ops`),
      `sync` exchanges ops and only the missing members through the guarded
      add; merge is last-writer-wins on names, tombstoned deletes, add/remove by
      (time, device, counter) (`src/clips/oplog.ts`). Settings › Clips has a
      Devices part in English and German, four allowlist entries with cases
      (`tests/clips-oplog.test.ts`, `clips-devices.test.ts`,
      `clips-devices-sshd.test.ts` on a real sshd,
      `gui/src/v3/settings-clip-devices.test.tsx`, `cli-allowlist.test.ts`;
      contract § Devices and collection merge). No log compaction yet: over
      20,000 ops a sync is refused `too-large`.
- [x] **4.6 Draft into a remote session** only on O6.
      O6 decided default (council 2026-12-15, above): a setting, default off, inbox first, with the listed conditions. Order: first a test against the real-sshd fixture of 4.5 (`clips-devices-sshd.test.ts`) showing that the remote insert cannot submit (newlines included), that the lease is checked remotely at typing time, and that a non-empty input falls back to the inbox; if any of these cannot be shown, 4.6 stays inbox only and records why. No question blocks it now.
      done (2026-12-15): `clip send <ID> <HOST> --draft <SESSION>` (paired hosts only, a session key only, both checked
      before anything is sent) puts the clip into the far Inbox exactly as 4.4, then a second `ssh … clip
      draft-receive --json` names that Inbox clip; the far side alone decides behind `remote clip-drafts on|off`
      (default off, a raise; Settings › Clips › Paired machines in English and German, allowlist
      `remote-clip-drafts`): only a `remote:ssh` text clip in Inbox with the sent sha-256, never a chat (`chat-open`:
      the window alone knows if its box is empty), the input lease taken there at typing time, `InputLeases.paste`
      with `emptyInput` (control characters and CR removed, bracketed paste, no menu, no bare choice, never Enter), a
      tmux `@nexus-draft` marker and status line with source and time. Shown on a real sshd and a real tmux
      (`tests/clips-draft-sshd.test.ts`, fixture of 4.4/4.5 extended with the far tmux socket): CR, ETX and an early
      paste end arrive as one bracketed paste without CR; a held far lease, a half-written input, an unhosted session,
      a bare choice and the switch off all leave the clip in the Inbox and type nothing; the switch and the
      empty-input check were each neutralised once and their tests went red. Unit tests on every platform
      (`tests/clips-draft.test.ts`), window (`gui/src/v3/settings-clip-devices.test.tsx`, `feeds.test.ts`,
      `cli-allowlist.cases.json`); contract § Draft into a session on another machine (O6), threat-model rows.
      Review (Codex, two passes): a session parked for the chat view with its bridge lease gone was typed into
      (red on a real tmux, now `chat-open`); the same lease-only check sat in local `clip paste --into` and `send`,
      fixed there too (`tests/parked-local-input.test.ts`); a failure after the paste no longer turns into a
      refusal that a retry would type twice.

## Phase 5 — The bar (on 0.13)

blocked (whole phase): 0.13 is measured on the owner's machine, and stop
rule 1 strikes the phase if it misses; nothing here is built before it.
Re-screened 2026-12-08 (5.1–5.3 had been read as doable): the risk register's
guard for "the bar is slower than Raycast" is "0.13 before code", and each of
5.1–5.3 serves only the bar — the registry and the ranking exist for one list
inside and outside the window (acceptance 2), the rows for the launcher stop
rule 1 would strike. `⌘K` in the window keeps working without them. Still gated.

- [ ] **5.1 Provider registry**; today's three palette kinds (T7) moved first,
      `⌘K` unchanged for its existing tests.
- [ ] **5.2 Ranking** as a pure function, fixtures first.
- [ ] **5.3 Apps, system commands, calculator and units, quicklinks, emoji.**
- [ ] **5.4 Files** by name via the OS index; with indexing off the row says so.
- [ ] **5.5 Aliases, row hotkeys, favourites, fallback rows, inline arguments.**
- [ ] **5.6 Asking a model** on Tab/⌘N per C11.
- [ ] **5.7 Import** from the Raycast export per 0.15, reviewed before adding.
- [ ] **5.8 Script commands** only on O9.
      blocked (2026-12-12): O9 is decided (yes, off by default), but 5.8 sits under this phase's block: 0.13 is
      measured on the owner's machine first, and script commands are tested against the owner's Raycast. Not
      gated on the design approval; gated on 0.13.
- [ ] **5.9 ⌘Space hand-over and give-back** per C16 and O3.

## Phase 6 — Drop and targets

- [ ] **6.1 Drop window** per C13 and 0.10.
- [ ] **6.2 Targets** (one definition, two entrances).
- [ ] **6.3 Watched folders**, screenshot folder offered at first run.

blocked (6.1–6.3): the drop window stands on 0.10 and the app's window (2.3);
watched folders are read by the capture side (2.2), both on the owner's macOS.

## Phase 7 — Shot, step A (no new permission)

- [x] **7.1 Editor seam:** the four imports of T9 behind an interface; existing
      editor tests pass.
      done (2026-12-08): `gui/src/v3/image-editor/host.tsx` is the folder's
      only import from the rest of Nexus — `EditorHost` (Button, IconButton,
      Kbd, SubviewBar), Nexus's pieces by default, another host's through
      `EditorHostProvider`; `cn` is the folder's own (`cn.ts`). Existing
      editor tests unchanged and green; `image-editor/seam.test.tsx` fails on
      any other import that leaves the folder and renders the editor with a
      second host.
- [x] **7.2 Marks on disk** beside the clip.
      done (2026-12-08): a `marks` table in `clips.db` (one row per image
      clip, the editor's JSON); every string in it, keys and escapes
      included, through the clip guard before the lock, a hit writes nothing;
      refused while off; gone with the clip on rm, prune and purge;
      `clip marks get|set|clear` (`set` on stdin), allowlist
      `clip-marks-get`/`clip-marks-set` with cases; the editor's `onMarks`
      and `seed`, `v3/clip-marks.ts` (load, save when drawing pauses,
      refusals in English and German); contract § Marks
      (`tests/clips-marks.test.ts`, `image-editor/on-marks.test.tsx`,
      `v3/clip-marks.test.ts`, `cli-allowlist.test.ts`, `cargo test`).
      Not wired to a window: the GUI opens the editor only on session
      attachments; the clip window that opens a clip in it is 2.3 (blocked).
- [ ] **7.3 Overlay** after a new screenshot, never takes focus.
- [ ] **7.4 Pin** above windows, click-through.
- [x] **7.5 Text in pictures** per 0.11 feeding C4: a picture showing a
      token asks before any send.
      done (2026-12-08): a picture (by kind, type, name or bytes, HEIF/AVIF
      compatible brands included) is read on the device by a precompiled
      Vision helper (`scripts/nexus-ocr.swift`, image on stdin, 20 s and 1 MiB
      caps, at most 2,000 lines of 4,096 characters; over a limit is "not
      checked", never cut) after the cheap refusals; its lines go through the
      guard raw, normalised (0→O/Ø/@ and look-alikes), upper-cased and joined
      with their neighbours. A hit is never stored; a hit at send time is
      recorded (`text_checks.hit`) so those bytes never leave again, with or
      without `--yes` or a recogniser. A picture nothing could read (no
      helper, failure, timeout, the 60 s per-message sync budget, every
      platform but macOS) is kept unchecked and asks (`unchecked-image`)
      before `clip send`, `clip paste --into` a chat and `clip devices sync`
      until `--yes` (`tests/clips-ocr.test.ts`, `clips-ocr-host.test.ts`,
      `spike-scripts.test.ts`; contract § Text in pictures).
      Open: the helper is not yet built and shipped as `dist/nexus-ocr` (release
      work), so until then every picture asks; acceptance 5's "in no file of
      the store" holds only where a recogniser runs — without one a token
      picture is kept, unchecked, and leaves only on `--yes`.

blocked (7.3–7.4): the overlay and the pin are windows on the owner's macOS
(0.1).

## Phase 8 — Change it on the way out

- [x] **8.1 Transforms** per C10 with previews.
      done: `src/clips/transforms.ts`, 16 transforms, pure and instant
      (`tests/clips-transforms.test.ts`, shell-quote round-trips through `sh`).
- [ ] **8.2 Model actions** per C11, cost shown.
      blocked: needs model calls on the owner's accounts.

## Phase 9 — Agents

- [x] **9.1 MCP tools** `clip_add` (and reading only per O8) on the stdio server (T13).
      done: `clip_add` only, tier 1, in the opt-in group `clips` (the default
      door had no byte budget left); refused while clips are off, answers
      `{id, bytes}` only, refusals name the category; no read tool (O8: never, arena 2026-12-12)
      (`tests/clips-mcp.test.ts`, `mcp-conformance`, `docs/contracts/mcp.md`).
- [x] **9.2 Ask the owner for a screenshot** as a "Needs you" item; an agent
      never starts a capture.
      **Council 2026-12-08, 2 of 2 (subscription seats, `needsshot-9-2`):
      option A.** An MCP tool `shot_request` (tier 1, own opt-in group
      `shot`, not `clips`) bound to the caller's resolved session; a "shot"
      item in that session's tile with an app-written title and warning, the
      agent's reason quoted (short, plain text); the answer is that session's
      own composer — the person picks the file, sees it and presses Send.
      Nothing image-shaped returns over MCP, no `shot_get`, no clip read
      (O8 untouched). Rules re-applied when the item is read (the store is a
      writable file); one pending ask per session; leaves on dismiss, on the
      send that answers it, when the session ends, or after 24 h. Not chosen:
      B (a new image channel to the session) until refused asks show the gap
      — refusals are counted by reason; C (CLI, weaker identity), D (guessing
      from transcripts), E (waiting for 6.3/2.3). Split, decided by the
      agent: completion is tied to the send started from the item (Codex
      seat), not to any image sent in the session (Fable seat). Strongest
      counter: the item lends app chrome to agent-written text — the lure is
      the risk, so the app writes the title and shows where the picture goes.
      Revisit if: refusals for sessions without a composer are common → B.
      done (2026-12-08): `src/link/shots.ts` (store `<root>/mcp/shots/`,
      0700/0600, rules re-applied on read, one ask per session shown, 24 h
      expiry on read, re-read before the decision is written, prune incl.
      `.tmp`; row `mcp-shots`), `src/link/shot-request.ts` (`shot_request`,
      group `shot`; caller bound to the chat's bridge by the process tree,
      refusals `no-session`/`no-composer`/`not-bound`/… counted in the audit
      line), the chat bridge names its session in `AGENT_NEXUS_CHAT_SESSION`
      (`src/chat-session-env.ts`), `needs shot <id> answered|dismiss`
      (allowlist `needs-shot` with cases), never in MCP `needs_list`; window:
      `v3/needs.tsx` shot row (app-written title and warning, reason quoted
      as plain text), `v3/shot-link.ts` (Attach only in a chat here; answered
      only when that chat shows the sent image), en and de; contract
      `docs/contracts/mcp.md` § Asking for a screenshot with the coverage
      matrix (`tests/shot-mcp.test.ts`, `tests/needs-shot-item.test.ts`,
      `tests/chat-session-env.test.ts`, `gui/src/v3/shot-link.test.tsx`,
      `needs.test.tsx`, `useBridge.test.tsx`, `overlays.test.tsx`,
      `cli-allowlist.test.ts`, `mcp-conformance`). Not shown live against a
      running Claude chat (whether `mcp serve` is the bridge's grandchild is
      covered by injected-ancestry tests only).

## Phase 10 — Gated

- [ ] **10.1 Own capture engine** only on O7 and 0.9. (O7's capture half: OS capture only, arena 2026-12-12; this
      step reopens only if that verdict is revisited, whatever 0.9 shows.)
- [ ] **10.2 Standalone host** only on O1 (b)/(c).
- [ ] **10.3 Phone / relay** only on O5.
- [ ] **10.4 Windows and Linux desktop** after macOS is in daily use.

blocked (10.1–10.4): each waits for the owner answer or the use named in it; 10.1 waits for O7's capture
verdict to be revisited (today: OS capture only).

## Acceptance criteria

1. Hotkey, three letters, Return: the app or the clip is in front in under a
   second, hands on the keyboard (owner: "so einfach zu nutzen wie paste").
2. The bar is visible within the budget measured in 0.13 (owner: "schnelle
   und zentrale Navigation"); the same three letters give the same first row
   inside and outside the Nexus window.
3. ⌘Space is taken only by the owner's click and returned by one button;
   Spotlight indexing is never changed.
4. Typing in the bar makes no model call and no network request.
5. **Privacy:** a copy from a password manager, and a picture showing a
   token, are in no file of the store and leave the machine only after an
   explicit confirm; the store is declared `personal` and passes the platform
   registry check; its writers pass the guard.
6. **Privacy:** no clip is readable by an agent unless O8 allows it; hosted
   sessions get the deny rule, its limit is documented.
7. A screenshot taken with the OS shortcut is marked up and in the input of a
   session on another machine without anything being submitted.
8. With the app quit for an hour, the history shows the hour as a gap.
9. No new listener, port, account or server exists after any phase.
10. One menu-bar icon and one owner of hotkeys and permissions (owner: "damit
    wir nicht zu viele haben").
11. Every visible text exists in English and German.

## Stop rules

1. 0.13 misses its budget → Phase 5 is struck; Raycast stays the launcher.
2. 0.2 shows recurring prompts → capture only on demand.
3. A phase without a daily user after four weeks → the next gated phase waits.

## Deferred, each with its trigger

| Item | Trigger |
|---|---|
| Project workspaces (one name restores IDE, session, browser, layout) | Bar in daily use and the owner names a restore he does weekly |
| Window management | Named on the O11 list |
| Team collections, sharing links | Privacy roadmap's private/team separation in the tree |
| Plugin interface for rows, signed registry | Platform plugin question answered |
| Encrypted settings/history sync | Paid roadmap Phase 3 opens |
| Promote a clip to a Space note | Space has a write path |
| Third-party upload targets | A named weekly service and a credential home the privacy roadmap accepts |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Four tools for one maintainer | nothing finished | one window, one store, one guard; Phase 5 and 10 gated; stop rule 3 |
| The bar is slower than Raycast | owner returns to Raycast, work lost | 0.13 before code; bridge 3.5 keeps Raycast useful |
| A credential without format is stored | leak at rest | C4 three layers, limit stated; nothing leaves without explicit send |
| An agent with a shell reads the store | private copies reach a model | C8 fence, O8 default off, area off by default |
| Pasted content steers a session | unwanted commands | C7: no Enter, control characters stripped |
| Global hotkeys collide with installed tools | silently dead key | round-trip check, conflicts shown |
| Package seam erodes | standalone becomes an extraction | 1.1 lint |
| GPL/AGPL/non-commercial code copied by accident | licence conflict | open-source clipboard managers read for ideas only, per code-provenance |
| Name collides | rename later | O2 before anything user-visible |

## Estate reconciliation

- **Arrives in** `PL:agents/roadmaps/road-to-privacy-that-holds-in-every-product-carried.md`
  1.6 (clip store row) and 2.8 (clip writers through the guard).
- **Candidate line in** `PL:agents/roadmaps/road-to-one-platform-repo.md` O5;
  this roadmap's O1 answers nothing there by itself.
- **Not a case for** `PL:agents/roadmaps/road-to-paid-that-takes-nothing-back.md`
  M1 (history is not replicated).
- **Cross-link** from `NX:agents/roadmaps/later/road-to-sessions-that-hold-wherever-they-run.md`
  Phase 2 to step 4.2.
- **Supersedes** the six supplied plans in the source folder; none is cited
  as adopted elsewhere.
- **Relations** (other lanes of the same inbox, no dependency): the browser
  roadmap (a browser target / capture from a page), the council (model
  actions could route to it — not here), intent manifests (rows as declared
  capabilities), swarm (agents asking for a screenshot), voice (dictation
  declined here), augment/cost (model-action cost shown per C11).
