// The tree stays clean (roadmap untouched 1.1): a record of a tree and its Git directory, taken before and after a
// run, and the difference between two records.
//
// What it records: every path under the tree, ignored and untracked ones included, with its type, mode, content
// hash (files) or target (links), never following a link; and the Git state a run must not change: the hooks, the
// configuration, the index and `info/exclude` of the shared Git directory, plus a linked worktree's own index and
// configuration.
//
// What it cannot see, and so never claims: timestamps, owners, extended attributes and ACLs; a write that puts back
// the same bytes; a file read during the run; anything outside the tree and its Git directory (the user's global Git
// configuration, the engine's own data, the home); a change made and undone between the two records. A difference is
// evidence that something changed; no difference is evidence only within this scope. On a developer's checkout it
// is a tripwire around `up` and `remove`; the acceptance proof runs on a disposable clone (decision U-D4).
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface Entry {
  type: "file" | "dir" | "link" | "other";
  /** Permission bits; 0 on Windows, where they say nothing. */
  mode: number;
  sha256?: string;
  target?: string;
}

/** Relative path (forward slashes) → entry. Tree paths as they are; Git state under `git:`. */
export type Fingerprint = Map<string, Entry>;

const POSIX = process.platform !== "win32";

function entryOf(p: string): Entry {
  const st = fs.lstatSync(p);
  const mode = POSIX ? st.mode & 0o7777 : 0;
  if (st.isSymbolicLink()) return { type: "link", mode: 0, target: fs.readlinkSync(p) };
  if (st.isDirectory()) return { type: "dir", mode };
  if (st.isFile()) return { type: "file", mode, sha256: createHash("sha256").update(fs.readFileSync(p)).digest("hex") };
  return { type: "other", mode };
}

function walk(root: string, prefix: string, out: Fingerprint, skip: (rel: string) => boolean): void {
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names.sort()) {
    const abs = path.join(root, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (skip(rel)) continue;
    const e = entryOf(abs);
    out.set(rel, e);
    if (e.type === "dir") walk(abs, rel, out, skip);
  }
}

/**
 * The Git directory of a tree and the shared one it belongs to: `.git` as a folder, or as a file naming a linked
 * worktree's folder whose `commondir` names the shared one. Null when the tree is no Git checkout.
 */
export function gitDirs(tree: string): { own: string; common: string } | null {
  const dotGit = path.join(tree, ".git");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dotGit);
  } catch {
    return null;
  }
  let own = dotGit;
  if (st.isFile()) {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, "utf8"));
    if (!m) return null;
    own = path.resolve(tree, m[1] as string);
  }
  let common = own;
  try {
    common = path.resolve(own, fs.readFileSync(path.join(own, "commondir"), "utf8").trim());
  } catch {
    // a main checkout: its own folder is the shared one
  }
  return { own, common };
}

/** The protected Git state (decision U-D4): hooks, configuration, index, `info/exclude`. */
export const PROTECTED_GIT = ["hooks", "config", "index", "info/exclude"] as const;

function gitState(tree: string, out: Fingerprint): void {
  const dirs = gitDirs(tree);
  if (!dirs) return;
  const add = (base: string, label: string, rel: string): void => {
    const abs = path.join(base, rel);
    if (!fs.existsSync(abs) && !isLink(abs)) return;
    const key = `git:${label}/${rel}`;
    const e = entryOf(abs);
    out.set(key, e);
    if (e.type === "dir") walk(abs, key, out, () => false);
  };
  for (const rel of PROTECTED_GIT) add(dirs.common, "common", rel);
  if (dirs.own !== dirs.common) for (const rel of ["index", "config.worktree"]) add(dirs.own, "own", rel);
}

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The protected Git state alone: cheap enough to take around every `up` and `remove` on a developer's checkout. */
export function protectedGitState(tree: string): Fingerprint {
  const out: Fingerprint = new Map();
  gitState(tree, out);
  return out;
}

/** The tripwire (untouched 1.1, decision U-D4): per tree, the protected Git paths that changed between two readings. */
export function tripwire(before: ReadonlyMap<string, Fingerprint>, after: ReadonlyMap<string, Fingerprint>): string[] {
  const out: string[] = [];
  for (const [tree, b] of before) {
    const a = after.get(tree) ?? new Map();
    const d = diffFingerprints(b, a);
    for (const p of gitStateChanges(d)) out.push(`${tree}: ${p.replace(/^git:(common|own)\//, "$1 git directory ")}`);
  }
  return out;
}

/** Records a tree (without its `.git`) and its protected Git state. */
export function fingerprint(tree: string): Fingerprint {
  const out: Fingerprint = new Map();
  walk(tree, "", out, (rel) => rel === ".git");
  gitState(tree, out);
  return out;
}

export interface FingerprintDiff {
  added: string[];
  removed: string[];
  changed: string[];
}

const same = (a: Entry, b: Entry): boolean => a.type === b.type && a.mode === b.mode && a.sha256 === b.sha256 && a.target === b.target;

export function diffFingerprints(before: Fingerprint, after: Fingerprint): FingerprintDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const [k, a] of before) {
    const b = after.get(k);
    if (!b) removed.push(k);
    else if (!same(a, b)) changed.push(k);
  }
  for (const k of after.keys()) if (!before.has(k)) added.push(k);
  return { added, removed, changed };
}

export const noDifference = (d: FingerprintDiff): boolean => !d.added.length && !d.removed.length && !d.changed.length;

/** The paths of a difference that touch the protected Git state. */
export const gitStateChanges = (d: FingerprintDiff): string[] => [...d.added, ...d.removed, ...d.changed].filter((p) => p.startsWith("git:"));
