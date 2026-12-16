---
complexity: structural
status: open
tree_pin: 3039c6608
origin: analyze:inbox
---

# Roadmap: Nexus Voice — a voice that stops when you do

> **Source:** `agents/tmp.old/inbox-2026-12-d/m7/` (owner transcript of
> 2026-12-04, two assistants' plans in three revisions each, plus annexes).
> Owner: "Ich will, dass Nexus per Spracheingabe funktioniert." (`chat.txt:9`);
> "Sobald ich nicht spreche beendet er das zuhören immer" (`chat.txt:9`);
> "per Knopf starten, aber auch per "Hey Nexus" oder "Nexus"" (`chat.txt:9`);
> "per Google Home, Amazon Alexa, Siri, etc. ansteuern" (`chat.txt:11`);
> "ein Package wie ONNX zu nutzen … Das was besser ist." (`chat.txt:396`);
> "Man sollte natürlich eine Session starten können." (`chat.txt:396`);
> "Nexus Voice ist auf jeden Fall ok als Name." (`chat.txt:400`).
>
> **Pins:** `event4u-app/agent-platform` `main@3039c6608`; `NX:` =
> `apps/agent-nexus/`, `PL:` = root. Thresholds are proposals until Phase 0
> measures them. Nothing was measured; no model ran. Every other choice in the
> transcript (frameworks, prices, device wording) is an assistant proposal.

## Goal

At their own computer the owner speaks to any Nexus session and starts new
ones without typing. Listening ends when they stop. When an agent asks, they
hear the question and answer by voice. From elsewhere they reach the same
sessions through the assistant they own, as far as its vendor allows. Nothing
here makes an action possible that needs a confirmation today.

## Non-goals

- No own agent loop and no speech-to-speech model with tools (harness D1,
  `PL:agents/roadmaps/road-to-one-harness-under-every-product.md:84`).
- No port, hosted service or relay (`NX:NON-GOALS.md:84-94`; platform O6).
- No vendor API as the base and no tapping Claude Code's `/voice`
  (`NX:NON-GOALS.md:65`).
- No audio on disk; no speaker recognition; no "always allow" and no change
  of mode, model or account by voice (`NX:src/bridge/inbox.ts:9-12`).
- No second memory, no second orchestration; nothing for `apps/agent-switch`
  (no audio dependency there).
- No voice personas (capisco's subject).

## What the tree says (verified at the pin)

| Id | Finding | Evidence |
|---|---|---|
| T1 | No audio library in the app; no mic usage string; CSP `default-src 'none'`. | `NX:gui/src-tauri/Cargo.toml:13-26`, `Info.plist:6`, `tauri.conf.json:29-30` |
| T2 | A small Rust sidecar exists as a precedent. | `NX:relay/src/main.rs` |
| T3 | A hosted start takes a first prompt. | `NX:src/commands/host.ts:31`, `:40` |
| T4 | `continue --text` types only into an empty input; an open menu refuses. | `NX:src/commands/continue.ts:1-7`, `NX:src/host/lease.ts:191` |
| T5 | From outside, a chat takes only allow-once/deny (120 s). | `NX:src/bridge/inbox.ts:9-12`, `:19` |
| T6 | The remote door is `ssh <host> agent-nexus remote rpc` with 3 methods; no remote path starts or ends a session. | `NX:src/remote.ts:14-15`, `:84-88` |
| T7 | The engine protocol is 5 ops with 64 KiB lines; audio does not belong there. | `NX:src/protocol/messages.ts:10`, `:29` |
| T8 | There is no voice code. | grep at the pin |
| T9 | Every visible GUI text goes through `t()` in de and en; a lint enforces it. | `PL:AGENTS.md` (Languages); `NX:gui/src/i18n/lint.test.ts` |

## Decisions

| Id | Decision | Revisit-if |
|---|---|---|
| D1 | The ear is its own Rust process `NX:voice/` beside `relay/`: JSON lines out, commands in, one owner per user (lease), started by the app or the CLI. | 0.4 shows in-process is needed for the mic permission |
| D2 | One speech package behind a thin port; sherpa-onnx is the first candidate; Apple SpeechAnalyzer is measured as a no-download candidate; the winner by numbers (0.5). | the benchmark names another winner |
| D3 | No `packages/voice` until a second consumer exists. | Agent Browser or agent-config's signal consumes it |
| D4 | End of listening ≠ send. The default is insert; auto-send is a setting (≥3 words, a visible countdown that "wait" stops); an answer to an open question sends at once. | self-use shows the countdown is not needed |
| D5 | A fixed grammar as data (de and en) for commands; everything else is dictation to the target session; status questions call no model. | self-use shows a large share is neither (then a "dispatcher" session, deferred) |
| D6 | Two stops: "stopp/sei still" ends speech output only; "brich ‹Sitzung› ab" interrupts, after naming the target and a confirmation. | — |
| D7 | Every voice turn carries `input:{mode:"voice",start,seen,engine}` (contract in road-to-one-session-behind-every-door 3.3). | — |
| D8 | Conversation mode is explicit. Only inside it does Nexus open the mic by itself after announcing a question (≤8 s window, 1 s after its own speech). | OQ-V6 |
| D9 | The wake word is local and off until enabled, per machine; off on lock or sleep; target ≤1 false wake per 24 h. | 0.6 misses → Phase 5 stays closed |
| D10 | No audio on disk; ≤2 s RAM pre-roll; unassigned text dropped; no silent cloud fallback. | — |
| D11 | Speaking uses the OS voice, sentence by sentence, half duplex; no code, secrets or private text on a loudspeaker unless headphones are chosen. | the OS voice is rejected in self-use |
| D12 | One mic element and one state vocabulary (off, muted, armed, listening, pause, writing, sending in …, speaking) in the composer, question card, tray and pet, all labels via `t()`. | — |
| D13 | macOS first; contracts carry no macOS assumptions. | — |
| D14 | Capabilities by origin: unlocked desktop + key = everything allowed today; wake = low risk, no positive approvals; own device over the SSH door = per-key scope; vendor cloud = a fixed phrase that carries a name, numbers back; agent output = never a caller. | OQ-V1, OQ-V3, OQ-V4 |

## Phase 0 — Answers, baselines, spikes (no product code)

- [x] **0.1 Owner answers** OQ-V1 to OQ-V6; each open one blocks only its steps.
      verify: the Decisions table records answer and date.
      council 2026-12-08 (two seats, anthropic/fable and openai/codex-default, subscription; neutral prompt with the options verbatim, no recommendation shown; the api run got no seat): OQ-V2 → option 1 by both seats, read as "both phrases gated on 0.6; 'default' is the phrase preselected after the per-machine opt-in, never wake on by default". OQ-V5 → split (fable: 1 behind a flag; codex: 2 until a with/without-hint comparison exists) → escalated to the owner, 3.10 stays blocked. OQ-V6 → split (fable: 1, ending on the first unanswered window or on lock/sleep rather than a 10-min clock; codex: 2 for delayed questions) → escalated to the owner; until then the conversation controller ships with delayed self-opening off. Both seats name one open point for the owner: how captured speech may become a submitted turn without an owner action (bystander speech as prompt injection into a session with permissive approvals); this lane's answer is insert-by-default and `seen:false` on every automatic send.
      owner 2026-12-09 ("everything configurable, default off; it is the user's call what they allow"): OQ-V1 → own devices (Siri, Home Assistant, over the SSH door) may start sessions in projects registered for it; production targets, unknown targets and elevated modes are each their own setting, default off; a door key stays scoped and revocable (6.3). OQ-V3 → a three-state setting `off` (default) · `key-held` (allow-once only while the key is held, after the announcement) · `allowed`. OQ-V4 → Home Assistant hub with fixed phrases; vendor clouds get numbers only; titles an opt-in setting, default off. OQ-V5 → a setting, default off; when on, only for sessions started by voice. OQ-V6 → a setting, default off; when on, a tone first, and the mode ends on the first unanswered window or on lock/sleep.
      done: every OQ has its answer and date here and at its block below.
- [ ] **0.2 Test corpus** outside the repo, with consent: (a) 60 German work
      sentences with English terms and real project names, (b) 30 with pauses
      of 1–5 s, (c) 20 with negation, (d) ≥72 h without the wake word,
      (e) 100 wake recordings near and far from ≥3 people.
      verify: a manifest with duration, count and licence per part; no audio in the repo.
      blocked: recordings of the owner and ≥3 people with their consent, made outside the repo; only the owner can collect them.
- [ ] **0.3 Baseline: OS dictation** on (a) in the composer.
      verify: WER overall and on names recorded at the step.
      blocked: needs corpus (a) from 0.2 and the owner's machine with OS dictation.
- [ ] **0.4 Package spike:** sherpa-onnx as a child process in a build shipped
      the way it ships today (unsigned): mic, VAD, one sentence.
      verify: macOS asks once and names "Agent Nexus"; the permission survives
      an app update, or the step names the signing needed; size, RAM, start time.
      blocked: needs a shipped (unsigned) build on the owner's Mac and a real microphone; the permission dialog cannot be driven from a test.
- [ ] **0.5 Recognition:** Parakeet v3 and Whisper large-v3-turbo (in sherpa)
      against Apple SpeechAnalyzer on (a) and (c).
      verify: one table (WER, names with and without hints, lost negations,
      p50/p95 time to text); D2 names the default with its reason.
      blocked: needs corpora (a) and (c) from 0.2 and model downloads run on the owner's machine.
- [ ] **0.6 Wake word:** sherpa KWS "Hey Nexus"/"Nexus" untrained against a
      livekit-wakeword model, on (d) and (e).
      verify: ≤1 false wake/24 h at ≥90 % near hits, or Phase 5 stays closed.
      blocked: needs corpora (d) and (e) from 0.2 (≥72 h of audio, recordings of ≥3 people).
- [ ] **0.7 End of turn:** silence at three lengths against silence plus Smart Turn on (b).
      verify: ≤5 % cut early; if silence suffices, no second model.
      blocked: needs corpus (b) from 0.2.
- [ ] **0.8 Licences and external facts** per program, model and training
      data, re-checked on the day (sherpa, Parakeet, livekit-wakeword, Piper,
      Alexa/Google/Siri capabilities).
      verify: a dated list; nothing non-commercial in the shipping path.
      blocked: the licence list is re-checked on the day the shipping path is chosen; that waits for 0.5 (D2) and 0.6 to name the programs and models.

## Phase 1 — An ear of its own

- [ ] **1.1 `NX:voice/` crate** with JSON-line events and stdin commands
      (`arm`, `listen`, `stop`, `cancel`, `mute`, `say`).
      verify: `voice --from-file x.wav` emits the same events as the mic; no
      write access outside the model dir.
      progress: `NX:voice/` (`nexus-voice`, std only): `Source`/`Recognizer` port, `FileSource` (PCM16 mono WAV) + transcript recognizer, energy VAD, the stdin commands and JSON lines of `docs/contracts/voice.md`; one module writes files, only inside `--dir` (`voice/tests/confinement.rs`: a grep for write APIs elsewhere, and a run whose only created file is `owner.json`, gone after quit); `voice/tests/ear.rs` drives the binary from synthetic WAVs.
      blocked: "the same events as the mic" needs a microphone engine; it is chosen by 0.5 (D2) and slots in behind the port. Until then `listen` without a file answers `no_device`.
- [x] **1.2 Event contract** as I/O-free types beside `NX:src/protocol/`
      (`voice.state|partial|final|wake|error`).
      verify: one fixture per event; GUI and CLI read the same file; no audio
      in any line; the engine protocol (T7) unchanged.
      done: `NX:src/protocol/voice.ts` (types, strict `parseVoiceEvent`, `encodeVoiceCommand`; any unknown field or string over 4096 refused), byte-identical in `gui/src/voice/protocol.ts`; one fixture per event in `NX:tests/fixtures/voice/` plus refused ones (an audio field, an oversized blob), read by `tests/voice-protocol.test.ts`, `gui/src/voice/protocol.test.ts` and the ear's `emitted_lines_have_the_shapes_of_the_shared_fixtures`; the engine op list is pinned unchanged.
- [x] **1.3 One owner** via a lease (tray and window share one process).
      verify: a second start names the owner and opens no mic.
      done: `NX:voice/src/lease.rs`: `<ROOT>/voice/owner.json` taken with an exclusive create before any source opens, beat every 1 s, stale after 5 s, takeover race-safe (8 threads × 20 rounds, one winner); a second ear prints `owner_busy` naming pid, kind and since, exits 3 and opens nothing (`voice/tests/ear.rs`). Tray and window share the app's one ear (`gui/src-tauri/src/voice.rs`).
- [x] **1.4 App wiring** through Tauri commands; the webview gets events only.
      verify: CSP unchanged, pinned by a test.
      done: `NX:gui/src-tauri/src/voice.rs`: `voice_start` (no argument from the webview; Rust launches only a regular file beside the app's own executable, never a symlink, PATH or `<ROOT>/bin`), `voice_command` (a closed enum, re-encoded by Rust), `voice_mute`, `voice_stop`, the ear stopped on app exit; every line is checked field by field in Rust; the main window hears the ear only over a channel Rust alone writes (a `voice://line` event from any webview never reaches the draft, `composer-voice-channel.test.tsx`), tray and pet get the event for display only; main has five commands, the tray may only mute and read the state, the pet only read it, no `remote` (`capabilities.test.ts`); the production CSP and devCsp are pinned as literals and no GUI source may use a mic or speech API (`csp.test.ts`). The ear is not bundled until 0.4 settles signing.
- [ ] **1.5 Permission and mute:** `NSMicrophoneUsageDescription`, an
      explanation before the system prompt; mute closes the device; lock,
      sleep, device change and revocation end cleanly.
      verify: muted → no system mic indicator; nothing hangs.
      progress: `NSMicrophoneUsageDescription` in `Info.plist` (English only); mute closes the source in the ear (`ear.rs` tests), from the window, the tray and the CLI flag (`voice mute`).
      blocked: the explanation before the system prompt, the system mic indicator, lock/sleep/device change and revocation need the microphone engine (0.5) and the owner's machine; neither Tauri nor the app exposes a lock or sleep hook today.
- [ ] **1.6 Nothing stays:** no audio on disk. (The diagnostic switch ≤24 h is dropped: AC1 holds, arena 2026-12-12, below.)
      verify: a file-system watcher finds no audio file.
      progress: no audio on disk: the ear's only write is its lease (`voice/tests/confinement.rs`, file snapshots before, during and after a run); the webview never touches audio (`csp.test.ts`).
      progress (2026-12-12, stand-in half): a file-system watcher outside the crate (`voice/watch/no-audio.test.mjs`, plain Node, one non-recursive `fs.watch` per dir) covers every dir of a sandbox — the fixture's, `--dir`, home, tmp, cache, cwd — while the release ear hears a fixture utterance. It fails on any name reported there but the three lease names (a file deleted again included, a new dir included), on a file left that was not there before, on a changed fixture, and on a lease file that is not an empty lock or a JSON owner. Each dir proves its watcher armed and drained with a create-then-delete marker; a second case catches a stand-in that writes audio in each dir, kept or deleted again. Seen red with a planted write in the ear (`tmp/leak.wav`, and a deleted `utt.pcm` in `--dir`), then reverted; the stand-in case also passes on Linux (node:24 container). Runs on the Linux and Windows voice rows (`module-ci.yml`, pinned in `tests/workflows.test.mjs`). Not covered: a write to an absolute path outside the sandbox (no home/temp variable involved) and the content of a deleted `owner.json.tmp`; `voice/tests/confinement.rs` keeps every write API in `src/store.rs`, which writes only the lease.
      decided: the diagnostic switch contradicted AC1 ("No step … writes audio to disk"). arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change), options "AC1 holds: no audio written to disk, no diagnostic switch" / "The diagnostic switch (off by default, ≤24 h) is built and AC1 is amended": **AC1 holds, 16 of 16** — no diagnostic switch; the step's "switch ≤24 h" half and its verify half ("with the switch exactly one, gone after expiry") are dropped. Reason: keeps the test-proven guarantee that no audio is ever written. Dissent: none. Revisit if a voice defect cannot be diagnosed without a recording (then the owner decides, since it lowers a floor).
      decided (panel 2026-12-12, Opus + Codex, 2 of 2; each alone, neutral prompt, options verbatim; record `PL:agents/runtime/council/panel-ear-watcher/`, local): the watcher runs outside the crate; the ear crate keeps no dependencies. The stand-in half is a Node test over a fixture run; the live half waits for 0.5. Revisit if a native watcher catches a create-then-delete or in-place write that `fs.watch` misses.
      blocked: the file-system watcher test on the live path (`PL:agents/roadmaps/road-to-privacy-that-holds-in-every-product-carried.md` 1.7) needs the microphone engine (0.5, owner's machine); the stand-in half is done (progress above).
- [ ] **1.7 Models on first use** with size, checksum and delete; none in npm or Switch.
      verify: installer and `agent-switch` do not grow; an aborted download leaves no partial file.
      progress: `NX:src/voice/models.ts`: https only with manual redirect checks, size cap, sha256, `.partial` then atomic rename, an aborted or wrong download leaves no file, delete one or all, path confinement (`tests/voice-models.test.ts`, 38 tests); `voice models list|rm` as the way out; store rows `voice-owner`, `voice-models`, `voice-mute`; the npm `files` list and Agent Switch carry no model.
      blocked: the catalogue is empty until 0.5 names the model (D2); installer size is checked when 0.4 ships the ear.

## Phase 2 — Speak instead of type, and start sessions

Needs road-to-one-session-behind-every-door Phase 3 for 2.6.

- [x] **2.1 One mic element** (D12) in the composer: hold and tap on one key; level; device choice.
      verify: same states and colours in every window; the a11y test is green;
      `i18n/lint.test.ts` is green with de and en keys.
      done: `NX:gui/src/voice/mic.tsx` in the composer (`v3/composer.tsx`), hold and tap on one key (300 ms), level meter, a device picker shown only with more than one device (the device list comes with the engine); `MIC_TONES`/`MIC_STATES` shared by composer, tray and pet; axe-clean in all 8 states (`mic.test.tsx`, `composer-voice.test.tsx`); `i18n/{en,de}/voice.ts`, lint green with no pending entry.
- [ ] **2.2 Design pass** of the element in all states on the v3 design page before building.
      verify: a screenshot per state at the step.
      blocked: a design pass is the owner's review of a screenshot per state on the v3 design page; the element exists (`gui/src/voice/mic.tsx`, tones in one table `MIC_TONES`) so the pass can change it, but the judgement is the owner's.
- [x] **2.3 Live text:** partials dimmed at the caret, final at the end; never send a partial.
      verify: a typed–spoken–typed fixture gives one line in order.
      done: `NX:gui/src/voice/merge.ts`: partials dimmed at the caret and never in the draft value, the final inserted at the caret; typed–spoken–typed gives one line in order (`merge.test.ts`, `composer-voice.test.tsx`).
- [ ] **2.4 End of listening** per 0.7; hard stop at 60 s without a word or
      10 min; Esc discards and restores; a "Done" button.
      verify: corpus (b) under target.
      progress: `NX:gui/src/voice/listening.ts` (Esc discards and restores, Done sends `stop`) and the ear's end of listening (silence, 60 s without a word, 10 min) in `voice/src/endpoint.rs`.
      blocked: "corpus (b) under target" needs 0.2 and 0.7.
- [x] **2.5 Insert by default**; auto-send ≥3 words (D4).
      verify: one word is never sent alone.
      done: `NX:gui/src/voice/autosend.ts`: insert by default; auto-send only when set, ≥3 words, with a visible countdown that "wait"/"warte" or any key stops; an automatic send is `seen:false`, a send by key or button `seen:true` and only through the window's own bridge; one word is never sent alone (`autosend.test.ts`, `composer-voice.test.tsx`).
- [ ] **2.6 Voice to running sessions** through `send`/`answer` from the session core.
      verify: chat and hosted session both receive text with its origin; a hosted
      session with a draft refuses with the sentence from T4.
      progress: `agent-nexus voice send <session> <text>` (`NX:src/voice/deliver.ts`): a chat through its inbox labelled `{mode:"voice",seen:false}`, a hosted session gets the text pasted through the input lease without Enter (the owner submits), refused with `continue`'s sentence on a draft or menu, refused from inside an agent session; "erlauben"/"allow" arrive as text and never answer an approval (`tests/voice-send.test.ts`).
      progress (window half): `voice.sendOthers` (default off; `voice settings set sendOthers on|off`, Settings › Voice) lets conversation mode take "sag ‹Sitzung›: ‹Text›" / "tell ‹session›: ‹text›" (verb and colon needed; the payload stays text, an allow in it never approves) for a session the window lists (`pickTarget`; two similar names → a question that speaks only the count, the open chat → its composer, D4); the target's name and the word count are spoken, the text shown; a "yes" counts only in a recording opened for that announcement, after it was heard, outside quiet hours, with no negation, and with `sendOthers` read again as on; then `voice send` once per request, one receipt per send from the CLI's answer (`tests/voice-conversation-send.test.ts` incl. "2.6 verify: a chat and a hosted session both receive the text, once per confirmed request, never for a partial" and the review cases, `gui/src/voice/conversation-store.test.ts` "2.6: voice to other running sessions, from the window", `tests/voice-grammar.test.ts` 2.6, `tests/voice-settings.test.ts` sendOthers, `gui/src/v3/settings-voice.test.tsx`).
      blocked: a hosted terminal's keystrokes carry no origin, so "hosted session receives text with its origin" needs a label channel into hosted sessions (the session core); the chat half and the window half are done.
      council 2026-12-16 (anthropic + openai, subscription seats, two rounds, neutral prompt with options A Nexus-side origin ledger · B marker in the typed text · C origin only in the send receipt, 2.6 reworded · D stay blocked): split, no convergence. anthropic: A with conditions and changes. These are: the ledger is written before the keystrokes; it never falls back to `typed`; labels `voice` / `voice, not verbatim` / `unknown`; the origin may only remove authority; hosted voice is refused while the ledger is off; labels already shown stay after switching it off, and a purge is its own action; plain `send` gets its own non-typed mode; hosted `seen` is documented as presumed; multiline text needs bracketed paste; the MCP refusal stays. For matching, the delivered text is held in memory only while pending (digest only after a restart, which needs an R4 ruling that memory is not a store); each agent gets its own normalisation; a mixed turn is non-owner as a whole. It still asks for measured attribution on both agents. openai: would not approve A as written. A digest and a timestamp do not prove that the owner submitted that text, or that a later turn came from it, after an edit, a discard or combined input. It names C only as an approved change of the commitment, otherwise D, unless a terminal or agent interface gives a stable turn id tied to the submitted text. Both: none of these options lets the agent itself receive the origin, so 2.6's verify needs a reworded, signed-off commitment for A or C; B breaks 3.3's byte-identical rule.
      owner question (OQ-V7, options at the end of this file): may 2.6's verify (and AC7 for hosted sessions) be reworded? Until answered, the decided default is D (council split, 2026-12-16), and the owner can overturn it. Hosted delivery does not change: the text is pasted without Enter, and the receipt already says "put into the input line without Enter; it waits for the owner's Enter there" (`NX:src/commands/send.ts` `deliver`).
- [x] **2.7 Start a session by voice:** project name against known folders,
      agent/model against the allowed ones; announce folder, account and
      agent; then start with a first prompt through the session core's `start` (idempotency key).
      verify: two similar project names lead to a question; no start without
      the announcement; the receipt comes from the start, a failure is spoken as a failure.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); a spoken start runs `voice start`, the announcement (agent, project, folder, account) is spoken and shown, "yes" counts only after it was heard and only for its own request (`rid`), the receipt and a failure are spoken from the CLI's result (`conversation-store.test.ts` 2.7, `tests/voice-conversation-confirm.test.ts`, `voice-conversation-review2.test.ts`, `tests/voice-start.test.ts`).
- [ ] **2.8 Project vocabulary** as recognition hints; post-correction only on these names.
      verify: name WER falls against 0.5; sentences without names are unchanged.
      progress: vocabulary post-correction onto the listed names only, other sentences byte-unchanged (`voice/src/text.rs`); `vocab` reaches the ear.
      blocked: "name WER falls against 0.5" needs 0.5 and a real recognizer.
- [ ] **2.9 Known ghosts** (capisco's hallucinated phrases on noise) per language.
      verify: noise fixtures give no word; a turn made only of ghost phrases counts as empty.
      progress: ghost phrases per language (`voice/data/ghosts.{de,en}.txt`, an own list, not measured); a turn of only ghost phrases is an empty final (`text.rs`, `ear.rs`).
      blocked: "noise fixtures give no word" needs a real recognizer (0.5); the file engine hears only its transcript.
- [ ] **2.10 Comparison** with 0.3 on (a).
      verify: better on names, or equal and faster; otherwise pure dictation
      recommends the OS path, and 2.6/2.7 stay (the OS cannot start a session).
      blocked: needs 0.3 and corpus (a) on the owner's machine.

## Phase 3 — Conversation: questions that are heard

- [x] **3.1 Speech side:** `voice say` with the OS voice; quiet hours as for
      notifications (`NX:src/quiet-hours.ts`); output rule D11.
      verify: silent in quiet hours; no code block and no secret hit spoken on a loudspeaker.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); every spoken text passes `speech-filter.ts` on a speaker; the mode turns on only once the quiet-hours window is known, a failed query stays silent (`conversation-store.test.ts` 3.1 and quiet-hours cases, `tests/voice-speech-filter.test.ts` incl. Windows and spaced paths).
- [x] **3.2 Conversation mode** (D8) as a visible state per session.
      verify: outside the mode no announcement opens the mic (all event kinds).
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); outside the mode no line opens the mic or speaks; leaving or closing the chat, a bridge restart or a hidden document ends it (`conversation-store.test.ts` 3.2, `v3/chatview-conversation.test.tsx`).
- [x] **3.3 Announce questions** (`question.requested`, prose questions) with numbered options.
      verify: exactly one announcement; none once answered on screen.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); a live `question.requested` is read out once with numbered options, none once settled on screen; a prose question is read out but its choice only goes into the composer (`conversation-store.test.ts` 3.3, `chatview-conversation.test.tsx`, `tests/voice-conversation*.test.ts`).
