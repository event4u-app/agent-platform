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
import { appendConfined, inConfined, linksBelow, removeConfined, stillConfined, writeConfined, type ConfinedDir, type EntryIdentity } from "./plain-dir.js";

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
  /**
   * The repository's git directory as it was when the tree was made (its path, device and inode, as strings): the
   * removal refuses a git directory that is not this one, so one swapped for a link later has nothing removed in it.
   */
  gitDir?: { dir: string; dev: string; ino: string };
  /** The files `.worktreeinclude` copied in, by name. */
  copied: string[];
  /** Files `.worktreeinclude` listed that were not copied, by name: the new tree does not ignore them, or a folder on their way is a link. */
  skipped: string[];
  /** A tree in a task folder (5.2): the environment repository and the task's folder below it (`<root>/.worktrees/<name>`). */
  taskFolder?: { root: string; dir: string; pin?: RootIdentity };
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
  at?: { root: string; memberPath: string; pin?: RootIdentity };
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
 * remote ref; without either, HEAD. `note` says which, for the person. Throws when the git directory was swapped for
 * a link while git fetched (environment-repository 5.5e): what its path reaches then is not the repository's own.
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
  // Run in the held git directory (GIT_DIR=.): a git directory swapped for a link meanwhile gets no ref or object.
  const fetched = fetchHeld(cwd, ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${ref}`], timeoutMs);
  // `fetched` only when the commit used is the one this fetch brought (its FETCH_HEAD is in the git directory it ran in).
  const got = fetched.status === 0 ? fetched.head : "";
  if (got && got === sha(`refs/remotes/${ref}`)) return { asked, ref, commit: got, how: "fetched", note: `from ${ref}, fetched just now` };
  // The git directory swapped while git fetched: nothing read through its path now is the repository's own.
  if (fetched.changed) throw new Error(`refused: ${fetched.changed}`);
  const why = fetched.refused ?? (fetched.error ? `the fetch took longer than ${Math.round(timeoutMs / 1000)} s` : "the fetch failed");
  if (has(branch)) return { asked, ref, commit: sha(`refs/remotes/${ref}`), how: "cached", note: `from the cached ${ref} (${why})` };
  return head(`${why} and there is no cached ${ref}`);
}

/**
 * The git directory shared by every checkout of the repository `cwd` is in, absolute; "" when there is none. Asked
 * without `--path-format=absolute`, which resolves links: a git directory that is a link is named by its own path, and
 * `confinedAt` refuses it, instead of being named by its target.
 */
function commonDir(cwd: string): string {
  const out = spawnSync("git", ["-C", cwd, "rev-parse", "--git-common-dir"], { encoding: "utf8", timeout: 30_000 }).stdout.trim();
  if (!out) return "";
  const named = path.resolve(cwd, out);
  return ownCommonDir(cwd, named) ? named : "";
}

/** A value git reads from `.git`, `gitdir` or `commondir`: trailing CR and LF go, nothing else (git's own rule). */
const gitFileValue = (text: string): string => text.replace(/[\r\n]+$/, "");

/** The real path `rel` reaches from `base` as git joins them (no lexical `..` folding); null when it does not resolve. */
function gitJoinReal(base: string, rel: string): string | null {
  try {
    return fs.realpathSync.native(path.isAbsolute(rel) ? rel : `${base}${path.sep}${rel}`);
  } catch {
    return null;
  }
}

/**
 * The common directory git named for `cwd` is the checkout's own (5.5d review): `<top>/.git` with no `commondir` file of
 * its own, or for a linked tree the folder its entry's `commondir` names (or the entry itself without one). Git follows
 * a `commondir` file in a plain `.git` too, which would send every write of this repository to another one.
 */
function ownCommonDir(cwd: string, named: string): boolean {
  const realNamed = gitJoinReal(named, ".");
  if (realNamed === null) return false;
  const top = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 30_000 }).stdout.trim();
  // A bare repository: its own directory, with no commondir.
  if (!top) return !lexists(path.join(named, "commondir"));
  const dotGit = path.join(top, ".git");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dotGit);
  } catch {
    return false;
  }
  if (st.isDirectory()) return !lexists(path.join(dotGit, "commondir")) && gitJoinReal(dotGit, ".") === realNamed;
  if (!st.isFile()) return false;
  let entry: string;
  try {
    const m = /^gitdir: (.*)$/.exec(gitFileValue(fs.readFileSync(dotGit, "utf8")).split("\n")[0]!);
    if (!m) return false;
    entry = path.isAbsolute(m[1]!) ? m[1]! : `${top}${path.sep}${m[1]!}`;
  } catch {
    return false;
  }
  let cd: string | null = null;
  try {
    cd = gitFileValue(fs.readFileSync(path.join(entry, "commondir"), "utf8"));
  } catch {
    /* no commondir: the entry is its own common directory */
  }
  return (cd === null ? gitJoinReal(entry, ".") : gitJoinReal(entry, cd)) === realNamed;
}

/** Git's environment for a call in a held folder: only the `GIT_DIR` given says which repository, nothing inherited. */
function heldGitEnv(gitDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...GIT_ENV, GIT_DIR: gitDir };
  for (const k of ["GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX"]) delete env[k];
  return env;
}

/**
 * `git <args>` with `c` held as its working directory (environment-repository 5.5): git starts in the held folder, so a
 * folder (or an ancestor) swapped for a link before it starts redirects nothing; `gitDir` is relative to `c` or absolute.
 * `changed` says the held folder was not the checked one any more when git returned: it was swapped while git ran.
 * Git's writes relative to the held folder stayed in it, but git names its lock files by their full path
 * (`GIT_LOCKS_NOTE`), so a caller that wrote a ref refuses or reports instead of going on.
 */
export function gitHeld(c: ConfinedDir, args: string[], gitDir: string, timeout = 30_000, workTree?: string, guard?: () => string | null): ReturnType<typeof spawnSync> & { stdout: string; stderr: string; changed: boolean; refused?: string } {
  const env = heldGitEnv(gitDir);
  if (workTree !== undefined) env.GIT_WORK_TREE = workTree;
  const r = inConfined(c, () => {
    // Checked in the same hold that starts git, right before it starts (5.5d): a refusal starts nothing; after the check
    // the working directory must still be the held folder (a hold inside it came back to it).
    let refused = guard?.() ?? null;
    if (refused === null && guard) {
      const here = fs.lstatSync(".", { bigint: true });
      if (here.dev !== c.dev || here.ino !== c.ino) refused = `refused: ${c.dir} changed before git started`;
    }
    if (refused !== null) return { pid: 0, output: [], stdout: "", stderr: refused, status: 1, signal: null, refused } as ReturnType<typeof spawnSync> & { stdout: string; stderr: string; refused: string };
    // A large buffer: a clean tree's index listing must not be refused for its size.
    return spawnSync("git", args, { encoding: "utf8", timeout, env, maxBuffer: 1024 * 1024 * 1024 }) as ReturnType<typeof spawnSync> & { stdout: string; stderr: string; refused?: string };
  });
  // A refused call started nothing: there is no run for the folder to have changed in.
  return Object.assign(r, { changed: r.refused === undefined && !stillConfined(c) });
}

/** What a folder swapped while git wrote a ref in it may have cost (environment-repository 5.5e, ADR-012 § Git's lock files). */
export const GIT_LOCKS_NOTE = "git names its lock files by their full path, so a lock file of the same name behind the link may have been renamed onto its ref there or deleted (ADR-012, Git's lock files)";

/** The message for a held git call whose folder `c` was swapped while git ran (`gitHeld(...).changed`). */
export function changedWhileGitRan(c: ConfinedDir, what: string): string {
  return `${c.dir} changed while git ${what}; ${GIT_LOCKS_NOTE}`;
}

/** The pinned git directory, checked to be the same folder still (reached through no link at its name). */
function pinnedGitDir(pin: NonNullable<MadeWorktree["gitDir"]>): ConfinedDir {
  const c = confinedAt(pin.dir, `refused: ${pin.dir} is a symbolic link`);
  if (String(c.dev) !== pin.dev || String(c.ino) !== pin.ino || !stillConfined(c)) throw new Error(`refused: ${pin.dir} is not the git directory the tree was made in`);
  return c;
}

/** The folders of a git directory git opens by name to write: its objects, refs and logs (5.5d). */
export const GIT_WRITES: readonly string[] = ["objects", "refs", "logs", "reftable"];

/**
 * Why git must not run in the held git directory `c`: a link among its entries or below `below` (git opens those by
 * name, and would write behind the link, environment-repository 5.5d), or `c` changed; null when there is none. A check
 * of the moment before git starts: what changes while git runs is git's own run (5.5b).
 */
export function gitDirLink(c: ConfinedDir, below: readonly string[] = GIT_WRITES, common?: ConfinedDir): string | null {
  try {
    const found = linksBelow(c, below);
    if (found.length) return `refused: ${path.join(c.dir, ...found[0]!.split("/"))} is a link, and git would write behind it`;
    // Git takes the common directory from a `commondir` file: only a linked tree's entry has one, and it must name the
    // checked `common` (a regular file naming another repository would send objects and refs there).
    const named = inConfined(c, () => {
      let st: fs.Stats;
      try {
        st = fs.lstatSync("commondir");
      } catch {
        return null;
      }
      if (!st.isFile()) return "";
      return gitFileValue(fs.readFileSync("commondir", "utf8"));
    });
    if (named === null) return common ? `refused: ${c.dir} has no commondir naming ${common.dir}` : null;
    if (!common) return `refused: ${path.join(c.dir, "commondir")} names another git directory, which git would write in`;
    const real = named ? gitJoinReal(c.dir, named) : null;
    if (real !== common.dir || !stillConfined(common)) return `refused: ${path.join(c.dir, "commondir")} names ${named || "nothing"}, not ${common.dir}`;
    return null;
  } catch {
    return `refused: ${c.dir} changed before git started`;
  }
}

/** The `fresh` fetch in the repository's own git directory, held (GIT_DIR=.), with the FETCH_HEAD it wrote. */
function fetchHeld(cwd: string, args: string[], timeoutMs: number): { status: number | null; error?: Error; head: string; refused?: string; changed?: string } {
  let c: ConfinedDir;
  try {
    const common = commonDir(cwd);
    if (!common) return { status: 1, head: "" };
    c = confinedAt(common, `refused: ${common} is a symbolic link`);
  } catch {
    return { status: 1, head: "" };
  }
  const r = gitHeld(c, args, ".", timeoutMs, undefined, () => gitDirLink(c));
  if (r.refused) return { status: 1, head: "", refused: r.refused };
  if (r.changed) return { status: r.status ?? 1, head: "", changed: changedWhileGitRan(c, "fetched") };
  if (r.status !== 0) return { status: r.status, ...(r.error ? { error: r.error } : {}), head: "" };
  const head = gitHeld(c, ["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"], ".");
  return { status: 0, head: head.status === 0 ? head.stdout.trim() : "" };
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
  const common = commonDir(main);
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

/** The device and inode Agent Environment pinned for an environment repository's folder (environment-repository 5.5a). */
export interface RootIdentity {
  dev: string;
  ino: string;
}

/**
 * An environment repository's folder as a checked folder that is the one Agent Environment pinned: its real path is
 * read from a path, so a folder above it swapped for a link before that read is trusted as the root by the path
 * alone; the pin (device and inode, from `agent-environment project --json`) refuses it. Without a pin (a repository
 * never registered, or a plain tree's repository, ADR-012) the folder is what its path reaches, as `confinedAt`.
 */
export function confinedRoot(root: string, pin?: RootIdentity): ConfinedDir {
  const c = confinedAt(root, `refused: ${root} is a symbolic link`);
  if (pin && (String(c.dev) !== pin.dev || String(c.ino) !== pin.ino)) {
    throw new Error(`refused: ${root} is not the environment repository Agent Environment pinned (its device and inode differ: it was replaced, or a folder above it was swapped for a link); agent-environment project --dir ${root} says what changed`);
  }
  return c;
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
 * or only an existing one (`existing`). Every step is by the plain name inside `c` held as the working directory
 * (`inConfined`, environment-repository 5.5), so a folder swapped for a link at any moment gets no folder of this call
 * behind it, not even for a moment. A link, a non-folder or a moved `c` is refused. The returned path is the folder's
 * real path (its spelling on disk). When another start made the same folder in the same moment, `make` uses theirs and
 * never replaces it; `exclusive` refuses it (EEXIST).
 */
export function plainFolderIn(c: ConfinedDir, name: string, message: string, o: { mode?: "make" | "exclusive" | "existing" } = {}): ConfinedDir {
  if (!name || name !== path.basename(name) || name === "." || name === "..") throw new Error(`${JSON.stringify(name)} is not a plain folder name`);
  const mode = o.mode ?? "make";
  const dir = path.join(c.dir, name);
  const moved = () => changedError(`${c.message} (the folder changed while a folder was made or read in it)`);
  if (!stillConfined(c)) throw moved();
  return inConfined(c, () => {
    const look = (): fs.BigIntStats | null => {
      try {
        return fs.lstatSync(name, { bigint: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    };
    if (mode === "exclusive") {
      try {
        fs.mkdirSync(name);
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
      try {
        fs.mkdirSync(name);
      } catch (e) {
        // Made by another start meanwhile: theirs is used, checked below like any existing folder.
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
    const st = look();
    if (!st) throw new Error(`refused: ${dir} went away while it was made`);
    if (st.isSymbolicLink()) throw new Error(message);
    if (!st.isDirectory()) throw new Error(`refused: ${dir} is not a folder`);
    // The spelling on disk (a case-insensitive volume returns it), resolved through the held folder: when `c` was moved
    // meanwhile its real path is not `c.dir` any more, and the folder made in it is refused (it stays in the moved `c`).
    const real = fs.realpathSync.native(name);
    if (path.dirname(real) !== c.dir || !stillConfined(c)) throw moved();
    const again = fs.lstatSync(real, { bigint: true });
    if (again.dev !== st.dev || again.ino !== st.ino) throw moved();
    return { dir: real, message, dev: st.dev, ino: st.ino };
  }, moved);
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
 * Removes `<c.dir>/<name>` when it is an empty folder, through the vendored confined remove (aside rename and rmdir,
 * by plain names in the held folder): a folder swapped for a link meanwhile has nothing moved or removed behind it.
 * False when it is not empty, not a folder, missing, or `c` moved.
 */
export function removeEmptyConfined(c: ConfinedDir, name: string): boolean {
  // Looked at first: a folder with anything in it is never moved aside, so its name is never free meanwhile.
  try {
    const sub = plainFolderIn(c, name, `${path.join(c.dir, name)} is a symbolic link`, { mode: "existing" });
    if (fs.readdirSync(sub.dir).length) return false;
  } catch {
    return false;
  }
  try {
    return removeConfined(c, name, { emptyFolder: true });
  } catch {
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
  // The start's own repository first: a commondir file in its .git makes git (and `worktree list`) name another
  // repository, whose checkout would get the tree (5.5d review).
  if (!commonDir(cwd)) {
    // Outside any repository this says so (gitToplevel throws); inside one, the git directory is not its own.
    gitToplevel(cwd);
    throw new Error(`could not make a worktree: ${cwd} has no git directory of its own (a commondir file there names another one)`);
  }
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
    // Looked up again once: another start may have made the folder at the same moment.
    if (!stillConfined(trees)) trees = treesRootConfined(main);
    // A checkout whose `.git` holds a `commondir` naming another repository has no git directory of its own (5.5d).
    const common = commonDir(main);
    if (!common) throw new Error(`could not make a worktree: ${main} has no git directory of its own (a commondir file there names another one)`);
    const gitDir = heldGitDir(common);
    const add = addTreeHeld(trees, name, branch, from.commit || from.ref, gitDir);
    if (add.ok) return { cwd: nearestIn(dir, prefix), dir, branch, name, base: from, ...withPin(gitDir), ...copyIncluded(top, add.tree) };
    // Another start took this name between the check and the add: try the next one.
    // A lost race whose half-made tree could not be taken back stops here, named, rather than being left behind unsaid.
    if (!add.ok && add.leftover) throw new Error(`could not make a worktree: ${add.why}`);
    if (add.taken || lexists(dir) || git("show-ref", "--verify", "--quiet", `refs/heads/${branch}`).status === 0) continue;
    throw new Error(`could not make a worktree: ${add.why}`);
  }
  throw new Error(`could not make a worktree: every name from ${base} to ${base}-50 is taken`);
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const windowsBusy = (e: unknown) => process.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes((e as NodeJS.ErrnoException).code ?? "");

/** A path as git writes it into a `.git` file or a `gitdir` file: forward slashes on Windows too. */
const gitPathText = (p: string) => (process.platform === "win32" ? p.replace(/\\/g, "/") : p);

/**
 * Makes the tree `<parent>/<name>` on the new branch (environment-repository 5.5 and 5.5e), every step held:
 * 1. `git worktree add --no-checkout` runs in the git directory held as its working directory with `GIT_DIR=.`: the
 *    branch, its reflog and the `worktrees/<id>` entry are written relative to the held folder (measured: a git
 *    directory swapped for a link during the run gets none of them, `docs/evidence/git-midrun-2026-12-13.md`); git's
 *    placeholder checkout goes under a random name inside the git directory and is removed again.
 * 2. The tree folder is made under a random name in `parent` held, and the two files that link tree and entry (the
 *    tree's `.git`, the entry's `gitdir`) are written by the confined write, as `git worktree repair` would write them.
 * 3. The checkout runs in the entry folder held with `GIT_DIR=.` as `read-tree --reset -u HEAD`, which writes the
 *    index and the files and no ref (`reset --hard`, which `worktree add` runs, also moves HEAD and ORIG_HEAD, and that
 *    update reached an entry behind a link swapped in during the run: measured, the 5.5e rows of the evidence file);
 *    the work tree is given by its path, under the random name, which a link swapped in for `parent` does not have.
 * 4. It moves in under its name with one rename by plain names in the held `parent`, the entry is told its place, and
 *    the `post-checkout` hook runs in the tree as `worktree add` runs it.
 * The entry is `locked` while it is made, so a `git worktree prune` meanwhile leaves it. A name taken meanwhile is
 * never replaced: everything made is taken back (`taken`). What stays trusted is git's lock files, which git names by
 * an absolute path even then (ADR-012 § Git's lock files).
 */
function addTreeHeld(parent: ConfinedDir, name: string, branch: string, start: string, git: ConfinedDir): { ok: true; tree: ConfinedDir } | { ok: false; taken: boolean; why: string; leftover?: string } {
  const tmp = `.mk-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  // --no-track: a tree's branch never pushes to the trunk it started from by itself.
  // git makes the branch, its reflog and the tree's entry by name in the git directory: a link there is refused (5.5d),
  // checked in the hold that starts git.
  const add = gitHeld(git, ["worktree", "add", "-q", "--no-checkout", "--no-track", "-b", branch, tmp, start], ".", 30_000, undefined, () => gitDirLink(git, [...GIT_WRITES, "worktrees"]));
  if (add.refused) return { ok: false, taken: false, why: add.refused };
  // What git made (the branch, its reflog, the entry) is in the moved folder, which is reached only by a path now.
  if (add.changed) return { ok: false, taken: false, why: `${changedWhileGitRan(git, "made the branch")}; what git made stays in the moved git directory` };
  if (add.status !== 0) {
    const failed = (add.stderr || add.stdout).trim();
    // git takes its own placeholder back when the add fails; one it left that could not be taken back whole is said,
    // with the aside name the rest is under (environment-repository 5.5i).
    try {
      removeConfined(git, tmp, { recursive: true });
    } catch (e) {
      const leftover = `${path.join(git.dir, tmp)} could not be taken back: ${(e as Error).message}`;
      return { ok: false, taken: false, why: `${failed}; ${leftover}`, leftover };
    }
    return { ok: false, taken: false, why: failed };
  }
  const commit = gitHeld(git, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], ".").stdout.trim();
  let worktrees: ConfinedDir | null = null;
  let id = "";
  let entry: EntryIdentity | undefined;
  let staged: ConfinedDir | null = null;
  let placedAs = "";
  // Every take-back is bound to what this add made (5.5d): a folder put at a name since is left, and so is anything a
  // remove could not take back; both are said (`leftover`), never dropped.
  const undo = (why: string, taken = false): { ok: false; taken: boolean; why: string; leftover?: string } => {
    const left: string[] = [];
    const drop = (c: ConfinedDir, n: string, expect?: EntryIdentity) => {
      try {
        if (!removeConfined(c, n, { recursive: true, ...(expect ? { expect } : {}) })) left.push(`${path.join(c.dir, n)} stayed (its folder changed while it was taken back)`);
      } catch (e) {
        // A remove stopped part-way says where the rest is (its aside name, environment-repository 5.5i).
        left.push(`${path.join(c.dir, n)} could not be taken back: ${(e as Error).message}`);
      }
    };
    const at = placedAs || (staged ? tmp : "");
    if (at) drop(parent, at, staged ?? undefined);
    // git's placeholder under the random name: gone already once the tree was staged.
    drop(git, tmp);
    if (worktrees && id) drop(worktrees, id, entry);
    if (commit) {
      let r: { status: number | null; stdout: string; stderr: string; refused?: string; changed?: boolean };
      try {
        r = gitHeld(git, ["update-ref", "-d", `refs/heads/${branch}`, commit], ".", 30_000, undefined, () => gitDirLink(git));
      } catch (e) {
        r = { status: 1, stdout: "", stderr: "", refused: `${git.dir} changed before git started (${(e as Error).message})` };
      }
      if (r.changed) left.push(changedWhileGitRan(git, `deleted ${branch}`));
      else if (r.status !== 0) left.push(`its branch ${branch} stayed (${(r.refused ?? (r.stderr || r.stdout || `git exited ${r.status}`)).trim()})`);
    }
    if (!left.length) return { ok: false, taken, why };
    const leftover = left.join("; ");
    return { ok: false, taken, why: `${why}; ${leftover}`, leftover };
  };
  let admin: ConfinedDir;
  try {
    const stub = plainFolderIn(git, tmp, `refused: ${path.join(git.dir, tmp)} is a symbolic link`, { mode: "existing" });
    const at = adminId(stub);
    if (!at) return undo("git made no entry for the new tree");
    id = at.id;
    worktrees = plainFolderIn(git, "worktrees", `refused: ${path.join(git.dir, "worktrees")} is a symbolic link`, { mode: "existing" });
    admin = plainFolderIn(worktrees, id, `refused: ${path.join(worktrees.dir, id)} is a symbolic link`, { mode: "existing" });
    entry = { dev: admin.dev, ino: admin.ino };
    writeConfined(admin, "locked", "initializing\n", { mode: 0o644 });
    staged = plainFolderIn(parent, tmp, `refused: ${path.join(parent.dir, tmp)} is a symbolic link`, { mode: "exclusive" });
    writeConfined(staged, ".git", `gitdir: ${gitPathText(admin.dir)}\n`, { mode: 0o644 });
    writeConfined(admin, "gitdir", `${gitPathText(path.join(staged.dir, ".git"))}\n`, { mode: 0o644 });
    removeConfined(git, tmp, { recursive: true });
  } catch (e) {
    return undo((e as Error).message);
  }
  // read-tree writes the entry's index by name, and reads through its commondir: a link there, or a commondir naming
  // another repository, is refused before git starts (5.5d).
  const heldAdmin = admin;
  const checkout = gitHeld(admin, ["read-tree", "--reset", "-u", "--no-recurse-submodules", "HEAD"], ".", 30_000, staged.dir, () => gitDirLink(heldAdmin, [], git));
  if (checkout.refused) return undo(checkout.refused);
  if (checkout.changed) return undo(changedWhileGitRan(admin, "checked the tree out"));
  if (checkout.status !== 0) return undo(`git could not check the new tree out: ${(checkout.stderr || checkout.stdout).trim()}`);
  const stagedTree = staged;
  let placed: boolean;
  try {
    placed = inConfined(parent, () => {
      if (lexistsHere(name)) return false;
      for (let attempt = 1; ; attempt++) {
        try {
          fs.renameSync(tmp, name);
          return true;
        } catch (e) {
          // Windows: an indexer or a virus scanner still has a file of the fresh checkout open.
          if (!windowsBusy(e) || attempt >= 15) throw e;
          pause(Math.min(20 * attempt, 100));
        }
      }
    });
  } catch (e) {
    return undo(`the new tree could not be moved to ${path.join(parent.dir, name)} (${(e as Error).message})`);
  }
  if (!placed) return undo(`${path.join(parent.dir, name)} exists already`, true);
  placedAs = name;
  let tree: ConfinedDir;
  try {
    tree = plainFolderIn(parent, name, `refused: ${path.join(parent.dir, name)} is a symbolic link`, { mode: "existing" });
    // The folder checked out under the random name, not another one put at the name since.
    if (tree.dev !== stagedTree.dev || tree.ino !== stagedTree.ino) {
      placedAs = "";
      return undo(`${path.join(parent.dir, name)} changed while the new tree was moved there`);
    }
    writeConfined(admin, "gitdir", `${gitPathText(path.join(tree.dir, ".git"))}\n`, { mode: 0o644 });
    removeConfined(admin, "locked");
  } catch (e) {
    return undo((e as Error).message);
  }
  const hook = postCheckout(tree, commit);
  if (hook) return undo(`the post-checkout hook failed: ${hook}`);
  // The hook is the repository's own code, run in the tree: a tree it moved or swapped for a link is not returned,
  // since the session would start through that path. The link itself is removed, never followed; what moved stays.
  if (!stillConfined(tree)) {
    placedAs = "";
    try {
      removeConfined(parent, name);
    } catch {
      /* the parent changed too: nothing is removed behind it */
    }
    return undo(`${tree.dir} changed while the post-checkout hook ran`);
  }
  return { ok: true, tree };
}

