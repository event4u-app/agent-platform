/**
 * `agent-nexus view <session> chat|terminal` — the session bar's
 * `[Terminal | Chat]` switch (spec §6.2, road-to-agent-switch-v3-client
 * Phase 4). One conversation, one writer: to chat, the hosted window is parked
 * (its program replaced by a waiting notice) so the chat's bridge can resume
 * the conversation; to the terminal, the program comes back with `--resume`
 * once the bridge is gone. Only between turns, only for sessions hosted in
 * Agent Nexus, only for Claude and Codex.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { configDir, die, readBinaryPath, ROOT } from "../profiles.js";
import { provider as providerOf, type ProviderId } from "../providers.js";
import { chatMode, findTranscript, lastPermissionMode, settingsDefaultMode } from "../bridge/permission-mode.js";
import { ceilingHere, codexConfigMode, heldBelowOwn, keepModeArgs, type Ceiling } from "../start-mode.js";

const PERSON: Ceiling = { mode: null, why: "started by the person" };
import { KEY_RE, logDebug } from "../debug-log.js";
import { alive as pidAlive, InputLeases } from "../host/lease.js";
import { TmuxHost, type HostedSession } from "../host/tmux-host.js";
import { JUDGE_STAYS } from "../host/judge.js";
import { turnInFlight } from "../telemetry.js";
import { listSessions } from "../sessions.js";
import { readClearedEdges } from "../conversation-edges.js";
import { conversationIndex } from "../vendor/agent-core/index.js";

export class ViewRefused extends Error {}

/** Does `<configDir>/projects/<any>/<id>.jsonl` exist? No projects folder means no; any other read error counts as yes, so a resume is never dropped by mistake. */
export function hasClaudeTranscript(dir: string, id: string): boolean {
  const projects = path.join(dir, "projects");
  try {
    return fs.readdirSync(projects).some((p) => fs.existsSync(path.join(projects, p, `${id}.jsonl`)));
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** Providers whose terminal and chat share one conversation the bridge can resume. */
export const SHARED_CONVERSATION = new Set(["claude", "codex"]);

/** How the program comes back after the chat: resume the same conversation, in the permission
 *  mode it last ran in (the one set in the chat, if it was changed there). A Claude session without
 *  a conversation yet (no turn) starts again under its id instead. Pure. */
export function resumeArgs(provider: string, sessionId: string, hasConversation = true, mode: string | null = null): string[] {
  if (provider === "codex") return ["resume", sessionId];
  const inMode = mode ? ["--permission-mode", mode] : [];
  return hasConversation ? ["--resume", sessionId, ...inMode] : inMode;
}

/** The parked window's program: this CLI, printing a notice and waiting. */
export function parkedArgv(key: string, cli = process.argv[1]): string[] {
  return [process.execPath, cli, "host", "parked", key];
}

export interface ViewDeps {
  host: Pick<TmuxHost, "list" | "park" | "respawn" | "unparked">;
  /** Is a turn running in the session right now? */
  turnRunning: (key: string) => boolean;
  /** Does a live writer other than the terminal (a chat's bridge) hold the session? */
  writer: (key: string) => string | null;
  bin: (provider: string) => string;
  configDir: (provider: string, account: string) => string;
  parked: (key: string) => string[];
  /** Has the session a conversation to resume (a transcript)? */
  hasConversation: (key: string) => boolean;
  /** The permission mode the session last ran in, when it is one a chat runs in. */
  lastMode?: (key: string) => string | null;
  /** The ceiling of what switches it back (src/start-mode.ts `ceilingHere`); default: none (the person). */
  ceiling?: () => Ceiling;
  /** The mode the account would start it in by itself (Claude's settings, Codex's config.toml). */
  accountMode?: (provider: string, account: string) => string | null;
  /** Where the line goes that says it comes back below its own mode; default: stderr. */
  say?: (line: string) => void;
  /** Ask the chat's bridge holding `key` (only while it is still `writer`) to close and wait until it has gone. True when no writer holds it any more. */
  endChat?: (key: string, writer: string) => boolean;
  /** Hand a parked session over from a chat bridge this app lost track of (a reloaded window):
   *  it closes after any running turn and leaves the window parked. True when it has gone. */
  adoptChat?: (key: string, writer: string) => boolean;
  /** The parts of the conversation `key` is in, oldest first (road-to-a-window-that-keeps-its-conversation C1); default: the key alone. */
  partsOf?: (key: string) => readonly string[];
}

const partsOf = (d: ViewDeps, key: string): readonly string[] => {
  const parts = d.partsOf?.(key) ?? [key];
  return parts.includes(key) ? parts : [...parts, key];
};

/**
 * The hosted window of the conversation `key` is in: registered under the part it started as, which a
 * clear (in its terminal, or in a chat on it) leaves behind. Its own key first, then the newest part. Pure.
 */
export function hostedOf<S extends Pick<HostedSession, "key">>(key: string, hostedRows: readonly S[], parts: readonly string[]): S | undefined {
  return hostedRows.find((x) => x.key === key) ?? [...parts].reverse().map((p) => hostedRows.find((x) => x.key === p)).find((x) => x !== undefined);
}

function hosted(d: ViewDeps, key: string): HostedSession {
  const s = hostedOf(key, d.host.list(), partsOf(d, key));
  if (!s) throw new ViewRefused("Chat needs a session hosted in Agent Nexus");
  if (!SHARED_CONVERSATION.has(s.provider)) throw new ViewRefused(`${s.provider} sessions keep the view they started in`);
  return s;
}

/** A writer on any part of the window's conversation, with the part it holds; `except` is the caller itself. */
function writerOf(d: ViewDeps, s: HostedSession, except?: string): { key: string; writer: string } | null {
  for (const key of [...partsOf(d, s.key)].reverse()) {
    const w = d.writer(key);
    if (w && w !== except) return { key, writer: w };
  }
  return null;
}

/** Terminal → chat: park the window. The caller then starts the bridge. Already parked (the chat
 *  was the last view): a bridge still holding it from before is handed over, so a new one can start. */
export function toChat(d: ViewDeps, key: string): HostedSession {
  const s = hosted(d, key);
  // A judge (swarm 4.5): the chat's bridge would resume it without its read-only settings (review H8).
  if (s.readOnly) throw new ViewRefused(`${s.key}: ${JUDGE_STAYS}`);
  if (s.parked) {
    const w = writerOf(d, s);
    if (!w) return s;
    if (!d.adoptChat?.(w.key, w.writer)) throw new ViewRefused(`${key} is open in a chat elsewhere (${w.writer}), or that chat is still in a turn — try again after it`);
    return hosted(d, key);
  }
  if (d.turnRunning(key)) throw new ViewRefused("a turn is running — switch after this turn");
  const w = writerOf(d, s);
  // A chat bridge this app lost track of, still holding the session beside its terminal: handed over first.
  if (w && !d.adoptChat?.(w.key, w.writer)) throw new ViewRefused(`${key} already has a writer (${w.writer})`);
  return d.host.park(s.key, d.parked(s.key));
}

/** Chat → terminal: bring the program back, resuming the conversation. Idempotent.
 *  `takeOver` is the person's own switch: a chat bridge still holding the session (one a
 *  reloaded app window lost track of) is asked to close first; the bridge waits for a turn to end.
 *  `asHolder` is the bridge restoring its own window before it lets go of the lease. */
export function toTerminal(d: ViewDeps, key: string, opts: { takeOver?: boolean; asHolder?: string } = {}): HostedSession {
  let s = hosted(d, key);
  if (!s.parked) return s;
  // 4.8: settled before any chat is ended — it comes back no higher than what switches it back.
  const ceiling = d.ceiling?.() ?? PERSON;
  const w = writerOf(d, s, opts.asHolder);
  if (w) {
    if (!opts.takeOver || !d.endChat) throw new ViewRefused(`the chat still holds ${w.key} (${w.writer}); close the chat first`);
    if (d.turnRunning(w.key)) throw new ViewRefused("a turn is running in the chat — switch after this turn");
    if (!d.endChat(w.key, w.writer)) throw new ViewRefused(`the chat on ${w.key} (${w.writer}) has not closed yet — a turn may still be running; it switches to the terminal when the chat ends`);
    // The bridge brings the terminal back itself when it ends.
    s = hosted(d, key);
    if (!s.parked) return s;
  }
  // The window comes back in the session that runs now: the newest part with a conversation (a clear moved it on).
  const resumeKey = [...partsOf(d, s.key)].reverse().find((k) => d.hasConversation(k));
  const sessionId = resumeKey ? (resumeKey.split("/")[2] ?? s.sessionId) : s.sessionId;
  // In its own mode (the chat's last, else what its start pinned), never above the ceiling (src/start-mode.ts `keepModeArgs`).
  const recorded = d.lastMode?.(resumeKey ?? s.key) ?? null;
  const started = s.startMode ?? null;
  const accountMode = () => d.accountMode?.(s.provider, s.account) ?? null;
  const mode = keepModeArgs(s.provider as ProviderId, recorded, ceiling, accountMode, started);
  const held = heldBelowOwn(s.key, recorded ?? started ?? accountMode(), ceiling);
  if (held) (d.say ?? ((l: string) => console.error(l)))(held);
  const back = d.host.respawn(s.key, { provider: s.provider, account: s.account, configDir: d.configDir(s.provider, s.account), cwd: s.cwd, bin: d.bin(s.provider), args: [...resumeArgs(s.provider, sessionId, resumeKey !== undefined), ...mode] });
  d.host.unparked(back.key);
  return { ...back, parked: undefined };
}

export function realViewDeps(): ViewDeps {
  const host = new TmuxHost(ROOT);
  const leases = new InputLeases(ROOT);
  return {
    host,
    // Claude's transcript says whether a turn is open; Codex is checked by its bridge (app-server).
    turnRunning: (key) => {
      const [provider, account, id] = key.split("/");
      if (provider !== "claude" || !account || !id) return false;
      const row = listSessions(configDir("claude", account), 50).find((r) => r.sessionId === id);
      return !!row?.file && turnInFlight(row.file, Date.now(), 120_000);
    },
    writer: (key) => {
      const l = leases.read(key);
      return l && !leases.stale(l) ? `${l.holder.kind} ${l.holder.id}` : null;
    },
    bin: (p) => readBinaryPath(p as "claude" | "codex") ?? providerOf(p as "claude" | "codex").binary,
    configDir: (p, a) => configDir(p as "claude" | "codex", a),
    parked: (key) => parkedArgv(key),
    hasConversation: (key) => {
      const [provider, account, id] = key.split("/");
      if (provider !== "claude" || !account || !id) return true;
      return hasClaudeTranscript(configDir("claude", account), id);
    },
    lastMode: (key) => {
      const [provider, account, id] = key.split("/");
      if (provider !== "claude" || !account || !id) return null;
      return chatMode(lastPermissionMode(findTranscript(configDir("claude", account), id)));
    },
    ceiling: () => ceilingHere(),
    accountMode: (p, a) => (p === "codex" ? codexConfigMode(configDir("codex", a)) : p === "claude" ? settingsDefaultMode(configDir("claude", a)) : null),
    endChat: (key, writer) => endBridge(leases, key, { expect: writer }),
    partsOf: (key) => {
      const [provider, account] = key.split("/");
      // A key is checked before it names a file: no path parts in its account.
      if (provider !== "claude" || !KEY_RE.test(key) || account === "." || account === "..") return [key];
      return conversationIndex(readClearedEdges(provider, [account]))(key).parts;
    },
    adoptChat: (key, writer) => endBridge(leases, key, { expect: writer, signal: (pid) => process.kill(pid, "SIGUSR2"), only: sameApp }),
  };
}

/** Is `pid` a bridge of the app that runs this CLI (its parent), or one whose app has gone (re-parented to init)? */
export function sameApp(pid: number, parentOf: (pid: number) => number | null = processParent): boolean {
  const p = parentOf(pid);
  return p !== null && (p === process.ppid || p === 1);
}

function processParent(pid: number): number | null {
  const r = spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" });
  const n = Number(r.stdout?.trim());
  return r.status === 0 && Number.isInteger(n) && n > 0 ? n : null;
}

/** How long an explicit switch waits for a chat's bridge to close. */
export const END_CHAT_WAIT_MS = 10_000;

/** SIGTERM the bridge holding `key` (after any running turn it closes its agent, gives the window
 *  its program back and releases the lease), then wait for its process to end. Only a bridge is
 *  ever ended, and only the one that was checked (`expect`, as `writer` reports it). */
export function endBridge(leases: InputLeases, key: string, o: { expect?: string; waitMs?: number; signal?: (pid: number) => void; only?: (pid: number) => boolean } = {}): boolean {
  const { waitMs = END_CHAT_WAIT_MS, signal = (pid: number) => process.kill(pid, "SIGTERM") } = o;
  const l = leases.read(key);
  if (!l || leases.stale(l)) return true;
  if (!l.holder.id.startsWith("bridge:") || l.holder.pid === process.pid) return false;
  if (o.expect !== undefined && o.expect !== `${l.holder.kind} ${l.holder.id}`) return false;
  if (o.only && !o.only(l.holder.pid)) return false;
  try {
    signal(l.holder.pid);
  } catch {
    // gone already
  }
  const end = Date.now() + waitMs;
  while (pidAlive(l.holder.pid) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  if (pidAlive(l.holder.pid)) return false;
  const now = leases.read(key);
  return !now || leases.stale(now);
}

/** After a chat's bridge ends: a parked hosted session gets its terminal back. Never throws. */
export function restoreAfterChat(key: string, deps?: ViewDeps, asHolder?: string): string | null {
  try {
    if (!deps && !TmuxHost.available()) return null;
    const d = deps ?? realViewDeps();
    // A chat that cleared ends under a later part than the one its window is registered under.
    const s = hostedOf(key, d.host.list(), partsOf(d, key));
    if (!s?.parked) return null;
    return toTerminal(d, s.key, { asHolder }).key;
  } catch {
    return null;
  }
}

export function cmdView(arg: string | undefined, to: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg || (to !== "chat" && to !== "terminal")) die("usage: agent-nexus view <session> chat|terminal [--json]");
  if (!TmuxHost.available()) die("Chat needs a session hosted in Agent Nexus (hosting needs tmux)");
  const t0 = Date.now();
  try {
    const s = to === "chat" ? toChat(realViewDeps(), arg) : toTerminal(realViewDeps(), arg, { takeOver: true });
    logDebug({ kind: "view", what: `to ${to}`, key: arg, ok: true, ms: Date.now() - t0 });
    if (flags.json) console.log(JSON.stringify({ ok: true, key: s.key, view: to }));
    else console.log(to === "chat" ? `${s.key} is open in the chat view; its window waits until the chat closes.` : `${s.key} is back in its terminal.`);
  } catch (err) {
    logDebug({ kind: "view", what: `to ${to}`, key: arg, ok: false, ms: Date.now() - t0, error: (err as Error).message });
    if (!(err instanceof ViewRefused)) throw err;
    if (flags.json) {
      console.log(JSON.stringify({ ok: false, error: err.message }));
      process.exitCode = 2;
      return;
    }
    die(err.message);
  }
}
