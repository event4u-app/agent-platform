---
complexity: structural
status: open
tree_pin: 08f5f49c7
---

# Roadmap: privacy that holds in every product

> **Source:** `agents/tmp.old/inbox-2026-12-c/` (owner transcript of
> 2026-12-02 with a three-step revision set and two further plans). Owner,
> 2026-12-02: "Was wichtig ist, Privacy. Mitarbeiter A darf nicht die
> Passwörter/Tokens von Mitarbeiter B haben oder seine privaten Nachrichten
> lesen können"; "Agent Platform und die Pakete sollten das Speichern
> orchestrieren und organisieren"; "strikte Trennungen zwischen privatem,
> Projekt-, Produkt- & Teamwissen"; Zugangsdaten "sollten geheim bleiben und
> nicht in das Gedächnis von AC, Space oder sonst was gelangen"
> (chat.txt:1077).
>
> **Pins:** `event4u-app/agent-platform` `main@08f5f49c7`. `PL:` prefixes
> `file:line` in this repository, `AC:` `apps/agent-config/`, `NX:`
> `apps/agent-nexus/`, `SW:` `apps/agent-switch/`. Every row of "What the tree
> says" was re-read at the pin. The supplied plans' outside sources were not
> re-read; no figure of theirs is used as a fact.
>
> **Arrivals:** 3 — `inbox-2026-12-d/m5` (2026-12-04): the clip store of
> `apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md`
> (1.6, 2.8); `inbox-2026-12-d/m6` (2026-12-04): the swarm store breaks T8
> (repair in `apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md`
> 1.1; 1.2 manifest); `inbox-2026-12-d/m7` (2026-12-04): stores that arrive
> with Nexus Voice and the MCP tiers (1.7).

> **State 2026-12-05:** every step that can run in this repository is done
> (branch `feat/road-to-privacy-that-holds-in-every-product`); the seven
> `[~]` steps wait on named triggers (AC's 6.2, Space, the clip, voice and MCP
> stores, a change in the AC repository). Findings that change retention
> rather than the guard moved to `road-to-stores-that-leave-with-their-owner.md`,
> done and archived the same day.

## Goal

Every product of the platform stores data only in places it has declared,
with a class and an owner, and the platform checks the declarations. No store
of any product takes a credential: each writer passes one guard that refuses
on a hit and refuses when the guard is missing. Person A's credentials,
private notes and messages are unreachable for person B through any product,
whether A and B work on separate machines, share a project, or share a cloud
host with separate accounts, each reaching it through their own SSH tunnel.
One operating-system account shared by both is out of scope: nothing a
product does can separate two people who are the same account.
Private, project, product and team knowledge each have their own home; who may
read is decided by the place, never by a field. What cannot be protected is
written down, not implied.

Space-specific rules are in `road-to-a-memory-that-travels-with-its-owner.md`
(D9-D12 there); this roadmap owns what holds for all products.

## Non-goals

- No privacy server, account system, policy engine, daemon or port (O6 of
  `road-to-one-platform-repo.md`).
- No password manager and no credential broker; logins stay where each
  provider keeps them (`NX:NON-GOALS.md:65-72`).
- No new secret scanner: AC's existing detector is the engine; the harness
  package owns it once it exists.
- No model judgment as the gate for secrets or privacy; the gate gives the
  same answer twice.
- No claim of secrecy against an agent with a shell in the same OS account, or
  against root.
- No claim to catch a credential without a recognisable format (a chosen
  password, an internal token with no pattern); the person stays responsible
  for those (council 2026-12-02, owner 2026-12-03).
- No edits inside `apps/agent-config/` from this repository before AC's 6.2
  (`PL:agents/roadmaps/road-to-agent-config-in-the-platform.md:290`); AC steps
  are filed in AC's roadmaps.
- No privacy control behind a paid tier (owner 2026-12-03, D6). A privacy
  control is store separation between people, credential refusal and errors
  that leak no secret; a later hosted service with its own running cost is not
  one and may be paid.

## What the tree says (verified at 08f5f49c7)