/**
 * The `post-checkout` hook of a new tree as `worktree add` runs it: in the tree, old HEAD the null id, the new commit,
 * a branch checkout (1). By `git hook run` (git 2.36 and later), else the hook file itself (`hookDirect`). Returns
 * git's or the hook's output when it failed, else null.
 */
function postCheckout(tree: ConfinedDir, commit: string): string | null {
  const args = ["0".repeat(commit.length || 40), commit, "1"];
  const r = gitHeld(tree, ["hook", "run", "--ignore-missing", "post-checkout", "--", ...args], ".git", 30_000, ".");
  if (r.status === 0) return null;
  if (!/is not a git command/.test(r.stderr)) return (r.stderr || r.stdout).trim() || `git exited ${r.status}`;
  return hookDirect(tree, "post-checkout", args);
}

/**
 * Runs the hook `name` of the repository the held tree `tree` belongs to from its file, for a git without `git hook`:
 * the file git would run (`--git-path hooks/<name>`, so `core.hooksPath` counts), started in the tree with no
 * `GIT_DIR`, as git starts it. A missing or (outside Windows) not executable file is no hook. Returns the output when
 * it failed, else null.
 */
export function hookDirect(tree: ConfinedDir, name: string, args: string[]): string | null {
  const where = gitHeld(tree, ["rev-parse", "--git-path", `hooks/${name}`], ".git", 30_000, ".");
  if (where.status !== 0) return (where.stderr || where.stdout).trim() || `git exited ${where.status}`;
  const file = path.resolve(tree.dir, where.stdout.trim());
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || (process.platform !== "win32" && (st.mode & 0o111) === 0)) return null;
  } catch {
    return null;
  }
  const env = heldGitEnv("");
  delete env.GIT_DIR;
  // Windows has no executable bit and starts no script itself: git for Windows runs hooks through its `sh`.
  const [cmd, argv] = process.platform === "win32" ? ["sh", [file, ...args]] : [file, args];
  const r = inConfined(tree, () => spawnSync(cmd, argv, { encoding: "utf8", timeout: 30_000, env }));
  if (r.status === 0) return null;
  return ((r.stderr ?? "") || (r.stdout ?? "")).trim() || (r.error ? r.error.message : `the hook exited ${r.status}`);
}

