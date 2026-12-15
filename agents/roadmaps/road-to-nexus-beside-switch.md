---
complexity: structural
status: open
tree_pin: feat/new-icons-nexus-naming
---

# Roadmap: Agent Nexus beside Agent Switch

> **Source:** owner decision O7 of 2026-11-30 in `road-to-one-platform-repo.md`:
> "Man kann Agent Switch installieren und hat dann die alten agent-switch
> commands. Man kann Agent Nexus installieren und hat dann unter agent-nexus
> neue commands nur für nexus, aber auch die alten agent-switch commands, nur
> unter dem Befehl agent-nexus. Man kann beides installieren und hat dann beides
> zusammen. Agent Nexus kümmert sich ums wecheln in dem Fall, und Agent Switch
> ist dann nur eine Art Brücke die Befehle durchreicht."
> The shape of the bridge is R20 there. This roadmap holds what the first
> slice (Phase 5.2 there, merged with this file) did not prove or build.

## Goal

Each of the three ways to install works on macOS, Linux and Windows, in every
order, and the neighbours of both products (agent-config, shells, hooks, the
desktop apps) behave the same in all three:

| Installed | Command(s) | Does the switching | Background service |
|---|---|---|---|
| Switch | `agent-switch` | Switch | Switch's |
| Nexus | `agent-nexus` | Nexus | Nexus' |
| Both | `agent-nexus`, and `agent-switch` passed on to it | Nexus | Nexus' only |

## What the first slice built (2026-11-30)

| # | Fact | Evidence |
|---|---|---|
| F1 | Nexus ships the command `agent-nexus` only; its app, terminal, hooks, MCP command and status line call `agent-nexus`. Shared identifiers stay: `~/.agent-switch`, `AGENT_SWITCH_*`, keychain names, file markers, the theme id. | `apps/agent-nexus/tests/identity.test.ts`; `tests/side-by-side.test.mjs` |
| F2 | An installed Switch passes every command except `version`, `update`, `check-update`, `uninstall` and `nexus-bridge` on to the Nexus CLI beside it (same `node_modules`) or on PATH, with the same Node, unchanged, with its exit code. A checkout never does, unless `AGENT_SWITCH_BRIDGE=on`. | `apps/agent-switch/src/nexus-bridge.ts`; its test |
| F3 | Switch's daemon steps down at start and within 15 s beside Nexus (found by the bridge's search or in any global npm folder the install check knows, plus `/opt/homebrew` and `/usr/local`) and removes its own registration by label and path; the shared manifest only while it is still Switch's. Nexus' daemon waits up to 60 s for a Switch holding the daemon lock, then exits with a failure so the service manager retries. | `apps/agent-switch/src/daemon.ts`, `service.ts` `serviceStepDown`, `nexusInstalled`, `removeOwnManifest`; `apps/agent-nexus/src/daemon.ts` `acquireOrAwait` |
| F4 | Both apps stay usable side by side. Switch's app opens its window, which works through Nexus and starts no engine, with a bar pointing to Nexus; Nexus' app shows a bar while Switch is installed (`agent-nexus beside-switch`). Each bar says one of the two is enough and closes. Launch at login is left as the user set it. | `gate.test.tsx` in both apps; `apps/agent-nexus/tests/other-product.test.ts` |
| F5 | Nexus accepts a Switch package that carries `dist/nexus-bridge.js` and refuses an older one with the way to update it. | `apps/agent-nexus/tests/other-product.test.ts` |
| F6 | Hooks are found by their marker and the status line by the recorded command, both shared, so a reinstall from either side replaces the other's entry. A shell line that calls `agent-switch` is noted by Nexus' doctor (it works only while Switch is installed), and `agent-nexus shellenv install` adds Nexus's own. | `src/hooks.ts`, `src/statusline.ts` `ownershipFor`, `src/doctor.ts` in Nexus |
| F7 | Run on GitHub-hosted runners, Linux and Windows (2026-12-13): every order of Phase 1 installed globally from packed tarballs, CLI and service state checked. Not run on macOS or on the owner's machines. | `docs/evidence/side-by-side-2026-12-13.md`; `.github/workflows/side-by-side.yml` |
| F8 | Where Nexus cannot read which product holds the daemon lock (Windows has no `ps`), it waits when a Switch with the bridge is installed; on macOS and Linux the holder's script is read from its command line, also from a path with spaces. | `apps/agent-nexus/src/service.ts` `holderIsSwitch`, `scriptInArgs`; `tests/service.test.ts` |

