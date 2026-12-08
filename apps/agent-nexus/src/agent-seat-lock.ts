/**
 * One driver per agent seat (road-to-a-browser-the-agent-enters-by-its-own-door
 * 3.3, threat T6; contract: docs/contracts/browser-seat.md § Agent seat, 8).
 * The lock is `agent-browser.lock` in the profile folder, holding
 * `{ pid, session, startedAt, nonce }` (mode 0600). It is published complete:
 * written to a unique temp file first, then hard-linked into place, which
 * fails when a lock exists. No reader ever sees it empty or half-written.
 *
 * A second start is told who holds it. A lock whose pid no longer runs is
 * stale, and a lock that cannot be read counts as held: in both cases a start
 * fails closed and names the fix. Nothing clears a lock on its own; only a
 * person does (`agent-seat unlock`, `agent-seat remove`), and never a live one.
 * A holder re-checks its pid and nonce ({@link holdsAgentSeatLock}) right
 * before anything destructive.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { AGENT_LOCK_FILE } from "./agent-seat.js";

export interface AgentSeatLockHolder {
  pid: number;
  session: string;
  startedAt: string;
  /** Random per acquisition; "" in a lock written without one (never matches a holder). */
  nonce: string;
}

export interface AgentSeatLockDeps {
  /** Whether a process runs. An unknown answer (EPERM) counts as running. */
  alive: (pid: number) => boolean;
}

export const defaultAgentSeatLockDeps: AgentSeatLockDeps = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ESRCH";
    }
  },
};

