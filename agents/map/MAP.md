# Map of agent-switch

> Built by `agent-config code-graph map`; the commit it describes and its freshness are in `manifest.json` — compare that commit with HEAD yourself.
> Deterministic, no model call. Rebuild with `agent-config code-graph map`; never edit by hand.

**893 files · 32 areas · 13779 trusted links · guess share 6.8 %**

Thresholds: seed 42 · infrastructure above in-degree 66 · areas under 3 files fold into "small parts" · an area above 25 % is split once · lists capped at 15.

Convention providers: none detected — only the framework-neutral default ran.

## Health — C, 50.1 of 100

| Part | Value | Points |
|---|---|---|
| Dead code files | 0.7 % | 24.1 / 25 |
| File cycles | 9 | 0 / 25 |
| Guessed edges | 6.8 % | 19.3 / 25 |
| Hotspot files | 3.7 % | 6.7 / 25 |

Formula: `health.formula` in `code/map.json`.

Top findings:

- 9 file cycles
- no layers.yaml, so no layer breaches checked
- 3 dead files (exports unchecked: the extractor records no exportedness, so an exported but unimported file counts as dead; entry files and files reached by a guessed link are never counted)
- hotspot `gui/package-lock.json`: 33 commits × 7029 lines
- hotspot `gui/src/ipc.ts`: 105 commits × 2144 lines

## Knowledge areas

Beside Code, each area is filled by its own reader. Every fact carries a witness (file, line, hash) and its confirm state in `code/map.json` → `areas`, and data, interfaces, runtime and delivery also in a folder each.

