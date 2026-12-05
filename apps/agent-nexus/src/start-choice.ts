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
import type { ProviderId } from "./providers.js";
import { CODEX_SUBCOMMANDS } from "./terminal-sync.js";
import { treeDefaultFor } from "./worktree-default.js";

export interface StartChoice {
  model?: string;
  /** The thinking level, in the tool's own words (`high`, `max`, `minimal`…). */
  effort?: string;
}

/** A model or level is one word: it is placed on the tool's command line. */
const PLAIN = /^[A-Za-z0-9][\w.:\[\]-]*$/;

/** The tool's own arguments for the choice. Throws when the tool has no such choice. */
export function choiceArgs(providerId: ProviderId, c: StartChoice): string[] {
  if (c.model !== undefined && !PLAIN.test(c.model)) throw new Error(`not a model name: ${c.model}`);
  if (c.effort !== undefined && !PLAIN.test(c.effort)) throw new Error(`not a thinking level: ${c.effort}`);
  if (providerId === "antigravity") {
    if (c.model !== undefined || c.effort !== undefined) throw new Error("Antigravity starts on its own model; it takes no model or thinking choice");
    return [];
  }
  const model = c.model !== undefined ? ["--model", c.model] : [];
  if (c.effort === undefined) return model;
  // Codex reads thinking as a config value; Claude has its own flag.
  return providerId === "codex" ? [...model, "-c", `model_reasoning_effort="${c.effort}"`] : [...model, "--effort", c.effort];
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
  /** What it started from, and how that was found. */
  base: { asked: TreeBase; ref: string; how: "fetched" | "cached" | "head"; note: string };
  /** The files `.worktreeinclude` copied in, by name. */
  copied: string[];
}

export interface TreeOptions {
  base?: TreeBase;
  /** `--name`: the tree's name as it is. */
  name?: string;
  /** The task the name is made from when no name is given. */
  task?: string;
  fetchTimeoutMs?: number;
  rand?: () => string;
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
  const head = (why: string): MadeWorktree["base"] => ({ asked, ref: "HEAD", how: "head", note: `from HEAD (${why})` });
  if (asked === "here") return { asked, ref: "HEAD", how: "head", note: "from HEAD" };
  const remotes = git("remote").stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) return head("no remote");
  const sym = git("symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`);
  const has = (b: string) => git("rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${b}^{commit}`).status === 0;
  const branch = sym.status === 0 ? sym.stdout.trim().replace(`refs/remotes/${remote}/`, "") : ["main", "master"].find(has);
  if (!branch) return head(`the default branch of ${remote} is not known; git remote set-head ${remote} --auto sets it`);
  const ref = `${remote}/${branch}`;
  const fetched = spawnSync("git", ["-C", cwd, "fetch", "--quiet", "--no-tags", remote, branch], { encoding: "utf8", timeout: timeoutMs, env: GIT_ENV });
  if (fetched.status === 0 && has(branch)) return { asked, ref, how: "fetched", note: `from ${ref}, fetched just now` };
  const why = fetched.error ? `the fetch took longer than ${Math.round(timeoutMs / 1000)} s` : "the fetch failed";
  if (has(branch)) return { asked, ref, how: "cached", note: `from the cached ${ref} (${why})` };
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

/** Keeps `.worktrees/` out of `git status` through the repository's own exclude file, once, and only when nothing ignores it yet. */
function excludeTrees(main: string): void {
  if (spawnSync("git", ["-C", main, "check-ignore", "-q", `${TREES_DIR}/`], { encoding: "utf8", timeout: 30_000 }).status === 0) return;
  const common = spawnSync("git", ["-C", main, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 30_000 }).stdout.trim();
  if (!common) return;
  const file = path.join(common, "info", "exclude");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  if (text.split(/\r?\n/).includes(`/${TREES_DIR}/`)) return;
  fs.appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}/${TREES_DIR}/\n`);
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
    fs.mkdirSync(root, { recursive: true });
    excludeTrees(main);
    // --no-track: a tree's branch never pushes to the trunk it started from by itself.
    const add = git("worktree", "add", "-q", "--no-track", "-b", branch, dir, from.ref);
    if (add.status === 0) return { cwd: nearestIn(dir, prefix), dir, branch, name, base: from, copied: copyIncluded(top, dir) };
    // Another start took this name between the check and the add: try the next one.
    if (lexists(dir) || git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 0) continue;
    throw new Error(`could not make a worktree: ${(add.stderr || add.stdout).trim()}`);
  }
  throw new Error(`could not make a worktree: every name from ${base} to ${base}-50 is taken`);
}

/** One line for the person about a tree a start made: where, which branch, from what, and the names of copied files. */
export function madeLine(m: MadeWorktree): string {
  return `Tree ${m.dir} on ${m.branch}, ${m.base.note}.${m.copied.length ? ` Copied from .worktreeinclude: ${m.copied.join(", ")}.` : ""}`;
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

/**
 * Copies into the new tree what `.worktreeinclude` (gitignore syntax) in the
 * checkout `from` lists — only files that are listed AND ignored, so a tracked
 * or merely untracked file never travels — and returns their names. The names
 * go to the debug log; a file's contents are never read into this process
 * beyond the copy, never printed and never stored (ADR-012 2, W10).
 */
export function copyIncluded(from: string, dir: string): string[] {
  const list = path.join(from, ".worktreeinclude");
  if (!fs.existsSync(list)) return [];
  const ignored = new Set(lsFiles(from, ["--others", "--ignored", "--exclude-standard"]));
  const listed = lsFiles(from, ["--others", "--ignored", `--exclude-from=${list}`]);
  const copied: string[] = [];
  for (const rel of listed) {
    if (!ignored.has(rel) || rel.split("/")[0] === TREES_DIR) continue;
    const src = path.join(from, rel);
    const dst = path.join(dir, rel);
    try {
      const st = fs.lstatSync(src);
      // A regular file only: a link could point anywhere.
      if (!st.isFile() || lexists(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dst, st.mode & 0o777);
      copied.push(rel);
    } catch {
      // One file that cannot be copied does not stop the start; it is simply not there.
    }
  }
  if (copied.length) logDebug({ kind: "action", what: "worktree-include", ok: true, detail: { files: copied.length, names: copied.join(" ") } });
  return copied;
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
function mainCheckout(cwd: string): string | null {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", timeout: 30_000 });
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  return path.basename(common) === ".git" ? path.dirname(common) : null;
}

/** Takes back a worktree a start made and could not use: the checkout, then its
 *  branch. Best effort — a start that failed reports its own reason. */
export function removeWorktree(w: MadeWorktree): void {
  const main = mainCheckout(w.dir);
  spawnSync("git", ["-C", main ?? path.dirname(w.dir), "worktree", "remove", "--force", w.dir], { encoding: "utf8", timeout: 30_000 });
  if (main) spawnSync("git", ["-C", main, "branch", "-D", w.branch], { encoding: "utf8", timeout: 30_000 });
}
