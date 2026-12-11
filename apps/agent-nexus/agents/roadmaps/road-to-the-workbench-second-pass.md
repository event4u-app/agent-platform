---
complexity: standard
status: open
tree_pin: 2e027fe
---

# Roadmap: the workbench, second pass

> **Source:** the three audits of 2026-11-23 (requirements vs. code, usability of
> 40 views, Orca comparison) and the council's cut (decision D3 in
> `road-to-a-workbench-that-tells-the-truth`): new capabilities and broad visual
> consistency follow once every existing action tells the truth.

## Resume condition

Start when `road-to-a-workbench-that-tells-the-truth` is archived.
Met 2026-12-08 (it sits in `archive/`); promoted from `later/` the same day.

## Phase 2 — Resume with a preflight

- [x] 2.1 A Resume dialog: what will happen, in which folder/branch, on which account; options new worktree, fork, other account (spec §8.4).
      done: 2026-12-08 — Library and palette Resume open `v3/resume-dialog.tsx` (preflight via `sessions resume --json`, checks by id in en/de, way Continue/Fork/Other account/New with brief, command preview, primary named by the outcome); the terminal runs `--how/--to/--expect-target`, refused when the plan changed since it was shown; other-account no longer creates a worktree first (agent-core). Tests: `resume-dialog.test.tsx`, `adapter/actions.test.ts`, `term-op.test.ts`, `term-ops.cases.json` (Rust `op_tests`), `cli-allowlist.cases.json`, `cli-e2e.test.ts`, agent-core preflight tests.

## Phase 3 — Review that batches

- [x] 3.1 Line comments collect into one prompt sent with "Send to agent", also from the terminal view.
      done: 2026-12-08 — drafts per session and checkout in a window store (`v3/review-drafts.ts`, kept across chat/terminal view switches), one prompt from `v3/review-prompt.ts` (only the person's words and file/hunk references, controls stripped, one line for a terminal, 8000-character cap refused, never cut) sent to the chat, the hosted terminal, or the clipboard; a failed send keeps the drafts; tmux no longer drops a trailing `;` (`host/lease.ts`). Tests: `review-prompt.test.ts`, `review-drafts.test.ts`, `review.test.tsx`, `useBridge.test.tsx`, `tests/host-lease.test.ts`. A "comments waiting" line inside the terminal view itself is not added.
- [x] 3.2 j/k between files; compare base selectable.
      done: 2026-12-08 — j/k step through the file tree; Branch vs main picks its base from the CLI's `bases` (`diff --scope worktree --base REF`, only a listed candidate, resolved to its full ref; `baseDefault` null when there is no main line). Tests: `review.test.tsx`, `tests/diff-review.test.ts`, `ipc-v3.test.ts`, `cli-allowlist.cases.json`.

- [x] 3.3 An idle review re-reads on window focus (today a stale page refuses an action by its file hash, but still shows the old state until the next action).
      done: 2026-12-08 — window focus or becoming visible re-reads through the fingerprinted poll while no turn runs. Tests: `review.test.tsx` (host focus/visibility cases).
- [x] 3.4 Clean up offers to delete the merged worktree's `agent-switch/<name>` branch too — as its own confirmed choice, never by default.
      > inbox-2026-12-e: conflicts with W9 of `PL:agents/roadmaps/road-to-a-tree-of-its-own-and-one-step-to-ship.md` (never a branch); resolve there before promoting this step.
      decided (2026-12-11): a setting, default OFF, so W9 stays the default behaviour. Both seats of a two-model fan-out picked "setting, default off"; `agent-config council:run` was unreachable (the api run got no seat, two subscription runs hung on the first seat). Prompt and answers are in `PL:agents/runtime/council/settings-defaults-2026-12-11*` (local only).
      done: 2026-12-11 — `agent-nexus worktree-branch-offer [on|off|status]` (state `offerBranchDelete`, default off; Settings › General). With it on, after Remove or Clean up a SECOND confirmation offers to delete the removed tree's local branch. The offer needs all of these:
      - the tree was Nexus-made by its location, and the branch name is in the allowlist's `NEXUS_BRANCH` set;
      - the branch is checked out nowhere;
      - its tip is merged: on another remote branch (its own pushed copy is no proof) or the head of a merged PR;
      - the deletion is bound to the offered tip (`worktrees delete-branch <main> <branch> --tip <sha> --yes`), and the tip is read again right before `git branch -d`.
      Never `-D`, never a remote branch. A refusal from git is shown word for word. The toast names the restore line `git branch <b> <sha>`. Tests: `tests/worktrees.test.ts`, `tests/cleanup-selection.test.ts`, `tests/args.test.ts`, `gui/src/v3/worktrees.test.tsx`, `gui/src/v3/adapter/actions.test.ts`, `gui/src-tauri/cli-allowlist.cases.json`.

## Phase 4 — Palette that acts

- [x] 4.1 Commands: move, resume, end, start, and ⌘↵ for the secondary action.
      done: 2026-12-08 — palette commands Move/Resume/End for the active session and Start a new session (key hints from the keymap; a move that cannot open is left out); ⌘↵ runs the row's secondary (new tab, or Resume… for a kept session) and the footer names it. Tests: `palette-commands.test.ts`, `overlays.test.tsx`, `tabs-palette.test.tsx`.

## Phase 5 — The canvas proposals B–E, as directions

- [x] 5.1 Status groups with counts in the session list (B): Needs you · Running · Idle by default, count pills, "N more" after five rows; a session a Needs-you row shows is not listed twice.
- [x] 5.2 Slimmer session header: where-it-runs as a chip, secondary actions in ⋯ (C): Focus terminal, Take over (with what it changes) and Copy conversation lead ⋯; the strip over a your-terminal session is gone.
- [x] 5.3 One shared limit row for sidebar, tray, decide sheet and accounts (D): one set of cells (bar · used · reset); the strip's rows have the same columns, 5h unless another window is near its limit.
- [x] 5.4 All sessions: two-line rows, status tabs, hidden empty filters (E); a shared account/model is said once; List/Projects follows the Sessions window's Group menu.

## Phase 6 — Fit and read

- [x] 6.1 A narrow window keeps the terminal usable (sidebar collapses, chips move into ⋯).
  done: below `NARROW_WINDOW_PX` (1000 px: Sessions 300 px + both stripes leave about 80 terminal columns) the left tool window collapses on its own and returns when the window widens; its stripe button or ⌘B opens it over the workbench with focus inside, closed by Esc, a click outside or a pick, focus returned to the opener; menus anchored to it sit above it and close with it; the bar's chips already move into ⋯ (8.6). Test `gui/src/v3/narrow-window.test.tsx` (width-driven, incl. focus from the terminal and the sidebar's own ⋯ menu).
