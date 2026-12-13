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
 *
 * A task folder (environment-repository 5.2, ADR-012 § Proposed amendment B): when the
 * reached members of an environment repository point at each other and task folders are
 * on, their trees sit side by side at `<root>/.worktrees/<name>/<member path>` instead,
 * so a `../<sibling>` reference still resolves. A reached repository that is no member
 * keeps its usual tree. Way out: `agent-nexus worktree-default task-folders off`, and each
 * tree is removed on its own like any other (`agent-nexus worktrees remove <dir>`, environment-repository
 * 5.3), the last one taking the emptied task folder with it.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { canonical, pathKey } from "./git-facts.js";
import type { ProviderId } from "./providers.js";
import { checkTreeName, confinedRoot, confineTaskFolders, gitToplevel, mainCheckout, madeLine, newWorktree, plainFolderIn, removeEmptyConfined, removeWorktree, taskTreeDir, treeName, TREES_DIR, TREE_BRANCH_PREFIX, type MadeWorktree, type RootIdentity, type TreeBase } from "./start-choice.js";
import type { ConfinedDir } from "./plain-dir.js";
import { taskFolderLine, type TaskFolder, type TaskFolderResolver } from "./task-folder.js";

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
  /** The task folder the set's members go to (5.2); absent: every tree in its own repository. */
  taskFolder?: TaskFolder;
}

export interface StartTreesDeps {
  make?: typeof newWorktree;
  /** Asked once for a start that reaches several checkouts; absent: no task folder (as before 5.2). */
  taskFolder?: TaskFolderResolver;
}

/** The member path of `checkout` in the task folder, or null when it is no member there. */
function memberPathIn(folder: TaskFolder | undefined, checkout: string): string | null {
  if (!folder) return null;
  let top: string;
  try {
    top = pathKey(canonical(gitToplevel(checkout)));
  } catch {
    return null;
  }
  return folder.members.find((m) => pathKey(canonical(m.dir)) === top)?.path ?? null;
}

/** Why `name` cannot be this repository's tree, or null when its folder and branch are free. */
function taken(checkout: string, name: string, at: string | null = null): string | null {
  const main = mainCheckout(checkout);
  if (!main) return "not a git checkout";
  const dir = at ?? path.join(main, TREES_DIR, name);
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
  // A task folder is the whole task's: one that exists already is another task's, never shared.
  const taskDir = deps.taskFolder ? path.join(deps.taskFolder.root, TREES_DIR, name) : null;
  // Reserved by creating it: of two starts with one name, only the one whose mkdir succeeds owns it.
  const folderTaken = taskDir !== null ? reserveTaskFolder(deps.taskFolder!.root, taskDir, deps.taskFolder!.pin) : null;
  for (const repo of checkouts) {
    const key = pathKey(canonical(repo));
    if (seen.has(key)) continue;
    seen.add(key);
    const memberPath = memberPathIn(deps.taskFolder, repo);
    if (memberPath !== null && folderTaken) {
      missing.push({ repo, why: folderTaken });
      continue;
    }
    let at: string | null = null;
    try {
      at = memberPath !== null ? taskTreeDir(deps.taskFolder!.root, name, memberPath) : null;
    } catch (e) {
      missing.push({ repo, why: (e as Error).message });
      continue;
    }
    const busy = taken(repo, name, at);
    if (busy) {
      missing.push({ repo, why: busy });
      continue;
    }
    try {
      const tree = make(repo, providerId, { name, ...(o.base ? { base: o.base } : {}), ...(o.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: o.fetchTimeoutMs } : {}), ...(memberPath !== null ? { at: { root: deps.taskFolder!.root, memberPath, ...(deps.taskFolder!.pin ? { pin: deps.taskFolder!.pin } : {}) } } : {}) });
      if (tree.name !== name) {
        // Lost a race for the name: a tree under another name would not belong to the set.
        const back = removeWorktree(tree);
        missing.push({ repo, why: `the name ${name} was taken meanwhile${back.removed ? (back.left ? `; ${back.left}` : "") : `; the tree made as ${tree.dir} stayed (${back.why})`}` });
      } else made.push(tree);
    } catch (e) {
      missing.push({ repo, why: (e as Error).message });
    }
  }
  // Nothing made in the task folder: the reservation goes, so the name can be used again.
  if (taskDir !== null && !folderTaken && !made.some((m) => m.taskFolder)) removeReservation(deps.taskFolder!.root, taskDir, deps.taskFolder!.pin);
  return { name, made, missing };
}

