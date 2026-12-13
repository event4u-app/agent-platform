// setup and setup --undo (environment-repository roadmap 2.1, 2.2): put every member of the
// environment repository at its path, and take back only what setup put there. A member that
// holds anything of the person's (a change, an ignored file, a stash, a local commit, another
// worktree) is named and kept, never removed; setup never merges, checks out or resets.
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { EnvError, refused, notFound, usage } from "./errors.js";
import { firstLine, runGit } from "./git.js";
import type { GuardInput } from "./guard.js";
import { type Env, exists, homePath, openHome, realOrPlanned, writeGuarded } from "./home.js";
import { MANIFEST_FILE, remoteProblem } from "./manifest.js";
import { type EnvironmentRepository, findEnvironmentRepository, type MemberView, projectView, within } from "./project.js";
import { pinOnFirstSetup, type RootPin } from "./root-pin.js";
import { asideConfined, asideFits, type ConfinedDir, linksBelow, removeHeldTree, stillConfined } from "./vendor/app-support/plain-dir.js";

const STORE = "setups";

export type SetupOutcome = "cloned" | "fetched" | "skipped" | "failed";

export interface SetupMember {
  readonly name: string;
  readonly path: string;
  readonly dir: string;
  readonly result: SetupOutcome;
  readonly reason: string | null;
}

export interface SetupResult {
  readonly repository: string;
  readonly file: string;
  /** The project's name. */
  readonly name: string;
  readonly members: readonly SetupMember[];
  /** The record file, when this run wrote it or one exists; null when there is none. */
  readonly record: string | null;
  /** No member failed. */
  readonly ok: boolean;
  /** Paths of members present inside the environment repository that its own Git does not ignore. */
  readonly unignored: readonly string[];
  /** The repository's pin (roadmap 5.5a), or null. */
  readonly pin: RootPin | null;
  /** This run made the pin (the repository's first registration). */
  readonly pinned: boolean;
}

export interface UndoResult {
  readonly repository: string;
  readonly name: string;
  readonly removed: readonly { name: string; dir: string }[];
  readonly kept: readonly { name: string; dir: string; reason: string }[];
  readonly record: string | null;
  readonly note: string | null;
}

/** The checkout setup cloned: the device and inode of its `.git` folder, which a rename keeps. */
interface Identity {
  readonly dev: string;
  readonly ino: string;
}

interface Entry {
  readonly member: string;
  readonly path: string;
  readonly dir: string;
  readonly remote: string;
  readonly branch: string | null;
  readonly at: string;
  /** Null in a record written before setup kept one. */
  readonly identity: Identity | null;
  /** The parent folders the clone created, relative to the repository, outermost first. */
  readonly created: readonly string[];
  /** Written before the clone starts; a pending entry left behind means a run did not finish. */
  readonly pending: boolean;
}

const LINKED = "its .git is a file (a linked worktree); setup leaves it";
const REPLACED = "not the checkout setup cloned: it was replaced since";

/** The record's name: the project's name and the repository's real path, so two checkouts of one project keep two records. */
export function setupName(repo: EnvironmentRepository): string {
  return `${repo.name}-${createHash("sha256").update(repo.dir).digest("hex").slice(0, 12)}`;
}

function openRepository(start: string, env: Env): EnvironmentRepository {
  const repo = findEnvironmentRepository(start, env);
  if (repo === null) throw notFound(`no environment repository above ${path.resolve(start)}: no ${MANIFEST_FILE} with a project section in it or any folder above`);
  return repo;
}

/** The setups store file of one record: `<home>/setups/<name>.json`; `name` is setupName's, never a path. */
function storeFile(root: string, name: string): string {
  if (!/^[a-z0-9][a-z0-9-]*-[0-9a-f]{12}$/.test(name)) throw refused(`${JSON.stringify(name)} is no setup record name`);
  return path.join(root, "setups", `${name}.json`);
}

function notLink(file: string): string {
  if (exists(file) && fs.lstatSync(file).isSymbolicLink()) throw refused(`${file} is a symlink; Agent Environment never follows one`);
  return file;
}

function readStore(env: Env, name: string): string | null {
  const root = openHome(env, false);
  if (root === null) return null;
  const file = notLink(storeFile(root, name));
  return exists(file) ? fs.readFileSync(file, "utf8") : null;
}

function writeStore(env: Env, name: string, text: string, guard: GuardInput): string {
  const root = openHome(env, true) as string;
  const file = notLink(storeFile(root, name));
  writeGuarded("environment.setups", file, text, guard);
  return file;
}

function deleteStore(env: Env, name: string): void {
  const root = openHome(env, false);
  if (root === null) return;
  const file = notLink(storeFile(root, name));
  if (exists(file)) fs.rmSync(file);
}

function recordPath(env: Env, name: string): string | null {
  const root = openHome(env, false);
  if (root === null) return null;
  const file = storeFile(root, name);
  return exists(file) ? file : null;
}