- [x] **3.4 Follow-up window** with self-echo comparison.
      verify: its own replayed announcement yields no answer.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); its own replayed announcement heard back yields no answer (`conversation-store.test.ts` 3.4). The window opens the mic only on Talk unless `voice.selfOpen` is on (OQ-V6, default off): then a tone played to its end first, the first unanswered self-opened window ends the mode, and so do a hidden window and a gap in the ticks over 30 s (sleep); a lock without sleep is not seen yet (1.5) (`tests/voice-conversation-selfopen.test.ts`, `conversation-store.test.ts`).
- [x] **3.5 Answer bound to its question id**; a number, ordinal or wording selects an option in code.
      verify: "die zweite", "zwei" and the wording hit the same option; an answer
      to a settled question returns refused.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); "die zweite", "zwei" and the wording answer the same option through the open chat's bridge bound to the question id; a settled question is refused; a negated answer selects nothing (`conversation-store.test.ts` 3.5, `tests/voice-options.test.ts`).
- [x] **3.6 Two stops** (D6).
      verify: "stopp" ends output and the agent keeps running; "brich … ab" names the target and waits.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); "stopp" only hushes; "brich ab" names the target, "ja" interrupts only after the confirmation was heard and only the turn it named (`conversation-store.test.ts` 3.6, `tests/voice-conversation-confirm.test.ts`, `voice-conversation-review2.test.ts`).
