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
import { GUARD_REFUSED_EXIT } from "./single-load.js";
import { parseArgs, parseExec, parseRun, repeatedValues } from "./args.js";

// Every other module loads when its command runs, never at start: a hook event,
// the status line, the shell prompt's `dir` and the app's `--list --json` run
// many times a minute, and each module file read is slow on Windows.
// tests/cli-load.test.ts fails when a command module is imported statically again.
const mod = {
  accounts: () => import("./commands/accounts.js"),
  agents: () => import("./commands/agents.js"),
  appVisibility: () => import("./app-visibility.js"),
  apps: () => import("./apps.js"),
  bridge: () => import("./commands/bridge.js"),
  capacity: () => import("./commands/capacity.js"),
  carry: () => import("./commands/carry.js"),
  browser: () => import("./commands/browser.js"),
  changes: () => import("./commands/changes.js"),
  chat: () => import("./commands/chat.js"),
  claudeSettings: () => import("./commands/claude-settings.js"),
  continue: () => import("./commands/continue.js"),
  crowdSeam: () => import("./crowd-seam.js"),
  cswapList: () => import("./cswap-list.js"),
  debugLog: () => import("./commands/debug-log.js"),
  deliberation: () => import("./commands/deliberation.js"),
  desktop: () => import("./commands/desktop.js"),
  diff: () => import("./commands/diff.js"),
  clip: () => import("./commands/clip.js"),
  doctor: () => import("./doctor.js"),
  engine: () => import("./commands/engine.js"),
  fileService: () => import("./commands/files.js"),
  headless: () => import("./commands/headless.js"),
  help: () => import("./commands/help.js"),
  host: () => import("./commands/host.js"),
  launch: () => import("./commands/launch.js"),
  launches: () => import("./commands/launches.js"),
  library: () => import("./commands/library.js"),
  link: () => import("./commands/link.js"),
  mcp: () => import("./commands/mcp.js"),
  needs: () => import("./commands/needs.js"),
  openIn: () => import("./commands/open-in.js"),
  otherProduct: () => import("./other-product.js"),
  pins: () => import("./commands/pins.js"),
  pr: () => import("./commands/pr.js"),
  prCreate: () => import("./commands/pr-create.js"),
  privacy: () => import("./commands/privacy.js"),
  profiles: () => import("./commands/profiles.js"),
  programStatus: () => import("./program-status.js"),
  rebind: () => import("./commands/rebind.js"),
  remote: () => import("./commands/remote.js"),
  replace: () => import("./replace.js"),
  routing: () => import("./commands/routing.js"),
  send: () => import("./commands/send.js"),
  service: () => import("./service.js"),
  sessionRef: () => import("./commands/session-ref.js"),
  sessions: () => import("./commands/sessions.js"),
  settings: () => import("./commands/settings.js"),
  sharing: () => import("./commands/sharing.js"),
  space: () => import("./commands/space.js"),
  environment: () => import("./commands/environment.js"),
  ship: () => import("./commands/ship.js"),
  statusline: () => import("./commands/statusline.js"),
  project: () => import("./commands/project.js"),
  store: () => import("./commands/store.js"),
  swarm: () => import("./commands/swarm.js"),
  crowd: () => import("./commands/crowd.js"),
  sync: () => import("./commands/sync.js"),
  system: () => import("./commands/system.js"),
  takeover: () => import("./commands/takeover.js"),
  tooling: () => import("./tooling.js"),
  updates: () => import("./updates.js"),
  usage: () => import("./commands/usage.js"),
  view: () => import("./commands/view.js"),
  voice: () => import("./commands/voice.js"),
  workflows: () => import("./commands/workflows.js"),
  worktreeDefault: () => import("./commands/worktree-default.js"),
  worktrees: () => import("./commands/worktrees.js"),
};

/** `files <action>`: the project tree's file service (src/commands/files.ts); any other word is a session for the @-file picker. */
const FILE_ACTIONS = new Set(["list", "stat", "read", "search", "usages", "move-plan", "move-apply", "settings", "checks", "new-file", "new-folder", "duplicate", "rename", "move", "delete", "undo", "recover", "journal", "open"]);
const LIBRARY_ACTIONS = new Set(["library", "pin", "unpin", "name", "tag", "untag", "archive", "unarchive", "search", "keep", "vault"]);
/** The library actions whose next word is a session (src/commands/session-ref.ts resolves it). */
const SESSION_LIBRARY_ACTIONS = new Set(["pin", "unpin", "name", "tag", "untag", "archive", "unarchive", "vault"]);