/** Temp files a start writes before linking, and tombstones an unlock moves a lock to. */
const TEMP_SUFFIX = ".tmp";
const TOMB_SUFFIX = ".tomb";
/** A filesystem without hard links answers `link` with one of these. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const ATTEMPTS = 3;

export function agentSeatLockFileIn(dir: string): string {
  return path.join(dir, AGENT_LOCK_FILE);
}

export type AgentSeatLockState =
  | { state: "free" }
  | { state: "held"; holder: AgentSeatLockHolder }
  | { state: "stale"; holder: AgentSeatLockHolder }
  | { state: "malformed" };

function parse(raw: string): AgentSeatLockHolder | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!Number.isInteger(v.pid) || (v.pid as number) <= 0 || typeof v.session !== "string" || typeof v.startedAt !== "string") return null;
    return { pid: v.pid as number, session: v.session, startedAt: v.startedAt, nonce: typeof v.nonce === "string" ? v.nonce : "" };
  } catch {
    return null;
  }
}

/** The file's content; null when it does not exist. Any other read error throws. */
function readRaw(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

export function readAgentSeatLock(dir: string, deps: AgentSeatLockDeps = defaultAgentSeatLockDeps): AgentSeatLockState {
  let raw: string | null;
  try {
    raw = readRaw(agentSeatLockFileIn(dir));
  } catch {
    return { state: "malformed" };
  }
  if (raw === null) return { state: "free" };
  const holder = parse(raw);
  if (!holder) return { state: "malformed" };
  return deps.alive(holder.pid) ? { state: "held", holder } : { state: "stale", holder };
}

export interface AgentSeatLockRequest {
  pid: number;
  session: string;
  now?: Date;
}

export type AgentSeatLockResult =
  | { ok: true; lock: AgentSeatLockHolder }
  | { ok: false; reason: "held"; holder: AgentSeatLockHolder }
  | { ok: false; reason: "stale"; holder: AgentSeatLockHolder }
  | { ok: false; reason: "malformed" };

const lockContent = (h: AgentSeatLockHolder) => JSON.stringify(h) + "\n";
const newHolder = (pid: number, session: string, at: Date): AgentSeatLockHolder => ({ pid, session, startedAt: at.toISOString(), nonce: randomBytes(8).toString("hex") });

/** Create `file` exclusively and write it: the fallback where hard links do not exist. */
function writeExclusive(file: string, content: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(file, "wx", 0o600);
  } catch (e) {
    if (codeOf(e) === "EEXIST") return false;
    throw e;
  }
  try {
    fs.writeSync(fd, content);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/**
 * Put `content` at `file` complete, or return false when a lock is there.
 * The temp file is linked into place (atomic, EEXIST when taken). On a
 * filesystem without hard links this falls back to an exclusive create
 * followed by the write, so there a reader can catch the lock empty for the
 * instant in between (it reads as unreadable, so held).
 */
function publish(file: string, content: string): boolean {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}${TEMP_SUFFIX}`;
    if (!writeExclusive(tmp, content)) continue;
    try {
      fs.linkSync(tmp, file);
      return true;
    } catch (e) {
      const code = codeOf(e);
      if (code === "EEXIST") return false;
      // A removal holding the seat cleared our temp file as a leftover: start again.
      if (code === "ENOENT") continue;
      if (code && NO_HARD_LINKS.has(code)) return writeExclusive(file, content);
      throw e;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  return false;
}

/**
 * Take the seat for one driver. Fails closed on a live holder, a stale lock
 * (its pid no longer runs: a person clears it with `agent-seat unlock`) and
 * an unreadable one. Never moves, removes or replaces a lock.
 */
export function acquireAgentSeatLock(dir: string, req: AgentSeatLockRequest, deps: AgentSeatLockDeps = defaultAgentSeatLockDeps): AgentSeatLockResult {
  const file = agentSeatLockFileIn(dir);
  const lock = newHolder(req.pid, req.session, req.now ?? new Date());
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (publish(file, lockContent(lock))) return { ok: true, lock };
    const s = readAgentSeatLock(dir, deps);
    if (s.state === "held") return { ok: false, reason: "held", holder: s.holder };
    if (s.state === "stale") return { ok: false, reason: "stale", holder: s.holder };
    if (s.state === "malformed") return { ok: false, reason: "malformed" };
    // Free again: its holder released it meanwhile.
  }
  return { ok: false, reason: "malformed" };
}

export type AgentSeatUnlockResult =
  | { ok: true; cleared: false }
  | { ok: true; cleared: true; was: AgentSeatLockHolder | null }
  | { ok: false; reason: "held"; holder: AgentSeatLockHolder }
  | { ok: false; reason: "malformed" };

/** Put a lock moved to `tomb` back at `file`; false when another lock took the place meanwhile. */
function putBack(tomb: string, file: string): boolean {
  try {
    fs.linkSync(tomb, file);
  } catch (e) {
    const code = codeOf(e);
    if (code === "EEXIST") return false;
    if (!code || !NO_HARD_LINKS.has(code)) throw e;
    // Without hard links: rename, which would overwrite, so only onto a free place.
    if (fs.existsSync(file)) return false;
    fs.renameSync(tomb, file);
    return true;
  }
  fs.rmSync(tomb, { force: true });
  return true;
}

/**
 * A person's explicit clear (`agent-seat unlock`, `agent-seat remove`): remove
 * the lock only when its pid no longer runs or it cannot be read; a live
 * holder's lock is never touched. The lock is moved to a unique tombstone and
 * the tombstone re-read: when it is not the lock judged (a start published a
 * new one in between), it is put back and the holder named.
 */
export function clearStaleAgentSeatLock(dir: string, deps: AgentSeatLockDeps = defaultAgentSeatLockDeps): AgentSeatUnlockResult {
  const file = agentSeatLockFileIn(dir);
  let judged: string | null;
  try {
    judged = readRaw(file);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (judged === null) return { ok: true, cleared: false };
  const was = parse(judged);
  if (was && deps.alive(was.pid)) return { ok: false, reason: "held", holder: was };
  const tomb = `${file}.${randomBytes(6).toString("hex")}${TOMB_SUFFIX}`;
  try {
    fs.renameSync(file, tomb);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return { ok: true, cleared: false };
    throw e;
  }
  let moved: string | null;
  try {
    moved = readRaw(tomb);
  } catch {
    moved = null;
  }
  if (moved === judged) {
    fs.rmSync(tomb, { force: true });
    return { ok: true, cleared: true, was };
  }
  // Not the lock judged: someone else's, published after the look. Back it goes.
  const holder = moved === null ? null : parse(moved);
  if (!putBack(tomb, file)) fs.rmSync(tomb, { force: true });
  return holder ? { ok: false, reason: "held", holder } : { ok: false, reason: "malformed" };
}

const isHolder = (h: AgentSeatLockHolder | null, me: AgentSeatLockHolder): boolean => !!h && h.nonce !== "" && h.pid === me.pid && h.nonce === me.nonce;

/** Whether `me` (pid and nonce) still holds the seat: asked right before anything destructive. */
export function holdsAgentSeatLock(dir: string, me: AgentSeatLockHolder): boolean {
  try {
    const raw = readRaw(agentSeatLockFileIn(dir));
    return raw !== null && isHolder(parse(raw), me);
  } catch {
    return false;
  }
}

/** Remove the lock only when `me` (pid and nonce) holds it. No lock is a success that released nothing. */
export function releaseAgentSeatLock(dir: string, me: AgentSeatLockHolder): { ok: true; released: boolean } | { ok: false; holder: AgentSeatLockHolder | null } {
  const file = agentSeatLockFileIn(dir);
  let raw: string | null;
  try {
    raw = readRaw(file);
  } catch {
    return { ok: false, holder: null };
  }
  if (raw === null) return { ok: true, released: false };
  const holder = parse(raw);
  if (!isHolder(holder, me)) return { ok: false, holder };
  fs.rmSync(file, { force: true });
  return { ok: true, released: true };
}

/** Temp files and tombstones a process left when it died (seat removal clears them while it holds the seat). */
export function agentSeatLockLeftovers(dir: string): string[] {
  const prefix = `${AGENT_LOCK_FILE}.`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.startsWith(prefix) && (n.endsWith(TEMP_SUFFIX) || n.endsWith(TOMB_SUFFIX))).map((n) => path.join(dir, n));
}

/** Run `work` while holding the seat; the lock is released afterwards, also on a throw. A held seat never runs it. */
export async function withAgentSeatLock<T>(
  dir: string,
  req: AgentSeatLockRequest,
  work: (lock: AgentSeatLockHolder) => T | Promise<T>,
  deps: AgentSeatLockDeps = defaultAgentSeatLockDeps,
): Promise<{ ok: true; value: T } | Exclude<AgentSeatLockResult, { ok: true }>> {
  const got = acquireAgentSeatLock(dir, req, deps);
  if (!got.ok) return got;
  try {
    return { ok: true, value: await work(got.lock) };
  } finally {
    releaseAgentSeatLock(dir, got.lock);
  }
}

/** One line for a refused start, with its fix. `target`: the account as a command argument. */
export function agentSeatLockMessage(r: Exclude<AgentSeatLockResult, { ok: true }>, account: string, target: string): string {
  if (r.reason === "held") return `${account}'s agent seat is in use by pid ${r.holder.pid} (session ${r.holder.session}, since ${r.holder.startedAt}); one driver at a time. End that session first.`;
  if (r.reason === "stale") return `${account}'s agent seat lock names pid ${r.holder.pid} (session ${r.holder.session}, since ${r.holder.startedAt}), which no longer runs; nothing takes it over on its own. If no session drives the seat, clear it: agent-nexus browser agent-seat unlock ${target}`;
  return `${account}'s agent seat lock ${AGENT_LOCK_FILE} cannot be read, so the seat counts as in use. If no session drives it, clear it: agent-nexus browser agent-seat unlock ${target}`;
}
