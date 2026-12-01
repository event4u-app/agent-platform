# agent-nexus GUI (tray/menubar)

A Tauri (Rust tray/window + React UI) client for `agent-nexus`. It is a **client
of the CLI** — it never re-implements profile or credential logic. It calls the
`agent-nexus <cmd> --json` contract and reads `daemon-state.json`.

## Contract (the only coupling to the core)

- `agent-nexus list --json` — profiles grouped by provider (identity/active/live).
- `agent-nexus status --json` — the **active** profile's own usage snapshot.
- `agent-nexus service status` — daemon health.
- Actions call `agent-nexus use|run|web`.

No cross-account usage ranking or switch-on-limit exists here (the anti-rotation
lock — see `agents/roadmaps/archive/road-to-agent-switch-autoswitch-rejected.md`).

## Develop

```bash
pnpm install         # one install for the whole repository
cd gui
pnpm test            # vitest — pure view-model transforms
pnpm run tauri dev   # run the tray app (needs the Rust toolchain + a desktop session)
pnpm run tauri build # package (.app/.dmg on macOS, .msi/.exe on Windows)
```

## Prerequisites (GUI only — the CLI core stays dependency-free)

- Node ≥ 20 and the Rust toolchain (`rustc`/`cargo`).
- A tray icon at `src-tauri/icons/icon.png` (generate with `pnpm run tauri icon <src>`).
- Platform webview: macOS/Windows ship one; Linux needs `webkit2gtk`.

The `agent-nexus` binary must be installed on your shell `PATH` — `npm link`
in the repo root, or `npm install -g @event4u/agent-nexus`. A menu-bar
app launched from Finder only inherits a minimal `PATH`, so on macOS/Linux the
GUI recovers your real login-shell `PATH` at startup to find the binary.