| # | Finding | Evidence |
|---|---|---|
| T1 | AC has one registry of 19 stores, each with a privacy class (`public`, `project`, `personal`, `secret`) and an owner; its own comment says a user-owned store never lives under a committed path; the check validates writers and owner values, not class against path. | `AC:src/config/source-registry.json:2`; `AC:src/scripts/check_source_registry.ts:3-8`, `:31` |
| T2 | AC holds two secret pattern sets: `secret_detector` (CI gate, chat-history redaction) and the privacy-floor scan used by the user-global observation writer and the retro preference path. | `AC:src/scripts/_lib/secret_detector.ts:1-12`; `AC:src/scripts/check_secret_leak.ts:3-13`; `AC:src/scripts/_lib/knowledge_global_redaction.ts:24-27`; `AC:src/scripts/_lib/user_global_observations.ts:274`; `AC:src/scripts/retro.ts:297` |
| T3 | AC writers that append to its stores with no scan: `memory_signal.ts`, `_lib/knowledge_events.ts` (via `emit_knowledge_event.ts`), `memory_learn_hook.ts`, `learning_sidecar.ts`. `memory_signal` refuses standing commands and injection phrases only. | `AC:src/scripts/memory_signal.ts:330-335`, `:396`; `AC:src/scripts/_lib/knowledge_events.ts:157`; `AC:src/scripts/memory_learn_hook.ts:215`, `:273-274`; `AC:src/scripts/learning_sidecar.ts:441-442` |
| T4 | Raw memory intake is ignored, curated memory is tracked; the move between them is the agent-run `/memory promote` command, which has no scan step. | `AC:src/config/gitignore-block.txt:77-81`; `git ls-files AC:agents/memory` (5 files); `AC:src/domains/meta/memory/promote/command.md` (0 hits for secret, redact, credential, scan) |
| T5 | `api_shape_learned` events store request and response schemas typed `unknown`, observed on a real call; the append validates shape, not content. | `AC:src/scripts/_lib/knowledge_events.ts:13`, `:44-45`, `:150-157` |
| T6 | AC reads the host's own memory with caps and symlink refusal but no scan. | `AC:src/scripts/_lib/host_memory_reader.ts:8-24` |
| T7 | AC's installer writes `.claude/settings.local.json`; neither AC's shipped ignore block nor this repository's `.gitignore` names that file. | `AC:src/scripts/install.ts:1962`; `AC:src/config/gitignore-block.txt:62`; `PL:.gitignore:43-46`, `:77` |
| T8 | Nexus stores no prompt or answer text (allowlist, strings capped at 512); it reads mail and keeps IMAP passwords and OAuth grants in the OS keychain. **Broken by PR #26:** `NX:src/swarms.ts:52` stores the full prompt, `:43` every comparison note (verified at `3039c6608`); repaired by `apps/agent-nexus/agents/roadmaps/road-to-a-swarm-judged-by-its-work.md` 1.1. | `NX:src/store/store.ts:14-16`, `:109`; `NX:src/mail/mailboxes.ts:9-10` |
| T9 | Switch never writes Claude Code's credential store outside `rebind`; on Linux and Windows the credential is a plaintext file in the profile's config dir; config export carries no credential by construction. | `SW:src/credentials.ts:1-20`; `SW:src/config-transfer.ts:1-25` |
| T10 | The knowledge-event consolidation clears every intake file on `--commit`, a separate run from the report; events appended in between are lost. The script is in no registry row and scans nothing. | `AC:src/scripts/consolidate_knowledge_events.ts:173-185`; `AC:src/scripts/_lib/knowledge_events.ts:161-169` |
| T11 | The privacy-floor gate prints the matched snippet in its summary; its denylist loader returns an empty list on a missing or invalid file. | `AC:src/scripts/_lib/knowledge_global_redaction.ts:83-86`, `:96-103` |
| T12 | The platform registers products in one file and checks boundaries over all of them; no product but AC declares its stores. | `PL:scripts/products.mjs`; `PL:scripts/check-boundaries.mjs` |

## Knowledge classes