/** Commands that only read, or that carry their own owner check (`activate`, each `service` subcommand). */
const UNFENCED = new Set([
  "help", "--help", "-h", "version", "--version", "list", "ls", "--list", "status", "current", "whoami",
  "mappings", "doctor", "check-update", "check-updates", "shellenv", "auth-status", "limits", "usage",
  "gui", "activate", "service", "beside-switch",
  // Agent Space is another product's store: `space` never reads or writes this state folder.
  "space",
  // Agent Environment is another product's store: `environment` never reads or writes this state folder (it reads projects.json only for --project).
  "environment",
]);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  // For dir, exec, run, resume and launch everything after `--` is the provider's own
  // command line: our flags are read only before it (a `--json` there is not ours).
  const { cmd, providerId, providerExplicit, positional, flags, wrapped } = parseArgs(argv);
  const rest = argv.slice(1); // args after the command (share/run parse these themselves)

  // One-time layout migration (v1 Claude profiles → provider-scoped). Quiet
  // unless it actually moves something. The `.layout-v2` marker makes this a
  // single existsSync after the first run, so there is no per-launch scan tax —
  // `dir` (the shell-prompt hot path) MUST still run it, or the first post-
  // upgrade `dir` would miss an un-migrated active profile and fall back to the
  // default config dir. Only pure help / shellenv (which emit text, touch no
  // profiles) skip it.
  if (cmd === "__hook-event") return (await mod.sessions()).cmdHookEvent(); // internal, silent, no migration
  if (cmd === "__chat-hint") return (await mod.sessions()).cmdChatHint(); // internal: Claude's prompt hook, never blocks
  if (cmd === "__guard") return (await mod.sessions()).cmdBrakeHook(); // internal: the protection brake's hook, answers only while it is on
  if (cmd === "__crowd-seam") {
    // internal: the crowd's PreToolUse seam, refuses a forged start or a remote load.
    // The hook lets a call through when this exits non-zero, so even a failed load answers with a refusal.
    try {
      return (await mod.crowdSeam()).cmdCrowdSeam(ROOT);
    } catch {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Refused by Agent Nexus: the crowd seam could not load to check this tool call." } }) + "\n");
      return;
    }
  }
  if (cmd === "__statusline") return (await mod.statusline()).cmdStatusline(); // internal: Claude's statusLine, prints nothing
  // While the other product owns the folder or a replace runs, only reading
  // commands run here; `uninstall --force` alone would delete every account.
  const fenced = cmd === "__program-status" ? null : fenceRefusal(ROOT);
  if (fenced && (cmd === "dir" || cmd === "launch")) {
    // The shell wrapper stops only on this exit code. Any other failure makes
    // it start claude or codex on the default login, outside every profile.
    console.error(`error: not starting a session here. ${fenced}`);
    process.exit(GUARD_REFUSED_EXIT);
  }
  // Passed on by Agent Switch's CLI: with `active-cli-repair` on, point the shell wrapper at this
  // CLI so the next prompt starts one Node process, not two. Silent; never fails the command.
  if (!fenced && process.env.AGENT_NEXUS_VIA_BRIDGE === "agent-switch") {
    try {
      const repair = await import("./active-cli-repair.js");
      repair.repairFromBridge(process.env, () => repair.machineRepairDeps(ROOT));
    } catch {
      /* the forwarded command runs as it would have */
    }
  }
  if (cmd === "launch") return (await mod.launch()).cmdLaunch(rest); // the shell wrapper's call; claude's own flags follow --, never parsed here
  if (cmd === "__program-status") { // internal: a hosted window's pipe-pane reader
    const stateFile = positional[0] ?? die("usage: agent-nexus __program-status <state file>");
    return (await mod.programStatus()).runProgramStatus(stateFile);
  }
  // Before the migration: a replace must not move profiles it may still refuse to take over.
  if (cmd === "replace") return (await mod.replace()).cmdReplace(flags);
  if (fenced && cmd !== undefined && !UNFENCED.has(cmd)) die(fenced);

  // A bare `agent-nexus` (no command) launches the GUI, which reads profiles —
  // so it runs the migration too. Only pure help / shellenv skip it, and every
  // command while fenced: a replace may still refuse to take these profiles over.
  // `mcp config` only prints a snippet: it never touches state, so it never migrates it.
  // `space` only calls agent-space: it touches no profile and writes nothing here.
  const printsOnly = (cmd === "mcp" && positional[0] === "config") || cmd === "space" || cmd === "environment";
  if (!fenced && !printsOnly && (cmd === undefined || !["help", "--help", "-h", "shellenv"].includes(cmd))) {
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
    case "add": return (await mod.profiles()).cmdAdd(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined, !!flags.isolated, typeof flags.window === "string" ? flags.window : undefined);
    case "login": return (await mod.profiles()).cmdLogin(providerId, positional[0], typeof flags.browser === "string" ? flags.browser : undefined, !!flags.isolated, flags["mail-link"] ? true : flags["no-mail-link"] ? false : "auto", typeof flags.window === "string" ? flags.window : undefined);
    case "browsers": return (await mod.profiles()).cmdBrowsers(!!flags.json);
    case "browser": return (await mod.browser()).cmdBrowser(providerId, positional[0], positional.slice(1), flags);
    case "import": return (await mod.profiles()).cmdImport(providerId, positional[0], !!flags.json);
    case "use": return (await mod.profiles()).cmdUse(providerId, positional[0]);
    case "deactivate": return (await mod.profiles()).cmdDeactivate(providerId);
    case "label": return (await mod.profiles()).cmdLabel(providerId, positional[0], positional[1]);
    case "color": case "colour": return (await mod.profiles()).cmdColor(providerId, positional[0], positional[1]);
    case "activate": return (await mod.profiles()).cmdActivate(!!flags.json, !!flags.auto);
    case "desktop": return (await mod.desktop()).cmdDesktop(!!flags.json);
    case "disable": return (await mod.profiles()).cmdDisable(providerId, positional[0], true);
    case "enable": return (await mod.profiles()).cmdDisable(providerId, positional[0], false);
    case "mark-shared": return (await mod.profiles()).cmdMarkShared(providerId, positional[0], !!flags.off);
    case "agent-config-root": return (await mod.profiles()).cmdAgentConfigRoot(providerId, positional[0], positional[1], !!flags.json);
    case "autoswitch": return (await mod.usage()).cmdAutoswitch(providerId, providerExplicit, positional[0], flags);
    case "reset": return (await mod.usage()).cmdReset(providerId, positional[0], !!flags.yes);
    case "rename": return (await mod.profiles()).cmdRename(providerId, positional[0], positional[1]);
    case "providers": return (await mod.system()).cmdProviders(providerId, providerExplicit, positional[0], flags);
    case "gui": return (await mod.system()).cmdGui(flags["after-pid"]);
    case "update": case "upgrade": return (await mod.system()).cmdUpdate(positional[0]);
    case "check-update": case "check-updates": return (await mod.system()).cmdCheckUpdate(!!flags.json);
    // `open <app> [profile]` opens a desktop app on an account; `open <session> [--with …]` opens a session's folder.
    case "open": return flags.with !== undefined || flags.file !== undefined || (positional[0] && !(await mod.apps()).findApp(positional[0])) ? (await mod.openIn()).cmdOpenSession(await (await mod.sessionRef()).refToKey(positional[0]), flags) : (await mod.desktop()).cmdOpen(positional[0], positional[1]);
    case "open-targets": return (await mod.openIn()).cmdOpenTargets(positional[0], flags);
    case "open-default": return (await mod.openIn()).cmdOpenDefault(positional[0], flags);
    case "open-terminal": return (await mod.openIn()).cmdOpenTerminal(positional[0]);
    case "focus": return (await mod.openIn()).cmdFocus(positional[0], flags);
    case "launcher": case "launchers": return (await mod.desktop()).cmdLauncher(positional[0], positional.slice(1), flags);
    case "app-settings": return (await mod.desktop()).cmdAppSettings(positional[0], positional.slice(1), flags);
    case "apps": return (await mod.desktop()).cmdApps(!!flags.json);
    case "notify": return (await mod.settings()).cmdNotify(flags);
    case "notifications": return (await mod.settings()).cmdNotifications(positional[0], !!flags.json);
    case "os-notify": return (await mod.settings()).cmdOsNotify(positional[0], !!flags.json);
    case "notify-mute": return (await mod.settings()).cmdNotifyMute(positional[0], !!flags.json);
    case "quiet-hours": return (await mod.settings()).cmdQuietHours(positional[0], !!flags.json);
    case "keep-signed-in": return (await mod.settings()).cmdKeepSignedIn(positional[0], !!flags.json);
    case "terminal-sync": return (await mod.settings()).cmdTerminalSync(positional[0], !!flags.json);
    case "auto-reset": return (await mod.settings()).cmdAutoReset(positional[0], !!flags.json);
    case "prompt-suggestions": return (await mod.settings()).cmdPromptSuggestions(positional[0], !!flags.json);
    case "environment-notices": return (await mod.settings()).cmdEnvironmentNotices(positional[0], !!flags.json);
    case "worktree-branch-offer": return (await mod.settings()).cmdWorktreeBranchOffer(positional[0], !!flags.json);
    case "active-cli-repair": return (await mod.settings()).cmdActiveCliRepair(positional[0], !!flags.json);
    case "uninstall": {
      // The folder is Agent Switch's as much as ours while it is installed.
      const { findProduct, uninstallRefusal } = await mod.otherProduct();
      const refusal = uninstallRefusal(findProduct());
      if (refusal) die(refusal);
      return (await mod.system()).cmdUninstall(flags);
    }
    case "replace": return (await mod.replace()).cmdReplace(flags); // dispatched above; kept for the CLI reference
    case "run": {
      let r: ReturnType<typeof parseRun>;
      try { r = parseRun(rest); } catch (e) { die((e as Error).message); }
      if (r.print) return (await mod.headless()).cmdPrint(r);
      if (r.pick) return (await mod.sessionRef()).cmdRunPick(r);
      return (await mod.profiles()).cmdRun(r.providerId, r.name, r.args, r.cwd, { tmux: r.tmux, force: r.force, model: r.model, effort: r.effort, advisor: r.advisor, worktree: r.worktree, noWorktree: r.noWorktree, newWindow: r.newWindow, base: r.base, treeName: r.treeName, project: r.project, repo: r.repo, ...(r.reach ? { reach: r.reach } : {}) });
    }
    case "handoff": {
      if (positional[0] !== "extract") return (await mod.takeover()).cmdHandoff(providerId, positional[0], positional.slice(1), flags);
      const from = typeof flags.from === "string" ? flags.from : undefined;
      const h = await (await mod.sessionRef()).refToId(positional[1], (c) => (!providerExplicit || c.provider === providerId) && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
      return (await mod.takeover()).cmdHandoff(h.provider ?? providerId, "extract", h.id === undefined ? [] : [h.id, ...positional.slice(2)], from === undefined && h.account ? { ...flags, from: h.account } : flags);
    }
    case "list": case "ls":
      if ("format" in flags) return (await mod.cswapList()).printCswapList(flags, false);
      return (await mod.profiles()).cmdList(providerExplicit ? providerId : undefined, !!flags.json);
    case "--list": return (await mod.cswapList()).printCswapList(flags, true); // claude-swap list schema v1
    case "--version": case "version": return void console.log((await mod.updates()).currentVersion());
    case "status": return (await mod.usage()).cmdStatus(providerExplicit ? providerId : undefined, positional[0], !!flags.json);
    case "current": return (await mod.profiles()).cmdCurrent(providerExplicit ? providerId : undefined);
    case "whoami": return (await mod.profiles()).cmdWhoami(providerId, positional[0]);
    case "dir": return (await mod.routing()).cmdDir(providerId, !!flags.guard, !!flags.json, !!flags.plain, typeof flags.exclude === "string" ? flags.exclude.split(",").map((x) => x.trim()).filter(Boolean) : [], !!flags.launch, wrapped);
    case "resume": return (await mod.routing()).cmdResume({ providerId: providerExplicit ? providerId : null, id: positional.length === 1 ? positional[0] : undefined, args: wrapped ?? [] });
    case "continue": return (await mod.continue()).cmdContinue(await (await mod.sessionRef()).refToKey(positional[0], (c) => c.hosted === true, {}, { window: true }), typeof flags.text === "string" ? flags.text : undefined);
    case "clip": return (await mod.clip()).cmdClip(rest);
    case "send": return (await mod.send()).cmdSend(await (await mod.sessionRef()).refToDoorKey(positional[0]), positional[1], flags);
    case "voice": return (await mod.voice()).cmdVoice(rest);
    case "answer": return (await mod.send()).cmdAnswer(await (await mod.sessionRef()).refToDoorKey(positional[0]), positional[1], positional[2], flags);
    case "strategy": return (await mod.routing()).cmdStrategy(providerId, positional[0], !!flags.json);
    case "exec": {
      let e: ReturnType<typeof parseExec>;
      try { e = parseExec(rest); } catch (err) { die((err as Error).message); }
      return (await mod.routing()).cmdExec(e);
    }
    case "guard": return (await mod.routing()).cmdGuard(positional[0], !!flags.json);
    case "map": return (await mod.routing()).cmdMap(providerId, positional[0], positional[1], flags);
    case "unmap": return (await mod.routing()).cmdUnmap(providerExplicit ? providerId : undefined, positional[0], typeof flags.remote === "string" ? flags.remote : undefined);
    case "mappings": return (await mod.routing()).cmdMappings(rest.includes("--json"));
    case "share": return (await mod.sharing()).cmdShare(positional[0], rest.slice(1));
    case "claude-settings": return (await mod.claudeSettings()).cmdClaudeSettings(positional[0], positional.slice(1), flags);
    case "sync": return (await mod.sync()).cmdSync(positional[0], positional.slice(1), flags);
    case "config": return (await mod.sharing()).cmdConfig(positional[0], positional[1], flags);
    case "sessions": {
      if (positional[0] === "preview") {
        const from = typeof flags.from === "string" ? flags.from : undefined;
        const p = await (await mod.sessionRef()).refToId(positional[1], (c) => (providerExplicit ? c.provider === providerId : c.provider === "claude" || c.provider === "codex") && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
        return (await mod.sessions()).cmdSessionsPreview(p.provider ?? providerId, providerExplicit || p.provider !== undefined, p.id, from === undefined && p.account ? { ...flags, from: p.account } : flags);
      }
      // A session after the action (vault's own words `clear` and `retention` are not one).
      const named = positional[0] === "resume" || (positional[0] !== undefined && SESSION_LIBRARY_ACTIONS.has(positional[0]) && !(positional[0] === "vault" && (positional[1] === "clear" || positional[1] === "retention")));
      if (named) positional[1] = await (await mod.sessionRef()).refToKey(positional[1]) as string;
      if (positional[0] === "rm") return (await mod.sessions()).cmdSessionsRm(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "restore") return (await mod.sessions()).cmdSessionsRestore(providerId, providerExplicit, positional[1], flags);
      if (positional[0] === "preview") return (await mod.sessions()).cmdSessionsPreview(providerId, providerExplicit, positional[1], flags);
      if (positional[0] && LIBRARY_ACTIONS.has(positional[0])) return (await mod.library()).cmdLibrary(positional[0], positional[1], positional.slice(2).join(" ") || undefined, flags);
      if (positional[0] === "cleanup") return (await mod.library()).cmdCleanup(positional.slice(1), flags);
      if (positional[0] === "resume") return (await mod.library()).cmdResume(positional[1], flags);
      return (await mod.sessions()).cmdSessions(providerId, providerExplicit, positional[0], flags);
    }
    case "hooks": return (await mod.sessions()).cmdHooks(positional[0], positional[1], providerExplicit ? providerId : "claude", positional[2]);
    case "statusline": return (await mod.statusline()).cmdStatuslineCli(positional[0], positional[1]);
    case "store": return (await mod.store()).cmdStore(positional[0], flags);
    case "app-visibility":
      if (positional[0] !== "visible" && positional[0] !== "hidden") die("usage: agent-nexus app-visibility visible|hidden");
      {
        const { visibilityFile, writeVisibility } = await mod.appVisibility();
        return writeVisibility(visibilityFile(ROOT), positional[0] === "visible");
      }
    case "pr": return positional[0] === "create" ? (await mod.prCreate()).cmdPrCreate(positional[1], flags) : (await mod.pr()).cmdPr(positional[0], flags);
    case "ship": return (await mod.ship()).cmdShip(positional[0], flags);
    case "worktrees": return (await mod.worktrees()).cmdWorktrees(positional, flags);
    case "worktree-default": return (await mod.worktreeDefault()).cmdWorktreeDefault(positional, flags);
    case "project": case "projects": return (await mod.project()).cmdProject(positional, flags);
    case "changes": return (await mod.changes()).cmdChanges(positional, flags);
    case "chat": return (await mod.chat()).cmdChat(positional, flags);
    case "timeline": return (await mod.bridge()).cmdTimeline(positional[0], flags);
    case "workflows": return (await mod.workflows()).cmdWorkflows(positional[0], flags);
    case "arena": return (await mod.workflows()).cmdArena(positional, flags);
    case "deliberation": return (await mod.deliberation()).cmdDeliberation(positional, flags);
    case "bridge": return (await mod.bridge()).cmdBridge(providerId, positional[0], flags);
    case "launches": return (await mod.launches()).cmdLaunches(positional[0], positional[1], flags);
    case "agents": return (await mod.agents()).cmdAgents(positional, flags, rest.includes("--") ? rest.slice(rest.indexOf("--") + 1) : undefined);
    case "files":
      if (rest[0] !== undefined && FILE_ACTIONS.has(rest[0])) return (await mod.fileService()).cmdFileService(rest);
      return (await mod.bridge()).cmdFiles(positional[0], flags);
    case "diff": return (await mod.diff()).cmdDiff(positional[0], positional[1], flags);
    case "view": return (await mod.view()).cmdView(positional[0], positional[1], flags);
    case "mcp": return positional[0] === "serve" ? (await mod.link()).cmdMcpServe(flags) : (await mod.mcp()).cmdMcp(positional[0], positional[1], flags);
    case "engine": return (await mod.engine()).cmdEngine(positional[0], flags);
    case "needs":
      if (positional[0] === "allow" || positional[0] === "deny") return (await mod.remote()).cmdNeedsAnswer(positional[0], positional[1], positional[2], flags);
      return (await mod.needs()).cmdNeeds(positional[0], positional[1], flags, positional[2]);
    case "remote": return (await mod.remote()).cmdRemote(positional[0], positional[1], positional[2], flags);
    case "host": {
      // attach, end, interrupt and respawn name a hosted session; adopt one from the user's own terminal.
      const hostedOnly = positional[0] === "attach" || positional[0] === "end" || positional[0] === "interrupt" || positional[0] === "respawn";
      const arg = hostedOnly || positional[0] === "adopt" ? await (await mod.sessionRef()).refToKey(positional[1], hostedOnly ? (c) => c.hosted === true : () => true, {}, { window: true }) : positional[1];
      let reach: string[] = [];
      try { reach = repeatedValues(rest, "--reach"); } catch (e) { die((e as Error).message); }
      return (await mod.host()).cmdHost(providerId, positional[0], arg, flags, reach);
    }
    case "carry": return (await mod.carry()).cmdCarry(await (await mod.sessionRef()).refToKey(positional[0]), flags);
    case "pin": return (await mod.pins()).cmdPin(await (await mod.sessionRef()).refToKey(positional[0]), positional[1], flags);
    case "pins": return (await mod.pins()).cmdPins(await (await mod.sessionRef()).refToKey(positional[0]), flags);
    case "alerts": return (await mod.sessions()).cmdAlerts(positional[0], flags);
    case "compact": return (await mod.sessions()).cmdCompact(providerId, positional[0]?.includes("/") ? await (await mod.sessionRef()).refToKey(positional[0], () => true, {}, { window: true }) : positional[0], flags);
    case "takeover": {
      const from = typeof flags.from === "string" ? flags.from : undefined;
      const t = await (await mod.sessionRef()).refToId(positional[0], (c) => (providerExplicit ? c.provider === providerId : c.provider === "claude" || c.provider === "codex") && (from === undefined || c.account === from), { provider: providerExplicit ? providerId : undefined, account: from });
      return (await mod.takeover()).cmdTakeover(t.provider ?? providerId, providerExplicit || t.provider !== undefined, t.id, from === undefined && t.account ? { ...flags, from: t.account } : flags);
    }
    case "rebind": return (await mod.rebind()).cmdRebind(providerId, providerExplicit, positional[0], flags);
    case "web": return (await mod.desktop()).cmdWeb(positional[0]);
    case "sign-in-browser": return (await mod.desktop()).cmdSignInBrowser(positional[0], flags);
    case "remove": case "rm": return (await mod.profiles()).cmdRemove(providerId, positional[0], !!flags.force, !!flags.yes);
    case "logout": return (await mod.profiles()).cmdLogout(providerId, positional[0], !!flags.yes);
    case "shellenv":
      return positional[0] === "install"
        ? (await mod.system()).cmdShellenv(flags.shell as string | undefined, "install", !!flags.json)
        : (await mod.system()).cmdShellenv((flags.shell as string) ?? positional[0]);
    case "service": return (await mod.service()).cmdService(positional[0]);
    case "usage": return (await mod.usage()).cmdUsageHistory(providerId, positional[0], flags);
    case "tooling":
      if (positional[0] === "install" || positional[0] === "upgrade") {
        return (await mod.system()).cmdToolingAction(positional[0], positional[1]);
      }
      if (positional[0] === "notes") return (await mod.system()).cmdToolingNotes(positional[1], flags);
      if (positional[0] !== undefined) {
        die(`usage: agent-nexus tooling [install|upgrade <${(await mod.tooling()).TOOL_IDS.join("|")}>] [notes [<tool>]] [--json]`);
      }
      return (await mod.system()).cmdTooling(!!flags.json);
    case "doctor": return process.exit(await (await mod.doctor()).runDoctor(!!flags.json));
    case "beside-switch": return (await mod.otherProduct()).cmdBesideSwitch(!!flags.json);
    case "accounts": return (await mod.accounts()).cmdAccounts(positional[0], flags, positional.slice(1), providerId);
    // Loaded on use: the mail clients pull in tls, net and http, which every other command would pay for at start.
    case "mail": return (await import("./commands/mail.js")).cmdMail(positional[0], positional.slice(1), flags);
    case "auth-status": return (await mod.usage()).cmdAuthStatus(providerExplicit ? providerId : undefined, !!flags.json);
    case "activity": return (await mod.settings()).cmdActivity(flags);
    case "picks": return (await mod.routing()).cmdPicks(flags);
    case "limits": return (await mod.link()).cmdLimits(providerExplicit ? providerId : undefined, flags);
    case "switch": return (await mod.link()).cmdSwitch(positional[0], positional.slice(1), flags);
    case "sign-in-request": return (await import("./commands/sign-in-request.js")).cmdSignInRequest(positional[0], positional.slice(1), flags);
    case "resume-request": return (await import("./commands/resume-request.js")).cmdResumeRequest(positional[0], flags);
    case "link": return (await mod.link()).cmdLink(positional[0], !!flags.json, positional[1]);
    case "pace": return (await mod.link()).cmdPace(positional[0], !!flags.json);
    case "protection": return (await mod.usage()).cmdProtection(positional[0], positional.slice(1), flags);
    case "pool": case "pools": return (await mod.routing()).cmdPool(positional[0], positional.slice(1), flags);
    case "capacity": return (await mod.capacity()).cmdCapacity(positional[0], positional.slice(1), flags);
    case "swarm": case "swarms": return (await mod.swarm()).cmdSwarm(positional[0], positional[1], flags, undefined, undefined, undefined, positional.slice(2));
    case "crowd": return (await mod.crowd()).cmdCrowd(positional[0], positional[1], flags, rest);
    case "gui-settings": return (await mod.settings()).cmdGuiSettings(positional[0], positional.slice(1), flags);
    case "debug-log": return (await mod.debugLog()).cmdDebugLog(positional[0], positional.slice(1), flags);
    case "privacy": return (await mod.privacy()).cmdPrivacy(positional[0], flags);
    case "space": return (await mod.space()).cmdSpace(positional, flags);
    case "environment": return (await mod.environment()).cmdEnvironment(rest);
    case "help": case "--help": case "-h": return (await mod.help()).usage();
    // A bare `agent-nexus` (no command) launches the GUI; an unknown command
    // still prints usage and exits non-zero.
    default:
      if (cmd === undefined) return (await mod.system()).cmdGui();
      (await mod.help()).usage();
      // exitCode, not exit(): the usage text is larger than a pipe buffer, and
      // exit() would drop the part still queued for a piped stdout.
      process.exitCode = 1;
      return;
  }
}

main().catch((err) => die(String(err?.message ?? err)));
