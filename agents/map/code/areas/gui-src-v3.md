# gui-src-v3 — gui/src/v3

> Part of [Map of agent-switch](../MAP.md). Generated; never edit by hand.

113 files · cohesion 55.8 % · tests 56.6 % · outside hub folder 0 %

## Files, most used first

| File | Role | Used by | Uses |
|---|---|---|---|
| `gui/src/v3/kit.tsx` | code | 31 | 5 |
| `gui/src/v3/window.tsx` | code | 27 | 34 |
| `gui/src/v3/timeline.ts` | code | 25 | 0 |
| `gui/src/v3/sessions.tsx` | code | 21 | 8 |
| `gui/src/v3/window-fixture.tsx` | code | 18 | 3 |
| `gui/src/v3/workbench.tsx` | code | 17 | 14 |
| `gui/src/v3/chat.tsx` | code | 15 | 11 |
| `gui/src/v3/settings.tsx` | code | 15 | 12 |
| `gui/src/v3/menus.tsx` | code | 14 | 5 |
| `gui/src/v3/limits.tsx` | code | 13 | 8 |
| `gui/src/v3/pages.tsx` | code | 12 | 15 |
| `gui/src/v3/needs.tsx` | code | 11 | 3 |
| `gui/src/v3/panels.tsx` | code | 10 | 6 |
| `gui/src/v3/chatview.tsx` | code | 9 | 12 |
| `gui/src/v3/composer.tsx` | code | 8 | 7 |
| `gui/src/v3/dialogs.tsx` | code | 8 | 14 |
| `gui/src/v3/review.tsx` | code | 8 | 10 |
| `gui/src/v3/tools.tsx` | code | 8 | 7 |
| `gui/src/v3/tray.tsx` | code | 7 | 10 |
| `gui/src/v3/web-seat.tsx` | code | 7 | 8 |
| `gui/src/v3/frame.tsx` | code | 6 | 7 |
| `gui/src/v3/layout.ts` | code | 6 | 2 |
| `gui/src/v3/overlays.tsx` | code | 6 | 9 |
| `gui/src/v3/runs.tsx` | code | 6 | 5 |
| `gui/src/v3/virtual.tsx` | code | 6 | 1 |
| `gui/src/v3/file-drop.tsx` | code | 5 | 1 |
| `gui/src/v3/held-order.ts` | code | 5 | 1 |
| `gui/src/v3/keys.ts` | code | 5 | 0 |
| `gui/src/v3/changes.tsx` | code | 4 | 7 |
| `gui/src/v3/copy-source.ts` | code | 4 | 1 |
| `gui/src/v3/tabs.ts` | code | 4 | 0 |
| `gui/src/v3/turn-stop.ts` | code | 4 | 1 |
| `gui/src/v3/update-later.ts` | code | 4 | 1 |
| `gui/src/v3/appearance.ts` | code | 3 | 2 |
| `gui/src/v3/chat-export.ts` | code | 3 | 1 |
| `gui/src/v3/composer.test.tsx` | test | 3 | 2 |
| `gui/src/v3/firstrun.tsx` | code | 3 | 4 |
| `gui/src/v3/focus.ts` | code | 3 | 1 |
| `gui/src/v3/hints.ts` | code | 3 | 1 |
| `gui/src/v3/model-label.ts` | code | 3 | 0 |
| `gui/src/v3/pane-tabs.test-helper.ts` | code | 3 | 2 |
| `gui/src/v3/subagent-view.tsx` | code | 3 | 4 |
| `gui/src/v3/transcript-terminal.tsx` | code | 3 | 2 |
| `gui/src/v3/chat.test.tsx` | test | 2 | 3 |
| `gui/src/v3/chatview.test.tsx` | test | 2 | 5 |
| `gui/src/v3/date-range.tsx` | code | 2 | 3 |
| `gui/src/v3/deliberation.tsx` | code | 2 | 5 |
| `gui/src/v3/design-gap.test.tsx` | test | 2 | 4 |
| `gui/src/v3/history.tsx` | code | 2 | 5 |
| `gui/src/v3/login-mail.tsx` | code | 2 | 7 |
| `gui/src/v3/mcp.tsx` | code | 2 | 3 |
| `gui/src/v3/multi-select.tsx` | code | 2 | 4 |
| `gui/src/v3/running-on.tsx` | code | 2 | 6 |
| `gui/src/v3/tray.test.tsx` | test | 2 | 7 |
| `gui/src/v3/tree.test.tsx` | test | 2 | 4 |
| `gui/src/a11y.test.tsx` | test | 1 | 13 |
| `gui/src/v3/frame.test.tsx` | test | 1 | 2 |
| `gui/src/v3/hints.test.ts` | test | 1 | 2 |
| `gui/src/v3/pages.test.tsx` | test | 1 | 2 |
| `gui/src/v3/pane-tabs.test.tsx` | test | 1 | 4 |
| … 53 more | | | |

## What this area depends on outside itself

- `gui/package-lock.json` (infra) — 199 link(s)
- `gui/src/ipc.ts` (infra) — 35 link(s)
- `gui/src/lib/utils.ts` (gui-src-lib) — 27 link(s)
- `gui/src/vm/types.ts` (infra) — 22 link(s)
- `gui/src/ui/Button.tsx` (gui-src-ui) — 18 link(s)
- `gui/src/v3/themes/resolve.ts` (gui-src-v3-themes) — 16 link(s)
- `gui/src/ui/SessionStateIcon.tsx` (gui-src-ui) — 13 link(s)
- `gui/src/ui/Segmented.tsx` (gui-src-ui) — 12 link(s)
- `gui/src/v3/adapter/data.ts` (gui-src-v3-adapter) — 9 link(s)
- `gui/src/v3/adapter/useBridge.ts` (gui-src-v3-adapter) — 9 link(s)
- `gui/src/v3/adapter/limit-auto.ts` (gui-src-v3-adapter) — 8 link(s)
- `gui/src/v3/adapter/useTimeline.ts` (gui-src-v3-adapter) — 8 link(s)
- `gui/src/v3/image-editor/image-source.ts` (gui-src-v3-image-editor) — 7 link(s)
- `gui/src/redesign/engines/test-storage.ts` (gui-src-redesign-engines) — 6 link(s)
- `gui/src/transforms.ts` (gui-src) — 6 link(s)