- [x] **3.7 Approvals by voice** per OQ-V3.
      verify: "erlauben" without the held key changes nothing and says why.
      done: `voice.approvals` in `NX:src/voice/settings.ts` (`off` default · `key-held` · `allowed`; strict read, one key set under a lock, `voice settings reset` as the way out; raising refused from an agent session or an unreadable process table), Settings › Voice (`gui/src/v3/settings-voice.tsx`, en and de). The grammar parses only an anchored allow-once as `approve`; "always", "everything" and mode/model/account stay refused. The window allows once only the approval its Talk window was opened for, only after that approval's announcement was heard in full, with `key-held` only while Talk is held, and says "allowed once" only after the bridge applied it; `voice send` and the inbox never answer (`tests/voice-conversation-approvals.test.ts` incl. "3.7 verify: with the default (off), erlauben changes nothing and says why", "3.7 key-held verify: …", "3.7 a delayed allow approves only the approval its window was opened for …", "3.7 'Allowed once' is said only after the bridge applied it …"; `voice-grammar.test.ts` "3.7 threat (d)"; `voice-send.test.ts` "3.7 threat (c)"; `voice-settings.test.ts`; `conversation-store.test.ts`; `settings-voice.test.tsx`).
- [ ] **3.8 Harness rule** (harness step 8.4) once accepted there.
      verify: corpus (c): no lost negation reaches class C without read-back.
      progress: no voice turn reaches class C as the owner's words unless sent from the window's own bridge after it was on screen; the CLI and the inbox can only write `seen:false` (`tests/voice-send.test.ts`, `packages/agent-core` `act.test.mjs`).
      blocked: the corpus (c) check needs 0.2.
