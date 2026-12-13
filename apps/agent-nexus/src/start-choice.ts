/**
 * What a new session starts with beyond the account: the model, the thinking
 * level and whether it gets a worktree of its own. Shared by `run` and
 * `host start`, so a session started in the user's terminal and one hosted in
 * Agent Nexus start the same way.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { logDebug } from "./debug-log.js";
import { classifyStart } from "./launches.js";
import { PROVIDER_CAPABILITIES } from "./protocol/provider-capabilities.js";
import type { ProviderId } from "./providers.js";
import { CODEX_SUBCOMMANDS } from "./terminal-sync.js";
import { treeDefaultFor } from "./worktree-default.js";
import { fetched } from "./provenance.js";
import { PLAIN_CHOICE } from "./choice-token.js";
import { appendConfined, asideConfined, stillConfined, type ConfinedDir } from "./plain-dir.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("git remote: the base branch a new worktree starts from");

export interface StartChoice {
  model?: string;
  /** The thinking level, in the tool's own words (`high`, `max`, `minimal`…). */
  effort?: string;
  /** A second model that advises the main one, for a tool whose capability map says `advisor`. */
  advisor?: string;
}

/** A model or level is one word: it is placed on the tool's command line (src/choice-token.ts). */
const PLAIN = PLAIN_CHOICE;

/** The tool's own arguments for the choice. Throws when the tool has no such choice. */
export function choiceArgs(providerId: ProviderId, c: StartChoice): string[] {
  if (c.model !== undefined && !PLAIN.test(c.model)) throw new Error(`not a model name: ${c.model}`);
  if (c.effort !== undefined && !PLAIN.test(c.effort)) throw new Error(`not a thinking level: ${c.effort}`);
  if (c.advisor !== undefined && !PLAIN.test(c.advisor)) throw new Error(`not an advisor model name: ${c.advisor}`);
  if (providerId === "antigravity") {
    if (c.model !== undefined || c.effort !== undefined || c.advisor !== undefined) throw new Error("Antigravity starts on its own model; it takes no model, thinking or advisor choice");
    return [];
  }
  if (c.advisor !== undefined && !PROVIDER_CAPABILITIES[providerId].advisor) throw new Error(`${providerId} has no advisor model; it takes no --advisor`);
  const model = c.model !== undefined ? ["--model", c.model] : [];
  const advisor = c.advisor !== undefined ? ["--advisor", c.advisor] : [];
  if (c.effort === undefined) return [...model, ...advisor];
  // Codex reads thinking as a config value; Claude has its own flag.
  return providerId === "codex" ? [...model, "-c", `model_reasoning_effort="${c.effort}"`] : [...model, "--effort", c.effort, ...advisor];
}

/** Where a tree starts: `fresh` = the remote's default branch, fetched; `here` = the folder's HEAD (ADR-012 4). */
export type TreeBase = "fresh" | "here";
export const TREE_BASES: readonly TreeBase[] = ["fresh", "here"];

/** The folder every tree lives in, inside the main checkout (ADR-012 1). */
export const TREES_DIR = ".worktrees";
/** A tree's branch is its name behind this prefix. */
export const TREE_BRANCH_PREFIX = "worktree-";
/** How long `fresh` waits for the fetch before it falls back to the cached ref. */
export const FETCH_TIMEOUT_MS = 8_000;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A tree name given with `--name`: one plain word git accepts as a branch part. Throws otherwise. */
export function checkTreeName(name: string): string {
  if (!NAME.test(name) || name.includes("..") || name.endsWith(".lock") || name.endsWith(".")) throw new Error(`not a tree name: ${JSON.stringify(name)} (letters, digits, '.', '_' and '-', starting with a letter or digit)`);
  return name;
}

