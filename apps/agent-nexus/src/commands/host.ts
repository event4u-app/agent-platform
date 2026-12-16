/**
 * `agent-nexus host start|list|end` — sessions that keep running when the
 * window closes (src/host/tmux-host.ts). A `claude` or `codex` typed in the user's
 * own terminal is hosted too while `terminal-sync` is on (src/commands/launch.ts).
 */

import { sessionAgentConfigEnv } from "../agent-config-root.js";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import { openSettingsFile, readOpenSettings, realEnv } from "../open-in.js";
import { liveSessions } from "../api.js";
import { codexProfilesWithSession } from "../login-keepalive.js";
import { configDir, die, listProfiles, readBinaryPath, requireProfile, ROOT } from "../profiles.js";
import { provider, type ProviderId } from "../providers.js";
import { readRemote, remoteControlArgs } from "../remote.js";
import { adopt, AdoptRefused, withAdoptLock, type AdoptDeps } from "../host/adopt.js";
import { HostUnavailable, ProgramStarted, STALE_READ_ONLY_MS, TmuxHost, hostingMode, type HostedSession } from "../host/tmux-host.js";
import { InputLeases } from "../host/lease.js";
import { interruptExit, interruptHere, interruptHosted, type InterruptResult } from "../host/interrupt.js";
import { codexSessionMeta, listSessions, locateCodexSession, locateSession, readSessionHeader } from "../sessions.js";
import { stopBetweenTurns } from "./takeover.js";
import { turnInFlight } from "../telemetry.js";
import { commandPlan, terminalName } from "../terminals.js";
import { routedStart } from "./routing.js";
import { askedTree, choiceArgs, placeStart, removeWorktree, treeOptions, type MadeWorktree } from "../start-choice.js";
import { sessionsSharing, sharedLine } from "./worktree-default.js";
import { selfCommand, syncClaudeProfile } from "./shared.js";
import { promptArgs } from "../swarm-plan.js";
import { hasClaudeTranscript, resumeArgs } from "./view.js";
import { ceilingHere, codexConfigMode, codexModeArgs, heldBelowOwn, keepModeArgs, startModeArgs } from "../start-mode.js";
import { findTranscript, lastPermissionMode, settingsDefaultMode } from "../bridge/permission-mode.js";
import { endRefusal } from "../vendor/agent-core/index.js";
import { reachMembers, resolveStart, startReach } from "../project-resolve.js";
import { ownReach } from "../continuation-reach.js";
import { startTrees, treeReach, type StartTrees } from "../tree-set.js";
import { resolveTaskFolder } from "../task-folder.js";
import { ProjectError, readProjects, type Project } from "../projects.js";
import { PUBLIC_LEG_SETTING, readPublicLeg, removeSessionBrowser, sessionBrowserArgs, STALE_SESSION_BROWSER_MS, sweepSessionBrowsers } from "../agent-seat-session.js";

const HOST_USAGE = "agent-nexus host start [profile] [--provider P] [--cwd DIR | --project P [--repo R] | --repo R] [--reach R]… [--model M] [--effort E] [--advisor M] [--worktree [--base fresh|here] [--name N] | --no-worktree] [--prompt TEXT] [--permission-mode M] [--read-only] [--remote-control] [--title T] [--parent-swarm ID [--parent-label T]] | list [--json] | attach <session> [--new-window] | adopt <session> [--stop-source] [--force] [--json] | respawn <session> [--model M] [--effort E] | interrupt <session> [--json] | end <session|@window> [--yes]";