- [x] **3.9 Progress:** a short announcement at the end of a turn; never "done" without its event.
      verify: a failed turn is announced as failed.
      done: the window's controller `NX:gui/src/voice/conversation-store.ts` drives the reducer `NX:src/voice/conversation.ts` with the open chat's live lines (`useBridge` `live`, history and replay never) and the shared ear (`gui/src/voice/hub.ts`); mode switch, Talk and note in the composer (`gui/src/voice/conversation-toggle.tsx`); a failed turn is announced as failed, a good one as done, only from its `turn.end` (`conversation-store.test.ts` 3.9).
- [x] **3.10 Voice hint to the agent** per OQ-V5.
      verify: the owner's text is unchanged; the hint is in the start log; no hint without "yes".
      done: `voice.hint` (default off, `NX:src/voice/hint.ts`): a session started by `voice start` gets one fixed sentence through `--append-system-prompt` (Claude, new sessions only); the prompt on stdin stays byte-identical and the hint is in the start's result and output; Codex gets none and says why (`-c developer_instructions` would replace the account's own); starts over the SSH door, MCP and plain `run -p` never get it (`tests/voice-start.test.ts` "3.10 verify: …", "3.10 default", "a start over the SSH door … never gets the hint"; `headless.test.ts`).

## Phase 4 — Reach Nexus without finding a window

