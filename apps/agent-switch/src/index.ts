#!/usr/bin/env node
/**
 * agent-switch — multi-account profile switcher for Claude Code, Codex, and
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

import { ROOT, die, migrateLegacyLayout } from "./profiles.js";
import { UNINSTALL_BESIDE_NEXUS, bridgeTarget, cmdBridge, findNexus, forwards, machineBridgeEnv, passOn } from "./nexus-bridge.js";
import { findProduct } from "./other-product.js";
import { fenceRefusal } from "./ownership.js";
import { GUARD_REFUSED_EXIT } from "./single-load.js";
import { parseArgs, parseExec, parseRun } from "./args.js";
import { runDoctor } from "./doctor.js";
import { TOOL_IDS } from "./tooling.js";
import { currentVersion } from "./updates.js";
import { printCswapList } from "./cswap-list.js";
import { cmdService, cmdServiceReturn, wideNexusEntry } from "./service.js";
import { cmdReplace } from "./replace.js";
import { cmdAppSettings, cmdApps, cmdDesktop, cmdLauncher, cmdOpen, cmdWeb } from "./commands/desktop.js";
import { usage } from "./commands/help.js";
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
  cmdRemove,
  cmdRename,
  cmdRun,
  cmdUse,
  cmdWhoami,
} from "./commands/profiles.js";
import { cmdRebind } from "./commands/rebind.js";
import { cmdDir, cmdExec, cmdResume, cmdStrategy, cmdGuard, cmdMap, cmdMappings, cmdPicks, cmdPool, cmdUnmap } from "./commands/routing.js";
import {
  cmdAlerts,
  cmdCompact,
  cmdHookEvent,
  cmdChatHint,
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
  cmdAutoReset,
  cmdNotifications,
  cmdNotify,
  cmdOsNotify,
} from "./commands/settings.js";
import { cmdConfig, cmdShare } from "./commands/sharing.js";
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
import { cmdLimits, cmdLink, cmdMcpServe, cmdPace, cmdSwitch } from "./commands/link.js";
import { cmdPrivacy } from "./commands/privacy.js";
import { cmdAuthStatus, cmdAutoswitch, cmdProtection, cmdReset, cmdStatus, cmdUsageHistory } from "./commands/usage.js";

/** Commands that only read, or that carry their own owner check (`activate`, each `service` subcommand). */
const UNFENCED = new Set([
  "help", "--help", "-h", "version", "--version", "list", "ls", "--list", "status", "current", "whoami",
  "mappings", "doctor", "check-update", "check-updates", "shellenv", "auth-status", "limits", "usage",
  "gui", "activate", "service", "nexus-bridge",
]);

/** Fenced by Agent Nexus' owner record while Nexus is installed: the commands
 *  that concern only this package still run here. */
