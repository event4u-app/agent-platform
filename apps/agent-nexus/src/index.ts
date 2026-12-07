#!/usr/bin/env node
/**
 * agent-nexus — multi-account profile switcher for Claude Code, Codex, and
 * Antigravity (macOS, Linux, Windows).
 *
 * Architecture: config-dir isolation. Each profile is its own config dir with
 * its own live login, selected by the provider's env var (CLAUDE_CONFIG_DIR /
 * CODEX_HOME / HOME). Switching only changes which dir new
 * invocations point at — nothing is snapshotted, so nothing goes stale.
 *
 * On-disk layout: ~/.agent-switch/<provider>/<name>/config. v1 Claude profiles
 * (~/.agent-switch/<name>) are migrated on first run (see migrateLegacyLayout).
 */

import { die, migrateLegacyLayout, ROOT } from "./profiles.js";
import { fenceRefusal } from "./ownership.js";
import { cmdBesideSwitch, findProduct, uninstallRefusal } from "./other-product.js";
import { GUARD_REFUSED_EXIT } from "./single-load.js";
import { parseArgs, parseExec, parseRun } from "./args.js";
import { runDoctor } from "./doctor.js";
import { TOOL_IDS } from "./tooling.js";
import { currentVersion } from "./updates.js";
import { printCswapList } from "./cswap-list.js";
import { cmdService } from "./service.js";
import { cmdReplace } from "./replace.js";
import { cmdAppSettings, cmdApps, cmdDesktop, cmdLauncher, cmdOpen, cmdSignInBrowser, cmdWeb } from "./commands/desktop.js";
import { cmdBrowser } from "./commands/browser.js";
import { usage } from "./commands/help.js";
import { cmdClaudeSettings } from "./commands/claude-settings.js";
import { cmdSync } from "./commands/sync.js";
import {
  cmdActivate,
  cmdAdd,
  cmdBrowsers,
  cmdColor,
  cmdCurrent,
  cmdDeactivate,
  cmdDisable,
  cmdImport,
  cmdLabel,
  cmdList,
  cmdLogin,
  cmdMarkShared,
  cmdAgentConfigRoot,
  cmdRemove,
  cmdLogout,
  cmdRename,
  cmdRun,
  cmdUse,
  cmdWhoami,
} from "./commands/profiles.js";
import { cmdRebind } from "./commands/rebind.js";
import { cmdAccounts } from "./commands/accounts.js";
import { cmdStore } from "./commands/store.js";
import { cmdStatusline, cmdStatuslineCli } from "./commands/statusline.js";
import { cmdFocus, cmdOpenDefault, cmdOpenTerminal, cmdOpenSession, cmdOpenTargets } from "./commands/open-in.js";
import { findApp } from "./apps.js";
import { cmdCleanup, cmdLibrary, cmdResume } from "./commands/library.js";
const LIBRARY_ACTIONS = new Set(["library", "pin", "unpin", "name", "tag", "untag", "archive", "unarchive", "search", "keep", "vault"]);
/** The library actions whose next word is a session (src/commands/session-ref.ts resolves it). */
const SESSION_LIBRARY_ACTIONS = new Set(["pin", "unpin", "name", "tag", "untag", "archive", "unarchive", "vault"]);
import { visibilityFile, writeVisibility } from "./app-visibility.js";
import { cmdPr } from "./commands/pr.js";
import { cmdWorktrees } from "./commands/worktrees.js";
import { cmdWorktreeDefault } from "./commands/worktree-default.js";
import { cmdPrCreate } from "./commands/pr-create.js";
import { cmdShip } from "./commands/ship.js";
import { cmdChanges } from "./commands/changes.js";
import { cmdBridge, cmdFiles, cmdTimeline } from "./commands/bridge.js";
import { cmdLaunches } from "./commands/launches.js";
import { cmdArena, cmdWorkflows } from "./commands/workflows.js";
import { cmdDeliberation } from "./commands/deliberation.js";
import { cmdAgents } from "./commands/agents.js";
import { cmdNeedsAnswer, cmdRemote } from "./commands/remote.js";
import { cmdDiff } from "./commands/diff.js";
import { cmdView } from "./commands/view.js";
import { cmdMcp } from "./commands/mcp.js";
import { cmdEngine } from "./commands/engine.js";
import { cmdNeeds } from "./commands/needs.js";
import { cmdHost } from "./commands/host.js";
import { cmdDir, cmdExec, cmdStrategy, cmdGuard, cmdMap, cmdMappings, cmdPicks, cmdPool, cmdUnmap } from "./commands/routing.js";
import {
  cmdAlerts,
  cmdCompact,
  cmdHookEvent,
  cmdChatHint,
  cmdBrakeHook,
  cmdHooks,
  cmdSessions,
  cmdSessionsPreview,
  cmdSessionsRestore,
  cmdSessionsRm,
} from "./commands/sessions.js";
import {
  cmdActivity,
  cmdGuiSettings,
  cmdKeepSignedIn,
  cmdTerminalSync,
  cmdAutoReset,
  cmdPromptSuggestions,
  cmdNotifications,
  cmdNotify,
  cmdNotifyMute,
  cmdOsNotify,
  cmdQuietHours,
} from "./commands/settings.js";
import { cmdDebugLog } from "./commands/debug-log.js";
import { cmdPrivacy } from "./commands/privacy.js";
import { cmdConfig, cmdShare } from "./commands/sharing.js";
import { cmdLaunch } from "./commands/launch.js";
import {
  cmdCheckUpdate,
  cmdGui,
  cmdProviders,
  cmdShellenv,
  cmdTooling,
  cmdToolingAction,
  cmdToolingNotes,
  cmdUninstall,
  cmdUpdate,
} from "./commands/system.js";
import { cmdHandoff, cmdTakeover } from "./commands/takeover.js";
import { cmdContinue } from "./commands/continue.js";
import { cmdAnswer, cmdSend } from "./commands/send.js";
import { cmdRunPick, refToDoorKey, refToId, refToKey } from "./commands/session-ref.js";
import { cmdPrint } from "./commands/headless.js";
import { cmdSwarm } from "./commands/swarm.js";
import { cmdLimits, cmdLink, cmdMcpServe, cmdPace, cmdSwitch } from "./commands/link.js";
import { cmdAuthStatus, cmdAutoswitch, cmdProtection, cmdReset, cmdStatus, cmdUsageHistory } from "./commands/usage.js";
import { runProgramStatus } from "./program-status.js";

