/**
 * Open approvals and questions of running bridges, for the Needs-you queue
 * (spec §13.5: one decision). Each bridge keeps one small file; a file whose
 * bridge process is gone is ignored and removed.
 */

import * as crypto from "node:crypto";
import * as path from "node:path";

import { confineDir, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { existingConfined, listConfined, readConfinedText, removeConfined } from "../plain-read.js";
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
const existingPendingDir = (root: string): ConfinedDir | null => existingConfined(root, ["bridge", "pending"], linkMessage);

/** A bound on one pending file: summaries are not capped (a long command is one), so the bound is generous. */
// The writer bounds no summary; the cap only stops a planted huge file, far above any snapshot written here.
const PENDING_MAX_BYTES = 64 * 1024 * 1024;

/**
 * A tool call's summary comes from the session: it passes the store guard; while it does not work, nothing is written (held).
 * Written inside the root only: bridge/ and pending/ are plain folders, checked again around the write.
 */
export function writePending(root: string, next: PendingFile): void {
  const name = nameOf(next.key);
  if (!next.items.length) {
    removeConfined(existingPendingDir(root), name);
    return;
  }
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
  const out: PendingFile[] = [];
  // Every read checks the folder is still the one found: one swapped for a link meanwhile yields nothing and loses nothing.
  for (const n of listConfined(c).filter((n) => n.endsWith(".json"))) {
    const raw = readConfinedText(c, n, PENDING_MAX_BYTES);
    if (raw === null) continue;
    try {
      const f = JSON.parse(raw) as PendingFile;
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