const randomFour = () => Array.from(crypto.randomBytes(4), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

/**
 * A tree's name from its task (ADR-012 5): the session title or the first words
 * of the prompt, slugged, plus four characters so two starts on one task differ.
 * No task: the tool. No model call. Pure apart from `rand`.
 */
export function treeName(task: string | undefined, fallback: string, rand: () => string = randomFour): string {
  const slug = (task ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 5)
    .join("-")
    .slice(0, 40)
    .replace(/-+$/, "");
  return `${slug || fallback}-${rand()}`;
}

/** A worktree a start made: where the session starts, the checkout and its branch. */
export interface MadeWorktree {
  /** The folder the session starts in (the same subfolder as the one asked for). */
  cwd: string;
  /** The checkout's root. */
  dir: string;
  branch: string;
  /** The tree's name: its folder under `.worktrees` and its branch after `worktree-`. */
  name: string;
  /** What it started from, and how that was found. `commit`: the commit the tree was made at. */
  base: { asked: TreeBase; ref: string; commit: string; how: "fetched" | "cached" | "head"; note: string };
  /** The files `.worktreeinclude` copied in, by name. */
  copied: string[];
  /** Files `.worktreeinclude` listed that were not copied, by name: the new tree does not ignore them, or a folder on their way is a link. */
  skipped: string[];
  /** A tree in a task folder (5.2): the environment repository and the task's folder below it (`<root>/.worktrees/<name>`). */
  taskFolder?: { root: string; dir: string };
}

export interface TreeOptions {
  base?: TreeBase;
  /** `--name`: the tree's name as it is. */
  name?: string;
  /** The task the name is made from when no name is given. */
  task?: string;
  fetchTimeoutMs?: number;
  rand?: () => string;
  /**
   * A place in a task folder (environment-repository 5.2): the tree goes exactly to
   * `<root>/.worktrees/<name>/<member path>`, never renamed (the name is the task's), and a taken
   * place is refused. Needs `name`.
   */
  at?: { root: string; memberPath: string };
}

/** `--base` and `--name` from parsed flags, checked: both need `--worktree`. Throws on a wrong value. */
export function treeOptions(flags: Record<string, string | boolean>): Pick<TreeOptions, "base" | "name"> {
  const base = flags.base;
  const name = flags.name;
  if (base === undefined && name === undefined) return {};
  if (flags.worktree !== true) throw new Error("--base and --name need --worktree");
  if (base !== undefined && base !== "fresh" && base !== "here") throw new Error("--base is fresh or here");
  if (name !== undefined && typeof name !== "string") throw new Error("--name needs a value");
  return { ...(base !== undefined ? { base } : {}), ...(name !== undefined ? { name: checkTreeName(name) } : {}) };
}

/** Why a start works where it does (ADR-012 3, 6). */
export type PlacementWhy = "asked" | "asked-off" | "default" | "default-off" | "not-git" | "in-tree" | "continuation";

export interface Placement {
  tree: boolean;
  why: PlacementWhy;
}

/**
 * Where a new session works — the one decision point every start shares
 * (`run`, `host start`, `bridge --new`, a swarm): `--worktree` or
 * `--no-worktree` as asked; neither, the repository default
 * (src/worktree-default.ts) — but only for a fresh start in a git checkout that
 * is not a tree already, so a continuation (resume, continue, fork, a handoff)
 * stays in its parent's folder and no second tree is made (ADR-012 6). A
 * `claude` typed into a terminal never comes here (src/commands/launch.ts).
 * An explicit `--worktree` from inside a tree is a new tree on purpose: it is
 * made beside it in the main checkout's `.worktrees` (never nested), from the
 * base asked for. A surface that only shows the default (the GUI's box left as
 * it was) sends neither flag, so the `in-tree` rule keeps the tree it is in.
 */
export function placeStart(cwd: string, asked: boolean | undefined, o: { continuation?: boolean; read?: (cwd: string) => { on: boolean } } = {}): Placement {
  if (asked === true) return { tree: true, why: "asked" };
  if (asked === false) return { tree: false, why: "asked-off" };
  if (o.continuation) return { tree: false, why: "continuation" };
  const dirs = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { encoding: "utf8", timeout: 10_000 });
  if (dirs.status !== 0) return { tree: false, why: "not-git" };
  const [gitDir, common] = dirs.stdout.trim().split(/\r?\n/);
  if (gitDir && common && path.resolve(gitDir) !== path.resolve(common)) return { tree: false, why: "in-tree" };
  return (o.read ?? treeDefaultFor)(cwd).on ? { tree: true, why: "default" } : { tree: false, why: "default-off" };
}

/** `--worktree` (true), `--no-worktree` (false) or neither, from parsed flags. Throws on both. */
export function askedTree(flags: Record<string, string | boolean>): boolean | undefined {
  if (flags.worktree === true && flags["no-worktree"] === true) throw new Error("--worktree and --no-worktree cannot both be given");
  return flags.worktree === true ? true : flags["no-worktree"] === true ? false : undefined;
}

