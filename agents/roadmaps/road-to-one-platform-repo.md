---
complexity: structural
status: open
tree_pin: e37e279
---

# Roadmap: one platform repo

> **Source:** `agents/tmp.old/inbox-2026-11-a/` (owner transcript of
> 2026-11-24 plus two supplied plans: a three-apps monorepo plan and the
> `road-to-two-faces-on-one-engine` draft). Owner decision of 2026-11-25:
> "1 — wenn wir das umbenennen, dann holen wir dieses agents folder rüber, um
> die historie nicht zu verlieren (also roadmap, etc.)"
>
> **Pins:** `event4u-app/agent-switch` `dev/v3` at `e37e279`, `main` at
> `c3ca61d`. `file:line` in T1–T9 is at `e37e279`; T10–T14 were read on
> 2026-11-30 (`dev/v3` at `2311d26`, `main` = `origin/main`).
> **Changed 2026-11-30 (owner):** no repository rename. "ich will, dass es
> agent-platform heißt […] der ordner hier ist und bleibt agent-platform […]
> das alte Agent-Switch könnten wir stillegen, mit einem Verweis", then
> "stillegen mit Verweis. Und einem letzten Update, welches dafür Sorgt, dass
> die Nutzer davon nichts merken".
> **Changed 2026-11-30, later (owner):** either/or (O1) is replaced by O7:
> "Man kann Agent Switch installieren und hat dann die alten agent-switch
> commands. Man kann Agent Nexus installieren und hat dann unter agent-nexus
> neue commands nur für nexus, aber auch die alten agent-switch commands, nur
> unter dem Befehl agent-nexus. Man kann beides installieren und hat dann beides
> zusammen. Agent Nexus kümmert sich ums wecheln in dem Fall, und Agent Switch
> ist dann nur eine Art Brücke die Befehle durchreicht." What remains of the
> side-by-side work is in `road-to-nexus-beside-switch.md`.
>
> **Arrivals:** 8 — on O3 (Agent Browser), 6: research outside the repo and
> `inbox-2026-11-a` (2026-11-24), `inbox-2026-11-e` (2026-11-29),
> `inbox-2026-12-a` (2026-11-30), `inbox-2026-12-b/m3` (2026-12-01),
> `inbox-2026-12-d/m2` (2026-12-04). Six arrivals with O3 still open: the
> question is restated below as options.
> `inbox-2026-12-d/m4` (2026-12-04): engine capability map (6.2); O6 evidence.
> `inbox-2026-12-d/m7` (2026-12-04): Alexa (skill and Alexa+ MCP) and cloud MCP
> hosts (claude.ai, ChatGPT) would need a listener (O6); held in
> `road-to-one-session-behind-every-door.md` OQ-S5 and the Nexus Voice roadmap
> OQ-V4; the owner's "Agent Core" (`chat.txt:839`) is not this file's
> account package (R5), see OQ-S3.
>
> **R5 amended by the owner 2026-12-05 (OQ-S3 answered 2):** the account layer is
> `packages/accounts`; `packages/agent-core` (session core) and `packages/agent-sdk`
> (typed client) are created now, ahead of a second consumer; bundled, not published.

## Goal

The Agent platform lives in **one repository**: this folder, `agent-platform/`,
published as the new repository `event4u-app/agent-platform`. It takes over the
`agent-switch` history with unchanged commit hashes. `event4u-app/agent-switch`
ships **one last release** that moves every installed client to the new update
source without a user step beyond the usual update, then it is archived with a
pointer. It is never deleted.

The two release lines become **two modules, never merged** (R12):

- `main` (2.x) becomes **Agent Switch** in `apps/agent-switch/`. It keeps
  today's identity.
- `dev/v3` becomes **Agent Nexus** in `apps/agent-nexus/`, a superset with
  everything Switch does plus the window program.

Each line brings its own code **and its own `agents/` tree**. The root
`agents/` (the one that exists here today) holds platform-level planning only.

Both ship from one repository, **installed alone or together** (O7): beside
Nexus, Switch passes its commands on to `agent-nexus`. Each is easy to
find on its own: own package, own README, own docs section (R7). Shared code
moves to `packages/` only where both products run it (R5).

## What the tree says today (verified 2026-11-25)

| # | Finding | Evidence |
|---|---|---|
| T1 | Of the platform candidates only `agent-switch` and `agent-config` carry code. `agent-config` is checked out locally (corrected 2026-11-30; this row first said there was no checkout). `agent-browser/` holds research notes only. `dev/v3` already carries browser code. | `git remote -v` there; `ls agent-browser`; `origin/dev/v3:src/browser-seat.ts`, `src/browsers.ts`, `src/commands/browser.ts` |
| T2 | The browser research plans a browser seat **inside agent-config**, not a standalone app in this platform. | the browser-seat research roadmap in `agent-browser/`'s inbox (path: `ENC1:4RTmKIrlQxB9793Cn1LuG4QMd8Ue4uv+pf3B58RsYihCeOnf+H3357g1EeKb8j/U00W+uBLurmYeEG0cZo2fMept5M1KNYRBCULEzBOWbWSp7MPLm6XwPc7T4D/CtP7fy96paFv2J82WiHr6ECcK/Zvgxua8Um452IhN7hVR9E5axFNuu+idIzPscEMWOV8GFy/xBgD2F0YrrsY=`, decrypt with `scripts/link-crypto.mjs`) front matter (`package_version: 20.7.0`, `hook_manifest.yaml` refs), decision E3 at line 292 |
| T3 | Two release lines: on 2026-11-30 `main` has 75 commits that `dev/v3` lacks, `dev/v3` has 684 that `main` lacks; merge base `293538b`. | `git rev-list --left-right --count origin/main...origin/dev/v3` on local remote refs |
| T4 | Installed GUIs fetch updates from a hard-coded repository name. | `src/gui-launch.ts:31` `UPDATE_REPO = "event4u-app/agent-switch"` |
| T5 | Fixed identifiers that the repository change must **not** touch: bundle id `com.event4u.agent-switch`, product name, npm name `@event4u/agent-switch`, home folder `~/.agent-switch`. Repo URLs that it **does** touch: `package.json:7,53`. | `gui/src-tauri/tauri.conf.json:3,5`; `package.json:2,7,53`; `src/gui-launch.ts:32` |
| T6 | Many branches and worktrees are live: 25 remote branches not merged into `dev/v3`, 37 not into `main`, 17 worktrees (2026-11-30). | `git branch -r --no-merged`; `git worktree list` |
| T7 | Separate repositories for engine and app were already rejected. | `docs/adr/ADR-006-v3-module-split.md` § Alternatives |
| T8 | The target repo already uses the same `agents/` layout (`roadmaps/`, `evidence/`, `roadmaps-progress.md`) and gitignores `agents/tmp/`, `tmp.old/`, `state/`, `runtime/`. | `agent-switch/agents/`; `.gitignore:9-12` |
| T9 | This folder is not a git repository yet, so "keep the history" today means "keep the files". | `git -C agent-platform status` → not a git repository |
| T10 | The counts of T3 grow: first read 75/527, later 75/672. | earlier reads of the same command |
| T11 | The update repository name is compiled in at three places: CLI, GUI download, GUI check. The version check reads `/releases/latest`; the install itself is `npm install -g @event4u/agent-switch`. There is no Tauri updater plugin. | `src/updates.ts:21,125`; `src/gui-launch.ts:32`; `gui/src/updates.ts:17`; `selfUpdateArgs` in `src/updates.ts` |
| T12 | On released `main`, the GUI's update check is on by default and all release kinds install automatically. Users who switched it off only get what they run by hand. On `dev/v3` the default is notify-only. | `origin/main:gui/src/settings-store.ts:141,165`; `origin/main:gui/src/redesign/engines/updates.ts` `runAutoUpdateCheck` |
| T13 | npm Trusted Publishing is bound to repository `event4u-app/agent-switch` and `publish-npm.yml`; tags are bare `x.y.z`. `release.yml` uses only `GITHUB_TOKEN`. | `.github/workflows/publish-npm.yml:9,18`; `release.yml:78,101,116` |
| T14 | Old repository: public, 1 star, 1 fork, 0 open issues and PRs, 449 release-asset downloads. Docs are GitHub Pages under `/agent-switch/`. `event4u-app/agent-platform` does not exist. | `gh repo view`, `gh api …/releases`; `starlight/astro.config.mjs:8` |
| T15 | Released 2.14.3 carries out approved switch requests itself: the daemon starts the executor, which runs `handoff`, `rebind` or `takeover`. On `dev/v3`, `link/execute.ts` imports `commands/continue.ts`, which imports the engine's host. | `origin/main:src/daemon.ts:563,571,953`; `origin/dev/v3:src/link/execute.ts:21`; `origin/dev/v3:src/commands/continue.ts:10-11` |
| T16 | `agent-config` depends on Switch: the command `agent-switch`, the old repository name, a written link contract and an MCP server named `agent-switch`. | `agent-config` `origin/main` at `c582f252d3`: `src/scripts/_lib/mcp_bridge.ts:301`; `src/install/agentSwitchDetection.ts:31`; `src/ui/wizard/state.ts:339`; `README.md:227`; `docs/contracts/agent-switch-link.md` |
| T17 | 43 local tags in bare `x.y.z` form; `release.yml` and `publish-npm.yml` fire on exactly that form. | `git tag \| wc -l`; `origin/main:.github/workflows/release.yml:9-16` |
| T18 | `main` has no engine, host, bridge, store or timeline code, only the link modules: Switch needs no cut. | `git ls-tree -r origin/main -- src` |
| T19 | Every CLI command of `main` exists in `dev/v3` (83 against 119 dispatch cases, none only on `main`). 48 `main` commits have no equivalent patch there. The audit of 4.1 found every one of those behaviours in `dev/v3`; the follow card of `main`'s `settings/follow.tsx` sits in `settings/claude.tsx` there. | `src/index.ts` of both; `git cherry origin/dev/v3 origin/main`; `git diff --name-status` |
| T20 | `dev/v3` still carries Switch's identity: npm name, product name and bundle id are the same. | `origin/dev/v3:package.json:2`; `gui/src-tauri/tauri.conf.json:3,5` |
| T21 | `AGENT_SWITCH_HOME` moves the state root, but not everything: the GUI cache and the signing root use the real home, the app terminal starts in `~/.agent-switch`, `.claude.json` is resolved from the home folder, and the service label, systemd unit and task name are fixed. The tmux socket has its own override. | `origin/dev/v3`: `src/gui-launch.ts:33`; `src/mac-signing.ts:24`; `gui/src-tauri/src/pty.rs:68-73`; `src/commands/shared.ts:69`; `src/service.ts:24,151`; `src/host/tmux-host.ts:103` |