function readRecord(env: Env, name: string): Entry[] {
  const text = readStore(env, name);
  if (text === null) return [];
  const bad = (): never => {
    throw refused(`the setup record ${recordPath(env, name) ?? name} is not readable; check it or delete it (setup --undo then removes nothing)`);
  };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return bad();
  }
  const d = data as { schema?: unknown; cloned?: unknown };
  if (d === null || typeof d !== "object" || d.schema !== 1 || !Array.isArray(d.cloned)) return bad();
  return (d.cloned as unknown[]).map((e) => {
    const x = e as Record<string, unknown>;
    if (x === null || typeof x !== "object") return bad();
    const str = (k: string): string => (typeof x[k] === "string" ? (x[k] as string) : bad());
    const id = x.identity as Record<string, unknown> | undefined;
    let identity: Identity | null = null;
    if (id !== undefined) {
      if (id === null || typeof id !== "object" || typeof id.dev !== "string" || typeof id.ino !== "string") return bad();
      identity = { dev: id.dev, ino: id.ino };
    }
    const created = x.created === undefined ? [] : Array.isArray(x.created) && x.created.every((c) => typeof c === "string") ? (x.created as string[]) : bad();
    return { member: str("member"), path: str("path"), dir: str("dir"), remote: str("remote"), branch: typeof x.branch === "string" ? x.branch : null, at: str("at"), identity, created, pending: x.pending === true };
  });
}

function entryJson(e: Entry): Record<string, unknown> {
  return { member: e.member, path: e.path, dir: e.dir, remote: e.remote, branch: e.branch, at: e.at, ...(e.identity ? { identity: e.identity } : {}), created: e.created, ...(e.pending ? { pending: true } : {}) };
}

/**
 * Re-reads the record, applies `change` and writes the result (or deletes the file when no
 * entry is left); returns the record file or null. There is no home lock yet (the environment
 * roadmap's Phase 2 adds one): re-reading right before each write only narrows two concurrent runs.
 */
function updateRecord(env: Env, guard: GuardInput, repo: EnvironmentRepository, name: string, change: (current: Entry[]) => Entry[]): string | null {
  const current = readRecord(env, name);
  const next = change(current);
  const json = (list: readonly Entry[]): string => JSON.stringify(list.map(entryJson));
  if (json(next) === json(current)) return recordPath(env, name);
  if (next.length === 0) {
    deleteStore(env, name);
    return null;
  }
  const text = `${JSON.stringify({ schema: 1, repository: repo.dir, name, cloned: next.map(entryJson) }, null, 2)}\n`;
  return writeStore(env, name, text, guard);
}

/** The environment Git sees inside one member: no inherited repository, no walk up past the member's own folder. */
function memberEnv(env: Env, dir: string): Env {
  const out: Record<string, string | undefined> = { ...env };
  for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"]) delete out[k];
  out.GIT_CEILING_DIRECTORIES = path.dirname(dir);
  return out;
}

/** `git` inside a member, with fsmonitor off so a repository's own config starts no helper during a read. */
function inMember(env: Env, dir: string, args: readonly string[]) {
  return runGit(["-c", "core.fsmonitor=false", ...args], { cwd: dir, env: memberEnv(env, dir) });
}

/** The folder is a Git work tree of its own (not a stray `.git` that would let Git find a repository above). */
function ownRepository(env: Env, dir: string): boolean {
  const r = inMember(env, dir, ["rev-parse", "--show-toplevel"]);
  if (r.status !== 0) return false;
  try {
    return fs.realpathSync.native(path.resolve(r.stdout.trim())) === fs.realpathSync.native(dir);
  } catch {
    return false;
  }
}

/** The member's `.git` is a file: a linked worktree whose Git folder may lie anywhere. */
function gitIsFile(dir: string): boolean {
  try {
    return fs.lstatSync(path.join(dir, ".git")).isFile();
  } catch {
    return false;
  }
}

function originOf(env: Env, dir: string): string | null {
  const r = inMember(env, dir, ["config", "--get", "remote.origin.url"]);
  return r.status === 0 ? r.stdout.trim() : null;
}

const random = (): string => randomBytes(6).toString("hex");

const code = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err as Error).message;

/**
 * Creates `parent` one folder at a time and returns the folders this call created, outermost first.
 * Not `mkdirSync(recursive)`'s return value: on Windows it does not compare equal to the path passed in.
 */
function makeParents(parent: string): string[] {
  const missing: string[] = [];
  for (let d = parent; !exists(d); d = path.dirname(d)) {
    if (path.dirname(d) === d) break;
    missing.unshift(d);
  }
  const made: string[] = [];
  for (const d of missing) {
    try {
      fs.mkdirSync(d);
      made.push(d);
    } catch (err) {
      if (code(err) !== "EEXIST") {
        removeCreated(made);
        throw err;
      }
    }
  }
  return made;
}

/** Removes the folders this run created, innermost first, while they are empty. */
function removeCreated(made: readonly string[]): void {
  for (const d of [...made].reverse()) {
    try {
      fs.rmdirSync(d);
    } catch {
      // Not empty or already gone: the next one up is still tried, rmdir never removes a folder with something in it.
    }
  }
}

/** The created folders inside the repository, relative to it, outermost first. */
function createdList(repoDir: string, made: readonly string[]): string[] {
  return made.filter((d) => d !== repoDir && within(repoDir, d)).map((d) => path.relative(repoDir, d).split(path.sep).join("/"));
}

interface Outcome {
  readonly result: SetupOutcome;
  readonly reason: string | null;
  readonly identity?: Identity;
  readonly created?: readonly string[];
}

