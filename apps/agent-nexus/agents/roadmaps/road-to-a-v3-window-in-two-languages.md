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

- [ ] 2.1 Frame, sessions list, needs, limits, tray.
  progress (2026-12-08, feat/v3-i18n-round1): `v3/limits.tsx` at 0 (namespace `limits`, weekly window label and stale tooltip translated at display, tests `v3/limits-i18n.test.tsx`). Frame, sessions, needs, tray are other lanes' files and stay open.
- [ ] 2.2 Workbench, panels, review, chat, composer.
- [ ] 2.3 Pages, settings, dialogs, overlays, first run.
  progress (2026-12-08, feat/v3-i18n-round1): `v3/settings.tsx`, `v3/firstrun.tsx`, the boards (`v3/board/{Arena,Council,Workflow}Board.tsx`, `BoardPage.tsx`, `arena-model.ts` display text), `v3/deliberation.tsx`, `v3/runs.tsx`, `v3/history.tsx`, `v3/date-range.tsx`, `v3/login-mail.tsx`, `v3/image-editor/ImageEditor.tsx` at 0 and off `lint-pending.ts`; tests `v3/board/board-i18n.test.tsx`. Pages, dialogs, overlays stay open (other lanes). Still English in these views because it comes from shared code: `ago()`/`duration()` in `v3/kit.tsx`, CLI-supplied detail text (`src/commands/mail.ts`), the `Active` label `v3/pages.tsx` passes to the date range.

## Phase 3 — German

- [ ] 3.1 German for every key, reviewed in the running app at the window's own size (no clipped buttons).
  progress (2026-12-08): German written for every key added in this round (en/de parity and placeholder tests in `i18n/i18n.test.ts` green; Codex read-only review of the German, findings fixed). The review in the running app is still to do.
- [ ] 3.2 The language follows the app setting already used by the 2.11 GUI.
  progress (2026-12-08): v3 text goes through the same `t()` that reads the stored preference at start, but the v3 window is not wrapped in `LangKeyed` (`redesign/RedesignApp.tsx` is) and has no language picker, so a switch while the window is open does not re-render it. Fix belongs in `v3/adapter/V3App.tsx` + v3 settings.
