/**
 * Reaching sessions from elsewhere (v3.2 Phases 2–3). Every stage is off until
 * the user turns it on, and each stage says who enforces what — the council
 * review of 2026-11-03 asked for that split instead of one promise for all:
 *
 *  - R1 Claude Remote Control: AS only adds `--remote-control <name>` when a
 *    hosted Claude session starts. Anthropic's channel decides which devices
 *    connect and how they are revoked; AS opens nothing and cannot limit it.
 *  - R2 own tunnel over SSH: `ssh <host> agent-nexus remote rpc`. SSH is the
 *    authentication, and an SSH login is the owner — it could run any command.
 *    `remote rpc` is a narrow convenience surface, not a sandbox.
 *  - R3 relay, and the phone web client inside the tailnet: not built.
 *  - Clips over SSH: `agent-nexus clip send <host>` dials the owner's own `ssh`,
 *    the other side runs `agent-nexus clip receive`; both refuse while `clips`
 *    is off (docs/contracts/clips.md § "To another machine").
 *    The same flag gates `clip devices show|sync` with a paired host (its live
 *    clip list, and collections merged by their op log; § "Devices and
 *    collection merge (C9)").
 *
 * What no remote path offers: changing a permission mode, model, setting,
 * agent or account; "always allow"; starting or ending a session.
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT, ensureRoot } from "./profiles.js";

export const REMOTE_FILE = path.join(ROOT, "remote.json");

export interface RemoteSettings {
  /** R1: accounts whose new hosted Claude sessions start with Remote Control. */
  remoteControlAccounts: string[];
  /** R2: `remote rpc` answers over SSH. */
  ssh: boolean;
  /** `clip send` dials and `clip receive` takes a clip. */
  clips: boolean;
}

const ACCOUNT = /^[A-Za-z0-9._-]{1,64}$/;

export function readRemote(file: string = REMOTE_FILE): RemoteSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch {
    /* absent → everything off */
  }
  const accts = Array.isArray(raw.remoteControlAccounts) ? raw.remoteControlAccounts.filter((a): a is string => typeof a === "string" && ACCOUNT.test(a)) : [];
  return { remoteControlAccounts: [...new Set(accts)], ssh: raw.ssh === true, clips: raw.clips === true };
}

/** The settings read from the file again on every access: a switch turned off mid-call is seen at the next check. */
export function liveRemote(file: string = REMOTE_FILE): RemoteSettings {
  return {
    get remoteControlAccounts() {
      return readRemote(file).remoteControlAccounts;
    },
    get ssh() {
      return readRemote(file).ssh;
    },
    get clips() {
      return readRemote(file).clips;
    },
  };
}

/** A temp file of its own (pid and a random part), then one rename: a reader never sees half a file. */
export function writeRemote(s: RemoteSettings, file: string = REMOTE_FILE): void {
  if (file === REMOTE_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ remoteControlAccounts: s.remoteControlAccounts, ssh: s.ssh, clips: s.clips }, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  replaceRetrying(tmp, file);
}

/** Rename `tmp` over `file`; a reader holding `file` open (the daemon's liveRemote) blocks it on Windows for a moment. */
export function replaceRetrying(tmp: string, file: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      if (!windowsBusy(e) || attempt >= 15) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      pause(Math.min(20 * attempt, 100));
    }
  }
}

const LOCK_WAIT_MS = 5_000;
/** A lock older than this is a writer that died without its `finally`; a write takes milliseconds. */
const LOCK_STALE_MS = 10_000;
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Windows answers EPERM/EACCES/EBUSY while a file is open elsewhere or deleted but not yet closed:
 * a lock the previous holder just unlinked refuses a new O_EXCL create with EPERM, not EEXIST.
 */
export function windowsBusy(e: unknown, platform: NodeJS.Platform = process.platform): boolean {
  const code = (e as NodeJS.ErrnoException)?.code;
  return platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

/** The lock's holder is gone: its pid no longer runs, or the lock is older than any write takes. */
function staleLock(lock: string): string | undefined {
  try {
    const body = fs.readFileSync(lock, "utf8");
    const pid = Number(body.split(" ")[0]);
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ESRCH") return body;
      }
    }
    return Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS ? body : undefined;
  } catch {
    return undefined; // gone already, or not readable yet: try to take it again
  }
}

/**
 * Serializes read-modify-write of remote.json across processes: `<file>.lock`, created O_CREAT|O_EXCL,
 * holds the writer's pid; removed in `finally`, and a lock whose pid is gone or that is older than
 * LOCK_STALE_MS is cleared. Without it `remote ssh on` could restore `clips: true` over a concurrent
 * `remote clips off`. `clip devices add|rm` serialize `clip-devices.json` the same way.
 */