/**
 * Whether the tool's arguments start a new session, not continue one: a resume,
 * `--continue`, a fork or a subcommand is not fresh and never gets a tree from
 * the default. Claude's are read by the launch record's own allow-list, so an
 * unknown flag counts as not fresh. Pure.
 */
export function freshStart(providerId: ProviderId, args: readonly string[]): boolean {
  if (providerId === "claude") {
    const k = classifyStart(args);
    return k.interactive && !k.resumes && !args.includes("--fork-session");
  }
  if (providerId === "codex") return args.length === 0 || !CODEX_SUBCOMMANDS.has(args[0]!);
  return args.length === 0;
}

/** The top of the git checkout `cwd` is in; throws when it is in none, as a worktree start does. */
export function gitToplevel(cwd: string): string {
  const top = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 30_000 });
  if (top.status !== 0) throw new Error(`not a git repository: ${cwd}`);
  return top.stdout.trim();
}

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

/**
 * The commit a `fresh` tree starts from: the remote's default branch after a
 * fetch under a time limit; when the fetch fails or takes too long, the cached
 * remote ref; without either, HEAD. `note` says which, for the person.
 */
export function resolveBase(cwd: string, asked: TreeBase, timeoutMs = FETCH_TIMEOUT_MS): MadeWorktree["base"] {
  const git = (...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", timeout: 30_000, env: GIT_ENV });
  const sha = (rev: string) => {
    const r = git("rev-parse", "--verify", "--quiet", `${rev}^{commit}`);
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const head = (why: string): MadeWorktree["base"] => ({ asked, ref: "HEAD", commit: sha("HEAD"), how: "head", note: `from HEAD (${why})` });
  if (asked === "here") return { asked, ref: "HEAD", commit: sha("HEAD"), how: "head", note: "from HEAD" };
  const remotes = git("remote").stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) return head("no remote");
  const sym = git("symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`);
  const has = (b: string) => git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${b}^{commit}`).status === 0;
  const branch = sym.status === 0 ? sym.stdout.trim().replace(`refs/remotes/${remote}/`, "") : ["main", "master"].find(has);
  if (!branch) return head(`the default branch of ${remote} is not known; git remote set-head ${remote} --auto sets it`);
  const ref = `${remote}/${branch}`;
  // An explicit refspec: the remote's configured one may not map this branch, and then the tracking ref would stay stale.
  const fetched = spawnSync("git", ["-C", cwd, "fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${ref}`], { encoding: "utf8", timeout: timeoutMs, env: GIT_ENV });
  // `fetched` only when the commit used is the one this fetch brought.
  const got = fetched.status === 0 ? sha("FETCH_HEAD") : "";
  if (got && got === sha(`refs/remotes/${ref}`)) return { asked, ref, commit: got, how: "fetched", note: `from ${ref}, fetched just now` };
  const why = fetched.error ? `the fetch took longer than ${Math.round(timeoutMs / 1000)} s` : "the fetch failed";
  if (has(branch)) return { asked, ref, commit: sha(`refs/remotes/${ref}`), how: "cached", note: `from the cached ${ref} (${why})` };
  return head(`${why} and there is no cached ${ref}`);
}

/** Refuses a path git or a person could redirect: a symbolic link, or a folder of another repository. */
function checkTreeRoot(main: string, root: string): void {
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(root);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) throw new Error(`refused: ${root} is a symbolic link; a tree is made only in a real folder of the repository`);
  if (!st.isDirectory()) throw new Error(`refused: ${root} is not a folder`);
  const top = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 30_000 });
  const real = (p: string) => fs.realpathSync.native(p);
  if (top.status === 0 && real(top.stdout.trim()) !== real(main)) throw new Error(`refused: ${root} belongs to another repository (${top.stdout.trim()}); move it away or start with --worktree off`);
}

/**
 * Keeps `.worktrees/` out of `git status` through the repository's own exclude file, once, and only when nothing
 * ignores it yet. `info/` is a plain folder of the git directory and the line goes in through the confined append:
 * a link at `info/` or at the file, or either swapped for one meanwhile, gets nothing (the tree is still made; git
 * status may show it).
 */