function cloneProblem(m: MemberView): Outcome | null {
  if (m.remote === null) return { result: "skipped", reason: "no remote" };
  const problem = remoteProblem(m.remote);
  return problem === null ? null : { result: "failed", reason: `remote refused: ${problem}` };
}

/**
 * Clones into a fresh folder beside the target that this run created, and moves it into place only
 * when nothing is at the target; a failure removes that folder and never the target.
 */
function clone(env: Env, repo: EnvironmentRepository, m: MemberView): Outcome {
  const problem = cloneProblem(m);
  if (problem !== null) return problem;
  const parent = path.dirname(m.dir);
  const made = makeParents(parent);
  const created = createdList(repo.dir, made);
  const real = realOrPlanned(m.dir);
  if (real === null || !within(repo.dir, real)) {
    removeCreated(made);
    return { result: "skipped", reason: "outside the environment repository; setup only places members below it" };
  }
  const tmp = path.join(parent, `.${path.basename(m.dir)}.agent-env-clone-${random()}`);
  try {
    fs.mkdirSync(tmp);
  } catch (err) {
    removeCreated(made);
    return { result: "failed", reason: `could not create a folder beside it (${code(err)})` };
  }
  const drop = (): void => {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    removeCreated(made);
  };
  const args = ["clone", "--quiet", "--no-recurse-submodules", ...(m.branch ? ["--branch", m.branch] : []), "--", m.remote as string, tmp];
  let r;
  try {
    r = runGit(args, { cwd: parent, env: memberEnv(env, parent) });
  } catch (e) {
    drop();
    throw e;
  }
  if (r.status !== 0) {
    drop();
    return { result: "failed", reason: firstLine(r.stderr) };
  }
  if (exists(m.dir)) {
    drop();
    return { result: "skipped", reason: "something appeared at its path while setup cloned; setup leaves it" };
  }
  let identity: Identity;
  try {
    const st = fs.statSync(path.join(tmp, ".git"), { bigint: true });
    identity = { dev: String(st.dev), ino: String(st.ino) };
    fs.renameSync(tmp, m.dir);
  } catch (err) {
    drop();
    return { result: "failed", reason: `could not move the clone into place (${code(err)})` };
  }
  return { result: "cloned", reason: null, identity, created };
}

/**
 * Fetches a clean present member from origin. The checks read by path and write nothing (--no-optional-locks); the
 * fetch runs in the member's .git held as git's working directory (GIT_DIR=.), reached from the pinned repository
 * `root` by plain names (environment-repository 5.5c), so the member or its .git swapped for a link gets nothing.
 */
function fetch(env: Env, m: MemberView, root: ConfinedDir | null): Outcome {
  try {
    return fetchChecked(env, m, root);
  } catch (e) {
    // The member's folder went away between two checks (runGit refuses a missing folder): this member only.
    if (e instanceof EnvError && /git was not started$/.test(e.message)) return { result: "skipped", reason: "its folder changed while setup checked it; setup leaves it" };
    throw e;
  }
}

function fetchChecked(env: Env, m: MemberView, root: ConfinedDir | null): Outcome {
  if (m.remote === null) return { result: "skipped", reason: "no remote" };
  if (gitIsFile(m.dir)) return { result: "skipped", reason: LINKED };
  if (!ownRepository(env, m.dir)) return { result: "skipped", reason: "its .git does not open as a repository of its own; setup never touches it" };
  const held = root ? confinedFolder(root, path.join(m.dir, ".git")) : null;
  // At the member's own place: a .git that is a link to another repository's .git below the root resolves to a plain
  // folder too, and is refused here.
  if (!held || !root || !atOwnPlace(root, m.path, held)) return { result: "skipped", reason: "its .git is reached through a link or is no longer below the environment repository; setup never fetches it" };
  // The origin and the clean check read the held .git and its own parent (`..` of the held folder), the repository the
  // fetch then writes in, never whatever the member's path reaches by then (5.5d review).
  const inHeld = (args: readonly string[]) => runGit(["-c", "core.fsmonitor=false", ...args], { held, env: { ...memberEnv(env, m.dir), GIT_DIR: ".", GIT_WORK_TREE: ".." } });
  let origin: string | null;
  let status: ReturnType<typeof runGit>;
  try {
    const o = inHeld(["config", "--get", "remote.origin.url"]);
    origin = o.status === 0 ? o.stdout.trim() : null;
    status = inHeld(["--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=normal"]);
  } catch (e) {
    if (e instanceof EnvError) throw e;
    return { result: "skipped", reason: "its .git changed before the fetch; setup never fetches it" };
  }
  if (origin !== m.remote) return { result: "skipped", reason: "its origin differs from the file's remote; setup leaves it" };
  if (status.status !== 0) return { result: "failed", reason: firstLine(status.stderr) };
  if (status.stdout.trim() !== "") return { result: "skipped", reason: "dirty: uncommitted changes; setup never touches a dirty member" };

  // origin by name: a bare `git fetch` contacts the remote the current branch tracks, which was never checked.
  let r;
  try {
    // As git uses it (after url.<base>.insteadOf): a relative folder would resolve from the held .git, not the member.
    const url = runGit(["-c", "core.fsmonitor=false", "ls-remote", "--get-url", "origin"], { held, env: { ...memberEnv(env, m.dir), GIT_DIR: "." } }).stdout.trim();
    if (!path.isAbsolute(url) && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) && !/^[^/]+:/.test(url)) return { result: "skipped", reason: "its origin is a relative folder; setup leaves it" };
    r = runGit(["-c", "core.fsmonitor=false", "fetch", "--no-recurse-submodules", "origin"], { held, env: { ...memberEnv(env, m.dir), GIT_DIR: "." }, guard: () => gitDirRefusal(held) });
    if (r.refused) return { result: "skipped", reason: r.refused };
  } catch (e) {
    if (e instanceof EnvError) throw e;
    return { result: "skipped", reason: "its .git changed before the fetch; setup never fetches it" };
  }
  // Swapped while git ran (5.5e): git's own writes stayed in the held .git, but git names its lock files by their full
  // path, so this fetch is never reported as done.
  if (!stillConfined(held)) return { result: "failed", reason: `${held.dir} changed while git fetched; git names its lock files by their full path, so a lock file of the same name behind the link may have been renamed onto its ref there or deleted (ADR-012 of Agent Nexus, Git's lock files)` };
  return r.status === 0 ? { result: "fetched", reason: null } : { result: "failed", reason: firstLine(r.stderr) };
}

