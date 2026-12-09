/**
 * Session inventory and lifecycle hooks: sessions (list, preview, rm, restore),
 * hooks, compact, alerts, and the internal __hook-event entry point.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { activeFor, configDir, die, listProfiles, readLinkAutoConnect, readPaceSuggest, requireProfile, readBinaryPath, ROOT } from "../profiles.js";
import { acLinkWired, chatHint, chatHookInstalled, setChatHook } from "../chat-hint.js";
import { guardHook, guardHooksInstalled, readGuard } from "../guard.js";
import { requestStore } from "../link/store.js";
import { ProviderId, provider, resolveBinary } from "../providers.js";
import { armForSession, armsFile, readArms } from "../rebind-arm.js";
import { liveSessionPids } from "../api.js";
import {
  SessionRow,
  assertValidSessionId,
  codexSessionCommand,
  deleteSession,
  listSessions,
  listCodexSessions,
  locateSession,
  locateCodexSession,
  markLive,
  openQuestion,
  pidCwd,
  restoreSession,
  sharedHistory,
  sweepTrash,
  trashedSessionExists,
} from "../sessions.js";
import { turnInFlight } from "../telemetry.js";
import { KEY_RE } from "../debug-log.js";
import { readPreview, type SessionPreview } from "../session-preview.js";
import { readLastReply } from "../timeline/last-reply.js";
import {
  installHooks,
  uninstallHooks,
  hooksInstalled,
  hooksNeedMigration,
  hookCommand,
  relayPath,
  readSettings,
  profileFromConfigDir,
  eventFile,
  readEvents,
  waitingSessions,
  lastHookCwd,
  hooksRecordSubagents,
  HookEventRecord,
} from "../hooks.js";
import { boardFields, marksFile } from "./workflows.js";
import { MarkMemo } from "../board-marks.js";
import { buildTree, childSource, childrenWithHooks, helperIndex, relationUnknown, subagentFacts, tempRoots, subagentsFromFiles, type Child, type TreeNode } from "../lineage.js";
import { runtimeState, type RuntimeState } from "../runtime-state.js";
import { gitFacts, gitFactsAsync, type GitFacts } from "../git-facts.js";
import { scanCheckouts, sessionCheckouts, type Checkout } from "../checkouts.js";
import { githubRepo, prCacheFile, prsForHead, readPrCache } from "../pr-facts.js";
import { Store, storeFile } from "../store/store.js";
import { countPinsOfPart, removePinsOfParts } from "../pins.js";
import { launchFields } from "./launches.js";
import { libraryFacts } from "./library.js";
import { clearedEdges, foldConversations, readClearedEdges } from "../conversation-edges.js";
import { conversationIndex, type ClearedEdge } from "../vendor/agent-core/index.js";
import { takeInHook } from "../hook-intake.js";
import { codexHomeTrust, codexHooksNeedMigration, installCodexHooks, readCodexHooks, uninstallCodexHooks, type CodexTrust } from "../codex-hooks.js";
import { readTelemetryConfig, writeTelemetryConfig } from "../notify.js";
import { readTmuxRegistry, sendKeysArgs, tmuxSessionName } from "../tmux.js";
import { TmuxHost, type HostedRow } from "../host/tmux-host.js";
import { matchHostedRows, programStatusFile, readProgramStatus } from "../program-status.js";
import { rolloutOfWindow } from "../host/codex-window.js";
import { InputLeases, LeaseHeld, TypeFailed } from "../host/lease.js";
import { SessionWaits, waitGate } from "./continue.js";
import { cacheForRow, contextForRow, desktopScan, formatContext } from "./shared.js";
import { compactCacheLine, formatCache } from "../cache-words.js";
import { loadProjects } from "../projects.js";
import { resolveRoot } from "../project-resolve.js";
import { sessionBrowserFacts } from "../agent-seat-session.js";
import { agentSeatOf } from "../agent-seat.js";

/** Relative age like "3m" / "2h" / "5d" for the sessions table. */
function ageOf(mtimeMs: number): string {
  const s = Math.max(0, Math.round((Date.now() - mtimeMs) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

/**
 * `agent-nexus hooks install|uninstall|status [profile] [--provider codex]` —
 * manage the lifecycle push hooks. Claude: our entries in each profile's
 * settings.json — additive, marker-keyed, idempotent, share-aware
 * (settings.json may be a shared, fork-prone link — after an edit the user
 * should run `share sync`). Codex: our groups in each account's
 * `$CODEX_HOME/hooks.json`, which run once the user approved them in Codex.
 */
/** `agent-nexus hooks chat on|off|status [profile]` — the opt-in prompt hook
 *  that tells the conversation about an open switch request (chat-hint.ts). */
function cmdChatHook(action: string | undefined, name?: string): void {
  const a = action ?? "status";
  if (!["on", "off", "status"].includes(a)) die("usage: agent-nexus hooks chat on|off|status [profile]");
  const profiles = name ? [requireProfile("claude", name, "hooks")] : listProfiles("claude");
  if (profiles.length === 0) die("no claude profiles");
  let changed = false;
  for (const p of profiles) {
    const cfg = configDir("claude", p);
    if (a === "status") {
      console.log(`claude/${p}: chat hint ${chatHookInstalled(readSettings(cfg)) ? "on" : "off"}`);
      continue;
    }
    const res = setChatHook(cfg, a === "on");
    console.log(`claude/${p}: chat hint ${a} ${res.changed ? "done" : "(no change)"}`);
    changed ||= res.changed;
  }
  if (changed) console.log("\nsettings.json changed. If you use `share on`, run `agent-nexus share sync` so the edit propagates and the link is restored.");
}

/** Claude Code's `UserPromptSubmit` hook: one line of context when an open
 *  switch request names this session. Prints nothing and exits 0 on any error. */
export function cmdChatHint(): void {
  try {
    const o = JSON.parse(fs.readFileSync(0, "utf8"));
    const cfg = process.env.CLAUDE_CONFIG_DIR;
    if (!cfg || typeof o?.session_id !== "string") return;
    const who = profileFromConfigDir(cfg, ROOT);
    if (!who || who.provider !== "claude") return;
    const cwd = typeof o.cwd === "string" ? o.cwd : null;
    const line = chatHint({
      session: `claude/${who.profile}/${o.session_id}`,
      requests: requestStore().list(),
      linkConnected: readLinkAutoConnect() && acLinkWired(cfg, cwd),
      paceOn: readPaceSuggest(),
      now: Date.now(),
    });
    if (line) process.stdout.write(line + "\n");
  } catch {
    // never block a prompt
  }
}

/** Claude's guard hook (guard.ts): reached only while the profile's guard file
 *  exists. Any failure lets the prompt or tool through: the brake never wedges a session. */
export function cmdBrakeHook(): void {
  try {
    const payload = JSON.parse(fs.readFileSync(0, "utf8"));
    const cfg = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    const { stdout } = guardHook(cfg, payload);
    if (stdout) process.stdout.write(stdout + "\n");
  } catch {
    // let it through
  }
}

export function cmdHooks(sub?: string, name?: string, providerId: ProviderId = "claude", extra?: string): void {
  if (sub === "chat") return cmdChatHook(name, extra);
  const action = sub ?? "status";
  if (action === "relay") return cmdHooksRelay(name);
  if (!["install", "uninstall", "status"].includes(action)) {
    die("usage: agent-nexus hooks install|uninstall|status [profile] [--provider claude|codex] · hooks relay <as-hook binary>|off · hooks chat on|off|status [profile]");
  }
  if (providerId === "codex") return cmdCodexHooks(action, name);
  if (providerId !== "claude") die(`hooks supports claude and codex (not ${providerId})`);
  const profiles = name ? [requireProfile("claude", name, "hooks")] : listProfiles("claude");
  if (profiles.length === 0) die("no claude profiles");

  let sharedWarn = false;
  const relay = relayPath(ROOT);
  for (const p of profiles) {
    const cfg = configDir("claude", p);
    if (action === "status") {
      const settings = readSettings(cfg);
      // An install from ≤ 2.11 held every turn until the hook exited; bring it
      // to the non-blocking shape on sight. Only our own entries change.
      if (hooksNeedMigration(settings, hookCommand("agent-nexus", relay))) {
        try {
          installHooks(cfg, "agent-nexus", relay);
        } catch (e) {
          console.log(`claude/${p}: not migrated — ${(e as Error).message}`);
          process.exitCode = 1;
          continue;
        }
        console.log(`claude/${p}: installed (migrated to ${relay ? "the as-hook relay" : "non-blocking hooks"})`);
        sharedWarn = true;
        continue;
      }
      console.log(`claude/${p}: ${hooksInstalled(settings) ? "installed" : "not installed"}`);
      continue;
    }
    let res: { changed: boolean };
    try {
      res = action === "install" ? installHooks(cfg, "agent-nexus", relay) : uninstallHooks(cfg);
    } catch (e) {
      console.log(`claude/${p}: ${action} refused — ${(e as Error).message}`);
      process.exitCode = 1;
      continue;
    }
    console.log(`claude/${p}: ${action} ${res.changed ? "done" : "(no change)"}`);
    if (res.changed) sharedWarn = true;
  }
  if (sharedWarn) {
    console.log(
      "\nsettings.json changed. If you use `share on`, run `agent-nexus share sync` so the edit propagates and the link is restored.",
    );
  }
}

const CODEX_TRUST_TEXT: Record<CodexTrust, string> = {
  approved: "installed, approved in Codex",
  awaiting: "installed, not approved yet — start `codex` once for this account and choose \"Trust all and continue\" (or review them)",
  changed: "installed, changed since you approved it — Codex asks again at its next start",
  disabled: "installed, switched off in Codex",
};

function cmdCodexHooks(action: string, name?: string): void {
  const profiles = name ? [requireProfile("codex", name, "hooks")] : listProfiles("codex");
  if (profiles.length === 0) die("no codex profiles");
  const relay = relayPath(ROOT);
  const command = hookCommand("agent-nexus", relay);
  let ask = false;
  for (const p of profiles) {
    const home = configDir("codex", p);
    if (action === "status") {
      // A relay that came or went since the install: follow it, as for Claude.
      if (codexHooksNeedMigration(readCodexHooks(home), command)) installCodexHooks(home, "agent-nexus", relay);
      const trust = codexHomeTrust(home);
      console.log(`codex/${p}: ${trust ? CODEX_TRUST_TEXT[trust] : "not installed"}`);
      continue;
    }
    const res = action === "install" ? installCodexHooks(home, "agent-nexus", relay) : uninstallCodexHooks(home);
    const trust = action === "install" ? codexHomeTrust(home) : null;
    console.log(`codex/${p}: ${action} ${res.changed ? "done" : "(no change)"}${trust ? ` · ${CODEX_TRUST_TEXT[trust]}` : ""}`);
    if (trust && trust !== "approved") ask = true;
  }
  if (ask) console.log("\nCodex runs a hook only after you approved it. Agent Nexus never approves hooks for you.");
}

/**
 * Git facts for a session, from the folder it works in now: the newest hook
 * (start or turn end), else the live process's folder, else the transcript's
 * first folder — `cwdSource` says which. null outside a repo.
 */
export function gitFor(
  r: SessionRow,
  events: readonly HookEventRecord[],
  cwdOf: (pid: number) => string | null = pidCwd,
): (GitFacts & { cwd: string; cwdSource: "hook" | "process" | "transcript" }) | null {
  const hook = lastHookCwd(events, r.sessionId);
  const proc = !hook && r.pid ? cwdOf(r.pid) : null;
  const cwd = hook ?? proc ?? r.cwd;
  if (!cwd) return null;
  const facts = memoFacts(cwd);
  return facts ? { ...facts, cwd, cwdSource: hook ? "hook" : proc ? "process" : "transcript" } : null;
}

/** Many sessions share a folder: git is asked once per folder. */
const gitMemo = new Map<string, { facts: GitFacts | null; seenRound: number }>();
const gitMisses = new Set<string>();
let gitRound = 0;
let missPolicy: "sync" | "defer" = "sync";

/** "sync" (a CLI run, the default): a folder not yet asked runs git now.
 *  "defer" (the daemon): it answers null and is read by the next
 *  refreshGitMemo, so the event loop that answers the app never waits on git. */
export function setGitMissPolicy(p: "sync" | "defer"): void {
  missPolicy = p;
}

function memoFacts(cwd: string): GitFacts | null {
  const e = gitMemo.get(cwd);
  if (e) {
    e.seenRound = gitRound;
    return e.facts;
  }
  if (missPolicy === "defer") {
    gitMisses.add(cwd);
    return null;
  }
  const facts = gitFacts(cwd);
  gitMemo.set(cwd, { facts, seenRound: gitRound });
  return facts;
}

/** What the memo holds for `cwd` without blocking: its facts (null outside a repository), or undefined
 *  while a daemon miss waits for the next refresh. A CLI run reads git now. */
function memoPeek(cwd: string): GitFacts | null | undefined {
  if (gitMemo.has(cwd) || missPolicy === "sync") return memoFacts(cwd);
  gitMisses.add(cwd);
  return undefined;
}

/** A plain folder's checkouts, scanned once per folder per refresh round (projects 4.4). */
const scanMemo = new Map<string, { round: number; found: string[] }>();
function memoScan(root: string): string[] {
  const hit = scanMemo.get(root);
  if (hit && hit.round === gitRound) return hit.found;
  const found = scanCheckouts(root);
  scanMemo.set(root, { round: gitRound, found });
  return found;
}

/**
 * A row's `repositories` (road-to-projects-that-know-their-repositories 4.1, 4.4): each checkout its launch
 * reaches with that checkout's git facts — only when that is more than one checkout, or when the folder is no
 * repository but holds some. A one-repository row gets nothing, so it stays as it was. Git comes from the
 * memo, so the daemon never waits on it: while a reach root is not read yet the field waits a round.
 */
export function repositoriesField(cwd: string | null, git: GitFacts | null, reach: readonly string[] | null): { repositories?: (Checkout & { git: GitFacts | null })[] } {
  if (!cwd) return {};
  const roots = reach?.length ? reach : [cwd];
  if (git && roots.length < 2) return {};
  let pending = false;
  const toplevelOf = (dir: string) => {
    const f = memoPeek(dir);
    if (f === undefined) pending = true;
    return f?.toplevel ?? null;
  };
  const list = sessionCheckouts({ cwd, reach: roots }, { toplevelOf, scan: memoScan });
  if (pending || !(list.length > 1 || (git === null && list.length > 0))) return {};
  return { repositories: list.map((c) => ({ ...c, git: memoPeek(c.toplevel) ?? null })) };
}

/** Rounds a folder stays remembered after the last session that worked in it. */
export const GIT_MEMO_EVICT_ROUNDS = 30;
let gitRefresh: Promise<void> | null = null;

/**
 * Read git again for every remembered folder (or only the folders missed since
 * the last refresh), at most `concurrency` gits at a time, off the event loop.
 * A folder whose git gives no answer gets null, never its last facts: an old
 * HEAD could match an old merged PR and archive a session that moved on. The
 * daemon reads no untracked files, so `dirty`/`changed` count tracked changes
 * only there. A second call while one runs gets the running one.
 */
export function refreshGitMemo(
  opts: { onlyMisses?: boolean; concurrency?: number; signal?: AbortSignal; factsOf?: (cwd: string) => Promise<GitFacts | null> } = {},
): Promise<void> {
  if (gitRefresh) return gitRefresh;
  const factsOf = opts.factsOf ?? ((cwd: string) => gitFactsAsync(cwd, { untracked: "no", signal: opts.signal }));
  gitRefresh = (async () => {
    gitRound++;
    for (const [cwd, e] of gitMemo) if (gitRound - e.seenRound > GIT_MEMO_EVICT_ROUNDS) gitMemo.delete(cwd);
    for (const [root, e] of scanMemo) if (gitRound - e.round > GIT_MEMO_EVICT_ROUNDS) scanMemo.delete(root);
    const todo = [...new Set([...gitMisses, ...(opts.onlyMisses ? [] : gitMemo.keys())])];
    gitMisses.clear();
    let next = 0;
    const worker = async () => {
      while (next < todo.length && !opts.signal?.aborted) {
        const cwd = todo[next++];
        const facts = await factsOf(cwd);
        gitMemo.set(cwd, { facts, seenRound: gitMemo.get(cwd)?.seenRound ?? gitRound });
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, todo.length) }, worker));
  })().finally(() => {
    gitRefresh = null;
  });
  return gitRefresh;
}

/** Forget every folder's git facts. */
export function resetGitMemo(): void {
  gitMemo.clear();
  scanMemo.clear();
  gitMisses.clear();
}

/** Where helper runs (council seats, scripted `claude -p`) usually work. */
const TEMP_ROOTS = tempRoots(os.tmpdir(), (p) => fs.realpathSync.native(p));

/** Idle-guard window per provider (council #10): a Claude turn runs 15–60s, a
 *  Codex turn can be sub-second. In-flight = last transcript entry non-finalized
 *  AND younger than this. */
const IDLE_GUARD_MS: Record<string, number> = { claude: 15_000, codex: 5_000 };

/**
 * Why a `compact --clear` does not go ahead, or null. A clear is confirmed by
 * the app's dialog (`--confirmed`, road-to-a-window-that-keeps-its-conversation
 * 3.5) or by a CLI user's `--force`; only `--force` also overrides the idle
 * guard, so a confirmed clear never lands in a running turn. The words are
 * "Clear context": the window and its conversation stay. Pure.
 */
export function clearRefusal(flags: Record<string, string | boolean>): string | null {
  if (!flags.clear || flags.confirmed || flags.force) return null;
  return "Clear context: the agent starts again without what it has seen in this chat; the window keeps the conversation and its history stays on disk. Re-run with --confirmed (or --force) to clear it, or use /compact to keep a summary instead.";
}

/**
 * `agent-nexus compact <profile> [--clear [--confirmed]] [--dry-run] [--force] [--provider P]`
 * — type `/compact` (or `/clear`, gated) into the profile's agent-switch-MANAGED
 * tmux pane. MANAGED panes only (registry check); never a user's own terminal.
 * Refuses while a turn is in flight (idle guard) unless --force. Own-session.
 */
export function cmdCompact(providerId: ProviderId, name?: string, flags: Record<string, string | boolean> = {}): void {
  if (name?.includes("/")) return compactHosted(name, flags);
  if (providerId !== "claude" && providerId !== "codex") die(`compact supports claude and codex (not ${providerId})`);
  const profile = requireProfile(providerId, name, "compact");
  const clear = !!flags.clear;
  const dryRun = !!flags["dry-run"];
  const force = !!flags.force;
  const literal = clear ? "/clear" : "/compact";

  // 1. resolve the managed pane (profile-keyed; a profile has one managed name).
  const sess = tmuxSessionName(providerId, profile);
  const registry = readTmuxRegistry();
  if (!registry[sess]) {
    die(
      `no agent-switch-managed tmux pane for ${providerId}/${profile}.\n` +
        `We only ever type into panes we own. Start one with:  agent-nexus run ${profile} --tmux\n` +
        `Or run this yourself in the session's terminal:  ${literal}`,
    );
  }

  // 2. Clear context only when confirmed (no interactive confirm in a one-shot CLI).
  const refused = clearRefusal(flags);
  if (refused) die(refused);

  // 3. idle guard — never type into a running turn.
  const cfg = configDir(providerId, profile);
  const rows = providerId === "codex" ? listCodexSessions(cfg, 10) : listSessions(cfg, 10);
  if (providerId === "claude") markLive(cfg, rows);
  const target = rows.find((r) => r.live && r.file) ?? rows.find((r) => r.file);
  if (target?.file && !force && turnInFlight(target.file, Date.now(), IDLE_GUARD_MS[providerId] ?? 15_000)) {
    die(`a turn looks in-flight in ${providerId}/${profile} (last entry is unfinished + recent). Wait for it, or pass --force.`);
  }

  // 4. a cold /compact re-reads the whole history uncached — say so, never refuse.
  if (!clear && target) {
    const line = compactCacheLine(cacheForRow(providerId, target, readEvents(eventFile(ROOT, providerId, profile))), Date.now());
    if (line) console.log(line);
  }

  // 5. act (or dry-run).
  const argv = sendKeysArgs(sess, literal);
  if (dryRun) {
    console.log(`[dry-run] tmux ${argv.map((a) => (a.includes(" ") ? `'${a}'` : a)).join(" ")}`);
    return;
  }
  const res = spawnSync("tmux", argv, { stdio: "ignore" });
  if (res.status === 0) console.log(`Sent ${literal} to the managed pane "${sess}".`);
  else die(`tmux send-keys failed (is the pane still open?). Run ${literal} yourself in the session.`);
}

/**
 * What `compact <key>` types into: the conversation's tip (`key`, whose transcript the idle guard
 * reads) and the hosted window, registered under whichever part it started as (`window`, null when
 * none of the parts is hosted). The key is checked before it names any file: a Claude or Codex key
 * whose account holds no path parts. Pure apart from the two readers it is handed.
 */
export function compactTarget(asked: string, readEdges: (provider: string, account: string) => ClearedEdge[], windowOf: (key: string) => string | null): { key: string; window: string | null } | { error: string } {
  const [provider, account] = asked.split("/");
  if ((provider !== "claude" && provider !== "codex") || !KEY_RE.test(asked) || asked.endsWith("/new") || account === "." || account === "..") return { error: `not a hosted session key: ${asked}` };
  const conv = conversationIndex(readEdges(provider, account))(asked);
  const window = [conv.tip, ...[...conv.parts].reverse()].find((k) => windowOf(k) !== null) ?? null;
  return { key: conv.tip, window };
}

/**
 * `compact <provider/account/session>` on a v3 hosted session: the same gates as
 * above, and the text goes in through the input lease — so it is refused while
 * the app (or anyone else) is typing into that session.
 */
function compactHosted(asked: string, flags: Record<string, string | boolean>): void {
  const clear = !!flags.clear;
  const force = !!flags.force;
  const literal = clear ? "/clear" : "/compact";
  if (!TmuxHost.available()) die("hosted sessions need tmux");
  const host = new TmuxHost(ROOT);
  // Any part of a conversation names the session that runs now (its tip) and the window it runs in.
  const found = compactTarget(asked, (p, a) => readClearedEdges(p, [a]), (k) => host.windowOf(k));
  if ("error" in found) die(found.error);
  const key = found.key;
  const [providerId, account, sessionId] = key.split("/") as [ProviderId, string, string];
  // A session in the user's own terminal stays read-only: Nexus types only into windows it hosts.
  if (!found.window) die(`no hosted session ${key}: a session in your own terminal stays read-only here; run ${literal} in it yourself. List hosted ones with: agent-nexus host list`);
  const refused = clearRefusal(flags);
  if (refused) die(refused);
  const cfg = configDir(providerId, account);
  const rows = providerId === "codex" ? listCodexSessions(cfg, 50) : listSessions(cfg, 50);
  // A hosted Codex window's id is not its rollout's: the guard reads the rollout the window writes.
  const rolloutId = providerId === "codex" ? (rolloutOfWindow(key) ?? sessionId) : sessionId;
  const target = rows.find((r) => r.sessionId === rolloutId && r.file);
  if (target?.file && !force && turnInFlight(target.file, Date.now(), IDLE_GUARD_MS[providerId] ?? 15_000)) {
    die(`a turn looks in-flight in ${key}. Wait for it, or pass --force.`);
  }
  // G2: Enter at a prompt or a question picks an option; --force overrides the idle guard, never this.
  // A Codex window reports its state under the window's own id, a Claude session under the one that runs now.
  const waits = waitGate(host, providerId === "codex" ? found.window : key);
  try {
    waits();
  } catch (err) {
    if (err instanceof SessionWaits) die(err.message);
    throw err;
  }
  if (!clear && target) {
    const line = compactCacheLine(cacheForRow(providerId, target, readEvents(eventFile(ROOT, providerId, account))), Date.now());
    if (line) console.log(line);
  }
  if (flags["dry-run"]) {
    console.log(`[dry-run] would type ${literal} into ${key}`);
    return;
  }
  const leases = new InputLeases(ROOT);
  const me = { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" };
  // The window's key and the session that runs in it: a chat on either is someone typing.
  const held: string[] = [];
  try {
    for (const k of new Set([found.window, key])) {
      leases.acquire(k, me);
      held.push(k);
    }
  } catch (err) {
    for (const k of held) leases.release(k, me);
    if (err instanceof LeaseHeld) die(`${key} is being typed into by ${err.lease.holder.kind}; wait, or hand the input over there.`);
    throw err;
  }
  try {
    leases.type(host, found.window, me, literal, { enter: true, check: waits });
  } catch (err) {
    if (err instanceof TypeFailed || err instanceof SessionWaits) die(err.message);
    throw err;
  } finally {
    for (const k of held) leases.release(k, me);
  }
  console.log(`Sent ${literal} to ${key}.`);
}

/**
 * `agent-nexus alerts on|off|status [--threshold a,b]` — toggle whether the
 * daemon records context/usage crossings into the shared notification log
 * (off by default) and set the per-session context thresholds. Own-session
 * only. (Named `alerts` to avoid the `notify` command, which records a raw
 * notification event into the log.)
 */
export function cmdAlerts(sub?: string, flags: Record<string, string | boolean> = {}): void {
  const action = sub ?? "status";
  const cfg = readTelemetryConfig(ROOT);
  if (typeof flags.threshold === "string") {
    const parsed = flags.threshold.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0 && n <= 100);
    if (parsed.length === 0) die("--threshold must be a comma-separated list of 1–100 numbers, e.g. --threshold 80,95");
    cfg.contextThresholds = parsed.sort((a, b) => a - b);
    writeTelemetryConfig(ROOT, cfg, [["contextThresholds"]]);
  }
  if (action === "on" || action === "off") {
    cfg.notify = action === "on";
    writeTelemetryConfig(ROOT, cfg, [["notify"]]);
  } else if (action !== "status") {
    die("usage: agent-nexus alerts on|off|status [--threshold 80,95]");
  }
  if (flags.json) { console.log(JSON.stringify({ notify: cfg.notify, contextThresholds: cfg.contextThresholds }, null, 2)); return; }
  console.log(`notifications: ${cfg.notify ? "on" : "off"}  ·  context thresholds: ${cfg.contextThresholds.join(", ")}%`);
  if (!cfg.notify && action === "status") {
    console.log("(enable with `agent-nexus alerts on`; the daemon records one coalesced notification per cycle when a live session crosses a threshold)");
  }
}

/**
 * Internal: the command Claude runs for each installed hook. Reads the hook's
 * stdin JSON and its own CLAUDE_CONFIG_DIR env, maps the dir back to a profile
 * (works even under a shared settings.json), and appends one event to the ring.
 * Silent + best-effort — a hook must never disrupt the session it fires in.
 */
export function cmdHookEvent(): void {
  try {
    takeInHook(JSON.parse(fs.readFileSync(0, "utf8")), process.env, ROOT);
  } catch {
    // never throw from a hook
  }
}

/**
 * `agent-nexus hooks relay <file>|off` — put the `as-hook` relay at
 * `<root>/bin/as-hook` (or take it away) and move every profile that has our
 * hooks to it (or back to the CLI). The relay is built from `relay/` and
 * attached to each release; Agent Nexus never downloads it itself.
 */
function cmdHooksRelay(file?: string): void {
  if (!file) die("usage: agent-nexus hooks relay <as-hook binary>|off");
  const dest = path.join(ROOT, "bin", process.platform === "win32" ? "as-hook.exe" : "as-hook");
  if (file === "off") fs.rmSync(dest, { force: true });
  else {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) die(`no file at ${file}`);
    const probe = spawnSync(file, [], { input: "", timeout: 5000 });
    if (probe.error || probe.status !== 0) die(`${file} does not run as a relay here (${probe.error?.message ?? `exit ${probe.status}`})`);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.copyFileSync(file, `${dest}.tmp`);
    fs.chmodSync(`${dest}.tmp`, 0o755);
    fs.renameSync(`${dest}.tmp`, dest);
  }
  const relay = relayPath(ROOT);
  const command = hookCommand("agent-nexus", relay);
  for (const p of listProfiles("claude")) {
    const cfg = configDir("claude", p);
    if (!hooksNeedMigration(readSettings(cfg), command)) continue;
    try {
      installHooks(cfg, "agent-nexus", relay);
    } catch (e) {
      console.log(`claude/${p}: hooks not moved — ${(e as Error).message}`);
      continue;
    }
    console.log(`claude/${p}: hooks now run ${relay ? "through the relay" : "the CLI directly"}`);
  }
  for (const p of listProfiles("codex")) {
    const home = configDir("codex", p);
    if (!codexHooksNeedMigration(readCodexHooks(home), command)) continue;
    installCodexHooks(home, "agent-nexus", relay);
    console.log(`codex/${p}: hooks now run ${relay ? "through the relay" : "the CLI directly"} — Codex asks you to approve the changed hooks at its next start`);
  }
  console.log(relay ? `Relay installed at ${relay}.` : "Relay removed; hooks run the CLI directly.");
}

