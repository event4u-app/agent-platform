---
complexity: structural
status: open
---

# Roadmap: privacy that holds in every product — carried

> **Source:** `agents/roadmaps/archive/road-to-privacy-that-holds-in-every-product.md`.
> Every other step of that roadmap is done; these seven were deferred there,
> each behind its own trigger, and are carried here unchanged (owner,
> 2026-12-05). Step numbers, D- and T-references are the source's. Each step
> stays blocked until the trigger named in its last paragraph fires.

## Phase 1 — Stores that arrive later

- [ ] **1.5 AC under the check after its 6.2** (council 2026-12-02, owner
      2026-12-03): until AC's writer freeze (`road-to-agent-config-in-the-platform`
      6.2) AC is outside 1.3 by name, not by silence; right after it, AC's
      registry becomes its manifest and the check runs over it.
      verify: after 6.2, `check-stores` reads AC's manifest, AC is green, and
      the release gate of 1.4 covers AC.
      Deferred by its own condition: AC's 6.2 has not happened;
      `check-stores` names AC as outside.

- [x] **1.6 Clip store row (Nexus).** Declare the clip store of
      `apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md`
      (clips database, blobs, Drop contents, OCR text, marks) with class
      `personal`, owner `user`, home under the user's home, delete path, guard
      (`inbox-2026-12-d/m5`).
      verify: a planted clip-store path under a tracked folder fails the check.
      Deferred: the clip store does not exist in `NX:src` yet; trigger: the
      clip roadmap's store lands (`check-stores` refuses its writer until the
      row exists).
      done (2026-12-08): the store landed and `NX:store-manifest.json` carries
      the rows `clips`, `clips-db`, `clips-blobs`, `clips-settings` (personal,
      user, home, delete path `agent-nexus clip purge` / `uninstall --force`,
      guard). `tests/check-stores.test.mjs` "a planted clip-store path under a
      tracked folder fails the check" re-roots each real row to the repository:
      `tracked-private`, and passes once ignored; red with the tracked-path
      check neutralised.

