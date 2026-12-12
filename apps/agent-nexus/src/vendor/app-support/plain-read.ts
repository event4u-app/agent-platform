// Generated from packages/app-support by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The read, delete and lock side of `plain-dir.ts`: a folder found as it stands
 * (never created), and every listing, read, delete, chmod and lock in it checked
 * against the folder that was found. Node has no openat, so each path-based step
 * is checked again right before and after it; a folder swapped for a link
 * meanwhile yields nothing read, nothing removed and no lock released.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { asideConfined, stillConfined, type ConfinedDir } from "./plain-dir.js";

const plainName = (n: string): boolean => !!n && n === path.basename(n) && n !== "." && n !== "..";

/**
 * `<root>/<parts…>` as it stands, below the root's real path, reached through no
 * link: null when the root or a part is missing, not a folder, or a link or
 * junction leads elsewhere. Creates nothing.
 */
export function existingConfined(root: string, parts: readonly string[], message: (dir: string, realRoot: string) => string): ConfinedDir | null {
  if (!parts.every(plainName)) return null;
  try {
    const real = fs.realpathSync.native(root);
    const dir = path.join(real, ...parts);
    if (fs.realpathSync.native(dir) !== dir) return null;
    const st = fs.lstatSync(dir, { bigint: true });
    return st.isDirectory() ? { dir, message: message(dir, real), dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/** The names in the folder; empty when it is no longer the one checked, before or after the listing. */
export function listConfined(c: ConfinedDir): string[] {
  if (!stillConfined(c)) return [];
  let names: string[];
  try {
    names = fs.readdirSync(c.dir);
  } catch {
    return [];
  }
  return stillConfined(c) ? names : [];
}

/**
 * The bytes of the plain file `<c.dir>/<name>`, or null: a link at the name, a
 * file over `maxBytes`, a file swapped while it was opened, or the folder no
 * longer the one checked before the open or after the read. Reads exactly the
 * size it saw; a file that grows meanwhile is refused.
 */
export function readConfined(c: ConfinedDir, name: string, maxBytes: number = 16 * 1024 * 1024): Buffer | null {
  if (!plainName(name)) return null;
  const file = path.join(c.dir, name);
  let fd: number | null = null;
  try {
    if (!stillConfined(c)) return null;
    // Windows has no O_NOFOLLOW: refuse a link by lstat, then make sure the file opened is the one checked.
    const before = fs.lstatSync(file, { bigint: true });
    if (!before.isFile() || before.size > BigInt(maxBytes)) return null;
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > BigInt(maxBytes)) return null;
    const size = Number(opened.size);
    const buf = Buffer.alloc(size + 1);
    let len = 0;
    for (let k; len < buf.length && (k = fs.readSync(fd, buf, len, buf.length - len, null)) > 0; ) len += k;
    if (len !== size) return null;
    // The folder after the read: bytes opened through a parent swapped meanwhile are not returned.
    return stillConfined(c) ? buf.subarray(0, len) : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** `readConfined` as UTF-8 text. */
export function readConfinedText(c: ConfinedDir, name: string, maxBytes?: number): string | null {
  const b = readConfined(c, name, maxBytes);
  return b === null ? null : b.toString("utf8");
}

/**
 * Removes `<c.dir>/<name>` while the folder is still the one checked and the
 * entry is not a folder; a swapped folder is left alone. The entry is first
 * moved to a random name (`asideConfined`, which states the remaining window)
 * and removed only there; an entry that turns out to be a folder is moved back.
 * A stop before the remove leaves an `unlinking` entry that `recoverAsides`
 * removes, or puts back when it is a folder. True when something was removed.
 */
export function removeConfined(c: ConfinedDir | null, name: string): boolean {
  if (!c || !plainName(name) || !stillConfined(c)) return false;
  try {
    if (fs.lstatSync(path.join(c.dir, name)).isDirectory()) return false;
    const aside = asideConfined(c, name, "unlinking");
    if (aside === null) return false;
    if (fs.lstatSync(aside).isDirectory()) {
      fs.renameSync(aside, path.join(c.dir, name));
      return false;
    }
    fs.rmSync(aside, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Sets the folder to `mode` through a descriptor of the folder itself, opened
 * and matched by device and inode, so a folder swapped for a link is never the
 * one changed. No-op on Windows (no modes) and when the folder is not the one checked.
 */
export function chmodConfined(c: ConfinedDir, mode: number): void {
  if (process.platform === "win32" || !stillConfined(c)) return;
  let fd: number | null = null;
  try {
    fd = fs.openSync(c.dir, fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isDirectory() || st.dev !== c.dev || st.ino !== c.ino) return;
    if ((Number(st.mode) & 0o777) !== mode) fs.fchmodSync(fd, mode);
  } catch {
    // gone or not ours: nothing to change
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 9_000;

/**
 * Runs `fn` holding `<c.dir>/<name>.lock`, the same directory lock and
 * staleness rule as `withFileLockSync`, so both cooperate. The lock is made
 * only while the folder is the one checked, and released only while the folder
 * is still that one and the lock is the one this call made (device and inode):
 * a store moved or swapped while it was held never has another writer's lock
 * removed in its place.
 */
export function withConfinedLock<T>(c: ConfinedDir, name: string, fn: () => T, timeoutMs: number = LOCK_WAIT_MS): T {
  if (!plainName(name)) throw new Error(`${JSON.stringify(name)} is not a plain name`);
  const lockDir = path.join(c.dir, `${name}.lock`);
  const deadline = Date.now() + timeoutMs;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  const moved = () => new Error(`${c.message} (the folder changed; nothing was locked)`);
  let mine: fs.BigIntStats;
  for (let first = true; ; first = false) {
    // Every retry path passes here: a lock that never clears (a dangling link, a folder that will not go) times out.
    if (!first && Date.now() > deadline) throw new Error(`timed out waiting for the lock at ${lockDir}`);
    if (!stillConfined(c)) throw moved();
    try {
      fs.mkdirSync(lockDir);
      mine = fs.lstatSync(lockDir, { bigint: true });
      // Made through a folder swapped meanwhile: take our lock back out of there and hold nothing.
      if (!stillConfined(c)) {
        try {
          const st = fs.lstatSync(lockDir, { bigint: true });
          if (st.isDirectory() && st.dev === mine.dev && st.ino === mine.ino) fs.rmdirSync(lockDir);
        } catch {
          /* gone */
        }
        throw moved();
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows answers EPERM while another process is removing the lock folder.
      const busy = code === "EEXIST" || (process.platform === "win32" && code === "EPERM");
      if (!busy) throw err;
      if (code === "EEXIST") {
        let stale = false;
        try {
          stale = Date.now() - fs.statSync(lockDir).mtimeMs > LOCK_STALE_MS;
        } catch {
          continue;
        }
        if (stale && stillConfined(c)) {
          try {
            fs.rmdirSync(lockDir);
          } catch {
            /* raced with another taker */
          }
          continue;
        }
      }
      if (Date.now() > deadline) throw code === "EPERM" ? err : new Error(`timed out waiting for the lock at ${lockDir}`);
      Atomics.wait(nap, 0, 0, 10 + Math.floor(Math.random() * 15));
    }
  }
  try {
    return fn();
  } finally {
    try {
      const now = fs.lstatSync(lockDir, { bigint: true });
      if (stillConfined(c) && now.isDirectory() && now.dev === mine.dev && now.ino === mine.ino) fs.rmdirSync(lockDir);
    } catch {
      /* already gone */
    }
  }
}