export function excludeTrees(main: string): void {
  if (spawnSync("git", ["-C", main, "check-ignore", "-q", `${TREES_DIR}/`], { encoding: "utf8", timeout: 30_000 }).status === 0) return;
  const common = spawnSync("git", ["-C", main, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 30_000 }).stdout.trim();
  if (!common) return;
  const skipped = (why: string) => logDebug({ kind: "action", what: "worktree-exclude", ok: false, detail: { why } });
  let info: ConfinedDir;
  try {
    info = plainFolderIn(confinedAt(common, `refused: ${common} is a symbolic link`), "info", `refused: ${path.join(common, "info")} is a symbolic link`);
  } catch (e) {
    return skipped((e as Error).message);
  }
  const file = path.join(info.dir, "exclude");
  let text = "";
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return skipped(`${file} is a symbolic link`);
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return skipped((e as Error).message);
  }
  if (text.split(/\r?\n/).includes(`/${TREES_DIR}/`)) return;
  try {
    appendConfined(info, "exclude", `${text && !text.endsWith("\n") ? "\n" : ""}/${TREES_DIR}/\n`);
  } catch (e) {
    skipped((e as Error).message);
  }
}

/** `dir` itself as a checked folder (its real path, device and inode), without making anything; a link at `dir` is refused. */
export function confinedAt(dir: string, message: string): ConfinedDir {
  // The real path first: a link swapped in after it is seen by the lstat of the name, or of the real path.
  const real = fs.realpathSync.native(dir);
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error(message);
  const st = fs.lstatSync(real, { bigint: true });
  if (!st.isDirectory()) throw new Error(`refused: ${dir} is not a folder`);
  return { dir: real, message, dev: st.dev, ino: st.ino };
}

/**
 * `<c.dir>/<name>` as a plain folder: made when missing (`make`, the default), made and required new (`exclusive`),
 * or only an existing one (`existing`). `c` is checked before and after; a link, a non-folder or a moved `c` is
 * refused. The returned path is the folder's real path (its spelling on disk).
 *
 * `make` creates the folder under a random name and renames it in, so a folder swapped for a link meanwhile never
 * gets a folder of this call behind it, and the take-back acts only on the random name (which the link's target does
 * not have). When another start made the same folder in the same moment, the rename may replace it while it is still
 * empty: that start then sees its folder changed and refuses, it never loses anything.
 *
 * `exclusive` is one mkdir (a rename cannot refuse an existing empty folder): a folder swapped for a link between the
 * last check and that mkdir gets one empty folder behind the link, the window Node leaves without mkdirat
 * (environment-repository 5.5). Nothing is ever removed that this call did not make under its random name.
 */