## Decisions

| Id | Question | State |
|---|---|---|
| R1 | Where does the monorepo come from? | **Decided by owner 2026-11-30, replaces the rename of 2026-11-25:** this folder becomes the new repository `event4u-app/agent-platform`; `agent-switch` gets one last release that moves users over unnoticed, then it is archived with a pointer. |
| R2 | How does the history get in? | **Agent's call:** in a temporary clone, one paths-only commit per line moves everything into its module (`main` → `apps/agent-switch/`, `dev/v3` → `apps/agent-nexus/`). Both are joined here by merge commits whose tree is the union of the two, without any content merge. No history rewrite, so old commit hashes keep resolving. This folder's `agents/` is already the root `agents/`. |
| R3 | Where do the modules and their `agents/` live? | **Owner:** "das agents folder von as muss auch mit verschoben werden. es gehört nur zu der app/modul" (2026-11-25) and "v3 ist schon nexus und sollte dahin gehen" (2026-11-30). `main`'s tree with its `agents/` is `apps/agent-switch/`; `dev/v3`'s tree with its `agents/`, including the open roadmaps there, is `apps/agent-nexus/`. The root `package.json` is a private workspace root. |
| O1 | Shape of the products. | **Superseded by O7 (owner, 2026-11-30)** where it says either/or; the two installers and the superset stay. Was: **decided by owner 2026-11-25, option D:** two installers, a user installs **either** Switch **or** Nexus. Switch is the small product (accounts, limits, routing, CLI, compact tray). Nexus contains everything Switch can do plus the window program (today's v3). Both are built from the one repository; nobody needs both. Arena of ten independent assessors beforehand: B 5, D 4, C 1, A 0 — record, prompt and every verdict in `agents/evidence/arena-o1-2026-11-25.md`. |
| O7 | May both be installed? | **Decided by owner 2026-11-30, replaces either/or of O1:** three ways. **Switch alone:** the `agent-switch` commands. **Nexus alone:** the `agent-nexus` command, with Nexus' own commands and every Switch command under that name; no `agent-switch` command. **Both:** Nexus does the switching; Switch is a bridge that passes its commands on. Shape of the bridge: R20. |
| O2 | Name of the window program: **Agent Nexus** (owner, 2026-11-25). npm `@event4u/agent-nexus` (unscoped `agent-nexus` is taken; scope matches `@event4u/agent-switch`, 404 on 2026-11-25), bundle id `com.event4u.agent-nexus`, app dir `apps/agent-nexus/`. | **Decided, owner.** Kept against the check in `agents/evidence/name-check-agent-nexus-2026-11-25.md` (name in use by four AI-agent products, unscoped npm and both obvious domains taken); 30-candidate screen in the same file was declined. Residual: register search DPMA/EUIPO/WIPO classes 9/42 before the first public Nexus release (risk register). |
| R4 | Which product keeps today's identity (T5: bundle id, npm name, update repo, `~/.agent-switch`)? | **Agent's call, unanimous in the arena:** Switch keeps it. Nexus gets a new bundle id and npm name **before anything builds a release from it** (T20). |
| R5 | What becomes a shared package? | **Agent's call:** only code both products run: `packages/protocol` (shared shapes) and `packages/core` (accounts, profiles, routing, usage, keychain, rebind, link; renamed `packages/accounts` by the owner on 2026-12-05, see the amendment under the header). The two modules start with their own, diverged copies (T3); extraction unifies one module at a time, and until then a fix both need is made in both. `core` is bundled at build time, not published, so Switch keeps zero runtime dependencies. |
| R6 | Withdrawn. | Replaced by R12: nothing is merged, so the window program cannot reach Switch users through `main`. |
| R7 | How do people find each product? | **Owner 2026-11-30** (own packages, own docs or docs areas); shape is the **agent's call:** npm `@event4u/agent-switch` and `@event4u/agent-nexus`, each with its own README as npm page; one docs site with a section per product (`event4u-app.github.io/agent-platform/agent-switch/`, `…/agent-nexus/`); release titles name the product; the root README opens with both. |
| R8 | How do installed clients move over? | **Agent's call:** one bridge release `X` from the Switch line (`main`) in the old repository points all three places of T11 at `agent-platform`, reading only tags `switch-v*`. `X` stays the old repository's latest release for good, so a client that updates a year late still finds it. |
| R9 | Who carries out approved switch requests? | **Agent's call, keeps today's behaviour (T15):** each product itself, as Switch does today. Only the variant that moves a hosted session needs the engine and exists in Nexus alone. |
| R10 | What is the contract with `agent-config`? | **Agent's call:** frozen beside T5: the command `agent-switch`, `~/.agent-switch`, the link contract, the MCP server name, and the commands and exit codes `agent-config` calls. Contract tests guard them. ~~Nexus provides the `agent-switch` command too~~ (withdrawn by O7, 2026-11-30): the `agent-switch` command is Switch's alone, and Nexus answers it only through Switch's bridge (R20); with Nexus alone, `agent-config` has to find `agent-nexus` (`road-to-nexus-beside-switch.md`, Phase 3). Shared wire schemas live as fixtures in this repository and `agent-config` vendors them; nothing is published for it. |
| R11 | Where do planning, non-goals and ADRs live? | **Follows R3:** each module keeps what its line brings. What binds both products is written once at the root; this includes none of the existing files until someone names it. |
| R12 | Are the two release lines merged? | **Decided by owner 2026-11-30:** "in den main von agent switch? gar nicht. Im main ist v2 und agent switch kann darauf basieren. v3 ist schon nexus und sollte dahin gehen". |
| R13 | What do modules keep of the repository-wide files? | **Agent's call:** each module keeps its `.gitignore` (nested rules), `LICENSE` (the npm tarball ships it) and its assets under `.github/`. Workflows, `SECURITY.md` and the one lockfile belong to the root. |
| R14 | Where do the old clone's ignored `agents/` files go? | **Council 2026-11-30, 2 of 2:** nowhere. The drops span several products and were never assigned; they stay in the old clone, which 3.7 may not release before the owner saved or dismissed them. `agents/evidence/council-2026-11-30.md` |
| R15 | Do cutover dates keep 1.3 open? | **Council 2026-11-30, 2 of 2:** no. The script and its checks close 1.3; each date moved verbatim to the step where it happens (1.8, 3.2). |
| R16 | Does the missing CI keep 1.6 open? | **Council 2026-11-30, 2 of 2:** no, once a local macOS build shows the last release's names; the dry run on all three platforms moved to 1.8. |
| R17 | When does Phase 6 run? | **Council 2026-11-30, 2 of 2:** after both cutovers. While both old lines are still developed, moving or unifying files turns every catch-up into merge work, and unifying diverged modules changes the released product at the same time as the migration. 6.2 and 6.3 therefore depend on 1.8 and 3.2. **Amended by council 2026-12-07, 2 of 2 (option B):** the first reason has shrunk (old `main` unchanged at `527de08` since 2026-11-30, Switch developed here, the 3.2 patch touches a known file list), the second holds. Now allowed: shapes identical in both GUIs (6.2) and account modules identical in code with closed imports (6.3), behaviour unchanged, never a file of the 3.2 patch. Diverged modules still wait: "Nexus wins" (6.1) is a per-module product decision Switch's owner accepts, after 3.2 is caught up. Revisit-if: old `main` gets another commit, the 3.2 patch grows into the account layer, or a moved file appears in its file list (it is written against old `main` and already does not apply here as-is, 2026-12-07; the catch-up of 1.3 carries it). Record: `agents/runtime/council/responses/r17-reopen.md` (machine-local). |
| R18 | What of `agents/` is committed? | **Pull request #2, merged 2026-11-30:** only ADRs, decisions, overrides, settings, knowledge, memory and active roadmaps. Evidence, maps, archived and parked roadmaps and the dashboard stay on the machine; history keeps the earlier copies, and a catch-up (1.3) leaves them out. A verify line below that names `agents/evidence/` is checked on the working machine, and its result is noted at the step. Scope, 2026-12-01 (arena, `road-to-agent-config-in-the-platform.md` D5): the platform's own `agents/` and those of Switch and Nexus; `apps/agent-config/agents/` stays tracked, since AC's scripts read it. |
| R19 | How far does either-or go, and in what order? | **Superseded by O7 and R20 (2026-11-30);** what stays: exclusion is promised only between versions that know each other, and a Switch with the bridge ships before a public Nexus. Was: **Council 2026-11-30:** exclusion is promised only between versions that check for the other product, and such a Switch ships before a public Nexus; going back is supported to the first Switch that does. Switch keeps what it does not understand; a later replace refuses when Nexus-only rules in use would behave differently, waits for running sessions, and keeps copies of changed files only, never of credentials. First slice: writers keep unknown data and detection refuses. One of two seats wanted a new package that owns the shared command; not needed for the first slice. |
| R20 | How do the two products work side by side (O7)? | **Agent's call, 2026-11-30.** (a) Nexus ships the command `agent-nexus` only, so two global installs never collide on a command name. (b) Switch passes every command on to the Nexus CLI it finds (the package beside its own in the same `node_modules`, else `agent-nexus` on PATH; run with the same Node), unchanged, with its exit code. It keeps `version`, `update`, `check-update`, `uninstall` (refuses, it would delete the shared folder) and `nexus-bridge`; `AGENT_SWITCH_BRIDGE=off` keeps every command. (c) Nexus is the one writer: Switch's daemon steps down at start and within 15 s when Nexus appears (also when Nexus sits in another npm prefix than the service's PATH shows), and removes its own service registration by label and path; the shared manifest only while it is still Switch's. Nexus' daemon waits up to 60 s for a Switch daemon holding the lock (not on Windows yet), then fails so the service manager retries. (d) Both apps stay usable: Switch's app opens its window, which works through Nexus, starts no engine of its own and shows a bar that points to Nexus; Nexus' app shows a bar while Switch is installed too. Each bar says one of the two is enough and can be closed (owner, 2026-12-01: "Infobar im Programm"). (e) Nexus recognises a Switch with the bridge by the file `dist/nexus-bridge.js` in the installed package, not by a version number; beside an older Switch its setup commands refuse as before. (f) Hooks and status line are found by their marker and recorded command, so a reinstall from either side replaces the other's entry instead of adding one. Pinned by `tests/side-by-side.test.mjs` and the bridge tests of both modules. |
| O3 | Does a standalone Agent Browser belong in this platform? Options: **1** not now — agents get a second seat per account and a gate on host browser tools (`apps/agent-nexus/agents/roadmaps/road-to-a-browser-the-agent-enters-by-its-own-door.md`); the app keeps named triggers. **2** a person's browser pane inside Nexus (one account per tab, no agent control). **3** an Electron app (per-tab accounts, no store extensions). **4** a Chromium fork (everything incl. extensions; security patches at Chromium's pace on three platforms). | **Open, owner.** Proposal: 1. Browser protection no longer waits on this answer (harness Phase 9 entry changed 2026-12-04). |
| O4 | Gate for merging `dev/v3` into `main`. | **Answered, owner 2026-11-30:** "in den main von agent switch? gar nicht." See R12. |
| O5 | A further product, a software factory. The owner asked, if a product of its own makes sense: "plane dieses vollständig als weiteres Produkt innerhalb des Agent-Platform-Monorepos". | **Open, owner:** whether and when. It would live in `apps/<name>/` with its own roadmap; nothing in this one waits for it. Candidates planned 2026-12-02, each gated on this answer: Agent Space (E1 of `road-to-a-memory-that-travels-with-its-owner.md`, answered for Space alone by the owner 2026-12-09: yes, CLI first, as `apps/agent-space/`; the other candidates stay open here) and the software factory (O8 of `road-to-a-solved-task-at-the-bare-price.md`, which keeps the owner's "als weiteres Produkt" over a supplied plan's "not a separate product"), and the clipboard/drop/screenshot product with its launcher bar (`apps/agent-nexus/agents/roadmaps/road-to-one-bar-for-launch-copy-drop-and-shot.md` O1), hosted by Nexus until this answer (`inbox-2026-12-d/m5`). |
| O6 | Is "no new HTTP listener" a platform-wide rule? Feature proposals ask for a loopback viewer, webhooks and a phone client. | **Open, owner.** Until answered: no listener is added. A hosted sync service (`road-to-paid-that-takes-nothing-back.md`) adds no listener to a product; a webhook-started factory pilot would, and waits for this answer. Evidence page from a system that runs a listener: `apps/agent-nexus/agents/evidence/intent-2026-12/listener.md` (local) (recommends nothing; `inbox-2026-12-d/m4`). |

## Phase 0 — Planning home

- [x] **0.1 Make this folder a git repository** (`git init`, local only, no
      remote). It is the future platform repository. `.gitignore` covers
      `.idea/`, `agents/tmp/`, `agents/tmp.old/`, `agents/state/`,
      `agents/runtime/`. Owner runs it or approves it in the turn.
      verify: `git log --oneline` shows the commit carrying this roadmap;
      `git status --ignored` lists the inbox as ignored.

## Phase 1 — The platform repository with both products

Moves and identity only, no behaviour change.

- [x] **1.1 List the open branches and worktrees** (T6), each with the line it
      belongs to (`main` or `dev/v3`) and its fate: merge into that line, or
      abandon. Nothing has to stop: work continues in the old repository until
      the line's cutover (1.3), and reaches the platform through its line.
      verify: the list in `agents/evidence/` has a line and a fate for every
      unmerged branch.
- [x] **1.2 Import both lines** per R2. `main` → `apps/agent-switch/`,
      `dev/v3` → `apps/agent-nexus/`, each with everything its line has
      (`src/`, `gui/`, `tests/`, `docs/`, `starlight/`, `scripts/`, `agents/`,
      package, TypeScript and Taskfile files, the Markdown files; `relay/` on
      `dev/v3` only). Repo-wide files stay at the root: `.github/`,
      `.gitignore`, `LICENSE`, `SECURITY.md`; `.claude/` is split by content.
      Old tags are imported as `legacy/switch/<x.y.z>` (T17). The old clone's
      ignored `agents/` parts stay there (R14).
      verify: each module differs from its branch tip only by the repo-wide
      files (R13); `git log --follow` on one file per module reaches the commits from
      before the move; an old commit hash resolves; no tag matches a workflow
      tag filter.
- [x] **1.3 Repeatable catch-up and a cutover per line.** A root script brings
      later commits of an old line into its module: merge them into the line's
      moved branch in a temporary clone, so renames carry them into the module,
      then merge that branch here. Old hashes are kept; where platform and old
      line disagree on paths or identity, the platform wins. **Cutover**, after
      which a line is developed only here: `dev/v3` when 1.8 is green; `main`
      when the bridge release 3.2 is out. The owner confirms each date.
      verify: after a catch-up `git rev-list origin/<line> --not HEAD` is empty,
      only that module changed, and the identifier test of 1.5 (once it exists)
      is green.
- [x] **1.4 A test setup that cannot touch the owner's installation** (T21).
      Automated tests run with a temporary `HOME` and `AGENT_SWITCH_HOME` and a
      separate tmux socket. Anything that installs the service, starts the
      desktop app, writes a keychain item, a shell file or `.claude.json` runs
      only under a separate OS user or in a virtual machine, until the fixed
      paths of T21 follow the override and development builds carry their own
      service and command names.
      verify: a test fails when a path resolves under the real home while the
      override is set; the real service entry is unchanged after the suite.
- [x] **1.5 Give Nexus its identity** (R4, T20) before anything builds it: npm
      `@event4u/agent-nexus`, bundle id `com.event4u.agent-nexus`, product and
      binary names, update source and tag prefix. Nexus also provides the
      `agent-switch` command (R10); `~/.agent-switch` stays the state root a
      replace takes over (Phase 5). *Changed by O7 (2026-11-30): Nexus ships
      `agent-nexus` only; `~/.agent-switch` stays the shared state root.*
      verify: a test pins both modules' identifiers; the release workflow
      refuses a Nexus build that carries Switch's bundle id or npm name.
- [x] **1.6 Repoint everything that names a path**: one root `.github/` with
      workflows per module (the two lines' workflows are combined by hand),
      Tauri `frontendDist`/build commands, `.gitignore`, the code map
      generator, and every script that resolves the repo root.
      verify: a local macOS build of Switch shows the artifact names of the
      last release; its `npm pack` file list matches, apart from paths that no
      longer exist; both modules' tests are green; contract tests for R10 are
      green for both.
- [x] **1.7 Root `package.json` becomes the private workspace root**:
      `"private": true`, `"workspaces": ["apps/*", "packages/*"]`. Needs the
      two package names of 1.5.
      verify: `npm ci` at the root and the consumer smoke are green; no tarball
      holds a `workspace:` reference.
- [x] **1.8 Create `event4u-app/agent-platform` and push.** Hard Floor: a new
      public repository publishes this folder's planning files too, so the owner
      reviews the file list and confirms in the turn. Only the new main branch
      and `legacy/` tags are pushed, plus branches listed in 1.1.
      verify: a catch-up (1.3) ran just before the push; the release dry run on
      all three platforms builds the same artifact names as the last release;
      the `dev/v3` cutover date, confirmed by the owner, is written here;
      `gh release list` on the new repository is empty after the push;
      `gh repo view event4u-app/agent-platform` resolves; CI green on all three
      platforms; no file under `agents/tmp.old/` in the remote tree.
      State 2026-11-30: repository created and pushed, no releases. Release dry
      run of Switch (run 46384235855, commit `930eb63`): Linux, macOS and
      Windows built, six asset names equal to release 2.14.3; the two the
      publishing steps add (`.app.tar.gz`, portable exe) are not built by a dry
      run.
      Done: **cutover of `dev/v3`: 2026-11-30**, confirmed by the owner on
      2026-12-01; Nexus is developed here from then on. Checked again on
      2026-12-01: no release in the new repository, the old repository's two
      lines hold nothing missing here, `main` green on all three platforms, no
      `agents/tmp.old/` in the remote tree.

## Phase 2 — The new repository can release and document

- [x] **2.1 Two channels, `switch-v*` and `nexus-v*`**: release and npm
      workflows trigger by prefix; every update lookup (T11) lists releases and
      keeps only its own prefix instead of `/releases/latest`. Test first.
      verify: with a mixed list, each product resolves only its own;
      `switch-v2.15.0` compares as 2.15.0; a release dry run of one product
      never appears as an update to the other.
- [x] **2.2 Point code and docs at the new repository**: update repository,
      `package.json` `repository` and `bugs`, README and in-app links to
      `github.com` and `github.io`. Identifiers in T5 stay with Switch, pinned
      by the test of 1.5.
      verify: `git grep -nE 'event4u-app(\.github\.io)?/agent-switch'` in
      the new repository lists only history documents named here (any `agents/`
      tree, `apps/agent-nexus/docs/design/`, links to old pull requests and
      release tags in test data, the importer's source address; the whole list
      is enforced by `tests/links.test.mjs`); the
      identifier test is green.
- [ ] **2.3 Docs site with one section per product** (R7), published from the
      new repository.
      verify: the Agent Switch section is reachable at the new URL; a list of
      every old page URL with its new target exists in `agents/evidence/`.
      State 2026-11-30: the site builds with both sections and the redirect list
      exists. Open: GitHub Pages is not switched on for the new repository, and
      publishing is the owner's confirmation (`Build docs`, run by hand).
      blocked: publishing is outward (owner switches on GitHub Pages for the
      new repository and confirms the `Build docs` run); screened again 2026-12-07.

## Phase 3 — Hand over the Switch users, retire the old repository

The order matters: the new source answers before any client asks it, and the
old repository is archived last.

- [ ] **3.1 Publish `switch-vX` in `agent-platform`** with the GUI assets built
      from the bridge commit, without publishing to npm.
      verify: the release lists all platform assets; their sha256 match the
      bridge build.
      blocked: outward release, owner confirms in the turn; needs the bridge build of 3.2.
- [ ] **3.2 Ship bridge release `X` from the old repository** (R8): npm and
      GitHub release, changing only the update source, the tag reading and the
      links, including the app's allowed link list (`tauri.conf.json`
      `plugins.shell.open`), without which update links stay blocked. Hard Floor: owner confirms in the turn.
      verify: `gh api repos/event4u-app/agent-switch/releases/latest` returns
      `X`; `npm view @event4u/agent-switch version` is `X`; a catch-up (1.3)
      brought the bridge commits here; the `main` cutover date, confirmed by the
      owner, is written here.
      State 2026-11-30: the change is prepared and tested as a patch against the
      old `main` at `527de08`, kept on the owner's machine under
      `agents/runtime/bridge/` with the release steps. Not applied, no version
      chosen, nothing released. A `switch-v*` release of the new repository
      (3.1) has to exist before any client asks.
- [ ] **3.3 Prove the handover on real installs** of 2.14.3 on macOS, Linux and
      Windows: GUI with default settings (installs by itself, T12), auto-update
      off (notice only), CLI only (`agent-switch update`). Also one install
      older than 2.14.
      verify: `agents/evidence/handover-<date>.md`: each case ends on `X`, asks
      only `agent-platform` afterwards, keeps accounts, settings and the macOS
      privacy grant. **Stop rule:** a case that fails is fixed with a later
      bridge release before 3.4; nothing is archived.
      blocked: real installs on three platforms after `X` exists (3.2).
- [ ] **3.4 Move npm Trusted Publishing** to `event4u-app/agent-platform`
      (owner, on npmjs.com), for both package names.
      verify: the next `switch-v*` release publishes from the new repository
      with provenance.
      blocked: owner, on npmjs.com.
- [ ] **3.5 Redirect the old docs**: the old Pages site is deployed one last
      time with a redirect page per URL from 2.3.
      verify: a sample of old URLs, including README links on npm for older
      versions, lands on the matching new page.
      State 2026-11-30: `scripts/build-docs-redirects.mjs` builds one redirect
      page per old address and a `404.html`; `tests/docs-redirects.test.mjs`
      holds the page list of release 2.14.3 against it, and all 27 targets were
      found in a local build of the new site. Not deployed.
      blocked: deploying the old Pages site is outward (owner confirms in the
      turn) and needs 2.3's new site published first; screened again 2026-12-09.
- [ ] **3.6 Point `agent-config` at the new repository** (T16): its own
      repository, its own change and release.
      verify: `git grep -n 'event4u-app/agent-switch' -- src README.md docs`
      in `agent-config` is empty or lists only history; detection and the link
      still work against Switch `X`.
      blocked: another repository's change and release; needs `X` (3.2).
- [ ] **3.7 Retire `agent-switch`**: README replaced by the pointer, repository
      archived. Never deleted, no later release there. Hard Floor.
      verify: before archiving, a catch-up (1.3) shows no commit of either line
      missing here; the owner saved or dismissed the ignored `agents/` files of
      the old clone (R14); the repository is archived; `releases/latest` still returns
      `X`;
      a fresh 2.14.3 install still reaches `X` and then the new source.
      blocked: Hard Floor, owner; after 3.3–3.6.

## Phase 4 — Nexus is the superset, each product stands alone

- [x] **4.1 Parity audit** (T19): each `main` change Nexus lacks as a patch, and
      the follow card, is marked present, to port, or not wanted (owner). Changes
      to Switch made after the import join the list.
      verify: the table in `agents/evidence/` has no open row.
- [x] **4.2 Port the gaps into Nexus**, test first.
      verify: Nexus' CLI snapshot covers every Switch command; each ported row
      names its test.
- [x] **4.3 Switch stays independent**: a CI gate builds and tests Switch on
      every push and fails on any import from `apps/agent-nexus/`.
      verify: the gate is red on a planted import and green without it; on a
      Switch-only install an approved switch request reaches `done` (R9).
- [x] **4.4 Least privilege per product**: Switch's Tauri capabilities are no
      wider than in the last release before the move; Nexus replaces
      `"args": true` with enumerated commands and sets a CSP instead of
      `"csp": null`.
      verify: a capability test per product; the Nexus window cannot run a
      CLI command outside its list.
      Done 2026-11-30, by tests: `apps/agent-switch/gui/src/capabilities-baseline.test.ts`;
      in `apps/agent-nexus/gui` the Rust tests of `src-tauri/src/cli.rs` and the
      `capabilities`, `cli-allowlist`, `csp` and `term-op` tests. The macOS release
      build started the same day against an empty state: 46 command line calls,
      none refused; the four that failed lacked profiles. The packaged Nexus app
      has not been used by hand: before the first Nexus release every
      window, terminal operation and CLI-backed screen is tried on macOS, Windows
      and Linux. Open for the owner: the permission-rule field of the settings
      screen still accepts a rule as broad as `Bash(*)`.
      Arena 2026-12-12 (16 seats, neutral prompt; options "Accept it, as today" /
      "Accept it with a visible warning that names what it allows" / "Refuse `Bash(*)`
      and rules equally broad; narrower rules only"; record
      `agents/runtime/council/arena-2026-12-12/`, local): **accept with a visible warning,
      14 of 16.** Reason: the person keeps control of their own profile and sees what the
      rule allows. Dissent (2): refuse, so nobody grants unrestricted shell by accident.
      Revisit if a broad rule is set without the person reading the warning (a support
      case). To build (a later lane, en + de): the warning in the settings screen.
      done: (2026-12-12) the warning is built and the field still accepts and sends the rule.
      A rule that allows every use of its tool (`Bash`, `Bash(*)`, `Bash(:*)`, `PowerShell(*)`,
      `Edit(//**)`, `WebFetch(domain:*)`, `WebSearch`, `mcp__server`, `mcp__server__*`) shows,
      under the add field and as a notice over the rules already in the file, what it allows,
      "unless an ask or deny rule covers it" (en + de); the collapsed section summary counts
      them. Directory-scoped rules (`Read(**)`, `Edit(~/**)`, `Bash(git *)`) and single MCP
      tools get none. `claude-settings rule allow … on` writes the rule as before and prints
      the warning on stderr, or adds `warnings` to `--json`. No setting: display only, the
      arena's default. Tests: `apps/agent-nexus/tests/broad-rule.test.ts` (case table, GUI
      copy identical), `tests/claude-settings.test.ts`, `gui/src/claude-settings.test.ts`,
      `gui/src/redesign/screens/settings/claude.test.tsx`; Agent Switch has no such field.
