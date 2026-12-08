/**
 * The git checkouts a session reaches (road-to-projects-that-know-their-repositories
 * 4.1 and 4.4, G6). The reach comes from the session's launch record, its start
 * checkout first; without a record it is the folder the session works in. A
 * reach root inside a repository is that repository's toplevel; a plain folder
 * (a parent folder of several repositories) is scanned for the checkouts below
 * it, bounded in depth, count and folders visited, never through a link.
 *
 * `--repo` on `changes`, `diff` and `ship` names one of these checkouts by its
 * toplevel; anything else is refused before any git runs on it
 * (`resolveRepoScope`), because those commands modify and push.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { canonical, GIT_TIMEOUT_MS } from "./git-facts.js";

export interface Checkout {
  /** The checkout's root, canonical (`realpathSync.native`). */
  toplevel: string;
  /** Its folder name; `<parent>/<name>` where two checkouts share a name. */
  name: string;
  /** The checkout the session works in now; none for a parent-folder session. */
  start: boolean;
}

/** A checkout with the two git facts `changes`, `diff` and `ship` show for it. */
export interface Repository extends Checkout {
  branch: string | null;
  changed: number;
}

export const SCAN_DEPTH = 3;
export const SCAN_MAX_FOUND = 100;
/** Folders the scan lists at most, so a session started in a home folder never walks all of it. */
export const SCAN_MAX_VISITED = 2000;
/** Folders the scan never enters (hidden ones are skipped as well). */
export const SCAN_SKIP: ReadonlySet<string> = new Set(["node_modules", "vendor", "dist", "build", "target", ".worktrees", ".git"]);

export interface DirEntryLike {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface ScanOptions {
  readdir?: (dir: string) => DirEntryLike[];
  /** Whether `dir` holds a `.git` (a folder, or a file for a linked worktree or submodule). */
  isCheckout?: (dir: string) => boolean;
  maxDepth?: number;
  maxFound?: number;
  maxVisited?: number;
}

export interface CheckoutDeps extends ScanOptions {
  /** The canonical toplevel of the repository `dir` is in; null when it is in none (or git gave no answer). */
  toplevelOf?: (dir: string) => string | null;
  /** The scan for one folder; a caller that memoizes it per round passes its own. */
  scan?: (root: string) => string[];
}

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/** `git rev-parse --show-toplevel`, under git-facts' timeout; canonical, or null. */
export function gitToplevel(dir: string, timeoutMs = GIT_TIMEOUT_MS): string | null {
  if (!dir || !fs.existsSync(dir)) return null;
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: timeoutMs, env: GIT_ENV });
  const top = r.status === 0 ? r.stdout.trim().split("\n")[0] : "";
  return top ? canonical(top) : null;
}

const hasGit = (dir: string): boolean => {
  try {
    const st = fs.lstatSync(path.join(dir, ".git"));
    return st.isDirectory() || st.isFile();
  } catch {
    return false;
  }
};

const listDir = (dir: string): DirEntryLike[] => fs.readdirSync(dir, { withFileTypes: true });

/** One spelling per checkout for comparing: canonical, and without case on Windows. */
export function checkoutKey(p: string, platform: NodeJS.Platform = process.platform): string {
  const c = canonical(path.resolve(p));
  return platform === "win32" ? c.toLowerCase() : c;
}

/**
 * The checkouts below a plain folder, by path: at most `maxDepth` levels down, at
 * most `maxFound` of them, never through a symbolic link, never into a hidden or
 * build folder, never into a checkout found (its own nested checkouts are its business).
 */
export function scanCheckouts(root: string, opts: ScanOptions = {}): string[] {
  const readdir = opts.readdir ?? listDir;
  const isCheckout = opts.isCheckout ?? hasGit;
  const maxDepth = opts.maxDepth ?? SCAN_DEPTH;
  const maxFound = opts.maxFound ?? SCAN_MAX_FOUND;
  const maxVisited = opts.maxVisited ?? SCAN_MAX_VISITED;
  const found: string[] = [];
  let visited = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || found.length >= maxFound || visited >= maxVisited) return;
    visited++;
    let entries: DirEntryLike[];
    try {
      entries = readdir(dir);
    } catch {
      return;
    }
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith(".") && !SCAN_SKIP.has(e.name))
      .map((e) => e.name)
      .sort();
    for (const name of dirs) {
      if (found.length >= maxFound) return;
      const child = path.join(dir, name);
      if (isCheckout(child)) found.push(canonical(child));
      else walk(child, depth + 1);
    }
  };
  walk(root, 1);
  return [...new Set(found)].sort();
}