- [x] 6.2 Readability floor: no text under 11px, no 60%-opacity text, labelled icon-only buttons.
  done (2026-12-08, feat/v3-i18n-round3c): every `text-[<11px]` in `gui/src/v3` and the `gui/src/ui` primitives it renders through is now `text-[11px]`; text at 60% opacity or less (resting, disabled, read-only, the `Act` blocked state, `ui/Button` and `ui/Switch` disabled) is now 70%; `board.css` `.ct-empty` 0.6 → 0.75 and `.ab-out` 0.55 → 0.7. The icon-only button audit found none without a name (`IconButton` requires `label`). Pinned by `gui/src/v3/readability-floor.test.ts` (CSS read from disk, its sensitivity shown by reverting `.ct-empty`); its `EXEMPT` list names the six places that stay, each without text or transient (bar fills, an aria-hidden drop zone and theme miniature, the tab-drag dim, the path-trace dim). Reading of the floor (my call, no audit text in the tree): text at ≤60% in any persistent state, disabled included; `opacity-0` reveals and animation keyframes are out of scope. Not yet looked at in the running app.
- [x] 6.3 Unread state and a last-message preview in the session list (Orca pattern; row age moved to road-to-a-workbench-that-tells-the-truth 7.7).
      done: 2026-12-08 — `sessions --json` rows carry `lastReply` ({ text, at } or null): the newest assistant text from a 64 KiB transcript tail through the ADR-010 reader (`src/timeline/last-reply.ts`; redacted — the activity-log patterns plus the value after a credential word such as password/Passwort/token/API key — before a 140-code-point cap; `at` is the line's own time, null when it has none (such a reply shows but is never unread); cache keyed on inode, size, mtime and ctime; Codex/unreadable → null; noted in ADR-010). The list shows it as one muted plain-text line under the title (hidden with Settings › Hide session summaries) and a labelled unread dot when the reply is newer than the session's mark; marks are set while the session is open in a visible, focused window, live or paused row (`v3/adapter/unread.ts`, settings-store `agent-nexus-session-seen`, aged out after 30 days and capped at 500 — never pruned on the limited listing; a reply older than 30 days counts as read, so an aged-out mark never lights one up; first run starts them so nothing lights up on upgrade; the startup snapshot never stores `lastReply`). Tests: `tests/last-reply.test.ts`, `gui/src/v3/adapter/unread.test.ts`, `gui/src/v3/session-reading.test.tsx`.