- [x] **4.5 Each product is findable on its own** (R7): README, npm page, docs
      section and release titles for both; the root README opens with both and
      the either/or choice. *Since O7 the root README names the three ways to
      install instead.*
      verify: both npm pages link to their own docs section; a reader of either
      section never needs the other to install.

## Phase 5 — Install either, or both

Rewritten 2026-11-30 for O7: the exclusion of the earlier plan became a bridge
(R20). No public Nexus release before this phase is green and the name search
of the risk register is done. The parallel lane for either/or (preinstall
refusal, replace in both directions, ownership record) reached main as PR #6;
the merge of 2026-12-01 kept the ownership record and the replace as an option
and removed the preinstall refusal, by owner decision
(`road-to-nexus-beside-switch.md`, 4.1).

- [x] **5.1 Ownership of shared resources**: `~/.agent-switch` and the link
      contract are shared; the service, autostart and command each have one
      owner: alone, the installed product; together, Nexus (R20 c, d). The
      `agent-switch` command is Switch's alone.
      verify: the R10 contract tests pass against a Nexus install; a test proves
      one writer on the state root; with both installed, only Nexus' service is
      registered.
      State 2026-12-01: `owner.json` in the state folder names the one owner of
      folder, service label and login item; every writing command and the
      service obey it (`src/ownership.ts`, `tests/ownership.test.ts`, merged from
      PR #6). Beside Switch, Nexus is never fenced by a record of Switch's and its
      `activate` takes the record over; Switch, fenced by Nexus' record, passes
      its commands on through the bridge. The contract tests ask each built
      module for its own command, `tests/contract/one-writer.test.mjs` proves one
      writer, and Switch's daemon steps down beside Nexus
      (`apps/agent-switch/tests/nexus-bridge.test.ts`). The R10 contract tests
      run against a Nexus-only install (`road-to-nexus-beside-switch.md` 3.3,
      2026-12-08).
      Full-path entries (2026-12-08 feat/v3-i18n-round3c for MCP entries,
      unified 2026-12-09 chore/platform-round7): a replace never edits an entry
      of the person's own (the files can hold credentials, the replace keeps no
      copies); it names each one whose command runs the other product by a full
      path the replace removes: its npm global-bin shim (on Windows also
      `.cmd`/`.ps1`/`.exe`) or anything inside its package folder, compared
      after normalising (and without case on Windows). A bare command or a
      wrapper of the person's own is not named. One scanner, `pathEntries` in
      both apps' `src/replace.ts`, reads each Claude profile's `settings.json`
      (hooks without the managed marker, type `command` or none: the executable
      of each command in the shell line and a `node` executable's first
      argument; and `mcpServers`) and `.claude.json`, `~/.claude.json`
      with its per-project servers, `~/.cursor/mcp.json`, the `.mcp.json` and
      `.cursor/mcp.json` of each project folder those files list, and each
      Codex profile's `config.toml` `[mcp_servers.<name>]` `command` and `args`.
      A server's command is one path; `args[0]` counts only after a `node`
      command. Nothing is named when no uninstall is scheduled. TOML is read
      in one pass (multiline strings, quoted keys, exact headers); `\\?\`
      prefixes are removed on Windows; `..` is resolved lexically, not through
      symlinks. The plan lists each entry ("leave unchanged: file: entry runs
      path …"; a project-scoped Claude server is `MCP server <name> (project
      <folder>)`); the finish names them once per file and kind (hooks / MCP
      servers) with the command to use and a warning to check the arguments.
      Only file, entry name and path are shown, never another field. Best
      effort: a file that cannot be read or parsed is skipped, and the scan
      never fails the finish. The managed hooks are carried by their
      `asw_managed` mark as before.
      done (2026-12-09): every verify item holds — R10 against a Nexus-only
      install (that roadmap's 3.3), one writer (`tests/contract/one-writer.test.mjs`),
      Switch's daemon steps down beside Nexus (`nexus-bridge.test.ts`); the last
      open remark is closed by the full-path report (`tests/replace.test.ts`,
      including "<platform>: an MCP entry that names the other product's command
      by full path is named afterwards, never edited" on darwin, linux and win32:
      Nexus 73 pass, Switch 74 pass). Rewriting such entries stays out: they are
      the person's own (lane decision, PR chore/platform-round7).
- [x] **5.2 Bridge instead of exclusion** (R20): Nexus ships `agent-nexus` only;
      Switch passes its commands on beside Nexus; Nexus accepts a Switch that has
      the bridge and refuses an older one.
      verify: the bridge tests of Switch (finding Nexus beside the package, on
      PATH and through the Windows shim; local commands; a command and its exit
      code reaching a Nexus CLI end to end; `uninstall` refusing; the daemon
      stepping down), the guard tests of Nexus (a bridged Switch blocks nothing,
      an older one is told to update), `tests/side-by-side.test.mjs`, and the
      Switch app's gate test (beside Nexus it claims nothing and starts no
      engine).
      Done 2026-11-30, by those tests on macOS. Nothing ran on a real Windows or
      Linux machine, and no real global install of both was tried:
      `road-to-nexus-beside-switch.md`, Phase 1. The npm preinstall refusal of
      PR #6 was removed in the merge of 2026-12-01: both may be installed (O7).
- [ ] **5.3 Side by side on real machines, in every order**: Switch then Nexus,
      Nexus then Switch, removing either one; accounts, usage history and
      routing survive each step; the macOS privacy grant per bundle is
      documented.
      verify: `road-to-nexus-beside-switch.md` Phase 1 is closed.
      blocked: real installs on macOS, Linux and Windows (that roadmap's 1.1–1.6
      are all open); screened again 2026-12-09.
- [ ] **5.4 Optional replace, in both directions**: for who wants one product
      only, `replace` moves the service, login item and managed hooks to the
      product it is run from and uninstalls the other's package with its
      command; going back keeps the account data, also when Nexus wrote it in a
      newer format. It is never required: both may stay installed.
      verify: an end-to-end test on all three platforms; profiles, usage
      history and routing survive both directions.
      State 2026-12-01: built in both directions, recoverable and abortable, and
      refuses while sessions run or Nexus-only rules are in use (`src/replace.ts`,
      `tests/replace.test.ts`, and the round trip of both built command lines in
      `tests/contract/replace-roundtrip.test.mjs`, which CI runs on all three
      platforms with stand-ins for the system tools); each product installs and
      checks its own command. `agent-switch replace` stays in Switch beside
      Nexus, so it takes over from Nexus instead of being passed on. Open: a run
      on real installs of each platform, including the macOS permission prompts.
      blocked: real installs on three platforms, including the macOS permission
      prompts; screened again 2026-12-09.

## Phase 6 — Shared code

Starts after both cutovers (R17); since the amendment of 2026-12-07 the identical
shapes and account modules may move before 3.2, diverged modules may not. Each
step removes one duplicate. 6.1 is done;
rerun `scripts/divergence.mjs` before 6.2.
2026-11-30: asked whether to start earlier now that the old repository's work is
here; one council seat answered (only the shared types and byte-identical files
now), the other did not, so R17 stands.

- [x] **6.1 Inventory the divergence** of the account layer between the two
      modules and order the modules to unify.
      verify: the list in `agents/evidence/` names, per module, which behaviour
      wins.
- [x] **6.2 `packages/protocol`**: only the shapes both products use. Chat and
      session shapes stay in Nexus.
      verify: both GUIs import the shared shapes type-only; changing one fails
      `tsc` in both until handled; the engine's capability keys
      (`apps/agent-nexus/agents/roadmaps/road-to-parts-that-say-what-they-can-do.md`
      1.2) move with the shapes, with their catalog test.
      progress (2026-12-07): `packages/protocol` holds 17 shapes of both
      `gui/src/ipc.ts` (and `ProviderId` of `transforms.ts`), types only,
      vendored to `gui/src/vendor/protocol` and re-exported type-only, so no
      importer changed; both GUI bundles are byte-identical before and after;
      changing `ActivityEntry.ok` failed `tsc` in both GUIs. Tests:
      `packages/protocol/test/shapes.test.mjs`, `tests/protocol-vendor.test.mjs`.
      progress (2026-12-07, second slice): `ToolingId`, `ToolingIdentity`,
      `ToolingEntry`, `UsageHistorySample`, `UsageHistoryProfile` and
      `SwitchRequestRow` (byte-identical in both `ipc.ts`) moved the same way,
      23 shapes now; renaming `ToolingEntry.hint` failed `tsc` in both GUIs
      (`src/vm/build.test.ts`). Same tests.
      progress (2026-12-08, third slice): `ProfileLabel`, `AutoSwitchTag`,
      `AutoSwitch` and `AutoSwitchMap` moved too, 27 shapes now. `ProfileLabel`
      became the literal union in the package; each `transforms.ts` keeps its
      runtime `PROFILE_LABELS` as `as const satisfies readonly ProfileLabel[]`
      and re-exports the type, so no importer changed. Renaming
      `AutoSwitch.threshold` failed `tsc` in both GUIs; both GUI suites pass
      (Nexus 2819, Switch 654), the drift test and the package tests are green.
      done (2026-12-08): every shape both `ipc.ts` carry identically has moved.
      What stays, each with its reason: `SelfUpdateResult` differs by the update
      source until 3.2 changes it in the old repository (it moves after the 3.2
      catch-up); the capability keys stay in Nexus (below).
      Capability keys stay in Nexus: they have one consumer (Switch has no
      engine, T18), so moving them contradicts this step's first sentence
      ("only the shapes both products use"); they move when a second consumer
      imports them, or when the owner says the verify line's half wins.
- [ ] **6.3 `packages/accounts`** (was `packages/core`; renamed by the owner's OQ-S3
      answer of 2026-12-05, `road-to-one-session-behind-every-door.md`) per R5,
      module by module in the order of 6.1.
      verify: both builds bundle it; the Switch tarball has no `dependencies`
      key (the optional `playwright` entry stays as it is) and no `workspace:`
      reference; both modules' tests stay green after each module.
      progress (2026-12-07): `keychain`, `agy-keychain`, `credentials` and
      `locks` (identical code, closed imports) live in `packages/accounts`,
      vendored to `src/vendor/accounts`; each app's file re-exports the copy.
      Switch pack: no `dependencies` key, no `workspace:`. Tests:
      `packages/accounts/test/` (30), `tests/accounts-vendor.test.mjs`; Switch
      1121 and Nexus 2824 tests pass, as before.
      blocked: the other modules are diverged; R17 as amended keeps them until
      3.2 is caught up and Switch's owner accepts each module's winner.
      Re-screen 2026-12-08 (`scripts/divergence.mjs`): old `main` still `527de08`
      (the revisit trigger has not fired); 72 modules diverged, none movable.
      Identical with closed imports and not yet moved: `history.ts`, `notify.ts`,
      `keep-unknown.ts`, `privacy-status.ts`, `release-notes.ts`,
      `link/candidates.ts`, `link/pace.ts`, `link/summary.ts`. They are not
      account modules by name (history, notify and the `link/` files belong to
      other roadmaps' surfaces), so whether they belong in `packages/accounts`
      is a placement question for the owner; nothing was moved.
      Re-screen 2026-12-11 (`scripts/divergence.mjs`): `history.ts` has diverged
      (33 lines) and `session-pin.ts` is newly identical. Closed imports measured
      by hand, because the script's column only follows runtime chains into
      engine directories. Of the not-yet-moved identical modules, only
      `keep-unknown.ts`, `notify.ts` (imports `keep-unknown`) and
      `release-notes.ts` import nothing from a module that differs between the
      apps. `privacy-status.ts` and `session-pin.ts` import only a type from a
      diverged module (`QuarantineState` from `store-guard`, `ProviderId` from
      `providers`), and that type is identical in both apps, so they could move
      together with the type. `link/candidates.ts` (type `AccountLimits`, which
      differs), `link/pace.ts` and `link/summary.ts` (runtime imports of `raise`
      and `requests`, which differ) cannot move yet.
      Placement of the three closed modules was put to a panel (the lane brief
      reports the AI council's seats not answering since 2026-12-07, an
      agent-config issue; one independent Opus agent and Codex, same
      neutral prompt, options "1 packages/accounts, 2 a new shared package,
      3 leave per app"). Split: Opus chose 1 for `keep-unknown` (the account
      modules `profiles`, `rebind`, `pools`, `mappings` import it, and today's
      `vendor.mjs` rewrites only package-local imports) and 3 for `notify`
      (session telemetry, one module) and `release-notes` (four copies, CLI and
      GUI per app; moving the CLI copy alone removes no duplicate). Codex chose 2,
      `packages/app-support`, for all three, with `release-notes` vendored into
      both CLI and GUI trees. Split verdict, so nothing moved; the placement is an
      owner question. Record: `agents/runtime/council/panel-6-3-placement-prompt.md`
      and `responses/panel-6-3-placement-{opus,codex}.md` (machine-local).
      Arena 2026-12-12 (the owner routes such questions to the council or an arena; the
      council's seats unanswered since 2026-12-07; 16 seats — 12 Claude over six profiles,
      2 Codex, 2 Antigravity — each alone, neutral prompt, options "`packages/accounts`" / "A new shared package (e.g.
      `packages/app-support`)" — for `release-notes` "…, vendored into CLI and GUI" — / "Leave a
      copy per app"; ≥ 60 % decides; record
      `agents/runtime/council/arena-2026-12-12/`, local): **a new shared package for all
      three** — `keep-unknown` 2: 12 · 1: 4; `notify` 2: 15 · 3: 1; `release-notes` 2: 16
      (vendored into CLI and GUI). Reason: none of them is an account module; one neutral
      package removes every copy, the GUI copies of `release-notes` included. Dissent: 1 for
      `keep-unknown` (the account modules import it and `vendor.mjs` rewrites only
      package-local imports, so `packages/accounts` then has to import a sibling package);
      3 for `notify` (one seat: keep it per app until vendoring resolves cross-package
      imports). Name proposed by the panel's Codex seat: `packages/app-support`. Revisit if
      `vendor.mjs` cannot rewrite an import from `packages/accounts` into the new package:
      then the placement of `keep-unknown` goes back to a vote (no fallback was voted). These three are no longer
      blocked on the owner; the other modules stay blocked as above.
      progress (2026-12-12): the three moved as voted. `packages/app-support` holds
      `keep-unknown`, `notify` and `release-notes`; its `bin/vendor.mjs` writes all three to
      each app's `src/vendor/app-support` and `release-notes` alone to `gui/src/vendor/app-support`
      (no `node:` import reaches a GUI); each app's four files are re-exports. The revisit
      trigger did not fire: no module in `packages/accounts` imports `keep-unknown` (the
      importers are the apps' `profiles`, `rebind`, `pools`, `mappings`, which have not moved).
      Switch's shared-writes lint now scans `vendor/app-support` too, so `notify`'s in-place
      write stays listed instead of disappearing from view. Switch pack: no `dependencies`, no
      `workspace:`, `dist/vendor/app-support` in the tarball. Tests:
      `packages/app-support/test/package.test.mjs`, `tests/app-support-vendor.test.mjs`, each
      app's `tests/release-notes.test.ts`; Switch 1327, Nexus 4944, GUIs 672 and 3842 pass.
      Panel 2026-12-12 (store guard): after #148 and #149 (`fix/switch-quarantine-confined`, since merged),
      each app's `src/store-guard.ts` differs from the other only in `PRODUCT` (line 21) and a comment
      (line 14), and on #149's branch `src/store-guard-io.ts` only in `PRODUCT` and comments, both on
      app-support's `plain-dir` / `plain-read`; `privacy-status.ts` is identical and imports only the
      type `QuarantineState` from the guard. Question: move the three into `packages/app-support`
      with the product injected, or keep them per app with the twin test. Classified
      council-decidable (internal, reversible placement, behaviour unchanged, no floor lowered); the
      council's seats unanswered since 2026-12-07, so a panel: one independent Opus seat on another
      profile and Codex read-only, same neutral prompt, options "1 Move with product injected" /
      "2 Keep twins + twin test". **Both 2: the three stay per app.** Reasons: `store-guard.ts`
      imports `vendor/secret-guard`, another package, and `bin/vendor.mjs` rewrites only
      package-local imports, so the imports are not closed; the two `store-guard-io.ts` behaved
      differently on `main` until #149 picked the confined one, and R17 keeps that kind of winner a
      per-module decision after 3.2; a credential path moves only when nothing else changes with it.
      Both seats name the same risk: `store-guard-io.ts` has no drift guard (it diverged unseen
      before #149), so the twin test grows to cover it (6.4). Revisit, provided the guard is not in
      the 3.2 patch's file list, if any of: 3.2 is caught up and Switch's owner accepts the
      confined `store-guard-io`; `vendor.mjs` rewrites imports of another package (or
      `secret-guard` reaches `app-support` another way); the twin test catches a real drift twice;
      the guard's imports and product-specific parts are redesigned so one shared copy is plainly
      safe (Codex's wording). If moved later: a factory per app (`createStoreGuard({ product })`, no
      module-level setter), each app's `store-guard.ts` re-exports a bound guard so no importer
      changes, the quarantine path stays `guard/quarantine/<product>`, the per-app tests run once
      per product, and `privacy-status.ts` moves in the same change. The run's first Opus answer
      was lost (its printed result was a reply to a stop hook, the transcript not kept); the same
      prompt ran once more, unchanged. Record: `agents/runtime/council/panel-store-guard-placement/`
      (`prompt.md`, `answer-opus.md`, `answer-codex.md`; machine-local).
      Panel 2026-12-13 (session pin): `session-pin.ts` (identical in both apps, pure, its
      only import `type ProviderId` from each app's diverged `providers.ts`; the same union
      is in `packages/protocol/src/shapes.ts:7`, which reaches only the GUIs) was never
      asked by the arena or the store-guard panel. Classified council-decidable (internal,
      reversible placement, behaviour unchanged, no floor touched); the council's seats
      unanswered since 2026-12-07, so a panel: one independent Opus seat on another profile
      and Codex read-only, same neutral prompt, options "`packages/accounts`" / "A new
      shared package (e.g. `packages/app-support`)" / "Leave a copy per app". **Both 1:
      `packages/accounts`.** Reasons: it picks the account that holds a session for
      `routing.ts`, which R5 names in this package's scope (the arena's reason for
      `app-support` was "none of them is an account module"); unlike the store guard, its
      only open import is one type alias, so it closes. Both seats closed it the same way:
      the moved file declares `ProviderId` itself rather than importing `packages/protocol`,
      which would need protocol vendored into each CLI's `src/` and `vendor.mjs` taught to
      rewrite another package's import. Dissent: none. Risk both name: one more declaration of
      the union (a fourth, beside both apps' `providers.ts` and `packages/protocol`, which
      nothing ties to the others); a provider an app adds fails that app's `tsc` at `routing.ts` (checked by
      planting one in Nexus' `providers.ts`), a provider removed is not caught. Revisit if
      the CLIs vendor `packages/protocol` for another reason (then import the type from it),
      or if the two products need different session-ownership rules (then a copy per app
      with a twin test). Record: `agents/runtime/council/panel-session-pin-placement/`
      (`prompt.md`, `answer-opus.md`, `answer-codex.md`; machine-local).
      progress (2026-12-13): moved as voted. `packages/accounts/src/session-pin.ts`
      declares `ProviderId`; `bin/vendor.mjs` writes it to each app's `src/vendor/accounts`
      (its header line added, as for every vendored file); each app's `src/session-pin.ts` is the re-export, so `routing.ts` did not
      change. Tests: `packages/accounts/test/session-pin.test.mjs` (the apps' cases, kept in
      each app too, now against the vendored copy, as with the other moved modules) and
      `tests/accounts-vendor.test.mjs`, whose module list now holds `session-pin` (seen red
      before the move; a planted edit to Switch's vendored copy failed it, re-vendored).
      Still open in 6.3: the diverged modules (blocked above) and `privacy-status.ts`, kept
      per app by the store-guard panel.
      Re-screen 2026-12-15 (`scripts/divergence.mjs`; old `main` still `527de08`, so R17's
      revisit trigger has not fired): 74 diverged, 33 identical, 5 comments only. Identical or
      comments-only and not yet moved, imports measured by hand: `cc-contract.ts` (runtime
      `ROOT` from the diverged `profiles.ts`), `launchers.ts` (runtime imports of `apps`,
      `profiles`, `providers`), `usage-query.ts` (`profiles`, `providers`, `token-freshen`,
      `usage`), `apps.ts`, `cswap-list.ts`, `gui-settings.ts`, `link/store.ts` (each pulls engine
      code) and the three `link/` modules above — none closed, none moved. `privacy-status.ts` stays
      per app (store-guard panel 2026-12-12). Newly closed: `cache-words.ts` (pure, comments differ
      only in the product name, its one import `type CacheReading` from the diverged
      `telemetry.ts`, the type and its two parts byte-identical in both apps).
      Panel 2026-12-15 (cache words): classified council-decidable (internal, reversible
      placement, behaviour unchanged). The AI council ran (`--mode-override api`) and got no seat
      (quorum 0 of 2, `cost_budget_unpriced`), as since 2026-12-07, so a panel: one independent
      Opus seat on another profile and Codex read-only (profile Matze1), same neutral prompt,
      options "1 `packages/accounts`" / "2 `packages/app-support`" / "3 Leave a copy per app".
      **Both 2.** Reasons: presentation code with no account, credential, lock or routing logic,
      so the non-account package; one copy instead of two that can drift. Both: the package
      declares the type itself, as `session-pin` does. Risk both name: the declared type drifts
      from each app's `CacheReading`. Revisit if the two apps' cache types differ, one product
      needs other wording, or a shared telemetry package appears. Dissent: none. Record:
      `agents/runtime/council/panel-cache-words-placement/` (`prompt.md`, `answer-opus.md`,
      `answer-codex.md`) and `responses/cache-words-placement.md` (machine-local).
      progress (2026-12-15): moved as voted. `packages/app-support/src/cache-words.ts` declares
      `CacheTtl`, `CacheState` and `CacheReading`; each app's `src/cache-words.ts` is the
      re-export of `src/vendor/app-support/cache-words.js`, so `sessions`, `rebind` and
      `takeover` did not change. Tests: `tests/app-support-vendor.test.mjs` lists the module
      (seen red before the move) and holds the three types equal to each app's `telemetry.ts`
      (seen red on a planted `CacheTtl` change in Switch, reverted); each app's
      `tests/cache-words.test.ts` runs against the vendored copy.
- [x] **6.4 Twin guard for the store guard's file access** (panel 2026-12-12 at 6.3). Extend
      `tests/store-guard-twins.test.mjs` to `src/store-guard-io.ts`, normalising only the
      `const PRODUCT = "agent-…";` line and the leading comment block above the first `import`
      (on #149's branch lines 1-5 in Nexus, 1-6 in Switch; never every comment), and to `src/privacy-status.ts` byte for
      byte.
      verify: a planted change to one code line of Switch's `store-guard-io.ts` (and, separately,
      one line of its `privacy-status.ts`) makes the twin test fail, seen red, then reverted; the
      test passes on both apps as they stand.
      done (2026-12-12, after #149 merged): `tests/store-guard-twins.test.mjs` compares each
      app's `src/store-guard-io.ts` with the `const PRODUCT = "agent-…";` line normalised and
      only the leading `//` block above the first `import` set aside (a comment below it still
      counts, pinned by its own case), and `src/privacy-status.ts` byte for byte (CRLF-safe).
      Seen red: a planted change to `const HITS` in Switch's `store-guard-io.ts`, and separately
      a trailing space on one line of its `privacy-status.ts`, each failed the test; reverted,
      it passes on both apps as they stand.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| Publishing `protocol`, `core`, chat or SDK packages to npm | A second consumer outside the repository has a merged change importing it. |
