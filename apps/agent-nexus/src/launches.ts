/**
 * What Agent Nexus meant to start, and what became of it.
 *
 * A launch record is intent, never proof: it is written before the spawn, filled
 * in best-effort while the session runs, and its status is derived on every
 * read from what can still be observed (a lease, a pid file, the agent child's
 * command line, the transcript). `ended_at` is a hint; the usual end — the app
 * being killed — leaves it empty.
 *
 * The launch path writes through its own short connection with a 150 ms busy
 * bound and no DDL beyond one `IF NOT EXISTS`, so a locked or broken store skips
 * the write and never holds up a start. Privacy: no prompt or answer text, only
 * whether a first prompt happened.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { liveSessions } from "./api.js";
import { logDebug } from "./debug-log.js";
import { cleanForStore, cleanJson } from "./store-guard.js";
import { InputLeases, LEASE_TTL_MS } from "./host/lease.js";
import { openDriverSync, type Driver } from "./store/driver.js";
import { LAUNCHES_SCHEMA, sessionKey } from "./store/store.js";

export type LaunchOrigin = "as-chat" | "as-terminal" | "as-pty";
export type LaunchStatus = "live" | "unknown" | "paused" | "interrupted" | "failed" | "ended";
export type Liveness = "live" | "dead" | "unknown";
export type Probe = "alive" | "dead" | "unknown";

export interface LaunchRecord {
  id: string;
  provider: string;
  account: string;
  sessionId: string | null;
  origin: LaunchOrigin;
  cwd: string;
  mode: string | null;
  model: string | null;
  startedAt: string;
  pid: number | null;
  childPid: number | null;
  firstPromptAt: string | null;
  lastAliveAt: string | null;
  endedAt: string | null;
  /** 'user' when the person closed the chat (or quit the terminal session) on purpose. */
  closedReason: string | null;
  failReason: string | null;
  resumeError: string | null;
  resumeErrorAt: string | null;
  dismissedAt: string | null;
}

/** What every write carries, so whichever write lands first creates the record. */
export interface LaunchBase {
  id: string;
  provider: string;
  account: string;
  sessionId: string | null;
  origin: LaunchOrigin;
  cwd: string;
  mode?: string | null;
  model?: string | null;
  startedAt: string;
}

export interface LaunchPatch {
  pid?: number | null;
  childPid?: number | null;
  firstPromptAt?: string;
  lastAliveAt?: string;
  endedAt?: string;
  closedReason?: string;
  failReason?: string;
}

/** Inconclusive this long past the last alive sign: shown as paused, flagged uncertain. */
export const UNKNOWN_GIVE_UP_MS = 30 * 60_000;
/** Without `ps`, a transcript written this recently may belong to a running orphan. */
export const QUIET_MS = 60_000;
export const ALIVE_EVERY_MS = 60_000;
const LAUNCH_BUSY_MS = 150;
const MAX_RECORDS = 500;
const DAY = 86_400_000;
const LAUNCH_ID = /^[A-Za-z0-9._-]{4,64}$/;

// --- derived status (pure) ------------------------------------------------------------------

export interface Derived {
  /** null: nothing to show (an idle start nobody typed into). */
  status: LaunchStatus | null;
  /** Read as not running only because nothing could tell for 30 minutes; it may still run. */
  uncertain?: boolean;
}

export function deriveStatus(r: LaunchRecord, ev: { liveness: Liveness; transcript: boolean }, nowMs: number, bootMs: number): Derived {
  const aliveAt = Date.parse(r.lastAliveAt ?? r.startedAt);
  // Nothing started before the machine booted can still run.
  const liveness = aliveAt < bootMs ? "dead" : ev.liveness;
  if (liveness === "live") return { status: "live" };
  let uncertain = false;
  if (liveness === "unknown") {
    if (!(nowMs - aliveAt > UNKNOWN_GIVE_UP_MS)) return { status: "unknown" };
    uncertain = true;
  }
  const status: LaunchStatus | null = r.failReason
    ? "failed"
    : !ev.transcript && !r.firstPromptAt
      ? null
      : r.closedReason === "user"
        ? "ended"
        : ev.transcript
          ? "paused"
          : "interrupted";
  return status && uncertain ? { status, uncertain } : { status };
}

