/**
 * No member above its starter's mode (road-to-one-harness-under-every-product
 * 4.8). A swarm member, a session one session starts for another, or any other
 * hosted start never runs in a permission mode above the session or person that
 * started it. The check runs inside `host start` itself, where every such start
 * lands, and reads the starter's mode from the starter's own record (its newest
 * transcript record, else the mode its hosted start pinned; never its account's
 * default, which a stricter start runs below). A named starter whose mode
 * cannot be read counts as `plan`, the strictest. What a caller passes along is
 * never taken as the ceiling.
 *
 * Who started it comes from host facts first: the process's parents are walked
 * up to Agent Nexus's own tmux server (`tmux -L as-…`), and the pane they run in
 * is looked up in the host registry, so a hosted session's child that drops
 * every inherited variable is still that session's. A `claude` or `codex`
 * process above it makes it a session too, even when its markers are gone. The
 * environment (AGENT_SWITCH_HOST_PANE, AGENT_SWITCH_PARENT_SESSION, the agent
 * programs' own markers) only adds candidates, and the ceiling is the strictest
 * of all of them: a name a caller sets can lower it, never lift it.
 *
 * Under a ceiling the child's mode is always stated on its command line (Claude's
 * `--permission-mode`, Codex's `--sandbox` and `--ask-for-approval`), so settings
 * a profile sync copies in afterwards, or a project's own settings, cannot lift
 * it. A provider whose mode can be neither read nor pinned (Antigravity) is
 * refused under a ceiling.
 *
 * Honest limit: a process that strips its environment AND runs outside every
 * Nexus pane with no `claude` or `codex` process above it (re-parented to init
 * by a double fork, started through `at`/`launchd`, or typed into a terminal it
 * opened) cannot be told apart from the person, and gets no ceiling. Where `ps`
 * cannot be run, only the environment counts.
 *
 * The order is how much a mode lets the agent do without the person:
 *   plan < default < acceptEdits < auto < dontAsk < bypassPermissions.
 * `dontAsk` sits next to `bypassPermissions` because, like it, nobody is asked
 * (see bridge/permission-mode.ts). A mode this code does not know ranks above
 * every known one, so it is never under a ceiling.
 *
 * Local types on purpose: `packages/harness` will carry the shared ones; this
 * module switches to them in a later step.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { findTranscript, lastPermissionMode } from "./bridge/permission-mode.js";
import { codexPairMode, TmuxHost } from "./host/tmux-host.js";
import { configDir, ROOT } from "./profiles.js";
import type { ProviderId } from "./providers.js";

export const MODE_ORDER = ["plan", "default", "acceptEdits", "auto", "dontAsk", "bypassPermissions"] as const;
export type StartMode = (typeof MODE_ORDER)[number];

/** A known mode (`manual` is Claude's other name for `default`), or null. Pure. */
export function normalMode(raw: unknown): StartMode | null {
  if (raw === "manual") return "default";
  return (MODE_ORDER as readonly unknown[]).includes(raw) ? (raw as StartMode) : null;
}

/** Position in {@link MODE_ORDER}; an unknown mode is above all of them. Pure. */
export function modeRank(raw: unknown): number {
  const m = normalMode(raw);
  return m === null ? MODE_ORDER.length : MODE_ORDER.indexOf(m);
}

/** Who started this process: the person, or a session (named when its key is known). */
export type Starter = { kind: "person" } | { kind: "session"; key: string | null };

const SESSION_KEY = /^[a-z][a-z0-9-]*\/[^/\s]{1,64}\/[A-Za-z0-9][A-Za-z0-9-]{3,63}$/;
/** Set by the agent programs in every process they run (Claude Code, Codex). */
export const INSIDE_AGENT: readonly string[] = ["CLAUDECODE", "CODEX_THREAD_ID", "CODEX_SANDBOX"];

/** What the host itself knows about this process, which no environment variable can change. */
export interface HostFacts {
  /** The hosted session whose pane this process runs in, when the registry names it. */
  hostedKey: string | null;
  /** Runs inside a pane of Agent Nexus's own tmux server. */
  inPane: boolean;
  /** A `claude` or `codex` process is among its parents. */
  underAgent: boolean;
}

export const NO_FACTS: HostFacts = { hostedKey: null, inPane: false, underAgent: false };

/** A process table row: parent pid and command line. */
export interface ProcRow {
  ppid: number;
  args: string;
}

const AGENT_PACKAGE = /\/@anthropic-ai\/claude-code\/|\/@openai\/codex\//;

/** A `claude` or `codex` program, or either one's npm package. Pure. */
export function isAgentProgram(args: string): boolean {
  const bin = path.basename(args.trim().split(/\s+/)[0] ?? "");
  return bin === "claude" || bin === "codex" || AGENT_PACKAGE.test(args);
}

