# Map of agent-switch

> Built by `agent-config code-graph map`; the commit it describes and its freshness are in `manifest.json` — compare that commit with HEAD yourself.
> Deterministic, no model call. Rebuild with `agent-config code-graph map`; never edit by hand.

**958 files · 34 areas · 14988 trusted links · guess share 7 %**

Thresholds: seed 42 · infrastructure above in-degree 68 · areas under 3 files fold into "small parts" · an area above 25 % is split once · lists capped at 15.

Convention providers: none detected — only the framework-neutral default ran.

## Health — C, 50.2 of 100

| Part | Value | Points |
|---|---|---|
| Dead code files | 0.6 % | 24.2 / 25 |
| File cycles | 10 | 0 / 25 |
| Guessed edges | 7 % | 19.2 / 25 |
| Hotspot files | 3.6 % | 6.8 / 25 |

Formula: `health.formula` in `code/map.json`.

Top findings:

- 10 file cycles
- no layers.yaml, so no layer breaches checked
- 3 dead files (exports unchecked: the extractor records no exportedness, so an exported but unimported file counts as dead; entry files and files reached by a guessed link are never counted)
- hotspot `gui/src/ipc.ts`: 108 commits × 2317 lines
- hotspot `gui/package-lock.json`: 33 commits × 7029 lines

## Knowledge areas

Beside Code, each area is filled by its own reader. Every fact carries a witness (file, line, hash) and its confirm state in `code/map.json` → `areas`, and data, interfaces, runtime and delivery also in a folder each.

- data: data lane (migrations, dumps, snapshots) found nothing — no migration, schema file, committed dump or snapshot was found
- systems: 1 runtime, 2 frameworks, 1014 packages, 4 findings — systems lane (lockfiles, manifests, version files, images, CI)
- interfaces: 8 services, 14 operations, 8 findings — interfaces lane (call sites, contracts, configuration names)
- runtime: runtime lane (compose, Dockerfiles, Terraform, Kubernetes, task files) found nothing — no compose file, Dockerfile, Terraform or Kubernetes manifest was found
- delivery: 4 workflows, 12 jobs, 33 findings — delivery lane (GitHub Actions, GitLab CI)
- impact: no data yet — no reader for this area ran on this tree
- agent: 15 verbs, 0 findings — code-graph CLI and MCP surface

## Areas

Files grouped by folder — a folder above 40 files (or a quarter of them) is split one level deeper — and each
test joins the area of the file it links to most, so an area changes only when its own files do.
*Outside hub folder* is the share of an area's non-test files whose directory differs from its hub's.

