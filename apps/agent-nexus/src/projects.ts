/**
 * Projects (road-to-projects-that-know-their-repositories J1, J16;
 * docs/contracts/project.md): a small record per project in `projects.json`
 * under the state folder — an opaque id, a name, a revision, members (a
 * repository by its main checkout plus its sanitized remote, or a plain
 * folder), one member marked main, pin, archive and order.
 *
 * Writes go through `mutateProjects`: under the file's lock the stored file is
 * read again, a stale `expect` revision is refused, the result is written to a
 * temp file beside it and renamed over it, and what this build does not know
 * (keys, projects of a newer kind) is kept. A file that cannot be read is
 * never taken for "no projects": every write is refused until it is repaired
 * or removed. Removing a project removes its record and nothing on disk.
 */

import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { canonical, repoRootOf } from "./git-facts.js";
import { withFileLockSync } from "./locks.js";
import { keepUnknown } from "./keep-unknown.js";
import { normalizePath } from "./mappings.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { PROVIDER_CAPABILITIES } from "./protocol/provider-capabilities.js";
import { refuseSecrets } from "./store-guard.js";
import type { Candidate } from "./attention.js";

export const PROJECTS_FILE = path.join(ROOT, "projects.json");
export const PROJECTS_SCHEMA = 1;

export type MemberKind = "repo" | "folder";

export interface Member {
  kind: MemberKind;
  /** A repository's main checkout, or the folder; normalized. */
  path: string;
  /** host/path of `origin` without credentials; null for a folder or a repository without one. */
  remote: string | null;
  main: boolean;
  /** Where a start lands inside the main member, relative to it; absent is its root. */
  startFolder?: string;
}

export interface Project {
  id: string;
  name: string;
  revision: number;
  members: Member[];
  pinned: boolean;
  archived: boolean;
  order: number;
  createdAt: string;
  /** What the new-session dialog preselects (2.1), set only by an explicit `project set-default`. */
  startDefaults?: StartDefaults;
  /**
   * The environment repository the project was imported from (environment-repository 4.1): the
   * person's link, kept here; the member list itself is shared and lives in that repository's file.
   */
  environment?: string;
}

export const START_TOOLS = ["claude", "codex", "antigravity"] as const;
export type StartTool = (typeof START_TOOLS)[number];
export const START_WHERE = ["terminal", "hosted"] as const;
export type StartWhere = (typeof START_WHERE)[number];

/** One tool's remembered start choice. No prompt text, no credential: names and switches only. */
export interface ToolStart {
  model?: string;
  effort?: string;
  /** The advisor model (a name), for a tool whose capability map says `advisor`. */
  advisor?: string;
  account?: string;
  /** Start in a worktree of its own (true) or in the folder (false); absent: the repository's worktree-default. */
  tree?: boolean;
}

export interface StartDefaults {
  /** The member the dialog preselects (a member's path). `run` and `host start` still land in the main one (J4). */
  repo?: string;
  tool?: StartTool;
  where?: StartWhere;
  tools?: Partial<Record<StartTool, ToolStart>>;
}

const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/+\[\]-]{0,119}$/;
const EFFORT = /^[A-Za-z][A-Za-z0-9-]{0,31}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

function toolStartOf(v: unknown): ToolStart {
  if (!isObj(v)) return {};
  return {
    ...(typeof v.model === "string" && MODEL.test(v.model) ? { model: v.model } : {}),
    ...(typeof v.effort === "string" && EFFORT.test(v.effort) ? { effort: v.effort } : {}),
    ...(typeof v.advisor === "string" && MODEL.test(v.advisor) ? { advisor: v.advisor } : {}),
    ...(typeof v.account === "string" && ACCOUNT.test(v.account) ? { account: v.account } : {}),
    ...(typeof v.tree === "boolean" ? { tree: v.tree } : {}),
  };
}