export function plainFolderIn(c: ConfinedDir, name: string, message: string, o: { mode?: "make" | "exclusive" | "existing" } = {}): ConfinedDir {
  if (!name || name !== path.basename(name) || name === "." || name === "..") throw new Error(`${JSON.stringify(name)} is not a plain folder name`);
  const mode = o.mode ?? "make";
  const dir = path.join(c.dir, name);
  const moved = () => changedError(`${c.message} (the folder changed while a folder was made or read in it)`);
  if (!stillConfined(c)) throw moved();
  const look = (): fs.BigIntStats | null => {
    try {
      return fs.lstatSync(dir, { bigint: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  };
  if (mode === "exclusive") {
    try {
      fs.mkdirSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST" && !stillConfined(c)) throw moved();
      throw e;
    }
  } else if (look() === null) {
    if (mode === "existing") {
      if (!stillConfined(c)) throw moved();
      const missing = new Error(`${dir} does not exist`) as NodeJS.ErrnoException;
      missing.code = "ENOENT";
      throw missing;
    }
    makeByRename(c, name, moved);
  }
  const st = look();
  if (!stillConfined(c)) throw moved();
  if (!st) throw new Error(`refused: ${dir} went away while it was made`);
  if (st.isSymbolicLink()) throw new Error(message);
  if (!st.isDirectory()) throw new Error(`refused: ${dir} is not a folder`);
  // The spelling on disk: a case-insensitive volume returns it, and stillConfined compares against it.
  const real = fs.realpathSync.native(dir);
  if (path.dirname(real) !== c.dir) throw moved();
  const again = fs.lstatSync(real, { bigint: true });
  if (again.dev !== st.dev || again.ino !== st.ino) throw moved();
  return { dir: real, message, dev: st.dev, ino: st.ino };
}

/** Makes `<c.dir>/<name>` under a random name first and renames it in; see `plainFolderIn`. */
function makeByRename(c: ConfinedDir, name: string, moved: () => Error): void {
  // Short and independent of `name`: a member folder near the name-length limit still gets its temp name.
  const tmp = path.join(c.dir, `.mk-${process.pid}-${crypto.randomBytes(6).toString("hex")}`);
  fs.mkdirSync(tmp);
  let mine: fs.BigIntStats | null = null;
  try {
    mine = fs.lstatSync(tmp, { bigint: true });
  } catch {
    /* the folder moved between the two calls: the random name is not behind the link, nothing to take back there */
  }
  const takeBack = () => {
    try {
      const now = fs.lstatSync(tmp, { bigint: true });
      if (mine && now.isDirectory() && now.dev === mine.dev && now.ino === mine.ino) fs.rmdirSync(tmp);
    } catch {
      /* gone, or the folder moved: the random name is not in the link's target */
    }
  };
  if (!mine || !stillConfined(c)) {
    takeBack();
    throw moved();
  }
  const there = () => {
    try {
      fs.lstatSync(path.join(c.dir, name));
      return true;
    } catch {
      return false;
    }
  };
  // Made by another start meanwhile: theirs is used, never replaced (a rename would replace it while it is empty).
  if (there()) return takeBack();
  try {
    fs.renameSync(tmp, path.join(c.dir, name));
  } catch (e) {
    takeBack();
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw moved();
    // Made by someone else meanwhile (with something in it, or Windows refusing to replace): theirs is used.
    if ((code === "EEXIST" || code === "ENOTEMPTY" || code === "EPERM") && there()) return;
    throw e;
  }
}

/** An error saying a checked folder changed; a start retries those (another start may have made the same folder). */
function changedError(message: string): Error {
  return Object.assign(new Error(message), { folderChanged: true });
}

/** Runs `fn` again, at most twice more, when a checked folder changed under it: a link swapped in is refused on the next run. */
function retryChanged<T>(fn: () => T): T {
  for (let n = 0; ; n++) {
    try {
      return fn();
    } catch (e) {
      if (n >= 2 || !(e as { folderChanged?: boolean }).folderChanged) throw e;
    }
  }
}

/**
 * Removes `<c.dir>/<name>` when it is an empty folder, through the vendored aside rename: a folder swapped for a link
 * meanwhile has nothing removed behind it. False when it is not empty, not a folder, missing, or `c` moved.
 */
export function removeEmptyConfined(c: ConfinedDir, name: string): boolean {
  // Looked at first: a folder with anything in it is never moved aside, so its name is never free meanwhile.
  try {
    const sub = plainFolderIn(c, name, `${path.join(c.dir, name)} is a symbolic link`, { mode: "existing" });
    if (fs.readdirSync(sub.dir).length) return false;
  } catch {
    return false;
  }
  let aside: string | null;
  try {
    aside = asideConfined(c, name, "unlinking");
  } catch {
    return false;
  }
  if (aside === null) return false;
  try {
    const st = fs.lstatSync(aside);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error("not a folder");
    fs.rmdirSync(aside);
    return true;
  } catch {
    try {
      fs.renameSync(aside, path.join(c.dir, name));
    } catch {
      /* the folder moved meanwhile; the entry stays under the aside name, for recoverAsides */
    }
    return false;
  }
}

/** `<main>/.worktrees` as a plain folder of the repository, made when missing; a link there, or a swap meanwhile, is refused. */
export function treesRootConfined(main: string): ConfinedDir {
  const message = (d: string) => `refused: ${d} is a symbolic link; a tree is made only in a real folder of the repository`;
  return retryChanged(() => plainFolderIn(confinedAt(main, message(main)), TREES_DIR, message(path.join(main, TREES_DIR))));
}

/**
 * A new worktree for a session in `cwd` (ADR-012): branch `worktree-<name>` in
 * `<main checkout>/.worktrees/<name>` — also when `cwd` is itself a tree, so
 * trees never nest in each other — kept out of the repository's status by its
 * `info/exclude`. It starts from `fresh` (default) or `here`, and gets the
 * files `.worktreeinclude` lists and git ignores. A taken name gets `-2`,
 * `-3`, …: git refuses a branch or folder that exists, so a name is taken by
 * whoever creates it first. Returns the folder the session starts in — the same
 * subfolder of the new checkout as `cwd` was of the old one, or the nearest
 * folder above it the checkout has (an untracked folder is not checked out).
 * Throws with git's reason when it cannot be made.
 */
export function newWorktree(cwd: string, providerId: ProviderId, o: TreeOptions = {}): MadeWorktree {
  if (o.at) return newTaskTree(cwd, o, o.at);
  const git = (...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", timeout: 30_000 });
  const top = gitToplevel(cwd);
  const main = mainCheckout(cwd) ?? top;
  const base = o.name !== undefined ? checkTreeName(o.name) : treeName(o.task, providerId, o.rand);
  const root = path.join(main, TREES_DIR);
  checkTreeRoot(main, root);
  const prefix = git("rev-parse", "--show-prefix").stdout.trim();
  const from = resolveBase(cwd, o.base ?? "fresh", o.fetchTimeoutMs);
  for (let n = 1; n <= 50; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    const dir = path.join(root, name);
    const branch = `${TREE_BRANCH_PREFIX}${name}`;
    if (lexists(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new Error(`refused: ${dir} is a symbolic link; a tree is made only in a real folder of the repository`);
    if (lexists(dir) || git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 0) continue;
    let trees = treesRootConfined(main);
    excludeTrees(main);
    // git acts by path from here on and cannot be confined from Node: the folder is checked once more right before
    // (and looked up again once, as another start may have made it at the same moment).
    if (!stillConfined(trees)) trees = treesRootConfined(main);
    if (!stillConfined(trees)) throw new Error(`${trees.message} (the folder changed before the tree was made)`);
    // --no-track: a tree's branch never pushes to the trunk it started from by itself.
    // The checked folder's real path: a link swapped in above it since does not redirect git's path.
    const add = git("worktree", "add", "-q", "--no-track", "-b", branch, path.join(trees.dir, name), from.commit || from.ref);
    if (add.status === 0) return { cwd: nearestIn(dir, prefix), dir, branch, name, base: from, ...copyIncluded(top, dir) };
    // Another start took this name between the check and the add: try the next one.
    if (lexists(dir) || git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 0) continue;
    throw new Error(`could not make a worktree: ${(add.stderr || add.stdout).trim()}`);
  }
  throw new Error(`could not make a worktree: every name from ${base} to ${base}-50 is taken`);
}

/** A member path below an environment repository: forward slashes, relative, no `.` or `..` part. Throws otherwise. */
export function memberPathParts(memberPath: string): string[] {
  const parts = memberPath.split("/");
  if (!memberPath || memberPath.includes("\\") || /^[A-Za-z]:/.test(memberPath) || parts.some((p) => p === "" || p === "." || p === "..")) throw new Error(`not a member path: ${JSON.stringify(memberPath)}`);
  return parts;
}

/** Where a task's tree of one member sits: `<root>/.worktrees/<name>/<member path>`. */
export function taskTreeDir(root: string, name: string, memberPath: string): string {
  return path.join(root, TREES_DIR, name, ...memberPathParts(memberPath));
}

/**
 * Makes each missing folder from `root` down to `dir`, refusing a link or a non-folder on the way,
 * so nothing git or a person could redirect carries a tree out of the environment repository.
 */
/**
 * Makes each missing folder from `root` down to `dir` as a plain folder below the root's real path, refusing a link
 * or a non-folder on the way and a swap meanwhile, so nothing git or a person could redirect carries a tree out of
 * the environment repository. Returns the checked `dir`.
 */
export function confineTaskFolders(root: string, dir: string): ConfinedDir {
  const rel = path.relative(root, dir);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refused: ${dir} is not below ${root}`);
  return retryChanged(() => {
    let c = confinedAt(root, `refused: ${root} is a symbolic link`);
    for (const part of rel.split(path.sep)) c = plainFolderIn(c, part, `refused: ${path.join(c.dir, part)} is a symbolic link; a task folder is made only of real folders`);
    return c;
  });
}

/** Keeps `.worktrees/` out of the environment repository's own status, when it is a git repository of its own. */
function excludeTaskFolders(root: string): void {
  const top = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 30_000 });
  if (top.status !== 0 || fs.realpathSync.native(top.stdout.trim()) !== fs.realpathSync.native(root)) return;
  excludeTrees(root);
}

/** A member's tree in a task folder (5.2): exactly at its place, branch `worktree-<name>`, never renamed. */
function newTaskTree(cwd: string, o: TreeOptions, at: { root: string; memberPath: string }): MadeWorktree {
  if (o.name === undefined) throw new Error("a tree in a task folder needs the task's name");
  const name = checkTreeName(o.name);
  const git = (...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", timeout: 30_000 });
  const top = gitToplevel(cwd);
  const dir = taskTreeDir(at.root, name, at.memberPath);
  const branch = `${TREE_BRANCH_PREFIX}${name}`;
  if (lexists(dir)) throw new Error(`${dir} exists already`);
  if (git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 0) throw new Error(`the branch ${branch} exists already`);
  const prefix = git("rev-parse", "--show-prefix").stdout.trim();
  const from = resolveBase(cwd, o.base ?? "fresh", o.fetchTimeoutMs);
  let folder = confineTaskFolders(at.root, path.dirname(dir));
  excludeTaskFolders(at.root);
  if (!stillConfined(folder)) folder = confineTaskFolders(at.root, path.dirname(dir));
  // git acts by path from here on and cannot be confined from Node: the folder is checked once more right before.
  if (!stillConfined(folder)) throw new Error(`${folder.message} (the folder changed before the tree was made)`);
  const add = git("worktree", "add", "-q", "--no-track", "-b", branch, path.join(folder.dir, path.basename(dir)), from.commit || from.ref);
  if (add.status !== 0) throw new Error(`could not make a worktree: ${(add.stderr || add.stdout).trim()}`);
  return { cwd: nearestIn(dir, prefix), dir, branch, name, base: from, ...copyIncluded(top, dir), taskFolder: { root: at.root, dir: path.join(at.root, TREES_DIR, name) } };
}

/**
 * Removes the folders a task tree's removal emptied, up to and with the task's folder; never `.worktrees` itself, never
 * a folder with anything in it. Each folder is opened from the environment repository down and removed through the
 * confined remove, so a folder swapped for a link meanwhile has nothing removed behind it.
 */
function pruneTaskFolder(w: MadeWorktree): void {
  if (!w.taskFolder) return;
  const rel = path.relative(w.taskFolder.root, path.dirname(w.dir));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  const parts = rel.split(path.sep);
  // parts[0] is `.worktrees`, parts[1] the task's name: the chain stops at the task folder.
  if (parts.length < 2 || parts[0] !== TREES_DIR) return;
  const chain: ConfinedDir[] = [];
  try {
    let c = confinedAt(w.taskFolder.root, `refused: ${w.taskFolder.root} is a symbolic link`);
    for (const part of parts) {
      chain.push(c);
      c = plainFolderIn(c, part, `refused: ${path.join(c.dir, part)} is a symbolic link`, { mode: "existing" });
    }
  } catch {
    return;
  }
  for (let i = parts.length - 1; i >= 1; i--) if (!removeEmptyConfined(chain[i]!, parts[i]!)) return;
}

/** One line for the person about a tree a start made: where, which branch, from what, and the names of copied files. */
export function madeLine(m: MadeWorktree): string {
  return `Tree ${m.dir} on ${m.branch}, ${m.base.note}.${m.copied.length ? ` Copied from .worktreeinclude: ${m.copied.join(", ")}.` : ""}${m.skipped.length ? ` Not copied (the new tree does not ignore them, or a folder on the way is a link): ${m.skipped.join(", ")}.` : ""}`;
}

function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** NUL-separated `git ls-files` output, as paths. */
function lsFiles(cwd: string, args: string[]): string[] {
  const r = spawnSync("git", ["-C", cwd, "ls-files", "-z", ...args], { encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
}

/** Whether `dst`'s parent folders inside `dir` are real folders, none of them a link out of it. */
function parentsInside(dir: string, rel: string): boolean {
  const realDir = fs.realpathSync.native(dir);
  let at = dir;
  for (const part of rel.split("/").slice(0, -1)) {
    at = path.join(at, part);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(at);
    } catch {
      // Not there yet: made as a real folder below; nothing further down can be a link.
      return true;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    const real = fs.realpathSync.native(at);
    if (real !== realDir && !real.startsWith(realDir + path.sep)) return false;
  }
  return true;
}

/** The ones of `rels` git ignores in the checkout `dir` (a tracked path is not ignored). */
function ignoredIn(dir: string, rels: string[]): Set<string> {
  if (!rels.length) return new Set();
  const r = spawnSync("git", ["-C", dir, "check-ignore", "-z", "--stdin"], { input: rels.join("\0") + "\0", encoding: "utf8", timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  // 0: some ignored, 1: none; anything else is an error, and then nothing counts as ignored.
  return r.status === 0 ? new Set(r.stdout.split("\0").filter(Boolean)) : new Set();
}

/**
 * Copies into the new tree what `.worktreeinclude` (gitignore syntax) in the
 * checkout `from` lists — only files that are listed AND ignored there AND
 * ignored in the new tree too, so a tracked or merely untracked file never
 * travels and a copy never shows up as a change the tree's ship would take —
 * and never through a folder of the new tree that is a link. Returns the names
 * copied and the names skipped. The names go to the debug log; a file's
 * contents are never read into this process beyond the copy, never printed and
 * never stored (ADR-012 2, W10).
 */
export function copyIncluded(from: string, dir: string): { copied: string[]; skipped: string[] } {
  const list = path.join(from, ".worktreeinclude");
  if (!fs.existsSync(list)) return { copied: [], skipped: [] };
  const ignored = new Set(lsFiles(from, ["--others", "--ignored", "--exclude-standard"]));
  const listed = lsFiles(from, ["--others", "--ignored", `--exclude-from=${list}`]).filter((rel) => ignored.has(rel) && rel.split("/")[0] !== TREES_DIR);
  const skipped: string[] = [];
  const safe: string[] = [];
  for (const rel of listed) (parentsInside(dir, rel) ? safe : skipped).push(rel);
  const ignoredThere = ignoredIn(dir, safe);
  const copied: string[] = [];
  for (const rel of safe) {
    if (!ignoredThere.has(rel)) {
      skipped.push(rel);
      continue;
    }
    const src = path.join(from, rel);
    const dst = path.join(dir, rel);
    try {
      const st = fs.lstatSync(src);
      // A regular file only: a link could point anywhere.
      if (!st.isFile() || lexists(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      // Checked again after the folders exist: nothing on the way may have become a link.
      if (!parentsInside(dir, rel)) {
        skipped.push(rel);
        continue;
      }
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst, st.mode & 0o777);
      copied.push(rel);
    } catch {
      // One file that cannot be copied does not stop the start; it is simply not there.
    }
  }
  if (copied.length || skipped.length) logDebug({ kind: "action", what: "worktree-include", ok: true, detail: { files: copied.length, names: copied.join(" "), skipped: skipped.join(" ") } });
  return { copied, skipped: skipped.sort() };
}

/** `prefix` inside the checkout `dir`, or the nearest folder above it that exists there. */
function nearestIn(dir: string, prefix: string): string {
  const parts = prefix.split("/").filter(Boolean);
  for (let n = parts.length; n > 0; n--) {
    const p = path.join(dir, ...parts.slice(0, n));
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
  }
  return dir;
}

/** The main checkout of the repository `cwd` is in (also from inside a linked
 *  worktree), or null for a bare repository. */
export function mainCheckout(cwd: string): string | null {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  return path.basename(common) === ".git" ? path.dirname(common) : null;
}

/**
 * Takes back a worktree a start made and could not use — only while it is
 * pristine: nothing changed or added in it and its branch still at the commit it
 * was made at. Never forced: `git worktree remove` without `--force`, and the
 * branch deleted only if it still points at that commit. Otherwise the tree and
 * its branch stay, and `why` says what is in it.
 */
export function removeWorktree(w: MadeWorktree): { removed: true } | { removed: false; why: string } {
  const main = mainCheckout(w.dir);
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", timeout: 30_000 });
  if (!main) return { removed: false, why: "its main checkout was not found" };
  const status = git(w.dir, "status", "--porcelain", "--untracked-files=all");
  if (status.status !== 0) return { removed: false, why: "its state could not be read" };
  if (status.stdout.trim()) return { removed: false, why: "it has changes" };
  const tip = git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${w.branch}`).stdout.trim();
  if (!w.base.commit || tip !== w.base.commit) return { removed: false, why: `${w.branch} has commits of its own` };
  const rm = git(main, "worktree", "remove", w.dir);
  if (rm.status !== 0) return { removed: false, why: (rm.stderr || rm.stdout).trim() || "git refused to remove it" };
  // Compare-and-delete: only while the branch is still at the commit the tree was made at.
  git(main, "update-ref", "-d", `refs/heads/${w.branch}`, w.base.commit);
  pruneTaskFolder(w);
  return { removed: true };
}
