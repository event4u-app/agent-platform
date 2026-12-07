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
import { ProjectError, type Member, type Project } from "./projects.js";
import { fetched } from "./provenance.js";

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

/** `git fetch` in one member; the answer's error is git's last line with credentials stripped. */
export function fetchMember(m: Member): { member: string; ok: boolean; error?: string } {
  if (!fs.existsSync(m.path)) return { member: m.path, ok: false, error: "the folder is not there" };
  const r = git(m.path, ["fetch", "--quiet", "--prune"], FETCH_TIMEOUT_MS);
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