/** What this build reads of stored defaults; what it does not know stays in the file (keepUnknown). */
function startDefaultsOf(v: unknown): StartDefaults | undefined {
  if (!isObj(v)) return undefined;
  const tools: Partial<Record<StartTool, ToolStart>> = {};
  if (isObj(v.tools)) for (const t of START_TOOLS) if (isObj(v.tools[t])) tools[t] = toolStartOf(v.tools[t]);
  return {
    ...(typeof v.repo === "string" && v.repo ? { repo: v.repo } : {}),
    ...(START_TOOLS.includes(v.tool as StartTool) ? { tool: v.tool as StartTool } : {}),
    ...(START_WHERE.includes(v.where as StartWhere) ? { where: v.where as StartWhere } : {}),
    ...(isObj(v.tools) ? { tools } : {}),
  };
}

export type ProjectsRead =
  | { state: "absent"; projects: Project[] }
  | { state: "ok"; projects: Project[] }
  | { state: "newer"; projects: Project[] }
  | { state: "unreadable"; projects: Project[]; reason: string };

export type ProjectErrorCode =
  | "unreadable"
  | "newer-schema"
  | "stale-revision"
  | "not-found"
  | "ambiguous-name"
  | "duplicate-member"
  | "no-member"
  | "main-member"
  | "root-unavailable"
  | "not-a-repo"
  | "bad-name"
  | "changed"
  | "ambiguous-project"
  | "missing-main"
  | "bad-value"
  | "no-environment"
  | "environment-absent"
  | "environment-refused"
  /** Agent Environment refused: the environment repository is not the folder it pinned (environment-repository 5.5a). */
  | "environment-pin-mismatch"
  /** `--reach` without a project: there are no members to reach (projects 2.3, J6). */
  | "reach-no-project"
  /** `--reach` names no member of the start's project. */
  | "reach-unknown-member"
  /** `--reach` for a tool that takes no added folder (its capability `addDir` is false, e.g. Codex). */
  | "reach-not-supported";

export class ProjectError extends Error {
  constructor(readonly code: ProjectErrorCode, message: string) {
    super(message);
    this.name = "ProjectError";
  }
}

/** Where a test makes a write stop, as a crash would (0.3). */
export type CrashPoint = "mid-temp" | "before-rename";

export interface WriteOpts {
  file?: string;
  /** The project's revision the caller read; a different stored one refuses the write. */
  expect?: number;
  crash?: CrashPoint;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function memberOf(m: unknown): Member | null {
  if (!isObj(m) || (m.kind !== "repo" && m.kind !== "folder") || typeof m.path !== "string" || !m.path) return null;
  return {
    kind: m.kind,
    path: m.path,
    remote: typeof m.remote === "string" && m.remote ? m.remote : null,
    main: m.main === true,
    ...(typeof m.startFolder === "string" && m.startFolder ? { startFolder: m.startFolder } : {}),
  };
}

function projectOf(p: unknown): Project | null {
  if (!isObj(p) || typeof p.id !== "string" || !p.id || typeof p.name !== "string") return null;
  // A project of a kind this build does not know (a newer one) is kept, never shown.
  if (p.kind !== undefined) return null;
  const members = Array.isArray(p.members) ? p.members.map(memberOf).filter((m): m is Member => m !== null) : [];
  // Exactly one main: the first marked, else the first member.
  const main = Math.max(0, members.findIndex((m) => m.main));
  return {
    id: p.id,
    name: p.name,
    revision: Number.isInteger(p.revision) && (p.revision as number) > 0 ? (p.revision as number) : 1,
    members: members.map((m, i) => ({ ...m, main: i === main })),
    pinned: p.pinned === true,
    archived: p.archived === true,
    order: typeof p.order === "number" && Number.isFinite(p.order) ? p.order : 0,
    createdAt: typeof p.createdAt === "string" ? p.createdAt : "",
    ...(isObj(p.startDefaults) ? { startDefaults: startDefaultsOf(p.startDefaults)! } : {}),
    ...(typeof p.environment === "string" && p.environment ? { environment: p.environment } : {}),
  };
}

interface Raw {
  read: ProjectsRead;
  stored: unknown;
}

function readRaw(file: string): Raw {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { read: { state: "absent", projects: [] }, stored: undefined };
    return { read: { state: "unreadable", projects: [], reason: (e as Error).message }, stored: undefined };
  }
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return { read: { state: "unreadable", projects: [], reason: "not JSON" }, stored: undefined };
  }
  if (!isObj(o) || !Array.isArray(o.projects)) return { read: { state: "unreadable", projects: [], reason: "no projects list" }, stored: o };
  const projects = o.projects.map(projectOf).filter((p): p is Project => p !== null);
  const newer = typeof o.schema === "number" && o.schema > PROJECTS_SCHEMA;
  return { read: { state: newer ? "newer" : "ok", projects }, stored: o };
}