function hostedCodexWindows(): HostedRow[] {
  try {
    return new TmuxHost(ROOT).list().filter((h) => h.provider === "codex" && h.alive && !h.parked);
  } catch {
    return [];
  }
}

/** Live and the program's own report on the rollout a hosted Codex window writes; a window that is gone keeps neither. */
export function markHostedCodex(rows: (SessionRow & { profile: string })[], hosted: readonly HostedRow[], root = ROOT): void {
  for (const [row, h] of matchHostedRows(rows, hosted)) {
    row.live = true;
    row.hostKey = h.key;
    const rec = readProgramStatus(programStatusFile(root, h.sessionId));
    if (rec && rec.at >= Date.parse(h.startedAt)) {
      row.programState = rec.state;
      row.programAt = rec.at;
    }
  }
}

/** A session's hook subagents with their task and current tool (7.7), read from the files next to its transcript. */
export function withSubagentFacts(children: Child[], transcript: string | null | undefined): Child[] {
  const ids = children.flatMap((c) => ("agentId" in c ? [c.agentId] : []));
  if (!transcript || !ids.length) return children;
  const running = new Set(children.flatMap((c) => ("agentId" in c && c.state === "running" ? [c.agentId] : [])));
  const facts = subagentFacts(transcript, ids, running);
  return children.map((c) => ("agentId" in c && facts.has(c.agentId) ? { ...c, ...facts.get(c.agentId) } : c));
}

