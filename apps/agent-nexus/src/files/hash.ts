/**
 * The content identity of a path, for the file journal's checks: a file by its
 * bytes, a link by what it says, a folder by its entries' names and identities.
 * Links are never followed. Absent is null.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export type TreeHash = string | null;

export const EMPTY_FILE = "f:" + crypto.createHash("sha256").digest("hex");
export const EMPTY_DIR = "d:" + crypto.createHash("sha256").digest("hex");

export function fileHash(abs: string): string {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(abs, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return "f:" + h.digest("hex");
}

/** The identity of whatever is at `abs` (lstat), or null when nothing is. */
export function treeHash(abs: string): TreeHash {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return "l:" + fs.readlinkSync(abs);
  if (st.isFile()) return fileHash(abs);
  if (st.isDirectory()) {
    const h = crypto.createHash("sha256");
    for (const name of fs.readdirSync(abs).sort()) h.update(`${name}\0${treeHash(path.join(abs, name)) ?? "-"}\n`);
    return "d:" + h.digest("hex");
  }
  return `o:${st.size}:${st.mtimeMs}`;
}

/** The files below a folder whose identity differs between two moments: names relative to the folder. */
export function changedBelow(abs: string, expected: ReadonlyMap<string, string>): string[] {
  const now = manifest(abs);
  const out = new Set<string>();
  for (const [k, v] of now) if (expected.get(k) !== v) out.add(k);
  for (const k of expected.keys()) if (!now.has(k)) out.add(k);
  return [...out].sort();
}

/** Every file and link below `abs` with its identity (a file itself: one row, ""). */
export function manifest(abs: string, rel = ""): Map<string, string> {
  const out = new Map<string, string>();
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return out;
  }
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) for (const [k, v] of manifest(path.join(abs, name), rel ? `${rel}/${name}` : name)) out.set(k, v);
  } else {
    out.set(rel, treeHash(abs) ?? "-");
  }
  return out;
}