/** The stored projects; absent, unreadable and newer are told apart so a caller never writes over what it cannot read. */
export function readProjects(file: string = PROJECTS_FILE): ProjectsRead {
  return readRaw(file).read;
}

/** The projects to resolve against: none when the file is absent or cannot be read (AC1: today's behaviour). */
export function loadProjects(file: string = PROJECTS_FILE): Project[] {
  return readProjects(file).projects;
}

/** A stored member keeps what this build does not read. */
function overMember(stored: unknown, m: Member): unknown {
  return isObj(stored) ? keepUnknown(stored, memberOf(stored), m) : m;
}

function overProject(stored: unknown, p: Project): unknown {
  if (!isObj(stored)) return p;
  const seen = projectOf(stored);
  const storedMembers: unknown[] = Array.isArray(stored.members) ? stored.members : [];
  const byPath = new Map(storedMembers.filter(isObj).filter((m) => typeof m.path === "string").map((m) => [m.path as string, m]));
  const foreign = storedMembers.filter((m) => memberOf(m) === null);
  const members = [...p.members.map((m) => overMember(byPath.get(m.path), m)), ...foreign];
  const out = keepUnknown(stored, seen, { ...p, members: [] }) as Record<string, unknown>;
  return { ...out, members };
}

function serialize(stored: unknown, projects: Project[]): string {
  const storedList: unknown[] = isObj(stored) && Array.isArray(stored.projects) ? stored.projects : [];
  const byId = new Map(projects.map((p) => [p.id, p]));
  const written: unknown[] = [];
  for (const s of storedList) {
    const known = projectOf(s);
    if (!known) written.push(s);
    else if (byId.has(known.id)) {
      written.push(overProject(s, byId.get(known.id)!));
      byId.delete(known.id);
    }
  }
  written.push(...byId.values());
  const top = isObj(stored) ? { ...stored } : {};
  return JSON.stringify({ ...top, schema: PROJECTS_SCHEMA, projects: written }, null, 2) + "\n";
}

const tempOf = (file: string) => `${file}.${process.pid}.tmp`;

/** Leftovers of a writer that stopped before its rename (0.3): a temp file is never a store. */
function clearTemps(file: string): void {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) if (n.startsWith(prefix) && n.endsWith(".tmp")) fs.rmSync(path.join(dir, n), { force: true });
}

function writeAtomic(file: string, text: string, crash?: CrashPoint): void {
  if (file === PROJECTS_FILE) ensureRoot();
  else fs.mkdirSync(path.dirname(file), { recursive: true });
  clearTemps(file);
  const tmp = tempOf(file);
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    if (crash === "mid-temp") {
      fs.writeSync(fd, text.slice(0, Math.floor(text.length / 2)));
      throw new Error("simulated crash while writing the temp file");
    }
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (crash === "before-rename") throw new Error("simulated crash before the rename");
  fs.renameSync(tmp, file);
}

/**
 * The one write path: under the lock, the stored file is read again, `fn` makes
 * the next list, and it replaces the file atomically. An unreadable or newer
 * file refuses every write.
 */
export function mutateProjects<T>(fn: (projects: Project[]) => { projects: Project[]; result: T }, opts: WriteOpts = {}): T {
  const file = opts.file ?? PROJECTS_FILE;
  return withFileLockSync(file, () => {
    const { read, stored } = readRaw(file);
    if (read.state === "unreadable") throw new ProjectError("unreadable", `${file} cannot be read (${read.reason}); nothing was written. Repair it or remove it.`);
    if (read.state === "newer") throw new ProjectError("newer-schema", `${file} was written by a newer agent-nexus; this one does not change it`);
    const { projects, result } = fn(read.projects);
    writeAtomic(file, serialize(stored, projects), opts.crash);
    return result;
  });
}

