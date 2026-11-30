# Parity audit: Agent Switch → Agent Nexus (roadmap step 4.1)

> **Audited by:** a read-only worker session, 2026-11-30, against
> `refs/remotes/old/main` (`c3ca61d`) and `apps/agent-nexus` (from `6060715`).
> **Sampled by the orchestrator:** follow card (`claude.tsx:112,274`), shared
> settings slot, follow sync and executor in `daemon.ts`, link contract number,
> reset-cycle id, command dispatch. All held. The auditor ran no tests; the
> module's suite is run in the roadmap's steps.
> **Guard:** `tests/parity.test.mjs` fails when Switch dispatches or documents a
> command or flag that Nexus lacks.
> **Open rows:** none. The one optional difference (where the follow card sits)
> is Nexus's own layout and is left as is.

## Summary

`git cherry refs/remotes/old/dev/v3 refs/remotes/old/main` lists **48** commits on old main that have no matching patch on old dev/v3. The base they share is `293538b`. Each behaviour commit was checked in three ways:
- `git apply --check -R` per file against `apps/agent-nexus`
- comparing the commit's added lines with the Nexus files
- reading the Nexus code where they differed (CLI flags, daemon wiring and GUI settings included)

| Verdict | Count |
|---|---|
| `present` | 25 |
| `port` | 0 |
| `docs-only` | 23 (3 docs, 8 roadmap, 4 code map, 8 version bumps) |
| `unsure` | 0 |

The behaviour reached dev/v3 through other patches, which is why `git cherry` still lists the commits. Nexus often goes further than Switch: more start strategies, `link executor`, takeover inside hosted windows, protection-aware asks. Two things are placed or wired differently but behave the same: the follow card and the near-limit sheet in the default v3 window (see the notes after the table).

## Table