/** The socket of an Agent Nexus tmux server (`tmux -L as-… …`), else null. */
function nexusSocket(args: string): string | null {
  const t = args.trim().split(/\s+/);
  if (path.basename(t[0] ?? "") !== "tmux") return null;
  const i = t.indexOf("-L");
  const socket = i >= 0 ? t[i + 1] : undefined;
  return socket && /^as-[A-Za-z0-9_-]+$/.test(socket) ? socket : null;
}

/**
 * Host facts from a process table: walk `self`'s parents; the parent whose own
 * parent is an Agent Nexus tmux server is the pane, and `paneKey` names its
 * session from that server and the registry (never from the server's command
 * line, which carries its first window's variables). `isAgent` decides which
 * parents count as an agent (default: {@link isAgentProgram}). Pure apart from
 * `paneKey`.
 */
export function processFacts(table: Map<number, ProcRow>, self: number, paneKey: (socket: string, panePid: number) => string | null, isAgent: (args: string) => boolean = isAgentProgram): HostFacts {
  let hostedKey: string | null = null;
  let inPane = false;
  let underAgent = false;
  const seen = new Set<number>([self]);
  let pid = table.get(self)?.ppid;
  while (pid !== undefined && pid > 1 && !seen.has(pid) && seen.size < 256) {
    seen.add(pid);
    const row = table.get(pid);
    if (!row) break;
    if (isAgent(row.args)) underAgent = true;
    const parent = table.get(row.ppid);
    const socket = parent ? nexusSocket(parent.args) : null;
    if (socket && !inPane) {
      inPane = true;
      hostedKey = paneKey(socket, pid);
    }
    pid = row.ppid;
  }
  return { hostedKey: hostedKey !== null && SESSION_KEY.test(hostedKey) ? hostedKey : null, inPane, underAgent };
}

/** `ps -o pid=,ppid=,args=` output as a table. Pure. */
export function parsePs(out: string): Map<number, ProcRow> {
  const table = new Map<number, ProcRow>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), args: m[3]! });
  }
  return table;
}

/** tmux in its usual places, else from PATH: a caller's PATH must not hide the pane's name. */
const TMUX_BINS = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux", "tmux"];

function paneKeyOnServer(socket: string, panePid: number): string | null {
  for (const tmux of TMUX_BINS) {
    try {
      const host = new TmuxHost(ROOT, { socket, tmux });
      const r = host.run(["list-panes", "-a", "-F", "#{pane_pid} #{window_id}"]);
      if (!r.ok) return null;
      const window = r.out.split("\n").map((l) => l.trim().split(" ")).find(([p]) => Number(p) === panePid)?.[1];
      if (!window) return null;
      return host.list().find((s) => s.window === window)?.key ?? null;
    } catch {
      // this tmux is not there; the next one, else the pane stays unnamed (still a session)
    }
  }
  return null;
}

/** This process's host facts; {@link NO_FACTS} where the process table cannot be read. */
export function hostFactsHere(): HostFacts {
  return readHostFacts() ?? NO_FACTS;
}

/** This process's host facts, or null where the process table cannot be read (Windows, no `ps`): a caller that must fail closed tells the two apart. */
export function readHostFacts(platform: NodeJS.Platform = process.platform): HostFacts | null {
  const table = readProcessTable(platform);
  return table === null ? null : processFacts(table, process.pid, paneKeyOnServer);
}

/** The process table, or null where it cannot be read (Windows, no `ps`). */
export function readProcessTable(platform: NodeJS.Platform = process.platform): Map<number, ProcRow> | null {
  if (platform === "win32") return null;
  // Absolute paths first: a caller's PATH must not hide the process table.
  for (const ps of ["/bin/ps", "/usr/bin/ps", "ps"]) {
    try {
      const r = spawnSync(ps, ["-ax", "-o", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 64 << 20 });
      if (r.error || r.status !== 0 || typeof r.stdout !== "string") continue;
      return parsePs(r.stdout);
    } catch {
      // the next one
    }
  }
  return null;
}

/**
 * Every starter this process may have, the host's own fact first, then the
 * names the environment offers. Without a pane the host names, being inside an
 * agent (by process or by marker) adds an unnamed session, so a name set by the
 * caller never stands alone. Empty: the person. Pure.
 */