## Phase 1 — Every order on real machines

- [ ] **1.1 Switch, then Nexus.** With accounts, a pool, a folder rule and usage
      history in Switch: install Nexus; Switch's service is gone and Nexus' runs;
      `agent-switch list`, `agent-switch dir --guard` from a shell line and a
      Claude hook reach Nexus; both apps show their info bar.
      verify: `agents/evidence/side-by-side-<date>.md` per platform (macOS,
      Linux, Windows) with the commands and their output; accounts, pool, rule and
      history unchanged.
      progress (2026-12-13): CI (Linux with systemd --user, Windows with Task Scheduler; `docs/evidence/side-by-side-2026-12-13.md`, run 49108783722) showed with seeded profiles, pool, folder rule and history: installing Nexus removes Switch's registration and its daemon steps down, Nexus' service registers and its daemon runs; `agent-switch list`, `agent-switch dir --guard` from a shell line and a Claude hook event (`__hook-event`) are answered by Nexus' CLI (traced); data unchanged; the CLI state behind both info bars (`agent-nexus beside-switch --json`, `agent-switch nexus-bridge --json`). Left: the info bars drawn in both apps, macOS, a real profile with history on the owner's machines. The evidence file is `docs/evidence/` (tracked), not the ignored `agents/evidence/`.
- [ ] **1.2 Nexus, then Switch.** Install Switch beside a running Nexus; Switch
      never registers a service; its app shows the info bar from the first start.
      verify: same file, same three platforms.
      progress (2026-12-13): CI (Linux, Windows; `docs/evidence/side-by-side-2026-12-13.md`) showed Switch installed beside a running Nexus registers no service, also on `agent-switch service install` (passed on), Nexus' daemon keeps its pid, the bridge checks pass and data is unchanged. Left: Switch's app and its info bar at first start, macOS.
