/**
 * One answer at every door (road-to-projects-that-know-their-repositories J14):
 * folder → project, project → start folder, reach → folders, ambiguity → a
 * typed error. The dialog, `run`, `host start`, MCP and `sessions --json` all
 * resolve through here. Pure apart from reading git and the disk; it moves with
 * the session core once `packages/agent-core` exists (doors 3.1).
 *
 * J2/J3: a folder in no stored project resolves to the project the window
 * derives today (the repository's main checkout, else the folder); in one, to
 * it; in several (owner J-Q1 = 2), to `ambiguous` — never a guess. Archived
 * projects take no part.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { normalizePath } from "./mappings.js";
import { pickMember } from "./project-git.js";
import { takesAddDir } from "./reach-args.js";
import { checkoutOf, findProject, ProjectError, type Member, type Project } from "./projects.js";

export type Resolution =
  | { kind: "stored"; project: Project; member: Member }
  | { kind: "derived"; root: string }
  | { kind: "ambiguous"; root: string; projects: { project: Project; member: Member }[] };

const inside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

function matches(root: string, folder: string, projects: readonly Project[]): { project: Project; member: Member }[] {
  const out: { project: Project; member: Member }[] = [];
  for (const p of projects) {
    if (p.archived) continue;
    const m = p.members.find((x) => (x.kind === "repo" ? x.path === root : inside(folder, x.path)));
    if (m) out.push({ project: p, member: m });
  }
  return out;
}

function decide(root: string, folder: string, projects: readonly Project[]): Resolution {
  const hits = matches(root, folder, projects);
  if (hits.length === 1) return { kind: "stored", ...hits[0]! };
  if (hits.length > 1) return { kind: "ambiguous", root, projects: hits };
  return { kind: "derived", root };
}

/** From a main checkout (or folder) a caller already knows, e.g. a session row's `git.repoRoot`; runs no git. */
export function resolveRoot(root: string, projects: readonly Project[]): Resolution {
  if (!projects.length) return { kind: "derived", root };
  const r = normalizePath(root);
  const res = decide(r, r, projects);
  return res.kind === "derived" ? { kind: "derived", root } : res;
}

/** The project a folder belongs to. */
export function resolveFolder(dir: string, projects: readonly Project[], checkout: (d: string) => { main: string } | null = checkoutOf): Resolution {
  const c = fs.existsSync(dir) ? checkout(dir) : null;
  const root = c?.main ?? path.resolve(dir);
  if (!projects.length) return { kind: "derived", root };
  return decide(normalizePath(root), normalizePath(dir), projects);
}

export interface StartInput {
  /** The project's id or name, when the person named one. */
  project?: string;
  /** A member to start in instead of the main one. */
  repo?: string;
  /** The folder the start was asked for. */
  cwd?: string;
}

export interface StartTarget {
  cwd: string;
  project: Project | null;
  member: Member | null;
}

function memberOf(p: Project, dir: string): Member {
  const abs = normalizePath(dir);
  const c = fs.existsSync(abs) ? checkoutOf(abs) : null;
  const m = p.members.find((x) => x.path === abs || (c && x.path === c.main) || (x.kind === "folder" && inside(abs, x.path)));
  if (!m) throw new ProjectError("no-member", `${abs} is not a member of "${p.name}"`);
  return m;
}

/** Where the project's start lands: the main member, or its start folder. A main that is gone blocks (J4). */
export function projectStart(p: Project): { cwd: string; member: Member } {
  const main = p.members.find((m) => m.main);
  if (!main || !fs.existsSync(main.path)) throw new ProjectError("missing-main", `the main repository of "${p.name}" is not there${main ? ` (${main.path})` : ""}; repair it with: agent-nexus project relink|set-main ${p.id} …`);
  const cwd = main.startFolder ? path.join(main.path, main.startFolder) : main.path;
  if (!fs.existsSync(cwd)) throw new ProjectError("root-unavailable", `the start folder ${cwd} of "${p.name}" is not there; change it with: agent-nexus project set-main ${p.id} ${main.path} --start-folder DIR`);
  return { cwd, member: main };
}

/**
 * Where a start lands and which project it belongs to. `explicit` is a start a
 * person asked Nexus for (dialog, `run`, `host start`, MCP): an ambiguous folder
 * is a typed error there. A `claude` typed in a terminal is not explicit and
 * stays unassigned (J3).
 */