export function startersFrom(env: Record<string, string | undefined>, facts: HostFacts): Starter[] {
  const out: Starter[] = [];
  let unnamed = facts.hostedKey === null && (facts.inPane || facts.underAgent || INSIDE_AGENT.some((k) => typeof env[k] === "string" && env[k] !== ""));
  for (const v of [facts.hostedKey, env.AGENT_SWITCH_HOST_PANE, env.AGENT_SWITCH_PARENT_SESSION]) {
    if (typeof v !== "string" || v === "") continue;
    if (!SESSION_KEY.test(v)) unnamed = true;
    else if (!out.some((s) => s.kind === "session" && s.key === v)) out.push({ kind: "session", key: v });
  }
  if (unnamed) out.push({ kind: "session", key: null });
  return out;
}

/** The highest mode a start may take, or null when the person started it (no ceiling); `why` says where it came from. */
export interface Ceiling {
  mode: StartMode | null;
  why: string;
}

/**
 * The ceiling for a start by `starter`. A session's mode is read through
 * `readMode` (its own record); when a named session's says nothing usable, the
 * ceiling is `plan`: it may run in plan, and an unknown mode never counts above
 * what the starter runs in. A starter with no name (inside an agent whose
 * session is not known) counts as `default`, the mode a session starts in when
 * nothing else is set. Pure.
 */
export function starterCeiling(starter: Starter, readMode: (key: string) => string | null): Ceiling {
  if (starter.kind === "person") return { mode: null, why: "started by the person" };
  if (!starter.key) return { mode: "default", why: "started from inside an agent session whose mode cannot be read, so it counts as default" };
  const mode = normalMode(readMode(starter.key));
  if (!mode) return { mode: "plan", why: `the starting session ${starter.key} records no mode Nexus can read (no transcript record, no pinned start), so it counts as plan, the strictest` };
  return { mode, why: `the starting session ${starter.key} runs in ${mode}` };
}

/** The strictest ceiling of all `starters`; none is the person. Ties keep the first (a named one). Pure. */
export function strictestCeiling(starters: Starter[], readMode: (key: string) => string | null): Ceiling {
  let best: Ceiling = starterCeiling({ kind: "person" }, readMode);
  for (const s of starters) {
    const c = starterCeiling(s, readMode);
    if (best.mode === null || modeRank(c.mode) < modeRank(best.mode)) best = c;
  }
  return best;
}

/** A start asked for a mode above its starter's. The message is the reason, shown as is. */
export class ModeAboveStarter extends Error {}

/**
 * Codex's flags for a mode, never above it. Codex cannot free edits while asking
 * for commands, so `acceptEdits` gets the stricter `default` flags. Pure.
 */
export function codexModeArgs(mode: StartMode): string[] {
  switch (mode) {
    case "plan":
      return ["--sandbox", "read-only", "--ask-for-approval", "never"];
    case "default":
    case "acceptEdits":
      return ["--sandbox", "read-only", "--ask-for-approval", "on-request"];
    case "auto":
      return ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"];
    case "dontAsk":
      return ["--sandbox", "workspace-write", "--ask-for-approval", "never"];
    case "bypassPermissions":
      return ["--dangerously-bypass-approvals-and-sandbox"];
  }
}

/**
 * A Codex account's own mode from the top-level `approval_policy` and
 * `sandbox_mode` of its config.toml, on the same order; null when it cannot be
 * sure (a key missing, a value it does not know, a `profile` that may override).
 */
export function codexConfigMode(dir: string): StartMode | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, "config.toml"), "utf8");
  } catch {
    return null;
  }
  const top: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const m = /^\s*([A-Za-z_]+)\s*=\s*"([^"]*)"/.exec(line);
    if (m) top[m[1]!] = m[2]!;
  }
  if (top.profile !== undefined) return null;
  return normalMode(codexPairMode(top.sandbox_mode, top.approval_policy));
}

/**
 * The permission-mode arguments for one start of `provider`. `asked` is the
 * mode the caller wants (Claude only); `accountDefault` reads the mode the
 * account would start in by itself (null: Claude's `default`; for Codex, not
 * known). Throws {@link ModeAboveStarter} when `asked` is above the ceiling.
 * Under a ceiling the mode is always pinned on the command line, at the
 * account's own mode when that is at or below the ceiling, else at the ceiling;
 * a provider that cannot be pinned is refused. Pure.
 */
