# Release dry run of Agent Switch, 2026-11-30 (step 1.8)

`release.yml`, run 46384235855, `dry_run: true`, tag input `switch-v2.14.3`, on
commit `930eb63`. All four jobs succeeded; nothing was published.

| Release 2.14.3 asset | Dry run |
|---|---|
| `agent-switch-2.14.3-1.x86_64.rpm` | same name |
| `agent-switch_2.14.3_amd64.AppImage` | same name |
| `agent-switch_2.14.3_amd64.deb` | same name |
| `agent-switch_2.14.3_universal.dmg` | same name |
| `agent-switch_2.14.3_x64-setup.exe` | same name |
| `agent-switch_2.14.3_x64_en-US.msi` | same name |
| `agent-switch_universal.app.tar.gz` | not built by a dry run: the publishing action packs `agent-switch.app`, which was built; the action is unchanged |
| `agent-switch_2.14.3_x64-portable.exe` | not built by a dry run: the upload step names it from module and version, which gives this name |
