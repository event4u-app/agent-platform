# gui-src-v3 — gui/src/v3

> Part of [Map of agent-switch](../MAP.md). Generated; never edit by hand.

101 files · cohesion 57.7 % · tests 55.4 % · outside hub folder 0 %

## Files, most used first

| File | Role | Used by | Uses |
|---|---|---|---|
| `gui/src/v3/kit.tsx` | code | 28 | 5 |
| `gui/src/v3/window.tsx` | code | 27 | 33 |
| `gui/src/v3/sessions.tsx` | code | 21 | 8 |
| `gui/src/v3/timeline.ts` | code | 21 | 0 |
| `gui/src/v3/window-fixture.tsx` | code | 18 | 3 |
| `gui/src/v3/workbench.tsx` | code | 15 | 13 |
| `gui/src/v3/settings.tsx` | code | 14 | 12 |
| `gui/src/v3/chat.tsx` | code | 13 | 11 |
| `gui/src/v3/limits.tsx` | code | 13 | 7 |
| `gui/src/v3/pages.tsx` | code | 12 | 14 |
| `gui/src/v3/menus.tsx` | code | 11 | 5 |
| `gui/src/v3/needs.tsx` | code | 11 | 3 |
| `gui/src/v3/panels.tsx` | code | 9 | 6 |
| `gui/src/v3/dialogs.tsx` | code | 8 | 14 |
| `gui/src/v3/tools.tsx` | code | 8 | 7 |
| `gui/src/v3/chatview.tsx` | code | 7 | 9 |
| `gui/src/v3/review.tsx` | code | 7 | 10 |
| `gui/src/v3/composer.tsx` | code | 6 | 5 |
| `gui/src/v3/layout.ts` | code | 6 | 2 |
| `gui/src/v3/overlays.tsx` | code | 6 | 10 |
| `gui/src/v3/runs.tsx` | code | 6 | 5 |
| `gui/src/v3/tray.tsx` | code | 6 | 10 |
| `gui/src/v3/frame.tsx` | code | 5 | 7 |
| `gui/src/v3/held-order.ts` | code | 5 | 1 |
| `gui/src/v3/keys.ts` | code | 5 | 0 |
| `gui/src/v3/copy-source.ts` | code | 4 | 1 |
| `gui/src/v3/model-label.ts` | code | 4 | 0 |
| `gui/src/v3/tabs.ts` | code | 4 | 0 |
| `gui/src/v3/turn-stop.ts` | code | 4 | 1 |
| `gui/src/v3/update-later.ts` | code | 4 | 1 |
| `gui/src/v3/virtual.tsx` | code | 4 | 1 |
| `gui/src/v3/appearance.ts` | code | 3 | 2 |
| `gui/src/v3/chat-export.ts` | code | 3 | 1 |
| `gui/src/v3/composer.test.tsx` | test | 3 | 2 |
| `gui/src/v3/firstrun.tsx` | code | 3 | 4 |
| `gui/src/v3/focus.ts` | code | 3 | 1 |
| `gui/src/v3/hints.ts` | code | 3 | 1 |
| `gui/src/v3/pane-tabs.test-helper.ts` | code | 3 | 2 |
| `gui/src/v3/subagent-view.tsx` | code | 3 | 3 |
| `gui/src/v3/transcript-terminal.tsx` | code | 3 | 2 |
| `gui/src/v3/chat.test.tsx` | test | 2 | 3 |
| `gui/src/v3/chatview.test.tsx` | test | 2 | 5 |
| `gui/src/v3/date-range.tsx` | code | 2 | 3 |
| `gui/src/v3/deliberation.tsx` | code | 2 | 5 |
| `gui/src/v3/design-gap.test.tsx` | test | 2 | 4 |
| `gui/src/v3/history.tsx` | code | 2 | 5 |
| `gui/src/v3/mcp.tsx` | code | 2 | 3 |
| `gui/src/v3/multi-select.tsx` | code | 2 | 4 |
| `gui/src/v3/running-on.tsx` | code | 2 | 6 |
| `gui/src/v3/tray.test.tsx` | test | 2 | 7 |
| `gui/src/v3/tree.test.tsx` | test | 2 | 4 |
| `gui/src/a11y.test.tsx` | test | 1 | 13 |
| `gui/src/v3/chat-truth.test.tsx` | test | 1 | 10 |
| `gui/src/v3/frame.test.tsx` | test | 1 | 2 |
| `gui/src/v3/hints.test.ts` | test | 1 | 2 |
| `gui/src/v3/pages.test.tsx` | test | 1 | 2 |
| `gui/src/v3/pane-tabs.test.tsx` | test | 1 | 4 |
| `gui/src/v3/reach.test.tsx` | test | 1 | 4 |
| `gui/src/v3/review.test.tsx` | test | 1 | 4 |
| `gui/src/v3/tabs.test.ts` | test | 1 | 2 |
| … 41 more | | | |

## What this area depends on outside itself

- `gui/package-lock.json` (infra) — 168 link(s)
- `gui/src/lib/utils.ts` (gui-src-lib) — 24 link(s)
- `gui/src/vm/types.ts` (infra) — 21 link(s)
- `gui/src/v3/themes/resolve.ts` (gui-src-v3-themes) — 16 link(s)
- `gui/src/ui/Button.tsx` (gui-src-ui) — 15 link(s)
- `gui/src/ipc.ts` (infra) — 14 link(s)
- `gui/src/ui/SessionStateIcon.tsx` (gui-src-ui) — 13 link(s)
- `gui/src/v3/adapter/useBridge.ts` (gui-src-v3-adapter) — 13 link(s)
- `gui/src/ui/Segmented.tsx` (gui-src-ui) — 11 link(s)
- `gui/src/v3/adapter/useTimeline.ts` (gui-src-v3-adapter) — 11 link(s)
- `gui/src/v3/adapter/data.ts` (gui-src-v3-adapter) — 9 link(s)
- `gui/src/v3/adapter/limit-auto.ts` (gui-src-v3-adapter) — 8 link(s)
- `gui/src/redesign/engines/test-storage.ts` (gui-src-redesign-engines) — 6 link(s)
- `gui/src/transforms.ts` (gui-src) — 6 link(s)
- `gui/src/v3/adapter/slots.tsx` (gui-src-v3-adapter) — 6 link(s)