| Class | Home | Who reads | Moves on |
|---|---|---|---|
| Credential | the provider's store or the OS keychain | whoever the provider lets | never into any row below; a row may name where one lives |
| Session-derived (one person's sessions, mail, chat) | that person's machine: ignored paths or the user home | that person | only by that person's release, after the guard |
| Private | that person's personal store (Space `items/`, AC user-global layer) | the OS account | release with a binding |
| Project | the repository, or a shared store bound to one project | the repository's or the store's readers | as the owning product decides |
| Product | a shared store bound to a product entry listing its projects | same | same |
| Team | a team store only (Space team vault) | its members on the Git host | stays |

Machine-derived knowledge (AC's generated files) belongs to Project and never
carries session-derived text into a tracked file.

## Decisions

| Id | Question | Answer |
|---|---|---|
| D1 | Who organises storing (chat.txt:1077)? | **The platform declares, each product enforces.** Every product ships a store manifest in AC's registry row shape (name, path, writer, readers, class, owner, delete path, guard); one platform check reads all manifests. AC's registry is its manifest until 6.2. No central store. |
| D2 | What separates A from B? | The OS account and the place. Each person's stores live under their home or in ignored paths; shared stores are separate Git repositories whose access the Git host decides. A store owned by `user` or classed `personal` or `secret` under a tracked path fails the check. |
| D3 | How do credentials stay out? | One guard before every write in every product, failing closed; values not stored where a name, a key or a type suffices; the Git host's push protection as a second net where the plan has it. One fixture corpus read by every product's test. |
| D4 | One engine or two? | One. AC's two pattern sets (T2) converge on `secret_detector` with the privacy floor's extra classes as rules; the harness package owns it after 6.2. |
| D5 | What is said about the rest? | Four limits in every product's docs: same-account shell, format-less passwords, pushed means rotated, push protection is plan-dependent and bypassable. |
| D6 | Paid tiers | **Answered, owner 2026-12-03: never paid, with a definition** (option 1). A privacy control is store separation between people, credential refusal and errors that leak no secret; each stays free in every tier. A later hosted service with its own running cost is not a privacy control and may be paid. `road-to-paid-that-takes-nothing-back.md` carries the line. Not chosen: free without a definition (binds every later hosted service), left open. Council 2026-12-02 proposed the definition. |
| D7 | A detected credential in a person's note: refuse or placeholder? | **Answered, owner 2026-12-02: refuse** (option 1). A person-facing write refuses and shows a masked preview; a placeholder only where an automated writer cannot refuse (hooks, see D9). Not chosen: always a placeholder (silently changes knowledge), warn only (stores the secret anyway). |
| D8 | May session-derived text be in a tracked file? | **Answered, council 2026-12-02: no automatic path.** Session-derived text reaches a tracked file only through that person's release after the guard, with a provenance mark; AC's generator, which has no release step, keeps it local. A plain "no" would contradict the class table. Both members agreed; two providers, local council record of 2026-12-02. |
| D9 | A guard hit on a hook write: silent or told? | **Answered, council 2026-12-02: told.** Once per session, store and category only, never the value, on a channel that reaches the person and not only the agent; a local counter keeps repeated hits visible. First check which channel AC's hook output reaches; if it reaches only the agent, a local status notice replaces it. Both members agreed; two providers, local council record of 2026-12-02. |

## Phase 0 — Count and contain

- [x] **0.1 D6-D9 answered by the owner.** D7 answered by the owner 2026-12-02 (refuse); D8 and D9 answered by the council 2026-12-02; D6 answered by the owner 2026-12-03 (never paid, with a definition).
      verify: date and wording per row.
- [x] **0.2 What is in the stores today.** On the maintainer's machine, AC's
      detector over every AC registry store, tracked `agents/memory` files,
      `.claude/` of three working repositories, Nexus' data dir and Switch's
      profile dirs except the credential files themselves.
      verify: hits per store and confidence in an evidence file, no value and
      no preview; a high-confidence hit in a tracked path is rotated before
      any other step; zero hits recorded as such and closes nothing.
      Done 2026-12-05, counts only (local evidence `agents/evidence/privacy-store-scan-2026-12-05.md`,
      engine `packages/secret-guard`): the tracked `AC:agents/memory` files and
      every AC store in this checkout have zero hits, so nothing tracked needs
      rotating first. Untracked: `vault/` holds entropy hits only; every
      vendor-rule hit in `capisco/.claude` sits in two worktrees' test
      fixtures; the profile config dirs (the providers' own transcripts) hold
      vendor-rule hits without a synthetic marker (for example AWS in 45
      files, OpenAI 42, Anthropic 32, GitHub 27), which may be credentials
      pasted into sessions; whether to rotate is the owner's call. False
      positives: the entropy rule makes up almost all high hits (1.1 M in
      3,747 transcript files), which is why automated writers redact rather
      than refuse (2.2).
- [x] **0.3 Store inventory per product:** every path Nexus, Switch, Space
      (when it exists) and the platform scripts write, with class and owner.
      Complete means found at run time too, not only in the code (council
      2026-12-02, owner 2026-12-03): per product, a typical run in a fresh
      home with a planted token, then the whole home and the temp directory
      searched for the token and for new files; this catches subprocesses
      (git, an agent CLI, an editor), libraries with their own cache or log,
      and run-time paths (temp, Electron profile, crash dumps).
      verify: one table per product in the evidence file; each path traced to
      a `file:line` writer or to the run that produced it; every file or token
      hit of the run-time sweep is in a table, and an unlisted hit fails.
      Done 2026-12-05: local evidence `agents/evidence/privacy-store-inventory-2026-12-05.md`
      (ignored; the manifests of 1.2 are its tracked form). Space does not
      exist yet. Sweep: every token and file hit maps to a row; one store the
      sweep cannot show is the short-lived `host/env/<uuid>.sh` (deleted by
      `NX:src/commands/launch.ts` before the run ends), traced in code.
      Findings, each carried into a row's note and into Phase 2: Switch keeps
      notice text unredacted (`SW:src/notifications.ts:56`); `import` copies
      `~/.claude` whole, settings `env` values included, into the profile;
      profile, pool and remote names are stored as typed and profile names
      become folder names; keychain entries, the shell rc line, the autostart
      plist, webview storage and `.pre-*` backups survive uninstall; Nexus'
      `vault/` and webview snapshot have no delete path.
- [x] **0.4 `.claude/settings.local.json` into this repository's
      `.gitignore` and the managed block**; AC's block via handover (P2.6).
      verify: `PL:tests/gitignore.test.mjs` asserts the line in root and
      every app block.

## Phase 1 — One registry check for every product (D1, D2)

- [x] **1.1 Manifest format** `docs/contracts/store-manifest.md`, AC's row
      shape plus a `guard` field (name of the guard or a written reason).
      verify: AC's 19 rows parse unchanged as fixtures.
      Done 2026-12-05: plus `root` (repo, home, app-data, temp, keychain,
      none) and `markers`; `tests/check-stores.test.mjs` parses AC's registry
      field for field.
- [x] **1.2 Manifests for Nexus and Switch** from 0.3, beside each product.
      Nexus manifest lists `swarms.json` (ids, shas, labels, choices; no text).
      verify: every path of 0.3 has a row.
      Done 2026-12-05: `NX:store-manifest.json` 125 rows, `SW:store-manifest.json`
      77 rows; two Nexus writers the inventory missed were added
      (`NX:src/replace.ts`). The `swarms.json` row states today's content
      (the full prompt, T8) until the swarm roadmap's 1.1 repairs it.
- [x] **1.3 `scripts/check-stores.mjs`** over all manifests: a `user`,
      `personal` or `secret` row under a path Git would track fails; a row
      without a guard or reason fails; a writer in `src` that writes under a
      declared root without being named fails (AC's existing rule, applied
      to every product).
      verify: one fixture row per failure; Nexus, Switch and Space (when it
      exists) green at the end of Phase 1, AC from 6.2 on (1.5); a planted unnamed writer in `NX:src` fails CI.
      Done 2026-12-05: also refuses a named guard no writer imports
      (`guard-not-wired`); a planted `NX:src/zz-sneak.ts` writing
      `pools.json` reported `writer-without-row`. AC is skipped by name.
- [x] **1.4 Register the check** in the release gate for every product.
      verify: `PL:scripts/release-gate.mjs` runs it; a red check blocks a
      release tag.
      Done 2026-12-05 where the tag is gated: `release-gate.mjs` only guards
      AC's dispatch workflows, so the check runs in `release.yml`'s resolve
      job before any installer is built, and in `ci.yml`'s platform job
      (`tests/workflows.test.mjs` pins both).
- [~] **1.5 AC under the check after its 6.2** (council 2026-12-02, owner
      2026-12-03): until AC's writer freeze (`road-to-agent-config-in-the-platform`
      6.2) AC is outside 1.3 by name, not by silence; right after it, AC's
      registry becomes its manifest and the check runs over it.
      verify: after 6.2, `check-stores` reads AC's manifest, AC is green, and
      the release gate of 1.4 covers AC.
      Deferred by its own condition: AC's 6.2 has not happened;
      `check-stores` names AC as outside.
- [~] **1.6 Clip store row (Nexus).** Declare the clip store of
      `apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md`
      (clips database, blobs, Drop contents, OCR text, marks) with class
      `personal`, owner `user`, home under the user's home, delete path, guard
      (`inbox-2026-12-d/m5`).
      verify: a planted clip-store path under a tracked folder fails the check.
      Deferred: the clip store does not exist in `NX:src` yet; trigger: the
      clip roadmap's store lands (`check-stores` refuses its writer until the
      row exists).
- [~] **1.7 Stores that arrive with Nexus Voice and the MCP tiers.** Register:
      the voice model directory (no user data); the opt-in diagnostic
      recording (one file, ≤24 h, off by default); the MCP call log (caller
      session, tool, tier, result — no arguments or contents by default); the
      start-receipt ledger. Raw audio is a declared non-store: the text secret
      guard does not claim to clean audio.
      verify: the registry check lists all four; a test that watches the file
      system during a voice run finds no audio file unless the switch is on.
      Arrivals: `inbox-2026-12-d/m7` (voice M-D12, 1.6, 1.8; MCP MC-D12).
      Deferred: no voice, MCP-tier or start-receipt store exists in `NX:src`
      yet; trigger: the first of them lands (`check-stores` refuses its writer
      until the row exists).

## Phase 2 — One guard, every writer (D3, D4)

- [x] **2.1 Shared fixture corpus** `tests/fixtures/secrets/`: provider
      tokens, PEM headers, DB URLs with user and password, a password as a
      command argument, a bearer header in a saved command, a split and an
      encoded value, plus clean look-alikes.
      verify: AC's detector test reads the same file (handover P2.6); each
      fixture is found at high confidence or listed by name in the limits
      file.
      Done 2026-12-05: `tests/fixtures/secrets/` (33 found, 15 clean, `limits.txt`);
      `packages/secret-guard` is a verbatim port of AC's detector (council
      2026-12-05, one seat: option 1), held equal to AC's copy by
      `tests/secret-guard-parity.test.mjs` until AC's 6.2, when AC reads the
      package and the corpus itself (2.6).