/** The `launch` object on a `sessions --json` row; every field but `id` optional. */
export function launchJson(r: LaunchRecord, d: Derived): Record<string, string | boolean> {
  return {
    id: r.id,
    ...(r.lastAliveAt ? { lastAliveAt: r.lastAliveAt } : {}),
    ...(r.failReason ? { failReason: r.failReason } : {}),
    ...(r.resumeError ? { resumeError: r.resumeError } : {}),
    ...(r.resumeErrorAt ? { resumeErrorAt: r.resumeErrorAt } : {}),
    ...(r.closedReason ? { closedReason: r.closedReason } : {}),
    ...(d.uncertain ? { uncertain: true } : {}),
  };
}

// --- liveness -------------------------------------------------------------------------------

/** A chat: the bridge owns the lease, the agent is its child and can outlive it. */
export function chatLiveness(p: { lease: Probe; pidFile: Probe; child: Probe; owner: Probe; quiet: Probe }): Liveness {
  if (p.lease === "alive" || p.pidFile === "alive" || p.child === "alive") return "live";
  // The transcript's age is asked only when the child could not be checked.
  const child = p.child === "unknown" ? p.quiet : p.child;
  return p.lease === "dead" && p.pidFile === "dead" && child === "dead" && p.owner === "dead" ? "dead" : "unknown";
}

/** A terminal or pty start: `run` blocks in its spawn, so the pid file is the evidence. */
export function terminalLiveness(p: { pidFile: Probe; owner: Probe }): Liveness {
  if (p.pidFile === "alive") return "live";
  return p.pidFile === "dead" && p.owner === "dead" ? "dead" : "unknown";
}

export interface LivenessDeps {
  nowMs: number;
  bootMs: number;
  /** `kill(pid, 0)`: ESRCH is dead, EPERM unknown. */
  signal(pid: number): Probe;
  /** The process's command line; null when there is no such process, undefined when it cannot be read. */
  command(pid: number): string | null | undefined;
  /** Session ids a live Claude pid file names on the account; null when unreadable. */
  liveIds(provider: string, account: string): ReadonlySet<string> | null;
  lease(key: string): { pid: number; renewedAt: string } | null;
}

/**
 * The evidence of 4.3 for one record. `transcriptMtimeMs` feeds the quiet check;
 * `rowLive` is a live mark the scan already proved (a registry pid file, a hosted
 * window). Any probe that throws makes the whole answer unknown, never dead.
 */
export function gatherLiveness(r: LaunchRecord, transcriptMtimeMs: number | null, d: LivenessDeps, rowLive = false): Liveness {
  if (rowLive) return "live";
  try {
    const probe = (pid: number | null, marker: (cmd: string) => boolean | null): Probe => {
      if (pid === null) return "unknown";
      const s = d.signal(pid);
      if (s !== "alive") return s;
      const cmd = d.command(pid);
      if (cmd === undefined) return "unknown";
      if (cmd === null) return "dead";
      const hit = marker(cmd);
      return hit === null ? "unknown" : hit ? "alive" : "dead";
    };
    const ids = r.provider === "claude" && r.sessionId ? d.liveIds(r.provider, r.account) : new Set<string>();
    const pidFile: Probe = ids === null ? "unknown" : r.sessionId && ids.has(r.sessionId) ? "alive" : "dead";
    if (r.origin !== "as-chat") {
      const owner = r.pid === null ? "dead" : probe(r.pid, (c) => /\brun\b/.test(c));
      return terminalLiveness({ pidFile, owner });
    }
    let lease: Probe = "dead";
    const held = r.sessionId ? d.lease(sessionKey(r.provider, r.account, r.sessionId)) : null;
    if (held && d.signal(held.pid) !== "dead" && d.nowMs - Date.parse(held.renewedAt) <= LEASE_TTL_MS) lease = "alive";
    if (lease === "alive" || pidFile === "alive") return "live";
    // AS minted the Claude id and passed it on the command line; a Codex chat's child is its app-server.
    const child = probe(r.childPid, (c) => (r.provider === "codex" ? c.includes("app-server") : r.sessionId ? c.includes(r.sessionId) : null));
    const owner = r.pid === null ? "dead" : probe(r.pid, (c) => /\bbridge\b/.test(c));
    const quiet: Probe = transcriptMtimeMs !== null && d.nowMs - transcriptMtimeMs < QUIET_MS ? "unknown" : "dead";
    return chatLiveness({ lease, pidFile, child, owner, quiet });
  } catch {
    return "unknown";
  }
}

