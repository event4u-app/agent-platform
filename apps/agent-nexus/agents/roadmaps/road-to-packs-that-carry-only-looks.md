---
complexity: structural
status: open
tree_pin: 085ea0bb8
origin: analyze:inbox
relates:
  - slug: road-to-boards-that-show-what-the-run-recorded
    relation: receives-from
    note: "Its old step 4.3 (figure and theme packs from a folder) lives here, with a way out."
  - slug: road-to-skins-that-change-the-look-not-the-meaning
    relation: shares
    note: "Parked in later/. Its D2 'built-in skins load through the same loader a pack would use' is this file's Phase 1 loader."
---

# Road to packs that carry only looks

> **Source:** `agents/tmp.old/inbox-2026-12-vz/` (same round as
> `road-to-boards-that-show-what-the-run-recorded`). Owner, 2026-12-01 (`chat.txt:1163`):
> "Wir könnten diese Darstellung ja als eine Art Modul-Plugin-System bauen. 2d ist der
> Standard. Nichts besonderes. Aber als Plugins kann man dann 3d oder andere Darstellungen
> einbinden. Diese kann man direkt über unser Repo, andere URL's/Repos (die man gegen einen
> Backlink bei uns per PR verlinken kann) oder als Zip-Datei hochladen kann einbinden. […]
> das sollten wir von vornherein auch bedenken, einplanen". <!-- md-language-check: ignore -->
> Six days later the owner asked not to waste time and to step back when something gets
> worse; which of the two sets the schedule is O-B in the boards roadmap. The latest
> proposal in the round deferred all of it by trigger without asking — an owner demand is
> not declined that way, so it is planned here and the schedule is put to the owner.
>
> `NX:` = `apps/agent-nexus/`, `PL:` = repo root. Verified at `085ea0bb8`.

## Goal

People add looks — figures, themes, later skins and other renderings, 3D included — without
a release. A pack is data and is checked when it is installed; every pack can be removed with
one command. A code plugin is never loaded until a frame around it is proven closed on all
three operating systems.

## Constraints (acceptance floor)

- **Planned from the start** (owner): the contract exists before the first pack ships.
- **2D stays the default** (owner): a pack changes looks, never what a state means.
- **Sources** (owner): our repository, other URLs or repositories listed by PR against a
  backlink, and a zip upload.
- **Every way in has a way out** (AGENTS.md): `pack remove`, `delete_path`, uninstall.
- No code runs on install. The main window's CSP is unchanged for packs (`frame-src 'none'`,
  `worker-src 'none'`, `NX:gui/src-tauri/tauri.conf.json:29-55`).
- Behaviour (skills, rules, commands) stays in Agent Config; Nexus packs carry looks only.

## Non-goals

- Signing infrastructure, auto-update, a marketplace or paid packs.
- A compute host (WASM or other) for plugins.
- Config, skill or rule packs (Agent Config owns those).

## What the tree says (verified at 085ea0bb8)

| # | Fact | Evidence |
|---|---|---|
| F1 | Figures and themes are compiled in: 8 pets, 18 themes | `NX:gui/src/pet/model.ts:12-21`, `NX:gui/src/v3/themes/registry.ts:107` |
| F2 | The pet sheets follow an external pack layout (192×208 frames, zip or folder import) | `NX:gui/public/pets/README.md:1-3, 38, 70-74` |
| F3 | The theme package exports a contrast check | `PL:packages/theme/src/index.mjs:4-5` |
| F4 | The CLI has no runtime dependencies, by rule | `NX:NON-GOALS.md:88-89`, `NX:package.json` |
| F5 | The main window may run CLI calls and type into terminals; a second app window shares its localStorage | `NX:gui/src-tauri/capabilities/default.json:4,31,48-49`, `NX:gui/src/pet-main.ts:9` |

## Phase 0 — The contract (now)

