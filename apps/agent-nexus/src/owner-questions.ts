/**
 * Owner questions in "Needs you" (road-to-a-memory-that-travels-with-its-owner 3.4, E4).
 *
 * agent-config keeps the decisions only the owner can take in
 * `agents/owner-questions.md`. This module lists the open ones of every
 * worktree of the repositories the owner opted into: repo members of
 * non-archived projects, and checkouts where agent-config is installed (an
 * `.agent-settings.yml` at the main checkout's root that git does not track —
 * a tracked one ships with any clone and proves nothing).
 *
 * Agents write that file and any clone can ship one, so its content is
 * untrusted: the read is confined to the worktree, capped in size and entries,
 * and every title is reduced to bounded plain text. Titles live in memory only:
 * nothing here writes a file or logs one.
 *
 * A worktree counts only while git still lists it as live (not `prunable`) and
 * its own git common dir is the repository's: a removed tree whose folder was
 * reused by another checkout, or replaced by a link to one, is not read.
 *
 * A project member counts only as the top of its own checkout: a member folder
 * that lost its `.git` would otherwise let git find the enclosing checkout,
 * which the owner never opted into. A worktree path holding a CR or LF is left
 * out, since the window cannot pass one back to open it.
 *
 * The residual window, stated rather than hidden: the `agents` folder is
 * resolved and confined before the file is looked at, the file's identity is
 * checked on the open descriptor, and after the read the real paths of both
 * `agents` and the file are resolved again and must be unchanged; question-open
 * runs the same read again just before the editor starts and hands it the
 * canonical real path. Someone who can rewrite the worktree between those
 * checks can still race them, and the editor opens the path itself a moment
 * later. Both need write access to the worktree, which already lets them
 * change the file's content at will; what the checks rule out is being led
 * outside the worktree, not what an author inside it writes.
 */