/**
 * A row's `children` / `childCount` / `childSource`: the children its hooks and
 * helpers reported, plus the subagents Claude Code's own files list that the
 * hooks did not (arena r2 04-subagents F2: without our hooks, every subagent
 * was a count with nothing to open). A file that cannot be read safely only
 * counts. Without hooks and without any child, the field stays absent.
 */
export function childrenField(reported: Child[], transcript: string | null, live: boolean, hooks: boolean): Record<string, unknown> {
  const seen = new Set(reported.flatMap((c) => ("agentId" in c ? [c.agentId] : [])));
  const files = transcript ? subagentsFromFiles(transcript, live, seen) : { children: [], unreadable: 0 };
  const subagents = reported.filter((c) => "agentId" in c);
  const children = [...subagents, ...files.children, ...reported.filter((c) => !("agentId" in c))];
  const source = [childSource(children), files.unreadable ? "counted" : null].filter(Boolean).join("+");
  if (!children.length && !hooks) return files.unreadable ? { childCount: files.unreadable, childSource: "counted" } : {};
  return { children, childCount: children.length + files.unreadable, childSource: source || null };
}

export async function cmdSessions(
  providerId: ProviderId,
  providerExplicit: boolean,
  name?: string,
  flags: Record<string, string | boolean> = {},
): Promise<void> {
  if (providerExplicit && providerId === "antigravity") {
    // Not readable: Antigravity keeps no transcript Agent Nexus can parse yet (an ACP source is v3.2).
    if (flags.json) console.log("[]");
    else console.log("Antigravity sessions are not readable yet. Start one hosted with: agent-nexus host start <profile> --provider antigravity");
    return;
  }
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions supports claude and codex for now (${providerId} parity is gated on its Phase-0 spike — see scripts/spikes/)`);
  }
  const recentFlag = flags.recent;
  const limit = typeof recentFlag === "string" ? Number(recentFlag) : 10;
  if (!Number.isFinite(limit) || limit < 1) die("--recent must be a positive number");

  const profiles = name ? [requireProfile(providerId, name, "sessions")] : listProfiles(providerId);
  if (profiles.length === 0) die(`no ${providerId} profiles`);

  const all: (SessionRow & { profile: string; surface?: string })[] = [];
  const eventsOf = new Map<string, HookEventRecord[]>();
  // Profiles whose hooks see subagents; elsewhere `children` stays absent.
  const seesChildren = new Set<string>();
  // Claude Desktop's own sessions, filed by account (see desktop-sessions.ts).
  const desktop = providerId === "claude" ? desktopScan().rows : [];
  // A hosted Codex window is live by its host record and speaks for itself over OSC 7501.
  const hostedCodex = providerId === "codex" && TmuxHost.available() ? hostedCodexWindows() : [];
  for (const p of profiles) {
    const cfg = configDir(providerId, p);
    // Codex stores date-partitioned rollout files (no encoded-cwd dir); its live
    // detection is not available via the Claude pid-file mechanism, so codex rows
    // stay recent-only (no live marking).
    const rows: (SessionRow & { surface?: string })[] = providerId === "codex" ? listCodexSessions(cfg, limit) : listSessions(cfg, limit);
    if (providerId === "claude") markLive(cfg, rows); // POSIX: pid→cwd→dir match; win32: recent-only
    // Codex hooks (`hooks install --provider codex`) report the folder a session works in now.
    if (providerId === "codex") eventsOf.set(p, readEvents(eventFile(ROOT, providerId, p)));
    if (providerId === "codex") markHostedCodex(rows.map((r) => Object.assign(r, { profile: p })), hostedCodex.filter((h) => h.account === p));
    if (providerId === "claude") {
      const mtime = new Map(rows.map((r) => [r.sessionId, r.mtimeMs]));
      const events = readEvents(eventFile(ROOT, providerId, p));
      eventsOf.set(p, events);
      if (hooksRecordSubagents(readSettings(cfg))) seesChildren.add(p);
      const waiting = waitingSessions(events, (id) => mtime.get(id) ?? null);
      // Hooks report a prompt; an open question also shows in the transcript itself.
      for (const r of rows) {
        const why = (r.file ? openQuestion(r.file) : null) ?? waiting.get(r.sessionId) ?? null;
        if (why) Object.assign(r, { waiting: true, waitingFor: why });
      }
    }
    const own = new Set(rows.map((r) => r.sessionId));
    for (const d of desktop) if (d.profile === p && !own.has(d.sessionId)) {
      const q = d.file ? openQuestion(d.file) : null;
      rows.push(q ? { ...d, waiting: true, waitingFor: q } : d);
    }
    rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
    all.push(...rows.slice(0, limit).map((r) => ({ ...r, profile: p })));
  }

  // D3: a switch armed for the end of this session's turn.
  const arms = providerId === "claude" ? readArms(armsFile(ROOT)) : {};
  const armedFor = (r: { profile: string; sessionId: string }) => {
    const a = armForSession(arms, r.profile, r.sessionId);
    return a ? { target: a.target, createdAt: a.createdAt, expiresAt: a.expiresAt } : null;
  };
  const cacheOf = (r: SessionRow & { profile: string }) => cacheForRow(providerId, r, eventsOf.get(r.profile) ?? []);
  if (flags.json || flags.tree) {
    // Helpers can name a parent on another account, so every account's events count.
    const allEvents = new Map(listProfiles(providerId).map((p) => [p, eventsOf.get(p) ?? (providerId === "claude" ? readEvents(eventFile(ROOT, providerId, p)) : [])]));
    const helpers = helperIndex(providerId, allEvents);
    const prCache = readPrCache(prCacheFile(ROOT));
    // The library lives in the event store; without SQLite (Node 20) it is left out.
    const store = providerId === "claude" ? await Store.open(storeFile(ROOT)).catch(() => null) : null;
    // D1/D4: one runtime state per live row; a child that is a listed session carries its row's.
    const now = Date.now();
    const runtimeOf = new Map<string, RuntimeState>(all.flatMap((r) => {
      const rt = runtimeState(r, now);
      return rt ? [[`${providerId}/${r.profile}/${r.sessionId}`, rt] as const] : [];
    }));
    const withRuntime = (children: Child[]): Child[] =>
      children.map((ch) => ("sessionKey" in ch && runtimeOf.has(ch.sessionKey) ? { ...ch, runtime: runtimeOf.get(ch.sessionKey)! } : ch));
    const marks = new MarkMemo(marksFile(ROOT));
    // Where each row came from and, for a start AS recorded, how it stands now; read-only.
    const launches = launchFields(providerId, all, profiles);
    // The protection brake on the profile now (guard.ts): only where its hooks can hold a session.
    const brakes = new Map<string, { account: string; pct: number; window: string; threshold: number; resetsAt?: string } | null>();
    const brakeOf = (profile: string) => {
      if (!brakes.has(profile)) {
        const cfg = configDir("claude", profile);
        const g = guardHooksInstalled(readSettings(cfg)) ? readGuard(cfg) : null;
        const on = g && !(g.resetsAt && Date.parse(g.resetsAt) <= Date.now());
        brakes.set(profile, on ? { account: g.account, pct: g.pct, window: g.window, threshold: g.threshold, ...(g.resetsAt ? { resetsAt: g.resetsAt } : {}) } : null);
      }
      return brakes.get(profile) ?? null;
    };
    // Stored projects (road-to-projects-that-know-their-repositories 1.3): a row says which one it is in; with
    // none stored, or a folder in none, the field is absent and the window derives the project as before (AC1).
    const projects = loadProjects();
    const projectOf = (root: string | null): Record<string, unknown> => {
      if (!projects.length || !root) return {};
      const res = resolveRoot(root, projects);
      if (res.kind === "stored") return { project: { id: res.project.id, name: res.project.name, member: res.member.path } };
      if (res.kind === "ambiguous") return { project: { ambiguous: res.projects.map((x) => ({ id: x.project.id, name: x.project.name })) } };
      return {};
    };
    // Step 3.4: a session Nexus gave the public leg's browser tool says so, with its account's origin count.
    const seats = new Map<string, ReturnType<typeof agentSeatOf>>();
    const seatOf = (account: string) => {
      if (!seats.has(account)) {
        let seat: ReturnType<typeof agentSeatOf> = null;
        try {
          seat = agentSeatOf(providerId, account);
        } catch {
          /* an unreadable seat file: no count */
        }
        seats.set(account, seat);
      }
      return seats.get(account) ?? null;
    };
    // …and how far the gate reaches for it: recorded while parked for a chat, advisory in its terminal (stop rule 0.6).
    let parkedIds: Set<string> | null = null;
    const parkedNow = (sessionId: string) => {
      if (!parkedIds) {
        try {
          parkedIds = new Set(TmuxHost.available() ? new TmuxHost(ROOT).list().filter((h) => h.parked).map((h) => h.sessionId) : []);
        } catch {
          parkedIds = new Set();
        }
      }
      return parkedIds.has(sessionId);
    };
    const json = all.map((r) => {
      const c = contextForRow(providerId, r);
      const key = `${providerId}/${r.profile}/${r.sessionId}`;
      const hooks = seesChildren.has(r.profile);
      const kids = childrenField(
        hooks ? withSubagentFacts(childrenWithHooks(key, eventsOf.get(r.profile) ?? [], helpers), providerId === "claude" ? r.file : null) : childrenWithHooks(key, [], helpers),
        providerId === "claude" && r.file ? r.file : null,
        r.live,
        hooks,
      );
      if (Array.isArray(kids.children)) kids.children = withRuntime(kids.children as Child[]);
      const parent = helpers.parentOf.get(key);
      const git = gitFor(r, eventsOf.get(r.profile) ?? []);
      const repo = githubRepo(git?.remote ?? null);
      const prs = repo ? prsForHead(prCache, repo, git?.headSha ?? null) : [];
      return {
        provider: providerId,
        ...r,
        ...(runtimeOf.get(key) ? { runtime: runtimeOf.get(key) } : {}),
        armed: armedFor(r),
        ...(providerId === "claude" && r.live && brakeOf(r.profile) ? { brake: brakeOf(r.profile) } : {}),
        context: c
          ? { pct: c.pct, contextTokens: c.contextTokens, windowTokens: c.windowTokens, model: c.model, effort: c.effort ?? null, confidence: c.confidence, source: "transcript" }
          : null,
        cache: cacheOf(r),
        // 6.3: the newest assistant text, from a bounded tail (ADR-010); only for rows this listing returns.
        lastReply: r.file ? readLastReply(providerId, r.file) : null,
        git,
        ...repositoriesField(git?.cwd ?? r.cwd ?? null, git, launches.reachOf(r)),
        ...projectOf(git?.repoRoot ?? git?.toplevel ?? r.cwd ?? null),
        // From the cache the background refresh keeps; this call reads no network.
        prs,
        ...(store ? libraryFacts(store, key, { transcript: r.file ?? "", sessionDir: path.join(configDir(providerId, r.profile), "projects", r.projectDir, r.sessionId), fileHistory: path.join(configDir(providerId, r.profile), "file-history", r.sessionId) }) : {}),
        ...kids,
        ...(providerId === "claude" && r.file ? boardFields(r.file, r.live, r.cwd ?? undefined, marks) : {}),
        ...(parent ? { parent } : r.codexThreadSource ? { root: false, relation: "unknown" } : relationUnknown(r.cwd, false, TEMP_ROOTS) ? { relation: "unknown" } : {}),
        ...launches.of(r),
        ...sessionBrowserFacts(ROOT, providerId, r.sessionId, r.profile, seatOf, parkedNow),
      };
    });
    (json as unknown[]).push(...launches.extra);
    // 1.4: one row per conversation; a `cleared` successor is never a row of its own.
    const convIndex = conversationIndex(clearedEdges(providerId, allEvents));
    const rowsOut = foldConversations(json, convIndex, (rootKey) => {
      const up = helpers.parentOf.get(rootKey);
      // The conversation's entry (D5): at its root, or under a later part where an older version wrote it.
      return { ...(up ? { parent: up } : {}), ...(store ? { library: libraryFacts(store, rootKey, null, Date.now(), convIndex(rootKey)).library } : {}) };
    });
    store?.close();
    marks.save();
    if (flags.tree) {
      type Row = (typeof rowsOut)[number];
      const keyOf = (r: Row) => `${providerId}/${r.profile}/${r.sessionId}`;
      const nest = (n: TreeNode<Row>): unknown => ({ ...n.row, sessions: n.children.map(nest) });
      // A Codex subagent thread is no root; without a parent it can name, it is grouped apart.
      const isRoot = (r: Row) => (r as { root?: boolean }).root !== false;
      const tree: unknown[] = buildTree(rowsOut.filter(isRoot), keyOf, (r) => (r as { parent?: string }).parent).map(nest);
      const loose = rowsOut.filter((r) => !isRoot(r));
      if (loose.length) tree.push({ relation: "unknown", sessions: loose });
      console.log(JSON.stringify(tree, null, 2));
      return;
    }
    console.log(JSON.stringify(rowsOut, null, 2));
    return;
  }
  const providerFlag = providerId === "claude" ? "" : ` --provider ${providerId}`;
  let any = false;
  for (const p of profiles) {
    const rows = all.filter((r) => r.profile === p);
    if (rows.length === 0) continue;
    any = true;
    console.log(`${providerId}/${p}:`);
    for (const r of rows) {
      const mark = r.live ? "*" : " ";
      const where = r.cwd ?? r.projectDir;
      const summary = r.summary ? `  ${r.summary}` : "";
      const ctx = formatContext(contextForRow(providerId, r));
      const ctxCol = ctx ? `  ${ctx}` : "";
      const cache = formatCache(cacheOf(r));
      const cacheCol = cache ? `  ${cache}` : "";
      console.log(`${mark} ${r.sessionId}  ${where}  ${ageOf(r.mtimeMs)}${ctxCol}${cacheCol}${r.live ? (r.hostStatus ? `  [live: ${r.hostStatus}]` : "  [live]") : r.recentlyActive ? "  [recently active]" : ""}${armedFor(r) ? `  [switches to ${armedFor(r)!.target} when this turn ends]` : ""}${summary}`);
    }
  }
  if (!any) {
    console.log(`No sessions found. Sessions appear after a \`${provider(providerId).binary}\` run on a profile.`);
  } else {
    console.log(`\nTake one over with: agent-nexus takeover <session-id> --to <profile>${providerFlag}`);
  }
}

