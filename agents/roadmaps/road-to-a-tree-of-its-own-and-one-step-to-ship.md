---
complexity: structural
status: open
tree_pin: f88c7479c
origin: analyze:inbox
estate_offset_exempt: "grep -rliF -e worktreeinclude -e 'pr create' -e 'one button' -e commit_push over agents/roadmaps (incl. later, stubs) and apps/*/agents/roadmaps (incl. later) returned no roadmap that owns a worktree default or a ship step; the hits on 'worktree' (swarm F9/F13/2.6, parts O4, workbench-second-pass 2.1/3.4, AC boots-ready) own one slice each and are reconciled below."
---

# Roadmap: a tree of its own, and one step to ship

> **Source:** `agents/tmp.old/inbox-2026-12-e/m1/` (owner transcript of
> 2026-12-05 with two owner turns and four supplied plans, two per turn).
> Owner: "T3 optimiert Git workflows, workingtrees, etc." (`chat.txt:250`); <!-- md-language-check: ignore -->
> "1 Button für comitten, pushen, etc." (`chat.txt:250`); <!-- md-language-check: ignore -->
> "Platform und das neue AC sollten Workingtrees als eine Basis nutzen." <!-- md-language-check: ignore -->
> (`chat.txt:250`); "Es soll native werden und wir müssen den Umgang damit <!-- md-language-check: ignore -->
> erleichtern und optimieren." (`chat.txt:250`). <!-- md-language-check: ignore -->
>
> **Pins:** `main@f88c7479c` (code identical to `3039c6608`, the plans' pin).
> `NX:` = `apps/agent-nexus/`, `AC:` = `apps/agent-config/`, `PL:` = repo root.
> `T3:` lines and `CC:` lines (Claude Code's own documentation) are what the
> supplied plans read at their pins; nothing outside this tree was fetched in
> this run, so each one is a claim until Phase 0 probes it.
> The supplied plans' "Workspace Core", task entity and operation-receipt store
> are assistant proposals, not owner decisions.

## Goal

A session that changes code works in a git worktree of its own, made in one
shape whoever starts it (app, terminal door, swarm, agent-config). A session
that continues another stays in that tree. Finishing is one preview and one
confirmation for commit, push and pull request; a lost answer is reported, never
repeated. The tree leaves once its work is on the trunk, by the one removal rule
the platform already has.

## Non-goals

- No new git engine, git client, daemon or package; git and `gh` stay the source
  of truth (`PL:agents/roadmaps/road-to-one-platform-repo.md` R5: shared code
  only for a second consumer).
- No agent starting parallel work in a tree nobody asked for (ADR-229 stands for
  that case).
- No automatic merge, force push, branch deletion or `git worktree prune`.
- No repository-declared setup commands (`t3.json`-style); what a tree needs at
  birth stays with `AC:agents/roadmaps/road-to-a-worktree-that-boots-ready.md`.
- No hidden checkpoint refs; discarding a session's work is removing its tree.
- No ports, databases or containers per tree from Nexus (W8).

## What the tree says (verified at the pin)

| # | Finding | Evidence |
|---|---|---|
| G1 | Three makers, three shapes. Nexus puts trees beside the repo, `<repo>.worktrees/<tool>-<timestamp>`, branch `agent-switch/<name>`, from local `HEAD`; the AC skill uses `.worktrees/<branch>`; Claude Code uses `.claude/worktrees/` (`CC:`). AC's cleanup knows only `.claude/worktrees` and `.worktrees`; a Nexus tree is "non-standard location" and never removable. | `NX:src/start-choice.ts:37-40,49-52`; `AC:src/skills/using-git-worktrees/SKILL.md:99`; `AC:src/scripts/worktree_cleanup_check.ts:234,722` |
| G2 | A Nexus tree has no end: the only removal takes back a failed start (with `--force`); `agent-nexus worktrees` lists and removes nothing; a merged PR is only counted in the away digest. | `NX:src/start-choice.ts:111-114`; `NX:src/commands/pr.ts:106-125`; `NX:src/attention.ts:145` |
| G3 | A tree of its own is a checkbox; a chat cannot have one. The allow-list carries `--worktree` for `host-start`, `run-new-window`, `swarm-start`, not for `bridge`/`bridge-new`; `bridge.ts` has no worktree path. | `NX:gui/src/v3/dialogs.tsx:287`; `NX:gui/src-tauri/cli-allowlist.json:95,96,210,226-227`; `grep -c worktree NX:src/commands/bridge.ts` → 0 |
| G4 | Born bare: nothing in `NX:src`, `NX:gui/src` or `AC:src` names `.worktreeinclude`; Nexus makes the tree with git and starts the agent in it, so Claude Code's own isolation and include-copy do not apply (`CC:`). | `grep -rlF worktreeinclude` → none; `NX:src/start-choice.ts:52` |
| G5 | From "done" to a PR is several acts: commit takes the staged set with a typed message; push only happens inside `pr create`, a second preview. The PR confirmation is already bound to branch, head, remote, ref, push URL and repository. | `NX:src/commands/diff.ts:537`; `NX:src/commands/pr-create.ts:1-13,42-60` |
| G6 | A copied `.env` keeps a tree forever: any ignored name matching `.env`, `secret`, `local` … is never restorable, so the proven-set removal keeps the tree. | `AC:src/scripts/_lib/worktree_ignored.ts:46-47` |
| G7 | Nexus knows when another live session works in the same checkout, but says so only on the Review page. | `NX:src/commands/diff.ts:547-550,573` |
| G8 | ADR-229: "the agent must never create a worktree it was not asked for"; its review trigger is a report that asking each time is the cost. | `AC:docs/decisions/ADR-229-worktrees-are-instruction-only.md:10-17,41-42` |
| G9 | AC is not in the pnpm workspace yet, so a shared worktree module cannot be imported by Nexus. | `PL:pnpm-workspace.yaml:6-9` |
| G10 | A session already knows its parent (handoff, continuation) through `lineage`. | `NX:src/store/store.ts:61-74` |

## Decisions (agent proposals unless marked owner)

| ID | Decision | Why |
|---|---|---|
| W1 | One shape: `.worktrees/<name>` (amended by the council 2026-12-05, ADR-012: not `.claude/worktrees` until a probe shows Claude Code never removes a tree it did not make), branch `worktree-<name>`; kept out of `git status` through `.git/info/exclude`, never `.gitignore`. Trees of the old shape stay where they are and are listed as `nexus-earlier`. | The one folder Claude Code sweeps and resumes in (`CC:`) and already a standard root for AC's cleanup (G1 closes without registration). *Revisit-if:* probe 0.1 shows `--worktree` unusable with Nexus's flags, or a second provider gets a native folder of its own. |
| W2 | The provider makes the tree where it can (`claude --worktree <name>`); otherwise Nexus makes the same shape and copies what `.worktreeinclude` lists. Which of three variants holds is chosen by probe 0.1. | Only the provider's own maker gives its isolation and include copy (G4). |
| W3 | Where a session works is decided at its start, by the person or by the default the person set for the repository (amended by the council 2026-12-05, ADR-012: on for a new installation; an installation that already started sessions keeps today's behaviour and is offered the default once); an agent never opens a parallel tree unasked. Owner, OT1 = 2: the repository default also applies to agent-config's implementation commands (one task, one tree; reasoning-only commands never). | Separates placement (wanted) from the spawning ADR-229 measured as harmful. |
| W4 | Two starting points: `fresh` (the remote's default branch, fetched with a time limit, falling back to the cached ref, then `HEAD`, saying which) is the default; `here` (current `HEAD`) is today's behaviour. | A tree from a stale local `HEAD` ships stale bases. |
| W5 | The name comes from the task: session title or first prompt words, slugged, plus four characters; no model call; renamable in the ship preview before the first push. Replaces `<tool>-<timestamp>` (swarm F13). | A branch named after a tool says nothing in a PR list. |
| W6 | One task, one tree: a session started from another (handoff, continue, rebind, resume in another account or provider) opens its parent's tree; a start in a tree where a live session writes offers to attach (doors 2.4), never a second writer. | The supplied plans' strongest shared point: a provider or account switch must not cost a second checkout. |
| W7 | Ship is one preview and one confirmation. In a tree the session owns it takes every change; in a shared checkout only the staged set, and says why. The confirmation binds what the preview showed (today's `pr create` binding plus the tree content). The primary button follows git state: changes → commit, push and PR; committed → push and PR; pushed → open PR; open PR → view it. | G5; one button without a second git layer. |
| W8 | A lost answer is looked up, never repeated: after a failed or timed-out push or `gh` call Nexus reads the remote ref and the PRs for the head and reports each stage `done`, `not done` or `unknown`; a later run resumes from the first stage not done. Hooks run as today; if a commit hook rewrote files, the preview is shown again before the push. | A repeated push or PR is an outward effect the person did not confirm twice. |
| W9 | Removal logic exists once: agent-config's proven set (ADR-295). With AC installed Nexus asks it; without AC Nexus removes one clean, merged tree per confirmation with `git worktree remove` without force; never a branch, never a locked tree. | No third removal rule (swarm 2.6 routes here). |
| W10 | `.worktreeinclude` is a list the person wrote, copied by the host; the agent never reads the files and no value enters a conversation or a log. | The condition boots-ready sets for env files (its 3.1). |
| W11 | Ports, databases and containers stay with AC's recipe (boots-ready 1.4); Nexus adds no variable until that recipe asks for one. | Worktrees isolate files only. |
| W12 | Over MCP `ship` is a plan (read tier); executing it stays in the app and the CLI behind the confirmation. | Doors OQ-S5: no door widens its own permission. |
| W13 | A `claude` typed into a terminal is not moved into a tree. | It was started in that folder to work in that folder. |

## Phase 0 — Probes and counts (no product code)

- [~] **0.1 What Claude Code does with `--worktree` (owner runs it, a few
      minutes, no prompt sent).** A script prints the commands for a throwaway
      repository and records: where `claude --worktree <n>` with Nexus's own
      flags (`--session-id`, `--settings`) puts the tree, branch and base; the
      SessionStart hook's `cwd`; where the transcript lies; whether a tree Nexus
      made first at that path is opened, reset or refused; whether
      `.worktreeinclude` is copied; what stays after `/exit`; whether `-p` leaves
      a lock.
      verify: `NX:agents/evidence/worktree-native-<claude-version>.md`; gate: the
      W2 variant is named there.
      Partly done 2026-12-05 without a prompt (local evidence
      `NX:agents/evidence/worktree-native-2.1.332.md`): `--help` documents
      `-w, --worktree [name]` and that `claude rm` deletes a background
      session's tree, nothing on paths, flags or hooks. By the stop rule W2 is
      "Nexus makes the tree in the W1 shape, no flag"; G4's isolation stays open
      until the owner runs the probe.
- [x] **0.2 Today's acts, counted.** From the Review page and PR sheet fixtures:
      every act between "turn ended" and "PR open".
      verify: a table in `NX:agents/evidence/`; 3.5 is measured against it.
      Done 2026-12-05 (local evidence `NX:agents/evidence/ship-acts-today.md`):
      at best 7 acts in the app (one "Stage file" per file, an empty message
      field, a second sheet to push), and none if the session sits on the base
      branch: `pr create` refuses it, so the person goes to a terminal.
- [x] **0.3 The estate (owner runs it).** `agent-nexus worktrees --json` and AC's
      cleanup `inventory` on the owner's repositories: how many old-shape trees,
      and how AC classes them.
      verify: counts in the evidence file; they size 1.4 and Phase 4.
      Done 2026-12-05 with `git worktree list` over 33 repositories (local
      evidence `NX:agents/evidence/worktree-estate.md`): 153 linked trees, 53 of
      them in the old Nexus shape (about 4.3 GB, none locked), 7 in
      `.claude/worktrees`, 0 in `.worktrees`, 75 hand-made siblings. AC's
      `inventory` was not run; Phase 4 reads it.
- [x] **0.4 Owner answers** OT1 and OT2 (2026-12-05: OT1 = 2, OT2 = 3).

## Phase 1 — One shape

- [x] **1.1 Red tests for the new shape:** path and branch (W1); the exclude
      line only when the folder is not ignored yet; `fresh` and `here` with
      their fallbacks (W4); the name (W5); a symlinked `.claude` or tree path
      refused; a folder inside another repository refused with the reason.
      verify: `NX:tests/start-choice.test.ts` extended; the new cases fail.
      Done 2026-12-05 with 1.2: `NX:tests/start-choice.test.ts` (26 cases, red first: `treeName` and the options argument missing).
- [x] **1.2 Implement** in `NX:src/start-choice.ts`; `--base fresh|here` and
      `--name` on `run`, `host start`, `swarm start`; help and CLI snapshots.
      verify: 1.1 green; `tests/cli-snapshot.test.ts` updated.
      Done 2026-12-05: `<main>/.worktrees/<name>` on `worktree-<name>`, never nested; `--base fresh|here` (8 s fetch, then the cached remote ref, then `HEAD`, saying which) and `--name` on `run`, `host start`, `swarm start`.
- [x] **1.3 `.worktreeinclude` when Nexus is the maker (W10):** gitignore syntax;
      copied only if listed and ignored; names logged, contents never.
      verify: fixture repo: a listed ignored `.env` is copied, a tracked file and
      an unlisted ignored file are not; no copied byte in stdout, debug log or store.
      Done 2026-12-05: `copyIncluded` copies regular files that are listed and ignored, keeps the mode, never overwrites; names in the debug log only.
- [x] **1.4 Old trees stay readable:** `worktrees --json` gains `maker` per row
      (`nexus`, `nexus-earlier`, `claude`, `agent-config`, `other`); nothing is
      moved or renamed.
      verify: a parse test over a fixture `git worktree list` with all five.
      Done 2026-12-05: `NX:src/worktrees.ts` `treeMaker` (rule in its header and in the CLI reference); a fixture with all five makers, a locked and a detached tree.
- [x] **1.5 Git facts inside a linked tree.** `gitFacts` reads `<cwd>/.git/HEAD`
      directly (`NX:src/handoff.ts:35-52`); in a linked worktree `.git` is a file,
      and in a subfolder there is none, so every handoff brief from a tree
      carries no branch and no head. Resolve through `git rev-parse --git-dir`
      once (the sanctioned git seam), no transcript read. Found by round
      `inbox-2026-12-f` (a supplied plan, verified at `b605113f0`).
      verify: a test in a fixture linked worktree and in a subfolder reports the
      branch and head.
      Done 2026-12-05: one `git rev-parse --absolute-git-dir --git-common-dir`
      through the `git-facts` runner; HEAD from the tree's git dir, the branch
      ref from the common dir; tests in a linked tree, a subfolder, a detached
      head and outside a repository.

## Phase 2 — The default, wherever a session starts

- [x] **2.1 A default per repository:** "new sessions get their own tree", on
      for a git repository, off restores today; the start dialog shows it and can
      differ for one start; `agent-nexus worktree-default on|off|status [--cwd]
      [--json]`; typed `claude` untouched (W13).
      verify: state and command tests; a component test shows the read value.
      Done 2026-12-05: `worktree-default on|off|status [--cwd] [--all]` (`NX:src/worktree-default.ts`); a new installation (no launch or session in the store at first read) starts on, an existing one off with a one-time System offer; one decision point `placeStart` in `start-choice.ts` for `run`, `host start`, `bridge --new` and swarms; a typed `claude` never reaches it.
- [x] **2.2 A chat can have one:** `bridge --new … --worktree [--base …]` and its
      allow-list shape; the launch record carries the tree.
      verify: `tests/bridge-command.test.ts`; allow-list conformance cases.
      Done 2026-12-05: `bridge --new … --worktree|--no-worktree [--base] [--name]`; the launch record's `cwd` is the tree.
- [x] **2.3 A continuation keeps the tree (W6):** handoff, continue, rebind,
      resume and a context clear (`NX:…/road-to-a-window-that-keeps-its-conversation.md`)
      start in the parent's tree; a start where a live session writes
      offers attach. verify: lineage fixture tests; no second tree is made.
      Done 2026-12-05 for handoff seed (the brief's working directory), takeover and rebind of a hosted session (their respawn used the app's folder and lost the tree — fixed), resume (no second `-resume` tree) and continue; an attach is offered for a hosted session. A context clear from the chat window keeps the tree since 2026-12-08 (`NX:…/road-to-a-window-that-keeps-its-conversation.md` 1.7: the successor starts in the old session's folder; `tests/bridge-clear.test.ts`). Open: attaching to a session in a foreign terminal waits for doors 2.4.
- [x] **2.4 Said at the start (G7):** starting in a checkout where another live
      session works names it and offers a tree; it never refuses.
      verify: a dialog test with two fixture sessions in one checkout; strings in
      en and de.
      Done 2026-12-05: `sharedCheckout` (shared with the Review page); `run`, `host start`, `bridge --new` and the start dialog name the other live sessions and offer a tree; nothing refuses.

## Phase 3 — Ship

- [x] **3.1 Red tests for `ship` as a plan:** session-owned tree → every
      changed and new file, message, branch and optional new name, push target
      as `pr create` shows it, base and title; shared checkout → staged only, with
      the reason; `--no-pr` → commit and push. `--yes` with the preview's values
      refuses when tree content, branch, head, remote, ref, push URL or repository
      changed; a hook that rewrote files after the commit re-shows the preview.
      verify: tests fail before 3.2.
      Done 2026-12-05 with 3.2: `NX:tests/ship.test.ts`, 16 cases, red against a stub.
- [x] **3.2 Implement** `agent-nexus ship <session> [--message M] [--rename B]
      [--no-pr] [--yes --expect-…] [--json]` on the functions of
      `NX:src/commands/diff.ts` and `NX:src/commands/pr-create.ts`; repository
      hooks run.
      verify: 3.1 green; `tests/pr-create.test.ts`, `tests/diff-review.test.ts`
      unchanged and green.
      Done 2026-12-05: `NX:src/commands/ship.ts` on `prPlan` (new options `pendingCommit`, `pushOnly`, `branchAs`); content hash from each file's blob; a hook that changed files keeps the commit, pushes nothing and refuses with the new plan.
- [x] **3.3 A lost answer (W8):** with the injected runner (`PrRunner`): push
      "fails" after the ref moved → reported pushed; `gh` "fails" with an
      existing PR → its URL; a second `ship` resumes from the first stage not
      done; nothing runs twice.
      verify: the three cases as tests.
      Done 2026-12-05: push after the ref moved → pushed; `gh` after the PR exists → its URL; a second run resumes at the first stage not done; an unreadable outcome is `unknown` and stops.
- [x] **3.4 The push passes the harness:** when `packages/harness` has its seam,
      `ship`'s push goes through harness step 2.7 and the D4 floor.
      verify: harness 2.7's migration fixture is asked at `ship` too.
      Done 2026-12-07 with harness 4.9: `NX:tests/ship.test.ts` (dropping migration asked, nullable-column twin not).
- [x] **3.5 One button:** "Ship…" on the Review page and the session bar opens one
      sheet with the plan and one confirmation; the label follows W7; Commit and
      Create PR stay for those who want the steps; the message is prefilled from
      the session title, and a "Suggest" control asks the session's own agent for
      message and PR text (one turn on that account, said before it runs; OT2 = 3);
      both languages, `t()` only.
      verify: component tests; acts counted against 0.2's table in the evidence file.
      Done 2026-12-05: "Ship…" on the Review page and the session bar (`NX:gui/src/v3/adapter/ShipSheet.tsx`); Suggest sends one turn through the chat or a hosted window after saying so, else says why it cannot. Acts: 2 at best against 7 (`NX:agents/evidence/ship-acts-today.md`).
- [x] **3.6 `ship` over MCP is a plan only (W12):** the read tier returns the
      preview; no MCP verb executes it.
      verify: doors 0.1 matrix row; a conformance case.
      Done 2026-12-05: MCP tool `ship_plan` (read only); a conformance test that no MCP tool executes `ship`. The doors 0.1 matrix row waits for that matrix.

## Phase 4 — An end

- [x] **4.1 What can go:** `worktrees --json` gains `removable` and `reasons`
      per tree from AC's `inventory` when installed (its JSON is the contract, a
      contract test pins the fields read), `unknown` otherwise.
      verify: `tests/contract/` pins the shape; tests with and without AC.
      Done 2026-12-05: `agent-config worktree:cleanup inventory <main> --json`, `unknown` without it; `tests/contract/worktree-inventory.test.mjs` pins the fields read from AC's source.
- [x] **4.2 Told once:** a merged session's removable tree becomes one item under
      Needs you › System ("3 trees can go"); no new attention kind.
      verify: attention tests; snoozed like any item.
      Done 2026-12-05: one System item "N trees can go" (kind `update`), versioned by the set of trees.
- [x] **4.3 Removal (W9):** with AC its `apply` under its own setting (default
      `notify`); without AC one tree per confirmation, no force, git's refusal
      shown as it is.
      verify: fake-git tests: dirty → refused and shown; clean and merged →
      removed and journalled; a branch is never deleted.
      Done 2026-12-05: `worktrees remove <path> [--yes]` through `removeTree`; with AC its `apply` for that branch; without it a clean tree whose tip is merged, `git worktree remove` without force; real-git tests; `sessions cleanup` uses the same function.
- [x] **4.4 A list that eases the handling:** the Worktrees view lists each tree
      with session, branch, PR and CI state, maker and `removable`; open in
      editor, terminal, session or PR. Swarm `end` (swarm 2.6) removes through
      4.3, not its own rule.
      verify: component test over a fixture with five makers; swarm 2.6 test
      calls the 4.3 function.
      Done 2026-12-05: the Worktrees page (`NX:gui/src/v3/worktrees.tsx`); `swarm end` (swarm 2.6) removes member trees through `removeTree`. A Swarms-page button for it is not built.
- [x] **4.5 Archiving a session offers its tree** (round `-h`; t3code's "settle"):
      when a session is archived by hand or by the 24-h merged-PR round
      (`NX:src/commands/library.ts:257`), its own removable tree is offered once through
      4.2's item and removed only through 4.3; an unmerged or dirty tree is named, never
      offered.
      verify: library-round test with a merged, a dirty and an unmerged tree; only the
      first appears in the item; nothing is removed without 4.3.
      Done 2026-12-07: one rule in `NX:src/worktrees.ts` (`treeStays`, `archivedTree`), which 4.2's `treeCandidates` uses too; `sessions archive` prints one line about the session's own tree (offered under Needs you › System, or why it stays) and `--json` gains `tree`; `libraryRound` returns `trees: {offered, named}` and the daemon logs it; nothing calls `removeTree` there. A tree whose session is past Needs you's own scan is named with its `worktrees remove` command, never reported as offered; one inventory call per repository in the round. `NX:tests/archive-tree.test.ts` (6 cases). The round archives only 24 h after a merged PR, so "unmerged → named" is proven by the pure and by-hand cases, not by the round case. Not built: the app's archive buttons do not show the "stays because" line (CLI and daemon log only), and a "Later" on the item before the archive keeps it hidden until the set of trees changes.

- [x] **4.6 A tree whose environment still exists stays** (round `inbox-2026-12-i`,
      `road-to-an-environment-every-tree-can-start`). `treeStays` gains one reason: when
      `agent-environment status --tree <name> --json` reports an environment for this tree
      (running or stopped with data), the tree is named with that reason, never offered, and
      the reason names the command that stops or removes the environment. Without the product
      installed, nothing changes. No second removal rule: the environment is never removed by
      a tree removal. verify: a pure case per state (none, running, stopped with data, product
      absent) in `NX:tests/archive-tree.test.ts`; the round case still offers a tree without one.
      done (2026-12-12): `NX:src/worktrees.ts` `environmentKeeps` is the reason `treeStays` gains, asked last (only for a tree git would let go) and once per pass (`onceEnvironments`); `removeTree` refuses such a tree before agent-config or git is asked (`--json` adds `environments: [{id, state}]`), and `worktrees --json` names it per tree (`environment`). Any environment whose record names the folder keeps it — running (`agent-environment stop <env>` stops it, `… remove <env> --data` removes it), stopped, parked or failed (`… remove <env> --data`): a stopped or parked one keeps its data and starts again from that folder. Product absent: nothing changes. Installed but not answering (timeout, failed, not its JSON): the tree stays too, with that reason — a tree removed under a running environment cannot be put back (a technical call, the conservative side). The environment is never removed by a tree removal. A record keeps the tree when one of its folders is the tree or below it (a `--tree <repo>=<dir>` may point inside; the main checkout above never counts), or, as for a record rebuilt from the engine's labels (which names main checkouts only), when its tree name is the folder's name in the tree's repository. `worktrees --json` lists such a tree `removable: false`. Known limit: a start the product begins between Nexus's read and the removal is not seen — no lock spans the two products (Codex review); open as 4.7. The reader is the bridge's `treeEnvironments` (`NX:src/environment.ts`): one `status --json --read-only` call (it never sweeps or rewrites a record), the list form rather than `--tree <name>` because tree names repeat across repositories and a `--tree <repo>=<dir>` environment carries another name, while each record names its folders exactly (matched through `canonical`/`pathKey`). Pinned by `NX:tests/archive-tree.test.ts` (none, running, stopped, parked, product absent, not answering, git's reason asks nothing; archivedTree and 4.2's item, the round case still offers a tree without one), `NX:tests/worktrees.test.ts` (removeTree refused before agent-config, product absent removes; listTrees one read, main checkout never asked), `NX:tests/environment-bridge.test.ts` (`treeEnvironments`), all seen red first (missing API).

- [x] **4.7 A start between the read and the removal** (Codex review of 4.6, high). `removeTree`
      reads Agent Environment once (`NX:src/worktrees.ts:431`, `environmentKeeps`) and then removes
      the tree through agent-config (`:439`, `worktree:cleanup apply`) or git (`:464`,
      `git worktree remove`). An `agent-environment up`/`start` (`AE:src/commands/up.ts`
      `upCommand`) that begins between the two is not seen: no lock spans the two products, and
      the product's locks are per environment (`environments/<id>.lock`), so a new start in the
      folder takes an id Nexus does not know. Re-reading after the removal is no fix (the folder is
      already gone).
      Options: (a) a removal claim both sides honour, each writing before it reads — Nexus writes
      the claim in the tree's git admin folder (`.git/worktrees/<name>/`, which `git worktree remove`
      deletes with the tree, so a claim never outlives it, and which, unlike a file in the tree, does
      not make git refuse the removal), then reads `status`, removes, and drops the claim on every
      refusal; Agent Environment writes its record (`starting`) first, then refuses with exit 3 and
      the reason while a claim names one of its folders. (b) `git worktree lock` as the claim —
      rejected: agent-config's `apply` and Nexus's own rule refuse a locked tree, so the lock would
      have to go before the removal and the window opens again. (c) Nexus taking the product's
      environment lock — rejected: it needs a `plan` per project to learn the id and couples Nexus
      to the product's private lock files. (d) Keep it as a known limit — the window is the time
      between two local calls, and a tree removal is a person's act or the round's offer.
      Closes when: the claim's place and the refusal are a line in `AE:docs/contracts/environment.md`;
      both sides write before they read; a test per order (claim first → the start is refused, exit 3;
      record first → the removal is refused with 4.6's reason), each seen red first.
      ready (2026-12-12): both sides are in this repository; option (a) is the proposal, a
      technical call that is taken when the step starts. Not in 4.6's change because it reaches into
      Agent Environment's start path and its contract.
      done (2026-12-13): option (a), taken as the technical call. `NX:src/removal-claim.ts`
      `writeRemovalClaim` creates this removal's own file `<main>/.git/worktrees/<id>/agent-nexus-
      removal.<token>.json` (`{schema, by, pid, host, at, token, tree}`), inside the admin folder held
      as the working directory and reached folder by folder from the main checkout, before
      `removeTree` reads Agent Environment (only with `--yes`): another removal's live claim refuses
      (its own file dropped again), stale ones are deleted; `claimStillHeld` lets the removal begin only
      while its file is there and at most 5 minutes old; before agent-config's `apply` the branch must
      still be checked out in the claimed tree; when agent-config does not answer in time the claim is
      kept and Nexus's own removal is not tried; otherwise `dropRemovalClaim` deletes its own file on
      every refusal; a claim Nexus cannot write keeps the tree while Agent Environment is installed.
      `AE:src/removal-claim.ts`: `claimTarget` finds each tree folder's admin folder before `begin`
      (`AE:src/environment.ts`) writes the record (`starting`) under the environment's lock (a folder
      gone, a `.worktrees` tree without its `.git` file, an unreadable `.git` file refuse; every
      `source`, `main` included); `claimOn` reads every claim file, then whether the admin folder is
      still there: a claim that holds, the admin folder gone, or one that cannot be looked at refuses
      with exit 3; the record is taken back first (new: removed, slot released; existing: the copy as
      read, so `up --for` changes nothing), then the operation ends failed. A start that moves an
      environment to other folders names the old ones in `holding` until it ends ready/degraded or the
      environment stops or parks (a failed start keeps it); Nexus's `treeEnvironments` counts them.
      `sweep` (`oldOps`) settles a running operation whose process is gone, also one no record points
      at. Stale rule: 10 minutes after `at` (file time when unreadable), no process id (the removal may
      run in agent-config's child git). Ways out: the admin folder goes with the tree, the drop on
      refusal, the next removal deleting stale files, the stale rule; declared as Nexus store
      `removal-claim`. Contract `AE:docs/contracts/environment.md` § Trees Agent Nexus removes
      (+ `holding`, exit 3, the home's "never reads a store of Nexus" line); ADR-012 § A removal
      claims the tree first; Nexus guide `environments.mdx`; AE help. Two Codex reviews (prompt and
      both verdicts recorded in the PR): every finding fixed with a test except what 4.8 carries.
      Third review: every finding fixed with a test (a claim gone with its folder standing, a checkout
      inside a tree, a signal-killed agent-config, a listing failure after the write, `holding` across a
      retry, a `starting` record whose operation already failed) or carried into 4.8 (5)–(6).
      Pinned by `NX:tests/worktrees.test.ts` 4.7 (a start between the read and the removal is refused
      through an injected `step` hook — red first: the start ran unseen; record first → 4.6's reason
      and the claim dropped; later refusals and agent-config drop it; a plan claims nothing;
      agent-config timing out keeps it; unwritable claim; another removal's live claim refuses, a stale
      one is deleted; a claim written meanwhile stays; more than 5 minutes refuses; a branch moved
      before agent-config refuses), `NX:tests/environment-bridge.test.ts` (`holding`),
      `NX:tests/held-writes-elsewhere.test.ts` (the git directory swapped for a link at every step
      changes nothing, now with the claim), `AE:tests/removal-claim.test.ts` (18: claim → exit 3 and
      no record, stopped record and its retention kept, a folder inside the tree, stale only by age,
      admin folder gone, `.git` file gone, `holding` during a retarget, unreadable folder and claim,
      linked tree as the manifest's main checkout, main checkout, orphaned operation — red first: the
      starts ran), root `tests/removal-claim.test.mjs` (one prefix and window on both sides, named in
      the contract); every review-driven test proven sensitive by neutralising its mechanism.

- [ ] **4.8 What the removal claim cannot cover yet** (open from 4.7's Codex review).
      Open: (1) agent-config's `worktree:cleanup apply` takes `--branch`, not a folder: Nexus re-reads
      that the branch is still checked out in the claimed tree right before it asks, but a branch moved
      to another tree between that read and agent-config's own inventory is not seen — closes with an
      `apply` pinned to a path (lands in agent-config's repository, like 5.2).
      Closes when: (1) is fixed with a test seen red first, or recorded as a stated limit by the owner.
      blocked: (1) lands in the agent-config repository through its own process (writer rule; `AC:` is frozen for writers here).
      done (2026-12-13) (2) a removal longer than its claim: `NX:src/removal-claim.ts`
      `renewWhileRemoving` runs a worker thread (the removal blocks the main thread in `spawnSync`) that
      sets the claim's `at` to now every `CLAIM_RENEW_MS` (1 minute), in place, opened without O_CREAT
      and without following a link, only while the file carries this removal's token; `removeTree`
      stops it when it returns (also when the claim is kept for a slow agent-config). Chosen over an
      `apply` reporting progress (agent-config's repository, and Nexus would still need a renewer).
      Pinned by `NX:tests/worktrees.test.ts` 4.8 (2) (a claim written nine minutes "ago" is renewed
      while agent-config blocks — red first: its `at` stayed; a kept claim is no longer renewed).
      done (2026-12-13) (3) slot rows and the `--detach` cut-off: `AE:src/sweep.ts` `releaseUnrecorded`
      releases a slot row whose environment has no record (nor anything at its place) under that
      environment's lock taken without waiting, only while the engine lists nothing labelled for it
      (`sweepDue` counts such rows; action `released`). `AE:src/ops.ts` `ops/<op>.worker`, created once
      with O_EXCL: the detached worker (`opWorker`) names itself before it takes the operation up, a
      reader that finds the recorded pid gone writes `settled` before it ends it failed — whoever is
      first decides; `removeOp` deletes it. Codex review: `up --detach` also writes `ops/<op>.launch`
      before it starts the worker and deletes it once the worker's pid is recorded, so while it is younger
      than `LAUNCH_GRACE_MS` (30 s) and no worker named itself a reader leaves the operation running (a
      worker still starting is not refused); markers are read without following a link, junk reads as
      `settled`. Pinned by `AE:tests/claim-gaps.test.ts` (released; kept
      while labelled resources exist or the engine is down; kept while a live process holds the lock;
      a worker that named itself keeps its operation running although its parent is gone; a worker
      starting after the operation was settled refuses and starts nothing; a gone worker fails it; a
      launch within the grace stays running, past it fails; a marker replaced by a link is not followed;
      the grace ends once the pid is recorded; second Codex pass: a marker is put in place whole by a
      hard link; third: an empty one is being written for 5 s, then junk) —
      red first: the row stayed, the operation was failed under a live worker, the late worker ran.
      done (2026-12-13) (4) the claim read by path: closed in code. `AE:src/removal-claim.ts` `claimOn`
      reads the admin folder held as the working directory (`inConfined`), reached folder by folder
      from the real path of the folder holding the git directory with no link on the way, and checks
      that its `gitdir` names this tree's `.git`; trusted (ADR-012 amendment): that folder's real path,
      resolved once. Pinned by `AE:tests/claim-gaps.test.ts` (`.git/worktrees` swapped for a link to a
      copy without the claim refuses; a `.git` file pointed at another tree's admin folder refuses; a
      plain tree still starts) — red first: both starts ran.
      done (2026-12-13) (5) the capability: `AE:src/commands/status.ts` `status --json` (list form)
      carries `capabilities: ["removal-claim"]` (`AE:tests/snapshots/status-empty.json` pins the
      shape; MCP's `status` passes it through); `NX:src/environment.ts` `treeEnvironments` answers
      `unavailable` / `no-removal-claim` without it, and `environmentKeeps` keeps the tree naming the
      update. Contract `AE:docs/contracts/environment.md` § `--json` shapes and § Trees Agent Nexus
      removes; root `tests/removal-claim.test.mjs` keeps both constants equal. Pinned by
      `NX:tests/environment-bridge.test.ts` 4.8 (5), `NX:tests/worktrees.test.ts` 4.8 (5),
      `AE:tests/claim-gaps.test.ts` 4.8 (5) — red first.
      done (2026-12-13) (6) `real()` in `NX:src/worktrees.ts` keys a path with `pathKey` (on Windows
      `/` and `\` are one separator and case does not count; elsewhere `\` is part of a name). Sibling
      search for the `\`→`/` construct in that file: 6 sites (`real`, `inventoryVerdicts`, `treeRows`,
      `treeKey` now `keyOf`/`pathKey`; `treeMaker` (second Codex pass) and `taskFolderOf` (5.3, merged
      meanwhile) through `shape`, which normalises only a Windows path).
      Pinned by `NX:tests/worktrees.test.ts` 4.8 (6) (a tree named `x\y` is not `x/y` for `removeTree`
      and agent-config's outcome; verdicts keyed apart; maker labels; a task folder's member) — red first.

## Phase 5 — Written down

- [x] **5.1 Nexus ADR (next free number):** shape, maker, default, starting
      points, one task one tree, what ship binds, what Nexus never removes.
      verify: owner accepts; Phase 1 code starts after it.
      Done 2026-12-05: `NX:docs/adr/ADR-012-a-tree-of-its-own-and-one-step-to-ship.md`,
      accepted with two amendments by the AI council under the owner's
      delegation for this run (one seat answered).
- [ ] **5.2 agent-config side lands in its own repository** as steps on
      `AC:agents/roadmaps/road-to-a-worktree-that-boots-ready.md` Phase 6 (G6
      restorable rule, skill default folder, ADR-229 amendment per OT1).
      verify: the steps exist there; ratified by AC's own process.
      blocked: lands in the agent-config repository through its own process (writer rule; `AC:` is frozen for writers here). Screened again 2026-12-09.

## Acceptance criteria

- [ ] **AC1** A session started in the app, the terminal door or a swarm in a git
      repository works in the W1 folder (or the old shape when the default is
      off); the files `.worktreeinclude` lists are there and no value of them
      appears in a log or conversation.
      open (2026-12-07): the app, `run`, `host start`, `bridge --new` and swarms place through one `placeStart` (`NX:tests/worktree-default.test.ts`, `NX:tests/start-choice.test.ts`, 1.3's include test), but the terminal front door (`road-to-one-session-behind-every-door.md` 1.2) is not built, and 0.1's provider isolation (G4) waits for the owner's probe. Re-checked 2026-12-07: doors 1.2 still `[ ]`; `NX:tests/worktree-default.test.ts`, `start-choice`, `worktrees`, `archive-tree` 66/66 green. Re-checked 2026-12-09: doors 1.2 still `[ ]`, 0.1 still `[~]` (owner's probe).
- [ ] **AC2** A handoff, continue, rebind or resume keeps the tree; no
      provider or account switch makes a second one.
      open (2026-12-07): 2.3's open case — attaching to a session in a foreign terminal (the real-terminal check doors 2.4, itself `[x]`, still owes). Re-checked 2026-12-07: unchanged. A context clear from the chat window keeps the tree since 2026-12-08 (window roadmap 1.7). Re-checked 2026-12-09: the foreign-terminal attach still needs a real terminal.
- [x] **AC3** From "turn ended" to "PR open" is one preview and one
      confirmation in a session-owned tree; a change after the preview refuses; a
      lost answer is reported as `unknown` and nothing runs twice.
      done: `NX:tests/ship.test.ts` (22 cases: the binding refuses a changed tree, branch, head, remote, ref or push URL; a lost push or `gh` answer is looked up, an unreadable one is `unknown` and stops, a second run resumes); 2 acts against 7 in `NX:agents/evidence/ship-acts-today.md` (3.5). Landed in PR #29 (`771f61255`, `0ed21e4e5`).
- [x] **AC4** `worktrees --json` names every tree's maker and whether it can go;
      AC's inventory classes a Nexus tree like any other.
      done: `maker` (1.4, five-maker fixture) and `removable`/`reasons` (4.1) in `NX:src/worktrees.ts` (`6a1fff1a8`); the W1 folder `.worktrees` is one of AC's `STANDARD_WORKTREE_DIRS` (`AC:src/scripts/worktree_cleanup_check.ts:234`), so a Nexus tree gets AC's rule and no "non-standard location"; `tests/contract/worktree-inventory.test.mjs` pins the fields read.
- [x] **AC5** A merged session's tree is offered once and removed only by the
      proven set or one confirmation; no force, no branch deleted.
      done: one System item versioned by the set of trees (4.2, `NX:tests/attention.test.ts`), the archive offer through the same item (4.5, `NX:tests/archive-tree.test.ts`), removal only through `removeTree` (4.3, `NX:tests/worktrees.test.ts`: a dirty tree refused by git, an unproven one kept, the branch stays, no `--force`).
- [ ] **AC6** agent-config works without Nexus installed and Nexus without AC
      (the owner's "Platform und das neue AC" both use the same shape). <!-- md-language-check: ignore -->
      open (2026-12-07): the Nexus half holds (without AC `removable` is `unknown` and removal runs W9's own rule, tested in 4.1 and 4.3); the AC half is this roadmap's 5.2 (agent-config's own repository), not `road-to-agent-config-in-the-platform.md` 5.2. Re-checked 2026-12-07: unchanged. Re-checked 2026-12-09: unchanged.
- [x] **AC7** No new package, daemon or runtime dependency; no test starts a
      real agent, a push or a PR.
      done: PR #29 (`df10f709c`) changes no dependency, lockfile or package — its only manifest line adds the inventory contract test to `test:contract`; `NX:tests/ship.test.ts` answers every push, `ls-remote` and `gh` call from an in-memory remote, and the tree tests run on fixture repositories under the isolated state.

## Stop rules

- 0.1 shows no variant keeps Nexus's session id and hooks → W2 falls to "Nexus
  makes, no flag"; G4's isolation is recorded as open, Phase 1 continues.

## Deferred, each with its trigger

| What | Trigger |
|---|---|
| A shared worktree module in `packages/` | AC joins the workspace (`road-to-agent-config-in-the-platform` 6.5) and Nexus imports AC's classifier |
| A small stable number per tree for ports and databases | boots-ready's recipe asks for one |
| Remote tasks | platform O6 and a measured need |
| ~~Multi-repository tasks~~ — **moved 2026-12-06** to [`road-to-projects-that-know-their-repositories`](road-to-projects-that-know-their-repositories.md) J8 (one tree per reached repository, this file's shape), J9 and J11 (Git and Ship per checkout); ADR-012 unchanged | the owner asked for it (round `inbox-2026-12-g`) |
| Worktrunk interoperability | a user of both asks |
| Archiving a session after N idle days (t3code auto-settles after 7) | the owner asks for it after 4.5 is in use |

## Not taken, with the reason

| What | Why |
|---|---|
| A task / workspace / binding / operation-receipt data model and a "workspace-core" executor | no defect in the tree needs them; lineage (G10) and `pr create`'s binding carry what W6–W8 need |
| A logical thread above provider sessions | ADR-001 keeps handoff a lossy bridge; the session core is `packages/agent-core` (doors OQ-S3 = 2), not a new runtime |
| Worktree per thread as opt-in (the first ChatGPT plan, P4) | the owner made the tree the base |
| Checkpoint manifests and rollback, fork-and-merge-back | agents bring their own rewind; a fork is a new session on the branch |
| A tree folder outside the repository, model-written branch names, copy-on-write caches, setup scripts from the repo | W1, W5, boots-ready 1.1 measures first, non-goal |
| Moving a running session's uncommitted work into a tree | Claude Code has its own tool; a second way to lose files |
| Resource allocator, secret broker, trust levels per repository | boots-ready owns birth; the harness owns trust |

## Risk register

| Risk | Answer |
|---|---|
| A worktree is read as a sandbox | stated in the ADR and help: shared object store, refs, hooks and credentials; containment is the harness's |
| Claude Code's worktree behaviour changes between versions | 0.1 records the version; W2 re-probed on a version jump |
| Trees fill the disk | Phase 4; 0.3 sizes the estate |
| Duplicate work (ADR-229's measured failure) | W3 and W6: one task one tree, attach before a second writer |
| A copied `.env` keeps every tree | G6 fix in AC (5.2) |
| A push or PR repeats after a lost answer | W8, 3.3 |
| A hook rewrites files between preview and push | W8: preview again |
| Two removal rules drift | W9; swarm 2.6 routes to 4.3 |

## Owner decisions

**OT1 — How far is "worktrees as the base" for agent-config?** ADR-229 says the
agent never creates a tree it was not asked for; its review trigger names the
friction of asking each time.
1. Only the start decides (app, door, repository default); an AC agent never
   opens one itself — ADR-229 amended narrowly.
2. The repository default also applies to agent-config: with it on, every AC
   implementation task (`/implement-ticket`, `/work`, `roadmap:process-*`)
   starts in its own tree without asking, one task one tree; reasoning-only
   commands never.
3. agent-config's `worktrees.mode` setting returns with default `on`.
Recommendation: 2. It is "native" in the sense you asked for, and W6 removes the
duplicate work ADR-229 measured.
**Answered by the owner 2026-12-05: 2.** → boots-ready 6.3, 6.4 (agent-config repository).

**OT2 — Where does the ship message come from?**
1. Typed, prefilled from the session title (no model call).
2. Proposed by the session's own agent (one more turn on that account per ship).
3. 1 by default, with a "suggest" control that does 2 on demand.
Recommendation: 3.
**Answered by the owner 2026-12-05: 3.** → 3.5.

## Estate reconciliation

- **New:** this file at the root (spans Nexus, agent-config, swarms and the harness).
- **Search:** see `estate_offset_exempt`; no owner of a worktree default or a ship step.
- **Steps added elsewhere:** `AC:…/road-to-a-worktree-that-boots-ready.md`
  Phase 6 (in the agent-config repository, writer rule); harness 4.x (no member
  above its starter's mode).
- **Lines added:** `NX:…/road-to-a-swarm-judged-by-its-work.md` (F13 names and
  2.6 removal route here); `NX:…/road-to-the-workbench-second-pass.md` 3.4
  (branch deletion conflicts with W9; promoted 2026-12-08 with 3.4 blocked).
- **Consumes:** boots-ready (birth), ADR-295 (removal), doors 2.4 (attach) and
  OQ-S5 (tiers), harness 2.7 and D4 (push).
- **Recurrence:** first arrival of this subject in an inbox round; the AC side
  has history (ADR-005, ADR-229, ADR-295, two archived cleanup roadmaps).
- **Handed on (2026-12-06, round `inbox-2026-12-g`):** the multi-repository half of the
  Deferred row → `road-to-projects-that-know-their-repositories` (tree sets J8, per-checkout
  Git J9, multi-repository Ship J11 — same shape, same ADR-012 decisions applied per
  repository). This file's open steps are unchanged; that roadmap's multi-repository Ship (its 4.3)
  waits for 3.4 here (the push passes the harness), so the gate applies per repository.