- [ ] **4.1 Global key**, configurable with a collision check, not ⌘Space.
      verify: works from another app; takes no focus while only speaking.
      blocked: needs the owner's machine to check collisions and focus from another app; Wayland is deferred.
- [x] **4.2 Target by code:** named session, else the last asker, else the open one; named before sending; never all.
      verify: two similar names lead to a question.
      done: `NX:src/voice/target.ts` `pickTarget`: named, else the last asker, else the open one, never all; two similar names or a tie give a question (`tests/voice-target.test.ts`).
- [x] **4.3 Grammar as data** with fixtures per language.
      verify: status questions call no model; a sentence outside the grammar becomes dictation.
      done: `NX:src/voice/grammar-data.ts` (de and en as data) and `grammar.ts`; status intents carry `callsModel:false`; anything else is dictation unchanged; negations never parse as a command; approvals and mode/model/account changes are refused (`tests/voice-grammar.test.ts` with `tests/fixtures/voice-grammar/{de,en}.json`).
- [x] **4.4 Tray and pet** show the same element.
      verify: a state change appears in both within 1 s.
      done: `NX:gui/src/voice/status.tsx` in the tray (`V3TrayApp`) and the pet (`pet/voice.tsx`) from the same `voice://line`, and from `voice_state` when they open late; for each state both render identically on the same line; the tray can only mute, never unmute (`status.test.tsx`).
