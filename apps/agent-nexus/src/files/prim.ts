/**
 * Primitive writes of the file service that never replace an existing name and
 * leave every half-done state provably the service's own: a unique temporary name
 * (`.<name>.nexus-<tag>.tmp`, ours by its name) or an identity (dev + inode) the
 * caller records before the next write.
 *
 * Node has no renameat2(RENAME_NOREPLACE) or openat, so "no replace" is built from
 * atomic creates: a hard link (fails on an existing name), an exclusive mkdir or
 * create as a placeholder that a rename may replace only while it is still the
 * empty entry just made. The window that remains is documented in
 * docs/contracts/files.md (§ Residual risk).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { FileRefused, type Ident, identOf, sameIdent } from "./paths.js";

export interface MoveHooks {
  /** After a placeholder was made at `to` (its identity), before the rename: record it. */
  reserved?: (placeholder: Ident | null) => void;
}

const exists = (code: string | undefined) => code === "EEXIST" || code === "ENOTEMPTY";

/** True when an lstat finds something at `p` (a dangling link counts; existsSync would miss it). */
export function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** A temporary name beside `abs`, unique to `tag`: whatever carries it was made by this service. */
export function tmpBeside(abs: string, tag: string): string {
  return path.join(path.dirname(abs), `.${path.basename(abs).slice(0, 180)}.nexus-${tag}.tmp`);
}

/**
 * Move `from` to `to` without ever replacing what is at `to` (A6, A8). Keeps `from`'s identity.
 *
 * POSIX, a file: a hard link (refused on an existing name), then the old name goes.
 * Windows, a file: a placeholder, then a rename over it — a hard link would succeed on a
 * file another program holds without delete sharing and then leave two names when the old
 * one cannot be removed; the rename needs delete access up front and fails cleanly.
 * A folder: a placeholder that the rename may replace only while empty (POSIX); Windows
 * never renames a folder onto an existing name, so it is checked and the rename's own
 * refusal kept.
 */
export function moveNoReplace(from: string, to: string, hooks: MoveHooks = {}): void {
  const st = fs.lstatSync(from);
  const refuse = () => new FileRefused("exists", `${path.basename(to)} exists; nothing is overwritten`, { path: path.basename(to) });
  const win = process.platform === "win32";
  if (st.isFile() && !win) {
    try {
      fs.linkSync(from, to);
      fs.unlinkSync(from);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (exists(code)) throw refuse();
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "EMLINK" && code !== "ENOSYS") throw e;
      // No hard links on this volume (FAT, some network shares): a placeholder instead.
    }
  }
  if (st.isDirectory() && win) {
    if (present(to)) throw refuse();
    hooks.reserved?.(null);
    try {
      fs.renameSync(from, to);
    } catch (e) {
      if (present(to)) throw refuse(); // a folder appeared meanwhile: Windows refused to replace it
      throw e;
    }
    return;
  }
  try {
    if (st.isDirectory()) fs.mkdirSync(to, { mode: 0o700 });
    else fs.closeSync(fs.openSync(to, "wx", 0o600));
  } catch (e) {
    if (exists((e as NodeJS.ErrnoException).code)) throw refuse();
    throw e;
  }
  const ph = identOf(to);
  hooks.reserved?.(ph);
  const now = fs.lstatSync(to);
  // The placeholder is renamed over only while it is still the empty entry just made.
  if (!sameIdent(ph, { dev: now.dev, ino: now.ino }) || (now.isFile() && now.size !== 0) || (now.isDirectory() && fs.readdirSync(to).length > 0)) throw refuse();
  try {
    fs.renameSync(from, to);
  } catch (e) {
    removePlaceholder(to, ph); // ours, still empty: a locked source leaves nothing behind
    if (exists((e as NodeJS.ErrnoException).code)) throw refuse();
    throw e;
  }
}

/** Remove an empty placeholder at `p`, only when it is the one with identity `id`. */
export function removePlaceholder(p: string, id: Ident | null | undefined): boolean {
  if (!id || !sameIdent(identOf(p), id)) return false;
  const st = fs.lstatSync(p);
  if (st.isDirectory()) {
    if (fs.readdirSync(p).length > 0) return false;
    fs.rmdirSync(p);
  } else {
    if (st.size !== 0) return false;
    fs.unlinkSync(p);
  }
  return true;
}