/** The checkouts a session reaches, in reach order (a scanned folder's by path), each once. */
export function sessionCheckouts(input: { cwd: string; reach: readonly string[] }, deps: CheckoutDeps = {}): Checkout[] {
  const asked = new Map<string, string | null>();
  const toplevelOf = (dir: string): string | null => {
    if (!asked.has(dir)) asked.set(dir, (deps.toplevelOf ?? gitToplevel)(dir));
    return asked.get(dir) ?? null;
  };
  const isCheckout = deps.isCheckout ?? hasGit;
  const scan = deps.scan ?? ((root: string) => scanCheckouts(root, deps));
  const tops: string[] = [];
  const seen = new Set<string>();
  const add = (t: string, first = false) => {
    const k = checkoutKey(t);
    if (seen.has(k)) return;
    seen.add(k);
    if (first) tops.unshift(t);
    else tops.push(t);
  };
  const roots = input.reach.length ? input.reach : [input.cwd];
  for (const root of roots) {
    if (!root) continue;
    // A folder holding `.git` is a checkout even when git gave no answer: never scan a repository's insides.
    const top = toplevelOf(root) ?? (isCheckout(root) ? canonical(root) : null);
    if (top) add(top);
    else for (const s of scan(root)) add(s);
  }
  const start = input.cwd ? toplevelOf(input.cwd) : null;
  if (start) add(start, true);
  const startKey = start ? checkoutKey(start) : null;
  const base = (t: string) => path.basename(t);
  const count = new Map<string, number>();
  for (const t of tops) count.set(base(t), (count.get(base(t)) ?? 0) + 1);
  return tops.map((t) => ({
    toplevel: t,
    name: (count.get(base(t)) ?? 0) > 1 ? `${path.basename(path.dirname(t))}/${base(t)}` : base(t),
    start: checkoutKey(t) === startKey,
  }));
}

/** The listed checkout whose toplevel `requested` names (canonically, without case on Windows); null for anything else. */
export function reachedCheckout(requested: string, list: readonly Checkout[]): Checkout | null {
  if (!requested) return null;
  const k = checkoutKey(requested);
  return list.find((c) => checkoutKey(c.toplevel) === k) ?? null;
}

/** Each checkout with its branch and changed count; null and 0 where git gives no answer. */
export function repositoriesOf(list: readonly Checkout[], factsOf: (toplevel: string) => { branch: string | null; changed: number } | null): Repository[] {
  return list.map((c) => {
    const f = factsOf(c.toplevel);
    return { ...c, branch: f?.branch ?? null, changed: f?.changed ?? 0 };
  });
}

export const NOT_REACHED = "not-reached";
export const notReached = (p: string) => `${NOT_REACHED}: ${p} is not a checkout this session reaches`;

export type RepoScope =
  | {
      ok: true;
      /** The checkout `--repo` named; null without `--repo` (the caller keeps today's folder). */
      folder: string | null;
      checkouts: Checkout[];
      repositories: Repository[];
    }
  | { ok: false; code: typeof NOT_REACHED; error: string };

/**
 * The checkouts a session reaches and the one `--repo` names. A `--repo` that is
 * not one of their toplevels is refused before any git runs on it or facts are read.
 */
export function resolveRepoScope(
  input: { cwd: string; reach: readonly string[]; repo?: string },
  deps: CheckoutDeps & { factsOf?: (toplevel: string) => { branch: string | null; changed: number } | null } = {},
): RepoScope {
  const checkouts = sessionCheckouts(input, deps);
  let folder: string | null = null;
  if (input.repo !== undefined) {
    const hit = reachedCheckout(input.repo, checkouts);
    if (!hit) return { ok: false, code: NOT_REACHED, error: notReached(input.repo) };
    folder = hit.toplevel;
  }
  const factsOf = deps.factsOf ?? (() => null);
  return { ok: true, folder, checkouts, repositories: repositoriesOf(checkouts, factsOf) };
}