const HOST_HELP = `usage: ${HOST_USAGE}

Sessions hosted in Agent Nexus's own tmux server keep running when the window closes. Needs tmux.

  agent-nexus host start [profile] [--provider P] [--cwd DIR]   start one; without a profile, on the account a plain start picks for the folder
      --project P             in a stored project: its main repository (or start folder) unless --repo names another member;
                              inside a member folder the project is found without it. A folder in several projects
                              or a main repository that is gone stops the start (agent-nexus project resolve shows why)
      --repo R                the member to start in (with --project), or the folder (without)
      --reach R               also reach that project member (Claude, Antigravity; repeatable): readable and writable,
                              passed as --add-dir and again on every restart; Codex and a start in no project are refused
      --model M --effort E    the model and thinking level, as for run
      --advisor M             a second model that advises the main one (Claude only; refused for a tool without it)
      --worktree              in a new git worktree of the folder (taken back when the start fails before the agent runs and nothing is in it)
      --no-worktree           in the folder itself; neither flag: the repository's worktree-default decides
      --prompt TEXT           the first prompt, handed to the tool as it starts
      --permission-mode M     Claude's permission mode (plan, default, acceptEdits, auto, dontAsk, bypassPermissions);
                              never above the mode of the session that runs this start, read from that session itself.
                              That session is found from the Nexus pane the start runs in, or a claude/codex process
                              above it; under it a Claude or Codex start is always pinned at or below that mode.
                              A process that strips its environment and runs outside every pane and agent process
                              cannot be told from the person, and gets no limit
      --read-only             it cannot write (a swarm's judge): plan mode, and for Claude its own settings file that denies
                              Write, Edit and NotebookEdit and keeps Bash in a sandbox that may not write the folder, with
                              no MCP server; Codex runs in its read-only sandbox. Antigravity is refused; so is another
                              --permission-mode. The file goes at host end (or the next start, once its session is gone)
      --remote-control        Claude Remote Control for this session; --title T names it
  agent-nexus host list [--json]              the hosted sessions, and windows it has no record of (unregistered)
  agent-nexus host attach <session>           join it in this terminal; detaching leaves it running
  agent-nexus host attach <session> --new-window   join it in a new window of the terminal set with open-terminal (Warp cannot run a command, so Terminal opens instead)
  agent-nexus host adopt <session> [--stop-source] [--force]   take over a Claude or Codex session from your own terminal, on the same account; one take-over per session at a time
      --stop-source           end a Claude source between turns first
      --force                 go past a running program that may be another session; never one that names this session
  agent-nexus host respawn <session> [--model M] [--effort E]   restart it in place on another model or thinking level, between turns (Claude)
  agent-nexus host interrupt <session> [--json]   stop its running turn (Esc, Claude and Codex), keeping the session;
                              refused between turns, at an open prompt (answer it in its window) and while someone else types there.
                              Exit 0 when Esc was pressed, 1 when refused
  agent-nexus host end <session> [--yes]      stop it, after asking; its transcript stays
  agent-nexus host end <@window> [--yes]      stop an unregistered window`;