- [x] **2.2 Nexus writers through the guard:** store events, mail settings,
      council and live outputs Nexus writes.
      verify: a planted token in each writer's input is in no file under the
      Nexus data dir; guard removed → write refused; positive control.
      Done 2026-12-05: `NX:src/store-guard.ts` over the vendored
      `packages/secret-guard`. Person-facing writes (pool and profile names,
      remote bindings, mail logins, council inbox, run names, text
      attachments) refuse; automated writes (notifications, activity, debug
      log, hook events, session store, attention, bridge summaries, switch
      requests, swarms, briefs, the daemon's own lines) store the value
      redacted (D7, D9); the webview snapshot and slow cache skip a refused
      write. Reasons instead of a guard, each in the manifest: vault copies
      (hash-checked provider bytes), trash moves, PNG bytes, agent-config's
      spawn log (its stderr, written by the OS). Known gap: a Node crash trace
      still reaches the launchd-redirected `daemon.log`. Tests:
      `NX:tests/store-writers.test.ts` (22 writers × planted token, guard
      removed, positive control), `NX:gui/src/store-guard.test.ts`.
- [x] **2.3 Switch writers through the guard** except the provider's own
      credential path (T9).
      verify: as 2.2 for Switch's data dirs; `rebind` and import unchanged.
      Done 2026-12-05: pool and profile names refuse; notifications (stored
      verbatim before, 0.3 finding 1, now also 0600), activity, briefs,
      switch-request outcomes and the daemon's own lines are redacted;
      `rebind`, `import` and config transfer unchanged. Tests:
      `SW:tests/store-writers-guard.test.ts`.
- [x] **2.4 Safe errors and logs:** a guard hit or a redaction gate reports
      category and store, never the matched text (T11).
      verify: a planted token in an error path appears in no log, toast or
      telemetry line of any product.
      Done 2026-12-05: every refusal reads `write to <store> refused:
      <reason> (<categories>)`; the tests assert the planted value is in no
      such message, toast or CLI error. Open, carried to AC (2.6): the tail of
      agent-config's stderr travels unscanned into the app's spawn error.
- [~] **2.5 Space** meets 2.1-2.4 from its first contract (Space roadmap D9).
      verify: Space's suite reads the corpus; `check-stores` covers its
      manifest.
      Deferred: Space does not exist; trigger: its first contract.
- [~] **2.6 AC side, filed in AC's repository until 6.2** as AC roadmap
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
- [x] **2.7 Quarantine when the guard itself fails** (council 2026-12-02,
      owner 2026-12-03): when the guard crashes, is missing or refuses nearly
      everything, a product does not stop writing and does not write
      unguarded. Writes are held in a local intake that Git ignores, never in a
      tracked file or a shared store; the person sees that quarantine is on;
      re-arming the guard runs it over every held entry before anything leaves
      the intake. No setting switches the guard off. Applies to every product,
      Space included.
      verify: with the guard broken on purpose, a write lands only in the
      intake, nothing reaches a tracked file or shared store, the person is
      told; after repair a planted token in the intake is refused and clean
      entries go through.
      Done 2026-12-05 for automated writers: a missing or failing guard holds
      the write in `guard/quarantine/<product>/` (0600, local, never tracked),
      the person is told once, and `privacy rearm` runs the guard over every
      held entry (replays append stores, drops credentials, drops rewritten
      state as superseded). A person-facing write is refused with "the
      credential check is not working, so nothing was saved" instead of held:
      the person is present and can retry, and replaying a held name later
      would act on an answer they no longer see. No setting turns the guard
      off.
- [~] **2.8 Clip writers through the guard.** The clip ingest, OCR text of
      image clips and every send (host, model, agent) pass the guard; a hit is
      held in memory, never written, never sent. The interim pattern guard of
      the clip roadmap (seeded from `NX:gui/src/redact.ts:9-14`) is replaced
      by this guard when it lands (`inbox-2026-12-d/m5`).
      verify: the shared fixture corpus copied from a password manager leaves
      no byte in the clip store; guard removed → ingest refused.
      Deferred: the clip roadmap is not built; trigger: its ingest lands.

## Phase 3 — A cannot reach B through the products

- [x] **3.1 Two-person test matrix** with two isolated homes and synthetic
      canaries per person (token, private note, mail subject): every product
      alone and combined, in three setups: separate machines, a project both
      share (one remote), and one cloud host with separate accounts reached
      through each person's own SSH tunnel.
      verify: B's canaries are in no output, file, log, Git object or search
      result reachable from A's home; each test has a positive control and
      goes red when its guard is removed.
      Done 2026-12-05 in its local form: `tests/contract/privacy-two-person.test.mjs`
      (each product alone, both on one home, a project shared through a
      remote; positive and red controls; network blocked in every product
      process). The third setup, one cloud host with separate accounts over
      SSH tunnels, cannot run in CI; separate OS accounts are simulated by
      separate homes. No cross-person leak found.
- [x] **3.2 Session-derived text stays with its person** (D8): Nexus mail and
      chat text, AC's session reader, Space agent notes.
      verify: a canary line in a session is in no tracked file and no shared
      store after a full refresh in every product.
      Done 2026-12-05: `tests/contract/privacy-session-text.test.mjs`, every
      refresh command of both products plus one service round. Not reachable
      here: Nexus mail and bridge chat (live services), AC's session reader,
      Space notes.
- [x] **3.3 Profiles stay apart in Switch and Nexus:** two profiles on one
      machine with the same session id and working directory.
      verify: neither profile's credential, history or cache is read when the
      other is active; a switch during a run does not cross state.
      Done 2026-12-05: `tests/contract/privacy-profiles.test.mjs`, including a
      `use` during a run. Found and carried as two `todo` tests and
      `road-to-stores-that-leave-with-their-owner.md` F6: `sessions preview
      <id>` without `--from` reads the first profile holding the id, not the
      active one.
- [~] **3.4 Shared stores are the host's business:** the pilot guide states
      who has access (Git host), what a removed member keeps (the clone) and
      D5's limits.
      verify: two users on a local Git server: no access, no clone.
      Deferred: the pilot guide belongs to Space's team pilot (Space roadmap
      Phase 7, behind E12); trigger: that guide is written.

