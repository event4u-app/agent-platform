/**
 * Which product owns the state folder, the `agent-switch` command, the
 * background service label and the desktop app's start at login. Exactly one
 * does at a time, and `owner.json` in the state folder records which. A
 * replace (`replace.ts`) is the only way the record changes hands; while one is
 * pending, `replace.json` fences both products.
 *
 * The record is read before anything installs, repoints or starts a writer.
 * A folder without a record belongs to whoever claims it first, which keeps
 * every install from before this record working.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "./locks.js";
import { OTHER, SELF, type Product } from "./other-product.js";

export const OWNER_FILE = "owner.json";
export const INTENT_FILE = "replace.json";

export interface OwnerRecord {
  v: 1;
  /** npm name of the owning product. */
  product: string;
  /** Raised on every hand-over; a replace's commit step uses it to tell whether it already ran. */
  generation: number;
  /** The CLI the command resolves to, as `activate` recorded it. */
  command: string | null;
  /** Service label (launchd, Task Scheduler) of the owner. */
  service: string;
  /** Bundle id of the desktop app whose login item may exist. */
  autostart: string;
  since: string;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw e;
  }
}

/** `read` throws when the file exists but cannot be read. */
export function parseOwner(read: () => string | null): OwnerRecord | null | "unreadable" {
  let text: string | null;
  try {
    text = read();
  } catch {
    return "unreadable";
  }
  if (text === null) return null;
  try {
    const d = JSON.parse(text);
    if (typeof d?.product !== "string" || typeof d?.generation !== "number") return "unreadable";
    return d as OwnerRecord;
  } catch {
    return "unreadable";
  }
}