export async function cmdHost(providerId: ProviderId, sub: string | undefined, arg: string | undefined, flags: Record<string, string | boolean>, reachPicks: readonly string[] = []): Promise<void> {
  if (flags.help === true || sub === "-h" || sub === "help") {
    console.log(HOST_HELP);
    return;
  }
  const action = sub ?? "list";
  if (action === "parked") {
    // The program of a hosted window while its conversation is open in the chat view.
    console.log(`\n  This session is open in the chat view of Agent Nexus.\n  It comes back here when the chat closes, or switch with [Terminal] in the session bar.\n`);
    setInterval(() => {}, 1 << 30);
    return;
  }
  if (!["start", "list", "end", "attach", "respawn", "adopt", "interrupt"].includes(action)) die(`usage: ${HOST_USAGE}`);
  if (reachPicks.length && action !== "start") die(`--reach is for host start; a hosted session keeps the reach it started with`);
  const mode = hostingMode(process.platform, TmuxHost.available());
  if (action === "list" && flags.json && mode === "ephemeral") {
    console.log(JSON.stringify({ mode, hosted: [], legacy: [], unregistered: [] }));
    return;
  }
  if (action === "interrupt") return interruptCommand(mode, arg, flags.json === true);
  if (mode === "ephemeral") {
    die(process.platform === "win32"
      ? "hosting needs tmux, which Windows does not have: a session started in the app there is ephemeral and ends when the app closes"
      : "hosting needs tmux (macOS: brew install tmux · Debian/Ubuntu: apt install tmux); without it a session started in the app is ephemeral");
  }
  const host = new TmuxHost(ROOT);
  try {
    if (action === "start") {
      // Antigravity is terminal-only: it runs hosted, but AS cannot read its sessions yet.
      if (providerId !== "claude" && providerId !== "codex" && providerId !== "antigravity") die(`hosting supports claude, codex and antigravity`);
      // Swarm 4.5: a judge that cannot write. Only Claude (its settings and sandbox) and Codex (its sandbox) can be held to it.
      const readOnly = flags["read-only"] === true;
      if (readOnly && providerId !== "claude" && providerId !== "codex") die(`${providerId} cannot be started read-only: nothing keeps it from writing`);
      if (readOnly && typeof flags["permission-mode"] === "string" && flags["permission-mode"] !== "plan") die(`--read-only runs in plan mode; --permission-mode ${flags["permission-mode"]} cannot go with it`);
      // Projects (2.2): the same resolution as `run`; an ambiguous folder or a missing main repository stops here.
      let asked: string;
      let inProject: Project | null = null;
      // Further members this start reaches (2.3, J6); the tool gets `--add-dir` for them from the recorded reach.
      let reachExtra: string[] = [];
      try {
        if (typeof flags.repo === "string" && typeof flags.cwd === "string") die("--repo and --cwd both name the folder: give one");
        const t = resolveStart({ ...(typeof flags.project === "string" ? { project: flags.project } : {}), ...(typeof flags.repo === "string" ? { repo: flags.repo } : {}), ...(typeof flags.cwd === "string" ? { cwd: flags.cwd } : {}) }, readProjects().projects);
        asked = t.cwd;
        inProject = t.project;
        reachExtra = reachMembers(t, reachPicks, providerId);
      } catch (e) {
        if (e instanceof ProjectError) die(`${e.code}: ${e.message}`);
        throw e;
      }
      if (!fs.existsSync(asked) || !fs.statSync(asked).isDirectory()) die(`no such folder: ${asked}`);
      let wanted: boolean | undefined;
      try {
        wanted = askedTree(flags);
        treeOptions(flags);
      } catch (e) {
        die((e as Error).message);
      }
      // No account named: the same routing, folder rules and guard as a plain start.
      const profile = arg ? requireProfile(providerId, arg, "host start") : routedStart(providerId, asked);
      const bin = readBinaryPath(providerId) ?? provider(providerId).binary;
      let choice: string[] = [];
      try {
        choice = choiceArgs(providerId, { ...(typeof flags.model === "string" ? { model: flags.model } : {}), ...(typeof flags.effort === "string" ? { effort: flags.effort } : {}), ...(typeof flags.advisor === "string" ? { advisor: flags.advisor } : {}) });
      } catch (e) {
        die((e as Error).message);
      }
      // The followed profile's settings are copied in before the mode is read, so the check sees what the start would get.
      if (providerId === "claude") syncClaudeProfile(configDir(providerId, profile));
      // 4.8: never above the starter's mode, rechecked here from the starter's own record (src/start-mode.ts).
      // Under a ceiling the mode is pinned on the command line, so no settings file can lift it afterwards.
      let modeArgs: string[] = [];
      try {
        const own = () => (providerId === "codex" ? codexConfigMode(configDir(providerId, profile)) : providerId === "claude" ? settingsDefaultMode(configDir(providerId, profile)) : null);
        // Plan is the lowest mode: under any starter's ceiling.
        modeArgs = readOnly ? (providerId === "codex" ? codexModeArgs("plan") : ["--permission-mode", "plan"]) : startModeArgs(providerId, typeof flags["permission-mode"] === "string" ? flags["permission-mode"] : undefined, ceilingHere(), own);
      } catch (e) {
        die((e as Error).message);
      }
      // A swarm member names its swarm as its head (lineage contract, swarm roadmap 2.4); checked before anything is made.
      let lineageEnv: Record<string, string> = {};
      try {
        lineageEnv = swarmLineageEnv(flags);
      } catch (e) {
        die((e as Error).message);
      }
      // R1: Claude Remote Control when asked for this session or on for the account (off by default).
      // A first prompt (a swarm's task) goes last, as the tool's positional prompt.
      const first = typeof flags.prompt === "string" ? promptArgs(flags.prompt) : [];
      // The account is routed by the folder asked for; the worktree is made last, and taken back when the start fails.
      let made: MadeWorktree | null = null;
      let trees: StartTrees | null = null;
      const reachBefore = startReach({ project: inProject }, asked, reachExtra);
      // Where it works (ADR-012 3): as asked, else the repository default (src/start-choice.ts `placeStart`).
      const placed = placeStart(asked, wanted);
      try {
        if (placed.tree) {
          // The tree is named after the task: the title asked for, else the first prompt.
          const task = typeof flags.title === "string" ? flags.title : typeof flags.prompt === "string" ? flags.prompt : undefined;
          // J8: a start that reaches several checkouts gets a tree in each (one name), the start tree first.
          trees = startTrees(asked, providerId, { ...treeOptions(flags), ...(task !== undefined ? { task } : {}) }, reachBefore?.reach, { taskFolder: resolveTaskFolder });
          made = trees.start;
          for (const l of trees.lines) console.error(l);
        }
      } catch (e) {
        die((e as Error).message);
      }
      if (!placed.tree && placed.why !== "not-git") {
        // Said at the start (G7): another live session in this checkout is named, and a tree offered; never refused.
        const line = sharedLine(sessionsSharing(asked));
        if (line) console.error(line);
      }
      const cwd = made?.cwd ?? asked;
      // 3.2 (road-to-a-browser-the-agent-enters-by-its-own-door): the public leg's browser tool, when
      // `browser.publicLeg` names one (default off). Only Claude takes a per-session MCP file
      // (`--mcp-config`); Codex and Antigravity get nothing. Never a global host file; the folder
      // goes at `host end`, and folders of sessions the registry no longer knows go here.
      // Written last, after the worktree, so nothing before the session registers can leave it behind (a
      // failed start below takes it back).
      const liveIds = new Set(host.list().map((h) => h.sessionId));
      sweepSessionBrowsers(ROOT, liveIds, STALE_SESSION_BROWSER_MS);
      // Read-only settings files (swarm 4.5) of sessions the registry no longer knows go here too.
      host.sweepReadOnlySettings(liveIds, STALE_READ_ONLY_MS);
      // A read-only session gets no browser tool: it would be an MCP server the judge was not meant to have.
      const browserTool = providerId === "claude" && !readOnly ? readPublicLeg(path.join(ROOT, PUBLIC_LEG_SETTING)) : null;
      const browserSessionId = browserTool ? crypto.randomUUID() : undefined;
      let browserArgs: string[] = [];
      if (browserSessionId) {
        try {
          browserArgs = sessionBrowserArgs({ provider: providerId, root: ROOT, sessionId: browserSessionId, tool: browserTool, account: profile }).args;
        } catch (e) {
          // Refused (or not writable): its folder and any tree made for this start are taken back.
          removeSessionBrowser(ROOT, browserSessionId);
          for (const t of trees?.made ?? (made ? [made] : [])) {
            const back = removeWorktree(t);
            if (!back.removed) console.error(`Kept the tree ${t.dir} on ${t.branch} (${back.why}).`);
            else if (back.left) console.error(`Removed the tree ${t.dir}, but ${back.left}.`);
          }
          die((e as Error).message);
        }
      }
      const args = [...remoteControlArgs(providerId, profile, flags["remote-control"] === true, typeof flags.title === "string" ? flags.title : path.basename(asked), readRemote()), ...choice, ...modeArgs, ...browserArgs, ...first];
      let s;
      try {
        const reach = trees ? treeReach(reachBefore, trees) : startReach({ project: inProject }, cwd, reachExtra);
        s = host.start({ provider: providerId, account: profile, configDir: configDir(providerId, profile), cwd, bin, env: { ...sessionAgentConfigEnv(providerId, profile), ...lineageEnv }, ...(args.length ? { args } : {}), ...(reach ? { reach } : {}), ...(browserSessionId ? { sessionId: browserSessionId } : {}), ...(readOnly ? { readOnly: true } : {}) }, selfCommand());
      } catch (e) {
        // Taken back when the program never ran; a started one keeps it until its end or the next sweep.
        if (browserSessionId && !(e instanceof ProgramStarted)) removeSessionBrowser(ROOT, browserSessionId);
        // Taken back only when the agent never ran in it and nothing is in it; otherwise it stays, and is named.
        for (const t of trees?.made ?? (made ? [made] : [])) {
          const back = e instanceof ProgramStarted ? { removed: false as const, why: "the agent started in it" } : removeWorktree(t);
          if (!back.removed) console.error(`Kept the tree ${t.dir} on ${t.branch} (${back.why}).`);
          else if (back.left) console.error(`Removed the tree ${t.dir}, but ${back.left}.`);
        }
        throw e;
      }
      if (flags.json) console.log(JSON.stringify(s));
      else console.log(`Started ${s.key} in ${cwd}. It keeps running when you close the window; end it with: agent-nexus host end ${s.key}`);
      return;
    }
    if (action === "attach") {
      if (!arg) die("usage: agent-nexus host attach <session> [--new-window]");
      if (flags["new-window"]) {
        // From the app: the user's own terminal joins the same tmux session, so
        // typing there and in Agent Nexus reaches the same agent.
        const cur = host.list().find((x) => x.key === arg);
        if (!cur) die(`no hosted session ${arg}`);
        const line = attachLine(selfCommand(), arg);
        const c = commandPlan(readOpenSettings(openSettingsFile(ROOT)).terminal, cur.cwd, line, realEnv);
        if (!c || spawnSync(c.plan.program, c.plan.args, { stdio: "ignore" }).status !== 0) die(`no terminal could be opened; run this in yours:\n  ${line}`);
        console.log(`Attached ${arg} in a new ${terminalName(c.id)} window. Closing that window leaves the session running.`);
        return;
      }
      // Detaching (or closing the terminal) removes only this view.
      const argv = host.view(arg, `cli${process.pid}`);
      const r = spawnSync(argv[0], argv.slice(1), { stdio: "inherit" });
      process.exitCode = r.status ?? 0;
      return;
    }
    if (action === "adopt") {
      // "Take over here": the session from the user's own terminal continues in
      // a hosted window on the same account (src/host/adopt.ts).
      if (!arg) die("usage: agent-nexus host adopt <provider/account/session> [--stop-source] [--force] [--json]");
      let s: HostedSession;
      try {
        s = withAdoptLock(path.join(ROOT, "host", "adopt"), arg, () => adopt(adoptDeps(host), arg, { stopSource: flags["stop-source"] === true, force: flags.force === true }));
      } catch (e) {
        if (e instanceof AdoptRefused) die(e.message);
        throw e;
      }
      if (flags.json) console.log(JSON.stringify(s));
      else console.log(`${s.key} runs in Agent Nexus now, in ${s.cwd}. Join it from a terminal with: agent-nexus host attach ${s.key}`);
      return;
    }
    if (action === "respawn") {
      // Next-turn model and thinking (spike S8): restart the window on the same
      // session between turns. Typing /model or /effort would change the
      // account's defaults for every new session, so that is never done.
      const cur = arg ? host.list().find((x) => x.key === arg) : undefined;
      if (!cur) die("usage: agent-nexus host respawn <session> [--model M] [--effort E]");
      if (cur.provider !== "claude") die("model and thinking changes are for hosted Claude sessions");
      const cfg = configDir("claude", cur.account);
      const rows = listSessions(cfg, 50);
      const row = rows.find((r) => r.sessionId === cur.sessionId);
      if (row?.file && !flags.force && turnInFlight(row.file, Date.now(), 15_000)) die(`a turn is running in ${cur.key}; the change applies from the next turn — try again when it ends, or pass --force`);
      // Before its first turn there is nothing to resume: the program starts again under its id.
      // The session's own browser tool file (3.2) comes back with it: TmuxHost.respawn adds it.
      // 4.8: it comes back in its own recorded mode (before its first turn, the one its start pinned), never above
      // what restarted it (src/start-mode.ts `keepModeArgs`), pinned on the command line before anything restarts;
      // the caller's flags carry no mode.
      const recorded = lastPermissionMode(findTranscript(cfg, cur.sessionId));
      const started = cur.startMode ?? null;
      const ceiling = ceilingHere();
      const modeArgs = keepModeArgs("claude", recorded, ceiling, () => settingsDefaultMode(cfg), started);
      const held = heldBelowOwn(cur.key, recorded ?? started ?? settingsDefaultMode(cfg), ceiling);
      if (held) console.error(held);
      const args = [...modeArgs, ...resumeArgs("claude", cur.sessionId, hasClaudeTranscript(cfg, cur.sessionId)), ...(cur.remoteControl ? ["--remote-control", cur.remoteControl] : [])];
      if (typeof flags.model === "string") args.push("--model", flags.model);
      if (typeof flags.effort === "string") args.push("--effort", flags.effort);
      const moved = host.respawn(cur.key, { provider: "claude", account: cur.account, configDir: cfg, cwd: cur.cwd, bin: readBinaryPath("claude") ?? provider("claude").binary, args }, selfCommand());
      console.log(`Restarted ${moved.key}${flags.model ? ` on ${flags.model}` : ""}${flags.effort ? ` with ${flags.effort} thinking` : ""}; its next turn reads the history again.`);
      return;
    }
    if (action === "end") {
      if (!arg) die("usage: agent-nexus host end <session> [--yes]");
      // A window the registry does not know (host list: unregistered) is ended by its window id.
      if (/^@\d+$/.test(arg)) {
        const known = host.list().find((s) => s.window === arg);
        if (known) die(`${arg} is the window of ${known.key}; end it with: agent-nexus host end ${known.key}`);
        if (!host.unregistered().some((w) => w.window === arg)) die(`no unregistered window ${arg} (see agent-nexus host list)`);
        if (!flags.yes && !(await confirm(`End window ${arg}? The program in it stops. [y/N] `))) {
          console.log("Not ended.");
          return;
        }
        if (!host.endUnregistered(arg)) die(`tmux could not end window ${arg}`);
        console.log(`Ended window ${arg}.`);
        return;
      }
      const refused = endRefusal(arg, host.list().map((s) => s.key));
      if (refused) die(refused);
      if (!flags.yes && !(await confirm(`End ${arg}? The program in it stops; its transcript stays. [y/N] `))) {
        console.log("Not ended.");
        return;
      }
      host.end(arg);
      console.log(`Ended ${arg}.`);
      return;
    }
    const rows = host.list();
    const legacy = host.legacy();
    // Separate from `hosted`: a reader of hosted sessions never meets a row without a key.
    const unregistered = host.unregistered();
    if (flags.json) {
      console.log(JSON.stringify({ mode, hosted: rows, legacy, unregistered }));
      return;
    }
    if (rows.length === 0 && legacy.length === 0 && unregistered.length === 0) console.log("No hosted sessions.");
    for (const r of rows) console.log(`${r.alive ? "*" : " "} ${r.key}  ${r.cwd}  since ${r.startedAt}`);
    for (const u of unregistered) console.log(`${u.alive ? "*" : " "} ${u.window} ${u.name}  ${u.cwd}  (unregistered: Agent Nexus has no record of it; end it with: ${u.end})`);
    for (const l of legacy) console.log(`  ${l.name}  (2.x tmux session of ${l.provider}/${l.profile}, read-only)`);
  } catch (err) {
    if (err instanceof HostUnavailable) die(err.message);
    throw err;
  }
}

