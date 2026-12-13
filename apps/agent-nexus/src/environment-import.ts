/**
 * An environment repository as a project (road-to-an-environment-repository-per-project 4.1).
 *
 * The repository's `agent-environment.yml` is Agent Environment's; Nexus never parses it. Its
 * members come from `agent-environment project --json` through the bridge (src/environment.ts),
 * and the shared part — which members the project has — is edited in that file by
 * `agent-environment project init --update`, as a change the person commits there. What stays in
 * projects.json is personal: the project's name, pins, order, start defaults, and the link.
 *
 * Here only two cheap reads happen without the bridge: finding the repository above a member (a
 * file with a top-level `project:` mapping) and its version (the file's bytes, the same version
 * `project init --update` shows), so the Needs-you offer costs no process.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { Candidate } from "./attention.js";
import { callEnvironment, ENVIRONMENT_INSTALL, environmentArgs, type EnvironmentDeps } from "./environment.js";
import { normalizePath } from "./mappings.js";
import { printable } from "./vendor/harness/later.js";
import { findProject, linkEnvironment, memberFor, ProjectError, readProjects, type Project, type WriteOpts } from "./projects.js";

export const ENVIRONMENT_FILE = "agent-environment.yml";
export const PROJECT_ENVIRONMENT = "project-environment:";
/** Larger than any hand-written project file; a bigger one is not read for the offer. */
const OFFER_READ_CAP = 256 * 1024;

/** A top-level `project:` with nothing after it on the line: a section (a flat manifest's `project: <id>` is a name). */
const SECTION = /^project:[ \t]*(?:#.*)?\r?$/m;

function fileText(file: string): string | null {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > OFFER_READ_CAP) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** The nearest folder above `dir` whose agent-environment.yml has a project section; null when none. */
export function environmentRepositoryAbove(dir: string): string | null {
  let d = path.dirname(path.resolve(dir));
  for (;;) {
    const text = fileText(path.join(d, ENVIRONMENT_FILE));
    if (text !== null && SECTION.test(text)) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

/** The file's version: the first 16 hex characters of its bytes' SHA-256, as `project init --update` shows it. */
export function environmentVersion(repository: string): string | null {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(repository, ENVIRONMENT_FILE));
  } catch {
    return null;
  }
  return crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/**
 * Needs you › System: a stored project whose main member lies in an environment repository it is
 * not linked to yet. "Import" acts at the version shown; "Later" hides it until the file changes.
 */
export function environmentCandidates(projects: readonly Project[], above: (dir: string) => string | null = environmentRepositoryAbove): Candidate[] {
  const out: Candidate[] = [];
  for (const p of projects) {
    if (p.archived || p.environment) continue;
    const main = p.members.find((m) => m.main);
    if (!main || main.kind !== "repo") continue;
    const repo = above(main.path);
    const version = repo ? environmentVersion(repo) : null;
    if (!repo || !version) continue;
    out.push({
      kind: "update",
      subject: `${PROJECT_ENVIRONMENT}${p.id}`,
      who: p.name,
      what: `lies in the environment repository ${path.basename(repo)}: import its members`,
      detail: `${repo} · agent-nexus project import-environment --project ${p.id} --expect ${version}`,
      since: new Date(0).toISOString(),
      version,
      verb: "Import",
    });
  }
  return out;
}

export interface EnvironmentMember {
  name: string;
  path: string;
  dir: string;
  main: boolean;
  state: string;
}

export interface EnvironmentView {
  repository: string;
  name: string;
  main: string | null;
  members: EnvironmentMember[];
}

/**
 * Agent Environment's refusal of a repository whose folder is not the one it pinned (environment-repository 5.5a), as
 * its own error: the product's message with the two commands that resolve it (both a person's act there), or null for
 * any other answer.
 */
export function pinMismatch(json: Record<string, unknown>, after = ""): ProjectError | null {
  const e = json.error as { code?: unknown; message?: unknown; repin?: unknown; unpin?: unknown } | undefined;
  if (!e || e.code !== "root-pin-mismatch") return null;
  const text = (v: unknown) => (typeof v === "string" ? printable(v, Number.POSITIVE_INFINITY) : "");
  const ways = [text(e.repin) && `if you moved or replaced it yourself, run ${text(e.repin)}`, text(e.unpin) && `to drop the pin: ${text(e.unpin)}`].filter(Boolean).join("; ");
  return new ProjectError("environment-pin-mismatch", `agent-environment refused: ${text(e.message)}${ways ? ` (${ways})` : ""}${after}`);
}

function reply(args: string[], cwd: string, deps: EnvironmentDeps): Record<string, unknown> {
  const r = callEnvironment(args, { ...deps, cwd });
  if (r.kind === "absent") throw new ProjectError("environment-absent", `agent-environment is not installed; it reads the environment repository. Install it: ${ENVIRONMENT_INSTALL}`);
  if (r.kind === "unavailable") throw new ProjectError("environment-refused", `agent-environment did not answer (${r.reason}); nothing was written`);
  if (r.exit !== 0) {
    const pinned = pinMismatch(r.json, "; nothing was written");
    if (pinned) throw pinned;
    const e = r.json.error as { message?: unknown } | undefined;
    throw new ProjectError("environment-refused", `agent-environment refused: ${typeof e?.message === "string" ? e.message : `exit ${r.exit}`}; nothing was written`);
  }
  return r.json;
}

/** `agent-environment project --dir <dir> --json`: the repository and its members, from its own reader. */
export function readEnvironment(dir: string, deps: EnvironmentDeps = {}): EnvironmentView {
  const j = reply(environmentArgs("project", [], { dir }), dir, deps);
  const members = Array.isArray(j.members) ? j.members : [];
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    repository: str(j.repository),
    name: str(j.name),
    main: typeof j.main === "string" ? j.main : null,
    members: members
      .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
      .map((m) => ({ name: str(m.name), path: str(m.path), dir: str(m.dir), main: m.main === true, state: str(m.state) }))
      .filter((m) => m.name && m.dir),
  };
}

export interface ImportResult {
  ok: true;
  written: boolean;
  repository: string;
  project: Project;
  /** Member paths added to the project. */
  added: string[];
  /** Members the file lists that are not checked out (`agent-nexus project setup` clones them). */
  missing: { name: string; path: string; state: string }[];
}

/**
 * Import an environment repository: `dir` (the repository or a folder in it), or the one above the
 * main member of `project`. Into `project`, else the project already linked to it, else a new one.
 * `expect` is the version a Needs-you offer showed; a file changed since is refused.
 */
export function importEnvironment(input: { dir?: string; project?: string; expect?: string; name?: string }, opts: WriteOpts & { deps?: EnvironmentDeps } = {}): ImportResult {
  const projects = readProjects(opts.file).projects;
  const into = input.project !== undefined ? findProject(projects, input.project) : null;
  let start = input.dir !== undefined ? path.resolve(input.dir) : null;
  if (start === null) {
    if (!into) throw new ProjectError("no-environment", "name the environment repository's folder, or a project with --project");
    const main = into.members.find((m) => m.main);
    start = into.environment ?? (main ? environmentRepositoryAbove(main.path) : null);
    if (start === null) throw new ProjectError("no-environment", `"${into.name}" lies in no environment repository (no ${ENVIRONMENT_FILE} with a project section above its main member)`);
  }
  const v = readEnvironment(start, opts.deps ?? {});
  const repository = normalizePath(v.repository);
  if (input.expect !== undefined && environmentVersion(repository) !== input.expect)
    throw new ProjectError("changed", `${path.join(repository, ENVIRONMENT_FILE)} changed since the offer was shown; nothing was written`);
  const present = v.members.filter((m) => m.state === "present");
  const missing = v.members.filter((m) => m.state !== "present").map((m) => ({ name: m.name, path: m.path, state: m.state }));
  const target = into ?? projects.find((p) => p.environment === repository) ?? null;
  if (!present.length && !target) throw new ProjectError("no-member", `no member of ${repository} is checked out; clone them first: agent-nexus project setup ${repository}`);

  if (target) {
    const have = new Set(target.members.map((m) => m.path));
    const fresh = present.map((m) => m.dir).filter((d) => !have.has(memberFor(d).path));
    if (!fresh.length && target.environment === repository) return { ok: true, written: false, repository, project: target, added: [], missing };
    const r = linkEnvironment(target.id, repository, fresh, opts);
    return { ok: true, written: true, repository, project: r.project, added: r.added, missing };
  }
  const main = present.find((m) => m.main) ?? present[0]!;
  const r = linkEnvironment(null, repository, [main.dir, ...present.filter((m) => m !== main).map((m) => m.dir)], { ...opts, name: input.name ?? v.name, main: main.dir });
  return { ok: true, written: true, repository, project: r.project, added: r.added, missing };
}

export interface ShareResult {
  ok: true;
  repository: string;
  written: boolean;
  version: string | null;
  changes: unknown[];
  yaml: string | null;
}

/** A member name agent-environment accepts, from the folder's name (as `project init` derives it). */
const memberName = (dir: string) => path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, "-");

