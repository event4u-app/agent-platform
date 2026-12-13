# Agent Switch and Agent Nexus installed side by side on CI runners (2026-12-13)

Roadmap: `agents/roadmaps/road-to-nexus-beside-switch.md`, Phase 1 (1.1–1.6) and 5.1's open question (does a real
global install leave `active-cli` naming Switch's CLI).

How: `.github/workflows/side-by-side.yml`, run 49108783722 of PR #194 (head `d6f8928533`). One job packs both products
from this tree with `npm pack` on Linux (`@event4u/agent-switch` 2.14.3 with the bridge, `@event4u/agent-nexus`
2.12.0); every scenario then runs on its own fresh GitHub-hosted runner, installs the tarballs with `npm install -g`
under the runner account's own HOME, seeds fake data with the run script only (three profiles, a pool, a folder rule,
usage history, no credential) and runs the products' own commands. The logic and every named check are in
`scripts/side-by-side.mjs` and `scripts/side-by-side-checks.mjs`, pinned by `tests/side-by-side-run.test.mjs`. Node
24.22.3 on every runner. Paths of the runner are shortened (`~`, `$WORKSPACE`, `$RUNNER_TEMP`).

Note on versions: the tree's Switch carries version 2.14.3, the same number as the npm release without the bridge.
The old-switch scenario tells them apart by `dist/nexus-bridge.js`; a release with the bridge needs a new number (2.1).

## What the runners allow

| Platform | Service manager | Result |
|---|---|---|
| ubuntu-latest | systemd --user, after `sudo -n loginctl enable-linger runner` (with `XDG_RUNTIME_DIR` and the session bus set) | services register, start and step down |
| windows-latest | Task Scheduler (`schtasks`); a logon task does not start without a logon, so the run starts it with `schtasks /run` | tasks register, start and step down |
| macos-latest | launchd needs a GUI session the runner may not have; the job runs but does not gate (`continue-on-error`) | not part of this evidence: its jobs were still queued for a runner when this was written |

What a runner cannot show: the desktop apps' windows and their info bars (only the CLI state they read:
`agent-nexus beside-switch --json`, `agent-switch nexus-bridge --json`), signed-in accounts and real usage polling
(the daemons start and write `daemon-state.json`, but the seeded profiles cannot sign in), macOS, and the owner's own
machines with their history.

## Found and fixed in this run

The first run (49104884619) failed 1.3 on Linux and Windows: after `npm uninstall -g @event4u/agent-nexus`, Nexus'
daemon kept running from memory and held the daemon lock, and its systemd unit / logon task stayed registered, so
`agent-switch service install` registered Switch's service but its daemon exited at once ("another daemon is already
running"). npm runs no script of a package on a global uninstall. Fix: the registered Nexus daemon checks its own CLI
file every 10 s; gone for a minute, it removes its own registration when the manifest says that registration runs
exactly the gone file, and exits (`apps/agent-nexus/src/service.ts` `retireOrphanService`, `src/daemon.ts`
`orphanSince`/`orphanDue`). The check `1.3 Nexus removed: its daemon notices its code is gone …` below shows it on both
platforms. The same run also showed that the tracer saw npm's bin link instead of `dist/index.js` on Linux; fixed in
the run script.

## switch-first on ubuntu-latest (linux)

Service manager: systemd --user.