/**
 * Why git must not fetch into the held `.git` (environment-repository 5.5d), checked in the hold that starts the fetch:
 * a link among its entries or below the folders git opens by name to write (objects, refs, logs, reftable), or a
 * `commondir` file, which would make git write in another repository's git directory; null when there is none.
 */
function gitDirRefusal(held: ConfinedDir): string | null {
  let links: string[];
  try {
    links = linksBelow(held, ["objects", "refs", "logs", "reftable"]);
  } catch {
    return "its .git changed before the fetch; setup never fetches it";
  }
  if (links.length) return `its .git holds a link (${links[0]}), and git would write behind it; setup never fetches it`;
  // Called in the hold: the plain name is the held .git's own entry (a link there counts too).
  let named = true;
  try {
    fs.lstatSync("commondir");
  } catch {
    named = false;
  }
  if (named) return "its .git names another git directory (commondir), which git would write in; setup never fetches it";
  return null;
}

/**
 * `held` is the `.git` at the member's own place: every folder from the pinned root down the member's path, and the
 * `.git` itself, is a plain folder by its name (no link), and that `.git` is the held folder (device and inode, so a
 * name spelled in another case on a case-insensitive file system still matches).
 */
function atOwnPlace(root: ConfinedDir, memberPath: string, held: ConfinedDir): boolean {
  try {
    let d = root.dir;
    for (const seg of [...memberPath.split("/"), ".git"]) {
      d = path.join(d, seg);
      const st = fs.lstatSync(d, { bigint: true });
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
      if (seg === ".git") return st.dev === held.dev && st.ino === held.ino;
    }
  } catch {
    return false;
  }
  return false;
}

/** Paths of present members inside the repository that the repository's own Git does not ignore. */
function unignoredMembers(env: Env, repo: EnvironmentRepository, members: readonly MemberView[]): string[] {
  if (!exists(path.join(repo.dir, ".git"))) return [];
  return members
    .filter((m) => m.state !== "outside" && exists(m.dir))
    .map((m) => m.path)
    .filter((p) => runGit(["-c", "core.fsmonitor=false", "check-ignore", "-q", "--", p], { cwd: repo.dir, env: memberEnv(env, repo.dir) }).status !== 0);
}

/** Clones missing members, fetches clean present ones, skips everything else and says why; records what it cloned. */
export function setup(input: { env: Env; start: string; with: readonly string[]; guard: GuardInput }): SetupResult {
  const repo = openRepository(input.start, input.env);
  const view = projectView(repo, input.start);
  const names = view.members.map((m) => m.name);
  const unknown = input.with.filter((w) => !names.includes(w));
  if (unknown.length) throw usage(`no member ${unknown.map((u) => JSON.stringify(u)).join(", ")} in ${repo.file}; members: ${names.join(", ")}`);
  // The repository's registration on this machine (roadmap 5.5a): its first setup pins its folder, so a later
  // read refuses a folder swapped in at its path; never re-pins (that is project pin, a person's act).
  const first = repo.pin === null ? pinOnFirstSetup(input.env, input.guard, input.start, repo.dir, repo.identity) : null;
  const pin = repo.pin ?? first?.pin ?? null;
  const pinned = first?.made === true;
  const name = setupName(repo);
  const decide = (m: MemberView): Outcome | "clone" | "fetch" => {
    if (m.state === "outside") return { result: "skipped", reason: "outside the environment repository; setup only places members below it" };
    if (m.optional && !input.with.includes(m.name)) return { result: "skipped", reason: `optional; setup --with ${m.name} clones it` };
    if (m.state === "missing") return cloneProblem(m) ?? "clone";
    if (m.state === "not-a-folder") return { result: "skipped", reason: "a file is there, not a folder; setup never touches it" };
    if (m.state === "not-a-repository") return { result: "skipped", reason: "a folder with no .git is there; setup never touches it" };
    return "fetch";
  };
  const plan = view.members.map((m) => ({ m, d: decide(m) }));
  // Taken once: every held fetch reaches its member's .git from here by plain names.
  const root = pinRoot(repo.dir);
  const planned = new Set(plan.filter((p) => p.d === "clone").map((p) => p.m.name));
  const entry = (m: MemberView, o: Partial<Outcome>, pending: boolean): Entry => ({
    member: m.name,
    path: m.path,
    dir: m.dir,
    remote: m.remote as string,
    branch: m.branch,
    at: new Date().toISOString(),
    identity: o.identity ?? null,
    created: o.created ?? [],
    pending,
  });
  // Recorded before the first clone, so a record that cannot be written stops the run before anything is cloned.
  if (planned.size > 0) updateRecord(input.env, input.guard, repo, name, (cur) => [...cur.filter((e) => !planned.has(e.member)), ...plan.filter((p) => p.d === "clone").map((p) => entry(p.m, {}, true))]);
  const cloned: Entry[] = [];
  const members: SetupMember[] = plan.map(({ m, d }) => {
    const out: Outcome = d === "fetch" ? fetch(input.env, m, root) : d === "clone" ? clone(input.env, repo, m) : d;
    if (out.result === "cloned") cloned.push(entry(m, out, false));
    return { name: m.name, path: m.path, dir: m.dir, result: out.result, reason: out.reason };
  });
  const record = updateRecord(input.env, input.guard, repo, name, (cur) => [...cur.filter((e) => !planned.has(e.member) && (e.pending || exists(e.dir))), ...cloned]);
  const unignored = unignoredMembers(input.env, repo, view.members);
  return { repository: repo.dir, file: repo.file, name: repo.name, members, record, ok: members.every((m) => m.result !== "failed"), unignored, pin, pinned };
}

