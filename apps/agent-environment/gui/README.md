# Agent Environment — window and tray

A small window and a tray for `agent-environment` (roadmap
`road-to-an-environment-every-tree-can-start`, Phase 11). Tauri 2, Vite and React
18, in the shape of `apps/agent-switch/gui/`. It is a client of the CLI's `--json`
contract and nothing else: it lists what `agent-environment status --json` prints,
and every change is a CLI call. It reads no store of the product and none of
Agent Nexus; Nexus stays the place where environments meet sessions.

The views (card, start dialog with the lifetime picker, overview, settings page)
come from `packages/environment-ui`, the same package Nexus's window consumes.

## What it may run

`src-tauri/src/cli.rs` runs `agent-environment` with an argument array (never a
shell string), stdin closed, killed after 60 s, and only when the calling window
and the arguments match a shape in `src-tauri/cli-allowlist.json`:

| Window | Calls |
|---|---|
| main | `status`, `whoami`, `plan --manifest <file> --tree <name>`, `up --manifest <file> --tree <name> --for <d|never> --detach`, `start <env> --detach`, `stop <env>`, `lifetime <env> --extend 1h`, `settings`, `settings set clock.<lifetime|retention|share|warning> <duration>`, `actions <env>`, `run <env> <action>` (never `shell`), `doctor --collisions [--manifest <file>]`, `repair <env> <service>` (each with `--json`) |
| tray | `status`, `stop <env>`, `lifetime <env> --extend 1h` |

A lifetime of `never`, `remove --data` and `share` are a person's act (contract
§ Who may open: no agent marker and no agent program among the parents; no
terminal needed). The window asks `whoami --json` and offers `never` on a new
environment only when the CLI answers `person`; the CLI checks again on the
call. `remove --data` and `share` are not offered and the allowlist has no shape
for them. The window reads the collision check once each time a card opens
(never in the poll, never for an environment on another machine, since doctor
reads only this one) and offers Repair for each part at either end of a broken
link. Besides the CLI the window may open an environment's loopback
address (`http://127.0.0.1:<port>/…`) in the browser. No Tauri plugin is linked;
`src-tauri/capabilities.baseline.json` pins the grants, and
`src/capabilities-baseline.test.ts` fails when the app grants more.

`lifetime` and `settings` arrive with the product's Phase 3; until then the
window shows the CLI's error for them and everything else works.

## Develop

```bash
pnpm --filter agent-environment-gui test      # vitest: views, the stubbed CLI, the allowlist, languages
pnpm --filter agent-environment-gui exec tsc --noEmit
cargo test --manifest-path apps/agent-environment/gui/src-tauri/Cargo.toml   # allowlist cases, timeout, address check
pnpm --filter agent-environment-gui tauri dev # the window against the installed agent-environment
```

Languages: English and German, following the system language; every visible
text goes through `t()` (`src/i18n/`), the views through their own tables.
`src/i18n/lint.test.ts` fails on inline text.

## Remove the window

The window makes no file of its own. What exists because of it:

| What | macOS | Linux | Windows |
|---|---|---|---|
| The app | `/Applications/agent-environment.app` | the installed package (`.deb`, `.rpm`) or the AppImage | Apps & features › agent-environment |
| Web view data | `~/Library/WebKit/com.event4u.agent-environment/` | `~/.local/share/com.event4u.agent-environment/` | `%LOCALAPPDATA%\com.event4u.agent-environment\` |
| Web view cache | `~/Library/Caches/com.event4u.agent-environment/` | `~/.cache/com.event4u.agent-environment/` | (inside the data folder) |

Quit the window (tray › Quit), remove the app, then the folders. The environments
themselves and the product's home are the CLI's: `agent-environment help` ends
with how to remove them.