/** One project changed by `fn`; its revision is checked against `expect` and raised by one. */
function updateProject(ref: string, fn: (p: Project, all: Project[]) => Project, opts: WriteOpts): Project {
  return mutateProjects((all) => {
    const p = findProject(all, ref);
    if (opts.expect !== undefined && p.revision !== opts.expect)
      throw new ProjectError("stale-revision", `project "${p.name}" changed since it was read (revision ${p.revision}, expected ${opts.expect}); nothing was written`);
    const next = { ...fn(p, all), revision: p.revision + 1 };
    return { projects: all.map((x) => (x.id === p.id ? next : x)), result: next };
  }, opts);
}

/** By id, else by name (case-insensitive); two of one name are ambiguous. */
export function findProject(projects: readonly Project[], ref: string): Project {
  const byId = projects.find((p) => p.id === ref);
  if (byId) return byId;
  const named = projects.filter((p) => p.name.toLowerCase() === ref.trim().toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new ProjectError("ambiguous-name", `${named.length} projects are named "${ref}": use the id (${named.map((p) => p.id).join(", ")})`);
  throw new ProjectError("not-found", `no project "${ref}"`);
}

/** `origin` as host/path, lower-case, without user, password, port or `.git`; null for a local path or none. */
export function sanitizeRemote(url: string | null | undefined): string | null {
  const u = (url ?? "").trim();
  if (!u) return null;
  let host: string;
  let rest: string;
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(u);
  const full = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(u);
  const bare = /^([a-z0-9.-]+\.[a-z]{2,})\/(.+)$/i.exec(u);
  if (full) [host, rest] = [full[1]!, full[2]!];
  else if (scp && !/^[a-z]$/i.test(scp[1]!)) [host, rest] = [scp[1]!, scp[2]!];
  else if (bare) [host, rest] = [bare[1]!, bare[2]!];
  else return null;
  const p = rest.replace(/\.git\/?$/i, "").replace(/\/+$/, "").replace(/^\/+/, "");
  if (!p) return null;
  return `${host}/${p}`.toLowerCase();
}

const gitEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/**
 * The main checkout and sanitized remote of `dir`'s repository; null outside git.
 * The main checkout is the one the window derives a project from today
 * (git-facts `repoRootOf`), so a stored member and a derived project agree.
 */
export function checkoutOf(dir: string): { main: string; remote: string | null } | null {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], { encoding: "utf8", timeout: 10_000, env: gitEnv });
  if (r.status !== 0) return null;
  const [top, gitDir, commonRaw] = r.stdout.trim().split(/\r?\n/);
  if (!top || !gitDir) return null;
  const toplevel = canonical(top);
  const commonDir = canonical(path.resolve(dir, commonRaw ?? gitDir));
  const main = repoRootOf(commonDir, toplevel, canonical(gitDir) !== commonDir);
  const o = spawnSync("git", ["-C", main, "config", "--get", "remote.origin.url"], { encoding: "utf8", timeout: 10_000, env: gitEnv });
  return { main: normalizePath(main), remote: o.status === 0 ? sanitizeRemote(o.stdout) : null };
}

/** The member a folder makes: a repository by its main checkout, else the folder itself. */
export function memberFor(dir: string, kind: MemberKind | "auto" = "auto"): Member {
  const abs = path.resolve(dir);
  let isDir = false;
  try {
    isDir = fs.statSync(abs).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) throw new ProjectError("root-unavailable", `not a folder: ${abs}`);
  const c = kind === "folder" ? null : checkoutOf(abs);
  if (kind === "repo" && !c) throw new ProjectError("not-a-repo", `not a git repository: ${abs}`);
  return c ? { kind: "repo", path: c.main, remote: c.remote, main: false } : { kind: "folder", path: normalizePath(abs), remote: null, main: false };
}

function checkName(name: string): string {
  const n = name.trim();
  if (!n || n.length > 120 || /[\r\n\t]/.test(n)) throw new ProjectError("bad-name", "a project name is one line of 1–120 characters");
  refuseSecrets("projects", n);
  return n;
}