| Agent Browser app or package in this repo | O3 answered yes; then its own bundle, never inside Switch or Nexus (unanimous in the arena). Its research targets agent-config (T2); `dev/v3` already has browser code (T1). |
| Startup and tray size work on Switch | A measurement shows a problem. Switch comes from `main` and needs no engine cut (T18). |
| `packages/protocol` gains the sync-service shapes | Phase 3 of `road-to-paid-that-takes-nothing-back.md` opens. |
| Toolchain change to Bun | Reproducible build, lockfile, Tauri and publish comparison; never together with an extraction. |

## Not in this roadmap

- **No merge between the `main` and `dev/v3` lines** (R12).
- **No Agent Memory product inside this roadmap.** The 2026-11-24 ban ("dead
  and stays dead") was lifted by the owner on 2026-12-02 (E2 of
  `road-to-a-memory-that-travels-with-its-owner.md`): Space may be the memory
  Nexus and agent-config use. That work is the Space roadmap's, not this one's.
- **agent-config's move into this repository.** Changed 2026-12-01 (owner,
  E1 there): it moves in as `apps/agent-config/`; that work and its cutover
  are `road-to-agent-config-in-the-platform.md`. Until its Phase 6, R10 holds.
- No change to the identifiers in T5: they stay with Switch (R4). This roadmap
  adds no HTTP listener (O6).
