/**
 * The project's Git, read on call (road-to-projects-that-know-their-repositories
 * J10, step 3.4; shape in docs/contracts/project.md § The project's Git). One row
 * per member: branch, ahead/behind against the upstream as last fetched, dirty,
 * last commit. A member git cannot answer for is `unknown`, never clean. The one
 * action is a fetch in one member; nothing here writes a working tree.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { gitFacts } from "./git-facts.js";
import { normalizePath } from "./mappings.js";
import { inConfined, type ConfinedDir } from "./plain-dir.js";
import { ProjectError, type Member, type Project } from "./projects.js";
import { fetched } from "./provenance.js";
import { changedWhileGitRan, confinedAt, gitDirLink, gitHeld, GIT_WRITES, plainFolderIn } from "./start-choice.js";

/** `--fetch` brings refs from a member's remote: outside content (8.1). */
export const FETCHED = fetched("git remote: one project member's refs (project git --fetch)");

export type MemberGitState = "ok" | "unknown" | "no-git";
export type UnknownReason = "missing" | "not-a-repository" | "git-failed";

export interface MemberGit {
  path: string;
  name: string;
  kind: Member["kind"];
  main: boolean;
  state: MemberGitState;
  reason?: UnknownReason;
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  changed: number | null;
  lastCommit: { sha: string; subject: string; at: string } | null;
}

export interface ProjectGit {
  ok: true;
  schema: 1;
  project: { id: string; name: string; revision: number };
  readAt: string;
  members: MemberGit[];
  fetched?: { member: string; ok: boolean; error?: string };
}

const READ_TIMEOUT_MS = 5_000;
const FETCH_TIMEOUT_MS = 120_000;
const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

function git(dir: string, args: string[], timeout = READ_TIMEOUT_MS) {
  return spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout, env: gitEnv });
}

const blank = (m: Member) => ({
  path: m.path,
  name: path.basename(m.path),
  kind: m.kind,
  main: m.main,
  branch: null,
  headSha: null,
  upstream: null,
  ahead: null,
  behind: null,
  dirty: null,
  changed: null,
  lastCommit: null,
});

/** One member's row. Unknown carries nulls only: `dirty: false` comes from git saying so, never from silence. */
export function memberGit(m: Member): MemberGit {
  if (!fs.existsSync(m.path)) return { ...blank(m), state: "unknown", reason: "missing" };
  const f = gitFacts(m.path, READ_TIMEOUT_MS, { untracked: "normal" });
  if (!f) {
    const probe = git(m.path, ["rev-parse", "--git-dir"]);
    const outside = probe.status === 128 && /not a git repository/i.test(probe.stderr ?? "");
    if (outside) return m.kind === "folder" ? { ...blank(m), state: "no-git" } : { ...blank(m), state: "unknown", reason: "not-a-repository" };
    return { ...blank(m), state: "unknown", reason: "git-failed" };
  }
  let lastCommit: MemberGit["lastCommit"] = null;
  if (f.headSha) {
    const log = git(m.path, ["log", "-1", "--format=%H%x00%s%x00%cI", "HEAD"]);
    if (log.status !== 0) return { ...blank(m), state: "unknown", reason: "git-failed" };
    const [sha = "", subject = "", at = ""] = log.stdout.replace(/\r?\n$/, "").split("\0");
    if (sha) lastCommit = { sha, subject, at };
  }
  return {
    ...blank(m),
    state: "ok",
    branch: f.branch,
    headSha: f.headSha,
    upstream: f.upstream,
    ahead: f.upstream ? f.ahead ?? 0 : null,
    behind: f.upstream ? f.behind ?? 0 : null,
    dirty: f.dirty,
    changed: f.changed,
    lastCommit,
  };
}

/** The member `ref` names: its path, its folder name, or `main`. */
export function pickMember(p: Project, ref: string): Member {
  if (ref === "main") {
    const m = p.members.find((x) => x.main);
    if (m) return m;
  }
  const abs = fs.existsSync(ref) || path.isAbsolute(ref) ? normalizePath(path.resolve(ref)) : null;
  const byPath = abs ? p.members.find((x) => x.path === abs) : undefined;
  if (byPath) return byPath;
  const named = p.members.filter((x) => path.basename(x.path) === ref);
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new ProjectError("no-member", `${named.length} members of "${p.name}" are named "${ref}": use the path`);
  throw new ProjectError("no-member", `"${ref}" is not a member of "${p.name}"`);
}

/**
 * The member's own git directory, held (environment-repository 5.5c): `<member>/.git` by its plain name in the held
 * member folder, or for a linked tree `<common>/worktrees/<id>` by plain names from its repository's git directory. A
 * link at the member, at the git directory or on the way to a linked tree's entry is refused. Throws why.
 */