function withMembers(members: Member[]): Member[] {
  const seen = new Set<string>();
  for (const m of members) {
    if (seen.has(m.path)) throw new ProjectError("duplicate-member", `${m.path} is already a member`);
    seen.add(m.path);
  }
  const main = Math.max(0, members.findIndex((m) => m.main));
  return members.map((m, i) => ({ ...m, main: i === main }));
}

/** A new project of the given folders; the first is main unless `main` names one. */
export function createProject(name: string, dirs: readonly string[], opts: WriteOpts & { main?: string; now?: Date } = {}): Project {
  const n = checkName(name);
  if (!dirs.length) throw new ProjectError("no-member", "a project needs at least one folder");
  const members = dirs.map((d) => memberFor(d));
  const mainAt = opts.main ? members.findIndex((m) => m.path === memberFor(opts.main!).path) : 0;
  if (mainAt < 0) throw new ProjectError("no-member", `${opts.main} is not one of the project's folders`);
  members.forEach((m, i) => (m.main = i === mainAt));
  const list = withMembers(members);
  return mutateProjects((all) => {
    const p: Project = {
      id: `p-${crypto.randomBytes(4).toString("hex")}`,
      name: n,
      revision: 1,
      members: list,
      pinned: false,
      archived: false,
      order: all.reduce((max, x) => Math.max(max, x.order + 1), 0),
      createdAt: (opts.now ?? new Date()).toISOString(),
    };
    return { projects: [...all, p], result: p };
  }, opts);
}

/**
 * An environment repository imported (environment-repository 4.1): into the project `ref`, or a new
 * one named `name` when `ref` is null. Adds the folders the project does not hold, makes `main` the
 * main member of a new project, and records the link. Returns the project and the paths added.
 */
export function linkEnvironment(
  ref: string | null,
  repository: string,
  dirs: readonly string[],
  opts: WriteOpts & { name?: string; main?: string; now?: Date } = {},
): { project: Project; added: string[] } {
  const repo = normalizePath(repository);
  const members = dirs.map((d) => memberFor(d));
  if (ref === null) {
    if (!members.length) throw new ProjectError("no-member", "a project needs at least one folder");
    const n = checkName(opts.name ?? path.basename(repo));
    const mainPath = opts.main ? memberFor(opts.main).path : members[0]!.path;
    const list = withMembers(members.map((m) => ({ ...m, main: m.path === mainPath })));
    return mutateProjects((all) => {
      const p: Project = {
        id: `p-${crypto.randomBytes(4).toString("hex")}`,
        name: n,
        revision: 1,
        members: list,
        pinned: false,
        archived: false,
        order: all.reduce((max, x) => Math.max(max, x.order + 1), 0),
        createdAt: (opts.now ?? new Date()).toISOString(),
        environment: repo,
      };
      return { projects: [...all, p], result: { project: p, added: list.map((m) => m.path) } };
    }, opts);
  }
  let added: string[] = [];
  const project = updateProject(ref, (p) => {
    const have = new Set(p.members.map((m) => m.path));
    const fresh = members.filter((m) => !have.has(m.path) && (have.add(m.path), true));
    added = fresh.map((m) => m.path);
    return { ...p, members: withMembers([...p.members, ...fresh]), environment: repo };
  }, opts);
  return { project, added };
}

export function renameProject(ref: string, name: string, opts: WriteOpts = {}): Project {
  const n = checkName(name);
  return updateProject(ref, (p) => ({ ...p, name: n }), opts);
}

export function addMember(ref: string, dir: string, kind: MemberKind | "auto", opts: WriteOpts = {}): Project {
  const m = memberFor(dir, kind);
  return updateProject(ref, (p) => ({ ...p, members: withMembers([...p.members, m]) }), opts);
}

/** The member `dir` stands for in `p`: by its path, else by its repository's main checkout. */
export function memberAt(p: Project, dir: string): Member {
  const abs = normalizePath(dir);
  const direct = p.members.find((m) => m.path === abs);
  if (direct) return direct;
  const c = fs.existsSync(abs) ? checkoutOf(abs) : null;
  const viaRepo = c ? p.members.find((m) => m.path === c.main) : undefined;
  if (viaRepo) return viaRepo;
  throw new ProjectError("no-member", `${abs} is not a member of "${p.name}"`);
}