/** Commands that only read, or that carry their own owner check (`activate`, each `service` subcommand). */
const UNFENCED = new Set([
  "help", "--help", "-h", "version", "--version", "list", "ls", "--list", "status", "current", "whoami",
  "mappings", "doctor", "check-update", "check-updates", "shellenv", "auth-status", "limits", "usage",
  "gui", "activate", "service", "beside-switch",
]);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const { cmd, providerId, providerExplicit, positional, flags } = parseArgs(argv);
  const rest = argv.slice(1); // args after the command (share/run parse these themselves)

  // One-time layout migration (v1 Claude profiles → provider-scoped). Quiet
  // unless it actually moves something. The `.layout-v2` marker makes this a
  // single existsSync after the first run, so there is no per-launch scan tax —
  // `dir` (the shell-prompt hot path) MUST still run it, or the first post-
  // upgrade `dir` would miss an un-migrated active profile and fall back to the
  // default config dir. Only pure help / shellenv (which emit text, touch no
  // profiles) skip it.
  if (cmd === "__hook-event") return cmdHookEvent(); // internal, silent, no migration
  if (cmd === "__chat-hint") return cmdChatHint(); // internal: Claude's prompt hook, never blocks
  if (cmd === "__guard") return cmdBrakeHook(); // internal: the protection brake's hook, answers only while it is on
  if (cmd === "__statusline") return cmdStatusline(); // internal: Claude's statusLine, prints nothing
  // While the other product owns the folder or a replace runs, only reading
  // commands run here; `uninstall --force` alone would delete every account.
  const fenced = cmd === "__program-status" ? null : fenceRefusal(ROOT);
  if (fenced && (cmd === "dir" || cmd === "launch")) {
    // The shell wrapper stops only on this exit code. Any other failure makes
    // it start claude or codex on the default login, outside every profile.
    console.error(`error: not starting a session here. ${fenced}`);
    process.exit(GUARD_REFUSED_EXIT);
  }
  if (cmd === "launch") return cmdLaunch(rest); // the shell wrapper's call; claude's own flags follow --, never parsed here
  if (cmd === "__program-status") return runProgramStatus(positional[0] ?? die("usage: agent-nexus __program-status <state file>")); // internal: a hosted window's pipe-pane reader
  // Before the migration: a replace must not move profiles it may still refuse to take over.
  if (cmd === "replace") return cmdReplace(flags);
  if (fenced && cmd !== undefined && !UNFENCED.has(cmd)) die(fenced);

  // A bare `agent-nexus` (no command) launches the GUI, which reads profiles —
  // so it runs the migration too. Only pure help / shellenv skip it, and every
  // command while fenced: a replace may still refuse to take these profiles over.
  if (!fenced && (cmd === undefined || !["help", "--help", "-h", "shellenv"].includes(cmd))) {
    const moved = migrateLegacyLayout();
    if (moved.length > 0) {
      // stderr, not stdout: `dir` is machine-consumed by the shell wrapper
      // (`dir="$(agent-nexus dir --provider … --guard)"`), so a status line on
      // stdout would pollute the resolved config path. Since the single-load
      // guard needs to speak, the wrapper no longer discards stderr — this
      // one-time migration note is now visible to the user, which is right.
      console.error(`Migrated ${moved.length} Claude profile(s) to the new layout: ${moved.join(", ")}.`);
    }
  }

  switch (cmd) {
    case "add": return cmdAdd(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined, !!flags.isolated, typeof flags.window === "string" ? flags.window : undefined);
    case "login": return cmdLogin(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined, !!flags.isolated, flags["mail-link"] ? true : flags["no-mail-link"] ? false : "auto", typeof flags.window === "string" ? flags.window : undefined);
    case "browsers": return cmdBrowsers(!!flags.json);
    case "browser": return cmdBrowser(providerId, positional[0], positional.slice(1), flags);
    case "import": return cmdImport(providerId, positional[0], !!flags.json);
    case "use": return cmdUse(providerId, positional[0]);
    case "deactivate": return cmdDeactivate(providerId);
    case "label": return cmdLabel(providerId, positional[0], positional[1]);
    case "color": case "colour": return cmdColor(providerId, positional[0], positional[1]);
    case "activate": return cmdActivate(!!flags.json, !!flags.auto);
    case "desktop": return cmdDesktop(!!flags.json);
    case "disable": return cmdDisable(providerId, positional[0], true);
    case "enable": return cmdDisable(providerId, positional[0], false);
    case "mark-shared": return cmdMarkShared(providerId, positional[0], !!flags.off);
    case "agent-config-root": return cmdAgentConfigRoot(providerId, positional[0], positional[1], !!flags.json);
    case "autoswitch": return cmdAutoswitch(providerId, providerExplicit, positional[0], flags);
    case "reset": return cmdReset(providerId, positional[0], !!flags.yes);
    case "rename": return cmdRename(providerId, positional[0], positional[1]);
    case "providers": return cmdProviders(providerId, providerExplicit, positional[0], flags);
    case "gui": return cmdGui(flags["after-pid"]);
    case "update": case "upgrade": return cmdUpdate(positional[0]);
    case "check-update": case "check-updates": return cmdCheckUpdate(!!flags.json);
    // `open <app> [profile]` opens a desktop app on an account; `open <session> [--with …]` opens a session's folder.
    case "open": return flags.with !== undefined || flags.file !== undefined || (positional[0] && !findApp(positional[0])) ? cmdOpenSession(await refToKey(positional[0]), flags) : cmdOpen(positional[0], positional[1]);
    case "open-targets": return cmdOpenTargets(positional[0], flags);
    case "open-default": return cmdOpenDefault(positional[0], flags);
    case "open-terminal": return cmdOpenTerminal(positional[0]);
    case "focus": return cmdFocus(positional[0], flags);
    case "launcher": case "launchers": return cmdLauncher(positional[0], positional.slice(1), flags);
    case "app-settings": return cmdAppSettings(positional[0], positional.slice(1), flags);
    case "apps": return cmdApps(!!flags.json);
    case "notify": return cmdNotify(flags);
    case "notifications": return cmdNotifications(positional[0], !!flags.json);
    case "os-notify": return cmdOsNotify(positional[0], !!flags.json);
    case "notify-mute": return cmdNotifyMute(positional[0], !!flags.json);
    case "quiet-hours": return cmdQuietHours(positional[0], !!flags.json);
    case "keep-signed-in": return cmdKeepSignedIn(positional[0], !!flags.json);
    case "terminal-sync": return cmdTerminalSync(positional[0], !!flags.json);
    case "auto-reset": return cmdAutoReset(positional[0], !!flags.json);
    case "prompt-suggestions": return cmdPromptSuggestions(positional[0], !!flags.json);
    case "uninstall": {
      // The folder is Agent Switch's as much as ours while it is installed.
      const refusal = uninstallRefusal(findProduct());
      if (refusal) die(refusal);
      return cmdUninstall(flags);
    }
    case "replace": return cmdReplace(flags); // dispatched above; kept for the CLI reference
    case "run": {
      let r: ReturnType<typeof parseRun>;
      try { r = parseRun(rest); } catch (e) { die((e as Error).message); }
      if (r.print) return cmdPrint(r);
      if (r.pick) return cmdRunPick(r);
      return cmdRun(r.providerId, r.name, r.args, r.cwd, { tmux: r.tmux, force: r.force, model: r.model, effort: r.effort, worktree: r.worktree, noWorktree: r.noWorktree, newWindow: r.newWindow, base: r.base, treeName: r.treeName });
    }
    case "handoff": {
      if (positional[0] !== "extract") return cmdHandoff(providerId, positional[0], positional.slice(1), flags);
      const from = typeof flags.from === "string" ? flags.from : undefined;
      const h = await refToId(positional[1], (c) => (!providerExplicit || c.provider === providerId) && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
      return cmdHandoff(h.provider ?? providerId, "extract", h.id === undefined ? [] : [h.id, ...positional.slice(2)], from === undefined && h.account ? { ...flags, from: h.account } : flags);
    }
    case "list": case "ls":
      if ("format" in flags) return printCswapList(flags, false);
      return cmdList(providerExplicit ? providerId : undefined, !!flags.json);
    case "--list": return printCswapList(flags, true); // claude-swap list schema v1
    case "--version": case "version": return void console.log(currentVersion());
    case "status": return cmdStatus(providerExplicit ? providerId : undefined, positional[0], !!flags.json);
    case "current": return cmdCurrent(providerExplicit ? providerId : undefined);
    case "whoami": return cmdWhoami(providerId, positional[0]);
    case "dir": return cmdDir(providerId, !!flags.guard, !!flags.json, !!flags.plain, typeof flags.exclude === "string" ? flags.exclude.split(",").map((x) => x.trim()).filter(Boolean) : [], !!flags.launch);
    case "continue": return cmdContinue(await refToKey(positional[0], (c) => c.hosted === true, {}, { window: true }), typeof flags.text === "string" ? flags.text : undefined);
    case "send": return cmdSend(await refToDoorKey(positional[0]), positional[1], flags);
    case "answer": return cmdAnswer(await refToDoorKey(positional[0]), positional[1], positional[2], flags);
    case "strategy": return cmdStrategy(providerId, positional[0], !!flags.json);
    case "exec": {
      let e: ReturnType<typeof parseExec>;
      try { e = parseExec(rest); } catch (err) { die((err as Error).message); }
      return cmdExec(e);
    }
    case "guard": return cmdGuard(positional[0], !!flags.json);
    case "map": return cmdMap(providerId, positional[0], positional[1], flags);
    case "unmap": return cmdUnmap(providerExplicit ? providerId : undefined, positional[0], typeof flags.remote === "string" ? flags.remote : undefined);
    case "mappings": return cmdMappings(rest.includes("--json"));
    case "share": return cmdShare(positional[0], rest.slice(1));
    case "claude-settings": return cmdClaudeSettings(positional[0], positional.slice(1), flags);
    case "sync": return cmdSync(positional[0], positional.slice(1), flags);
    case "config": return cmdConfig(positional[0], positional[1], flags);
    case "sessions": {
      if (positional[0] === "preview") {
        const from = typeof flags.from === "string" ? flags.from : undefined;
        const p = await refToId(positional[1], (c) => (providerExplicit ? c.provider === providerId : c.provider === "claude" || c.provider === "codex") && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
        return cmdSessionsPreview(p.provider ?? providerId, providerExplicit || p.provider !== undefined, p.id, from === undefined && p.account ? { ...flags, from: p.account } : flags);
      }
      // A session after the action (vault's own words `clear` and `retention` are not one).
      const named = positional[0] === "resume" || (positional[0] !== undefined && SESSION_LIBRARY_ACTIONS.has(positional[0]) && !(positional[0] === "vault" && (positional[1] === "clear" || positional[1] === "retention")));
      if (named) positional[1] = await refToKey(positional[1]) as string;
      if (positional[0] === "rm") return cmdSessionsRm(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "restore") return cmdSessionsRestore(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "preview") return cmdSessionsPreview(providerId, providerExplicit, positional[1], flags);
      if (positional[0] && LIBRARY_ACTIONS.has(positional[0])) return cmdLibrary(positional[0], positional[1], positional.slice(2).join(" ") || undefined, flags);
      if (positional[0] === "cleanup") return cmdCleanup(positional.slice(1), flags);
      if (positional[0] === "resume") return cmdResume(positional[1], flags);
      return cmdSessions(providerId, providerExplicit, positional[0], flags);
    }
    case "hooks": return cmdHooks(positional[0], positional[1], providerExplicit ? providerId : "claude", positional[2]);
    case "statusline": return cmdStatuslineCli(positional[0], positional[1]);
    case "store": return cmdStore(positional[0], flags);
    case "app-visibility":
      if (positional[0] !== "visible" && positional[0] !== "hidden") die("usage: agent-nexus app-visibility visible|hidden");
      return writeVisibility(visibilityFile(ROOT), positional[0] === "visible");
    case "pr": return positional[0] === "create" ? cmdPrCreate(positional[1], flags) : cmdPr(positional[0], flags);
    case "ship": return cmdShip(positional[0], flags);
    case "worktrees": return cmdWorktrees(positional, flags);
    case "worktree-default": return cmdWorktreeDefault(positional, flags);
    case "changes": return cmdChanges(positional, flags);
    case "timeline": return cmdTimeline(positional[0], flags);
    case "workflows": return cmdWorkflows(positional[0], flags);
    case "arena": return cmdArena(positional, flags);
    case "deliberation": return cmdDeliberation(positional, flags);
    case "bridge": return cmdBridge(providerId, positional[0], flags);
    case "launches": return cmdLaunches(positional[0], positional[1], flags);
    case "agents": return cmdAgents(positional, flags, rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : undefined);
    case "files": return cmdFiles(positional[0], flags);
    case "diff": return cmdDiff(positional[0], positional[1], flags);
    case "view": return cmdView(positional[0], positional[1], flags);
    case "mcp": return positional[0] === "serve" ? cmdMcpServe(flags) : cmdMcp(positional[0], positional[1], flags);
    case "engine": return cmdEngine(positional[0], flags);
    case "needs":
      if (positional[0] === "allow" || positional[0] === "deny") return cmdNeedsAnswer(positional[0], positional[1], positional[2], flags);
      return cmdNeeds(positional[0], positional[1], flags);
    case "remote": return cmdRemote(positional[0], positional[1], positional[2], flags);
    case "host": {
      // attach, end and respawn name a hosted session; adopt one from the user's own terminal.
      const hostedOnly = positional[0] === "attach" || positional[0] === "end" || positional[0] === "respawn";
      const arg = hostedOnly || positional[0] === "adopt" ? await refToKey(positional[1], hostedOnly ? (c) => c.hosted === true : () => true, {}, { window: true }) : positional[1];
      return cmdHost(providerId, positional[0], arg, flags);
    }
    case "alerts": return cmdAlerts(positional[0], flags);
    case "compact": return cmdCompact(providerId, positional[0]?.includes("/") ? await refToKey(positional[0], () => true, {}, { window: true }) : positional[0], flags);
    case "takeover": {
      const from = typeof flags.from === "string" ? flags.from : undefined;
      const t = await refToId(positional[0], (c) => (providerExplicit ? c.provider === providerId : c.provider === "claude" || c.provider === "codex") && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
      return cmdTakeover(t.provider ?? providerId, providerExplicit || t.provider !== undefined, t.id, from === undefined && t.account ? { ...flags, from: t.account } : flags);
    }
    case "rebind": return cmdRebind(providerId, providerExplicit, positional[0], flags);
    case "web": return cmdWeb(positional[0]);
    case "sign-in-browser": return cmdSignInBrowser(positional[0], flags);
    case "remove": case "rm": return cmdRemove(providerId, positional[0], !!flags.force, !!flags.yes);
    case "logout": return cmdLogout(providerId, positional[0], !!flags.yes);
    case "shellenv":
      return positional[0] === "install"
        ? cmdShellenv(flags.shell as string | undefined, "install", !!flags.json)
        : cmdShellenv((flags.shell as string) ?? positional[0]);
    case "service": return cmdService(positional[0]);
    case "usage": return cmdUsageHistory(providerId, positional[0], flags);
    case "tooling":
      if (positional[0] === "install" || positional[0] === "upgrade") {
        return cmdToolingAction(positional[0], positional[1]);
      }
      if (positional[0] === "notes") return cmdToolingNotes(positional[1], flags);
      if (positional[0] !== undefined) {
        die(`usage: agent-nexus tooling [install|upgrade <${TOOL_IDS.join("|")}>] [notes [<tool>]] [--json]`);
      }
      return cmdTooling(!!flags.json);
    case "doctor": return process.exit(await runDoctor(!!flags.json));
    case "beside-switch": return cmdBesideSwitch(!!flags.json);
    case "accounts": return cmdAccounts(positional[0], flags, positional.slice(1), providerId);
    // Loaded on use: the mail clients pull in tls, net and http, which every other command would pay for at start.
    case "mail": return (await import("./commands/mail.js")).cmdMail(positional[0], positional.slice(1), flags);
    case "auth-status": return cmdAuthStatus(providerExplicit ? providerId : undefined, !!flags.json);
    case "activity": return cmdActivity(flags);
    case "picks": return cmdPicks(flags);
    case "limits": return cmdLimits(providerExplicit ? providerId : undefined, flags);
    case "switch": return cmdSwitch(positional[0], positional.slice(1), flags);
    case "sign-in-request": return (await import("./commands/sign-in-request.js")).cmdSignInRequest(positional[0], positional.slice(1), flags);
    case "resume-request": return (await import("./commands/resume-request.js")).cmdResumeRequest(positional[0], flags);
    case "link": return cmdLink(positional[0], !!flags.json, positional[1]);
    case "pace": return cmdPace(positional[0], !!flags.json);
    case "protection": return cmdProtection(positional[0], positional.slice(1), flags);
    case "pool": case "pools": return cmdPool(positional[0], positional.slice(1), flags);
    case "swarm": case "swarms": return cmdSwarm(positional[0], positional[1], flags);
    case "gui-settings": return cmdGuiSettings(positional[0], positional.slice(1), flags);
    case "debug-log": return cmdDebugLog(positional[0], positional.slice(1), flags);
    case "privacy": return cmdPrivacy(positional[0], flags);
    case "help": case "--help": case "-h": return usage();
    // A bare `agent-nexus` (no command) launches the GUI; an unknown command
    // still prints usage and exits non-zero.
    default:
      if (cmd === undefined) return cmdGui();
      usage();
      // exitCode, not exit(): the usage text is larger than a pipe buffer, and
      // exit() would drop the part still queued for a piped stdout.
      process.exitCode = 1;
      return;
  }
}

main().catch((err) => die(String(err?.message ?? err)));
