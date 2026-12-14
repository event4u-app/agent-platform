// A fingerprint of a working tree and its git directory, for tests that must
// prove a run changed nothing in a project (road-to-environments-that-leave-the-
// project-untouched 1.1, road-to-two-environments-side-by-side 0.3).
//
// What it records: every path below the tree, ignored and untracked files
// included, with its type, mode, content hash (files) or target (symlinks); and,
// when the git directory lies outside the tree (a linked worktree), the shared
// git directory's hooks, config, index and info/exclude, plus the worktree's own
// git directory. What it cannot see: access times, extended attributes, a write
// that was undone before the second reading, files outside the tree and its git
// directories (the home, the engine's volumes), and content of special files
// (sockets, devices), which it records by type only.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface Entry {
  type: "file" | "dir" | "link" | "other";
  mode: number;
  /** sha256 of a file's content, a symlink's target, else empty. */
  value: string;
}

export type Fingerprint = Map<string, Entry>;

function walk(root: string, label: string, out: Fingerprint, skip: (abs: string) => boolean): void {
  const visit = (abs: string, rel: string): void => {
    if (skip(abs)) return;
    const st = fs.lstatSync(abs);
    const key = `${label}:${rel || "."}`;
    if (st.isSymbolicLink()) out.set(key, { type: "link", mode: st.mode & 0o7777, value: fs.readlinkSync(abs) });
    else if (st.isDirectory()) {
      out.set(key, { type: "dir", mode: st.mode & 0o7777, value: "" });
      for (const name of fs.readdirSync(abs).sort()) visit(path.join(abs, name), rel ? `${rel}/${name}` : name);
    } else if (st.isFile()) out.set(key, { type: "file", mode: st.mode & 0o7777, value: createHash("sha256").update(fs.readFileSync(abs)).digest("hex") });
    else out.set(key, { type: "other", mode: st.mode & 0o7777, value: "" });
  };
  if (fs.existsSync(root)) visit(root, "");
}

const git = (cwd: string, args: string[]): string => execFileSync("git", ["--no-optional-locks", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/**
 * Reads the tree at `dir` (a main checkout or a linked worktree). Paths in
 * `except` (absolute) are left out with everything below them: another tree
 * nested in this one is fingerprinted on its own.
 */
export function fingerprint(dir: string, except: readonly string[] = []): Fingerprint {
  const out: Fingerprint = new Map();
  const root = fs.realpathSync.native(dir);
  const skipped = new Set(except.map((p) => (fs.existsSync(p) ? fs.realpathSync.native(p) : path.resolve(p))));
  walk(root, "tree", out, (abs) => skipped.has(abs));
  let gitDir: string | null = null;
  let common: string | null = null;
  try {
    gitDir = fs.realpathSync.native(path.resolve(root, git(root, ["rev-parse", "--git-dir"])));
    common = fs.realpathSync.native(path.resolve(root, git(root, ["rev-parse", "--git-common-dir"])));
  } catch {
    // Not a git tree: the walk above is the whole fingerprint.
  }
  const inside = (p: string): boolean => p === root || p.startsWith(root + path.sep);
  if (gitDir && !inside(gitDir)) walk(gitDir, "gitdir", out, () => false);
  if (common && !inside(common)) {
    for (const part of ["hooks", "config", "index", path.join("info", "exclude")]) walk(path.join(common, part), `common/${part.replace(/\\/g, "/")}`, out, () => false);
  }
  return out;
}

export interface Difference {
  path: string;
  before: Entry | null;
  after: Entry | null;
}

/** Every path whose entry differs between two readings, sorted. */
export function differences(before: Fingerprint, after: Fingerprint): Difference[] {
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const out: Difference[] = [];
  for (const k of keys) {
    const a = before.get(k) ?? null;
    const b = after.get(k) ?? null;
    if (!a || !b || a.type !== b.type || a.mode !== b.mode || a.value !== b.value) out.push({ path: k, before: a, after: b });
  }
  return out;
}

/** One line per difference, for an assertion message. */
export const describe = (d: readonly Difference[]): string =>
  d.map((x) => `${x.before ? (x.after ? "changed" : "removed") : "added"} ${x.path}${x.after ? ` (${x.after.type})` : ""}`).join("\n");