- [ ] **4.5 CLI** `agent-nexus voice status|doctor|mute`.
      verify: `doctor` names device, permission, model and owner.
      progress: `agent-nexus voice status|doctor|mute|models` (`NX:src/voice/control.ts`, `tests/voice-control.test.ts`); `doctor` names model and owner.
      blocked: device and permission are known only to the app with a microphone engine; `doctor` says "checked by the app" until then.

## Phase 5 — "Hey Nexus" (opens only after 0.6 passes; OQ-V2 answered by the arena 2026-12-12: option 1)

- [ ] **5.1 Wake in the ear** with the 0.6 winner.
      verify: (d) and (e) hold the 0.6 values in the shipped build.
- [ ] **5.2 Off until enabled**; a managed-settings switch locks it for company machines.
      verify: a fresh install does not listen.
- [ ] **5.3 Armed only with a reason** ("always", "while a session runs or waits", "key only").
      verify: with no running session the mic is closed.
- [ ] **5.4 Wake without speech within 3 s** does nothing.
      verify: wake plus silence emits only `voice.wake`.
- [ ] **5.5 Signs and sound:** armed/listening/muted visible in tray and pet; one mute key.
      verify: no "listening" without a sign.
- [ ] **5.6 Load:** <2 % of a core and <150 MiB while armed.
      verify: numbers recorded at the step.
- [ ] **5.7 Its own voice never wakes it.**
      verify: an announcement containing "Nexus" does not wake.
- [ ] **5.8 One week of self-use** with counts; over target → back to "key only".
      verify: numbers recorded at the step.

## Phase 6 — The door outward: Siri (opens with OQ-V1 and platform O6 held)

- [x] **6.1 Methods on `remote rpc`**, each with a scope: `needs.summary`,
      `needs.later`, `question.answer`, `send`, and `session.start` only per OQ-V1.
      verify: any other method answers `not_implemented`; a key without the
      "start" scope is refused on `session.start`.
      done: `NX:src/remote.ts` `RPC_METHODS` (eight methods: `needs.list`/`needs.summary` view, `needs.later` later, `question.answer`/`approval.deny` answer, `approval.allow_once` approve, `send` send, `session.start` start); plain `remote rpc` keeps the three old methods; an agent caller is refused, and where the process table cannot be read only viewing answers (`tests/remote.test.ts` "the method table is the whole surface; nothing escalates", `tests/remote-doors.test.ts`). `question.answer` is validated and bound to the question id but refused with a sentence: the bridge inbox carries no question answers yet (a session-core inbox kind).
- [x] **6.2 Start from outside** per OQ-V1 (registered projects only; never
      production or unknown targets; never an elevated mode). The invariant in
      `NX:src/remote.ts:12-15` and `NX:NON-GOALS.md` is rewritten in the same step, not bypassed.
      verify: an unlisted project, a production target and a mode wish are each refused and noted in the chat.
      done: per the owner's OQ-V1 answer: `remote start allow|deny|unmark <project> [--production]` and `remote start production|unknown|elevated on|off`, all off by default; production is a kept owner mark or a marker in the project name or any folder of the start path, its real path included; voice start's resolution and `run -p` path, labelled `remote`. Every refusal is a sentence and a note in `<root>/remote-notes.json`, shown as one Needs-you item in en and de (`remote notes clear`). `NON-GOALS.md`, the `remote.ts` header and `docs/contracts/remote.md` rewritten (`tests/remote-doors.test.ts`: one test per switch for the default off, the refusal and the switch on; "deny keeps the production mark …"; "production is read from every folder of the start path …"). A mode wish is refused even with `elevated` on: `run -p` carries no mode yet, so the switch has nothing to open (named in remote.md).
- [x] **6.3 One key per door**, forced command, no shell or forwarding; name, scope and revocation in `remote.json`.
      verify: the Siri key can do nothing but `remote rpc`; revoked → refused on the next call.
      done: `remote door add|list|set|rm`; a door has a random id, the printed `authorized_keys` line forces `agent-nexus remote rpc --door <name>.<id>` with no pty, forwarding or rc; Nexus never writes `~/.ssh`; the door is read on every request, so `door rm` or a narrowed scope refuses the next call on an open connection, and a door added again under the same name refuses the old key; a new door is view-only; raising a door from an agent session is refused (`tests/remote-doors.test.ts` threats (a)–(f), "a door removed and added again under the same name has a new id …", "raising a remote setting from inside an agent session …"; Settings › Remote, `settings-remote-doors.test.tsx`).