/**
 * `agent-nexus sessions preview <id> [--provider claude|codex] [--from <profile>]`
 * — the first few conversation turns of ONE session, for the GUI's collapsible
 * preview. Uses the sanctioned bounded reader (src/session-preview.ts, ADR-002):
 * a capped head read, fenced, degraded to an EMPTY preview on any failure or
 * unknown id (never an error — the GUI degrades to "no preview"). Codex is
 * deferred (opaque/often-compressed rollout) → always an empty preview. JSON.
 */
export function cmdSessionsPreview(
  providerId: ProviderId,
  providerExplicit: boolean,
  sessionId?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions preview supports claude and codex (not ${providerId})`);
  }
  if (!sessionId) {
    die("usage: agent-nexus sessions preview <session-id> [--provider claude|codex] [--from <profile>]");
  }
  try {
    assertValidSessionId(sessionId);
  } catch (e) {
    die((e as Error).message);
  }

  const empty: SessionPreview = { messages: [], truncated: false };
  const emit = (preview: SessionPreview, profile: string | null, alsoIn: string[] = []) =>
    console.log(JSON.stringify({ provider: providerId, profile, sessionId, ...(alsoIn.length > 0 ? { alsoIn } : {}), ...preview }, null, 2));

  if (providerId === "codex") {
    emit(empty, null); // deferred: opaque, often .zst-compressed rollout blob (ADR-002)
    return;
  }

  // Without --from the active profile is asked first: an id two profiles share
  // is the active one's, and the other holders are named, never read.
  const active = activeFor("claude");
  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions preview --from")]
    : listProfiles("claude").sort((a, b) => Number(b === active) - Number(a === active));
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateSession(configDir("claude", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) {
    emit(empty, null); // unknown id → empty preview, never an error
    return;
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateSession>> };
  const alsoIn = hits.slice(1).map((h) => h.profile);
  if (alsoIn.length > 0) {
    console.error(`session ${sessionId} is also in claude profile ${alsoIn.join(", ")}; showing ${profile}. Pick another with --from <profile>.`);
  }
  emit(readPreview("claude", loc.jsonl) ?? empty, profile, alsoIn);
}

/**
 * `agent-nexus sessions rm <id> [--provider claude|codex] [--from <profile>]
 * [--purge] [--yes] [--ack <id>] [--json]` — delete ONE session. Claude: a
 * recoverable trash-move (undo via `sessions restore`), `--purge` for true
 * deletion. Codex: the native `codex archive` (trash) / `codex delete` (purge),
 * because Codex owns its store format (.zst / indexes). Guards: strict id
 * validation, no-`--force`-over-live (Claude pids re-checked HERE; Codex mtime
 * freshness), multi-profile ambiguity refusal, shared-history acknowledgment.
 * `--yes` is mandatory (the GUI passes it after its own confirmation).
 */
export async function cmdSessionsRm(
  providerId: ProviderId,
  providerExplicit: boolean,
  sessionId?: string,
  flags: Record<string, string | boolean> = {},
): Promise<void> {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions rm supports claude and codex (not ${providerId})`);
  }
  if (!sessionId) {
    die("usage: agent-nexus sessions rm <session-id> [--provider claude|codex] [--from <profile>] [--purge] [--yes] [--json]");
  }
  try {
    assertValidSessionId(sessionId);
  } catch (e) {
    die((e as Error).message);
  }
  const purge = !!flags.purge;
  const json = !!flags.json;
  if (!flags.yes) die("refusing to delete without --yes (the GUI passes it after its own confirmation)");

  if (providerId === "codex") return void sessionsRmCodex(sessionId, flags, purge, json);

  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions rm --from")]
    : listProfiles("claude");
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateSession(configDir("claude", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) die(`session ${sessionId} not found in any claude profile (see: agent-nexus sessions)`);
  if (hits.length > 1) {
    die(`session ${sessionId} exists in MULTIPLE profiles (${hits.map((h) => h.profile).join(", ")}) — pick one with --from`);
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateSession>> };
  const cfg = configDir("claude", profile);

  // Live-guard, re-checked at exec time. --force does NOT override delete.
  const livePids = liveSessionPids(cfg);
  if (livePids.length > 0) {
    die(`profile "${profile}" has live Claude sessions (PIDs ${livePids.join(", ")}). Stop the session first — --force does not override delete.`);
  }

  // Shared-history: deleting removes the transcript for EVERY profile sharing the tree.
  const sharers = listProfiles("claude").filter(
    (p) => p !== profile && sharedHistory(cfg, configDir("claude", p)),
  );
  if (sharers.length > 0 && flags.ack !== sessionId) {
    die(`profiles [${sharers.join(", ")}] share this history tree — deleting removes the session for all of them. Re-run with --ack ${sessionId} to confirm.`);
  }

  const res = deleteSession(loc, { purge });
  // Pins follow the transcript: kept on a trash move (a restore finds them), dropped once the text is gone for good.
  // The id is the file's own (a case-insensitive volume finds it under another spelling of the argument).
  const fileId = path.basename(loc.jsonl, ".jsonl");
  const partKeys = purge && res.mode === "purge" && !res.residue.includes(loc.jsonl) ? [profile, ...sharers].map((p) => `claude/${p}/${fileId}`) : [];
  // A swept entry's pins go for every profile where that id does not live now; sharing may have changed since the trash move.
  const sweptKeys: string[] = [];
  const profiles = listProfiles("claude");
  sweepTrash(cfg, undefined, undefined, (id) => {
    for (const p of profiles) if (!locateSession(configDir("claude", p), id)) sweptKeys.push(`claude/${p}/${id}`);
  });
  let pinsRemoved: number | null = 0;
  let pinsSwept: number | null = 0;
  let pinsKept = 0;
  // No store file means no pins: opening one here would create it.
  const file = storeFile(ROOT);
  const store = fs.existsSync(file) ? await Store.open(file).catch((e: Error) => e) : null;
  if (store instanceof Error) {
    pinsRemoved = pinsSwept = null;
    console.error(`pins not checked (the store did not open: ${store.message}); unpin by hand: agent-nexus pins <session>, then agent-nexus pin <session> <id> --off`);
  } else if (store) {
    try {
      pinsRemoved = removePinsOfParts(store, partKeys);
      pinsSwept = removePinsOfParts(store, sweptKeys);
      if (res.mode === "trash") pinsKept = countPinsOfPart(store, `claude/${profile}/${fileId}`);
    } finally {
      store.close();
    }
  }
  if (json) {
    console.log(JSON.stringify({ provider: "claude", profile, sessionId, ...res, pinsRemoved, pinsSwept }, null, 2));
    return;
  }
  if (res.mode === "trash") {
    console.log(`Trashed claude session ${sessionId} from "${profile}". Restore: agent-nexus sessions restore ${res.trashId} --from ${profile}`);
    if (pinsKept > 0) console.log(`  ${pinsKept} pin(s) of this part are kept and come back with a restore`);
  } else {
    console.log(`Purged claude session ${sessionId} from "${profile}" (irreversible).`);
    if (res.residue.length) console.log(`  could not remove: ${res.residue.join(", ")}`);
    if (pinsRemoved) console.log(`  removed ${pinsRemoved} pin(s) of this part`);
  }
  if (pinsSwept) console.log(`  removed ${pinsSwept} pin(s) of trashed sessions past their 7 days`);
}

