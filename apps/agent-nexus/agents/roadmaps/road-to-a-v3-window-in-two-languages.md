---
complexity: standard
status: open
tree_pin: 2e027fe
---

# Roadmap: a v3 window in two languages

> **Source:** owner requirement D7 (German and English) — marked done for the 2.11
> GUI — and the requirements audit of 2026-11-23, which found zero `t(` calls under
> `gui/src/v3`. Council 2026-11-23 (decision D2 in
> `road-to-a-workbench-that-tells-the-truth`): not dropped, not squeezed into that
> pass, done next with the owner as its named owner.

## Resume condition

Start when `road-to-a-workbench-that-tells-the-truth` is archived. Owner: Matze.

## Goal

Every user-visible string of the v3 window, tray and dialogs goes through the
existing i18n layer (`gui/src/i18n/`), with English and German complete, and a
test fails when a v3 component renders a literal user-visible string.

## Phase 1 — Inventory and guard

- [x] 1.1 Count the literal strings per v3 file and choose the key layout (one namespace per v3 area).
  done: `gui/src/i18n/lint-pending.ts` holds the count per file (from the lint below); layout is one namespace per v3 area under `gui/src/i18n/{en,de}/` (e.g. `arena`, `council`, `limits`, `loginMail`, `runs`, `imageEditor`, `firstrun`; v3 settings extends `settings` under `settings.v3.*`).
- [x] 1.2 A test that fails on a new literal string in `gui/src/v3/**` (allow-list for brand names and key glyphs).
  done: `gui/src/i18n/lint.test.ts` parses every `.tsx` under `gui/src` (v3 included), fails on inline visible text outside `lint-pending.ts` and on a pending count that grows or is not lowered; `ALLOWED_TOKENS` is the brand/glyph allow-list; its self-test pins the detector.

## Phase 2 — Move the strings

- [x] 2.1 Frame, sessions list, needs, limits, tray.
  progress (2026-12-08, feat/v3-i18n-round1): `v3/limits.tsx` at 0 (namespace `limits`, weekly window label and stale tooltip translated at display, tests `v3/limits-i18n.test.tsx`). Frame, sessions, needs, tray are other lanes' files and stay open.
  progress (2026-12-08, feat/v3-i18n-round2): `v3/frame.tsx` at 0 (namespace `frame`, test `v3/round2-a-i18n.test.tsx`). Sessions, needs, tray are other open PRs' files and stay open. Still English in the frame: the Changes note (`8 commits without a PR`) comes from `v3/window.tsx`.
  progress (2026-12-08, feat/v3-i18n-round3a): `v3/sessions.tsx` at 0 (namespace `sessionList`, incl. the `relation unknown` label, status-group headers and sort/group labels; test `v3/round3a-sessions-i18n.test.tsx`). Needs and tray are other lanes' files and stay open.
  progress (2026-12-08, feat/v3-i18n-round3b): `v3/tray.tsx` + `v3/adapter/V3TrayApp.tsx` (namespace `v3tray`) and `v3/window.tsx` (namespace `v3window`, incl. the Changes note `8 commits without a PR`) at 0 and off `lint-pending.ts`; tests `v3/round3-window-i18n.test.tsx`, `v3/round3-live-tray-i18n.test.tsx`. Sessions and needs stay open (other lane). Still English, placed by `window.tsx` from files outside this lane: `HOSTED_HINT` and the move-account explanation (`v3/workbench.tsx`), `SORT_LABEL`/`GROUP_LABEL` (`v3/sessions.tsx`).
  progress (2026-12-08, feat/v3-i18n-round3c): `v3/needs.tsx` at 0 (namespace `needs`, keys `needs.view.*`; "1 update" now singular through `tp()`), test `v3/round3-c1-i18n.test.tsx`. Sessions and tray are other lanes' files.
  done (2026-12-09, chore/triage-parked-round7): `gui/src/i18n/lint-pending.ts` is empty, so every `.tsx` under `gui/src` (v3 included) is at 0. The last visible English built in a `.ts` view model is translated: `v3/adapter/data.ts` next step (text and action), Send to agent / Copy prompt, the library state (`tp` plural for days), the Summary host and near-limit line, the chat-view palette entry, the chat thinking note and the folder's git state in the New-session dialog (`folderGitState`; namespace `v3app`, keys `v3app.next.*`, `v3app.kept.*`, `v3app.palette.*`, `v3app.git.*`, `v3app.thinkingWhy`, `v3app.nearLimit`, `v3app.hostedByNexus`); PR numbers pass as text, so `#1234` is never grouped. Kept English on purpose: prompts handed to the agent (`ciPrompt`, the changes-requested prompt, `CONTINUE` in `v3/adapter/actions.ts`), product names, and English menu/verb ids that are translated at display (`v3/window.tsx:346`, `v3/needs.tsx:92`). Test `v3/adapter/round4-data-i18n.test.ts` (seen red first).
