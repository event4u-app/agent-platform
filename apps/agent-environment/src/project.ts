// The environment repository's reader (environment-repository roadmap 1.2): from any folder, walk
// upward past member repositories to the first agent-environment.yml with a project section,
// validate it, and list the members with what is on disk. Reads only; starts no process.
import * as fs from "node:fs";
import * as path from "node:path";
import { isMap, isScalar, parseDocument } from "yaml";

import { notFound, refused } from "./errors.js";
import { type Env, exists, realOrPlanned } from "./home.js";
import { MANIFEST_FILE, type ManifestError, parseProjectFile, type Project, type ProjectFile } from "./manifest.js";
import { identityAt, type Identity, pinCheck, type RootPin } from "./root-pin.js";

export interface EnvironmentRepository {
  /** The repository's real folder. */
  readonly dir: string;
  readonly file: string;
  readonly name: string;
  readonly project: Project;
  readonly parsed: ProjectFile;
  /** Its pin on this machine (roadmap 5.5a), or null: never pinned, or read without the home's pins. */
  readonly pin: RootPin | null;
  /** The folder's device and inode when it was read (null: no stable identity), so a registration pins what was read. */
  readonly identity: Identity | null;
}

/** What is on disk at a member's path; the reader starts no process, so a dirty tree is setup's to find. */
export type MemberState = "present" | "missing" | "not-a-repository" | "not-a-folder" | "outside";

export interface MemberView {
  readonly name: string;
  readonly path: string;
  readonly dir: string;
  readonly remote: string | null;
  readonly branch: string | null;
  readonly role: string | null;
  readonly optional: boolean;
  readonly main: boolean;
  readonly state: MemberState;
}

export interface ModuleView {
  readonly member: string;
  readonly path: string;
  readonly dir: string;
  /** Where its agents folder lands in the environment repository (roadmap § Mapping). */
  readonly agents: string;
}

export interface ProjectView {
  readonly repository: string;
  readonly file: string;
  readonly name: string;
  /** The file has an environment section, so plan and doctor read it. */
  readonly environment: boolean;
  readonly main: string | null;
  /** The member the starting folder lies in, or null. */
  readonly here: string | null;
  readonly members: readonly MemberView[];
  readonly modules: readonly ModuleView[];
  /** The repository's pin (device and inode, roadmap 5.5a), or null; a caller acting on the folder later checks it again. */
  readonly pin: { dir: string; dev: string; ino: string; at: string } | null;
}