/** Codex delete path — native `codex archive`/`delete` in the profile's
 *  CODEX_HOME (codex exits 0 even on not-found, so success is read from output). */
function sessionsRmCodex(sessionId: string, flags: Record<string, string | boolean>, purge: boolean, json: boolean): void {
  const candidates = typeof flags.from === "string"
    ? [requireProfile("codex", flags.from, "sessions rm --from")]
    : listProfiles("codex");
  const hits = candidates
    .map((p) => ({ profile: p, loc: locateCodexSession(configDir("codex", p), sessionId) }))
    .filter((h) => h.loc !== null);
  if (hits.length === 0) die(`session ${sessionId} not found in any codex profile`);
  if (hits.length > 1) {
    die(`session ${sessionId} exists in MULTIPLE codex profiles (${hits.map((h) => h.profile).join(", ")}) — pick one with --from`);
  }
  const { profile, loc } = hits[0] as { profile: string; loc: NonNullable<ReturnType<typeof locateCodexSession>> };
  const cfg = configDir("codex", profile);

  // Codex has no live-pid signal → mtime-freshness proxy; typed --ack overrides.
  const ageMs = Date.now() - fs.statSync(loc.rollout).mtimeMs;
  if (ageMs < 60_000 && flags.ack !== sessionId) {
    die(`codex session ${sessionId} was written ${Math.round(ageMs / 1000)}s ago and may be live (codex has no liveness signal). Re-run with --ack ${sessionId} if it is idle.`);
  }

  const action = purge ? "delete" : "archive";
  const p = provider("codex");
  const env: NodeJS.ProcessEnv = { ...process.env, [p.envVar]: cfg };
  const r = spawnSync(resolveBinary(p.binary, readBinaryPath(p.id)), codexSessionCommand(action, sessionId), { env, encoding: "utf8" });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (/no .*session.*found/i.test(out)) die(`codex could not find session ${sessionId} in "${profile}": ${out}`);
  if (r.status && r.status !== 0) die(`codex ${action} failed: ${out || `exit ${r.status}`}`);
  if (json) {
    console.log(JSON.stringify({ provider: "codex", profile, sessionId, mode: purge ? "purge" : "trash", action }, null, 2));
    return;
  }
  console.log(
    purge
      ? `Deleted codex session ${sessionId} from "${profile}" via \`codex delete\` (irreversible).`
      : `Archived codex session ${sessionId} from "${profile}" via \`codex archive\`. Restore: agent-nexus sessions restore ${sessionId} --provider codex --from ${profile}`,
  );
}