export function removeMember(ref: string, dir: string, opts: WriteOpts = {}): Project {
  return updateProject(ref, (p) => {
    const m = memberAt(p, dir);
    if (m.main && p.members.length > 1) throw new ProjectError("main-member", `${m.path} is the main repository; make another member main first (project set-main)`);
    if (p.members.length === 1) throw new ProjectError("main-member", `${m.path} is the project's only member; remove the project instead`);
    return withoutDefaultRepo({ ...p, members: p.members.filter((x) => x.path !== m.path) }, m.path);
  }, opts);
}

/** A default member that is no longer a member is no default. */
function withoutDefaultRepo(p: Project, gone: string): Project {
  if (p.startDefaults?.repo !== gone) return p;
  const { repo: _, ...rest } = p.startDefaults;
  return { ...p, startDefaults: rest };
}

export interface StartDefaultsPatch {
  repo?: string;
  tool?: StartTool;
  where?: StartWhere;
  model?: string;
  effort?: string;
  advisor?: string;
  account?: string;
  tree?: boolean;
  /** Alone: remove every default; with `tool`: that tool's choices only. */
  clear?: boolean;
}

function checked(re: RegExp, v: string, what: string): string {
  if (!re.test(v)) throw new ProjectError("bad-value", `${JSON.stringify(v.slice(0, 40))} is not a ${what}`);
  refuseSecrets("projects", v);
  return v;
}

/** The explicit "set as default" (2.1): the only write of a project's start defaults. */
export function setStartDefaults(ref: string, patch: StartDefaultsPatch, opts: WriteOpts = {}): Project {
  const choice = patch.model !== undefined || patch.effort !== undefined || patch.advisor !== undefined || patch.account !== undefined || patch.tree !== undefined;
  if (patch.tool !== undefined && !START_TOOLS.includes(patch.tool)) throw new ProjectError("bad-value", `the tool is one of ${START_TOOLS.join(", ")}`);
  if (patch.where !== undefined && !START_WHERE.includes(patch.where)) throw new ProjectError("bad-value", `where is one of ${START_WHERE.join(", ")}`);
  if (patch.clear) {
    if (choice || patch.repo !== undefined || patch.where !== undefined) throw new ProjectError("bad-value", "--clear takes nothing but --tool");
  } else {
    if (choice && patch.tool === undefined) throw new ProjectError("bad-value", "a model, effort, advisor, account or tree choice belongs to a tool: name it with --tool");
    if (!choice && patch.tool === undefined && patch.repo === undefined && patch.where === undefined) throw new ProjectError("bad-value", "nothing to set: give --repo, --tool, --where or --clear");
  }
  const model = patch.model !== undefined ? checked(MODEL, patch.model, "model name") : undefined;
  const effort = patch.effort !== undefined ? checked(EFFORT, patch.effort, "thinking level") : undefined;
  if (patch.advisor !== undefined && patch.tool !== undefined && !PROVIDER_CAPABILITIES[patch.tool].advisor) throw new ProjectError("bad-value", `${patch.tool} has no advisor model`);
  const advisor = patch.advisor !== undefined ? checked(MODEL, patch.advisor, "advisor model name") : undefined;
  const account = patch.account !== undefined ? checked(ACCOUNT, patch.account, "account name") : undefined;
  return updateProject(ref, (p) => {
    if (patch.clear) {
      if (patch.tool === undefined) {
        const { startDefaults: _, ...rest } = p;
        return rest;
      }
      const tools = { ...(p.startDefaults?.tools ?? {}) };
      delete tools[patch.tool];
      const left = START_TOOLS.find((t) => tools[t]);
      const { tool: _t, ...base } = p.startDefaults ?? {};
      return { ...p, startDefaults: { ...base, ...(p.startDefaults?.tool && p.startDefaults.tool !== patch.tool ? { tool: p.startDefaults.tool } : left ? { tool: left } : {}), tools } };
    }
    const cur = p.startDefaults ?? {};
    const next: StartDefaults = { ...cur };
    if (patch.repo !== undefined) next.repo = memberAt(p, patch.repo).path;
    if (patch.where !== undefined) next.where = patch.where;
    if (patch.tool !== undefined) {
      next.tool = patch.tool;
      if (choice) {
        const was = cur.tools?.[patch.tool] ?? {};
        next.tools = { ...(cur.tools ?? {}), [patch.tool]: { ...was, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(advisor !== undefined ? { advisor } : {}), ...(account !== undefined ? { account } : {}), ...(patch.tree !== undefined ? { tree: patch.tree } : {}) } };
      }
    }
    return { ...p, startDefaults: next };
  }, opts);
}