- [x] **0.1 `NX:docs/contracts/packs.md`**: manifest (`id`, `version`, `kind: pack | plugin`,
      `contributes`, licence, source, hash); limits (sheet at drawn size ≤ 0.75 MB decoded,
      total pack size); what a pack may never override (status words, verdicts, approvals,
      trusted controls); kinds of source (bundled, listed, zip, unlisted URL); Nexus = looks,
      Agent Config = behaviour; one loader for built-in and installed looks.
      verify: contract linked from `docs/contracts/`; the skins roadmap's D2 points at it.
      done: `NX:docs/contracts/packs.md` (manifest `schema 1` with required fields and unknown keys
      refused; source and hash live in `packs.lock`, not in the manifest; file allow-list and limits;
      refusal codes; never-override list incl. a fixed trusted token set; sources incl. the
      registry-URL line; one loader that reads, checks, hashes and uses the same bytes; staged
      install committed by one rename; store + way out; outside packs behind a setting default off;
      schedule). `NX:docs/contracts/` has no index file, so the contract is reached from both
      roadmaps; the skins roadmap's D2 (local, `later/`) points at it, dated 2026-12-10. A contract
      with no executable part: reviewed by an independent read-only pass (Codex, 15 findings, all
      folded into the text) instead of a test.

## Phase 1 — Figure and theme packs (trigger: O-B = 1)

> 2026-12-10, AI council on O-B (two seats, subscription-authed after the API run had no seat
> present; prompt neutral, options verbatim; prompt `PL:agents/runtime/council/prompts/packs-o-b.md`,
> record `PL:agents/runtime/council/responses/packs-o-b-sub.md`, local): both seats → **1**
> (contract now, installer and later phases on triggers). Both seats: the timing between options 1
> and 2 is a scheduling call a council may settle; option 3 and the looks-only reading of the
> owner's "3D or other renderings" are the owner's. Triggers, written down as both seats asked:
> the owner wants own figures or themes · an outside author asks to ship a pack · the next figure
> or theme is added to the app (it then arrives as the first bundled pack through 1.2).
> Review date if none has fired: 2027-03-10. Figures and themes are looks under any reading of the
> owner's demand; whether 3D may also arrive as data is an owner question that bears on Phase 4.

- [ ] **1.1** `agent-nexus pack add <folder> | list | remove <id> [--json]`; packs folder
      under the state folder plus `packs.lock` (source, hash); store-manifest row with
      `delete_path`; uninstall removes it. Zip input (`pack add <zip>`) only after O-C is
      answered (arena 2026-12-12: an own minimal reader, no dependency).