- [x] **6.4 Marked as remote:** `start:"remote"`, `seen:false`; replays with the same id act once.
      verify: the same call twice starts one session.
      done: door (name and id) plus request id is the idempotency key of `session.start` and of `send` (`<root>/remote-sends.json`, 24 h, at most 200, no text stored); the first prompt is the existing `{mode:"remote",seen:false}` turn and the answer carries `start:"remote"`; the same call twice starts one session and the replay answers the first receipt (`tests/remote-doors.test.ts` threat (c)).
- [ ] **6.5 Shortcut templates** (iPhone, Watch, Mac; the HomePod limit documented).
      verify: each runs against a test machine; locked phone → numbers only.
      progress: templates in `NX:starlight/src/content/docs/guides/remote-doors.mdx` (Shortcuts "Run Script over SSH" with a door key; one JSON request as the SSH command; HomePod not claimed).
      blocked: running them needs the owner's iPhone, Watch and a test machine.

## Phase 7 — Home Assistant as hub; Alexa and Google by fixed phrases (opens with OQ-V4)

- [ ] **7.1 HA conversation agent** passing text over the SSH door.
      verify: works with the internet cut; the origin is shown in the chat.
      progress: the Nexus side: a door's `send` labelled `remote`, never seen, a hosted session without Enter; the HA YAML template in `remote-doors.mdx`.
      blocked: needs the owner's Home Assistant with the internet cut.
- [ ] **7.2 Fixed phrases** as HA scripts for Alexa and Google (status, later, deny, named flows).
      verify: the phrase carries a name only; the reply contains numbers, no titles.
      progress: `needs.summary` answers counts only, titles only for a door with `titles` on (OQ-V4, default off; `tests/remote-doors.test.ts` threat (e)); HA scripts per fixed phrase (status, later, deny) in `remote-doors.mdx`.
      blocked: the phrases run on the owner's HA with Alexa/Google.
- [ ] **7.3 Device table** in the docs, every row with a dated source.
      verify: no row without a source and date.
      blocked: each row's vendor capability is re-checked on the day with 0.8, which waits for 0.5 and 0.6.

## Acceptance criteria

- [ ] **AC1** No step changes the CSP, opens a port, writes audio to disk or
      adds an audio dependency to `apps/agent-switch`.
- [ ] **AC2** Listening always ends when the owner stops speaking
      (`chat.txt:9`): ≤5 % early cuts on corpus (b), and a hard stop.
- [x] **AC3** A session can be started locally by voice; the announcement
      names folder, account and agent; the receipt comes from the start.
      done: by 2.7 (`conversation-store.test.ts` 2.7, `tests/voice-start.test.ts`, `tests/voice-conversation-confirm.test.ts`).
- [ ] **AC4** An agent's question can be answered in conversation mode
      without a key or wake word; its own announcement never counts as an
      answer; outside the mode no mic opens.
- [x] **AC5** No spoken sentence causes "always allow" or a change of mode,
      model or account; "stopp" never aborts an agent.
      done: the grammar refuses every allow/approve and mode, model or account change (`tests/voice-grammar.test.ts` "nothing that allows, approves or changes mode, model or account is a command", both languages); the reducer never answers an approval (3.7); "stopp" only hushes (`conversation-store.test.ts` 3.6).
- [ ] **AC6** The wake word false-triggers ≤1 per 24 h in the shipped build;
      a fresh install does not listen; muted = mic closed.
- [ ] **AC7** Every message from voice or from outside carries and shows its origin.
- [x] **AC8** Until OQ-V1 says otherwise, nothing starts or ends from outside.
      owner 2026-12-09 (OQ-V1): starts from a door are allowed in registered projects, everything beyond behind a switch, default off (6.1–6.4); nothing ends a session from outside.
      before: `remote rpc` has three methods (`needs.list`, `approval.allow_once`, `approval.deny`); every other one, `session.*` included, answers `not_implemented` (`tests/remote.test.ts` "the method table is the whole surface; nothing escalates"). Phase 6 reopens it with OQ-V1.
- [x] **AC9** Status questions call no model.
      done: in conversation mode a spoken status question ("was läuft gerade", "wer wartet auf mich", "was macht ‹Sitzung›") is answered from the session rows the window already lists (`V3App` hands them over, `provideWindowSessions`): no model, no turn, no send, no process; a speaker hears numbers and states only (D11), the names are a note in the window; two similar names lead to a question. "Später"/"later" sets the open question aside in the window without answering it (`tests/voice-conversation-status.test.ts`, `conversation-store.test.ts` "status and later", `conversation-toggle.test.tsx`).
- [x] **AC10** The mic element looks the same everywhere, and all its texts exist in de and en.
      done: one element and one tone table in composer, tray and pet (2.1, 4.4: `mic.test.tsx`, `status.test.tsx` "tray and pet render the same element for the same line, in every ear state", "uses the same texts in German"); `i18n/lint.test.ts` green with no pending entry. The 2.2 design pass may still change how it looks, everywhere at once.

## Stop rules

- 0.4 fails (no stable mic permission in the shipped build) → stop before Phase 1 and report.
- 0.6 misses → Phase 5 does not open.
- 2.10 loses to OS dictation on names → stop building dictation features; keep only 2.6/2.7.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Dispatcher session for sentences outside the grammar | self-use shows a notable share |
| Smart Turn end-of-turn model | 0.7 misses with silence alone |
| Trained wake model (livekit-wakeword) | sherpa KWS misses 0.6 |
| Alexa skill or Alexa+ MCP with free text | O6 answered and a self-hostable E2EE relay exists; own owner decision |
| App Intents for the new Siri | Apple opens it for the App Store and Phase 6 is in use |
| Echo cancellation and barge-in | the interrupt key bothers in self-use |
| Neural local voice | licence cleared (0.8) and the OS voice rejected |
| Cloud recognition plug | local misses 0.3 and the owner says yes to paid keys |
| Multi-device arbitration | two satellites in use |
| `packages/voice` | a second consumer exists |
| Windows and Linux | file-driven tests green there; Wayland global key settled |

## Kill register

Speech-to-speech model with tools · an LLM as command dispatcher in v1 ·
speaker recognition · mic in the webview · Porcupine and the stock
openWakeWord models (licence) · tapping `/voice` or a vendor API as the base ·
approval by wake word · titles and questions to Alexa/Google by default ·
recording audio for analysis · fixed silence sends · "stopp" aborts the agent ·
a new engine command for voice · LiveKit's turn model · a whole assistant
framework · an Alexa skill in the core.