| Area | Named after (hub) | Files | Cohesion | Tests | Outside hub folder | Most used |
|---|---|---|---|---|---|---|
| [src](code/areas/src.md) | src | 217 | 47.9 % | 53 % | 0 % | `providers.ts`, `usage.ts`, `api.ts` |
| [gui-src-v3](code/areas/gui-src-v3.md) | gui/src/v3 | 113 | 55.6 % | 56.6 % | 0 % | `kit.tsx`, `timeline.ts`, `window.tsx` |
| [src-commands](code/areas/src-commands.md) | src/commands | 55 | 11.3 % | 25.5 % | 0 % | `shared.ts`, `bridge.ts`, `needs.ts` |
| [gui-src](code/areas/gui-src.md) | gui/src | 47 | 40.7 % | 48.9 % | 0 % | `settings-store.ts`, `transforms.ts`, `notifications.ts` |
| [gui-src-redesign-screens](code/areas/gui-src-redesign-screens.md) | gui/src/redesign/screens | 47 | 25.5 % | 19.1 % | 34.2 % | `logic.ts`, `terminal-sheet.tsx`, `prefs.ts` |
| [gui-src-v3-adapter](code/areas/gui-src-v3-adapter.md) | gui/src/v3/adapter | 36 | 36 % | 50 % | 0 % | `data.ts`, `actions.ts`, `feeds.ts` |
| [gui-src-i18n](code/areas/gui-src-i18n.md) | gui/src/i18n | 33 | 20.8 % | 3 % | 87.5 % | `index.ts`, `react.tsx`, `index.ts` |
| [gui-src-vm](code/areas/gui-src-vm.md) | gui/src/vm | 31 | 32.4 % | 61.3 % | 0 % | `store.tsx`, `rules.ts`, `load.ts` |
| [gui-src-ui](code/areas/gui-src-ui.md) | gui/src/ui | 23 | 12 % | 8.7 % | 0 % | `Button.tsx`, `Segmented.tsx`, `Typography.tsx` |
| [gui-src-redesign-engines](code/areas/gui-src-redesign-engines.md) | gui/src/redesign/engines | 19 | 24.9 % | 31.6 % | 0 % | `bus.ts`, `test-storage.ts`, `notice-text.ts` |
| [src-link](code/areas/src-link.md) | src/link | 18 | 54.2 % | 44.4 % | 0 % | `requests.ts`, `limits.ts`, `execute.ts` |
| [tests](code/areas/tests.md) | tests | 15 | 0 % | 100 % | 0 % | `cli-snapshot.test.ts`, `agent-config-root-e2e.test.ts`, `cli-e2e-acp.test.ts` |
| [gui-src-v3-design-fixture](code/areas/gui-src-v3-design-fixture.md) | gui/src/v3/design-fixture | 14 | 38.8 % | 50 % | 0 % | `scene.tsx`, `embed.tsx`, `long-chat.ts` |
| [src-bridge](code/areas/src-bridge.md) | src/bridge | 13 | 49.1 % | 46.2 % | 0 % | `claude-bridge.ts`, `inbox.ts`, `pending.ts` |
| [gui](code/areas/gui.md) | gui | 9 | 0 % | 100 % | 0 % | `ipc-bridge-scope.test.ts`, `parity.test.ts`, `silent-start.test.ts` |
| [gui-scripts](code/areas/gui-scripts.md) | gui/scripts | 9 | 53.6 % | 0 % | 0 % | `fixtures.mjs`, `seed.mjs`, `tauri-shim.mjs` |
| [gui-src-v3-markdown](code/areas/gui-src-v3-markdown.md) | gui/src/v3/markdown | 9 | 73.2 % | 33.3 % | 0 % | `Markdown.tsx`, `fixtures.ts`, `parse.ts` |
| [src-host](code/areas/src-host.md) | src/host | 9 | 36.8 % | 55.6 % | 0 % | `tmux-host.ts`, `lease.ts`, `tmux-host.test.ts` |
| [src-mail](code/areas/src-mail.md) | src/mail | 9 | 9.8 % | 22.2 % | 0 % | `builtin-apps.ts`, `gmail.ts`, `mailapp.ts` |
| [scripts](code/areas/scripts.md) | scripts | 8 | 25 % | 0 % | 62.5 % | `validate.py`, `release.mjs`, `design-tokens.mjs` |
| [gui-src-redesign-tray](code/areas/gui-src-redesign-tray.md) | gui/src/redesign/tray | 7 | 35.3 % | 42.9 % | 0 % | `bridge.ts`, `TrayApp.tsx`, `Tray.tsx` |
| [gui-src-v3-board](code/areas/gui-src-v3-board.md) | gui/src/v3/board | 7 | 77.1 % | 14.3 % | 0 % | `types.ts`, `BoardPage.tsx`, `ArenaBoard.tsx` |
| [gui-src-v3-themes](code/areas/gui-src-v3-themes.md) | gui/src/v3/themes | 6 | 42 % | 50 % | 0 % | `resolve.ts`, `registry.ts`, `settings.test.tsx` |
| [gui-src-redesign](code/areas/gui-src-redesign.md) | gui/src/redesign | 5 | 5.7 % | 0 % | 0 % | `Hosts.tsx`, `Shell.tsx`, `shortcuts.ts` |
| [src-engine](code/areas/src-engine.md) | src/engine | 5 | 26.7 % | 40 % | 0 % | `server.ts`, `client.ts`, `run.ts` |

9 smaller areas are listed in `code/map.json` and in `index.html`.

## Infrastructure

Files used by more than 68 other files. They are drawn apart and do not decide areas.

- `gui/package-lock.json` — used by 323 files
- `gui/src/ipc.ts` — used by 104 files
- `gui/src/vm/types.ts` — used by 83 files
- `src/profiles.ts` — used by 99 files

## Surprising links

Links between two areas that are otherwise barely connected, rarest first.

- `gui/pet.html` → `gui/src/pet-main.ts`
- `gui/src/redesign/screens/settings/advanced.tsx` → `gui/src/v3/markdown/Markdown.tsx`
- `gui/src/redesign/tray/Tray.tsx` → `gui/src/lib/utils.ts`
- `gui/src/tray-main.tsx` → `gui/src/redesign/tray/TrayApp.tsx`
- `gui/src/updates.ts` → `src/gui-launch.ts`
- `gui/src/v3/adapter/useBridge.ts` → `src/bridge/claude-bridge.ts`
- `gui/src/v3/design-fixture/scene.tsx` → `gui/src/redesign/Hosts.tsx`
- `gui/src/v3/design-fixture/scene.tsx` → `gui/src/redesign/screens/settings/claude.tsx`
- `gui/src/v3/design-fixture/scene.tsx` → `gui/src/terminal.ts`
- `gui/src/v3/design-fixture/scene.tsx` → `gui/src/ui/AcRoot.tsx`
- `gui/src/v3/image-editor/ImageEditor.tsx` → `gui/src/lib/utils.ts`
- `gui/src/v3/markdown/Markdown.tsx` → `gui/src/lib/utils.ts`
- `gui/src/vm/usage-loader.ts` → `src/commands/mail.ts`
- `tests/bridge-pending.test.ts` → `src/engine/server.ts`
- `tests/bridge-pending.test.ts` → `src/store/store.ts`

## Entry points

- none declared

## Files by role

*isolated* means no trusted link in or out — never "dead": a file reached by reflection,
a string path or a framework convention the engine does not read is isolated too.

| Role | Files |
|---|---|
| code | 449 |
| test | 342 |
| config | 7 |
| doc | 142 |
| infra | 4 |
| isolated | 14 |

## Guessed links

1306 links were resolved by name only (no import, no type) and are not drawn by default; they are 7 % of all file-to-file links.

> Budget of 2000 tokens reached — cut: Cycles, External dependencies. Read one with `agent-config code-graph map --section <name>`; never open `code/map.json` for it.