- [ ] **1.3 Remove Nexus, keep Switch.** After `npm uninstall -g
      @event4u/agent-nexus`, `agent-switch` runs alone again. Its service was
      removed when it stepped down, and `activate` leaves a service that is not
      installed alone, so today only `agent-switch service install` brings it
      back. Decide whether the app's next start offers it, test first.
      verify: same file; the service runs again and usage updates.
      progress (2026-12-13): CI (Linux, Windows; `docs/evidence/side-by-side-2026-12-13.md`) showed after `npm uninstall -g @event4u/agent-nexus`: `agent-switch` answers by itself (`nexus-bridge` inactive), `agent-switch service install` registers Switch's service and its daemon runs and polls (`daemon-state.json` `lastPoll`). Found on the way: Nexus' daemon kept running from memory and its registration stayed, so Switch's daemon could not take the lock; fixed in this change (Nexus' registered daemon removes its own registration and exits once its CLI file is gone for a minute, `retireOrphanService`; tests `apps/agent-nexus/tests/service.test.ts`, `daemon.test.ts`). Left: usage that really updates (needs signed-in accounts), macOS, the owner's machines.
      progress (2026-12-11): decided by a two-seat fan-out (both seats: offer once, default ON; the council was unreachable).
      - `serviceStepDown` writes `<root>/service-stepped-down` only when it really removed Switch's registration. On Windows that means only when `schtasks /delete` succeeded.
      - `agent-switch service return [status|on|off|dismiss]` (setting `serviceReturnOffer`, default on; Settings › Advanced): the offer is `due` when the record is present, no Nexus is found, and Switch's own service is not installed (a leftover Nexus manifest does not hide it). `service return` runs locally even beside Nexus.
      - The app's next start shows a bar: "Install the service" or "No" (dismiss). `service install` and `service uninstall` clear the record.
      - Linux install now fails loudly when systemctl does; the LaunchAgent plist escapes its paths.
      - Tests: Switch `tests/service-return.test.ts`, `gui/src/redesign/engines/service-return.test.tsx`.
      blocked: the real `npm uninstall -g @event4u/agent-nexus` run on the owner's machines (macOS, Linux, Windows). The former owner question (b) — after an npm uninstall, Nexus's `owner.json` stays and still names Nexus, so Switch's `fenceRefusal` refuses `activate` and `service install` — is decided:
      arena 2026-12-12 (the council's seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles, 2 Codex, 2 Antigravity — each alone, neutral prompt, options verbatim: "Yes, automatically when the named product's CLI is not found" / "Yes, but only after a person confirms a release that Switch offers when the product is not found" / "No; the fence stays until Nexus releases it"; record `agents/runtime/council/arena-2026-12-12/`, local): **2, 15 of 16.** Reason: a PATH lookup can miss a live Nexus, so the release is a person's act, offered only when the product is not found. Dissent (1): 3, the release should come from the recorded owner. A default the owner can change. Revisit if a confirmed release ever ran beside a live Nexus. A confirmation shows intent, not that Nexus has stopped: a Nexus service started from another `PATH` can still be writing. So the offer also requires the owner record's heartbeat to be stale and no Nexus service registered or running (an implementation condition that only narrows the arena's option 2). done: 2026-12-12, `service return status` reports `state` `fenced-stale` (with a `release` token) only while the owner record names Nexus, no replace is pending, Nexus's CLI is not found, the heartbeat is stale and no Nexus service is registered or running (`src/service.ts`: heartbeat = `daemon-state.json`, `lastPoll` or file time, stale past 3 poll intervals and at least 15 minutes; registered = Nexus's manifest or any service-manager probe — LaunchAgent, `launchctl print`, systemd unit under `$XDG_CONFIG_HOME` and `~/.config`, logon task (XML decoded), each with a timeout — whose script exists or cannot be told, and a probe that times out or answers anything but a clean "not found" counts as registered; a live pid counts unless proven Switch's; the CLI is searched whatever `AGENT_SWITCH_BRIDGE` says; a present `replace.lock` keeps the plain `fenced`). `service return release --confirm --offer <token>` (`releaseNexusClaim`; without `--confirm` it explains and prints the command with its token, `--confirm` without a token is refused) asks `launchctl`/`schtasks` first, then `releaseOtherClaim` in `src/ownership.ts` creates fresh `replace.lock`, `owner.json.lock` and `daemon.pid.lock` (in that order; an existing one refuses at once, nothing is taken over), re-checks the CLI search, registration files, heartbeat and pid file under them, refuses when a lock is no longer its own or was held past 4 s, and rewrites `owner.json` to Switch, generation + 1 (Windows rename retried). `claimOwner` in both products takes `owner.json.lock`. `--json` refusals carry a `code`. The app offers "Release Nexus's claim" with a confirmation, in the bar and on the refusal screen of `ClaimGate`, which then claims again; refusals are shown per code in en + de and stay visible until closed, and the gate checks the claim again after one; the offer token covers the record's bytes and its mtime, ctime, inode and size (`gui/src/redesign/engines/service-return.tsx`, `gate.tsx`, `ipc.ts`). Tests: `apps/agent-switch/tests/ownership-release.test.ts`, `tests/service-return.test.ts`, `gui/src/redesign/engines/service-return.test.tsx`, `gui/src/redesign/engines/gate.test.tsx`.
- [ ] **1.4 Remove Switch, keep Nexus.** `npm uninstall -g @event4u/agent-switch`
      leaves Nexus untouched; shell lines that call `agent-switch` are reported by
      `agent-nexus doctor` with the line to replace them.
      verify: same file; doctor's note on a shell line that calls
      `agent-switch` (built 2026-11-30, F6) appears with its fix.
      progress (2026-12-13): CI (Linux, Windows; `docs/evidence/side-by-side-2026-12-13.md`) showed after `npm uninstall -g @event4u/agent-switch`: the command is gone, Nexus' daemon keeps its pid and its registration, `agent-nexus list` lists the data, and `agent-nexus doctor --json` notes the shell line through Agent Switch with the fix `agent-nexus shellenv install`. Left: macOS.
- [ ] **1.5 Old Switch beside Nexus** (2.14.3): Nexus' setup commands and app
      refuse with the update line; after the update the bridge takes over.
      verify: same file.
      progress (2026-12-13): CI (Linux, Windows; `docs/evidence/side-by-side-2026-12-13.md`) with Switch 2.14.3 from npm (no `dist/nexus-bridge.js`) beside Nexus: `agent-nexus service install` and `agent-nexus activate` exit 1 with `npm install -g @event4u/agent-switch@latest`; after installing the tree's Switch, `agent-switch list` is answered by Nexus and `agent-nexus service install` starts Nexus' daemon; data unchanged. Left: the app's refusal, macOS.
- [x] **1.6 Windows hand-over of the daemon lock** (F8): the logon task of
      Nexus starts while Switch's daemon still runs.
      verify: Nexus' daemon runs within a minute of Switch stepping down. The
      wait is built for Windows since 2026-12-01 (F8: an unreadable holder beside
      an installed bridged Switch); open is the run on a real Windows machine.
      done (2026-12-13): on a GitHub-hosted windows-latest runner (`docs/evidence/side-by-side-2026-12-13.md`, run 49108783722, check "1.6 Windows: …"): Nexus' logon task, started with `schtasks /run` while Switch's daemon ran (a runner never logs on again), ran Nexus' daemon 1 s after Switch stepped down; the same in runs 49104884619 and 49106472781. Logic and check: `scripts/side-by-side.mjs`, `tests/side-by-side-run.test.mjs`.

## Phase 2 — Release order

- [ ] **2.1 A Switch with the bridge is released before the first public Nexus
      release** (R19 kept).
      verify: `npm view @event4u/agent-switch version` carries
      `dist/nexus-bridge.js` (`npm pack --dry-run`) before any `nexus-v*` tag
      exists.
- [ ] **2.2 The bridge release does not change Switch alone**: the CLI snapshot
      and the app of a Switch-only install match the release before, except
      `nexus-bridge` in the help text.
      verify: snapshot diff; one manual start of the app on each platform.

## Phase 3 — agent-config on all three installs

`agent-config` is its own repository (R10); each step there is its own change.

> **Arrivals:** 1 — `inbox-2026-12-d/m7` (2026-12-04): MCP groups and tiers
> proposed in `road-to-one-session-behind-every-door.md` Phases 6–8; works under
> either server name (3.2 not decided there); the duplicate `src/link/mcp.ts`
> gets a shared conformance test (that roadmap's 6.2).

- [ ] **3.1 Find `agent-nexus` first, then `agent-switch`** in its detection, its
      MCP wiring and its wizard. The link status of Nexus already names its own
      command (`mcp.command` in `agent-nexus link status --json`).
      verify: in `agent-config`, a test per install kind; with Nexus alone the link
      works, with Switch alone it works as before.
- [ ] **3.2 The MCP server name** stays `agent-switch` (frozen in R10) or gets a
      Nexus name: owner decision, asked once the detection works.
      verify: the decision is recorded in R10 there and here.
      arena 2026-12-12 (16 seats, neutral prompt, options verbatim; record
      `agents/runtime/council/arena-2026-12-12/`, local): **stays `agent-switch`, 16 of 16.**
      Reason: the link works under either name, and a rename migrates every existing host and
      agent-config entry for no gain. Dissent: none. Revisit if a user runs Nexus alone and
      the `agent-switch` name confuses them (a support case), or R10 is reopened.
      blocked: recording it in R10 "there" is an edit in agent-config (writer freeze 6.2);
      recorded here.
- [x] **3.3 R10 contract tests against a Nexus-only install**, which has no
      `agent-switch` command (`road-to-one-platform-repo.md` 5.1).
      verify: `npm run test:contract` green with only `agent-nexus` on PATH.
      done (2026-12-08): `CONTRACT_MODULE=agent-nexus CONTRACT_INSTALL=apps/agent-nexus
      npm run test:contract` with a PATH of only `agent-nexus`, `node`, `git`, `tmux`
      and the system folders (`command -v agent-switch` empty): 45 tests, 41 pass,
      0 fail, 4 skipped: agent-config's MCP server (OQ-S8) and the three "both
      products" tests, which now skip on a single-module run (`BOTH_SKIP` in
      `tests/contract/privacy-fixture.mjs`; they spawned the Switch checkout build).
      Without `CONTRACT_MODULE`: 58 tests, 57 pass, 1 skipped. `CONTRACT_INSTALL` names the package of
      the one module `CONTRACT_MODULE` names (`tests/contract/agent-config-link.test.mjs:9`);
      without `CONTRACT_MODULE` the suite also asks `agent-switch` of that package.

## Phase 4 — What of the either/or lane is kept

The either/or lane reached main as PR #6 (2026-11-30) while this slice was in
review.

- [x] **4.1 Decide per part** — owner decision 2026-12-01, "Brücke gewinnt,
      Rest prüfen", and: "Wenn man beide installiert hat, können die Programme
      anzeigen, dass es reicht eines zu installieren, also Infobar im Programm.
      Aber so kann ich beides installieren und testen."
      - the `npm preinstall` refusal: removed (both may be installed);
      - the ownership record `ownership.ts`: kept; beside Switch, Nexus is never
        fenced by a record of Switch's and its `activate` takes it over;
      - the replace in both directions: kept as an option for who wants one
        product only, never required; each product installs and checks its own
        command, and `agent-switch replace` is not passed on to Nexus.
      verify: done in the merge of main into `feat/new-icons-nexus-naming`
      (PR #7); `tests/ownership.test.ts`, `tests/replace.test.ts` and
      `tests/contract/replace-roundtrip.test.mjs` of both modules.

## Phase 5 — Polish that waits for Phase 1

- [ ] **5.1 The bridge's cost on hot paths**: `agent-switch dir --guard` in a
      shell prompt now starts two Node processes. Measure; if it is noticeable,
      `agent-nexus shellenv install` rewrites a Switch line to call `agent-nexus`
      (with a backup), test first.
      verify: timing in the evidence file; the rewrite only when measured.
      progress (2026-12-07): measured on the working machine, n=20 after 3 warm-ups,
      temp HOME: `agent-switch dir --guard` bridged to Nexus 114.6 ms mean (111.8
      median), with `AGENT_SWITCH_BRIDGE=off` 59.8 ms, `agent-nexus dir --guard`
      59.9 ms — the bridge adds ~55 ms per prompt (one extra Node start).
      Evidence: `agents/evidence/bridge-hot-path-2026-12.md` (machine-local, R18).
      Not rewritten: +55 ms sits at the edge of noticeable, and the rewrite changes a
      person's shell file; open until it is judged worth that (lever: rewrite the
      Switch line to `agent-nexus`, or a `dir` fast path in the bridge).
      council (2026-12-08, subscription seats, 2/2 present; the api run got no seat):
      options were A rc rewrite, B in-process `dir` fast path, C leave it, D Nexus
      repairs an `active-cli` that still names Switch's CLI when the bridge forwards.
      Both members: no A (once bridged, `eval "$(agent-switch shellenv)"` already
      yields Nexus's wrapper, so the rewrite saves nothing per launch), no B
      (unmeasured, riskiest), C now, and first a routing test so the claim is
      observed. Landed: `tests/wrapper-routing.test.mjs` (21 cases, each shell with its own wrapper):
      either wrapper calls the file `active-cli` names when it is executable,
      else its own command (`agent-switch` / `agent-nexus`); the bridged
      `agent-switch shellenv` output equals Nexus's own wrapper. So the +55 ms is
      paid per launch only while `active-cli` names Switch's CLI (written before
      Nexus was installed, no app started since) or a shell still holds a wrapper
      generated without the bridge (gone on restart).
      Split, open for the owner: D. One member wants it as a narrow backstop
      (same code as `activate --auto`, atomic, silent, output and exit code of the
      forwarded command untouched); the other says to find a real install or upgrade
      path that leaves `active-cli` stale first, since D writes state on a read path
      and may overwrite a newer choice.
      progress (2026-12-11, D as a setting, default OFF): the two-seat fan-out split again (Claude: setting, off; Codex: doctor only). The council itself was unreachable. Common ground was no write by default and a doctor line in both states; the owner's line "configurable, default off" decided the rest.
      - Built: Switch's bridge passes `AGENT_NEXUS_VIA_BRIDGE=agent-switch`. `agent-nexus active-cli-repair [on|off|status]` (Settings › General) lets a bridged command rewrite `active-cli` to Nexus's installed CLI only when the record names an installed `@event4u/agent-switch` CLI and Nexus is not a source checkout.
      - The write is atomic, and the record is read again before the rename. It is silent, journalled, and leaves the forwarded output and exit code untouched.
      - `doctor` warns about a record that names Switch's CLI in either setting state.
      - Tests: `tests/active-cli-repair.test.ts`, `tests/foundations.test.ts` (doctor), Switch `tests/nexus-bridge.test.ts`.
      - Residual: `activate` can still write between that last read and the rename; with the default off this is accepted.
      earlier blocker, answered by the 2026-12-13 progress below: the owner's machine — whether a real install or upgrade ever leaves `active-cli` naming Switch's CLI (the council's "observe it first"), and the repair's effect on the measured +55 ms, need a run on a real install (temp-HOME checkouts are source checkouts, which the repair skips by design).
      progress (2026-12-13): observed on a real global install (CI, Linux and Windows; `docs/evidence/side-by-side-2026-12-13.md`): after Switch's `activate --auto` (what its app runs at start), `npm install -g` of Nexus and `agent-nexus service install` leave `active-cli` naming Switch's installed CLI; `agent-nexus doctor` warns about it; with `active-cli-repair on`, one command passed on by Switch rewrites it to Nexus' installed CLI. Hot path on the runners, n=10 after 3 warm-ups: bridged `agent-switch dir --guard` 196 ms vs `agent-nexus dir --guard` 120 ms mean on Linux (+76 ms), 436 vs 263 ms on Windows (+173 ms). So the "observe it first" half is answered: yes, until Nexus' app starts or `activate` runs. Left: the owner's judgement whether that cost justifies turning the repair on by default (it stays off), and the cost through the shell wrapper on the owner's machine.
      decided default (council, 2026-12-15), owner can overturn: `active-cli-repair` stays **off** by default (subscription seats, 2 of 2 present, neutral prompt with both options verbatim; local record `agents/runtime/council/responses/q1215-gates.md` G4, prompt `agents/runtime/council/q1215-gates-prompt.md`). Reason: the repair writes a record another product also writes, on the prompt hot path, while leaving it off costs only latency that `doctor` already reports. Both seats name the open race and possible ping-pong (the older product rewriting the record at each start) as what to measure before any default-on. One seat names the installer, or a one-shot `doctor --fix`, as the better place for the repair. Revisit if the race is closed, the repair moves to install time, or people ignore the doctor warning.
      blocked: the shell-wrapper cost on the owner's machine (a real install there). The default is settled above (off); turning it on later would first need the race and the possible ping-pong measured (the council's revisit condition).
- [ ] **5.2 The Nexus launcher folder** is still `~/Applications/Agent Switch`
      (shared with Switch). Moving Nexus' launchers to `~/Applications/Agent
      Nexus` needs a migration of existing launchers.
      verify: owner decides; if yes, launchers move and `uninstall` finds both.
      panel (2026-12-11): keep the shared folder; see 5.3.
- [ ] **5.3 The local signing identity** of Nexus is still named "Agent Switch
      Local Signing". Same question as 5.2.
      verify: owner decides.
      panel (2026-12-11, one Opus agent + Codex, the council's seats unavailable; prompt and
      answers in `agents/runtime/council/`, local), for 5.2 and 5.3 together: "Move Nexus'
      launchers to ~/Applications/Agent Nexus with a migration, and rename its local signing
      identity, or keep the shared names?" Both: keep the shared names (option 3). Phase 5 is
      "Polish that waits for Phase 1", and no install order has run on a real machine (F7); a
      new signing leaf costs every user one more macOS privacy prompt (`mac-signing.ts`) and
      ends the leaf Switch and Nexus share; moving the launchers adds a migration and a
      two-folder `uninstall` before Phase 1 has checked anything. Revisit after Phase 1.
      blocked: owner question (product meaning): is a separate "Agent Nexus" launcher folder
      and signing name part of Nexus' identity, worth one more privacy prompt per user? Asked
      after Phase 1 (2026-12-11).

## Not in this roadmap

- No merge of the two modules' code (R12); shared code is Phase 6 of
  `road-to-one-platform-repo.md`.
- No rename of the state folder `~/.agent-switch` or of `AGENT_SWITCH_*`.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| A bridged command behaves differently in Nexus | a script that worked with Switch breaks | Nexus is a superset (4.1/4.2 there); 1.1 runs Switch's own commands through the bridge |
| The bridge finds a stale Nexus | commands fail after Nexus was removed half-way | `findNexus` needs the package's `package.json` name and its `dist/index.js`; 1.3 |
| Switch's service comes back by an old installer or self-update | two daemons, one waits on the lock | the step-down runs at every start; 1.5 |
| agent-config finds no command on a Nexus-only install | the link and MCP tools are gone | 3.1 before the first public Nexus release |