/**
 * `agent-nexus sessions restore <handle> [--provider codex] [--from <profile>]`
 * — undo a delete. Claude: `<handle>` is the trash-id; the owning profile is
 * scanned (or `--from`). Codex: `<handle>` is the session id; runs native
 * `codex unarchive` and needs `--from` for the CODEX_HOME.
 */
export function cmdSessionsRestore(
  providerId: ProviderId,
  providerExplicit: boolean,
  handle?: string,
  flags: Record<string, string | boolean> = {},
): void {
  if (providerExplicit && providerId !== "claude" && providerId !== "codex") {
    die(`sessions restore supports claude and codex (not ${providerId})`);
  }
  if (!handle) die("usage: agent-nexus sessions restore <trash-id|session-id> [--provider codex] [--from <profile>]");

  if (providerId === "codex") {
    try {
      assertValidSessionId(handle);
    } catch (e) {
      die((e as Error).message);
    }
    if (typeof flags.from !== "string") die("codex restore needs --from <profile> (the session's home)");
    const profile = requireProfile("codex", flags.from, "sessions restore --from");
    const p = provider("codex");
    const env: NodeJS.ProcessEnv = { ...process.env, [p.envVar]: configDir("codex", profile) };
    const r = spawnSync(resolveBinary(p.binary, readBinaryPath(p.id)), codexSessionCommand("unarchive", handle), { env, encoding: "utf8" });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    if (/no .*session.*found/i.test(out)) die(`codex could not find an archived session ${handle} in "${profile}": ${out}`);
    console.log(`Unarchived codex session ${handle} in "${profile}".`);
    return;
  }

  const candidates = typeof flags.from === "string"
    ? [requireProfile("claude", flags.from, "sessions restore --from")]
    : listProfiles("claude");
  const owner = candidates.find((p) => trashedSessionExists(configDir("claude", p), handle));
  if (!owner) {
    die(`no trashed session "${handle}" found${typeof flags.from === "string" ? ` in ${flags.from}` : ""} (use the trash-id printed when you deleted it)`);
  }
  const r = restoreSession(configDir("claude", owner), handle);
  console.log(`Restored claude session to ${r.restored} in "${owner}".`);
}