/** What in a checkout is the person's, or null when it holds nothing but what setup cloned. */
function localWork(env: Env, dir: string): string | null {
  const ask = (args: string[]): string | null => {
    const r = inMember(env, dir, args);
    if (r.status !== 0) throw new Error(firstLine(r.stderr));
    return r.stdout.trim() === "" ? null : r.stdout;
  };
  try {
    // --ignore-submodules=none: submodule.<name>.ignore or diff.ignoreSubmodules never hides an edit inside a submodule.
    if (ask(["status", "--porcelain=v1", "--untracked-files=all", "--ignored", "--ignore-submodules=none"]) !== null) return "uncommitted, untracked or ignored files";
    if (/^(?:[a-z]|S) /m.test(ask(["ls-files", "-v"]) ?? "")) return "files hidden by assume-unchanged or skip-worktree";
    if (ask(["stash", "list"]) !== null) return "a stash";
    if (ask(["rev-list", "-n", "1", "--all", "--reflog", "--not", "--remotes"]) !== null) return "commits not on a remote, the reflog included";
    const trees = (ask(["worktree", "list", "--porcelain"]) ?? "").split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
    if (trees > 1) return "other worktrees use it";
  } catch (err) {
    return `git could not check it (${(err as Error).message})`;
  }
  // A submodule's stash, commits and reflog live in its own Git folder, which none of the checks above reads.
  let modules: string[] = [];
  try {
    modules = fs.readdirSync(path.join(dir, ".git", "modules"));
  } catch (err) {
    if (code(err) !== "ENOENT") return `could not check its submodules (${code(err)})`;
  }
  return modules.length > 0 ? "initialised submodules (their stash, commits and reflog are not checked)" : null;
}

/** Why the checkout at `dir` is not the one setup cloned and left untouched, or null. */
function checkoutReason(env: Env, e: Entry, dir: string): string | null {
  let gst: fs.BigIntStats;
  try {
    gst = fs.lstatSync(path.join(dir, ".git"), { bigint: true });
  } catch {
    return "no longer a repository";
  }
  if (gst.isFile()) return LINKED;
  if (!gst.isDirectory() || !ownRepository(env, dir)) return "no longer a repository";
  if (e.identity === null) return "recorded without an identity; check and delete it yourself";
  if (String(gst.dev) !== e.identity.dev || String(gst.ino) !== e.identity.ino) return REPLACED;
  if (originOf(env, dir) !== e.remote) return REPLACED;
  return localWork(env, dir);
}

/**
 * No folder from below `root` down to `p` is a symlink or junction: every segment is checked, not only
 * the last, and a spelling that differs only in case (a case-insensitive volume) counts as no link.
 */
function linkFree(root: string, p: string): boolean {
  let d = root;
  for (const seg of path.relative(root, p).split(path.sep).filter(Boolean)) {
    d = path.join(d, seg);
    try {
      if (fs.lstatSync(d).isSymbolicLink()) return false;
    } catch {
      return true;
    }
  }
  const real = realOrPlanned(p);
  return real !== null && within(root, real) && (real === p || real.toLowerCase() === p.toLowerCase());
}

/** Why a recorded member stays, or null when it may go. */
function keepReason(env: Env, repo: EnvironmentRepository, e: Entry): string | null {
  const expected = path.join(repo.dir, ...e.path.split("/"));
  if (!within(repo.dir, expected)) return "outside the environment repository";
  if (expected !== e.dir) return "recorded at another place (the environment repository moved since setup)";
  let st: fs.Stats;
  try {
    st = fs.lstatSync(expected);
  } catch {
    return "already gone";
  }
  if (e.pending) return "setup did not finish cloning it; check and delete it yourself";
  if (st.isSymbolicLink() || !linkFree(repo.dir, expected)) return "a symlink";
  if (!st.isDirectory()) return "no longer a repository";
  return checkoutReason(env, e, expected);
}

