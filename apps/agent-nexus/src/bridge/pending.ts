/**
 * Open approvals and questions of running bridges, for the Needs-you queue
 * (spec §13.5: one decision). Each bridge keeps one small file; a file whose
 * bridge process is gone is ignored and removed.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { confineDir, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { cleanJson } from "../store-guard.js";

export interface PendingItem {
  id: string;
  tool: string;
  summary: string;
  since: string;
}

export interface PendingFile {
  key: string;
  pid: number;
  items: PendingItem[];
}

export const pendingDir = (root: string) => path.join(root, "bridge", "pending");
const nameOf = (key: string) => crypto.createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json";
const linkMessage = (dir: string, real: string) => `${dir} is a symlink; a pending approval is written only inside ${real}`;

/**
 * The pending folder as it stands, never created: the root's real path followed
 * by plain names, reached through no link. Null when it is missing or a link
 * (or junction) anywhere below the root leads elsewhere: nothing is read from
 * or deleted there.
 */
function existingPendingDir(root: string): ConfinedDir | null {
  try {
    const real = fs.realpathSync.native(root);
    const dir = pendingDir(real);
    if (fs.realpathSync.native(dir) !== dir) return null;
    const st = fs.lstatSync(dir, { bigint: true });
    return st.isDirectory() ? { dir, message: linkMessage(dir, real), dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/** Removes `name` from the pending folder only while it is still the one checked; a swapped folder is left alone. */
function removeConfined(c: ConfinedDir | null, name: string): void {
  if (c && stillConfined(c)) fs.rmSync(path.join(c.dir, name), { force: true });
}

/**
 * A tool call's summary comes from the session: it passes the store guard; while it does not work, nothing is written (held).
 * Written inside the root only: bridge/ and pending/ are plain folders, checked again around the write.
 */
export function writePending(root: string, next: PendingFile): void {
  const name = nameOf(next.key);
  if (!next.items.length) return removeConfined(existingPendingDir(root), name);
  const f = cleanJson("bridge-pending", next);
  if (f === null) return;
  writeConfined(confineDir(root, ["bridge", "pending"], linkMessage), name, JSON.stringify(f));
}

export function clearPending(root: string, key: string): void {
  removeConfined(existingPendingDir(root), nameOf(key));
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Every running bridge's open items; stale files are removed, unless `prune` is false (a read that must change nothing). */
export function readPending(root: string, isAlive: (pid: number) => boolean = alive, prune = true): PendingFile[] {
  const c = existingPendingDir(root);
  if (!c) return [];
  let names: string[];
  try {
    names = fs.readdirSync(c.dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: PendingFile[] = [];
  for (const n of names) {
    const file = path.join(c.dir, n);
    try {
      const f = JSON.parse(fs.readFileSync(file, "utf8")) as PendingFile;
      if (!isAlive(f.pid)) {
        if (prune) removeConfined(c, n);
        continue;
      }
      out.push(f);
    } catch {
      // half-written or foreign: skip
    }
  }
  return out;
}
