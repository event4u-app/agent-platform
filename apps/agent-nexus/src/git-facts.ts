/**
 * Git facts for a session's folder (road-to-agent-switch-v3-central Phase 3, M5):
 * branch, head, dirty, ahead/behind, worktree, remote. One `git status
 * --porcelain=v2 --branch` plus one `rev-parse` per folder, each under a 1 s
 * timeout; a folder that is not a repo, or a git that hangs, gives null — never
 * a guess. Status is read fresh every time (a new untracked file changes no
 * index or HEAD timestamp a cache could key on); only the remote URL is cached,
 * per (toplevel, config mtime). A sync driver serves the CLI, an async one the
 * daemon.
 */

import { execFile, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface GitFacts {
  toplevel: string;
  /** null on a detached HEAD. */
  branch: string | null;
  headSha: string | null;
  dirty: boolean;
  /** Changed paths (staged, unstaged, untracked), for "3 changed". */
  changed: number;
  ahead: number | null;
  behind: number | null;
  upstream: string | null;
  /** The upstream remote's URL, credentials stripped. */
  remote: string | null;
  /** A linked worktree (not the main checkout). */
  worktree: boolean;
  /** The main checkout's root, the same for every worktree of one repository. */
  repoRoot: string;
  /** The upstream remote's default branch (`refs/remotes/<remote>/HEAD`); null without an upstream or a known HEAD.
   *  The app offers no Create PR on it, as `pr create` refuses a PR from the branch it would go into. */
  defaultBranch?: string | null;
}

// Test seam: a CLI test on a loaded CI runner (Windows) can outlast 1 s per git call,
// which reads as "not a repo"; such a test raises it. Unset or invalid keeps 1 s.
const timeoutSeam = Number(process.env.AGENT_NEXUS_GIT_TIMEOUT_MS);
export const GIT_TIMEOUT_MS = Number.isInteger(timeoutSeam) && timeoutSeam > 0 ? timeoutSeam : 1000;

/** One git invocation the derivation needs. */
export interface GitCmd {
  cwd: string;
  args: string[];
}
/** How a git call ended: its exit status and output, or null when it gave no
 *  answer at all (timed out, killed, could not start). */
export type GitRun = { status: number; stdout: string } | null;

export interface GitFactsOptions {
  /** "no" skips the untracked-file scan: `dirty`/`changed` then count tracked
   *  changes only. Several times cheaper on a big repo. */
  untracked?: "normal" | "no";
}

const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/** Parse `git status --porcelain=v2 --branch`. Pure. */
export function parseStatusV2(out: string): Pick<GitFacts, "branch" | "headSha" | "dirty" | "changed" | "ahead" | "behind" | "upstream"> {
  let branch: string | null = null;
  let headSha: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let upstream: string | null = null;
  let changed = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.oid ")) headSha = /^[0-9a-f]{7,64}$/.test(line.slice(13)) ? line.slice(13) : null;
    else if (line.startsWith("# branch.head ")) branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.upstream ")) upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = /^\+(\d+) -(\d+)$/.exec(line.slice(12));
      if (m) [ahead, behind] = [Number(m[1]), Number(m[2])];
    } else if (/^[12u?] /.test(line)) changed++;
  }
  return { branch, headSha, dirty: changed > 0, changed, ahead, behind, upstream };
}

/** A remote URL without user or password. Pure. */
export function stripCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

const remoteCache = new Map<string, { key: string; remote: string | null }>();
const headCache = new Map<string, { key: string; branch: string | null }>();

function mtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

/** One spelling per folder: git prints long, forward-slash paths while the caller may hold
 *  a symlink or a Windows 8.3 short name for the same place. */
export function canonical(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    // Not on disk (deleted, or not written yet): its nearest folder that is, canonical, then the rest as written —
    // so a path spelled through a link (on Windows a short name like RUNNER~1) still meets its checkout's spelling.
    const rest: string[] = [];
    for (let dir = abs; ; ) {
      const up = path.dirname(dir);
      if (up === dir) return abs;
      rest.unshift(path.basename(dir));
      dir = up;
      try {
        return path.join(fs.realpathSync.native(dir), ...rest);
      } catch {
        // keep climbing
      }
    }
  }
}

/** The main checkout owns `<root>/.git`. A bare repository or a separate git dir has no
 *  such checkout: the main checkout is then its own toplevel, and every linked
 *  worktree shares the common dir, which keeps them together. Pure. */
export function repoRootOf(commonDir: string, toplevel: string, worktree: boolean): string {
  if (path.basename(commonDir) === ".git") return path.dirname(commonDir);
  return worktree ? commonDir : toplevel;
}