function memberGitDir(dir: string): { held: ConfinedDir; common: ConfinedDir | null } {
  const member = confinedAt(dir, `refused: ${dir} is a symbolic link`);
  // The .git entry read in the held member, not asked of git, which names a linked tree's git directory by its target.
  const file = inConfined(member, () => {
    const st = fs.lstatSync(".git");
    if (st.isDirectory()) return null;
    if (!st.isFile()) throw new Error(`refused: ${path.join(member.dir, ".git")} is a symbolic link`);
    return fs.readFileSync(".git", "utf8");
  });
  if (file === null) return { held: plainFolderIn(member, ".git", `refused: ${path.join(member.dir, ".git")} is a symbolic link`, { mode: "existing" }), common: null };
  const named = /^gitdir: (.+?)\s*$/m.exec(file)?.[1];
  if (!named) throw new Error(`${path.join(member.dir, ".git")} names no git directory`);
  const abs = path.resolve(member.dir, named);
  const there = (p: string) => plainFolderIn(confinedAt(path.dirname(p), `refused: ${path.dirname(p)} is a symbolic link`), path.basename(p), `refused: ${p} is a symbolic link`, { mode: "existing" });
  // A git directory kept elsewhere (`--separate-git-dir`), or a linked tree's entry `<common>/worktrees/<id>`.
  if (path.basename(path.dirname(abs)) !== "worktrees") return { held: there(abs), common: null };
  const common = there(path.dirname(path.dirname(abs)));
  const worktrees = plainFolderIn(common, "worktrees", `refused: ${path.join(common.dir, "worktrees")} is a symbolic link`, { mode: "existing" });
  return { held: plainFolderIn(worktrees, path.basename(abs), `refused: ${abs} is a symbolic link`, { mode: "existing" }), common };
}

/**
 * `git fetch` in one member; the answer's error is git's last line with credentials stripped. It runs in the member's
 * own git directory held as its working directory (GIT_DIR=.), so a member folder or git directory swapped for a link
 * meanwhile gets no ref or object behind it (environment-repository 5.5c). Submodules are not fetched: each is a
 * repository of its own, which a recursion would reach by path.
 */
export function fetchMember(m: Member): { member: string; ok: boolean; error?: string } {
  if (!fs.existsSync(m.path)) return { member: m.path, ok: false, error: "the folder is not there" };
  let held: ConfinedDir;
  let guard: () => string | null;
  try {
    const at = memberGitDir(m.path);
    held = at.held;
    // Git writes objects and refs by name in the git directory (a linked tree's in its repository's, which its
    // commondir must name): a link there would take them behind it (environment-repository 5.5d). Checked in the hold
    // that starts the fetch, after the remote lookups.
    guard = () => gitDirLink(held, at.common ? ["logs"] : GIT_WRITES, at.common ?? undefined) ?? (at.common ? gitDirLink(at.common) : null);
  } catch (e) {
    return { member: m.path, ok: false, error: (e as Error).message };
  }
  let r: { status: number | null; stderr?: string; error?: Error; changed?: boolean };
  try {
    // A remote given as a relative folder is resolved from git's working directory, here the git directory, not the
    // member: it is refused rather than fetched from somewhere else.
    // As git uses them: each remote's URL after url.<base>.insteadOf.
    const names = gitHeld(held, ["remote"], ".").stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const urls = names.map((n) => gitHeld(held, ["ls-remote", "--get-url", n], ".").stdout.trim()).filter(Boolean);
    const relative = urls.find((u) => !path.isAbsolute(u) && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(u) && !/^[^/]+:/.test(u));
    if (relative) return { member: m.path, ok: false, error: `its remote ${relative} is a relative folder; run git fetch in the member yourself` };
    const f = gitHeld(held, ["fetch", "--quiet", "--prune", "--no-recurse-submodules"], ".", FETCH_TIMEOUT_MS, undefined, guard);
    if (f.refused) return { member: m.path, ok: false, error: f.refused };
    r = f;
  } catch (e) {
    return { member: m.path, ok: false, error: (e as Error).message };
  }
  if (r.changed) return { member: m.path, ok: false, error: changedWhileGitRan(held, "fetched") };
  if (r.status === 0) return { member: m.path, ok: true };
  const last = (r.stderr ?? "").trim().split(/\r?\n/).filter(Boolean).pop() ?? (r.error ? r.error.message : `git exited ${r.status}`);
  return { member: m.path, ok: false, error: last.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]*@/gi, "$1") };
}

export function projectGit(p: Project, opts: { fetch?: string; now?: Date } = {}): ProjectGit {
  const fetched = opts.fetch !== undefined ? fetchMember(pickMember(p, opts.fetch)) : undefined;
  return {
    ok: true,
    schema: 1,
    project: { id: p.id, name: p.name, revision: p.revision },
    readAt: (opts.now ?? new Date()).toISOString(),
    members: p.members.map(memberGit),
    ...(fetched ? { fetched } : {}),
  };
}