/**
 * The shared part edited where it lives: the project's repository members below its environment
 * repository that the file does not list go to `agent-environment project init --update`, which
 * shows the change; with `write` it writes it at the version shown. The file is left uncommitted.
 */
export function shareEnvironment(ref: string, input: { write: boolean; expect?: string }, opts: { file?: string; deps?: EnvironmentDeps } = {}): ShareResult {
  const p = findProject(readProjects(opts.file).projects, ref);
  if (!p.environment) throw new ProjectError("no-environment", `"${p.name}" was not imported from an environment repository; import it first: agent-nexus project import-environment --project ${p.id}`);
  if (input.write && input.expect === undefined) throw new ProjectError("bad-value", "--write writes what was shown: pass --expect VERSION from the shown change");
  const deps = opts.deps ?? {};
  const v = readEnvironment(p.environment, deps);
  const repository = normalizePath(v.repository);
  const listed = new Set(v.members.map((m) => normalizePath(m.dir)));
  const real = (dir: string): string | null => {
    try {
      return fs.realpathSync.native(dir);
    } catch {
      return null;
    }
  };
  const repoReal = real(repository) ?? repository;
  // By real path: a link inside the repository to a checkout elsewhere is not inside it (setup could not place it).
  const inside = (dir: string) => {
    const r = real(dir);
    if (r === null) return false;
    const rel = path.relative(repoReal, r);
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const share = p.members.filter((m) => m.kind === "repo" && inside(m.path) && !listed.has(m.path));
  if (!share.length) return { ok: true, repository, written: false, version: environmentVersion(repository), changes: [], yaml: null };
  const values: Record<string, string | string[]> = { into: repository };
  if (input.expect !== undefined) values.expect = input.expect;
  values.repo = share.map((m) => `${memberName(m.path)}=${m.path}`);
  const j = reply(environmentArgs("project", ["init"], values, input.write ? ["update", "write"] : ["update"]), repository, deps);
  return {
    ok: true,
    repository,
    written: j.written === true,
    version: typeof j.version === "string" ? j.version : null,
    changes: Array.isArray(j.changes) ? j.changes : [],
    yaml: typeof j.yaml === "string" ? j.yaml : null,
  };
}