- [ ] **1.7 Stores that arrive with Nexus Voice and the MCP tiers.** Register:
      the voice model directory (no user data); ~~the opt-in diagnostic
      recording (one file, ≤24 h, off by default)~~ (dropped: AC1 holds, arena 2026-12-12); the MCP call log (caller
      session, tool, tier, result — no arguments or contents by default); the
      start-receipt ledger. Raw audio is a declared non-store: the text secret
      guard does not claim to clean audio.
      verify: the registry check lists all three; a test that watches the file
      system during a voice run finds no audio file (there is no switch: AC1 holds, arena 2026-12-12).
      Arrivals: `inbox-2026-12-d/m7` (voice M-D12, 1.6, 1.8; MCP MC-D12).
      progress (2026-12-07): the two that exist are registered in
      `NX:store-manifest.json` — the MCP call log as `mcp-audit`
      (`.agent-switch/mcp/audit.jsonl`, writer `src/link/audit.ts`, no arguments
      or answers) and the start-receipt ledger as `mcp-starts`
      (`.agent-switch/mcp/act-starts.json`, writer `src/link/act.ts`, key hash
      only); `node scripts/check-stores.mjs` passes with both.
      progress (2026-12-09): the first Nexus Voice parts landed, not the live
      voice path (the model catalogue is still empty, `NX:src/voice/models.ts:40`,
      and the microphone engine waits on the voice roadmap's 0.5). The model
      directory is registered as `voice-models` (writer `src/voice/models.ts`).
      Partial evidence for the switch-off case, from the voice roadmap's 1.6:
      `NX:voice/tests/ear.rs` "the_ear_writes_nothing_but_its_lease" takes path
      snapshots of the scratch home before, during and after a run from a
      fixture file with the log speaker and allows only `owner.json`,
      `owner.lock` and the heartbeat's `owner.json.tmp`;
      `NX:voice/tests/confinement.rs` scans `voice/src` for a fixed list of
      Rust write APIs outside `store.rs` (1 + 4 tests green). Neither is a
      file-system watcher: a file created and removed between snapshots, a
      write into an existing file, or a raw `libc` write is not caught; the
      watcher test stays open with the live path.
      decided (arena 2026-12-12, voice roadmap 1.6; record
      `agents/runtime/council/arena-2026-12-12/`, local): AC1 holds, 16 of 16 — there is no opt-in
      diagnostic recording, so it gets no row and the watch test has no switch-on half.
      blocked: the file-system watcher test on the live voice path needs the microphone engine
      (voice roadmap 0.5) and the owner's machine. Revisit if the owner allows a recording after
      all: its row is added in the same change as its first writer (`check-stores` matches
      writers by markers of existing rows, so a new path is not refused by itself).
      progress (2026-12-12): the registry half holds — `tests/check-stores.test.mjs` "privacy 1.7" asserts the
      three rows (`voice-models`, `mcp-audit`, `mcp-starts`), each with its `delete_path`, and that no row holds
      audio. The watcher half also needs a watcher the ear crate can use: `NX:voice/Cargo.toml` has no
      dependencies and no watcher crate is in its lock or available offline, so the test takes either a
      dev-dependency (supply-chain intake, owner question) or per-OS FFI (FSEvents, inotify,
      ReadDirectoryChangesW).
      decided (panel 2026-12-12, voice roadmap 1.6, Opus + Codex, 2 of 2): the watcher runs outside the
      crate; the ear crate keeps no dependencies — so neither a dev-dependency nor FFI is needed.
      progress (2026-12-12, stand-in half): `NX:voice/watch/no-audio.test.mjs` watches every dir of a
      sandbox (fixture, `--dir`, home, tmp, cache, cwd) with one `fs.watch` each while the release ear
      hears a fixture utterance, and fails on any name but the lease — a file created and deleted again
      included; it runs on the Linux and Windows voice rows (`.github/workflows/module-ci.yml`). Seen red with
      a planted write in the ear. The live-path half stays blocked (above).

## Phase 2 — Writers that arrive later

- [x] **2.5 Space** meets 2.1-2.4 from its first contract (Space roadmap D9).
      verify: Space's suite reads the corpus; `check-stores` covers its
      manifest.
      Deferred: Space does not exist; trigger: its first contract.
      done (2026-12-11): the trigger fired (`apps/agent-space` exists); the
      verify line holds. Corpus (2.1): `apps/agent-space/tests/guard.test.ts`
      loads `tests/fixtures/secrets/corpus.mjs` and `limits.txt` ("the corpus
      is AC's shared one and not empty"), with one `clean/<name>` test per
      clean fixture and one `found/<name>` test per found fixture not named in
      `limits.txt`. Manifest: `scripts/products.mjs` lists agent-space and
      `node scripts/check-stores.mjs` reads `apps/agent-space/store-manifest.json`
      green (`tests/check-stores.test.mjs` 18/18).
      Writers (2.2 for Space): every row's writer calls `writeGuarded` or
      `guardCheck` (`apps/agent-space/src/store.ts:55,162,170`,
      `src/interview.ts:142`, `src/vault.ts:74`, `src/hand.ts:314,350,365`,
      `src/settings.ts:91`; the vault's `git init` row carries a reason).
      Planted-token tests with the real guard: items (`found/<name>: add
      refuses with exit 4 and the token rests nowhere`, git objects included,
      positive control), shared (new: "a token in a shared/ entry is refused
      under its own store name and rests nowhere"; red with both shared guard
      calls neutralised; one removed alone is still caught by the other, since
      the draft check at `store.ts:162` precedes the write), index
      (`interview.test.ts` "an answers file with a credential is refused
      before anything is written"), hand copy (`hand.test.ts` "a guard hit is
      shown masked in the preview and refuses the hand (exit 4)", "a guard
      hit only in a header field the copy leaves out refuses before the copy
      lands"), agent notes over MCP (`mcp.test.ts` "a planted token in an
      agent note is refused; the answer names rule and line, never the
      value"). Weaker, named as such: vault meta (`hardening.test.ts` "vault
      add runs the guard over vault.json before anything is created") uses a
      refusing stub guard; the hand receipt (`hand.ts:314`) is only reached
      after the copy passed the same guard; settings take a closed vocabulary
      (`mcp.test.ts` "settings: … unknown keys and values are refused"), so no
      token test reaches their guard. Guard removed → refused: "a missing or
      throwing guard refuses the write" (now over `space.items` and
      `space.shared`, and `addEntry` into shared without a guard).
      Safe errors (2.4): the items, shared, index and MCP refusal tests assert
      the value is in no output stream of the refusal (index's stdout/stderr
      check added here); the hand tests check stderr. Runs: Space guard,
      hand, interview, hardening, mcp files green (guard+interview 50/50 after
      the additions). Review: two Codex read-only passes; their findings
      (overstated coverage, a loose reason match) are folded into this
      paragraph or the tests, which now pin store name and reason.

- [ ] **2.6 AC side, filed in AC's repository until 6.2** as AC roadmap
      `road-to-no-credential-in-any-store` (name proposed): the guard in front
      of T3's writers; a scan step in `/memory promote` before a record
      enters a tracked file (T4), blocking on high and medium; key names and
      types only for `api_shape_learned` (T5); scan on read of host memory
      (T6); `.claude/settings.local.json` in the shipped block (T7); one
      engine (D4); the registry check of Phase 1 applied to AC's own rows;
      cost of the guard on the hook path.
      verify: AC's roadmap exists with these steps; after 6.2 the platform
      check covers AC's manifest and AC's suite carries a planted-token
      fixture per writer.
      Deferred: a change in the separate `event4u-app/agent-config`
      repository, outside this repository's PRs; trigger: the owner files it
      there, or AC's 6.2 brings AC into this repository. Add to its list: the
      stderr tail of `ui:serve` that both apps show on a failed start.

- [x] **2.8 Clip writers through the guard.** The clip ingest, OCR text of
      image clips and every send (host, model, agent) pass the guard; a hit is
      held in memory, never written, never sent. The interim pattern guard of
      the clip roadmap (seeded from `NX:gui/src/redact.ts:9-14`) is replaced
      by this guard when it lands (`inbox-2026-12-d/m5`).
      verify: the shared fixture corpus copied from a password manager leaves
      no byte in the clip store; guard removed → ingest refused.
      Deferred: the clip roadmap is not built; trigger: its ingest lands.
      done (2026-12-08): ingest (`clip add`, MCP `clip_add`, marks) runs
      `guardWrite("nexus.clips")` fail-closed (`NX:src/clips/store.ts`
      `requireGuard`); `NX:tests/clips-guard.test.ts` proves the shared
      `found/` corpus and a password-manager copy leave no byte on disk, and
      "the guard fails closed: missing or throwing, every add is refused".
      Fixed here, test first: collection names were stored unguarded ("a
      credential as a collection name is refused…", "a missing guard refuses a
      collection name too"), and so were aliases ("a credential as an alias is
      refused…", "a missing guard refuses an alias too"); a text clip is also
      checked with control characters removed, so a token split by ESC is
      refused at add ("a credential split by a control character is refused at
      add…"). The one send, `clip paste --into` (host), now checks again on the
      way out, on exactly the text the terminal gets (`pasteText`, shared with
      `NX:src/host/lease.ts`; `ClipStore.checkOutgoing`), so a clip kept before
      a pattern update is not sent (`NX:tests/clips-cli.test.ts` "paste: a kept
      clip the guard refuses now…", red with the check removed; "paste: a
      credential split by ESC is checked as the terminal would get it…"). No
      model or agent send of clip text exists (the MCP clips group is
      `clip_add` only); no OCR exists yet; clips never used the interim
      `redact.ts` pattern guard. A future OCR text or send goes through
      `checkTexts` / `checkOutgoing` the same way. `clip get`, `stack next` and
      `transform` print to the caller's stdout unchecked again: that belongs
      to the "may agents read clips" question (one-bar O8: arena 2026-12-12, never — `clip_add` only),
      not to this step.

## Phase 3 — Shared stores

- [ ] **3.4 Shared stores are the host's business:** the pilot guide states
      who has access (Git host), what a removed member keeps (the clone) and
      D5's limits.
      verify: two users on a local Git server: no access, no clone.
      Deferred: the pilot guide belongs to Space's team pilot (Space roadmap
      Phase 7, behind E12); trigger: that guide is written.