- **No feature work and no further product** (O5). Proposals screened on
  2026-11-30 (`agents/evidence/inbox-screen-2026-11-30.md`) get their own
  roadmaps if adopted. Planned 2026-12-02 as their own roadmaps, none of them
  work of this one: `road-to-one-harness-under-every-product.md`,
  `road-to-a-memory-that-travels-with-its-owner.md`,
  `road-to-a-solved-task-at-the-bare-price.md`,
  `road-to-paid-that-takes-nothing-back.md`, and (same day, later)
  `road-to-privacy-that-holds-in-every-product.md`.
- No history rewrite on import, and `agent-switch` is never deleted.

## Risk register

| Risk | Effect | Guard |
|---|---|---|
| Bridge release is wrong | installed clients keep asking the old source or find nothing | 2.1 test first, 3.3 on real installs, 3.7 only after it |
| A later release in the old repository, or the repository deleted | `X` stops being latest, or late updaters are stranded | 3.7: archived, never deleted |
| Update check before the new source has a release | "no releases", GUI falls back to a cached build | 3.1 before 3.2 |
| Users with auto-update off or CLI only | they stay on the old version until they update | `X` stays latest; 3.3 covers both cases; this is not fully unnoticed |
| npm publishing still bound to the old repository | release from the new repository fails | 3.4 before the next release |
| Planning files published by accident | private notes public | 0.1 ignore list, 1.8 file-list review |
| Old docs links die | 404 from npm pages and README copies | 2.3 URL list, 3.5 redirects before 3.7 |
| Old tags pushed to the new repository | release and npm workflows fire for old versions | 1.2 `legacy/` prefix, 1.8 verify |
| Nexus released under Switch's identity | 2.x users auto-updated into the big program | 1.5 refusal in the release workflow |
| Import of two trees with shared history goes wrong | a module mixes files of both lines | R2 union tree, 1.2 per-module diff |
| Work done in the old repository does not reach the platform | lost work | 1.1 list, 1.3 catch-up, checked at 1.8, 3.2 and 3.7 |
| Both repositories are developed after a cutover | conflicts, two truths | 1.3 one cutover date per line |
| A development build changes the owner's installation | accounts, service or settings damaged | 1.4 |
| The two copies drift further | fixes land in one product only; Nexus stops being a superset | 4.1 list kept current, Phase 6 |
| `agent-config` keeps the old repository name, or finds no `agent-switch` command | detection or the link breaks | R10 contract tests, 3.6, 5.1 |
| `agent-config` on a Nexus-only install | it looks for `agent-switch`, which Nexus no longer ships (O7) | `road-to-nexus-beside-switch.md` Phase 3, before the first public Nexus release |
| Both products installed | two daemons, two writers on one state root | R20: Switch bridges and its daemon steps down; the shared single-instance lock; an older Switch is refused (5.2) |
| A Switch daemon started before Nexus keeps running | Nexus' daemon waits on the lock | Switch checks every 15 s and steps down (5.2); real machines in 5.3 |
| Removing Nexus while Switch stays | Switch's service was removed when it stepped down, and `activate` does not install one | `road-to-nexus-beside-switch.md` 1.3: `agent-switch service install` today; whether the app offers it is decided there |
| Doubled release cost for one maintainer | slower releases, late fixes on one channel | 2.1 one tagged pipeline per product |
| Nexus identity set late | bundle id or npm name changes after release, orphaned installs | 1.5 before any build |
| Name conflict "Agent Nexus" | four AI-agent products and an unscoped npm package use the name; a rights holder objects after release | register search DPMA/EUIPO/WIPO (classes 9/42) before the first public Nexus release; identifiers are scoped, so a rename touches display name and domain first |