import { spawn, spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { canonical, pathKey } from "./git-facts.js";
import type { Project } from "./projects.js";
import { defaultTarget, menu, plan, realEnv, type Env, type OpenSettings, type TargetId } from "./open-in.js";

export const QUESTIONS_FILE = path.join("agents", "owner-questions.md");
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_ENTRIES = 200;
export const MAX_TITLE = 160;
export const MAX_REPOS = 64;
export const MAX_TREES = 32;
export const MAX_CANDIDATE_DIRS = 64;
export const QUESTION_GIT_TIMEOUT_MS = 5_000;
export const QUESTION_ID = /^OQ-[0-9]{1,6}$/;

export type UnreadReason = "unreadable" | "too-large" | "not-regular" | "symlink" | "unparsed";

export interface ParsedQuestion {
  id: string;
  title: string;
  /** 1-based line of the entry's heading. */
  line: number;
}

export type Parsed = { ok: true; questions: ParsedQuestion[] } | { ok: false; reason: "unparsed" };

// Bidi controls, zero-width characters and the BOM are dropped; other control characters become spaces.
const INVISIBLE = /[\u202A-\u202E\u2066-\u2069\u200B-\u200F\uFEFF]/g;
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;

/** A title as bounded plain text: no controls, collapsed whitespace, at most MAX_TITLE characters. Pure. */
export function sanitizeTitle(raw: string): string {
  const flat = raw.replace(INVISIBLE, "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > MAX_TITLE ? chars.slice(0, MAX_TITLE - 1).join("").trimEnd() + "…" : flat;
}

const ENTRY = /^###[ \t]+(\S+)[ \t]+[\u2014\u2013-][ \t]+(.*)$/;

/** The open questions of an owner-questions file: the `### OQ-N — title` entries between `## Open` and the next `## `. Pure. */
export function parseOwnerQuestions(text: string): Parsed {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((l) => l.trimEnd() === "## Open");
  if (start < 0) return { ok: false, reason: "unparsed" };
  const questions: ParsedQuestion[] = [];
  for (let i = start + 1; i < lines.length && questions.length < MAX_ENTRIES; i++) {
    const l = lines[i];
    if (l.startsWith("## ")) break;
    const m = ENTRY.exec(l.trimEnd());
    if (!m || !QUESTION_ID.test(m[1])) continue;
    questions.push({ id: m[1], title: sanitizeTitle(m[2]), line: i + 1 });
  }
  return { ok: true, questions };
}

export type FileRead = { state: "none" } | { state: "ok"; text: string; file: string } | { state: "bad"; reason: Exclude<UnreadReason, "unparsed"> };

const inside = (root: string, p: string): boolean => {
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return p === root || p.startsWith(prefix);
};

const code = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/**
 * Read `agents/owner-questions.md` of one worktree, confined to it: a missing
 * file is "none"; a link as the file, or a file or `agents` folder resolving
 * outside the worktree, is "symlink"; anything but a regular file is
 * "not-regular"; over MAX_FILE_BYTES is "too-large". The file is opened without
 * following a link and its identity (device and file id, which Windows reports
 * too) checked on the open descriptor; after the read its real path is resolved
 * again and must be the same one, still inside the worktree. Any mismatch is
 * "symlink".
 */
export interface ReadProbe {
  /** Test seam: runs after the path checks, before the open. */
  beforeOpen?: () => void;
  /** Test seam: runs after the read, before the real path is resolved again. */
  afterRead?: () => void;
}

const sameFile = (a: fs.BigIntStats, b: fs.BigIntStats) => a.dev === b.dev && a.ino === b.ino;

export function readQuestionsFile(tree: string, probe: ReadProbe = {}): FileRead {
  let root: string;
  try {
    root = fs.realpathSync.native(tree);
  } catch {
    return { state: "none" };
  }
  const agents = path.join(root, "agents");
  try {
    fs.lstatSync(agents);
  } catch (err) {
    return code(err) === "ENOENT" || code(err) === "ENOTDIR" ? { state: "none" } : { state: "bad", reason: "unreadable" };
  }
  // The folder is resolved and confined before anything inside it is looked at.
  let agentsReal: string;
  try {
    agentsReal = fs.realpathSync.native(agents);
  } catch (err) {
    return code(err) === "ENOENT" || code(err) === "ENOTDIR" ? { state: "none" } : { state: "bad", reason: "unreadable" };
  }
  if (!inside(root, agentsReal)) return { state: "bad", reason: "symlink" };
  const file = path.join(agentsReal, "owner-questions.md");
  let st: fs.BigIntStats;
  try {
    st = fs.lstatSync(file, { bigint: true });
  } catch (err) {
    return code(err) === "ENOENT" || code(err) === "ENOTDIR" ? { state: "none" } : { state: "bad", reason: "unreadable" };
  }
  if (st.isSymbolicLink()) return { state: "bad", reason: "symlink" };
  if (!st.isFile()) return { state: "bad", reason: "not-regular" };
  if (st.size > BigInt(MAX_FILE_BYTES)) return { state: "bad", reason: "too-large" };
  let real: string;
  try {
    real = fs.realpathSync.native(file);
    if (fs.realpathSync.native(agents) !== agentsReal || !inside(root, real)) return { state: "bad", reason: "symlink" };
  } catch {
    return { state: "bad", reason: "unreadable" };
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  probe.beforeOpen?.();
  let fd: number;
  try {
    fd = fs.openSync(real, flags);
  } catch (err) {
    return { state: "bad", reason: code(err) === "ELOOP" ? "symlink" : "unreadable" };
  }
  try {
    const f = fs.fstatSync(fd, { bigint: true });
    if (!f.isFile()) return { state: "bad", reason: "not-regular" };
    if (f.size > BigInt(MAX_FILE_BYTES)) return { state: "bad", reason: "too-large" };
    if (!sameFile(f, st)) return { state: "bad", reason: "symlink" };
    const buf = Buffer.alloc(MAX_FILE_BYTES + 1);
    let n = 0;
    for (;;) {
      const got = fs.readSync(fd, buf, n, buf.length - n, null);
      if (got === 0) break;
      n += got;
      if (n > MAX_FILE_BYTES) return { state: "bad", reason: "too-large" };
    }
    probe.afterRead?.();
    let again: string;
    let agentsAgain: string;
    try {
      agentsAgain = fs.realpathSync.native(agents);
      again = fs.realpathSync.native(path.join(agents, "owner-questions.md"));
    } catch {
      return { state: "bad", reason: "symlink" };
    }
    if (agentsAgain !== agentsReal || again !== real || !inside(root, again)) return { state: "bad", reason: "symlink" };
    return { state: "ok", text: buf.subarray(0, n).toString("utf8"), file: real };
  } catch {
    return { state: "bad", reason: "unreadable" };
  } finally {
    fs.closeSync(fd);
  }
}

// ---------- the source set ----------

/** A git call's outcome. A spawn error or a timeout is `status: null, error: true`, never an exit code. */
export type GitRun = (cwd: string, args: string[]) => { status: number | null; stdout: string; error?: boolean };

export type SpawnText = (cmd: string, args: string[], opts: SpawnSyncOptionsWithStringEncoding) => SpawnSyncReturns<string>;

/** The git runner, over `run` (spawnSync unless a test says otherwise), every call bounded by `timeoutMs`. */
export function gitRunner(run: SpawnText = spawnSync, timeoutMs = QUESTION_GIT_TIMEOUT_MS): GitRun {
  return (cwd, args) => {
    const r = run("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: timeoutMs,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    });
    const stdout = typeof r.stdout === "string" ? r.stdout : "";
    if (r.error || r.signal || r.status === null) return { status: null, stdout, error: true };
    return { status: r.status, stdout };
  };
}

export const realGit: GitRun = gitRunner();

export interface SourceRepo {
  /** The main checkout, canonical. */
  main: string;
  name: string;
}

export interface SourceDeps {
  projects?: () => Project[];
  /** Folders to look for an agent-config install in (the main checkout of each is checked). */
  candidateDirs?: () => string[];
  /** The folder the CLI runs in, looked at first (the CLI passes process.cwd(); absent, none). */
  cwd?: () => string;
  git?: GitRun;
}

const keyOf = (p: string) => pathKey(canonical(p));

/** Whether agent-config is installed in this main checkout: an `.agent-settings.yml` git does not track. */
export function acInstalled(main: string, git: GitRun): boolean {
  try {
    if (!fs.lstatSync(path.join(main, ".agent-settings.yml")).isFile()) return false;
  } catch {
    return false;
  }
  const r = git(main, ["ls-files", "--error-unmatch", "--", ".agent-settings.yml"]);
  // 0: tracked (ships with a clone, proves nothing); a clean exit 1: untracked.
  // A spawn error or timeout, or any other status, proves nothing either.
  return r.status === 1 && !r.error;
}

export interface TreeRecord {
  path: string;
  branch: string | null;
  prunable: boolean;
}

/**
 * `git worktree list --porcelain` records. With `z` (the `-z` form, git 2.36+)
 * attributes end in NUL and a path is taken as it is, tabs and newlines
 * included. Without it (older git) lines end in a newline, and a path git
 * quoted (it holds a character it would escape) cannot be trusted as a path and
 * is left out. Pure.
 */
export function parseTreeList(out: string, z: boolean): TreeRecord[] {
  const tokens = z ? out.split("\0") : out.replace(/\r\n/g, "\n").split("\n");
  const records: string[][] = [];
  let cur: string[] = [];
  for (const t of tokens) {
    if (t === "") {
      if (cur.length) records.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) records.push(cur);
  const rows: TreeRecord[] = [];
  for (const lines of records) {
    const wt = lines.find((l) => l.startsWith("worktree "));
    if (!wt) continue;
    const p = wt.slice("worktree ".length);
    if (!p || (!z && p.startsWith('"'))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length) ?? null;
    rows.push({ path: p, branch: branch ? branch.replace(/^refs\/heads\//, "") : null, prunable: lines.some((l) => l === "prunable" || l.startsWith("prunable ")) });
  }
  return rows;
}

/** The worktree records of the repository `dir` belongs to: the `-z` form, else the line form of older git; null when git fails. */
function treeRecords(dir: string, git: GitRun): TreeRecord[] | null {
  const z = git(dir, ["worktree", "list", "--porcelain", "-z"]);
  if (z.status === 0 && !z.error) return parseTreeList(z.stdout, true);
  if (z.error) return null;
  const plain = git(dir, ["worktree", "list", "--porcelain"]);
  return plain.status === 0 && !plain.error ? parseTreeList(plain.stdout, false) : null;
}

/** The canonical git common dir of the checkout at `dir`, compared by pathKey; null when git cannot say. */
function commonDirKey(dir: string, git: GitRun): string | null {
  const r = git(dir, ["rev-parse", "--git-common-dir"]);
  const out = r.stdout.replace(/\r?\n$/, "");
  if (r.status !== 0 || r.error || !out) return null;
  return keyOf(path.resolve(dir, out));
}

/** The canonical top of the checkout git finds from `dir`, compared by pathKey; null when git cannot say. */
function toplevelKey(dir: string, git: GitRun): string | null {
  const r = git(dir, ["rev-parse", "--show-toplevel"]);
  const out = r.stdout.replace(/\r?\n$/, "");
  if (r.status !== 0 || r.error || !out) return null;
  return keyOf(path.resolve(dir, out));
}

/** A path the window can hand back: no CR or LF (its allowlist PATH class refuses both). */
const passable = (p: string) => !/[\r\n]/.test(p);

/** The main checkout a folder belongs to (the first entry of its worktree list), or null. */
function mainOf(dir: string, git: GitRun): string | null {
  if (!dir || !fs.existsSync(dir)) return null;
  const first = treeRecords(dir, git)?.[0];
  return first?.path ? canonical(first.path) : null;
}

/**
 * The repositories to read, at most MAX_REPOS: repo members of non-archived
 * projects first (named after the project, or after the folder in a project of
 * several repositories), then the main checkouts of the candidate folders where
 * agent-config is installed. One entry per main checkout (pathKey of canonical).
 */
export function sourceRepos(deps: SourceDeps = {}): SourceRepo[] {
  const git = deps.git ?? realGit;
  const out: SourceRepo[] = [];
  const seen = new Set<string>();
  const add = (main: string, name: string) => {
    const k = keyOf(main);
    if (seen.has(k) || out.length >= MAX_REPOS) return;
    seen.add(k);
    out.push({ main: canonical(main), name });
  };
  let projects: Project[] = [];
  try {
    projects = (deps.projects ?? (() => []))();
  } catch {
    projects = [];
  }
  for (const p of projects) {
    if (p.archived) continue;
    const repos = p.members.filter((m) => m.kind === "repo");
    for (const m of repos) add(m.path, repos.length === 1 ? p.name : path.basename(m.path));
  }
  let dirs: string[] = [];
  try {
    if (deps.cwd) dirs.push(deps.cwd());
  } catch {
    // No working folder (it was removed): the other candidates still count.
  }
  try {
    dirs.push(...(deps.candidateDirs ?? (() => []))());
  } catch {
    // The candidates could not be gathered: the working folder alone.
  }
  const tried = new Set<string>();
  for (const d of dirs) {
    if (out.length >= MAX_REPOS || tried.size >= MAX_CANDIDATE_DIRS) break;
    const k = keyOf(d);
    if (tried.has(k)) continue;
    tried.add(k);
    try {
      const main = mainOf(d, git);
      if (main && !seen.has(keyOf(main)) && acInstalled(main, git)) add(main, path.basename(main));
    } catch {
      // One folder that cannot be looked at leaves the others.
    }
  }
  return out;
}

// ---------- listing ----------

export interface TreeRef {
  path: string;
  branch: string | null;
}

/** A tree an entry appears in; `nth` (1-based, only when > 1) when its id heads more than one entry in that file. */
export type QuestionTree = TreeRef & { nth?: number };

export interface QuestionEntry {
  id: string;
  title: string;
  trees: QuestionTree[];
}

export interface RepoQuestions {
  repo: string;
  name: string;
  questions: QuestionEntry[];
  unreadable: (TreeRef & { reason: UnreadReason })[];
  error?: "git-failed" | "missing";
}

export interface QuestionsReport {
  schema: 1;
  count: number;
  repos: RepoQuestions[];
}

/**
 * The live worktrees of one repository, or why they could not be listed.
 * `main` must be the top of its own checkout (a folder inside another checkout
 * is "git-failed", never that checkout). At most MAX_TREES records are
 * examined, accepted or not. An entry git marks prunable is left out, so is a
 * path holding CR or LF, and so is one whose own git common dir is not the
 * repository's (its folder was reused by another checkout, or replaced by a
 * link to one).
 */
export function repoTrees(main: string, git: GitRun): { trees: TreeRef[] } | { error: "git-failed" | "missing" } {
  if (!fs.existsSync(main)) return { error: "missing" };
  const mainKey = keyOf(main);
  if (toplevelKey(main, git) !== mainKey) return { error: "git-failed" };
  const rows = treeRecords(main, git);
  if (!rows || rows.length === 0) return { error: "git-failed" };
  const own = commonDirKey(main, git);
  if (!own) return { error: "git-failed" };
  const trees: TreeRef[] = [];
  for (const t of rows.slice(0, MAX_TREES)) {
    if (t.prunable || !passable(t.path) || !fs.existsSync(t.path)) continue;
    // The checkout `main` itself was just asked; any other record is asked on its own.
    if (keyOf(t.path) !== mainKey && commonDirKey(t.path, git) !== own) continue;
    trees.push({ path: canonical(t.path), branch: t.branch });
  }
  return trees.length ? { trees } : { error: "git-failed" };
}

function repoQuestions(repo: SourceRepo, git: GitRun): RepoQuestions {
  const out: RepoQuestions = { repo: repo.main, name: repo.name, questions: [], unreadable: [] };
  const listed = repoTrees(repo.main, git);
  if ("error" in listed) return { ...out, error: listed.error };
  const byPair = new Map<string, QuestionEntry>();
  for (const t of listed.trees) {
    const read = readQuestionsFile(t.path);
    if (read.state === "none") continue;
    if (read.state === "bad") {
      out.unreadable.push({ ...t, reason: read.reason });
      continue;
    }
    const parsed = parseOwnerQuestions(read.text);
    if (!parsed.ok) {
      out.unreadable.push({ ...t, reason: parsed.reason });
      continue;
    }
    const seenOfId = new Map<string, number>();
    for (const q of parsed.questions) {
      const nth = (seenOfId.get(q.id) ?? 0) + 1;
      seenOfId.set(q.id, nth);
      const ref: QuestionTree = nth > 1 ? { ...t, nth } : { ...t };
      const k = `${q.id}\u0000${q.title}`;
      const e = byPair.get(k);
      if (e) {
        if (!e.trees.some((x) => x.path === t.path)) e.trees.push(ref);
      } else {
        const entry = { id: q.id, title: q.title, trees: [ref] };
        byPair.set(k, entry);
        out.questions.push(entry);
      }
    }
  }
  return out;
}

/** Every open owner question of the source set; a repository that fails says so and leaves the rest. */
export function listOwnerQuestions(deps: SourceDeps = {}): QuestionsReport {
  const git = deps.git ?? realGit;
  const repos: RepoQuestions[] = [];
  for (const r of sourceRepos(deps)) {
    let rq: RepoQuestions;
    try {
      rq = repoQuestions(r, git);
    } catch {
      rq = { repo: r.main, name: r.name, questions: [], unreadable: [], error: "git-failed" };
    }
    if (rq.questions.length || rq.unreadable.length || rq.error) repos.push(rq);
  }
  return { schema: 1, count: repos.reduce((n, r) => n + r.questions.length, 0), repos };
}

// ---------- opening one ----------

/** The worktree of the source set `wanted` names (compared by pathKey of canonical), with its repository. */
export function findTree(
  wanted: string,
  repos: readonly SourceRepo[],
  listTrees: (main: string) => ReturnType<typeof repoTrees>,
  platform: NodeJS.Platform = process.platform,
  canon: (p: string) => string = canonical,
): { repo: SourceRepo; tree: TreeRef } | null {
  const k = pathKey(canon(wanted), platform);
  for (const repo of repos) {
    let listed: ReturnType<typeof repoTrees>;
    try {
      listed = listTrees(repo.main);
    } catch {
      continue;
    }
    if ("error" in listed) continue;
    const tree = listed.trees.find((t) => pathKey(canon(t.path), platform) === k);
    if (tree) return { repo, tree };
  }
  return null;
}

/** The file and 1-based line of the `nth` heading of an open question, re-read now; null when it is gone or cannot be read. */
export function questionLine(tree: string, id: string, nth = 1): { file: string; line: number } | null {
  const read = readQuestionsFile(tree);
  if (read.state !== "ok") return null;
  const parsed = parseOwnerQuestions(read.text);
  if (!parsed.ok) return null;
  const q = parsed.questions.filter((x) => x.id === id)[nth - 1];
  return q ? { file: read.file, line: q.line } : null;
}

export const EDITOR_TARGETS = ["vscode", "cursor", "phpstorm", "idea"] as const;
export type EditorTarget = (typeof EDITOR_TARGETS)[number];

export type OpenResult =
  | { ok: true; target: TargetId; line: number; program?: string; args?: string[] }
  | { ok: false; error: "bad-args" | "unknown-tree" | "gone" | "not-installed" | "launch-failed" };

export type LaunchOutcome = "ok" | "failed";

export interface OpenDeps extends SourceDeps {
  env?: Env;
  settings?: OpenSettings;
  /** Starts the editor; the default spawns it detached with an argv, never a shell, and says whether it started. */
  launch?: (program: string, args: string[]) => Promise<LaunchOutcome>;
  /** On Windows: whether the program starts without a shell (default: PATH and libuv's .com/.exe rule). */
  winRunnable?: (program: string) => boolean;
}

export const LAUNCH_WAIT_MS = 2_000;
/** How long macOS `open` is waited for: it reports a Launch Services failure only by its exit status. */
export const OPEN_EXIT_WAIT_MS = 5_000;

export type SpawnDetached = (program: string, args: string[], opts: { detached: true; stdio: "ignore"; shell: false }) => ReturnType<typeof spawn>;

/**
 * Spawn detached with an argv (never a shell); "ok" on its 'spawn' event,
 * "failed" on 'error' or when neither comes within LAUNCH_WAIT_MS. macOS
 * `open` starts fine and then fails when Launch Services cannot open the app,
 * so for it the exit is waited for (at most OPEN_EXIT_WAIT_MS): a non-zero exit
 * or a signal is "failed"; still running at the bound counts as started.
 */
export const makeLaunch = (spawnFn: SpawnDetached = spawn) => (program: string, args: string[]): Promise<LaunchOutcome> =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawnFn(program, args, { detached: true, stdio: "ignore", shell: false });
    } catch {
      resolve("failed");
      return;
    }
    const viaOpen = program === "open";
    let timer = setTimeout(() => resolve("failed"), LAUNCH_WAIT_MS);
    child.once("spawn", () => {
      clearTimeout(timer);
      if (!viaOpen) {
        child.unref();
        resolve("ok");
        return;
      }
      timer = setTimeout(() => {
        child.unref();
        resolve("ok");
      }, OPEN_EXIT_WAIT_MS);
      child.once("exit", (status: number | null) => {
        clearTimeout(timer);
        resolve(status === 0 ? "ok" : "failed");
      });
    });
    child.once("error", () => {
      clearTimeout(timer);
      resolve("failed");
    });
  });

export const realLaunch = makeLaunch();

/** A Windows batch launcher (code.cmd, …) runs only through cmd.exe, which is never used here. */
const NEEDS_SHELL = /\.(cmd|bat)$/i;

/**
 * Whether Windows starts `program` without a shell. libuv (Node's spawn) tries a
 * bare name only as `<name>.com` and `<name>.exe` along PATH, never `.cmd`/`.bat`
 * and never the bare file, so `code` with only `code.cmd` on PATH cannot start.
 */
export function winRunnable(program: string, pathVar: string, exists: (p: string) => boolean = fs.existsSync): boolean {
  if (NEEDS_SHELL.test(program)) return false;
  if (path.win32.extname(program) !== "") return true;
  if (path.win32.isAbsolute(program) || program.includes("\\") || program.includes("/")) {
    return [".com", ".exe"].some((ext) => exists(program + ext));
  }
  return pathVar.split(";").filter(Boolean).some((dir) => [".com", ".exe"].some((ext) => exists(path.win32.join(dir, program + ext))));
}
const NTH = /^[0-9]{1,3}$/;

/**
 * Open one owner question in an editor at its heading: the tree must be a
 * worktree of the source set (re-discovered now), the file is re-read and the
 * heading's line found again (the `nth` heading of that id, 1 unless given).
 * The same confined read runs again just before the editor starts, which gets
 * the canonical real path. A Windows `.cmd` / `.bat` launcher is refused as
 * "launch-failed" rather than run through a shell. The result never carries
 * the title.
 */
export async function openOwnerQuestion(o: { tree?: string; id?: string; nth?: string; with?: string; dryRun?: boolean }, deps: OpenDeps = {}): Promise<OpenResult> {
  if (!o.tree || !o.id || !QUESTION_ID.test(o.id)) return { ok: false, error: "bad-args" };
  if (o.with !== undefined && !(EDITOR_TARGETS as readonly string[]).includes(o.with)) return { ok: false, error: "bad-args" };
  if (o.nth !== undefined && (!NTH.test(o.nth) || Number(o.nth) < 1)) return { ok: false, error: "bad-args" };
  const nth = o.nth === undefined ? 1 : Number(o.nth);
  const git = deps.git ?? realGit;
  const found = findTree(o.tree, sourceRepos(deps), (main) => repoTrees(main, git));
  if (!found) return { ok: false, error: "unknown-tree" };
  const at = questionLine(found.tree.path, o.id, nth);
  if (!at) return { ok: false, error: "gone" };
  const env = deps.env ?? realEnv;
  const editors = menu(env, found.tree.path).filter((e) => e.kind === "editor");
  const target = (o.with as TargetId | undefined) ?? defaultTarget(deps.settings ?? { default: null, perRepo: {}, lastUsed: null, terminal: null }, found.repo.main, editors);
  const p = target ? plan(target, found.tree.path, env, at.file, at.line) : null;
  if (!target || !p) return { ok: false, error: "not-installed" };
  if (env.platform === "win32" && !(deps.winRunnable ?? ((prog: string) => winRunnable(prog, process.env.PATH ?? process.env.Path ?? "")))(p.program)) return { ok: false, error: "launch-failed" };
  if (o.dryRun) return { ok: true, target, line: at.line, program: p.program, args: p.args };
  // Checked again right before the start: the same file, at the same line, still confined.
  const now = questionLine(found.tree.path, o.id, nth);
  if (!now || now.file !== at.file || now.line !== at.line) return { ok: false, error: "gone" };
  if ((await (deps.launch ?? realLaunch)(p.program, p.args)) !== "ok") return { ok: false, error: "launch-failed" };
  return { ok: true, target, line: at.line };
}
