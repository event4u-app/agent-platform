/**
 * Tree sets (projects roadmap 4.5, J8): one tree per reached repository, in
 * ADR-012's shape (`<repo>/.worktrees/<name>`), with the same name and branch
 * everywhere and each tree from its own repository's base (ADR-012 4). Only the
 * checkouts a session reaches get a tree.
 *
 * A failure in one repository never takes back a tree already made, and never
 * stops the others: it is named in `missing` and the rest continue, so the person
 * sees every tree that exists and every one that does not. Way out: each tree is
 * an ordinary tree — `agent-nexus worktrees remove` takes back any one of them.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import type { ProviderId } from "./providers.js";
import { checkTreeName, mainCheckout, madeLine, newWorktree, removeWorktree, treeName, TREES_DIR, TREE_BRANCH_PREFIX, type MadeWorktree, type TreeBase } from "./start-choice.js";

export interface TreeSetOptions {
  /** `--name`: the one name every tree gets. */
  name?: string;
  base?: TreeBase;
  /** The task the shared name is made from when no name is given. */
  task?: string;
  fetchTimeoutMs?: number;
  rand?: () => string;
}

export interface TreeSet {
  name: string;
  /** The trees that exist, in the order of the checkouts asked for. */
  made: MadeWorktree[];
  /** The repositories that got no tree, and why. */
  missing: { repo: string; why: string }[];
}

export interface TreeSetDeps {
  make?: typeof newWorktree;
}

function realOrResolved(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Why `name` cannot be this repository's tree, or null when its folder and branch are free. */
function taken(checkout: string, name: string): string | null {
  const main = mainCheckout(checkout);
  if (!main) return "not a git checkout";
  const dir = path.join(main, TREES_DIR, name);
  try {
    fs.lstatSync(dir);
    return `${dir} exists already`;
  } catch {
    // free
  }
  const branch = `${TREE_BRANCH_PREFIX}${name}`;
  if (spawnSync("git", ["-C", main, "show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { timeout: 30_000 }).status === 0) return `the branch ${branch} exists already`;
  return null;
}

/**
 * One tree per checkout, all named alike. A name taken in one repository is that
 * repository's failure (a set never renames one tree to `-2`: the name is how
 * the trees are known to belong together). Duplicate checkouts get one tree.
 */
export function newTreeSet(checkouts: readonly string[], providerId: ProviderId, o: TreeSetOptions = {}, deps: TreeSetDeps = {}): TreeSet {
  const make = deps.make ?? newWorktree;
  const name = o.name !== undefined ? checkTreeName(o.name) : treeName(o.task, providerId, o.rand);
  const seen = new Set<string>();
  const made: MadeWorktree[] = [];
  const missing: TreeSet["missing"] = [];
  for (const repo of checkouts) {
    const key = realOrResolved(repo);
    if (seen.has(key)) continue;
    seen.add(key);
    const busy = taken(repo, name);
    if (busy) {
      missing.push({ repo, why: busy });
      continue;
    }
    try {
      const tree = make(repo, providerId, { name, ...(o.base ? { base: o.base } : {}), ...(o.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: o.fetchTimeoutMs } : {}) });
      if (tree.name !== name) {
        // Lost a race for the name: a tree under another name would not belong to the set.
        removeWorktree(tree);
        missing.push({ repo, why: `the name ${name} was taken meanwhile` });
      } else made.push(tree);
    } catch (e) {
      missing.push({ repo, why: (e as Error).message });
    }
  }
  return { name, made, missing };
}

/** The lines for the person about a set: each tree made, then each repository without one. */
export function treeSetLines(s: TreeSet): string[] {
  return [...s.made.map(madeLine), ...s.missing.map((m) => `No tree in ${m.repo}: ${m.why}. The trees made stay; make this one with: git -C ${m.repo} worktree add ${path.join(TREES_DIR, s.name)} -b ${TREE_BRANCH_PREFIX}${s.name}`)];
}

export interface StartTrees {
  /** The tree the session starts in. */
  start: MadeWorktree;
  /** Every tree made, the start tree first. */
  made: MadeWorktree[];
  missing: TreeSet["missing"];
  /** What to tell the person, one line per tree or missing repository. */
  lines: string[];
}

/**
 * The trees for a fresh start: the start checkout's own tree, and, when its reach
 * lists more checkouts, a set (J8). A reach of one checkout is exactly
 * `newWorktree` as before. Throws when the start tree itself cannot be made —
 * naming the trees that were — since the session has nowhere to start.
 */
export function startTrees(cwd: string, providerId: ProviderId, o: TreeSetOptions, reach: readonly string[] | null | undefined, deps: TreeSetDeps = {}): StartTrees {
  const make = deps.make ?? newWorktree;
  const others = (reach ?? []).slice(1);
  if (others.length === 0) {
    const start = make(cwd, providerId, { ...(o.base ? { base: o.base } : {}), ...(o.name !== undefined ? { name: o.name } : {}), ...(o.task !== undefined ? { task: o.task } : {}), ...(o.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: o.fetchTimeoutMs } : {}), ...(o.rand ? { rand: o.rand } : {}) });
    return { start, made: [start], missing: [], lines: [madeLine(start)] };
  }
  const set = newTreeSet([cwd, ...others], providerId, o, deps);
  const lines = treeSetLines(set);
  const start = set.missing.some((m) => m.repo === cwd) ? undefined : set.made[0];
  if (!start) throw new Error(`could not make the start tree: ${set.missing.find((m) => m.repo === cwd)?.why ?? "unknown"}${set.made.length ? `. Trees made and kept: ${set.made.map((m) => m.dir).join(", ")}` : ""}`);
  return { start, made: set.made, missing: set.missing, lines };
}

/** The launch's reach once its trees exist: the folder the session starts in, then the other trees of the set. Without a project, none. */
export function treeReach<R extends { reach: string[] }>(reach: R | null | undefined, t: StartTrees): R | null {
  if (!reach) return null;
  return { ...reach, reach: [t.start.cwd, ...t.made.filter((m) => m !== t.start).map((m) => m.dir)] };
}