export function setMain(ref: string, dir: string, opts: WriteOpts & { startFolder?: string | null } = {}): Project {
  return updateProject(ref, (p) => {
    const m = memberAt(p, dir);
    const start = opts.startFolder === undefined ? undefined : opts.startFolder;
    if (start) {
      const inside = path.relative(m.path, path.resolve(m.path, start));
      if (inside.startsWith("..") || path.isAbsolute(inside)) throw new ProjectError("root-unavailable", `the start folder must be inside ${m.path}`);
    }
    return {
      ...p,
      members: p.members.map((x) => {
        const { startFolder: _, ...rest } = x;
        if (x.path !== m.path) return { ...rest, main: false };
        const keep = start === undefined ? x.startFolder : start ? path.relative(m.path, path.resolve(m.path, start)).split(path.sep).join("/") : undefined;
        return { ...rest, main: true, ...(keep ? { startFolder: keep } : {}) };
      }),
    };
  }, opts);
}

export function setFlag(ref: string, flag: "pinned" | "archived", on: boolean, opts: WriteOpts = {}): Project {
  return updateProject(ref, (p) => ({ ...p, [flag]: on }), opts);
}

/** Points the member at `oldPath` to `newDir` (1.4); the new folder must be a repository of the same remote. */
export function relinkMember(ref: string, oldPath: string, newDir: string, opts: WriteOpts = {}): Project {
  return updateProject(ref, (p) => {
    const old = p.members.find((m) => m.path === normalizePath(oldPath) || m.path === oldPath);
    if (!old) throw new ProjectError("no-member", `${oldPath} is not a member of "${p.name}"`);
    const next = memberFor(newDir, old.kind);
    if (old.kind === "repo" && (!old.remote || next.remote !== old.remote))
      throw new ProjectError("not-a-repo", `${next.path} is not a clone of ${old.remote ?? "the member's remote"}`);
    if (p.members.some((m) => m.path === next.path)) throw new ProjectError("duplicate-member", `${next.path} is already a member`);
    const moved = { ...p, members: p.members.map((m) => (m.path === old.path ? { ...next, main: m.main, ...(m.startFolder ? { startFolder: m.startFolder } : {}) } : m)) };
    return moved.startDefaults?.repo === old.path ? { ...moved, startDefaults: { ...moved.startDefaults, repo: next.path } } : moved;
  }, opts);
}

export function removeProject(ref: string, opts: WriteOpts = {}): Project {
  return mutateProjects((all) => {
    const p = findProject(all, ref);
    if (opts.expect !== undefined && p.revision !== opts.expect)
      throw new ProjectError("stale-revision", `project "${p.name}" changed since it was read (revision ${p.revision}, expected ${opts.expect}); nothing was removed`);
    return { projects: all.filter((x) => x.id !== p.id), result: p };
  }, opts);
}


/** Folders a scan never enters: dependencies, builds, trees. */
export const SCAN_SKIP = new Set(["node_modules", "vendor", ".git", "dist", "build", "target", ".venv", "venv", "Pods", ".worktrees", ".idea", ".vscode", ".cache", ".next"]);

export interface ScanResult {
  /** Main checkouts (a `.git` folder), sorted. */
  repos: string[];
  /** Linked worktrees (a `.git` file) passed over: their repository is listed by its main checkout. */
  worktrees: number;
  /** The cap was reached; more may exist. */
  truncated: boolean;
}