export function startTarget(input: StartInput, projects: readonly Project[], opts: { explicit: boolean }): StartTarget {
  if (input.project) {
    const p = findProject(projects, input.project);
    if (input.repo) {
      const m = memberOf(p, input.repo);
      if (!fs.existsSync(m.path)) throw new ProjectError("root-unavailable", `${m.path} is not there`);
      return { cwd: m.path, project: p, member: m };
    }
    if (input.cwd) return { cwd: path.resolve(input.cwd), project: p, member: memberOf(p, input.cwd) };
    return { ...projectStart(p), project: p };
  }
  const cwd = path.resolve(input.repo ?? input.cwd ?? process.cwd());
  const r = resolveFolder(cwd, projects);
  if (r.kind === "stored") return { cwd, project: r.project, member: r.member };
  if (r.kind === "ambiguous") {
    if (!opts.explicit) return { cwd, project: null, member: null };
    throw new ProjectError("ambiguous-project", `${cwd} belongs to ${r.projects.length} projects (${r.projects.map((x) => `${x.project.name} = ${x.project.id}`).join(", ")}); name one with --project`);
  }
  return { cwd, project: null, member: null };
}

/** The folders a start reaches: its start member first, then each pick once; a pick that is gone is an error. */
export function reachFolders(p: Project, start: string, picks: readonly string[]): string[] {
  const first = memberOf(p, start).path;
  const out = [first];
  for (const pick of picks) {
    const abs = normalizePath(pick);
    const m = p.members.find((x) => x.path === abs);
    const target = m ? m.path : abs;
    if (!fs.existsSync(target)) throw new ProjectError("root-unavailable", `${target} is not there`);
    if (!out.includes(target)) out.push(target);
  }
  return out;
}

/**
 * The one start resolution `run`, `host start`, `project resolve --start` and the
 * new-session dialog share (2.2): from `--project`/`--repo`/the folder to the
 * folder the start lands in and the project it belongs to. Always explicit (a
 * person asked for this start): an ambiguous folder is `ambiguous-project`, a
 * main member that is gone `missing-main`, neither falls through.
 */
export function resolveStart(input: StartInput, projects: readonly Project[]): StartTarget {
  // No project anywhere and none named: the folder as asked, without a git call (AC1).
  if (!input.project && !projects.some((p) => !p.archived)) return { cwd: path.resolve(input.repo ?? input.cwd ?? process.cwd()), project: null, member: null };
  return startTarget(input, projects, { explicit: true });
}

/**
 * The further members a start reaches (2.3, J6 after probe 0.2): each `--reach` pick (a member's folder name,
 * its path, or `main`) as its checkout, in order, once; the start's own member is never reached twice. Typed
 * errors, and nothing starts: `reach-not-supported` for a tool that takes no added folder, `reach-no-project`
 * for a start in no project, `reach-unknown-member` for a pick that is no member; a member that is gone is
 * `root-unavailable`. No picks: [] for every tool (J6's default).
 */
export function reachMembers(t: Pick<StartTarget, "project" | "member" | "cwd">, picks: readonly string[], providerId: string): string[] {
  if (!picks.length) return [];
  if (!takesAddDir(providerId)) throw new ProjectError("reach-not-supported", `${providerId} takes no further folder; it reaches its start checkout only. Start a session of its own in the other member`);
  if (!t.project) throw new ProjectError("reach-no-project", `${t.cwd} is in no project, so there is no member to reach; name one with --project`);
  const own = new Set([t.member?.path, normalizePath(t.cwd)].filter((x): x is string => !!x));
  const out: string[] = [];
  for (const pick of picks) {
    let m: Member;
    try {
      m = pickMember(t.project, pick);
    } catch (e) {
      if (e instanceof ProjectError && e.code === "no-member") throw new ProjectError("reach-unknown-member", e.message);
      throw e;
    }
    if (own.has(m.path) || out.includes(m.path)) continue;
    if (!fs.existsSync(m.path)) throw new ProjectError("root-unavailable", `the member ${m.path} of "${t.project.name}" is not there`);
    out.push(m.path);
  }
  return out;
}

/** What a start in a stored project records beside its launch (2.3, J5/J6): the start checkout first, then each extra folder once. */
export function startReach(t: Pick<StartTarget, "project">, checkout: string, extra: readonly string[] = []): { projectId: string; projectRevision: number; reach: string[] } | null {
  return t.project ? { projectId: t.project.id, projectRevision: t.project.revision, reach: [...new Set([checkout, ...extra])] } : null;
}