/**
 * Creates `<root>/.worktrees/<name>` exclusively, as plain folders below the root's real path (a link on the way, or
 * one swapped in meanwhile, gets nothing made behind it); null when this start owns it now, else why not.
 */
export function reserveTaskFolder(root: string, taskDir: string, pin?: RootIdentity): string | null {
  try {
    const trees = confineTaskFolders(root, path.dirname(taskDir), pin);
    plainFolderIn(trees, path.basename(taskDir), `refused: ${taskDir} is a symbolic link; a task folder is made only of real folders`, { mode: "exclusive" });
    return null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return `the task folder ${taskDir} exists already`;
    const why = (e as Error).message;
    return why.startsWith("refused:") ? why : `refused: ${taskDir} could not be made (${why})`;
  }
}

/** Removes an unused reservation `<root>/.worktrees/<name>` and the empty folders below it, through the confined remove. */
function removeReservation(root: string, taskDir: string, pin?: RootIdentity): void {
  try {
    const at = confinedRoot(root, pin);
    const trees = plainFolderIn(at, TREES_DIR, `refused: ${path.join(root, TREES_DIR)} is a symbolic link`, { mode: "existing" });
    removeEmptyTree(trees, path.basename(taskDir));
  } catch {
    /* left as it is: a later start with this name is told the folder exists */
  }
}