- [x] 2.2 Workbench, panels, review, chat, composer.
  progress (2026-12-08, feat/v3-i18n-round2): `v3/panels.tsx` (namespace `panels`, PR line incl. draft), and the transcript pieces `v3/tools.tsx`, `v3/transcript-terminal.tsx`, `v3/terminal-images.tsx`, `v3/subagent-view.tsx`, `v3/running-on.tsx` (namespace `transcript`), `v3/markdown/Markdown.tsx` chrome (`markdown`), `v3/mcp.tsx` + `v3/adapter/McpHost.tsx` (`mcpView`), `v3/adapter/{slots,web-seats}.tsx` (`seatSlots`), `v3/adapter/PrConfirm.tsx` (`prConfirm`) at 0 and off `lint-pending.ts`; tests `v3/round2-{a,b}-i18n.test.tsx`. Workbench, review, chat, composer stay open (other open PRs). Still English: `REVIEW_LATER` from `panels.tsx` as shown by `changes.tsx`, the reply location `{where}` built in `v3/adapter/data.ts`, the `relation unknown` label in `v3/sessions.tsx`.
  progress (2026-12-08, feat/v3-i18n-round3a): `v3/workbench.tsx` (namespace `workbench`), `v3/chat.tsx` + `v3/adapter/chats.tsx` (`chatPane`), `v3/changes.tsx` (`changesView`, incl. the `REVIEW_LATER` text it shows, now `changesView.reviewLater`) at 0 and off `lint-pending.ts`; test `v3/round3a-i18n.test.tsx`. Review and composer are other lanes' files and stay open.
  progress (2026-12-08, feat/v3-i18n-round3b): `v3/live.tsx` (namespace `live`, run counts as plurals per kind) and `v3/adapter/V3App.tsx` (namespace `v3app`) at 0; the reply location `{where}` from `v3/adapter/data.ts` now says `your terminal` through `v3app.yourTerminal` (dative in German, standalone badge through `v3app.yourTerminalAlone`); test `v3/adapter/where-i18n.test.ts`. Still English: `formatCacheLine` (`transforms.ts`) in the live flyout; `v3/tools.tsx` shows `row.where` as a standalone label (dative in German).
  progress (2026-12-08, feat/v3-i18n-round3c): `v3/menus.tsx` (Open-in menu, namespace `menus`; its default/last mark no longer compares English text) and `v3/web-seat.tsx` incl. `seatText` (namespace `webSeat`) at 0; tests `v3/round3-c{1,2}-i18n.test.tsx`. Workbench, review, chat, composer stay with other lanes.
  done (2026-12-09, chore/triage-parked-round7): `gui/src/i18n/lint-pending.ts` is empty, so every `.tsx` under `gui/src` (v3 included) is at 0. The last visible English built in a `.ts` view model is translated: `v3/adapter/data.ts` next step (text and action), Send to agent / Copy prompt, the library state (`tp` plural for days), the Summary host and near-limit line, the chat-view palette entry, the chat thinking note and the folder's git state in the New-session dialog (`folderGitState`; namespace `v3app`, keys `v3app.next.*`, `v3app.kept.*`, `v3app.palette.*`, `v3app.git.*`, `v3app.thinkingWhy`, `v3app.nearLimit`, `v3app.hostedByNexus`); PR numbers pass as text, so `#1234` is never grouped. Kept English on purpose: prompts handed to the agent (`ciPrompt`, the changes-requested prompt, `CONTINUE` in `v3/adapter/actions.ts`), product names, and English menu/verb ids that are translated at display (`v3/window.tsx:346`, `v3/needs.tsx:92`). Test `v3/adapter/round4-data-i18n.test.ts` (seen red first).