| Check | Result | Detail |
|---|---|---|
| switch-first: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.1 Switch alone: seeded data is listed by agent-switch list | pass | exit 0 |
| 1.1 Switch alone: its service is registered and its daemon runs | pass | unit file present, is-enabled: enabled; daemon pid 2622 |
| 1.1 Nexus installed: Switch's registration is gone and its daemon stepped down | pass | unit file absent, is-enabled: not-found; daemon stepped down |
| 1.1 Nexus installed: Nexus' service is registered and Nexus' daemon runs | pass | unit file present, is-enabled: enabled; daemon pid 2697 |
| 1.1 bridge: agent-switch list reaches Nexus | pass | exit 0, answered by agent-nexus, seeded profiles listed |
| 1.1 bridge: agent-switch dir --guard from a shell line reaches Nexus | pass | exit 0, answered by agent-nexus, printed ~/.agent-switch/claude/work/config (rule wants ~/.agent-switch/claude/work/config) |
| 1.1 bridge: a Claude hook event reaches Nexus | pass | exit 0, answered by agent-nexus, event stored in events/claude-work.jsonl |
| 1.1 info bars: Nexus sees a bridged Switch, Switch sees Nexus | pass | beside-switch {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}, nexus-bridge {"active":true,"nexus":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js","off":false}; the windows themselves are not drawn on a runner |
| 1.1 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |
| 5.1 agent-nexus doctor warns exactly when active-cli names Switch's installed CLI | pass | active-cli names agent-switch; doctor's active-cli check warn: Terminals call Agent Switch's CLI |
| 5.1 with active-cli-repair on, a command passed on by Switch points active-cli at Nexus' installed CLI | pass | command exit 0; before agent-switch, after agent-nexus |
| 1.4 Switch removed: the agent-switch command is gone | pass | agent-switch is no longer on PATH |
| 1.4 Switch removed: Nexus' daemon and registration are untouched | pass | unit file present, is-enabled: enabled; daemon before pid 2697, now pid 2697 (agent-nexus) |
| 1.4 Switch removed: agent-nexus list still lists the data | pass | exit 0 |
| 1.4 Switch removed: doctor notes the shell line that calls agent-switch, with its fix | pass | info: Shell integration loads through Agent Switch — fix: Run `agent-nexus shellenv install` to add Agent Nexus's own line. |

Observed, not judged:

- active-cli after Switch's activate --auto: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js (agent-switch)
- active-cli after Nexus was installed and its service set up (no app started): /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js (agent-switch)
- hot path on this runner: agent-switch dir --guard (passed on to Nexus) mean 196 ms / median 197 ms; agent-nexus dir --guard mean 120 ms / median 119 ms; n=10 each after 3 warm-ups; failed runs 0 / 0
- active-cli after one command passed on with active-cli-repair on: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js (agent-nexus)

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 5 ms (node)
- `npm --version` — exit 0, 57 ms (npm)
- `sudo -n loginctl enable-linger runner` — exit 0, 9 ms (let the runner account keep a systemd user instance)
- `systemctl --user is-system-running` — exit 0, 3 ms (systemd user instance)
- `npm install -g $WORKSPACE/packs/event4u-agent-switch-2.14.3.tgz` — exit 0, 2085 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  added 3 packages in 2s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch version` — exit 0, 78 ms (agent-switch version)
- `seedState(~/.agent-switch)` — exit 0, 0 ms (seed fake data)
- `agent-switch list` — exit 0, 76 ms (agent-switch list)

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  ```

- `agent-switch shellenv install` — exit 0, 185 ms (Switch writes its shell line: agent-switch shellenv install)
- `agent-switch activate --auto --json` — exit 0, 143 ms (what Switch's app runs at start: agent-switch activate --auto --json)

  ```
  {"cli":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js","service":"not-installed"}
  ```

- `agent-switch service install` — exit 0, 289 ms (agent-switch service install)

  ```
  Installed systemd user unit ~/.config/systemd/user/agent-switch.service.
  ```

- `(poll every 1 s for up to 30 s)` — exit 0, 1009 ms (wait: Switch's daemon runs)

  ```
  reached: {"pid":2622,"product":"agent-switch"}
  ```

- `systemctl --user is-enabled agent-switch.service` — exit 0, 4 ms (systemd: agent-switch.service)
- `npm install -g $WORKSPACE/packs/event4u-agent-nexus-2.12.0.tgz` — exit 0, 727 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 675ms
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 81 ms (agent-nexus version)
- `agent-nexus service install` — exit 0, 305 ms (agent-nexus service install)

  ```
  Installed systemd user unit ~/.config/systemd/user/agent-nexus.service.
  
  [stderr]
  note: Agent Switch is installed too; it passes its commands on to Agent Nexus, which does the switching.
  ```

- `(poll every 1 s for up to 60 s)` — exit 0, 14015 ms (wait: Switch's daemon steps down)

  ```
  reached: {"at":1797164691233}
  ```

- `systemctl --user is-enabled agent-switch.service` — exit 4, 5 ms (systemd: agent-switch.service)
- `(poll every 1 s for up to 90 s)` — exit 0, 1007 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":2697,"product":"agent-nexus"}
  ```

- `systemctl --user is-enabled agent-nexus.service` — exit 0, 5 ms (systemd: agent-nexus.service)
- `agent-switch list` — exit 0, 230 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `sh -c "cd \"$SBS_PROJECT\" && agent-switch dir --guard"` — exit 0, 197 ms (shell line: agent-switch dir --guard (traced))

  ```
  ~/.agent-switch/claude/work/config
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `agent-switch __hook-event  <<< {"hook_event_name":"Stop","session_id":"sbs-switch-first-1797164692679","cwd":"$RUNNER_TEMP/side-by-side/project"}` — exit 0, 221 ms (Claude hook: agent-switch __hook-event (traced))

  ```
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `agent-nexus beside-switch --json` — exit 0, 145 ms (Nexus' info bar: agent-nexus beside-switch --json)

  ```
  {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}
  ```

- `agent-switch nexus-bridge --json` — exit 0, 78 ms (Switch's info bar: agent-switch nexus-bridge --json)

  ```
  {"active":true,"nexus":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js","off":false}
  ```

- `agent-nexus doctor --json` — exit 1, 115 ms (agent-nexus doctor --json (active-cli))
- `agent-switch dir --guard  (3 warm-ups, then 10 timed runs, cwd = the seeded project)` — exit 0, 1962 ms (timing: agent-switch dir --guard)

  ```
  mean 196 ms, median 197 ms, failed runs 0, samples 197 193 190 197 197 198 196 196 197 200
  ```

- `agent-nexus dir --guard  (3 warm-ups, then 10 timed runs, cwd = the seeded project)` — exit 0, 1200 ms (timing: agent-nexus dir --guard)

  ```
  mean 120 ms, median 119 ms, failed runs 0, samples 121 119 117 118 124 116 121 120 118 127
  ```

- `agent-nexus active-cli-repair on` — exit 0, 118 ms (agent-nexus active-cli-repair on)
- `agent-switch dir --guard` — exit 0, 204 ms (a command passed on by Switch: agent-switch dir --guard)
- `agent-nexus active-cli-repair off` — exit 0, 115 ms (agent-nexus active-cli-repair off (back to the default))
- `npm uninstall -g @event4u/agent-switch` — exit 0, 170 ms (npm uninstall -g @event4u/agent-switch)

  ```
  removed 3 packages in 127ms
  ```

- `sh -c "command -v agent-switch"` — exit 127, 1 ms (command -v agent-switch)
- `systemctl --user is-enabled agent-nexus.service` — exit 0, 4 ms (systemd: agent-nexus.service)
- `agent-nexus list` — exit 0, 151 ms (agent-nexus list)
- `agent-nexus doctor --json` — exit 1, 118 ms (agent-nexus doctor --json)

  ```
  {
    "schema": 1,
    "readiness": "blocked",
    "platform": "linux",
    "checks": [
      {
        "id": "cli-on-path",
        "status": "ok",
        "title": "agent-nexus is on PATH",
        "detail": "/opt/hostedtoolcache/node/24.22.3/x64/bin/agent-nexus"
      },
      {
        "id": "shell-integration",
        "status": "info",
        "title": "Shell integration loads through Agent Switch",
        "detail": "~/.bashrc runs `agent-switch shellenv`, which reaches Agent Nexus only while Agent Switch is installed beside it.",
        "fix": "Run `agent-nexus shellenv install` to add Agent Nexus's own line."
      },
      {
        "id": "active-cli",
        "status": "ok",
        "title": "Terminals call Agent Nexus directly",
        "detail": "/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js"
      },
      {
  … (cut; the run's artifact has all of it)
  ```


</details>

## switch-first on windows-latest (win32)

Service manager: Task Scheduler.

| Check | Result | Detail |
|---|---|---|
| switch-first: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.1 Switch alone: seeded data is listed by agent-switch list | pass | exit 0 |
| 1.1 Switch alone: its service is registered and its daemon runs | pass | logon task com.event4u.agent-switch present; daemon pid 9172 |
| 1.1 Nexus installed: Switch's registration is gone and its daemon stepped down | pass | no logon task com.event4u.agent-switch; daemon stepped down |
| 1.1 Nexus installed: Nexus' service is registered and Nexus' daemon runs | pass | logon task com.event4u.agent-nexus present; daemon pid 6532 |
| 1.6 Windows: Nexus' logon task, started while Switch's daemon ran, runs within a minute of Switch stepping down | pass | Switch's daemon ran when Nexus' task started; Nexus' daemon ran 1 s after the step-down (seen) |
| 1.1 bridge: agent-switch list reaches Nexus | pass | exit 0, answered by agent-nexus, seeded profiles listed |
| 1.1 bridge: agent-switch dir --guard from a shell line reaches Nexus | pass | exit 0, answered by agent-nexus, printed ~\.agent-switch\claude\work\config (rule wants ~/.agent-switch/claude/work/config) |
| 1.1 bridge: a Claude hook event reaches Nexus | pass | exit 0, answered by agent-nexus, event stored in events/claude-work.jsonl |
| 1.1 info bars: Nexus sees a bridged Switch, Switch sees Nexus | pass | beside-switch {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}, nexus-bridge {"active":true,"nexus":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js","off":false}; the windows themselves are not drawn on a runner |
| 1.1 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |
| 5.1 agent-nexus doctor warns exactly when active-cli names Switch's installed CLI | pass | active-cli names agent-switch; doctor's active-cli check warn: Terminals call Agent Switch's CLI |
| 5.1 with active-cli-repair on, a command passed on by Switch points active-cli at Nexus' installed CLI | pass | command exit 0; before agent-switch, after agent-nexus |
| 1.4 Switch removed: the agent-switch command is gone | pass | agent-switch is no longer on PATH |
| 1.4 Switch removed: Nexus' daemon and registration are untouched | pass | logon task com.event4u.agent-nexus present; daemon before pid 6532, now pid 6532 (agent-nexus) |
| 1.4 Switch removed: agent-nexus list still lists the data | pass | exit 0 |
| 1.4 Switch removed: doctor notes the shell line that calls agent-switch, with its fix | pass | info: Shell integration loads through Agent Switch — fix: Run `agent-nexus shellenv install` to add Agent Nexus's own line. |

Observed, not judged:

- active-cli after Switch's activate --auto: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js (agent-switch)
- active-cli after Nexus was installed and its service set up (no app started): C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js (agent-switch)
- hot path on this runner: agent-switch dir --guard (passed on to Nexus) mean 436 ms / median 434 ms; agent-nexus dir --guard mean 263 ms / median 264 ms; n=10 each after 3 warm-ups; failed runs 0 / 0
- active-cli after one command passed on with active-cli-repair on: C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js (agent-nexus)

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 36 ms (node)
- `npm --version` — exit 0, 243 ms (npm)
- `schtasks /query /fo CSV /nh` — exit 0, 940 ms (Task Scheduler)
- `npm install -g $WORKSPACE\packs\event4u-agent-switch-2.14.3.tgz` — exit 0, 12782 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  added 3 packages in 11s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch version` — exit 0, 211 ms (agent-switch version)
- `seedState(~\.agent-switch)` — exit 0, 0 ms (seed fake data)
- `agent-switch list` — exit 0, 289 ms (agent-switch list)

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  ```

- `agent-switch shellenv install` — exit 0, 1033 ms (Switch writes its shell line: agent-switch shellenv install)
- `agent-switch activate --auto --json` — exit 0, 675 ms (what Switch's app runs at start: agent-switch activate --auto --json)

  ```
  {"cli":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-switch\\dist\\index.js","service":"not-installed"}
  ```

- `agent-switch service install` — exit 0, 728 ms (agent-switch service install)

  ```
  Installed Task Scheduler logon task com.event4u.agent-switch.
  ```

- `schtasks /run /tn com.event4u.agent-switch` — exit 0, 30 ms (start the logon task com.event4u.agent-switch)
- `(poll every 1 s for up to 30 s)` — exit 0, 3749 ms (wait: Switch's daemon runs)

  ```
  reached: {"pid":9172,"product":"agent-switch"}
  ```

- `schtasks /query /tn com.event4u.agent-switch /v /fo LIST` — exit 0, 39 ms (task: com.event4u.agent-switch)
- `npm install -g $WORKSPACE\packs\event4u-agent-nexus-2.12.0.tgz` — exit 0, 58746 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 59s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 161 ms (agent-nexus version)
- `agent-nexus service install` — exit 0, 700 ms (agent-nexus service install)

  ```
  Installed Task Scheduler logon task com.event4u.agent-nexus.
  
  [stderr]
  note: Agent Switch is installed too; it passes its commands on to Agent Nexus, which does the switching.
  ```

- `schtasks /run /tn com.event4u.agent-nexus` — exit 0, 25 ms (start the logon task com.event4u.agent-nexus)
- `(poll every 1 s for up to 60 s)` — exit 0, 12088 ms (wait: Switch's daemon steps down)

  ```
  reached: {"at":1797164782707}
  ```

- `schtasks /query /tn com.event4u.agent-switch /v /fo LIST` — exit 1, 25 ms (task: com.event4u.agent-switch)
- `(poll every 1 s for up to 90 s)` — exit 0, 1388 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":6532,"product":"agent-nexus"}
  ```

- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 0, 36 ms (task: com.event4u.agent-nexus)
- `agent-switch list` — exit 0, 455 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `pwsh -NoProfile -Command "Set-Location -LiteralPath $env:SBS_PROJECT; agent-switch dir --guard"` — exit 0, 819 ms (shell line: agent-switch dir --guard (traced))

  ```
  ~\.agent-switch\claude\work\config
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `agent-switch __hook-event  <<< {"hook_event_name":"Stop","session_id":"sbs-switch-first-1797164785432","cwd":"D:\\a\\_temp\\side-by-side\\project"}` — exit 0, 429 ms (Claude hook: agent-switch __hook-event (traced))

  ```
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `agent-nexus beside-switch --json` — exit 0, 590 ms (Nexus' info bar: agent-nexus beside-switch --json)

  ```
  {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}
  ```

- `agent-switch nexus-bridge --json` — exit 0, 164 ms (Switch's info bar: agent-switch nexus-bridge --json)

  ```
  {"active":true,"nexus":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js","off":false}
  ```

- `agent-nexus doctor --json` — exit 1, 270 ms (agent-nexus doctor --json (active-cli))
- `agent-switch dir --guard  (3 warm-ups, then 10 timed runs, cwd = the seeded project)` — exit 0, 4364 ms (timing: agent-switch dir --guard)

  ```
  mean 436 ms, median 434 ms, failed runs 0, samples 437 428 425 434 434 430 421 448 458 449
  ```

- `agent-nexus dir --guard  (3 warm-ups, then 10 timed runs, cwd = the seeded project)` — exit 0, 2630 ms (timing: agent-nexus dir --guard)

  ```
  mean 263 ms, median 264 ms, failed runs 0, samples 276 276 277 272 271 250 253 249 251 256
  ```

- `agent-nexus active-cli-repair on` — exit 0, 240 ms (agent-nexus active-cli-repair on)
- `agent-switch dir --guard` — exit 0, 399 ms (a command passed on by Switch: agent-switch dir --guard)
- `agent-nexus active-cli-repair off` — exit 0, 238 ms (agent-nexus active-cli-repair off (back to the default))
- `npm uninstall -g @event4u/agent-switch` — exit 0, 610 ms (npm uninstall -g @event4u/agent-switch)

  ```
  removed 3 packages in 393ms
  ```

- `where agent-switch` — exit 1, 235 ms (where agent-switch)
- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 0, 37 ms (task: com.event4u.agent-nexus)
- `agent-nexus list` — exit 0, 305 ms (agent-nexus list)
- `agent-nexus doctor --json` — exit 1, 261 ms (agent-nexus doctor --json)

  ```
  {
    "schema": 1,
    "readiness": "blocked",
    "platform": "win32",
    "checks": [
      {
        "id": "cli-on-path",
        "status": "ok",
        "title": "agent-nexus is on PATH",
        "detail": "C:\\npm\\prefix\\agent-nexus.cmd"
      },
      {
        "id": "shell-integration",
        "status": "info",
        "title": "Shell integration loads through Agent Switch",
        "detail": "C:\\Users\\runneradmin\\Documents\\PowerShell\\Microsoft.PowerShell_profile.ps1 runs `agent-switch shellenv`, which reaches Agent Nexus only while Agent Switch is installed beside it.",
        "fix": "Run `agent-nexus shellenv install` to add Agent Nexus's own line."
      },
      {
        "id": "active-cli",
        "status": "ok",
        "title": "Terminals call Agent Nexus directly",
        "detail": "C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js"
      },
      {
  … (cut; the run's artifact has all of it)
  ```


</details>

## nexus-first on ubuntu-latest (linux)

Service manager: systemd --user.

| Check | Result | Detail |
|---|---|---|
| nexus-first: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.2 Nexus alone: seeded data is listed by agent-nexus list | pass | exit 0 |
| 1.2 Nexus alone: its service is registered and its daemon runs | pass | unit file present, is-enabled: enabled; daemon pid 2407 |
| 1.2 Switch installed: Switch never registers a service, also on `agent-switch service install` | pass | unit file absent, is-enabled: not-found |
| 1.2 Switch installed: Nexus' daemon keeps running | pass | daemon before pid 2407, now pid 2407 (agent-nexus) |
| 1.2 bridge: agent-switch list reaches Nexus | pass | exit 0, answered by agent-nexus, seeded profiles listed |
| 1.2 bridge: agent-switch dir --guard from a shell line reaches Nexus | pass | exit 0, answered by agent-nexus, printed ~/.agent-switch/claude/work/config (rule wants ~/.agent-switch/claude/work/config) |
| 1.2 bridge: a Claude hook event reaches Nexus | pass | exit 0, answered by agent-nexus, event stored in events/claude-work.jsonl |
| 1.2 info bars: Nexus sees a bridged Switch, Switch sees Nexus | pass | beside-switch {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}, nexus-bridge {"active":true,"nexus":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js","off":false}; the windows themselves are not drawn on a runner |
| 1.2 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |
| 1.3 Nexus removed: its daemon notices its code is gone, removes its registration and exits | pass | unit file absent, is-enabled: not-found; daemon gone (now none) |
| 1.3 Nexus removed: agent-switch runs alone again | pass | nexus-bridge {"active":false,"nexus":null,"off":false}; list exit 0, answered by agent-switch |
| 1.3 Nexus removed: agent-switch service install brings Switch's service back and its daemon polls | pass | unit file present, is-enabled: enabled; daemon pid 2685, last poll 2026-12-13T12:26:51.450Z; real usage needs signed-in accounts, which the run never has |
| 1.3 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |

Observed, not judged:

- right after npm uninstall of Nexus: its registration is unit file present, is-enabled: enabled; the daemon holding the pid file is pid 2407 (agent-nexus)

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 5 ms (node)
- `npm --version` — exit 0, 54 ms (npm)
- `sudo -n loginctl enable-linger runner` — exit 0, 10 ms (let the runner account keep a systemd user instance)
- `systemctl --user is-system-running` — exit 0, 4 ms (systemd user instance)
- `npm install -g $WORKSPACE/packs/event4u-agent-nexus-2.12.0.tgz` — exit 0, 1409 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 1s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 84 ms (agent-nexus version)
- `seedState(~/.agent-switch)` — exit 0, 0 ms (seed fake data)
- `agent-nexus list` — exit 0, 142 ms (agent-nexus list)
- `agent-nexus service install` — exit 0, 369 ms (agent-nexus service install)

  ```
  Installed systemd user unit ~/.config/systemd/user/agent-nexus.service.
  ```

- `(poll every 1 s for up to 60 s)` — exit 0, 1010 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":2407,"product":"agent-nexus"}
  ```

- `systemctl --user is-enabled agent-nexus.service` — exit 0, 6 ms (systemd: agent-nexus.service)
- `npm install -g $WORKSPACE/packs/event4u-agent-switch-2.14.3.tgz` — exit 0, 569 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  added 3 packages in 513ms
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch version` — exit 0, 78 ms (agent-switch version)
- `agent-switch service install` — exit 0, 425 ms (agent-switch service install (passed on to Nexus))
- `systemctl --user is-enabled agent-switch.service` — exit 4, 5 ms (systemd: agent-switch.service)
- `agent-switch list` — exit 0, 213 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `sh -c "cd \"$SBS_PROJECT\" && agent-switch dir --guard"` — exit 0, 188 ms (shell line: agent-switch dir --guard (traced))

  ```
  ~/.agent-switch/claude/work/config
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `agent-switch __hook-event  <<< {"hook_event_name":"Stop","session_id":"sbs-nexus-first-1797164742198","cwd":"$RUNNER_TEMP/side-by-side/project"}` — exit 0, 209 ms (Claude hook: agent-switch __hook-event (traced))

  ```
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `agent-nexus beside-switch --json` — exit 0, 139 ms (Nexus' info bar: agent-nexus beside-switch --json)

  ```
  {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}
  ```

- `agent-switch nexus-bridge --json` — exit 0, 75 ms (Switch's info bar: agent-switch nexus-bridge --json)

  ```
  {"active":true,"nexus":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js","off":false}
  ```

- `npm uninstall -g @event4u/agent-nexus` — exit 0, 180 ms (npm uninstall -g @event4u/agent-nexus)

  ```
  removed 3 packages in 131ms
  ```

- `systemctl --user is-enabled agent-nexus.service` — exit 0, 4 ms (systemd: agent-nexus.service)
- `(poll every 1 s for up to 150 s)` — exit 0, 68073 ms (wait: Nexus' daemon retires)

  ```
  reached: {"daemon":"none"}
  ```

- `systemctl --user is-enabled agent-nexus.service` — exit 4, 5 ms (systemd: agent-nexus.service)
- `agent-switch nexus-bridge --json` — exit 0, 75 ms (agent-switch nexus-bridge --json)
- `agent-switch list` — exit 0, 80 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js
  ```

- `agent-switch service install` — exit 0, 316 ms (agent-switch service install)

  ```
  Installed systemd user unit ~/.config/systemd/user/agent-switch.service.
  ```

- `(poll every 1 s for up to 150 s)` — exit 0, 1009 ms (wait: Switch's daemon runs and polls)

  ```
  reached: {"pid":2685,"product":"agent-switch","polled":"2026-12-13T12:26:51.450Z"}
  ```

- `systemctl --user is-enabled agent-switch.service` — exit 0, 5 ms (systemd: agent-switch.service)

</details>

## nexus-first on windows-latest (win32)

Service manager: Task Scheduler.

| Check | Result | Detail |
|---|---|---|
| nexus-first: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.2 Nexus alone: seeded data is listed by agent-nexus list | pass | exit 0 |
| 1.2 Nexus alone: its service is registered and its daemon runs | pass | logon task com.event4u.agent-nexus present; daemon pid 9084 |
| 1.2 Switch installed: Switch never registers a service, also on `agent-switch service install` | pass | no logon task com.event4u.agent-switch |
| 1.2 Switch installed: Nexus' daemon keeps running | pass | daemon before pid 9084, now pid 9084 (agent-nexus) |
| 1.2 bridge: agent-switch list reaches Nexus | pass | exit 0, answered by agent-nexus, seeded profiles listed |
| 1.2 bridge: agent-switch dir --guard from a shell line reaches Nexus | pass | exit 0, answered by agent-nexus, printed ~\.agent-switch\claude\work\config (rule wants ~/.agent-switch/claude/work/config) |
| 1.2 bridge: a Claude hook event reaches Nexus | pass | exit 0, answered by agent-nexus, event stored in events/claude-work.jsonl |
| 1.2 info bars: Nexus sees a bridged Switch, Switch sees Nexus | pass | beside-switch {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}, nexus-bridge {"active":true,"nexus":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js","off":false}; the windows themselves are not drawn on a runner |
| 1.2 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |
| 1.3 Nexus removed: its daemon notices its code is gone, removes its registration and exits | pass | no logon task com.event4u.agent-nexus; daemon gone (now none) |
| 1.3 Nexus removed: agent-switch runs alone again | pass | nexus-bridge {"active":false,"nexus":null,"off":false}; list exit 0, answered by agent-switch |
| 1.3 Nexus removed: agent-switch service install brings Switch's service back and its daemon polls | pass | logon task com.event4u.agent-switch present; daemon pid 3924, last poll 2026-12-13T12:24:35.448Z; real usage needs signed-in accounts, which the run never has |
| 1.3 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |

Observed, not judged:

- right after npm uninstall of Nexus: its registration is logon task com.event4u.agent-nexus present; the daemon holding the pid file is pid 9084 (agent-nexus)

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 36 ms (node)
- `npm --version` — exit 0, 233 ms (npm)
- `schtasks /query /fo CSV /nh` — exit 0, 793 ms (Task Scheduler)
- `npm install -g $WORKSPACE\packs\event4u-agent-nexus-2.12.0.tgz` — exit 0, 15751 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 15s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 179 ms (agent-nexus version)
- `seedState(~\.agent-switch)` — exit 0, 0 ms (seed fake data)
- `agent-nexus list` — exit 0, 313 ms (agent-nexus list)
- `agent-nexus service install` — exit 0, 728 ms (agent-nexus service install)

  ```
  Installed Task Scheduler logon task com.event4u.agent-nexus.
  ```

- `schtasks /run /tn com.event4u.agent-nexus` — exit 0, 28 ms (start the logon task com.event4u.agent-nexus)
- `(poll every 1 s for up to 60 s)` — exit 0, 3715 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":9084,"product":"agent-nexus"}
  ```

- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 0, 36 ms (task: com.event4u.agent-nexus)
- `npm install -g $WORKSPACE\packs\event4u-agent-switch-2.14.3.tgz` — exit 0, 5667 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  added 3 packages in 5s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch version` — exit 0, 166 ms (agent-switch version)
- `agent-switch service install` — exit 0, 843 ms (agent-switch service install (passed on to Nexus))
- `schtasks /query /tn com.event4u.agent-switch /v /fo LIST` — exit 1, 26 ms (task: com.event4u.agent-switch)
- `agent-switch list` — exit 0, 433 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `pwsh -NoProfile -Command "Set-Location -LiteralPath $env:SBS_PROJECT; agent-switch dir --guard"` — exit 0, 763 ms (shell line: agent-switch dir --guard (traced))

  ```
  ~\.agent-switch\claude\work\config
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `agent-switch __hook-event  <<< {"hook_event_name":"Stop","session_id":"sbs-nexus-first-1797164604745","cwd":"D:\\a\\_temp\\side-by-side\\project"}` — exit 0, 415 ms (Claude hook: agent-switch __hook-event (traced))

  ```
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `agent-nexus beside-switch --json` — exit 0, 601 ms (Nexus' info bar: agent-nexus beside-switch --json)

  ```
  {"installed":true,"bridged":true,"remove":"npm uninstall -g @event4u/agent-switch"}
  ```

- `agent-switch nexus-bridge --json` — exit 0, 160 ms (Switch's info bar: agent-switch nexus-bridge --json)

  ```
  {"active":true,"nexus":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js","off":false}
  ```

- `npm uninstall -g @event4u/agent-nexus` — exit 0, 595 ms (npm uninstall -g @event4u/agent-nexus)

  ```
  removed 3 packages in 389ms
  ```

- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 0, 35 ms (task: com.event4u.agent-nexus)
- `(poll every 1 s for up to 150 s)` — exit 0, 67238 ms (wait: Nexus' daemon retires)

  ```
  reached: {"daemon":"none"}
  ```

- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 1, 26 ms (task: com.event4u.agent-nexus)
- `agent-switch nexus-bridge --json` — exit 0, 161 ms (agent-switch nexus-bridge --json)
- `agent-switch list` — exit 0, 169 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js
  ```

- `agent-switch service install` — exit 0, 621 ms (agent-switch service install)

  ```
  Installed Task Scheduler logon task com.event4u.agent-switch.
  ```

- `schtasks /run /tn com.event4u.agent-switch` — exit 0, 24 ms (start the logon task com.event4u.agent-switch)
- `(poll every 1 s for up to 150 s)` — exit 0, 1360 ms (wait: Switch's daemon runs and polls)

  ```
  reached: {"pid":3924,"product":"agent-switch","polled":"2026-12-13T12:24:35.448Z"}
  ```

- `schtasks /query /tn com.event4u.agent-switch /v /fo LIST` — exit 0, 36 ms (task: com.event4u.agent-switch)

</details>

## old-switch on ubuntu-latest (linux)

Service manager: systemd --user.

| Check | Result | Detail |
|---|---|---|
| old-switch: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.5 Switch 2.14.3 from npm installs beside Nexus and carries no bridge | pass | install exit 0; version 2.14.3; dist/nexus-bridge.js absent |
| 1.5 agent-nexus service install refuses beside 2.14.3 with the update line | pass | exit 1 |
| 1.5 agent-nexus activate refuses beside 2.14.3 with the update line | pass | exit 1 |
| 1.5 after the update to a Switch with the bridge, agent-switch list reaches Nexus | pass | nexus-bridge {"active":true,"nexus":"/opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js","off":false}; list exit 0, answered by agent-nexus |
| 1.5 after the update, agent-nexus service install succeeds and Nexus' daemon runs | pass | exit 0; unit file present, is-enabled: enabled; daemon pid 2497 |
| 1.5 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 6 ms (node)
- `npm --version` — exit 0, 61 ms (npm)
- `sudo -n loginctl enable-linger runner` — exit 0, 12 ms (let the runner account keep a systemd user instance)
- `systemctl --user is-system-running` — exit 0, 5 ms (systemd user instance)
- `npm install -g $WORKSPACE/packs/event4u-agent-nexus-2.12.0.tgz` — exit 0, 1523 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 1s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 85 ms (agent-nexus version)
- `seedState(~/.agent-switch)` — exit 0, 0 ms (seed fake data)
- `npm install -g @event4u/agent-switch@2.14.3` — exit 0, 904 ms (npm install -g agent-switch@2.14.3)

  ```
  added 3 packages in 849ms
  ```

- `agent-switch version` — exit 0, 75 ms (agent-switch version)
- `npm root -g` — exit 0, 74 ms (npm root -g)
- `agent-nexus service install` — exit 1, 197 ms (agent-nexus service install)

  ```
  [stderr]
  error: Agent Switch is installed for this user in a version that does not pass its commands on to Agent Nexus, so both would run a background service on the same state folder. Found:
    - npm package @event4u/agent-switch: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch
      remove: npm uninstall -g @event4u/agent-switch
  Update Agent Switch (npm install -g @event4u/agent-switch@latest), which then hands switching over to Agent Nexus; or replace it, keeping every account, usage history and routing: `npx @event4u/agent-nexus replace`; or remove what is listed above. Then run this again. Do not run `agent-switch uninstall`: it deletes the state folder, and with it every account of both products. Nothing was changed.
  ```

- `agent-nexus activate` — exit 1, 215 ms (agent-nexus activate)

  ```
  [stderr]
  error: Agent Switch is installed for this user in a version that does not pass its commands on to Agent Nexus, so both would run a background service on the same state folder. Found:
    - npm package @event4u/agent-switch: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch
      remove: npm uninstall -g @event4u/agent-switch
  Update Agent Switch (npm install -g @event4u/agent-switch@latest), which then hands switching over to Agent Nexus; or replace it, keeping every account, usage history and routing: `npx @event4u/agent-nexus replace`; or remove what is listed above. Then run this again. Do not run `agent-switch uninstall`: it deletes the state folder, and with it every account of both products. Nothing was changed.
  ```

- `npm install -g $WORKSPACE/packs/event4u-agent-switch-2.14.3.tgz` — exit 0, 627 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  changed 3 packages in 553ms
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch nexus-bridge --json` — exit 0, 106 ms (agent-switch nexus-bridge --json)
- `agent-switch list` — exit 0, 233 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-switch/dist/index.js -> /opt/hostedtoolcache/node/24.22.3/x64/lib/node_modules/@event4u/agent-nexus/dist/index.js
  ```

- `agent-nexus service install` — exit 0, 357 ms (agent-nexus service install)

  ```
  Installed systemd user unit ~/.config/systemd/user/agent-nexus.service.
  
  [stderr]
  note: Agent Switch is installed too; it passes its commands on to Agent Nexus, which does the switching.
  ```

- `(poll every 1 s for up to 60 s)` — exit 0, 1011 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":2497,"product":"agent-nexus"}
  ```

- `systemctl --user is-enabled agent-nexus.service` — exit 0, 6 ms (systemd: agent-nexus.service)

</details>

## old-switch on windows-latest (win32)

Service manager: Task Scheduler.

| Check | Result | Detail |
|---|---|---|
| old-switch: runner HOME holds no agent data | pass | no agent data, no product service in the runner's HOME |
| 1.5 Switch 2.14.3 from npm installs beside Nexus and carries no bridge | pass | install exit 0; version 2.14.3; dist/nexus-bridge.js absent |
| 1.5 agent-nexus service install refuses beside 2.14.3 with the update line | pass | exit 1 |
| 1.5 agent-nexus activate refuses beside 2.14.3 with the update line | pass | exit 1 |
| 1.5 after the update to a Switch with the bridge, agent-switch list reaches Nexus | pass | nexus-bridge {"active":true,"nexus":"C:\\npm\\prefix\\node_modules\\@event4u\\agent-nexus\\dist\\index.js","off":false}; list exit 0, answered by agent-nexus |
| 1.5 after the update, agent-nexus service install succeeds and Nexus' daemon runs | pass | exit 0; logon task com.event4u.agent-nexus present; daemon pid 5792 |
| 1.5 data unchanged | pass | profiles, pool, folder rule and usage history as seeded |

<details><summary>Every command, with the output of those the steps name</summary>

- `node --version` — exit 0, 37 ms (node)
- `npm --version` — exit 0, 237 ms (npm)
- `schtasks /query /fo CSV /nh` — exit 0, 809 ms (Task Scheduler)
- `npm install -g $WORKSPACE\packs\event4u-agent-nexus-2.12.0.tgz` — exit 0, 17334 ms (npm install -g event4u-agent-nexus-2.12.0.tgz)

  ```
  added 3 packages in 16s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-nexus@2.12.0 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-nexus` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-nexus --location=user` to allow them for all global installs.
  ```

- `agent-nexus version` — exit 0, 189 ms (agent-nexus version)
- `seedState(~\.agent-switch)` — exit 0, 0 ms (seed fake data)
- `npm install -g @event4u/agent-switch@2.14.3` — exit 0, 5357 ms (npm install -g agent-switch@2.14.3)

  ```
  added 3 packages in 5s
  ```

- `agent-switch version` — exit 0, 178 ms (agent-switch version)
- `npm root -g` — exit 0, 270 ms (npm root -g)
- `agent-nexus service install` — exit 1, 763 ms (agent-nexus service install)

  ```
  [stderr]
  error: Agent Switch is installed for this user in a version that does not pass its commands on to Agent Nexus, so both would run a background service on the same state folder. Found:
    - npm package @event4u/agent-switch: C:\npm\prefix\node_modules\@event4u\agent-switch
      remove: npm uninstall -g @event4u/agent-switch
  Update Agent Switch (npm install -g @event4u/agent-switch@latest), which then hands switching over to Agent Nexus; or replace it, keeping every account, usage history and routing: `npx @event4u/agent-nexus replace`; or remove what is listed above. Then run this again. Do not run `agent-switch uninstall`: it deletes the state folder, and with it every account of both products. Nothing was changed.
  ```

- `agent-nexus activate` — exit 1, 786 ms (agent-nexus activate)

  ```
  [stderr]
  error: Agent Switch is installed for this user in a version that does not pass its commands on to Agent Nexus, so both would run a background service on the same state folder. Found:
    - npm package @event4u/agent-switch: C:\npm\prefix\node_modules\@event4u\agent-switch
      remove: npm uninstall -g @event4u/agent-switch
  Update Agent Switch (npm install -g @event4u/agent-switch@latest), which then hands switching over to Agent Nexus; or replace it, keeping every account, usage history and routing: `npx @event4u/agent-nexus replace`; or remove what is listed above. Then run this again. Do not run `agent-switch uninstall`: it deletes the state folder, and with it every account of both products. Nothing was changed.
  ```

- `npm install -g $WORKSPACE\packs\event4u-agent-switch-2.14.3.tgz` — exit 0, 7535 ms (npm install -g event4u-agent-switch-2.14.3.tgz)

  ```
  changed 3 packages in 7s
  
  [stderr]
  npm warn install-scripts 1 package has install scripts not yet covered by allowScripts:
  npm warn install-scripts   @event4u/agent-switch@2.14.3 (prepare: npm run build)
  npm warn install-scripts
  npm warn install-scripts Run `npm install -g --allow-scripts=@event4u/agent-switch` to allow these scripts once, or `npm config set allow-scripts=@event4u/agent-switch --location=user` to allow them for all global installs.
  ```

- `agent-switch nexus-bridge --json` — exit 0, 166 ms (agent-switch nexus-bridge --json)
- `agent-switch list` — exit 0, 456 ms (agent-switch list (traced))

  ```
  claude:
      home             not logged in
      work             not logged in
  codex:
      side             not logged in
  
  [trace] node scripts started: C:\npm\prefix\node_modules\@event4u\agent-switch\dist\index.js -> C:\npm\prefix\node_modules\@event4u\agent-nexus\dist\index.js
  ```

- `agent-nexus service install` — exit 0, 694 ms (agent-nexus service install)

  ```
  Installed Task Scheduler logon task com.event4u.agent-nexus.
  
  [stderr]
  note: Agent Switch is installed too; it passes its commands on to Agent Nexus, which does the switching.
  ```

- `schtasks /run /tn com.event4u.agent-nexus` — exit 0, 25 ms (start the logon task com.event4u.agent-nexus)
- `(poll every 1 s for up to 60 s)` — exit 0, 3785 ms (wait: Nexus' daemon runs)

  ```
  reached: {"pid":5792,"product":"agent-nexus"}
  ```

- `schtasks /query /tn com.event4u.agent-nexus /v /fo LIST` — exit 0, 37 ms (task: com.event4u.agent-nexus)

</details>