/** Removes `<c.dir>/<name>` and the folders below it when they hold nothing else; never a file, never through a link. */
function removeEmptyTree(c: ConfinedDir, name: string): boolean {
  let sub: ConfinedDir;
  try {
    sub = plainFolderIn(c, name, `refused: ${path.join(c.dir, name)} is a symbolic link`, { mode: "existing" });
  } catch {
    return false;
  }
  let names: string[];
  try {
    names = fs.readdirSync(sub.dir);
  } catch {
    return false;
  }
  if (!names.every((n) => removeEmptyTree(sub, n))) return false;
  return removeEmptyConfined(c, path.basename(sub.dir));
}

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** A word for the person's shell, quoted: cmd on Windows (a path holds no `"` there), a POSIX shell elsewhere. */
const quoteFor = (platform: NodeJS.Platform) => (word: string) => (platform === "win32" ? `"${word}"` : `'${word.replace(/'/g, `'\\''`)}'`);

/**
 * The lines for the person about a set: each tree made, then each repository without one — with
 * the command that makes it by hand, quoted, unless the place was refused (a link on the way, a
 * task folder another task holds): then no command that would go through what was refused.
 */
export function treeSetLines(s: TreeSet, folder?: TaskFolder, platform: NodeJS.Platform = process.platform): string[] {
  const q = quoteFor(platform);
  const place = (repo: string) => {
    const memberPath = memberPathIn(folder, repo);
    try {
      return memberPath !== null ? taskTreeDir(folder!.root, s.name, memberPath) : `${TREES_DIR}/${s.name}`;
    } catch {
      return `${TREES_DIR}/${s.name}`;
    }
  };
  // On Windows, cmd and PowerShell expand `%`, `$`, `` ` `` and more inside double quotes: such a path gets no command to paste.
  const pasteable = (w: string) => platform !== "win32" || !/[%$`!^&|<>()"]/.test(w);
  const how = (m: TreeSet["missing"][number]) => (/^refused|task folder .* exists already/.test(m.why) || !pasteable(m.repo) || !pasteable(place(m.repo)) ? "" : `; make this one with: git -C ${q(m.repo)} worktree add ${q(place(m.repo))} -b ${TREE_BRANCH_PREFIX}${s.name}`);
  return [...s.made.map(madeLine), ...s.missing.map((m) => `No tree in ${m.repo}: ${m.why}. The trees made stay${how(m)}`)];
}

export interface StartTrees {
  /** The tree the session starts in. */
  start: MadeWorktree;
  /** Every tree made, the start tree first. */
  made: MadeWorktree[];
  missing: TreeSet["missing"];
  /** What to tell the person, one line per tree or missing repository. */
  lines: string[];
  /** Trees made for the build only (a task folder's members the start does not reach): never in the session's reach. */
  buildOnly: MadeWorktree[];
}

/**
 * The trees for a fresh start: the start checkout's own tree, and, when its reach
 * lists more checkouts, a set (J8). A reach of one checkout is exactly
 * `newWorktree` as before. Throws when the start tree itself cannot be made —
 * naming the trees that were — since the session has nowhere to start.
 *
 * With a resolver (task folders, src/task-folder.ts) it is asked first, also for a
 * single checkout: a task folder brings in the members the build points at, as
 * build-only trees. Without a task folder, everything is as above.
 */
export function startTrees(cwd: string, providerId: ProviderId, o: TreeSetOptions, reach: readonly string[] | null | undefined, deps: StartTreesDeps = {}): StartTrees {
  const make = deps.make ?? newWorktree;
  const others = (reach ?? []).slice(1);
  const placed = deps.taskFolder ? deps.taskFolder([cwd, ...others]) : { folder: null, why: null };
  // Agent Environment refused the repository (not the pinned folder, 5.5a): no tree anywhere, the start stops here.
  if (placed.refused) throw new Error(`could not make the start tree: ${placed.why}`);
  const said = placed.why ? [`Trees stay in each repository: ${placed.why}.`] : [];
  if (others.length === 0 && !placed.folder) {
    const start = make(cwd, providerId, { ...(o.base ? { base: o.base } : {}), ...(o.name !== undefined ? { name: o.name } : {}), ...(o.task !== undefined ? { task: o.task } : {}), ...(o.fetchTimeoutMs !== undefined ? { fetchTimeoutMs: o.fetchTimeoutMs } : {}), ...(o.rand ? { rand: o.rand } : {}) });
    return { start, made: [start], missing: [], lines: [...said, madeLine(start)], buildOnly: [] };
  }
  const extra = placed.folder ? placed.folder.members.filter((m) => !m.reached).map((m) => m.dir) : [];
  const set = newTreeSet([cwd, ...others, ...extra], providerId, o, { ...(deps.make ? { make: deps.make } : {}), ...(placed.folder ? { taskFolder: placed.folder } : {}) });
  const extraKeys = new Set(extra.map((d) => pathKey(canonical(d))));
  const buildOnly = set.made.filter((m) => {
    const main = mainCheckout(m.dir);
    return main !== null && extraKeys.has(pathKey(canonical(main)));
  });
  const head = placed.folder ? [taskFolderLine(path.join(placed.folder.root, TREES_DIR, set.name), placed.folder.links, placed.folder.members.filter((m) => !m.reached).map((m) => m.name))] : said;
  const lines = [...head, ...treeSetLines(set, placed.folder ?? undefined)];
  const start = set.missing.some((m) => m.repo === cwd) ? undefined : set.made[0];
  if (!start) throw new Error(`could not make the start tree: ${set.missing.find((m) => m.repo === cwd)?.why ?? "unknown"}${set.made.length ? `. Trees made and kept: ${set.made.map((m) => m.dir).join(", ")}` : ""}`);
  return { start, made: set.made, missing: set.missing, lines, buildOnly };
}

/** The launch's reach once its trees exist: the folder the session starts in, then the other trees of the set, never a build-only one (J6). Without a project, none. */
export function treeReach<R extends { reach: string[] }>(reach: R | null | undefined, t: StartTrees): R | null {
  if (!reach) return null;
  return { ...reach, reach: [t.start.cwd, ...t.made.filter((m) => m !== t.start && !t.buildOnly.includes(m)).map((m) => m.dir)] };
}