| Commit | Subject | Verdict | Evidence in Nexus | What to port |
|---|---|---|---|---|
| ad0ce5a | feat(codex): fresher limits, a reset that shows, opt-in auto-reset | present | `src/commands/settings.ts:117` `cmdAutoReset`; `src/profiles.ts:509` `readCodexAutoReset`; `src/index.ts:187` `auto-reset`; `src/daemon.ts:736` `maybeAutoRedeem`, `:766` `applyRolloutUsage`, `:875` reads an account again once its reset has passed, `:909-911` "free again" notice; `src/usage.ts:350,361`; `src/codex-reset.ts:102,127`; `src/commands/usage.ts:152-157`; `src/commands/profiles.ts:639` Codex live counts. Tests: `tests/codex-reset.test.ts`, `codex-usage.test.ts`, `login-keepalive.test.ts`, `usage.test.ts`, `daemon.test.ts:168` (patch hunks reverse cleanly) | — |
| 8129a3c | feat(cli): start strategy, exec, takeover --prompt, auto-reset command | present | `src/index.ts:204` `dir --exclude`, `:206` `strategy`, `:207` `exec`; `src/commands/routing.ts:450` `cmdExec`, `:476` `cmdStrategy` (balance/fill/default/ask, more than Switch's balance/fill); `src/dir-resolve.ts:209-221`; `src/commands/takeover.ts:189,257,519` `--prompt`; `src/rebind-arm.ts:232`. Tests: `tests/foundations.test.ts:670-688`, `tests/cli-e2e.test.ts:586`, `tests/rebind-arm.test.ts` | — |
| 3939ce0 | feat(gui): ask at the limit, move Codex and continue, new settings | present | `gui/src/redesign/engines/limit-open.ts:32,57` (in the v3 window it is turned off and v3's own `v3/adapter/limit-auto.ts` takes over: `V3App.tsx:184`); `gui/src/settings-store.ts:979-993`; `gui/src/redesign/screens/near-limit.tsx:49,89,132,162`; `gui/src/vm/actions.ts:46,169` `moveAndContinueArgs`; `gui/src/ipc.ts:1830-1838` strategy; Settings › Protection `protection.tsx:273-277,283,304,443` (also used by the v3 window through `v3/adapter/slots.tsx:16`). Tests: `limit-open.test.ts`, `logic.test.ts` (same as Switch), `settings.test.tsx:406,416,430` | — |
| 9d1c2ff | feat(link): every account's limits as one report, `limits --json` | present | `src/link/ops.ts:21` `readLimits`; `src/link/limits.ts` (adds `snapshot`); `src/commands/link.ts:21`; `src/index.ts:283`; help `src/commands/help.ts:97`. Test: `tests/link-limits.test.ts` | — |
| 78fe605 | feat(link): switch requests — first decision wins, one executor | present | `src/link/requests.ts` is identical to Switch (`:94` `requestId`, `:217` `decide`). Test: `tests/link-requests.test.ts` (identical) | — |
| 0ad5231 | test(cli): help snapshots carry the limits line | present | `tests/fixtures/cli-snapshots/help.txt:90` (and the other 3 snapshots) | — |
| 990f11d | feat(link): candidates — same provider first, handoff across providers | present | `src/link/candidates.ts:32` (identical). Test: `tests/link-candidates.test.ts` | — |
| 3bc09d1 | feat(link): the service carries out approved switch requests, once each | present | `src/link/execute.ts:58` `planMove`, `:118` `executeApproved` (adds `MoveContext` and hosted takeover); `src/daemon.ts:74,599`; `src/link/store.ts` (identical). Test: `tests/link-execute.test.ts` | — |
| 9efae67 | feat(link): the service asks before the limit — one request per live session | present | `src/link/raise.ts:36` `raiseForAccount`, `:86` `raiseAsks` (adds `limitOn`); `src/daemon.ts:80,814`. Test: `tests/link-raise.test.ts` (identical) | — |
| eef4c80 | feat(link): `switch list\|show\|request\|decide` — one front door for both tools | present | `src/commands/link.ts:52` `cmdSwitch`; `src/link/ops.ts:90` `decideSwitch`; `src/index.ts:284`; `src/args.ts` (`to`, `by`, `how`, `all`). Test: `tests/link-cli.test.ts` (identical) | — |
| 4ef8a6d | feat(link): `mcp serve` — the local MCP server agent-config connects to, behind `link on\|off` | present | `src/commands/link.ts:107` `cmdLink`, `:167` `cmdMcpServe`; `src/index.ts:247,285`; `src/link/mcp.ts:173,219` (identical); `src/profiles.ts:450` `readLinkAutoConnect`. Tests: `tests/link-mcp.test.ts`, `tests/profiles.test.ts` | — |
| a60d8d8 | feat(doctor): show whether the agent-config link is on | present | `src/doctor.ts:121` `agentConfigLinkCheck`, called at `:452`. Test: `tests/foundations.test.ts` (patch reverses cleanly) | — |
| c814c37 | feat(link): `switch decide --executed` records a move the app already made | present | `src/args.ts:73` `executed`; `src/commands/link.ts:41,79-81`; `src/link/ops.ts:87`; `src/link/requests.ts:213-223`. Test: `tests/link-requests.test.ts` | — |
| 0a9dafd | feat(gui): the near-limit sheet answers agent-config's question; Let agent-config connect | present | `gui/src/redesign/engines/limit-open.ts:24-50` (`LinkContext`); `near-limit.tsx` uses `decideSwitchRequest` and adds hand-over to the service; `gui/src/vm/switch-requests.ts`; `protection.tsx:362` `AgentConfigLinkGroup`; `ipc.ts:1796-1801`; v3 window: `v3/adapter/actions.ts:287-315`. Tests: `settings.test.tsx:386`, `gui/src/vm/switch-requests.test.ts`, `limit-open.test.ts` | — |
| 542382a | fix(sessions): add codexSessionMeta for the v2 trust backport | present | `src/sessions.ts:1002` (body identical to Switch); used at `src/commands/takeover.ts:522`, `open-in.ts:41`, `library.ts:236`. Test: none in Switch either | — |
| 7c88a5d | feat(link): suggest a switch when accounts run at different paces | present | `src/link/pace.ts` (identical: `:79` `paceReason`, `:97`, `:107`); `src/link/summary.ts:22`; `src/chat-hint.ts` (identical); `src/commands/sessions.ts:89` `hooks chat`, `:110` `__chat-hint`; `src/index.ts:129,286` `pace`; `src/profiles.ts:476` `readPaceSuggest`; `src/daemon.ts:822-834`; help `:71,101`. Tests: `tests/link-pace.test.ts`, `tests/chat-hint.test.ts` (identical), `link-mcp.test.ts`, `profiles.test.ts` | — |
| 285f91c | feat(gui): pace suggestions in the app | present | `gui/src/vm/switch-requests.ts:12,61` `paceAttention`; `rows.tsx`, `tray/Tray.tsx`, `near-limit.tsx` (patch reverses cleanly); `protection.tsx:416` `PaceSuggestGroup`; `ipc.ts:1818-1823`; i18n `vm.ts` (reverses cleanly). Tests: `settings.test.tsx:376`, `switch-requests.test.ts`, `tray.test.tsx` | — |
| 5918a2e | fix(link): one switch request per reset cycle despite reset jitter | present | `src/link/requests.ts:85-95` `cycleOf`. Test: `tests/link-requests.test.ts` (identical) | — |
| fdc2824 | fix(link): keep link contract 1 for the additive pace fields | present | `src/commands/link.ts:96` `LINK_CONTRACT = 1`. Test: `tests/link-mcp.test.ts` (patch reverses cleanly) | — |
| 018cca2 | fix(link): settle switch requests one cycle left under several ids | present | `src/link/requests.ts:104-105` `cycleKey`, `:140` `settle`. Test: `tests/link-requests.test.ts` (patch reverses cleanly) | — |
| 0d7dd15 | feat(settings): the settings merge from v3, so a v2 profile can follow ~/.claude | present | `src/claude-settings.ts:301` `syncProfileSettings` (patch reverses cleanly; Nexus is where this code came from) | — |
| a952f4d | feat(sync): agent-switch sync, run before every start and Desktop open | present | `src/commands/sync.ts:43` (identical); `src/index.ts:218`; `src/commands/shared.ts:144` `syncClaudeProfile`, `:194`; `src/commands/routing.ts:165` (runs on every Claude start, not only guarded ones), also `launch.ts:154`, `host.ts:89,208`; `src/commands/desktop.ts:111,190`. Tests: `tests/cli-e2e.test.ts`, help snapshots `:105` | — |
| e5241c4 | feat(engine): pass source changes on to every profile every ten minutes | present | `src/daemon.ts:611` `FOLLOW_SYNC_MS`, `:615` `startFollowSync`, `:1164` started. Test: none in Switch either | — |
| 134a98b | feat(gui): Settings › Updates shows whether every account is up to date (`follow.tsx`) | present (placed elsewhere) | `FollowCard` is in `gui/src/redesign/screens/settings/claude.tsx:112`, rendered at `:274` in Settings › Claude Code, not Updates. Body and IPC (`ipc.ts:260-281`) are identical to Switch `follow.tsx`. Test: `claude.test.tsx` "updates for every account", the same 4 cases as Switch `follow.test.tsx` | — (see note 1) |
| 519d4cb | feat(gui): every toast has a copy button for its full message | present | `gui/src/ui/Toaster.tsx:33`; `gui/src/ui/CopyButton.tsx` `label` prop; `i18n/en/ui.ts:5`. Test: `gui/src/ui/a11y.test.tsx:56` | — |
| c8f7d39, ab828e5, b44c81d | docs: limits/auto-reset/strategy/exec; Working with agent-config; pace suggestions | docs-only | `guides/codex.mdx` identical; `guides/agent-config.mdx` 2 lines differ; `reference/cli.mdx` has 37 lines only in Switch; README and NON-GOALS reworded in Nexus | — |
| 6c40612, 17a42be, ce641de, 6896c3a, f27a077, 62d16da, 105c83a, 76eb888 | roadmap and dashboard commits | docs-only | `agents/roadmaps/archive/road-to-the-agent-config-link.md` and `road-to-limits-that-last-the-whole-run.md` exist in Nexus | — |
| 009fa9f, f0c026a, 1833ae8, 9377aa1 | chore(map): refresh the code map | docs-only | generated file; no behaviour | — |
| 347604a, 08c9199, 5d3a415, 3271dbc, b48d723, f8869ce, 385f795, 870ba04 | chore(release): 2.12.0 – 2.14.3 | docs-only (version bump) | version fields only | — |

**Notes**
1. **Follow card placement:** Switch shows it under Settings › Updates. Nexus shows the same card, with the same behaviour, under Settings › Claude Code. Since dev/v3 commit `fa2a6b0` that has been Nexus's own choice. Moving it is a product decision, not missing parity.
2. **Default window:** Nexus opens the v3 window (`gui/src/settings-store.ts:963-968`). The redesign screens that the Switch GUI commits changed are still there and pass tests, but they only show when the 2.11 window is picked. In the v3 window, the same behaviour runs through `v3/adapter/actions.ts` (`moveOne` `:262`, request answers `:287-315`) and `v3/adapter/limit-auto.ts`. Settings › Protection and Updates/Claude Code are shared through `v3/adapter/slots.tsx`.
3. **Deliberate differences in Nexus** (it does more):
   - `planMove` always passes `--session`, and moves Codex sessions by takeover for both `now` and `after-turn`.
   - The busy check uses `liveSessionsHere` instead of `liveSessionPids`.
   - Sync runs on every Claude start, not only guarded ones.
   - `raiseAsks` respects `limitOn`.

## Port items

None. Every behaviour commit in the list is already in `apps/agent-nexus`.

Optional, needs your decision rather than porting: if the follow card should also appear under Settings › Updates as in Switch, the source is `apps/agent-switch/gui/src/redesign/screens/settings/updates.tsx:13,97`. The Nexus component to reuse is `claude.tsx:112`; the tests are Switch `follow.test.tsx` and Nexus `claude.test.tsx`.

## Not verified

- **No tests, type-checks or builds were run.** The brief was read-only analysis. "Present" rests on reading the code, on patches that reverse cleanly, and on test files that are identical or show the same cases, not on test results.
- **v3 window:** for the near-limit sheet (moving Codex and continuing, answering agent-config's request, pace items), I only spot-checked `v3/adapter/actions.ts` and `limit-auto.ts`. I did not trace the full v3 near-limit flow or its tests.
- **i18n wording:** I did not compare the text of the new strings in `gui/src/i18n/{de,en}/settings.ts` and `sessions.ts`. I only confirmed that the components that use the keys exist.
- **Docs:** I did not review the 37 Switch-only lines in `starlight/.../reference/cli.mdx` or the reworded README and NON-GOALS for content Nexus may lack.
- **Rust/Tauri and version numbers:** `gui/src-tauri` and the version fields from the release bumps were not compared.
- **Older commits:** commits before the shared base, and commits `git cherry` treats as already matched (`-`), were trusted without reading them again. One example of drift there: Switch's `CopyButton` `nested` prop. Nexus removed it on purpose in `f002805`; this is outside the scope of 4.1.