- [x] 2.3 Pages, settings, dialogs, overlays, first run.
  progress (2026-12-08, feat/v3-i18n-round1): `v3/settings.tsx`, `v3/firstrun.tsx`, the boards (`v3/board/{Arena,Council,Workflow}Board.tsx`, `BoardPage.tsx`, `arena-model.ts` display text), `v3/deliberation.tsx`, `v3/runs.tsx`, `v3/history.tsx`, `v3/date-range.tsx`, `v3/login-mail.tsx`, `v3/image-editor/ImageEditor.tsx` at 0 and off `lint-pending.ts`; tests `v3/board/board-i18n.test.tsx`. Pages, dialogs, overlays stay open (other lanes). Still English in these views because it comes from shared code: `ago()`/`duration()` in `v3/kit.tsx`, CLI-supplied detail text (`src/commands/mail.ts`), the `Active` label `v3/pages.tsx` passes to the date range.
  progress (2026-12-08, feat/v3-i18n-round2): the window and design fixtures (`v3/window-fixture.tsx`, `v3/design-fixture/{embed,main}.tsx`, namespace `fixture`) at 0; the design embed and page pin English through the new non-persisting `pinLanguage()` because their boards find controls by English names (test `v3/design-fixture/embed-language.test.tsx`). `v3/design-fixture/scene.tsx`, `v3/overlays.tsx`, `v3/kit.tsx`, `v3/web-seat.tsx` stay open (other open PRs).

  progress (2026-12-08, feat/v3-i18n-round3c): `v3/pages.tsx` (namespace `pages`, incl. the `Active` label to the date range; the table's end alignment is a prop now, not a compare against "Active"), `v3/kit.tsx` (namespace `kit`: `duration()` units, `age()`, `checkedAgo()`, batch bar; English output unchanged, German `2T 5h`/`5m`), `v3/overlays.tsx` (namespace `overlays`, plural children), `v3/design-fixture/scene.tsx` (namespace `scene`; English byte-identical for the pinned-English boards, demo data kept as written through `demo()`) at 0 and off `lint-pending.ts`; tests `v3/round3-c1-i18n.test.tsx`, `v3/round3-c2-i18n.test.tsx`. Dialogs stay with other lanes. Still English: the verbs in key hints from the view model, CLI-supplied `b.opens` text in the seat sheet.
  done (2026-12-09, chore/triage-parked-round7): `gui/src/i18n/lint-pending.ts` is empty, so every `.tsx` under `gui/src` (v3 included) is at 0. The last visible English built in a `.ts` view model is translated: `v3/adapter/data.ts` next step (text and action), Send to agent / Copy prompt, the library state (`tp` plural for days), the Summary host and near-limit line, the chat-view palette entry, the chat thinking note and the folder's git state in the New-session dialog (`folderGitState`; namespace `v3app`, keys `v3app.next.*`, `v3app.kept.*`, `v3app.palette.*`, `v3app.git.*`, `v3app.thinkingWhy`, `v3app.nearLimit`, `v3app.hostedByNexus`); PR numbers pass as text, so `#1234` is never grouped. Kept English on purpose: prompts handed to the agent (`ciPrompt`, the changes-requested prompt, `CONTINUE` in `v3/adapter/actions.ts`), product names, and English menu/verb ids that are translated at display (`v3/window.tsx:346`, `v3/needs.tsx:92`). Test `v3/adapter/round4-data-i18n.test.ts` (seen red first).
## Phase 3 — German

- [ ] 3.1 German for every key, reviewed in the running app at the window's own size (no clipped buttons).
  progress (2026-12-08): German written for every key added in this round (en/de parity and placeholder tests in `i18n/i18n.test.ts` green; Codex read-only review of the German, findings fixed). The review in the running app is still to do.
  progress (2026-12-08, round 2): German for every key of the eight new namespaces (`frame`, `panels`, `mcpView`, `transcript`, `markdown`, `prConfirm`, `seatSlots`, `fixture`); Codex read-only review, wording findings fixed. Running-app review still to do.
  progress (2026-12-08, round 3c): German for every key of `pages`, `kit`, `menus`, `scene`, `webSeat`, `overlays` and `needs.view.*`; en/de parity and placeholder tests green. Running-app review still to do.
  progress (2026-12-08, round 3a): German for every key of `changesView`, `chatPane`, `workbench`, `sessionList`; Codex read-only review of the lane diff. Running-app review still to do.
  progress (2026-12-09, round 4): German for every `v3app` key added for the view model; en/de parity and placeholder tests green.
  blocked: the review in the running app at the window's own size needs a desktop build on the owner's Mac (a person looking at clipped buttons); no headless check stands in for it (2026-12-09).
- [x] 3.2 The language follows the app setting already used by the 2.11 GUI.
  progress (2026-12-08): v3 text goes through the same `t()` that reads the stored preference at start, but the v3 window is not wrapped in `LangKeyed` (`redesign/RedesignApp.tsx` is) and has no language picker, so a switch while the window is open does not re-render it. Fix belongs in `v3/adapter/V3App.tsx` + v3 settings.
  done: `V3App` and `V3TrayApp` render under `LangKeyed`, so a switch re-renders the open window and tray, also when another window changes the stored preference (`storage` event); test `v3/adapter/language-switch.test.tsx` (3 cases, on labels first translated in round 3; seen red with the wrappers removed). A picker inside v3 settings is not part of this step (the 2.11 setting is the source).