export function bootMs(now = Date.now()): number {
  return now - os.uptime() * 1000;
}

export function defaultLivenessDeps(root: string, configDirOf: (provider: string, account: string) => string, now = Date.now()): LivenessDeps {
  const leases = new InputLeases(root);
  const ids = new Map<string, ReadonlySet<string>>();
  return {
    nowMs: now,
    bootMs: bootMs(now),
    signal(pid) {
      try {
        process.kill(pid, 0);
        return "alive";
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "ESRCH" ? "dead" : "unknown";
      }
    },
    command(pid) {
      if (process.platform === "win32") return undefined;
      const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 2000 });
      if (r.error) return undefined;
      return r.status === 0 ? r.stdout.trim() || null : null;
    },
    liveIds(provider, account) {
      const k = `${provider}/${account}`;
      if (!ids.has(k)) ids.set(k, new Set(liveSessions(configDirOf(provider, account)).flatMap((s) => (s.sessionId ? [s.sessionId] : []))));
      return ids.get(k)!;
    },
    lease(key) {
      const l = leases.read(key);
      return l ? { pid: l.holder.pid, renewedAt: l.renewedAt } : null;
    },
  };
}

// --- which `run` invocations are a session start --------------------------------------------

const VALUE_FLAGS = new Set(["--model", "--effort", "--permission-mode", "--add-dir", "--name", "--settings", "--mcp-config", "--append-system-prompt", "--system-prompt", "--fallback-model", "--agent", "--setting-sources"]);
const BOOL_FLAGS = new Set(["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--verbose", "--ide", "--strict-mcp-config", "--chrome", "--no-chrome"]);
const SUBCOMMANDS = new Set(["mcp", "update", "doctor", "config", "install", "plugin", "agents", "setup-token", "migrate-installer"]);
const SESSION_ID = /^[0-9A-Fa-f][0-9A-Fa-f-]{7,63}$/;

export type StartKind = { interactive: false } | { interactive: true; resumes: boolean; existing: string | null };

/**
 * Is `claude <args>` an interactive session start? A positive allowlist: any token
 * it does not know makes it "not a start", so a new flag costs a missing record,
 * never a changed invocation. Pure.
 */
export function classifyStart(args: readonly string[]): StartKind {
  const no = { interactive: false } as const;
  let resumes = false;
  let existing: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-")) {
      // Only one trailing prompt, and never a subcommand.
      if (i !== args.length - 1 || (i === 0 && SUBCOMMANDS.has(a))) return no;
      continue;
    }
    const eq = a.indexOf("=");
    const flag = eq > 0 ? a.slice(0, eq) : a;
    const inline = eq > 0 ? a.slice(eq + 1) : undefined;
    const next = () => (inline !== undefined ? inline : i + 1 < args.length ? args[++i] : undefined);
    if (flag === "--resume" || flag === "-r") {
      resumes = true;
      // Claude reads the next plain token as the session id (or a picker search term).
      const v = inline ?? (i + 1 < args.length && !args[i + 1].startsWith("-") ? args[++i] : undefined);
      existing = v && SESSION_ID.test(v) ? v : null;
      continue;
    }
    if (flag === "--continue" || flag === "-c") {
      if (inline !== undefined) return no;
      resumes = true;
      continue;
    }
    if (flag === "--session-id") {
      const v = next();
      if (!v || !SESSION_ID.test(v)) return no;
      resumes = true;
      existing = v;
      continue;
    }
    if (VALUE_FLAGS.has(flag)) {
      if (next() === undefined) return no;
      continue;
    }
    if (BOOL_FLAGS.has(flag) && inline === undefined) continue;
    return no;
  }
  return { interactive: true, resumes, existing };
}

// --- the store ------------------------------------------------------------------------------