/** Which git commands make up the facts, and how their output becomes facts.
 *  Written once; a driver answers each yielded command. */
function* gitFactsSteps(cwd: string, opts: GitFactsOptions): Generator<GitCmd, GitFacts | null, GitRun> {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const rp = yield { cwd, args: ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"] };
  if (rp?.status !== 0) return null;
  const [topRaw, gitDir, commonRaw] = rp.stdout.trim().split("\n");
  if (!topRaw || !gitDir) return null;
  const toplevel = canonical(topRaw);
  const commonDir = canonical(path.resolve(cwd, commonRaw ?? gitDir));
  const st = yield { cwd: toplevel, args: ["status", "--porcelain=v2", "--branch", `--untracked-files=${opts.untracked ?? "normal"}`] };
  if (st?.status !== 0) return null;
  const s = parseStatusV2(st.stdout);
  let remote: string | null = null;
  const remoteName = s.upstream?.split("/")[0];
  if (remoteName) {
    const key = `${remoteName}:${mtime(path.join(commonDir, "config"))}`;
    const hit = remoteCache.get(toplevel);
    if (hit && hit.key === key) remote = hit.remote;
    else {
      const url = yield { cwd: toplevel, args: ["config", "--get", `remote.${remoteName}.url`] };
      remote = url?.status === 0 ? stripCredentials(url.stdout.trim()) : null;
      // Exit 1 means no URL is set, which is an answer; a call that timed out is not.
      if (url) remoteCache.set(toplevel, { key, remote });
    }
  }
  let defaultBranch: string | null = null;
  if (remoteName) {
    // A symbolic ref is a loose file: its mtime keys the answer.
    const key = `${remoteName}:${mtime(path.join(commonDir, "refs", "remotes", remoteName, "HEAD"))}`;
    const hit = headCache.get(toplevel);
    if (hit && hit.key === key) defaultBranch = hit.branch;
    else {
      const head = yield { cwd: toplevel, args: ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remoteName}/HEAD`] };
      const short = head?.status === 0 ? head.stdout.trim() : "";
      defaultBranch = short.startsWith(`${remoteName}/`) ? short.slice(remoteName.length + 1) : null;
      // Exit 1 means the remote has no HEAD set, which is an answer; a call that timed out is not.
      if (head) headCache.set(toplevel, { key, branch: defaultBranch });
    }
  }
  const worktree = canonical(gitDir) !== commonDir;
  return { toplevel, ...s, remote, worktree, repoRoot: repoRootOf(commonDir, toplevel, worktree), defaultBranch };
}

/** The facts with a caller-supplied way to run git. */
export function gitFactsWith(cwd: string, run: (cmd: GitCmd) => GitRun, opts: GitFactsOptions = {}): GitFacts | null {
  const it = gitFactsSteps(cwd, opts);
  let r = it.next();
  while (!r.done) r = it.next(run(r.value));
  return r.value;
}

export function gitFacts(cwd: string, timeoutMs = GIT_TIMEOUT_MS, opts: GitFactsOptions = {}): GitFacts | null {
  return gitFactsWith(
    cwd,
    (c) => {
      const r = spawnSync("git", ["-C", c.cwd, ...c.args], { encoding: "utf8", timeout: timeoutMs, env: GIT_ENV });
      return r.error || r.status === null ? null : { status: r.status, stdout: r.stdout };
    },
    opts,
  );
}

/** The same facts without blocking the event loop: each git runs as a child the
 *  loop does not wait on. For the daemon, which also answers the app's socket. */
export async function gitFactsAsync(cwd: string, opts: GitFactsOptions & { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<GitFacts | null> {
  const it = gitFactsSteps(cwd, opts);
  let r = it.next();
  while (!r.done) {
    const c = r.value;
    const out = await new Promise<GitRun>((resolve) =>
      execFile(
        "git",
        ["-C", c.cwd, ...c.args],
        { encoding: "utf8", timeout: opts.timeoutMs ?? GIT_TIMEOUT_MS, env: GIT_ENV, signal: opts.signal, maxBuffer: 16 << 20 },
        (err, stdout) => {
          if (!err) return resolve({ status: 0, stdout });
          const e = err as NodeJS.ErrnoException & { killed?: boolean };
          resolve(typeof e.code === "number" && !e.killed ? { status: e.code, stdout } : null);
        },
      ),
    );
    r = it.next(out);
  }
  return r.value;
}
/** One spelling of a path for comparing: on Windows without case and with `\\` for either separator (git prints
 *  `C:/…`, the system `C:\\…`); elsewhere as written. Pass canonical paths. Pure. */
export function pathKey(p: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? p.replace(/\//g, "\\").toLowerCase() : p;
}