/** The pending replace, if any. Unreadable counts as pending: it must not be skipped. */
export function parseIntent(read: () => string | null): Record<string, unknown> | null {
  let text: string | null;
  try {
    text = read();
  } catch {
    return {};
  }
  if (text === null) return null;
  try {
    const d = JSON.parse(text);
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

export const readOwner = (root: string) => parseOwner(() => readText(path.join(root, OWNER_FILE)));
export const readIntent = (root: string) => parseIntent(() => readText(path.join(root, INTENT_FILE)));

export function ownerRecord(to: Product, generation: number, command: string | null, since: string): OwnerRecord {
  return { v: 1, product: to.npm, generation, command, service: to.label, autostart: to.bundleId, since };
}

const nameOf = (npm: unknown): string => (npm === SELF.npm ? SELF.name : npm === OTHER.npm ? OTHER.name : String(npm ?? "another product"));

/** Why this product may not install, repoint or start a writer here; null when it may. */
export function fenceRefusal(root: string): string | null {
  const intent = readIntent(root);
  // Past its commit a replace only cleans up after the product it replaced; the new owner may run.
  const committedToSelf = intent?.to === SELF.npm && Array.isArray(intent.done) && intent.done.includes("commit");
  if (intent && !committedToSelf) {
    // The `agent-switch` command may be the product being replaced, or gone between the npm steps.
    const known = intent.to === SELF.npm || intent.to === OTHER.npm;
    const npx = `npx ${known ? intent.to : SELF.npm} replace`;
    return known
      ? `A replace of ${nameOf(intent.from)} with ${nameOf(intent.to)} is in progress (${path.join(root, INTENT_FILE)}). Retry after it finishes, or finish it with \`${npx} --recover\` (or undo it with \`${npx} --abort\`). Nothing was changed.`
      : `A replace is in progress, but its record cannot be read (${path.join(root, INTENT_FILE)}). If none is running, remove only that record with \`${npx} --abort --force\`. Nothing was changed.`;
  }
  const owner = readOwner(root);
  if (owner === "unreadable") {
    return `Cannot verify ownership of ${path.join(root, OWNER_FILE)}. Nothing was changed. If no replace is running, delete that file and run \`agent-switch activate\` to record this product as the owner again.`;
  }
  if (owner && owner.product !== SELF.npm) {
    return [
      `${nameOf(owner.product)} is installed for this user. It owns the state folder, the \`agent-switch\` command and the background service (${path.join(root, OWNER_FILE)}).`,
      `To use ${SELF.name} instead, replace it: \`npx ${SELF.npm} replace\`. It keeps your accounts, usage history and routing. Nothing was changed.`,
    ].join("\n");
  }
  return null;
}

export interface WriteDeps {
  renameSync(from: string, to: string): void;
  platform: NodeJS.Platform;
  wait(ms: number): void;
}

const machineWrite: WriteDeps = { renameSync: fs.renameSync, platform: process.platform, wait: (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) };

/** Temp file + rename. On Windows a reader or a virus scanner holding the
 *  record open refuses the rename for a moment (EPERM, EBUSY, EACCES): retried
 *  briefly as replace.ts does; on a final failure the temp file goes too. */
export function writeOwnerRecord(root: string, value: unknown, over: Partial<WriteDeps> = {}): void {
  const d = { ...machineWrite, ...over };
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, OWNER_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return d.renameSync(tmp, file);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (d.platform !== "win32" || attempt >= 15 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
        d.wait(Math.min(20 * attempt, 100));
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const writeRecord = (root: string, value: unknown) => writeOwnerRecord(root, value);

const stamp = () => new Date().toISOString();

/** Creates `file` with `text` only if it does not exist; false when it does.
 *  Written to a side file and linked into place: a killed process or a full
 *  disk never leaves a half record, which would lock the product out. */
export function createWhole(file: string, text: string): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.new`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.linkSync(tmp, file);
    return true;
  } catch (e: any) {
    if (e?.code === "EEXIST") return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * The one lock every change of hands takes: `claimOwner` here and in Agent
 * Nexus, and the release of a stale Nexus claim. A directory `owner.json.lock`
 * beside the record, removed on release and taken over when older than 10 s.
 */
export function withOwnerLock<T>(root: string, fn: () => T): T {
  return withFileLockSync(path.join(root, OWNER_FILE), fn);
}

/** Identifies the record as read: its bytes and its file time, so a rewrite
 *  with the same content (a confirming claim) still counts as a change. Null without a record. */
export function ownerToken(root: string): string | null {
  const file = path.join(root, OWNER_FILE);
  try {
    const text = fs.readFileSync(file);
    // ctime and inode change on a rename over the record even when the bytes and mtime do not.
    const st = fs.statSync(file, { bigint: true });
    const meta = `${st.mtimeNs}:${st.ctimeNs}:${st.ino}:${st.size}`;
    return createHash("sha256").update(text).update("\0").update(meta).digest("hex").slice(0, 40);
  } catch {
    return null;
  }
}

/** A lock this process took and can tell from a successor's. */
interface HeldLock {
  held(): boolean;
  release(): void;
}

/**
 * A fresh `<target>.lock` directory, the lock `withFileLockSync` takes, known
 * by inode and birth time so a lock that is no longer this one is seen and
 * never removed. The release fails closed: an existing lock, stale or not, is
 * never taken over and never waited for; it is null at once.
 */
function holdDirLock(target: string): HeldLock | null {
  const dir = `${target}.lock`;
  try {
    fs.mkdirSync(dir);
  } catch {
    return null;
  }
  const idOf = (): string | null => {
    try {
      const st = fs.statSync(dir);
      return `${st.ino}:${st.birthtimeMs}`;
    } catch {
      return null;
    }
  };
  const mine = idOf();
  const held = () => mine !== null && idOf() === mine;
  return {
    held,
    release: () => {
      if (!held()) return;
      try {
        fs.rmdirSync(dir);
      } catch {
        /* already gone */
      }
    },
  };
}

/** `replace.lock` as replace.ts takes it: an exclusive file with this pid. A
 *  replace finds this process alive and waits its turn; a lock already there is
 *  a replace running (or one that stopped half-way), and refuses the release:
 *  never taken over, also when its process is gone. */
function holdReplaceLock(root: string): HeldLock | null {
  const file = path.join(root, "replace.lock");
  const mine = `${process.pid}\n`;
  if (!createWhole(file, mine)) return null;
  const held = () => readText(file) === mine;
  return { held, release: () => void (held() && fs.rmSync(file, { force: true })) };
}

export type ReleaseCode = "offer-missing" | "replace" | "not-nexus" | "changed" | "cli-found" | "heartbeat" | "running" | "registered" | "locked";

export interface ReleaseRefusal {
  code: ReleaseCode;
  reason: string;
}

/** The longest the release holds its locks before it writes. Residual: the
 *  lock helpers of both products (withFileLockSync) break a lock directory as
 *  stale after 10 s; the release gives up at 4 s and checks the locks are still
 *  its own right before the rename, so only a process stalled for more than
 *  6 s between that check and the rename could still write after a takeover. */
const MAX_HOLD_MS = 4_000;

/**
 * Hands a record that names Agent Nexus to this product, generation + 1. The
 * slow probes (the service manager) ran before; here, under `replace.lock`,
 * `owner.json.lock` and `daemon.pid.lock` taken in that order (replace.ts takes
 * the first, `claimOwner` the second, a daemon's start the third; none of them
 * takes another), only file checks run: no pending replace, the record still the
 * one offered, and `recheck` (CLI search, file registrations, heartbeat, pid
 * file). An existing lock refuses at once: nothing is taken over. Before the write every lock
 * must still be this process's and held for less than {@link MAX_HOLD_MS}.
 * A rewrite rather than a removal: the replace's commit compares generations,
 * and a record started again at 1 could look like a commit that already ran.
 */
export function releaseOtherClaim(
  root: string,
  offered: string | null,
  recheck: () => ReleaseRefusal | null,
  now: () => string = stamp,
): ReleaseRefusal | null {
  if (!offered) return { code: "offer-missing", reason: "the release needs the owner record as it was offered (--offer)" };
  const taken: HeldLock[] = [];
  try {
    const since = Date.now();
    const replace = holdReplaceLock(root);
    if (!replace) return { code: "replace", reason: `a replace command is running or stopped half-way (${path.join(root, "replace.lock")})` };
    taken.push(replace);
    for (const target of [OWNER_FILE, "daemon.pid"]) {
      const lock = holdDirLock(path.join(root, target));
      if (!lock) return { code: "locked", reason: `${path.join(root, `${target}.lock`)} is held by another process` };
      taken.push(lock);
    }
    if (readIntent(root)) return { code: "replace", reason: `a replace is pending (${path.join(root, INTENT_FILE)})` };
    const owner = readOwner(root);
    if (owner === "unreadable" || owner?.product !== OTHER.npm) return { code: "not-nexus", reason: `the owner record no longer names ${OTHER.name}` };
    if (ownerToken(root) !== offered) return { code: "changed", reason: "the owner record changed since it was offered" };
    const why = recheck();
    if (why) return why;
    if (Date.now() - since > MAX_HOLD_MS || !taken.every((l) => l.held())) return { code: "locked", reason: "a lock was taken over while the release held it" };
    writeRecord(root, ownerRecord(SELF, owner.generation + 1, null, now()));
    return null;
  } finally {
    for (const lock of taken.reverse()) lock.release();
  }
}

/** Records this product as the owner, or confirms it. Throws when the other one owns the folder. */
export function claimOwner(root: string, command: string | null, now: () => string = stamp): void {
  withOwnerLock(root, () => claimUnlocked(root, command, now));
}

function claimUnlocked(root: string, command: string | null, now: () => string): void {
  let current = readOwner(root);
  if (current === null) {
    // The first claim is exclusive: two products claiming an empty folder at once get one owner.
    if (createWhole(path.join(root, OWNER_FILE), JSON.stringify(ownerRecord(SELF, 1, command, now()), null, 2) + "\n")) return;
    current = readOwner(root);
  }
  if (current === "unreadable" || current === null) throw new Error(`cannot verify ownership of ${path.join(root, OWNER_FILE)}`);
  if (current.product !== SELF.npm) throw new Error(`the state folder belongs to ${nameOf(current.product)}`);
  writeRecord(root, { ...current, ...ownerRecord(SELF, current.generation, command, current.since) });
}