/** The checks again on the folder moved aside: still a real folder inside the repository, reached through no symlink, holding nothing of the person's. */
function recheck(env: Env, repo: EnvironmentRepository, e: Entry, aside: string): string | null {
  try {
    const st = fs.lstatSync(aside);
    if (st.isSymbolicLink() || !st.isDirectory()) return "a symlink";
    if (!within(fs.realpathSync.native(repo.dir), fs.realpathSync.native(aside))) return "outside the environment repository";
    for (let d = path.dirname(aside); d !== repo.dir && within(repo.dir, d); d = path.dirname(d)) if (fs.lstatSync(d).isSymbolicLink()) return "a symlink";
  } catch (err) {
    return `could not check it after moving it aside (${code(err)})`;
  }
  return checkoutReason(env, e, aside);
}

/**
 * The repository's real path and identity, taken once per undo: every checked folder is reached from
 * it, so the repository itself swapped for a link later stops undo instead of moving it out there.
 */
function pinRoot(repoDir: string): ConfinedDir | null {
  try {
    const dir = fs.realpathSync.native(repoDir);
    const st = fs.lstatSync(dir, { bigint: true });
    return st.isDirectory() ? { dir, message: `${dir} changed while undo worked in it`, dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/**
 * `dir` as a checked folder (packages/app-support plain-dir): its real path below the pinned repository,
 * every folder down to it a plain folder, never a link. Each confined call checks it again, so a folder
 * above swapped for a link afterwards stops the call instead of redirecting it. Null when `dir` is gone,
 * outside the repository, reached through a link, or the repository is no longer the pinned one.
 */
function confinedFolder(root: ConfinedDir, dir: string): ConfinedDir | null {
  try {
    if (!stillConfined(root)) return null;
    const real = fs.realpathSync.native(dir);
    if (!within(root.dir, real)) return null;
    let d = root.dir;
    for (const seg of path.relative(root.dir, real).split(path.sep).filter(Boolean)) {
      d = path.join(d, seg);
      const st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    }
    const st = fs.lstatSync(d, { bigint: true });
    const c: ConfinedDir = { dir: d, message: `${d} changed while undo worked in it`, dev: st.dev, ino: st.ino };
    return stillConfined(c) && stillConfined(root) ? c : null;
  } catch {
    return null;
  }
}

/** The checked folder holding `p`, and `p`'s name in it as the file system spells it; null as `confinedFolder`, or for the repository itself. */
function confinedAt(root: ConfinedDir, p: string): { c: ConfinedDir; name: string } | null {
  let real: string;
  try {
    real = fs.realpathSync.native(p);
  } catch {
    return null;
  }
  const c = confinedFolder(root, path.dirname(real));
  return c && path.join(c.dir, path.basename(real)) === real ? { c, name: path.basename(real) } : null;
}

/**
 * Puts an entry moved aside back under its name, only while its folder is still the checked one and the
 * name is free (a rename would replace an empty folder made there meanwhile). Throws why it could not.
 */
function moveBack(c: ConfinedDir, aside: string, name: string): void {
  const home = path.join(c.dir, name);
  if (!stillConfined(c)) throw Object.assign(new Error("its folder moved"), { code: "its folder moved" });
  if (exists(home)) throw Object.assign(new Error("its name is taken"), { code: "its name is taken" });
  fs.renameSync(aside, home);
}

/**
 * Removes the folders the clone created, innermost first, while they are empty and reached through no
 * symlink. Each goes aside first (a random name in its checked folder) and is removed under that name, so
 * a folder above it swapped for a link meanwhile has nothing removed out there.
 */
function removeCreatedFolders(repoDir: string, root: ConfinedDir, created: readonly string[]): void {
  for (const rel of [...created].reverse()) {
    const d = path.join(repoDir, ...rel.split("/"));
    if (d === repoDir || !within(repoDir, d)) continue;
    try {
      if (!linkFree(repoDir, d) || fs.readdirSync(d).length > 0) continue;
      const at = confinedAt(root, d);
      const aside = at && asideConfined(at.c, at.name);
      if (!at || !aside) continue;
      try {
        if (!fs.lstatSync(aside).isDirectory()) throw new Error("not a folder");
        fs.rmdirSync(aside);
      } catch {
        moveBack(at.c, aside, at.name);
      }
    } catch {
      // Not empty, already gone, or its folder changed: it stays (a stranded aside entry goes back on the next undo).
    }
  }
}

/**
 * Moves the member aside in its checked folder, checks it again there, and removes it; returns why it
 * stays, or null once it is gone. Only the move aside acts on the member's own name; every later step
 * acts on the random aside name, which a link's target swapped in above does not have.
 */
function removeMember(env: Env, repo: EnvironmentRepository, root: ConfinedDir, e: Entry): string | null {
  const back = stepOut(repo, e);
  if (typeof back === "string") return back;
  const at = confinedAt(root, e.dir);
  let aside: string | null = null;
  let moved: fs.BigIntStats | null = null;
  try {
    aside = at && asideConfined(at.c, at.name);
    // The entry just moved, by its random name: what the removal below may act on.
    if (aside) moved = fs.lstatSync(aside, { bigint: true });
  } catch (err) {
    back?.();
    return `could not be moved aside to remove it (${code(err)})`;
  }
  if (!at || !aside) {
    back?.();
    return "moved or replaced by a link while undo checked it";
  }
  const why = recheck(env, repo, e, aside);
  if (why !== null) {
    try {
      moveBack(at.c, aside, at.name);
    } catch (err) {
      return `${why}; it is at ${aside} and could not be moved back (${code(err)})`;
    }
    back?.();
    return why;
  }
  // Renamed to a removing name first: an undo stopped during the removal leaves an entry the next undo finishes.
  const removing = aside.replace(/\.aside$/, ".removing");
  try {
    fs.renameSync(aside, removing);
  } catch (err) {
    return `it is at ${aside} and could not be removed (${code(err)})`;
  }
  // Residual: a write through a handle opened before the move still lands in the folder removed here.
  // By the held walk (5.5d), one folder at a time and only the entry moved aside: a folder below swapped for a link has
  // nothing removed behind it.
  try {
    if (!removeHeldTree(at.c, path.basename(removing), moved ? { dev: moved.dev, ino: moved.ino } : undefined)) return `it is at ${removing}; its folder changed before it was removed`;
  } catch (err) {
    return `it is at ${removing} and could not be removed whole (${(err as Error).message})`;
  }
  return null;
}

/** An entry a stopped undo left: `.<name>.<pid>-<tag>.aside` (moved aside) or `.removing` (being removed). */
const STRANDED = /^\.(.+)\.(\d+)-[0-9a-f]{16}\.(aside|removing)$/;

/** No running undo can still be using an entry of `pid`: this process (undo is synchronous) or one that is gone. */
function goneProcess(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return code(err) === "ESRCH";
  }
}

/**
 * Finishes what a stopped undo left in the folders it works in: an entry moved aside goes back under its
 * name (only while the name is free) and is checked like any other, a removal is finished. Only entries
 * named after a recorded member or a folder its clone created are touched, never any other aside-shaped
 * name. Returns, per member, why what a stopped undo left of it could not be finished: that member stays
 * in the record.
 */
function recoverStopped(repoDir: string, root: ConfinedDir, entries: readonly Entry[]): Map<string, string> {
  const failed = new Map<string, string>();
  const folders = new Map<string, Map<string, string | null>>();
  const expect = (p: string, member: string | null): void => {
    const names = folders.get(path.dirname(p)) ?? new Map<string, string | null>();
    // A case-insensitive volume may spell the name another way than the record.
    const key = path.basename(p).toLowerCase();
    if (!names.has(key) || member !== null) names.set(key, member);
    folders.set(path.dirname(p), names);
  };
  for (const e of entries) {
    expect(e.dir, e.member);
    for (const rel of e.created) expect(path.join(repoDir, ...rel.split("/")), null);
  }
  for (const [folder, names] of folders) {
    const c = within(repoDir, folder) ? confinedFolder(root, folder) : null;
    if (!c) continue;
    let list: string[];
    try {
      list = fs.readdirSync(c.dir).sort();
    } catch {
      continue;
    }
    for (const entry of list) {
      const m = STRANDED.exec(entry);
      const name = m?.[1];
      if (!m || name === undefined || !names.has(name.toLowerCase()) || !goneProcess(Number(m[2]))) continue;
      if (!stillConfined(c)) break;
      const at = path.join(c.dir, entry);
      try {
        if (m[3] === "removing") {
          // Only the entry the stopped undo moved there (its tag records its inode), by the held walk (5.5d).
          if (!asideFits(entry, fs.lstatSync(at, { bigint: true }))) throw Object.assign(new Error("not the entry undo moved there"), { code: "not the entry undo moved there" });
          if (!removeHeldTree(c, entry)) throw Object.assign(new Error("its folder changed"), { code: "its folder changed" });
        } else moveBack(c, at, name);
      } catch (err) {
        const member = names.get(name.toLowerCase());
        if (member) failed.set(member, `a stopped undo left it at ${at}; it could not be ${m[3] === "removing" ? "removed" : "moved back"} (${code(err)})`);
      }
    }
  }
  return failed;
}

/**
 * Windows refuses to move or remove a folder that is this process's current folder: undo started inside
 * the member, or a parent folder setup created for it, steps out to the repository first. Returns how to
 * step back when the member stays, null when nothing changed, or why it stays when stepping out failed.
 */
function stepOut(repo: EnvironmentRepository, e: Entry): (() => void) | null | string {
  const before = process.cwd();
  const here = realOrPlanned(before);
  const outer = e.created.length > 0 ? path.join(repo.dir, ...(e.created[0] as string).split("/")) : e.dir;
  const dir = realOrPlanned(outer);
  if (here === null || dir === null || !within(dir, here)) return null;
  try {
    process.chdir(repo.dir);
  } catch (err) {
    return `could not leave it to remove it (${code(err)})`;
  }
  return () => {
    try {
      process.chdir(before);
    } catch {
      // The folder is still there, but if it cannot be re-entered the repository stays the current folder.
    }
  };
}

/** `$EVENT4U_ENVIRONMENT_HOME` made absolute once, so a later change of the current folder never moves the store. */
function pinHome(env: Env): Env {
  return env.EVENT4U_ENVIRONMENT_HOME ? { ...env, EVENT4U_ENVIRONMENT_HOME: homePath(env) } : env;
}

/** `c` and the start of `member` differ only in case and are one folder (a case-insensitive volume). */
function sameFolder(repoDir: string, c: string, member: string): boolean {
  const head = member.slice(0, c.length);
  if (member[c.length] !== "/" || head.toLowerCase() !== c.toLowerCase()) return false;
  try {
    const a = fs.statSync(path.join(repoDir, ...c.split("/")), { bigint: true });
    const b = fs.statSync(path.join(repoDir, ...head.split("/")), { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/**
 * A parent folder a removed member's clone created and that still stands (another member is in it) moves
 * to every member still recorded below it, so the undo that removes the last of them removes it too.
 */
function carryParents(repoDir: string, gone: readonly Entry[], left: readonly Entry[]): Entry[] {
  const standing = [...new Set(gone.flatMap((e) => e.created))].filter((c) => exists(path.join(repoDir, ...c.split("/"))));
  const depth = (c: string): number => c.split("/").length;
  return left.map((e) => {
    const add = standing.filter((c) => !e.created.includes(c) && (e.path.startsWith(`${c}/`) || sameFolder(repoDir, c, e.path)));
    return add.length ? { ...e, created: [...e.created, ...add].sort((a, b) => depth(a) - depth(b)) } : e;
  });
}

/** Removes the members setup cloned that hold nothing of the person's; names every other one and why it stays. */
export function undoSetup(input: { env: Env; start: string; guard: GuardInput }): UndoResult {
  const env = pinHome(input.env);
  const repo = openRepository(input.start, input.env);
  const view = projectView(repo, input.start);
  const name = setupName(repo);
  const entries = readRecord(env, name);
  const recorded = new Set(entries.map((e) => e.member));
  const root = pinRoot(repo.dir);
  if (root === null) throw refused(`${repo.dir} is not a folder; undo removes nothing`);
  const stranded = recoverStopped(repo.dir, root, entries);
  const removed: { name: string; dir: string }[] = [];
  const kept: { name: string; dir: string; reason: string }[] = [];
  const done = new Set<string>();
  for (const e of entries) {
    const reason = stranded.get(e.member) ?? keepReason(env, repo, e) ?? removeMember(env, repo, root, e);
    if (reason === null) {
      removed.push({ name: e.member, dir: e.dir });
      done.add(e.member);
      continue;
    }
    kept.push({ name: e.member, dir: e.dir, reason });
    if (reason === "already gone") done.add(e.member);
  }
  // After every member, so a parent two members shared goes once both are gone, whichever recorded it.
  for (const e of entries) if (done.has(e.member)) removeCreatedFolders(repo.dir, root, e.created);
  for (const m of view.members) if (!recorded.has(m.name)) kept.push({ name: m.name, dir: m.dir, reason: "not cloned by setup" });
  const gone = entries.filter((e) => done.has(e.member));
  const record = done.size > 0 ? updateRecord(env, input.guard, repo, name, (cur) => carryParents(repo.dir, gone, cur.filter((e) => !done.has(e.member)))) : recordPath(env, name);
  const note = entries.length === 0 ? "no setup record for this environment repository; nothing removed" : null;
  return { repository: repo.dir, name: repo.name, removed, kept, record, note };
}

const ascii = (s: string): string => s.replace(/[^\x20-\x7e\n]/g, "?");

export function setupText(r: SetupResult): string {
  const w1 = Math.max(4, ...r.members.map((m) => m.name.length));
  const w2 = Math.max(4, ...r.members.map((m) => m.path.length));
  const out = [`${r.name}  ${r.repository}`];
  for (const m of r.members) out.push(`  ${m.name.padEnd(w1)} ${m.path.padEnd(w2)} ${m.result}${m.reason ? `  (${m.reason})` : ""}`);
  if (r.unignored.length) out.push(`not ignored by ${path.basename(r.repository)}'s Git: add these to its .gitignore: ${r.unignored.join(", ")}`);
  out.push(r.record ? `record: ${r.record}` : "record: none (setup cloned nothing)");
  if (r.pinned && r.pin) out.push(`pinned: ${r.repository} (device ${r.pin.dev}, inode ${r.pin.ino}); after a move: agent-environment project pin`);
  return ascii(`${out.join("\n").replace(/ +$/gm, "")}\n`);
}

export function undoText(r: UndoResult): string {
  const all = [...r.removed.map((x) => ({ ...x, what: "removed" })), ...r.kept.map((x) => ({ name: x.name, dir: x.dir, what: `kept  (${x.reason})` }))];
  const w1 = Math.max(4, ...all.map((m) => m.name.length));
  const out = [`${r.name}  ${r.repository}`];
  if (r.note) out.push(r.note);
  for (const m of all) out.push(`  ${m.name.padEnd(w1)} ${m.dir} ${m.what}`);
  out.push(r.record ? `record: ${r.record} (the members kept)` : "record: none left");
  return ascii(`${out.join("\n")}\n`);
}