/** The repository's git directory `common` checked now: a link there, or a missing folder, is refused. */
function heldGitDir(common: string): ConfinedDir {
  if (!common) throw new Error("could not make a worktree: the repository has no git directory");
  return confinedAt(common, `refused: ${common} is a symbolic link; a tree is made only for a repository whose git directory is a real folder`);
}

function withPin(git: ConfinedDir): { gitDir: NonNullable<MadeWorktree["gitDir"]> } {
  return { gitDir: { dir: git.dir, dev: String(git.dev), ino: String(git.ino) } };
}

function lexistsHere(name: string): boolean {
  try {
    fs.lstatSync(name);
    return true;
  } catch {
    return false;
  }
}

/** The id of a tree's entry in `<git directory>/worktrees/`, read from the tree's own `.git` file; null when it has none. */
function adminId(tree: ConfinedDir): { id: string; admin: string } | null {
  let text: string;
  try {
    text = inConfined(tree, () => {
      const st = fs.lstatSync(".git");
      if (!st.isFile()) throw new Error("not a file");
      return fs.readFileSync(".git", "utf8");
    });
  } catch {
    return null;
  }
  const m = /^gitdir: (.+?)\s*$/m.exec(text);
  if (!m) return null;
  const admin = path.resolve(tree.dir, m[1]!);
  const id = path.basename(admin);
  if (path.basename(path.dirname(admin)) !== "worktrees" || !id || id === "." || id === "..") return null;
  return { id, admin };
}