/** Main checkouts below `dir`, at most `depth` levels down and `max` of them; a repository's inside is not searched. */
export function scanForRepos(dir: string, opts: { depth?: number; max?: number } = {}): ScanResult {
  const depth = opts.depth ?? 3;
  const max = opts.max ?? 100;
  const repos: string[] = [];
  let worktrees = 0;
  let truncated = false;
  let level: string[] = [path.resolve(dir)];
  for (let d = 0; d <= depth && level.length && !truncated; d++) {
    const next: string[] = [];
    for (const folder of level) {
      let git: fs.Stats | null = null;
      try {
        git = fs.lstatSync(path.join(folder, ".git"));
      } catch {
        git = null;
      }
      if (git && d > 0) {
        if (git.isDirectory()) {
          if (repos.length >= max) {
            truncated = true;
            break;
          }
          repos.push(normalizePath(folder));
        } else worktrees++;
        continue;
      }
      if (git && d === 0) {
        if (git.isDirectory()) repos.push(normalizePath(folder));
        else worktrees++;
        return { repos, worktrees, truncated };
      }
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory() && !SCAN_SKIP.has(e.name) && !e.name.startsWith(".")) next.push(path.join(folder, e.name));
    }
    level = next.sort();
  }
  return { repos: repos.sort(), worktrees, truncated };
}


export interface RelinkOffer {
  /** The member whose folder is gone. */
  member: string;
  remote: string;
  /** Repositories of the same remote found near the project's folders; two clones are two candidates. */
  candidates: string[];
}

/** For every repository member whose folder is gone: clones of its remote beside the project's folders (and in `extraRoots`). */
export function relinkOffers(p: Project, extraRoots: readonly string[] = [], remoteOf: (dir: string) => string | null = (d) => checkoutOf(d)?.remote ?? null): RelinkOffer[] {
  const gone = p.members.filter((m) => m.kind === "repo" && m.remote && !fs.existsSync(m.path));
  if (!gone.length) return [];
  const roots = [...new Set([...p.members.map((m) => path.dirname(m.path)), ...extraRoots])].filter((r) => fs.existsSync(r));
  const members = new Set(p.members.map((m) => m.path));
  const found = new Map<string, string | null>();
  for (const r of roots) for (const repo of scanForRepos(r, { depth: 2 }).repos) if (!members.has(repo) && !found.has(repo)) found.set(repo, remoteOf(repo));
  return gone.map((m) => ({ member: m.path, remote: m.remote!, candidates: [...found].filter(([, rem]) => rem === m.remote).map(([dir]) => dir).sort() }));
}

/** A stable version of a set of strings, for a Needs-you item that "Later" hides until it changes. */
export function setVersion(parts: readonly string[]): string {
  return crypto.createHash("sha256").update([...parts].sort().join("\n")).digest("hex").slice(0, 16);
}

export const RELINK_SUBJECT = "project-relink:";

/**
 * Needs you › System: a moved clone found by its remote, offered once per set of
 * candidates (J16). Only a member with exactly one clone in reach is offered; two
 * clones of one remote are never picked between here (`project show` lists both).
 */
export function relinkCandidates(projects: readonly Project[], offersOf: (p: Project) => RelinkOffer[] = (p) => relinkOffers(p)): Candidate[] {
  const out: Candidate[] = [];
  for (const p of projects) {
    if (p.archived) continue;
    const offers = offersOf(p).filter((o) => o.candidates.length === 1);
    if (!offers.length) continue;
    const version = relinkVersion(offers);
    out.push({
      kind: "update",
      subject: `${RELINK_SUBJECT}${p.id}`,
      who: p.name,
      what: offers.length === 1 ? `${path.basename(offers[0]!.member)} moved: a clone of ${offers[0]!.remote} was found` : `${offers.length} members moved: clones of their remotes were found`,
      detail: `${offers.map((o) => `${o.member} → ${o.candidates[0]}`).join(" · ")} · agent-nexus project relink ${p.id} --auto --expect ${version}`,
      since: new Date(0).toISOString(),
      version,
      verb: "Re-link",
    });
  }
  return out;
}

/** The version of the one-candidate offers: what `relink --auto --expect` checks before it writes. */
export function relinkVersion(offers: readonly RelinkOffer[]): string {
  return setVersion(offers.filter((o) => o.candidates.length === 1).map((o) => `${o.member}\t${o.candidates[0]}`));
}