export function startModeArgs(provider: ProviderId, asked: string | undefined, ceiling: Ceiling, accountDefault: () => string | null): string[] {
  if (asked !== undefined) {
    const mode = normalMode(asked);
    if (!mode) throw new Error(`${asked} is not a permission mode (one of ${MODE_ORDER.join(", ")})`);
    if (provider !== "claude") throw new Error(`a permission mode is set only for Claude members; ${provider} starts in its own configured mode`);
    if (ceiling.mode !== null && modeRank(mode) > modeRank(ceiling.mode)) {
      throw new ModeAboveStarter(`refused: permission mode ${mode} is above ${ceiling.mode}, the mode of what started it (${ceiling.why}). A member never runs in a mode above its starter's.`);
    }
    return ["--permission-mode", mode];
  }
  if (ceiling.mode === null) return [];
  const under = (own: StartMode | null): StartMode => (own !== null && modeRank(own) <= modeRank(ceiling.mode) ? own : ceiling.mode!);
  if (provider === "claude") return ["--permission-mode", under(normalMode(accountDefault() ?? "default"))];
  if (provider === "codex") return codexModeArgs(under(normalMode(accountDefault())));
  throw new ModeAboveStarter(`refused: ${provider}'s permission mode can be neither read nor set, and this start must stay at or below ${ceiling.mode}, the mode of what started it (${ceiling.why}).`);
}

/** The mode a hosted session's own (re)start pinned, from the host registry; null when it pinned none or Nexus does not host it. */
export function hostedStartMode(key: string, root: string = ROOT): string | null {
  return new TmuxHost(root).record(key)?.startMode ?? null;
}

/**
 * A session's mode from disk: a Claude session's newest transcript record, else
 * the mode its hosted start pinned; a Codex session's pinned start. Never the
 * account's default: a start that pinned a stricter mode runs below it, so the
 * default says nothing about the session (null: not known).
 */
export function sessionModeFromDisk(key: string): string | null {
  if (!SESSION_KEY.test(key)) return null;
  const [provider, account, sessionId] = key.split("/") as [string, string, string];
  if (provider === "claude") return lastPermissionMode(findTranscript(configDir("claude", account), sessionId)) ?? hostedStartMode(key);
  if (provider === "codex") return hostedStartMode(key);
  return null;
}

/**
 * The limit a start carries from a swarm started earlier (spawn roadmap 3.5): a
 * member that starts later — from the service, `swarm status` or "start anyway"
 * — has no starter of its own above it, so the swarm passes the limit its own
 * start was under. Like every name from the environment it can lower the
 * ceiling, never lift it; a value that is not a mode counts as `plan`.
 */
export const CEILING_ENV = "AGENT_NEXUS_START_CEILING";

/** `c`, or the passed limit `raw` when that is stricter. Pure. */
export function withPassedCeiling(c: Ceiling, raw: string | undefined): Ceiling {
  if (raw === undefined || raw === "") return c;
  const mode = normalMode(raw) ?? "plan";
  if (c.mode !== null && modeRank(c.mode) <= modeRank(mode)) return c;
  return { mode, why: normalMode(raw) ? `the swarm it belongs to was started under ${mode}` : "the limit its swarm passed could not be read, so it counts as plan, the strictest" };
}

/** The ceiling of this process's starter, read from disk, and never above a limit its swarm passed ({@link CEILING_ENV}). */
export function ceilingHere(env: Record<string, string | undefined> = process.env, facts: HostFacts = hostFactsHere()): Ceiling {
  return withPassedCeiling(strictestCeiling(startersFrom(env, facts), sessionModeFromDisk), env[CEILING_ENV]);
}
/**
 * The mode arguments for bringing an existing session back (`host respawn`,
 * `host adopt`, `takeover`, `view … terminal`). Its own mode is `recorded` (its
 * transcript), else `started` (what its hosted start pinned, so a session
 * before its first turn keeps it), else `accountDefault`. Under a ceiling it is
 * pinned as for a start: its own mode when at or below the ceiling, else the
 * ceiling; a mode above it is held down, never refused, so a model change still
 * works and the session never comes back above what restarted it. Without a
 * ceiling (the person) a recorded or started mode is kept, so a session pinned
 * when it started is not lifted to its account's default by coming back;
 * nothing known leaves the account's own start. The caller's flags never
 * enter. Pure.
 */
export function keepModeArgs(provider: ProviderId, recorded: string | null, ceiling: Ceiling, accountDefault: () => string | null, started: string | null = null): string[] {
  if (ceiling.mode === null) {
    const own = normalMode(recorded) ?? normalMode(started);
    if (own === null) return [];
    if (provider === "claude") return ["--permission-mode", own];
    return provider === "codex" ? codexModeArgs(own) : [];
  }
  return startModeArgs(provider, undefined, ceiling, () => recorded ?? started ?? accountDefault());
}

/** The line that says session `key` comes back below its own mode `own` because of `ceiling`; null when it does not. Pure. */
export function heldBelowOwn(key: string, own: string | null, ceiling: Ceiling): string | null {
  const mode = normalMode(own);
  if (ceiling.mode === null || mode === null || modeRank(mode) <= modeRank(ceiling.mode)) return null;
  return `${key} ran in ${mode}; it comes back in ${ceiling.mode}, the mode of what restarted it (${ceiling.why}).`;
}