/** The git directory `gitDir` (relative to `parent` or absolute) checked now; null when it is a link or missing. */
function gitDirAt(parent: ConfinedDir, gitDir: string): ConfinedDir | null {
  // No git directory of its own (commonDir refused the one git named): never the folder itself.
  if (!gitDir) return null;
  const dir = path.resolve(parent.dir, gitDir);
  try {
    return confinedAt(dir, `refused: ${dir} is a symbolic link`);
  } catch {
    return null;
  }
}

/** An entry's identity (device and inode) as `lstat` sees it at its own name now; null when it is missing or a link. */
function folderIdentity(p: string): EntryIdentity | null {
  try {
    const st = fs.lstatSync(p, { bigint: true });
    return st.isDirectory() ? { dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/**
 * What `dropTree` did: `kept` says why the tree stayed; `left` why its registration or branch stayed after the tree
 * went; `unclean` that the branch delete ran in a git directory swapped while git ran (5.5e), so the removal is not done.
 */
type Dropped = { kept: string } | { kept: null; left?: string; unclean?: string };

/**
 * Removes the tree `<parent>/<entry>` a start made, its entry in the git directory and its branch (compare-and-delete
 * at `commit`), every step confined: the tree by the vendored recursive remove in the held `parent`, the entry by the
 * same in the held `<git directory>/worktrees`, the branch by `update-ref -d` in the held git directory (GIT_DIR=.).
 * Nothing is removed behind a folder swapped for a link. Each remove is bound to the folder checked here, or by the
 * caller (`expect`): a plain folder or another registration put at either name since is left (environment-repository
 * 5.5d). An entry that stays after the tree went is said in `left` (git's `worktree prune` removes it later).
 */
function dropTree(parent: ConfinedDir, entry: string, git: ConfinedDir | null, branch: string, commit: string, expect?: { tree: ConfinedDir; id: string; entry?: EntryIdentity | null }): Dropped {
  let tree: ConfinedDir;
  try {
    tree = plainFolderIn(parent, entry, `refused: ${path.join(parent.dir, entry)} is a symbolic link`, { mode: "existing" });
  } catch (e) {
    return { kept: (e as Error).message };
  }
  const at = adminId(tree);
  // The folder and the registration checked by the caller, not another one put at the name since.
  if (expect && (tree.dev !== expect.tree.dev || tree.ino !== expect.tree.ino || at?.id !== expect.id)) return { kept: `${path.join(parent.dir, entry)} changed while it was checked` };
  let worktrees: ConfinedDir | null = null;
  try {
    if (git) worktrees = plainFolderIn(git, "worktrees", `refused: ${path.join(git.dir, "worktrees")} is a symbolic link`, { mode: "existing" });
  } catch {
    /* no entry to remove there, or not reachable without a link: said below when the entry is there */
  }
  let there = false;
  let registered: EntryIdentity | null = null;
  if (at) {
    let real: string | null = null;
    let unread = false;
    try {
      real = fs.realpathSync.native(at.admin);
    } catch (e) {
      // Gone already is no registration left; anything else (no access, a loop) may be one, and is said below.
      unread = (e as NodeJS.ErrnoException).code !== "ENOENT";
    }
    if (real !== null && worktrees && path.dirname(real) !== worktrees.dir) return { kept: `the tree's .git file points outside ${worktrees.dir}` };
    there = real !== null || unread;
    // A caller that checked the registration and found none means none: an entry seen only now is not removed.
    if (expect && "entry" in expect && !expect.entry) there = false;
    if (there && worktrees) registered = expect?.entry ?? folderIdentity(path.join(worktrees.dir, at.id));
  }
  try {
    if (!removeConfined(parent, entry, { recursive: true, expect: tree })) return { kept: `${path.join(parent.dir, entry)} changed while it was removed` };
  } catch (e) {
    return { kept: (e as Error).message };
  }
  let left: string | undefined;
  if (at && there) {
    const why = (reason: string) => `its registration ${path.join(git?.dir ?? "", "worktrees", at.id)} stayed (${reason}); git worktree prune removes it`;
    if (!worktrees) left = why("the git directory's worktrees folder is a link or could not be read");
    else if (!registered) left = why("it is not a folder");
    else {
      try {
        if (!removeConfined(worktrees, at.id, { recursive: true, expect: registered })) left = why("the git directory changed while it was removed");
      } catch (e) {
        left = why((e as Error).message);
      }
    }
  }
  if (git && commit) {
    // update-ref finds the branch by name below refs/ and logs/: a link there is never deleted behind (5.5d), checked in
    // the hold that starts git. A refusal or git's own failure leaves the branch, and says so.
    let r: { status: number | null; stdout: string; stderr: string; refused?: string; changed?: boolean };
    try {
      r = gitHeld(git, ["update-ref", "-d", `refs/heads/${branch}`, commit], ".", 30_000, undefined, () => gitDirLink(git));
    } catch (e) {
      r = { status: 1, stdout: "", stderr: "", refused: `${git.dir} changed before git started (${(e as Error).message})` };
    }
    if (r.changed) return { kept: null, ...(left === undefined ? {} : { left }), unclean: `the tree went, but ${changedWhileGitRan(git, `deleted ${branch}`)}` };
    if (r.status !== 0) left = [left, `its branch ${branch} stayed (${(r.refused ?? (r.stderr || r.stdout || `git exited ${r.status}`)).trim()})`].filter(Boolean).join("; ");
  }
  return left === undefined ? { kept: null } : { kept: null, left };
}

/**
 * A linked tree as `removeLinkedTree` checks it, taken once (environment-repository 5.5h): the held git directory, the
 * tree's parent and the tree itself, its entry in `<git directory>/worktrees/` (validated as git validates it, its
 * identity read around that check) and its HEAD, read in the held tree. `worktrees remove` takes it before it decides
 * on the HEAD (merged) and the ignored files and passes it to `removeLinkedTree`, so every check and the removal are of
 * one tree: another tree put at the path in between is refused, never removed on this one's checks.
 */
export interface BoundTree {
  readonly gitDir: ConfinedDir;
  readonly parent: ConfinedDir;
  readonly tree: ConfinedDir;
  readonly id: string;
  readonly admin: string;
  readonly registered: EntryIdentity;
  /** The tree's HEAD commit (lowercase hex), read in the held tree; null when git could not say. */
  readonly head: string | null;
  /** A read-only git call in the held tree (its .git file the repository, the tree itself the work tree); null when the hold failed. */
  readonly read: (...a: string[]) => { status: number | null; stdout: string; stderr: string } | null;
}

/** Takes the linked tree `dir` of the repository whose main checkout is `main` (`BoundTree`); a string says why it is refused. */
export function bindLinkedTree(dir: string, main: string): BoundTree | string {
  let gitDir: ConfinedDir | null;
  let parent: ConfinedDir;
  let tree: ConfinedDir;
  const entry = path.basename(dir);
  try {
    gitDir = gitDirAt(confinedAt(main, `refused: ${main} is a symbolic link`), commonDir(main));
    if (!gitDir) return "its git directory is a link or missing";
    parent = confinedAt(path.dirname(dir), `refused: ${path.dirname(dir)} is a symbolic link`);
    tree = plainFolderIn(parent, entry, `refused: ${dir} is a symbolic link`, { mode: "existing" });
  } catch (e) {
    return (e as Error).message;
  }
  const at = adminId(tree);
  if (!at) return "it is not a linked tree of this repository (no .git file)";
  // As git validates it: the entry is in this repository's worktrees/ and names this tree's .git file back. The
  // entry's identity is read around that check: the removal acts on this entry only (5.5d).
  const registered = folderIdentity(path.join(gitDir.dir, "worktrees", at.id));
  try {
    if (!registered) throw new Error("no entry");
    // Exactly `worktrees/<id>`, not another entry an alias at that name reaches.
    if (fs.realpathSync.native(at.admin) !== path.join(gitDir.dir, "worktrees", at.id)) return `the tree's .git file points outside ${path.join(gitDir.dir, "worktrees")}, or not to its own entry`;
    const back = fs.readFileSync(path.join(at.admin, "gitdir"), "utf8").trim();
    if (fs.realpathSync.native(path.resolve(at.admin, back)) !== path.join(tree.dir, ".git")) return "its registration in the git directory names another tree";
    const after = folderIdentity(path.join(gitDir.dir, "worktrees", at.id));
    if (!after || after.dev !== registered.dev || after.ino !== registered.ino) return "its registration in the git directory changed while it was checked";
  } catch {
    return "its registration in the git directory could not be read";
  }
  // In the held tree, its .git file naming the repository (GIT_DIR=.git) and the tree itself the work tree
  // (GIT_WORK_TREE=., as git sets it, so a core.worktree setting cannot point the reads elsewhere); reads only.
  const read = (...a: string[]) => {
    try {
      return gitHeld(tree, ["--no-optional-locks", ...a], ".git", 30_000, ".");
    } catch {
      return null;
    }
  };
  const h = read("rev-parse", "--verify", "--quiet", "HEAD^{commit}");
  const head = h && h.status === 0 && /^[0-9a-f]{40,64}$/i.test(h.stdout.trim()) ? h.stdout.trim().toLowerCase() : null;
  return { gitDir, parent, tree, id: at.id, admin: at.admin, registered, head, read };
}

/** Whether two takes of a linked tree are of the same tree, registration, git directory and HEAD. */
const sameBound = (a: BoundTree, b: BoundTree) =>
  a.tree.dev === b.tree.dev && a.tree.ino === b.tree.ino && a.parent.dev === b.parent.dev && a.parent.ino === b.parent.ino &&
  a.gitDir.dev === b.gitDir.dev && a.gitDir.ino === b.gitDir.ino && a.id === b.id &&
  a.registered.dev === b.registered.dev && a.registered.ino === b.registered.ino && a.head !== null && a.head === b.head;

/**
 * Removes the linked tree `dir` of the repository whose main checkout is `main` as `git worktree remove` without force
 * would (environment-repository 5.5c, `worktrees remove`): kept when locked, holding a submodule, or with modified or
 * untracked files; ignored files go with it. Git deletes by the registered path; here the tree and its entry in the git
 * directory go through the confined removes (`dropTree`) and the state is read in the held tree, so a folder or the git
 * directory swapped for a link meanwhile has nothing removed behind it. With `bound` (the tree as the caller checked
 * it, 5.5h) a tree, registration or HEAD other than that one is kept. The branch stays. Returns why it stayed, or null;
 * a registration that stayed after the tree went (5.5d) is passed to `onLeft`.
 */
export function removeLinkedTree(dir: string, main: string, onLeft?: (why: string) => void, bound?: BoundTree): string | null {
  const now = bindLinkedTree(dir, main);
  if (typeof now === "string") return now;
  if (bound && !sameBound(bound, now)) return `${dir} changed while it was checked; it stays`;
  const { gitDir, parent, tree, registered, read } = now;
  const at = { id: now.id, admin: now.admin };
  const entry = path.basename(dir);
  if (lexists(path.join(at.admin, "locked"))) return "it is locked (git worktree unlock)";
  // A tree that names another folder as its work tree (core.worktree) is kept: the ignored-file check before this one
  // read that folder, and git worktree remove would remove this one.
  const elsewhere = read("config", "--get", "core.worktree");
  if (!elsewhere || elsewhere.stdout.trim()) return "it sets core.worktree to another folder; remove it yourself";
  const staged = read("ls-files", "--stage");
  if (!staged || staged.status !== 0) return "its state could not be read";
  if (lexists(path.join(at.admin, "modules")) || /^160000 /m.test(staged.stdout)) return "working trees containing submodules cannot be moved or removed";
  const status = read("status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none");
  if (!status || status.status !== 0) return "its state could not be read";
  if (status.stdout.trim()) return `'${dir}' contains modified or untracked files; it stays`;
  if (!stillConfined(gitDir) || !stillConfined(parent)) return `${dir} changed while it was checked`;
  const dropped = dropTree(parent, entry, gitDir, "", "", { tree, id: at.id, entry: registered });
  if (dropped.kept !== null) return dropped.kept;
  if (dropped.left) onLeft?.(dropped.left);
  // As git: an empty worktrees/ left by the last linked tree goes too.
  try {
    removeEmptyConfined(gitDir, "worktrees");
  } catch {
    /* kept; git keeps working with it */
  }
  return null;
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
export function confineTaskFolders(root: string, dir: string, pin?: RootIdentity): ConfinedDir {
  const rel = path.relative(root, dir);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refused: ${dir} is not below ${root}`);
  return retryChanged(() => {
    let c = confinedRoot(root, pin);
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
function newTaskTree(cwd: string, o: TreeOptions, at: { root: string; memberPath: string; pin?: RootIdentity }): MadeWorktree {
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
  let folder = confineTaskFolders(at.root, path.dirname(dir), at.pin);
  excludeTaskFolders(at.root);
  if (!stillConfined(folder)) folder = confineTaskFolders(at.root, path.dirname(dir), at.pin);
  const common = commonDir(cwd);
  if (!common) throw new Error(`could not make a worktree: ${cwd} has no git directory`);
  const gitDir = heldGitDir(common);
  const add = addTreeHeld(folder, path.basename(dir), branch, from.commit || from.ref, gitDir);
  if (!add.ok) throw new Error(add.taken ? `${dir} exists already` : `could not make a worktree: ${add.why}`);
  return { cwd: nearestIn(dir, prefix), dir, branch, name, base: from, ...withPin(gitDir), ...copyIncluded(top, add.tree), taskFolder: { root: at.root, dir: path.join(at.root, TREES_DIR, name), ...(at.pin ? { pin: at.pin } : {}) } };
}

/**
 * Removes the folders a task tree's removal emptied, up to and with the task's folder; never `.worktrees` itself, never
 * a folder with anything in it (also after `worktrees remove` took a task-folder tree, environment-repository 5.3). Each folder is opened from the environment repository down and removed through the
 * confined remove, so a folder swapped for a link meanwhile has nothing removed behind it.
 */
export function pruneTaskFolder(w: { dir: string; taskFolder?: { root: string; pin?: RootIdentity } }): void {
  if (!w.taskFolder) return;
  const rel = path.relative(w.taskFolder.root, path.dirname(w.dir));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  const parts = rel.split(path.sep);
  // parts[0] is `.worktrees`, parts[1] the task's name: the chain stops at the task folder.
  if (parts.length < 2 || parts[0] !== TREES_DIR) return;
  const chain: ConfinedDir[] = [];
  try {
    let c = confinedRoot(w.taskFolder.root, w.taskFolder.pin);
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
 * and never through a folder of the new tree that is a link. Every folder is
 * made by `plainFolderIn` and every file by the vendored confined exclusive copy,
 * by plain names in the held folder (environment-repository 5.5): a folder of the
 * tree swapped for a link at any moment gets nothing behind it. The source is
 * opened without following a link at its name and checked to be the file seen.
 * Returns the names copied and the names skipped. The names go to the debug log;
 * a file's contents are never read into this process beyond the copy, never
 * printed and never stored (ADR-012 2, W10).
 */
export function copyIncluded(from: string, dir: string | ConfinedDir): { copied: string[]; skipped: string[] } {
  const list = path.join(from, ".worktreeinclude");
  if (!fs.existsSync(list)) return { copied: [], skipped: [] };
  let tree: ConfinedDir;
  try {
    tree = typeof dir === "string" ? confinedAt(dir, `refused: ${dir} is a symbolic link`) : dir;
  } catch {
    return { copied: [], skipped: [] };
  }
  const ignored = new Set(lsFiles(from, ["--others", "--ignored", "--exclude-standard"]));
  const listed = lsFiles(from, ["--others", "--ignored", `--exclude-from=${list}`]).filter((rel) => ignored.has(rel) && rel.split("/")[0] !== TREES_DIR);
  const skipped: string[] = [];
  const safe: string[] = [];
  for (const rel of listed) (parentsInside(tree.dir, rel) ? safe : skipped).push(rel);
  const ignoredThere = ignoredIn(tree.dir, safe);
  const copied: string[] = [];
  for (const rel of safe) {
    if (!ignoredThere.has(rel)) {
      skipped.push(rel);
      continue;
    }
    const src = path.join(from, rel);
    const parts = rel.split("/");
    try {
      const st = fs.lstatSync(src);
      // A regular file only: a link could point anywhere.
      if (!st.isFile()) continue;
      let at = tree;
      try {
        for (const part of parts.slice(0, -1)) at = plainFolderIn(at, part, `refused: ${path.join(at.dir, part)} is a symbolic link`);
      } catch {
        // A folder on the way is a link, or was swapped for one: nothing goes through it.
        skipped.push(rel);
        continue;
      }
      writeConfined(at, parts[parts.length - 1]!, { copyOf: src }, { exclusive: true, mode: st.mode & 0o777 });
      copied.push(rel);
    } catch {
      // One file that cannot be copied (or is there already) does not stop the start; it is simply not copied.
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
 * pristine: nothing changed or added in it, its branch still at the commit it
 * was made at, not locked, no submodule in it. Never forced. The tree, its entry
 * in the git directory and its branch (compare-and-delete at that commit) are
 * removed through the confined removes, not by `git worktree remove`, which
 * deletes by the registered path: a folder (or the git directory) swapped for a
 * link meanwhile has nothing removed behind it (environment-repository 5.5).
 * Otherwise the tree and its branch stay, and `why` says what is in it.
 */
export function removeWorktree(w: MadeWorktree): { removed: true; left?: string } | { removed: false; why: string } {
  const main = mainCheckout(w.dir);
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-C", cwd, ...a], { encoding: "utf8", timeout: 30_000 });
  if (!main) return { removed: false, why: "its main checkout was not found" };
  // The git directory first, against the pin the tree was made with: one swapped for a link since is refused whole.
  let gitDir: ConfinedDir | null;
  try {
    gitDir = w.gitDir ? pinnedGitDir(w.gitDir) : gitDirAt(confinedAt(main, `refused: ${main} is a symbolic link`), commonDir(main));
  } catch (e) {
    return { removed: false, why: (e as Error).message };
  }
  if (!gitDir) return { removed: false, why: "its git directory is a link or missing" };
  // --no-optional-locks: reading the state writes no refreshed index anywhere.
  const status = git(w.dir, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all");
  if (status.status !== 0) return { removed: false, why: "its state could not be read" };
  if (status.stdout.trim()) return { removed: false, why: "it has changes" };
  const tip = git(main, "rev-parse", "--verify", "--quiet", `refs/heads/${w.branch}`).stdout.trim();
  if (!w.base.commit || tip !== w.base.commit) return { removed: false, why: `${w.branch} has commits of its own` };
  let parent: ConfinedDir;
  try {
    parent = treeParent(w, main);
  } catch (e) {
    return { removed: false, why: (e as Error).message };
  }
  const entry = path.basename(w.dir);
  try {
    if (fs.realpathSync.native(path.dirname(w.dir)) !== parent.dir) return { removed: false, why: `${w.dir} is not where the start made it` };
  } catch {
    return { removed: false, why: `${w.dir} is not where the start made it` };
  }
  let tree: ConfinedDir;
  try {
    tree = plainFolderIn(parent, entry, `refused: ${w.dir} is a symbolic link`, { mode: "existing" });
  } catch (e) {
    return { removed: false, why: (e as Error).message };
  }
  const at = adminId(tree);
  if (!at) return { removed: false, why: "it is not a tree of this repository (no .git file)" };
  // As git: a locked tree, or one with a submodule checked out, is kept unless forced, and this never forces.
  if (lexists(path.join(at.admin, "locked"))) return { removed: false, why: "it is locked (git worktree unlock)" };
  if (lexists(path.join(at.admin, "modules"))) return { removed: false, why: "it has submodules" };
  // The registration as checked here: the removal acts on it only (5.5d); missing, the tree still goes.
  const registered = folderIdentity(path.join(gitDir.dir, "worktrees", at.id));
  if (!stillConfined(gitDir)) return { removed: false, why: `${gitDir.dir} changed while the tree was checked` };
  // Read again right before the removal: a change made while the checks above ran keeps the tree. What is written in
  // the moment between this read and the removal is lost, as with `git worktree remove`, which checks then deletes too.
  const again = git(w.dir, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all");
  if (again.status !== 0 || again.stdout.trim()) return { removed: false, why: again.status !== 0 ? "its state could not be read" : "it has changes" };
  const dropped = dropTree(parent, entry, gitDir, w.branch, w.base.commit, { tree, id: at.id, entry: registered });
  if (dropped.kept !== null) return { removed: false, why: dropped.kept };
  if (dropped.unclean) return { removed: false, why: dropped.left ? `${dropped.unclean}; ${dropped.left}` : dropped.unclean };
  pruneTaskFolder(w);
  return dropped.left ? { removed: true, left: dropped.left } : { removed: true };
}

/** The checked folder a made tree sits in: `<main>/.worktrees`, or its place in a task folder; throws on a link. */
function treeParent(w: MadeWorktree, main: string): ConfinedDir {
  if (!w.taskFolder) return plainFolderIn(confinedAt(main, `refused: ${main} is a symbolic link`), TREES_DIR, `refused: ${path.join(main, TREES_DIR)} is a symbolic link`, { mode: "existing" });
  const rel = path.relative(w.taskFolder.root, path.dirname(w.dir));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refused: ${w.dir} is not below ${w.taskFolder.root}`);
  let c = confinedRoot(w.taskFolder.root, w.taskFolder.pin);
  for (const part of rel.split(path.sep)) c = plainFolderIn(c, part, `refused: ${path.join(c.dir, part)} is a symbolic link`, { mode: "existing" });
  return c;
}