- data: data lane (migrations, dumps, snapshots) found nothing — no migration, schema file, committed dump or snapshot was found
- systems: 1 runtime, 2 frameworks, 1014 packages, 4 findings — systems lane (lockfiles, manifests, version files, images, CI)
- interfaces: 6 services, 12 operations, 7 findings — interfaces lane (call sites, contracts, configuration names)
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
| [src](code/areas/src.md) | src | 197 | 48.5 % | 51.8 % | 0 % | `providers.ts`, `usage.ts`, `api.ts` |
| [gui-src-v3](code/areas/gui-src-v3.md) | gui/src/v3 | 104 | 58 % | 55.8 % | 0 % | `kit.tsx`, `window.tsx`, `timeline.ts` |
| [src-commands](code/areas/src-commands.md) | src/commands | 51 | 11.5 % | 25.5 % | 0 % | `shared.ts`, `bridge.ts`, `needs.ts` |
| [gui-src-redesign-screens](code/areas/gui-src-redesign-screens.md) | gui/src/redesign/screens | 47 | 25.6 % | 19.1 % | 34.2 % | `logic.ts`, `prefs.ts`, `terminal-sheet.tsx` |
| [gui-src](code/areas/gui-src.md) | gui/src | 44 | 40.3 % | 50 % | 0 % | `transforms.ts`, `settings-store.ts`, `notifications.ts` |
| [gui-src-v3-adapter](code/areas/gui-src-v3-adapter.md) | gui/src/v3/adapter | 35 | 36.2 % | 51.4 % | 0 % | `data.ts`, `feeds.ts`, `useBridge.ts` |
| [gui-src-i18n](code/areas/gui-src-i18n.md) | gui/src/i18n | 34 | 20.9 % | 5.9 % | 87.5 % | `index.ts`, `react.tsx`, `index.ts` |
| [gui-src-ui](code/areas/gui-src-ui.md) | gui/src/ui | 23 | 12.2 % | 8.7 % | 0 % | `Button.tsx`, `Segmented.tsx`, `Typography.tsx` |
| [gui-src-vm](code/areas/gui-src-vm.md) | gui/src/vm | 23 | 33.9 % | 52.2 % | 0 % | `rules.ts`, `load.ts`, `build.ts` |
| [gui-src-redesign-engines](code/areas/gui-src-redesign-engines.md) | gui/src/redesign/engines | 20 | 25 % | 35 % | 0 % | `bus.ts`, `test-storage.ts`, `notice-text.ts` |
| [src-link](code/areas/src-link.md) | src/link | 18 | 54.4 % | 44.4 % | 0 % | `requests.ts`, `limits.ts`, `pace.ts` |
| [tests](code/areas/tests.md) | tests | 14 | 0 % | 100 % | 0 % | `cli-snapshot.test.ts`, `agent-config-root-e2e.test.ts`, `cli-e2e-acp.test.ts` |
| [src-bridge](code/areas/src-bridge.md) | src/bridge | 13 | 49.1 % | 46.2 % | 0 % | `claude-bridge.ts`, `inbox.ts`, `pending.ts` |
| [gui-scripts](code/areas/gui-scripts.md) | gui/scripts | 9 | 53.6 % | 0 % | 0 % | `fixtures.mjs`, `seed.mjs`, `tauri-shim.mjs` |
| [gui-src-v3-design-fixture](code/areas/gui-src-v3-design-fixture.md) | gui/src/v3/design-fixture | 9 | 21.1 % | 44.4 % | 0 % | `scene.tsx`, `embed.tsx`, `board-fixture.ts` |
| [gui-src-v3-markdown](code/areas/gui-src-v3-markdown.md) | gui/src/v3/markdown | 9 | 73.2 % | 33.3 % | 0 % | `Markdown.tsx`, `fixtures.ts`, `parse.ts` |
| [src-host](code/areas/src-host.md) | src/host | 9 | 36.8 % | 55.6 % | 0 % | `tmux-host.ts`, `lease.ts`, `tmux-host.test.ts` |
| [gui](code/areas/gui.md) | gui | 8 | 0 % | 100 % | 0 % | `ipc-bridge-scope.test.ts`, `parity.test.ts`, `silent-start.test.ts` |
| [scripts](code/areas/scripts.md) | scripts | 8 | 25 % | 0 % | 62.5 % | `validate.py`, `release.mjs`, `design-tokens.mjs` |
| [gui-src-v3-board](code/areas/gui-src-v3-board.md) | gui/src/v3/board | 7 | 77.1 % | 14.3 % | 0 % | `types.ts`, `BoardPage.tsx`, `ArenaBoard.tsx` |
| [gui-src-redesign](code/areas/gui-src-redesign.md) | gui/src/redesign | 6 | 10.9 % | 16.7 % | 0 % | `Hosts.tsx`, `Shell.tsx`, `shortcuts.ts` |
| [gui-src-redesign-tray](code/areas/gui-src-redesign-tray.md) | gui/src/redesign/tray | 6 | 33.5 % | 50 % | 0 % | `bridge.ts`, `TrayApp.tsx`, `Tray.tsx` |
| [gui-src-v3-themes](code/areas/gui-src-v3-themes.md) | gui/src/v3/themes | 6 | 42 % | 50 % | 0 % | `resolve.ts`, `registry.ts`, `settings.test.tsx` |
| [src-engine](code/areas/src-engine.md) | src/engine | 5 | 26.7 % | 40 % | 0 % | `server.ts`, `client.ts`, `run.ts` |
| [src-timeline](code/areas/src-timeline.md) | src/timeline | 5 | 45.6 % | 40 % | 0 % | `events.ts`, `claude.ts`, `timeline-claude.test.ts` |

7 smaller areas are listed in `code/map.json` and in `index.html`.

## Infrastructure

Files used by more than 66 other files. They are drawn apart and do not decide areas.

- `gui/package-lock.json` — used by 301 files
- `gui/src/ipc.ts` — used by 97 files
- `gui/src/vm/store.tsx` — used by 67 files
- `gui/src/vm/types.ts` — used by 81 files
- `src/profiles.ts` — used by 84 files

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
- `gui/src/v3/markdown/Markdown.tsx` → `gui/src/lib/utils.ts`
- `gui/src/vm/usage-loader.ts` → `src/gui-launch.ts`
- `tests/bridge-pending.test.ts` → `src/engine/server.ts`
- `tests/bridge-pending.test.ts` → `src/store/store.ts`
- `gui/src/a11y.test.tsx` → `gui/src/redesign/tray/Tray.tsx`

## Entry points

- none declared

## Files by role

*isolated* means no trusted link in or out — never "dead": a file reached by reflection,
a string path or a framework convention the engine does not read is isolated too.

| Role | Files |
|---|---|
| code | 419 |
| test | 309 |
| config | 7 |
| doc | 139 |
| infra | 5 |
| isolated | 14 |

> Budget of 2000 tokens reached — cut: Cycles, External dependencies, Guesses. Read one with `agent-config code-graph map --section <name>`; never open `code/map.json` for it.