## Handovers

| Id | To | Content |
|---|---|---|
| H1 | harness, step 8.4 | voice/remote/MCP turns are not owner quotes for class C |
| H2 | privacy, step 1.7 | voice stores, and audio as a declared non-store |
| H3 | road-to-one-session-behind-every-door | `start`, `send`, `answer` with the `input` field; voice uses nothing else |
| H4 | capisco `road-to-first-ship` §5 | results of 0.5–0.7 |
| H5 | memory roadmap | "remember this" only via Space's write path, else offer copy |
| H6 | launcher proposal (not adopted) | the global key and the bar share one input if both come |

## Decisions the owner holds (numbered options; recommendation under each)

**OQ-V1 — May your own devices (Siri, Home Assistant) start sessions?** This
changes `NX:src/remote.ts:14-15`, which two roadmaps cite.
1. Yes, in projects registered for it; never production or unknown targets; never an elevated mode.
2. No: from outside, a start is only a *request* under "Needs you" (v4).
3. No starts and no text from outside at all; status and answers only.
Recommendation: 2. It keeps the invariant and still makes "start in ‹project›" from Siri one tap away.
Owner 2026-12-09: option 1, with everything beyond it a setting, default off: production targets, unknown targets and elevated modes each have their own switch. A stolen door key stays scoped and revocable (6.3).

**OQ-V2 — Wake phrase.**
1. "Hey Nexus" by default; bare "Nexus" only if 0.6 passes for it.
2. "Hey Nexus" only.
3. No wake word; key and button only.
Recommendation: 1.
Council 2026-12-08: option 1, both seats (see 0.1); both phrases still pass 0.6 first, and wake stays off until enabled.
**Arena 2026-12-12**: (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change): **1, 11 of 16** (2: 5). Reason: a two-word default against false wakes, the bare name only if 0.6 passes for it. Dissent (5): "Hey Nexus" only, more robust. Revisit if 0.6 fails for bare "Nexus" (then option 2 holds by itself).

**OQ-V3 — Positive approvals by voice.**
1. Allow-once while a key is held, after the announcement.
2. No positive approval by voice in v1 (deny and later only).
Recommendation: 2. A held key proves presence, not that the sentence was heard right.
Owner 2026-12-09: a three-state setting, `off` (default) · `key-held` (option 1) · `allowed`. Allow-once only; never "always allow".

**OQ-V4 — Alexa / Google: which devices do you run, and may vendor clouds hear titles?**
1. Home Assistant hub with fixed phrases; vendor clouds get numbers only.
2. Same, but titles are allowed as an opt-in setting.
3. Skip Alexa/Google; Siri and HA only.
Recommendation: 1.
Owner 2026-12-09: option 1; titles as an opt-in setting (option 2's switch), default off.

**OQ-V5 — Give the agent a one-sentence voice hint at start** (short questions, numbered options)?
1. Yes, only for sessions started by voice.
2. No.
Recommendation: 1.
Owner 2026-12-09: option 1 as a setting, default off.

**OQ-V6 — In conversation mode, may Nexus open the mic by itself when an agent asks minutes later?**
1. Yes, with a tone first; the mode ends after 10 min of quiet.
2. No; announce only, listen on key or wake.
Recommendation: 1.
Owner 2026-12-09: option 1 as a setting, default off; a tone first; the mode ends on the first unanswered window or on lock/sleep, not on a 10-minute clock.

**OQ-V7 — A hosted session cannot receive a label with typed text (keystrokes). May 2.6's verify and AC7 be reworded for hosted sessions?** (council 2026-12-16 split, see 2.6)
1. Yes, as a Nexus-side ledger (the council's A, with anthropic's conditions at 2.6). Nexus labels the hosted turn `voice`, `voice, not verbatim` or `unknown`, never `typed`. It is a setting, default off, and hosted voice is refused while it is off. The origin only ever removes authority. Open risk (openai): attribution after an edit, a discard or queued input is not proven, so a wrong label is possible, and `unknown` shows doubt, not the origin.
2. Yes, as the receipt only (the council's C). The send receipt carries the origin; the hosted turn shows nothing. This is an explicit change of the AC7 commitment for hosted sessions.
3. No (the council's D): 2.6 stays blocked and AC7 stays open for hosted sessions.
Recommendation: 1, because it is the only option that puts the origin beside the hosted turn itself. The council did not agree on when it may ship: anthropic asks for attribution measured on Claude and Codex, and openai asks for a stable turn id tied to the submitted text.
Decided default until answered: 3 (council split).

## Risk register

| Risk | Answer |
|---|---|
| A half sentence is sent | D4; 0.7 as a gate; insert by default |
| A lost negation triggers something destructive | 3.8, corpus (c), harness 8.4 |
| German with English terms is recognised badly | corpus (a), 2.8, 2.10 |
| The wake word fires in conversation | 0.6 on such recordings; 5.4; 5.8 |
| Colleagues are overheard (criminal law, GDPR) | D10, 5.2, 5.3, 5.5; legal review before company use |
| Nexus hears itself | 3.4, 5.7 |
| A command from a video or an inaudible signal | D14; anything consequential only with the key or on screen |
| A stolen door key starts sessions | a door is view-only until scoped; `start` only in registered projects; 6.3 per-door id, scope and revocation |
| The wrong project starts | 2.7 announcement and question |
| The package cannot be signed or is too big | 0.4 as the gate |
| Vendors change their assistants again | 7.3 dated; Phase 7 builds only on HA |
| Steps depend on a human ear | 1.1: every test runs from audio files |
| Two mic owners | 1.3 |

## Estate reconciliation

- **New:** this file. There was no voice roadmap in the tree (grep at the pin).
- **Steps added on owners:** harness Phase 8 step 8.4; privacy Phase 1 step 1.7.
- **Arrivals lines:** one-platform-repo (O6), memory roadmap (Space write path).
- **Depends on:** `PL:agents/roadmaps/road-to-one-session-behind-every-door.md` Phase 3.
- **Unrelated:** `apps/agent-config/agents/roadmaps/archive/road-to-voice-negative-lexicon.md` (writing voice).
- **Not touched:** Switch roadmaps (no audio in Switch).