const BESIDE_NEXUS_LOCAL = new Set(["update", "upgrade"]);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // `service return` concerns this product's own service after Nexus is gone,
  // so it runs here also while Nexus is installed or owns the folder. Handled
  // before the bridge, which would pass it on (src/nexus-bridge.ts keeps only `service run`).
  if (argv[0] === "service" && argv.slice(1).find((a) => !a.startsWith("-")) === "return") {
    const { positional, flags } = parseArgs(argv);
    return cmdServiceReturn(positional[1], !!flags.json, {}, { confirm: flags.confirm === true, offer: typeof flags.offer === "string" ? flags.offer : null });
  }
  // Beside Agent Nexus every command goes to it (src/nexus-bridge.ts).
  const nexus = bridgeTarget(argv, machineBridgeEnv());
  if (nexus) return passOn(nexus, argv);
  // Everything after `--` is the provider's own command line for these: our
  // flags are read only before it (a `--json` there is not ours).
  const sep = ["dir", "exec", "run", "resume"].includes(argv[0]) ? argv.indexOf("--") : -1;
  const { cmd, providerId, providerExplicit, positional, flags } = parseArgs(sep >= 0 ? argv.slice(0, sep) : argv);
  const wrapped = sep >= 0 ? argv.slice(sep + 1) : null;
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
  // Before the migration: a replace must not move profiles it may still refuse to take over.
  if (cmd === "replace") return cmdReplace(flags);
  // While the other product owns the folder or a replace runs, only reading
  // commands run here; `uninstall --force` alone would delete every account.
  let fenced = fenceRefusal(ROOT);
  if (fenced) {
    // Nexus owns the folder but this CLI's own search missed it (another npm
    // prefix): the daemon's wider search finds it, so commands reach it anyway.
    const wide = wideNexusEntry();
    if (wide && forwards(argv, process.env)) return passOn(wide, argv);
    if (wide && cmd !== undefined && BESIDE_NEXUS_LOCAL.has(cmd)) fenced = null;
  }
  if (fenced && cmd === "dir") {
    // The shell wrapper stops only on this exit code. Any other failure makes
    // it start claude or codex on the default login, outside every profile.
    console.error(`error: not starting a session here. ${fenced}`);
    process.exit(GUARD_REFUSED_EXIT);
  }
  if (fenced && cmd !== undefined && !UNFENCED.has(cmd)) die(fenced);

  // A bare `agent-switch` (no command) launches the GUI, which reads profiles —
  // so it runs the migration too. Only pure help / shellenv skip it, and every
  // command while fenced: a replace may still refuse to take these profiles over.
  if (!fenced && (cmd === undefined || !["help", "--help", "-h", "shellenv"].includes(cmd))) {
    const moved = migrateLegacyLayout();
    if (moved.length > 0) {
      // stderr, not stdout: `dir` is machine-consumed by the shell wrapper
      // (`dir="$(agent-switch dir --provider … --guard)"`), so a status line on
      // stdout would pollute the resolved config path. Since the single-load
      // guard needs to speak, the wrapper no longer discards stderr — this
      // one-time migration note is now visible to the user, which is right.
      console.error(`Migrated ${moved.length} Claude profile(s) to the new layout: ${moved.join(", ")}.`);
    }
  }

  switch (cmd) {
    case "add": return cmdAdd(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined);
    case "login": return cmdLogin(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined);
    case "browsers": return cmdBrowsers(!!flags.json);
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
    case "autoswitch": return cmdAutoswitch(providerId, providerExplicit, positional[0], flags);
    case "reset": return cmdReset(providerId, positional[0], !!flags.yes);
    case "rename": return cmdRename(providerId, positional[0], positional[1]);
    case "providers": return cmdProviders(providerId, providerExplicit, positional[0], flags);
    case "gui": return cmdGui(flags["after-pid"]);
    case "update": case "upgrade": return cmdUpdate();
    case "check-update": case "check-updates": return cmdCheckUpdate(!!flags.json);
    case "open": return cmdOpen(positional[0], positional[1]);
    case "launcher": case "launchers": return cmdLauncher(positional[0], positional.slice(1), flags);
    case "app-settings": return cmdAppSettings(positional[0], positional.slice(1), flags);
    case "apps": return cmdApps(!!flags.json);
    case "notify": return cmdNotify(flags);
    case "notifications": return cmdNotifications(positional[0], !!flags.json);
    case "os-notify": return cmdOsNotify(positional[0], !!flags.json);
    case "keep-signed-in": return cmdKeepSignedIn(positional[0], !!flags.json);
    case "auto-reset": return cmdAutoReset(positional[0], !!flags.json);
    case "uninstall":
      // Also with the bridge off: the folder is Nexus's as much as ours.
      if (findNexus(machineBridgeEnv()) || findProduct().some((f) => f.state !== "stale" && !f.cache)) die(UNINSTALL_BESIDE_NEXUS);
      return cmdUninstall(flags);
    case "nexus-bridge": return cmdBridge(positional[0], !!flags.json);
    case "replace": return cmdReplace(flags); // dispatched above; kept for the CLI reference
    case "run": {
      let r: ReturnType<typeof parseRun>;
      try { r = parseRun(rest); } catch (e) { die((e as Error).message); }
      return cmdRun(r.providerId, r.name, r.args, r.cwd, { tmux: r.tmux, force: r.force });
    }
    case "handoff": return cmdHandoff(providerId, positional[0], positional.slice(1), flags);
    case "list": case "ls":
      if ("format" in flags) return printCswapList(flags, false);
      return cmdList(providerExplicit ? providerId : undefined, !!flags.json);
    case "--list": return printCswapList(flags, true); // claude-swap list schema v1
    case "--version": case "version": return void console.log(currentVersion());
    case "status": return cmdStatus(providerExplicit ? providerId : undefined, positional[0], !!flags.json);
    case "current": return cmdCurrent(providerExplicit ? providerId : undefined);
    case "whoami": return cmdWhoami(providerId, positional[0]);
    case "dir": return cmdDir(providerId, !!flags.guard, !!flags.json, !!flags.plain, typeof flags.exclude === "string" ? flags.exclude.split(",").map((x) => x.trim()).filter(Boolean) : [], wrapped);
    case "resume": return cmdResume({ providerId: providerExplicit ? providerId : null, id: positional.length === 1 ? positional[0] : undefined, args: wrapped ?? [] });
    case "strategy": return cmdStrategy(providerId, positional[0], !!flags.json);
    case "exec": {
      let e: ReturnType<typeof parseExec>;
      try { e = parseExec(rest); } catch (err) { die((err as Error).message); }
      return cmdExec(e);
    }
    case "guard": return cmdGuard(positional[0], !!flags.json);
    case "map": return cmdMap(providerId, positional[0], positional[1], flags);
    case "unmap": return cmdUnmap(providerExplicit ? providerId : undefined, positional[0]);
    case "mappings": return cmdMappings(rest.includes("--json"));
    case "share": return cmdShare(positional[0], rest.slice(1));
    case "sync": return cmdSync(positional[0], positional.slice(1), flags);
    case "config": return cmdConfig(positional[0], positional[1], flags);
    case "sessions":
      if (positional[0] === "rm") return cmdSessionsRm(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "restore") return cmdSessionsRestore(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "preview") return cmdSessionsPreview(providerId, providerExplicit, positional[1], flags);
      return cmdSessions(providerId, providerExplicit, positional[0], flags);
    case "hooks": return cmdHooks(positional[0], positional[1], positional[2]);
    case "alerts": return cmdAlerts(positional[0], flags);
    case "compact": return cmdCompact(providerId, positional[0], flags);
    case "takeover": return cmdTakeover(providerId, providerExplicit, positional[0], flags);
    case "rebind": return cmdRebind(providerId, providerExplicit, positional[0], flags);
    case "web": return cmdWeb(positional[0]);
    case "remove": case "rm": return cmdRemove(providerId, positional[0], !!flags.force, !!flags.yes);
    case "shellenv":
      return positional[0] === "install"
        ? cmdShellenv(flags.shell as string | undefined, "install", !!flags.json)
        : cmdShellenv((flags.shell as string) ?? positional[0]);
    case "service": return cmdService(positional[0], positional[1], !!flags.json);
    case "usage": return cmdUsageHistory(providerId, positional[0], flags);
    case "tooling":
      if (positional[0] === "install" || positional[0] === "upgrade") {
        return cmdToolingAction(positional[0], positional[1]);
      }
      if (positional[0] === "notes") return cmdToolingNotes(positional[1], flags);
      if (positional[0] !== undefined) {
        die(`usage: agent-switch tooling [install|upgrade <${TOOL_IDS.join("|")}>] [notes [<tool>]] [--json]`);
      }
      return cmdTooling(!!flags.json);
    case "doctor": return process.exit(await runDoctor(!!flags.json));
    case "auth-status": return cmdAuthStatus(providerExplicit ? providerId : undefined, !!flags.json);
    case "activity": return cmdActivity(flags);
    case "picks": return cmdPicks(flags);
    case "limits": return cmdLimits(providerExplicit ? providerId : undefined, flags);
    case "switch": return cmdSwitch(positional[0], positional.slice(1), flags);
    case "link": return cmdLink(positional[0], !!flags.json);
    case "pace": return cmdPace(positional[0], !!flags.json);
    case "mcp":
      if (positional[0] === "serve") return cmdMcpServe();
      die("usage: agent-switch mcp serve — the local MCP server agent-config connects to");
    case "protection": return cmdProtection(positional[0], positional.slice(1), flags);
    case "pool": case "pools": return cmdPool(positional[0], positional.slice(1), flags);
    case "gui-settings": return cmdGuiSettings(positional[0], positional.slice(1), flags);
    case "privacy": return cmdPrivacy(positional[0], flags);
    case "help": case "--help": case "-h": return usage();
    // A bare `agent-switch` (no command) launches the GUI; an unknown command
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