export function withRemoteLock<T>(file: string, fn: () => T): T {
  if (file === REMOTE_FILE) ensureRoot();
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    let fd: number;
    try {
      fd = fs.openSync(lock, "wx", 0o600);
    } catch (e) {
      if (windowsBusy(e)) {
        if (Date.now() > deadline) throw new Error(`${path.basename(file)} is being changed by another agent-nexus; try again`);
        pause(2 + Math.floor(Math.random() * 8));
        continue;
      }
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const stale = staleLock(lock);
      if (stale !== undefined) {
        // Only the lock that was judged stale is removed, not one a third writer took meanwhile.
        try {
          if (fs.readFileSync(lock, "utf8") === stale) fs.unlinkSync(lock);
        } catch {
          /* someone else cleared it */
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`${path.basename(file)} is being changed by another agent-nexus; try again`);
      pause(2 + Math.floor(Math.random() * 8));
      continue;
    }
    try {
      fs.writeSync(fd, `${process.pid} ${Date.now()} ${randomUUID()}\n`);
    } finally {
      fs.closeSync(fd);
    }
    try {
      return fn();
    } finally {
      try {
        fs.unlinkSync(lock);
      } catch {
        /* already gone */
      }
    }
  }
}

/** One read-modify-write of remote.json under the writer lock. */
function updateRemote(file: string, change: (s: RemoteSettings) => RemoteSettings): RemoteSettings {
  return withRemoteLock(file, () => {
    const s = change(readRemote(file));
    writeRemote(s, file);
    return s;
  });
}

export function setRemoteControl(account: string, on: boolean, file: string = REMOTE_FILE): RemoteSettings {
  if (!ACCOUNT.test(account)) throw new Error(`not an account name: ${account}`);
  return updateRemote(file, (s) => ({ ...s, remoteControlAccounts: on ? [...new Set([...s.remoteControlAccounts, account])] : s.remoteControlAccounts.filter((a) => a !== account) }));
}

export function setSsh(on: boolean, file: string = REMOTE_FILE): RemoteSettings {
  return updateRemote(file, (s) => ({ ...s, ssh: on }));
}

export function setClips(on: boolean, file: string = REMOTE_FILE): RemoteSettings {
  return updateRemote(file, (s) => ({ ...s, clips: on }));
}

/** A Remote Control name from a title: letters, digits, space, `._-`, 1–60. Pure. */
export function remoteControlName(title: string): string {
  const n = title.replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return n || "agent-nexus";
}

/**
 * Extra argv for a hosted start: `--remote-control <name>` for Claude when the
 * session asked for it or its account has it on; nothing otherwise. Never a
 * permission mode. Pure.
 */
export function remoteControlArgs(provider: string, account: string, perSession: boolean, name: string, s: RemoteSettings): string[] {
  if (provider !== "claude") return [];
  if (!perSession && !s.remoteControlAccounts.includes(account)) return [];
  return ["--remote-control", remoteControlName(name)];
}

/** Every method `remote rpc` answers, with the scope it belongs to. Anything else does not exist. */
export const RPC_METHODS = {
  "needs.list": "view",
  "approval.allow_once": "approve",
  "approval.deny": "approve",
} as const;
export type RpcMethod = keyof typeof RPC_METHODS;

export interface RpcRequest {
  id: string | number;
  method: string;
  params?: Record<string, unknown>;
}

export type RpcResponse = { id: string | number | null; ok: true; result: unknown } | { id: string | number | null; ok: false; error: { code: "bad_request" | "not_implemented" | "rejected" | "off"; message: string } };

export interface RpcDeps {
  needs: () => unknown;
  answer: (key: string, approvalId: string, decision: "allow" | "deny") => Promise<{ status: "applied" | "rejected" | "expired" | "no-bridge"; reason: string }>;
}

const SESSION_KEY = /^(claude|codex|antigravity|acp)\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._:-]{1,128}$/;

/** One request line → one response. Pure over `deps`. */
export async function rpc(line: string, deps: RpcDeps, settings: RemoteSettings): Promise<RpcResponse> {
  let req: RpcRequest;
  try {
    req = JSON.parse(line);
  } catch {
    return { id: null, ok: false, error: { code: "bad_request", message: "not JSON" } };
  }
  const id = typeof req?.id === "string" || typeof req?.id === "number" ? req.id : null;
  if (id === null || typeof req.method !== "string") return { id, ok: false, error: { code: "bad_request", message: "id and method are required" } };
  if (!settings.ssh) return { id, ok: false, error: { code: "off", message: "remote over SSH is off (agent-nexus remote ssh on)" } };
  if (!Object.hasOwn(RPC_METHODS, req.method)) return { id, ok: false, error: { code: "not_implemented", message: `no remote method ${req.method.slice(0, 60)}` } };
  const m = req.method as RpcMethod;
  if (m === "needs.list") return { id, ok: true, result: deps.needs() };
  const p = req.params ?? {};
  const key = p.session;
  const approvalId = p.approval;
  if (typeof key !== "string" || !SESSION_KEY.test(key) || typeof approvalId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(approvalId))
    return { id, ok: false, error: { code: "bad_request", message: "session and approval must be valid ids" } };
  const r = await deps.answer(key, approvalId, m === "approval.deny" ? "deny" : "allow");
  return r.status === "applied" ? { id, ok: true, result: r } : { id, ok: false, error: { code: "rejected", message: r.status === "no-bridge" ? "no chat holds this session right now" : r.reason } };
}