/** The launch path's own connection: bounded busy wait, one IF NOT EXISTS, nothing else. */
export function openLaunchDb(file: string, busyMs = LAUNCH_BUSY_MS): Driver {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDriverSync(file);
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyMs))}`);
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // the dir is the user's own
    }
    db.exec(LAUNCHES_SCHEMA);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

let warned = false;
/** Run `fn` on a launch connection; a store failure or a lock is a skip, logged once per process. */
function bestEffort<T>(file: string, what: string, fn: (db: Driver) => T): T | null {
  let db: Driver | null = null;
  try {
    db = openLaunchDb(file);
    return fn(db);
  } catch (err) {
    if (!warned) {
      warned = true;
      logDebug({ kind: "error", what: `launch record skipped (${what})`, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // closing a broken handle
    }
  }
}

const UPSERT = `INSERT INTO launches (id, provider, account, session_id, origin, cwd, mode, model, started_at, pid, child_pid, first_prompt_at, last_alive_at, ended_at, closed_reason, fail_reason)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (id) DO UPDATE SET
  session_id = coalesce(launches.session_id, excluded.session_id),
  mode = coalesce(launches.mode, excluded.mode),
  model = coalesce(launches.model, excluded.model),
  pid = coalesce(launches.pid, excluded.pid),
  child_pid = coalesce(launches.child_pid, excluded.child_pid),
  first_prompt_at = coalesce(launches.first_prompt_at, excluded.first_prompt_at),
  last_alive_at = CASE WHEN excluded.last_alive_at > coalesce(launches.last_alive_at, '') THEN excluded.last_alive_at ELSE launches.last_alive_at END,
  ended_at = CASE WHEN excluded.ended_at > coalesce(launches.ended_at, '') THEN excluded.ended_at ELSE launches.ended_at END,
  closed_reason = coalesce(excluded.closed_reason, launches.closed_reason),
  fail_reason = coalesce(launches.fail_reason, excluded.fail_reason)`;

/** Idempotent and monotone: fills what is empty, moves times forward, never clears. False when skipped. */
export function writeLaunch(file: string, base: LaunchBase, patch: LaunchPatch): boolean {
  // A working folder, a model and the reasons pass the store guard; held in quarantine = skipped like a lock.
  const clean = cleanJson("store", { b: base, p: patch });
  if (clean === null) return false;
  const { b, p } = clean;
  return (
    bestEffort(file, "write", (db) => {
      db.run(UPSERT, b.id, b.provider, b.account, b.sessionId, b.origin, b.cwd, b.mode ?? null, b.model ?? null, b.startedAt, p.pid ?? null, p.childPid ?? null, p.firstPromptAt ?? null, p.lastAliveAt ?? null, p.endedAt ?? null, p.closedReason ?? null, p.failReason ?? null);
      return true;
    }) ?? false
  );
}

/** A resume of a session AS started: it runs again, so what said it ended is cleared. */
export function refreshLaunch(file: string, id: string, o: { pid: number | null; mode?: string | null; model?: string | null }, now = new Date()): boolean {
  return (
    bestEffort(file, "resume", (db) =>
      db.run(
        `UPDATE launches SET pid = ?, child_pid = NULL, mode = coalesce(?, mode), model = coalesce(?, model), last_alive_at = ?,
           ended_at = NULL, closed_reason = NULL, fail_reason = NULL, resume_error = NULL, resume_error_at = NULL, dismissed_at = NULL WHERE id = ?`,
        o.pid, o.mode ?? null, o.model ?? null, now.toISOString(), id,
      ).changes > 0,
    ) ?? false
  );
}

/** Bound by the process that owns the launch, never by recency. */
export function bindSession(file: string, id: string, sessionId: string): boolean {
  return bestEffort(file, "bind", (db) => db.run("UPDATE launches SET session_id = ? WHERE id = ? AND session_id IS NULL", sessionId, id).changes > 0) ?? false;
}

export function recordResumeError(file: string, id: string, message: string, now = new Date()): boolean {
  // Free error text from the provider's CLI: it passes the store guard first.
  const text = cleanForStore("store", message.slice(-1000));
  if (text === null) return false;
  return bestEffort(file, "resume error", (db) => db.run("UPDATE launches SET resume_error = ?, resume_error_at = ? WHERE id = ?", text, now.toISOString(), id).changes > 0) ?? false;
}

export function deleteLaunch(file: string, id: string): boolean {
  return bestEffort(file, "delete", (db) => db.run("DELETE FROM launches WHERE id = ?", id).changes > 0) ?? false;
}

export function findLaunch(file: string, provider: string, account: string, sessionId: string): LaunchRecord | null {
  return bestEffort(file, "read", (db) => {
    const row = db.get<Row>("SELECT * FROM launches WHERE provider = ? AND account = ? AND (session_id = ? OR id = ?) ORDER BY started_at DESC LIMIT 1", provider, account, sessionId, sessionId);
    return row ? fromRow(row) : null;
  });
}

/** For the `launches` command: errors surface, an unknown id is `false`. */
export function dismissLaunch(file: string, id: string, now = new Date()): boolean {
  return userWrite(file, (db) => db.run("UPDATE launches SET dismissed_at = coalesce(dismissed_at, ?) WHERE id = ?", now.toISOString(), id).changes > 0);
}

export function undismissLaunch(file: string, id: string): boolean {
  return userWrite(file, (db) => db.run("UPDATE launches SET dismissed_at = NULL WHERE id = ?", id).changes > 0);
}

function userWrite(file: string, fn: (db: Driver) => boolean): boolean {
  if (!fs.existsSync(file)) return false;
  const db = openLaunchDb(file, 5_000);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

type Row = Record<string, string | number | null>;
const s = (v: unknown) => (typeof v === "string" ? v : null);
const n = (v: unknown) => (typeof v === "number" || typeof v === "bigint" ? Number(v) : null);

function fromRow(r: Row): LaunchRecord {
  return {
    id: String(r.id),
    provider: String(r.provider),
    account: String(r.account),
    sessionId: s(r.session_id),
    origin: String(r.origin) as LaunchOrigin,
    cwd: String(r.cwd),
    mode: s(r.mode),
    model: s(r.model),
    startedAt: String(r.started_at),
    pid: n(r.pid),
    childPid: n(r.child_pid),
    firstPromptAt: s(r.first_prompt_at),
    lastAliveAt: s(r.last_alive_at),
    endedAt: s(r.ended_at),
    closedReason: s(r.closed_reason),
    failReason: s(r.fail_reason),
    resumeError: s(r.resume_error),
    resumeErrorAt: s(r.resume_error_at),
    dismissedAt: s(r.dismissed_at),
  };
}

export function readLaunches(db: Driver): LaunchRecord[] {
  try {
    return db.all<Row>("SELECT * FROM launches ORDER BY coalesce(last_alive_at, started_at) DESC").map(fromRow);
  } catch {
    return [];
  }
}

/** Read-only and without DDL: a list read never writes the store. An unreadable store is no records. */
export function readLaunchesFrom(file: string): LaunchRecord[] {
  if (!fs.existsSync(file)) return [];
  let db: Driver | null = null;
  try {
    try {
      db = openDriverSync(file, { readOnly: true });
      db.exec(`PRAGMA busy_timeout = ${LAUNCH_BUSY_MS}`);
      return readLaunches(db);
    } catch {
      db?.close();
      db = openDriverSync(file);
      db.exec(`PRAGMA busy_timeout = ${LAUNCH_BUSY_MS}`);
      return readLaunches(db);
    }
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // already gone
    }
  }
}

// --- writer for one launch ------------------------------------------------------------------

/** One launch's writes from the process that owns it; each one best-effort. */
export class LaunchWriter {
  private lastAlive = 0;

  constructor(readonly file: string, public base: LaunchBase, private readonly now: () => Date = () => new Date()) {}

  static newId(provider: string): string {
    return provider === "claude" ? crypto.randomUUID() : `l_${crypto.randomUUID()}`;
  }

  get id(): string {
    return this.base.id;
  }

  write(p: LaunchPatch): boolean {
    return writeLaunch(this.file, this.base, p);
  }

  /** At most once a minute unless forced. */
  alive(force = false): void {
    const t = this.now();
    if (!force && t.getTime() - this.lastAlive < ALIVE_EVERY_MS) return;
    this.lastAlive = t.getTime();
    this.write({ lastAliveAt: t.toISOString() });
  }

  end(o: { code?: number | null; transcript?: boolean; closedReason?: string } = {}): void {
    const at = this.now().toISOString();
    const failed = typeof o.code === "number" && o.code !== 0 && !o.transcript;
    this.write({ endedAt: at, lastAliveAt: at, ...(o.closedReason ? { closedReason: o.closedReason } : {}), ...(failed ? { failReason: `exit-${o.code}` } : {}) });
  }
}

// --- reconcile and retention ----------------------------------------------------------------

export interface ReconcileDeps {
  now: number;
  bootMs?: number;
  accounts(provider: string): readonly string[];
  transcript(r: LaunchRecord): boolean;
  liveness(r: LaunchRecord): Liveness;
  /** Keys the bounded scan reaches; without it no record is dropped as redundant. */
  scanned?: ReadonlySet<string>;
  busyMs?: number;
}

/**
 * Housekeeping only: correctness never waits for it (status is derived on read).
 * Runs at engine start and, bounded, at chat and run start. One bad record never
 * stops the rest. Deletes only what is redundant or the user dismissed.
 */
export function reconcileLaunches(file: string, deps: ReconcileDeps): { deleted: number; updated: number } {
  const out = { deleted: 0, updated: 0 };
  let db: Driver;
  try {
    db = openLaunchDb(file, deps.busyMs ?? LAUNCH_BUSY_MS);
  } catch {
    return out;
  }
  try {
    const now = deps.now;
    const boot = deps.bootMs ?? bootMs(now);
    const iso = new Date(now).toISOString();
    // Eviction order for the cap: dismissed, failed, dead with a transcript, the rest, interrupted last.
    const rank = new Map<string, number>();
    const drop = (id: string) => {
      db.run("DELETE FROM launches WHERE id = ?", id);
      out.deleted++;
    };
    for (const r of readLaunches(db)) {
      try {
        const aliveAt = Date.parse(r.lastAliveAt ?? r.startedAt);
        const age = (t: string | null) => (t ? now - Date.parse(t) : -Infinity);
        if (!deps.accounts(r.provider).includes(r.account)) {
          if (!r.dismissedAt) {
            db.run("UPDATE launches SET ended_at = coalesce(ended_at, ?), dismissed_at = ? WHERE id = ?", iso, iso, r.id);
            out.updated++;
          }
          rank.set(r.id, 0);
          continue;
        }
        const transcript = deps.transcript(r);
        if (r.pid === null && !transcript && !r.failReason && age(r.startedAt) > 60_000) {
          db.run("UPDATE launches SET fail_reason = 'never-started' WHERE id = ? AND fail_reason IS NULL", r.id);
          out.updated++;
          rank.set(r.id, 1);
          continue;
        }
        let liveness: Liveness;
        try {
          liveness = deps.liveness(r);
        } catch {
          liveness = "unknown";
        }
        const d = deriveStatus(r, { liveness, transcript }, now, boot);
        rank.set(r.id, r.dismissedAt ? 0 : d.status === "failed" ? 1 : transcript && d.status !== "live" && d.status !== "unknown" ? 2 : d.status === "interrupted" ? 4 : 3);
        if (d.status === "live" || d.status === "unknown" || d.uncertain) continue;
        if (d.status === "failed") {
          if ((r.dismissedAt && age(r.dismissedAt) > 14 * DAY) || (!r.dismissedAt && age(r.startedAt) > 30 * DAY)) drop(r.id);
        } else if (d.status === null) {
          if (now - aliveAt > DAY) drop(r.id);
        } else if (d.status === "interrupted") {
          if (r.dismissedAt && age(r.dismissedAt) > 30 * DAY) drop(r.id);
        } else if (now - aliveAt > 90 * DAY && r.sessionId && deps.scanned?.has(sessionKey(r.provider, r.account, r.sessionId))) {
          drop(r.id);
        }
      } catch {
        // the next record
      }
    }
    const left = readLaunches(db);
    if (left.length > MAX_RECORDS) {
      const order = left
        .map((r) => ({ id: r.id, rank: rank.get(r.id) ?? 3, at: Date.parse(r.lastAliveAt ?? r.startedAt) }))
        .sort((a, b) => a.rank - b.rank || a.at - b.at);
      for (const x of order.slice(0, left.length - MAX_RECORDS)) drop(x.id);
    }
  } finally {
    db.close();
  }
  return out;
}

/** The keys of sessions the host registry keeps (hosted tmux): their own record, no launch row. */
export function hostedKeys(root: string): Set<string> {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(root, "host", "sessions.json"), "utf8"));
    return new Set(o && typeof o === "object" ? Object.keys(o) : []);
  } catch {
    return new Set();
  }
}

export function validLaunchId(id: string): boolean {
  return LAUNCH_ID.test(id);
}