- [ ] **1.1a** The selected theme or figure resolves in every window that shows it — main
      window, tray (it applies the main window's appearance, `NX:gui/src/tray-main.tsx:13`) and
      pet; removing the selected pack falls back to the default in all three. verify: tests per
      window for "installed theme selected" and "selected pack removed".
- [ ] **1.2** Built-in figures and themes load through the same loader (F1). Its precondition, the boards
      roadmap's 1.4 (in-app sheets ≤ 0.75 MB decoded), is done; it waits only for Phase 1's trigger (rescreen 2026-12-12).
- [ ] **1.3** Theme palettes go through the existing derivation and the contrast check (F3).
- [ ] **1.4** Refusals: path escape, links, oversized sheet, script / markup / CSS, contrast
      failure, id collision. verify (1.1–1.4): one test per refusal; `pack remove` leaves no
      file; with a pack theme selected the approval card and its allow / deny controls keep their
      built-in colours (contract § What a pack may never change); `node scripts/check-stores.mjs` passes; strings en + de; CLI snapshots.
      blocked: trigger not fired (O-B = 1 by council, 2026-12-10; triggers above Phase 1).
      2026-12-11, panel (the AI council's seats are unavailable since 2026-12-07; one independent
      Opus agent + Codex, read-only, neutral prompt, options verbatim; prompt
      `PL:agents/runtime/council/prompts/packs-phase-1-panel.md`, answers
      `PL:agents/runtime/council/responses/packs-phase-1-panel-{opus,codex}.md`, local) on "does the
      owner's standing line 'everything configurable, default off' let Phase 1 proceed now as
      `pack add <folder>` behind a setting that ships off, or does it keep waiting for its triggers?":
      both seats → **wait**. Opus: the line says how a behaviour ships, not when it is built; the
      contract already ships installed packs off, so the 2026-12-10 verdict was given with the line in
      force and no new evidence exists; Phase 1 would be maintained code with no user. Codex: the
      setting governs loading once Phase 1 ships; O-B governs when the installer is built, and building
      it now would override that timing even with the setting off. Owner question (both seats): is
      "default off" also a reason to build trigger-gated phases before demand? A "yes, I want own looks"
      fires trigger 1. Fact for when a trigger fires: 1.2's precondition, the boards roadmap's 1.4
      (in-app sheets ≤ 0.75 MB decoded), is done.
      arena 2026-12-12 (council seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim, no recommendation shown; ≥ 60 % decides; record `PL:agents/runtime/council/arena-2026-12-12/`, local; a default the owner can change), on that owner question with the options "Keep waiting for the triggers" / "Build now behind a
      setting that ships off": **keep waiting, 16 of 16.** Reason: "default off" governs how a behaviour
      ships, not a bypass of the demand triggers. Dissent: none. Revisit if the owner says he wants own looks
      (trigger 1) — that stays his to say — or on the review date 2027-03-10.

## Phase 2 — A list by PR with a backlink (trigger: the first outside author)

- [ ] **2.1** A registry file in this repository; a PR adds an entry pinned to a commit and a
      hash; CI checks that the source links back. `pack add <id>` installs exactly the pinned
      file. The registry's URLs are install sources a user chose to list, not sources an idea came
      from, so AGENTS.md § External sources does not require `ENC1:` for them; the contract (0.1)
      states this line so nobody encodes or removes them by reflex. verify: CI job refuses an
      entry without backlink or with a moved hash.

## Phase 3 — The frame test (trigger: Phase 1 done and a renderer plugin asked for)

- [ ] **3.1** A hostile fixture plugin tries to reach the CLI, terminals, storage and the
      network from inside two candidate frames, on macOS, Linux and Windows. verify: an ADR
      records the result; no pass on all three → this roadmap ends after Phase 2.

## Phase 4 — Renderer plugins, 3D included (only after 3.1 passes)

- [ ] **4.1** The loader for code plugins, with a consent step shown before first load and in
      the same change. A 3D renderer is an outside plugin, not built by us. verify: declining
      consent loads nothing and leaves the plugin listed as not allowed; revoking consent unloads
      it on the next window load; a hostile fixture stays inside its frame (3.1 harness).

## Phase 5 — Unlisted URLs

- [ ] **5.1** `pack add <url>` with a pinned hash and a warning that the source is unlisted.
      verify: a hash mismatch refuses and leaves the packs folder and `packs.lock` byte-identical;
      the warning shows in en and de.

## Acceptance criteria

- **AC-1:** no code runs on install; a pack with a script is refused.
- **AC-2:** consent ships in the same change as the code-plugin loader.
- **AC-3:** `pack remove` and `delete_path` remove every file a pack added.
- **AC-4:** the main-window CSP is unchanged by Phases 0–2.
- **AC-5:** a pack never changes what a state, verdict or approval means.
- **AC-6:** every string en + de; every new readout has an `older-cli.ts` row.

## Risk register

| Risk | Sign | Answer |
|---|---|---|
| A pack smuggles code through SVG or CSS | refusal tests miss a vector | data-only formats, allow-list of file types |
| Zip slip or a decompression bomb | oversized folder after add | confinement + size limit before extract |
| A code plugin escapes its frame | 3.1 fails | the roadmap ends after Phase 2 |
| The backlink rule becomes a chore | listings stall | CI checks it, no manual review of the link |
| Zip reading breaks the no-dependency rule | a library is proposed | O-C in the boards roadmap |

## Surfaces

| Surface | Change |
|---|---|
| Window | figure and theme pickers show installed packs; Settings › Packs with remove |
| Tray | resolves an installed theme it inherits from the main window; falls back on removal (1.1a) |
| Pet | pack figures |
| What the app may run | `pack list --json`, `pack add`, `pack remove` + cases |
| CLI text / `--json` | `pack …`; help + snapshots |
| remote rpc / MCP | none unless the owner asks; then the same permission path |
| Languages | en + de, refusal reasons included |
| Platforms | zip paths, case collisions on macOS and Windows |
| Providers | needs nothing: packs carry looks |
| Switch bridge | needs nothing |
| Stores | packs folder + `packs.lock` in `NX:store-manifest.json` with `delete_path` |
| Docs | `NX:docs/contracts/packs.md`; a Starlight page on packs |

**Way out:** `agent-nexus pack remove <id>`; `delete_path` for the folder and the lock; uninstall
removes both.

## Estate reconciliation

- `NX:…/road-to-boards-that-show-what-the-run-recorded.md`: its O-B decides when Phase 1 starts.
- `NX:…/later/road-to-skins-that-change-the-look-not-the-meaning.md` (local, parked): D2's loader
  is Phase 1.2 here; arrival line.