/** `b` is `a` or below it. */
export function within(a: string, b: string): boolean {
  const rel = path.relative(a, b);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Whether `file` has a top-level project section: a `project` that is a mapping (a flat
 * manifest's `project: <id>` is a name, not a section). A file that does not parse stops
 * the walk: it might be the one.
 */
function hasProjectSection(file: string): boolean {
  const doc = parseDocument(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"), { prettyErrors: false });
  if (doc.errors.length) throw refused(`${file} does not parse (${(doc.errors[0] as Error).message.split("\n")[0]}); fix it before anything below it is read`, { file });
  const top = doc.contents;
  return isMap(top) && top.items.some((pair) => isScalar(pair.key) && pair.key.value === "project" && isMap(pair.value));
}

function errorList(file: string, errors: readonly ManifestError[]): string {
  return errors.map((e) => `  ${path.basename(file)}:${e.line}${e.key ? ` ${e.key}` : ""}: ${e.message}`).join("\n");
}

/**
 * The environment repository `start` lies in: the nearest folder upward whose
 * agent-environment.yml has a project section, past any member's `.git`. Null
 * when there is none. Refused (exit 2) when that repository lies inside another
 * one, or when its file is invalid. With `pins` (the home's environment), a repository pinned on this
 * machine whose folder is not the pinned one any more is refused before its file is read (root-pin.ts);
 * null reads without the pins (tests of the walk, and `project pin` itself).
 */
export function findEnvironmentRepository(start: string, pins: Env | null): EnvironmentRepository | null {
  const abs = path.resolve(start);
  // Pinned paths on the way, as spelled, before anything is read there (also before a missing start is reported).
  const check = pins === null ? null : pinCheck(pins);
  check?.spelled(abs);
  if (!exists(abs)) throw notFound(`${abs} does not exist`);
  let dir = fs.realpathSync.native(abs);
  if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  let found: string | null = null;
  for (let d = dir; ; d = path.dirname(d)) {
    const f = path.join(d, MANIFEST_FILE);
    check?.candidate(d);
    if (exists(f) && fs.statSync(f).isFile() && hasProjectSection(f)) {
      if (found !== null) throw refused(`the environment repository ${found} lies inside another one, ${d}; one project has one environment repository, so neither is read`, { file: path.join(found, MANIFEST_FILE), outer: f });
      found = d;
    }
    if (path.dirname(d) === d) break;
  }
  if (found === null) return null;
  const pin = check === null ? null : check.found(found);
  const identity = identityAt(found);
  const file = path.join(found, MANIFEST_FILE);
  const { file: parsed, errors } = parseProjectFile(fs.readFileSync(file, "utf8"), found);
  if (!parsed || !parsed.project) throw refused(`${file} is no valid project file:\n${errorList(file, errors)}`, { file, errors });
  return { dir: found, file, name: parsed.name, project: parsed.project, parsed, pin, identity };
}

function memberState(repo: string, dir: string): MemberState {
  if (!within(repo, dir) || path.relative(repo, dir) === "") return "outside";
  const real = realOrPlanned(dir);
  if (real === null || !within(repo, real)) return "outside";
  if (!exists(dir)) return "missing";
  if (!fs.statSync(dir).isDirectory()) return "not-a-folder";
  return exists(path.join(dir, ".git")) ? "present" : "not-a-repository";
}

/** The view `agent-environment project` shows: the repository, its members with their state, its modules. */
export function projectView(repo: EnvironmentRepository, start: string): ProjectView {
  const p = repo.project;
  const startReal = realOrPlanned(path.resolve(start)) ?? path.resolve(start);
  const members: MemberView[] = Object.entries(p.members).map(([name, m]) => {
    const dir = path.join(repo.dir, ...m.path.split("/"));
    return {
      name,
      path: m.path,
      dir,
      remote: m.remote ?? null,
      branch: m.branch ?? null,
      role: m.role ?? null,
      optional: m.optional,
      main: p.main === name,
      state: memberState(repo.dir, dir),
    };
  });
  const here = members.find((m) => m.state !== "outside" && within(realOrPlanned(m.dir) ?? m.dir, startReal))?.name ?? null;
  const modules: ModuleView[] = p.modules.map((mod) => ({
    member: mod.member,
    path: mod.path,
    dir: path.join(repo.dir, ...(p.members[mod.member] as { path: string }).path.split("/"), ...mod.path.split("/")),
    agents: `agents/${mod.member}/${mod.path}`,
  }));
  return { repository: repo.dir, file: repo.file, name: repo.name, environment: repo.parsed.environment !== undefined, main: p.main ?? null, here, members, modules, pin: repo.pin ? { ...repo.pin } : null };
}

/** The environment repository of `start` and its view; not found is exit 1. */
export function readProject(start: string, env: Env | null): ProjectView {
  const repo = findEnvironmentRepository(start, env);
  if (repo === null) throw notFound(`no environment repository above ${path.resolve(start)}: no ${MANIFEST_FILE} with a project section in it or any folder above`);
  return projectView(repo, start);
}

export function projectText(v: ProjectView): string {
  const w1 = Math.max(4, ...v.members.map((m) => m.name.length));
  const w2 = Math.max(4, ...v.members.map((m) => m.path.length));
  const out = [`${v.name}  ${v.file}${v.environment ? "" : "  (no environment section yet)"}`];
  for (const m of v.members) {
    const notes = [m.main ? "main" : "", m.optional ? "optional" : "", m.role ?? ""].filter(Boolean).join(", ");
    out.push(`  ${m.name.padEnd(w1)} ${m.path.padEnd(w2)} ${m.state}${notes ? `  (${notes})` : ""}${v.here === m.name ? "  <- here" : ""}`);
  }
  if (v.modules.length) {
    out.push("modules");
    for (const mod of v.modules) out.push(`  ${mod.member}:${mod.path} -> ${mod.agents}`);
  }
  out.push(v.pin ? `pinned: device ${v.pin.dev}, inode ${v.pin.ino}, since ${v.pin.at}` : "not pinned on this machine (setup or project pin pins it)");
  return `${out.join("\n")}\n`;
}