## Phase 4 — Visible

- [x] **4.1 `privacy status`** per product, read from its manifest: stores,
      class, owner, guard; no content, no paths with user names in shared
      output.
      verify: snapshot test per product; with a planted unguarded store the
      command names it.
      Done 2026-12-05: `privacy status [--json]` and `privacy rearm` in
      both products (`src/privacy-status.ts`, `src/commands/privacy.ts`);
      the manifest ships in each tarball (prepack checks it); a planted
      written row without a named guard is listed under "unguarded".
- [x] **4.2 Nexus shows the classes** of the stores it reads and which
      session-derived text it holds, every text through `t()`.
      verify: component test; i18n lint green.
      Done 2026-12-05: Settings › General › Stored data (`NX:gui/src/redesign/screens/settings/privacy.tsx`)
      reads `privacy status --json`: stores per class, stores that keep
      session text (manifest field `session_text`), guard hits, quarantine
      with a re-check; English and German.

## Acceptance criteria

- A planted credential in a format the detector recognises (the corpus of
  2.1) reaches no store, generated file, log or Git object of any product, each test with a positive control (Phase 2) (chat.txt:1077:
  "geheim bleiben und nicht in das Gedächnis von AC, Space oder sonst was").
- B's credentials, private notes and private messages are unreachable from
  A's account through the products' interfaces, in every product, combination
  and setup of 3.1 (separate machines, shared project, shared cloud host with
  separate accounts); one shared operating-system account is out of scope (3.1) ("Mitarbeiter A darf
  nicht …").
- Private, project, product and team knowledge each have one home per the
  class table; no store owned by a user or classed personal or secret sits on
  a tracked path (1.3) ("strikte Trennungen").
- Every product declares its stores and the platform checks them (Phase 1)
  ("Agent Platform und die Pakete sollten das Speichern orchestrieren").
- The four limits of D5 are in every product's docs.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| A credential broker for agent operations | a named operation the provider's own login cannot scope |
| OS sandbox or separate OS principal per agent | the harness roadmap's sandbox phase lands |
| Privacy Center page with delete and export | 4.1 in use and a named deletion request |
| Placeholders for personal data (names, clients) | AC's `later/road-to-placeholders-on-the-wire.md` leaves `later/` |
| Encryption at rest of a product's store | a named threat disk encryption and OS accounts do not cover |

## Handovers

| To | What |
|---|---|
| AC repository (until 6.2) | new roadmap per 2.6; `road-to-repo-knowledge-generated-not-written`: 3.2 as its consent-blocker answer; `road-to-a-learning-pipeline-that-yields-lessons`: T10 (consolidation drops events appended between report and commit) |
| `road-to-one-harness-under-every-product.md` | the detector and corpus as a harness part (D4); Phase 8 mail text is session-derived (3.2) |
| `road-to-a-memory-that-travels-with-its-owner.md` | Space's D9-D12 implement this roadmap's rules (2.5) |
| `road-to-paid-that-takes-nothing-back.md` | D6 |
| `road-to-agent-config-in-the-platform.md` | after 6.2, AC's registry becomes its manifest under 1.3 (step 1.5) |

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A password without format or keyword passes | a credential in a store | values not stored where a name or type suffices; host push protection; D5 stated; rotation first |
| The guard refuses honest text | people stop writing | 0.2 counts false positives first; per-line mark by a person; hits named |
| The guard itself breaks | every write stops, or someone switches it off | quarantine to a local ignored intake, re-check on re-arm, no off switch (2.7) |
| The guard slows hooks | every session pays | AC's step 2.6 measures; scan moves to consolidation, raw write stays in ignored intake |
| Two engines drift | one passes what the other stops | D4; one corpus read by every test |
| Manifests go stale | an undeclared store | 1.3 fails on an unnamed writer |
| Too much for one maintainer | nothing ships | Phase 0 and 2.6 first; Phases 3-4 after |
