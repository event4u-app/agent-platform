/**
 * A session's starting state and the diff against it (road-to-one-harness-
 * under-every-product 5.1, D13). The start is the whole working tree as a git
 * tree object — committed, modified and untracked files alike (ignored ones
 * stay out) — written through a temporary index, so the real index and the
 * working tree are never touched. Dirt that was there before the session is
 * part of its start and is never charged to it.
 *
 * Local git only: nothing here reaches a remote.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { DiffFile } from "../vendor/harness/index.js";

export const GIT_ORDER_TIMEOUT_MS = 10_000;

export interface StartState {
  /** The working tree as a git tree object id. */
  tree: string;
  /** HEAD when the session started; null in a repository without a commit. */
  head: string | null;
}

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): { status: number; stdout: string } | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: GIT_ORDER_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: env ? { ...process.env, ...env } : process.env });
  if (r.error || r.status === null) return null;
  return { status: r.status, stdout: r.stdout };
}

/** The working tree of `cwd` as a tree object, through a throwaway index. */
function worktreeTree(cwd: string): string | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-order-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    const head = git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head?.status === 0 && git(cwd, ["read-tree", "HEAD"], env)?.status !== 0) return null;
    if (git(cwd, ["add", "-A", "--", "."], env)?.status !== 0) return null;
    const tree = git(cwd, ["write-tree"], env);
    return tree?.status === 0 ? tree.stdout.trim() || null : null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The starting state of a session in `cwd`; null outside a git work tree. */
export function startState(cwd: string): StartState | null {
  const inside = git(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside?.status !== 0 || inside.stdout.trim() !== "true") return null;
  const tree = worktreeTree(cwd);
  if (!tree) return null;
  const head = git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return { tree, head: head?.status === 0 ? head.stdout.trim() : null };
}

/** The net diff of the working tree now against a start tree; null when git cannot say. */
export function diffSince(cwd: string, startTree: string): DiffFile[] | null {
  const now = worktreeTree(cwd);
  if (!now) return null;
  const r = git(cwd, ["diff", "--no-color", "--no-ext-diff", "-M", "-U0", startTree, now]);
  return r?.status === 0 ? parseGitDiff(r.stdout) : null;
}

const unquote = (p: string) => (p.startsWith('"') ? (JSON.parse(p) as string) : p);

/** `git diff` output → the harness's diff files. Pure. */
export function parseGitDiff(text: string): DiffFile[] {
  const out: DiffFile[] = [];
  let cur: DiffFile | null = null;
  let inHunk = false;
  for (const line of text.split("\n")) {
    const head = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(line);
    if (head) {
      cur = { path: unquote(head[2]!), status: "modified", added: [], removed: [] };
      out.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("@@")) inHunk = true;
    else if (!inHunk) {
      if (line.startsWith("new file mode")) cur.status = "added";
      else if (line.startsWith("deleted file mode")) cur.status = "removed";
      else if (line.startsWith("rename from ")) {
        cur.status = "renamed";
        cur.from = unquote(line.slice("rename from ".length));
      } else if (line.startsWith("rename to ")) cur.path = unquote(line.slice("rename to ".length));
    } else if (line.startsWith("+")) cur.added.push(line.slice(1));
    else if (line.startsWith("-")) cur.removed.push(line.slice(1));
  }
  // Key order as DiffFile declares it, `from` last.
  return out.map((f) => ({ path: f.path, status: f.status, ...(f.from ? { from: f.from } : {}), added: f.added, removed: f.removed }));
}