/** `host interrupt`: one answer, in text or `--json`, and its exit code; never throws for a refusal. */
function interruptCommand(mode: ReturnType<typeof hostingMode>, key: string | undefined, json: boolean): void {
  if (!key) die("usage: agent-nexus host interrupt <session> [--json]");
  const r: InterruptResult = interruptHere(mode, key, () => interruptOrDie(key));
  if (json) console.log(JSON.stringify(r));
  else if (r.status === "refused") console.error(`Refused: ${r.reason}.`);
  else console.log(`${r.reason[0]!.toUpperCase()}${r.reason.slice(1)}.`);
  process.exitCode = interruptExit(r.status);
}

function interruptOrDie(key: string): InterruptResult {
  try {
    return interruptHosted(new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" });
  } catch (err) {
    if (err instanceof HostUnavailable) die(err.message);
    throw err;
  }
}

/** The real world behind `adopt`: the accounts, transcripts and programs on this machine. */
function adoptDeps(host: TmuxHost): AdoptDeps {
  return {
    accounts: (p) => listProfiles(p),
    hosted: () => new Set(host.list().filter((h) => h.alive).map((h) => h.key)),
    locate: (p, account, id) => {
      const cfg = configDir(p, account);
      if (p === "claude") {
        const loc = locateSession(cfg, id);
        return loc ? { cwd: readSessionHeader(loc.jsonl).cwd } : null;
      }
      const loc = locateCodexSession(cfg, id);
      return loc ? { cwd: codexSessionMeta(loc.rollout)?.cwd ?? null } : null;
    },
    folderExists: (dir) => fs.existsSync(dir),
    liveClaude: (account) => liveSessions(configDir("claude", account)),
    codexRunning: (account) => codexProfilesWithSession([account]).has(account),
    // 4.8: never above what started the take-over, read from the session's own record (src/start-mode.ts).
    modeArgs: (p, account, id) => {
      const cfg = configDir(p, account);
      const recorded = p === "claude" ? lastPermissionMode(findTranscript(cfg, id)) : null;
      // A session Nexus started before (and no longer hosts under this key) may still have its pinned start on record.
      const started = host.record(`${p}/${account}/${id}`)?.startMode ?? null;
      const own = () => (p === "codex" ? codexConfigMode(cfg) : settingsDefaultMode(cfg));
      const ceiling = ceilingHere();
      const args = keepModeArgs(p, recorded, ceiling, own, started);
      const held = heldBelowOwn(`${p}/${account}/${id}`, recorded ?? started ?? own(), ceiling);
      if (held) console.error(held);
      return args;
    },
    stop: stopBetweenTurns,
    start: (o) => {
      const cfg = configDir(o.provider, o.account);
      if (o.provider === "claude") syncClaudeProfile(cfg);
      // The session's own recorded reach comes with it: the host records it and passes it to the tool again (2.3).
      const reach = ownReach(o.provider, o.account, o.sessionId);
      return host.start({ provider: o.provider, account: o.account, configDir: cfg, cwd: o.cwd, bin: readBinaryPath(o.provider) ?? provider(o.provider).binary, env: sessionAgentConfigEnv(o.provider, o.account), sessionId: o.sessionId, args: o.args, ...(reach ? { reach } : {}) }, selfCommand());
    },
  };
}

/** The line a terminal runs to join hosted session `key` through `prefix` (this CLI). */
export function attachLine(prefix: string, key: string): string {
  return `${prefix} host attach '${key.replace(/'/g, "'\\''")}'`;
}

/** Ending is its own, confirmed action. Without a terminal to ask on, it needs --yes. */
async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) die("ending a hosted session needs --yes when there is no terminal to ask on");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer: string = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

const SWARM_ID = /^sw-[0-9]{8}-[0-9a-f]{6}$/;

/**
 * `--parent-swarm ID [--parent-label TEXT]` → the lineage contract's variables
 * (docs/lineage-contract.md): kind `swarm`, the swarm's id as the parent, so its
 * members group under one head. Throws on a malformed id. Pure.
 */
export function swarmLineageEnv(flags: Record<string, string | boolean>): Record<string, string> {
  const id = flags["parent-swarm"];
  if (id === undefined) return {};
  if (typeof id !== "string" || !SWARM_ID.test(id)) throw new Error("--parent-swarm takes a swarm id (sw-YYYYMMDD-xxxxxx)");
  const label = typeof flags["parent-label"] === "string" ? flags["parent-label"].replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) : "";
  return { AGENT_SWITCH_PARENT_SESSION: id, AGENT_SWITCH_PARENT_KIND: "swarm", ...(label ? { AGENT_SWITCH_PARENT_LABEL: label } : {}) };
}
