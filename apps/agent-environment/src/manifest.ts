// agent-environment.yml: what Compose cannot say. Parsed with the `yaml`
// package, then checked field by field; an unknown key is refused so a typo
// never silently means "default".
import * as fs from "node:fs";
import * as path from "node:path";

import { parse as parseYaml } from "yaml";

import { EnvError, refused, usage } from "./errors.js";
import { isProjectFileData, type ManifestError, type Project, readProjectSections, SCHEMA } from "./project-file.js";

export { type ManifestError, type Member, type ModuleRef, portableSegment, type Project, remoteProblem, WINDOWS_DEVICE } from "./project-file.js";

export const MANIFEST_NAME = "agent-environment.yml";
/** The same name, as the environment-repository code spells it. */
export const MANIFEST_FILE = MANIFEST_NAME;
export const MANIFEST_VERSION = 1;

export type ClockName = "lifetime" | "retention" | "share";
export const CLOCK_NAMES: readonly ClockName[] = ["lifetime", "retention", "share"];

export interface Repository {
  /** Absolute path of the main checkout. */
  path: string;
  main: boolean;
  /** required (default): a start without its tree is refused; dependency: may run from the main checkout. */
  role: RepositoryRole;
}

export type RepositoryRole = "required" | "dependency";
export const REPOSITORY_ROLES: readonly RepositoryRole[] = ["required", "dependency"];

export type Delivery = { kind: "environment" } | { kind: "file"; path: string };

export interface EnvSpec {
  /** The repository whose tree holds the template and receives a file delivery; null: the manifest's folder. */
  repository: string | null;
  template: string | null;
  values: Record<string, string>;
  /** Keys read from the main checkout's .env by this process only (D9). */
  secrets: string[];
  deliver: Delivery;
}

export interface Route {
  path: string;
  service: string;
  port: number;
  strip: boolean;
}

/** A check the project names (road-to-an-environment-that-says-what-it-runs 2.1): what a route must answer for the environment to count as verified. */
export interface Check {
  path: string;
  /** HTTP status codes that pass; a redirect passes only when its status is listed (and `location` matches when given). */
  status: number[];
  /** Text the answer's body must contain (a marker the right service prints), null: not checked. */
  text: string | null;
  /** For a listed redirect: the Location it must point to (a prefix, path or URL), null: any. */
  location: string | null;
  timeoutSec: number;
  /** A required check that fails makes the environment degraded; an optional one is shown only. */
  required: boolean;
}

export interface GatewaySpec {
  image: string;
  routes: Route[];
}

export type DbEngine = "postgres" | "mysql" | "mariadb";

/** How a MySQL-family database is copied from its template (roadmap 7.2). */
export type CopyStrategy = "server-side" | "dump";

export interface DataServer {
  engine: DbEngine;
  /** The running server container every environment's database lives in; it joins each environment's networks. */
  container: string;
  user: string;
  /** A key of the compose repository's main .env holding the server password. */
  passwordSecret: string | null;
  template: string;
  /** MySQL and MariaDB only: CREATE TABLE … LIKE + INSERT … SELECT (default), or dump into restore. */
  copy: CopyStrategy;
}

/** Roadmap 7.1: the template built from the project's seed, keyed by the content of its inputs. */
export interface TemplateSpec {
  /** The repository whose folder holds the inputs; null: the compose repository's. */
  repository: string | null;
  /** Files and folders whose content is the key (seeders, migrations, schema). */
  inputs: string[];
  /** A one-off container of the environment's model fills the empty template database. */
  build: { service: string; command: string[]; databaseKey: string };
}

export interface DatabaseSpec {
  name: string;
  /** A service of the project's Compose files this database stands in for; it is left out. */
  replaces: string | null;
}

export interface Link {
  from: string;
  to: string;
  probe: string[];
  timeoutSec: number;
}

/** service → KEY → value: what a dependent part sees in one state of a switch. */
export type Meaning = Record<string, Record<string, string>>;

/**
 * A part that can be switched (roadmap 6.1–6.3). `switch`: on|off. `stack`, a
 * part with its own stack: off|shared|own. `dev`, a dev server: built|watch,
 * chosen by whether the tree changed `paths`.
 */
export interface SwitchSpec {
  kind: "switch" | "stack" | "dev";
  /** The value at the first start; a dev server's is decided from the tree. */
  default: string;
  values: readonly string[];
  /** Compose services that run only in the engaged state (on, own, watch). */
  services: string[];
  /** state → what each dependent part sees in it. */
  meanings: Record<string, Meaning>;
  /** stack, shared: running containers of the main stack that join the environment's networks. */
  containers: string[];
  /** Switches that must be engaged while this one is. */
  requires: string[];
  /** dev: the repository whose tree is compared, and the front-end paths in it. */
  repository: string | null;
  paths: string[];
  /** dev: a path behind the gateway where the built assets say which commit and time they were built from (1.4); null: not read. */
  marker?: string | null;
}

export const ENGAGED: Readonly<Record<SwitchSpec["kind"], readonly string[]>> = { switch: ["on"], stack: ["shared", "own"], dev: ["watch"] };
/** The state in which a switch's own services run. */
export const RUNS: Readonly<Record<SwitchSpec["kind"], string>> = { switch: "on", stack: "own", dev: "watch" };

export type PackageManager = "npm" | "pnpm" | "yarn" | "composer";
export const MANAGERS: readonly PackageManager[] = ["npm", "pnpm", "yarn", "composer"];

/** Roadmap 6.4: a service installs its own dependencies into a volume of this environment. */
export interface DependencySpec {
  manager: PackageManager;
  /** Where the installed dependencies live in the container (node_modules, vendor). */
  path: string;
}

/** Roadmap 7.3 and 7.4: queues, mail and outbound effects. */
export interface EffectsSpec {
  queues: { servers: string[]; prefix: Record<string, string[]> };
  mail: { catcher: { service: string; port: number } | null; values: Meaning; off: Meaning } | null;
  outbound: { catcher: { service: string; url: string } | null; keys: Record<string, Record<string, "catcher" | "block">> };
}

export type DataClass = "synthetic" | "real";

export interface Manifest {
  version: number;
  file: string;
  dir: string;
  project: string;
  repositories: Record<string, Repository>;
  compose: { repository: string | null; files: string[]; env: EnvSpec | null };
  gateway: GatewaySpec;
  env: Record<string, EnvSpec>;
  /** `class`: synthetic or real, the record's data class derives from it (roadmap 7.5, 8.2); null when the manifest does not say. */
  data: { server: DataServer | null; databases: DatabaseSpec[]; caches: string[]; template: TemplateSpec | null; class: DataClass | null };
  links: Link[];
  /** The project's own checks (2.1); empty: none, the status says "not checked". */
  checks: Check[];
  switches: Record<string, SwitchSpec>;
  dependencies: Record<string, DependencySpec>;
  effects: EffectsSpec;
  lifetime: Partial<Record<ClockName, string>>;
  /** lifetime.maximum: the longest one run may last (a duration); extending past it is a person's act. */
  lifetimeMaximum: string | null;
  forbiddenHosts: string[];
  /** Keys that switch a service's debug pages on; a share warns while one is on (roadmap 8.4). */
  debugKeys: string[];
  /** The project section when the manifest is an environment repository's file (environment-repository roadmap 1.1), else null. */
  projectSection: Project | null;
}

export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DB_NAME = /^[a-z][a-z0-9_]{0,30}$/;
const ROUTE = /^\/[A-Za-z0-9._~\/-]*$/;
/** A duration (30m, 8h, 7d), the word never, or an ISO point in time. */
export const CLOCK_VALUE = /^(never|\d+(m|h|d)|\d{4}-\d{2}-\d{2}T[0-9:.]+Z)$/;

type Obj = Record<string, unknown>;

function durationMs(v: string): number | null {
  const m = /^(\d+)(m|h|d)$/.exec(v);
  return m ? Number(m[1]) * (m[2] === "m" ? 60_000 : m[2] === "h" ? 3_600_000 : 86_400_000) : null;
}

class Reader {
  /** `prefix` names the section a key sits in (`environment.` inside a project file). */
  constructor(
    readonly file: string,
    readonly prefix = "",
  ) {}
  bad(where: string, what: string): never {
    throw refused(`${this.file}: ${where === "manifest" && this.prefix ? this.prefix.slice(0, -1) : `${this.prefix}${where}`}: ${what}`);
  }
  obj(v: unknown, where: string, keys: readonly string[]): Obj {
    if (v === undefined || v === null) return {};
    if (typeof v !== "object" || Array.isArray(v)) this.bad(where, "expected a mapping");
    for (const k of Object.keys(v as Obj)) if (!keys.includes(k)) this.bad(where, `unknown key ${JSON.stringify(k)} (known: ${keys.join(", ")})`);
    return v as Obj;
  }
  map(v: unknown, where: string): Obj {
    if (v === undefined || v === null) return {};
    if (typeof v !== "object" || Array.isArray(v)) this.bad(where, "expected a mapping");
    return v as Obj;
  }
  str(v: unknown, where: string, re?: RegExp): string {
    if (typeof v === "number") v = String(v);
    if (typeof v !== "string" || v === "") this.bad(where, "expected a text value");
    if (re && !re.test(v as string)) this.bad(where, `${JSON.stringify(v)} does not match ${re}`);
    return v as string;
  }
  optStr(v: unknown, where: string, re?: RegExp): string | null {
    return v === undefined || v === null ? null : this.str(v, where, re);
  }
  list(v: unknown, where: string): unknown[] {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) this.bad(where, "expected a list");
    return v as unknown[];
  }
  bool(v: unknown, where: string, dflt: boolean): boolean {
    if (v === undefined || v === null) return dflt;
    if (typeof v !== "boolean") this.bad(where, "expected true or false");
    return v as boolean;
  }
  port(v: unknown, where: string): number {
    const n = typeof v === "string" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 65535) this.bad(where, "expected a port, 1 to 65535");
    return n as number;
  }
}

function envSpec(r: Reader, v: unknown, where: string): EnvSpec {
  const o = r.obj(v, where, ["repository", "template", "values", "secrets", "deliver"]);
  const values: Record<string, string> = {};
  for (const [k, val] of Object.entries(r.map(o.values, `${where}.values`))) {
    if (!ENV_KEY.test(k)) r.bad(`${where}.values`, `${JSON.stringify(k)} is no variable name`);
    if (typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean") r.bad(`${where}.values.${k}`, "expected a text value");
    values[k] = String(val);
  }
  const secrets = r.list(o.secrets, `${where}.secrets`).map((s, i) => r.str(s, `${where}.secrets[${i}]`, ENV_KEY));
  for (const s of secrets) if (s in values) r.bad(`${where}.secrets`, `${s} is also given in values`);
  let deliver: Delivery = { kind: "environment" };
  if (o.deliver !== undefined && o.deliver !== null && o.deliver !== "environment") {
    const d = r.obj(o.deliver, `${where}.deliver`, ["file"]);
    const file = r.str(d.file, `${where}.deliver.file`);
    if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) r.bad(`${where}.deliver.file`, "a path inside the repository's tree, without ..");
    // A file in a tree is a file an agent reads; a secret goes only into the container environment.
    if (secrets.length) r.bad(`${where}.deliver`, "a file delivery carries no secrets; deliver them as environment");
    deliver = { kind: "file", path: file };
  }
  return {
    repository: r.optStr(o.repository, `${where}.repository`, NAME),
    template: r.optStr(o.template, `${where}.template`),
    values,
    secrets,
    deliver,
  };
}

/** Parses and checks a manifest's text; `file` is its absolute path. */
function noEmptySegment(r: Reader, p: string, where: string): string {
  if (p.includes("//")) r.bad(where, "a path without an empty segment (//)");
  return p;
}

export function parseManifest(text: string, file: string): Manifest {
  let doc: unknown;
  try {
    doc = parseYaml(text, { prettyErrors: true });
  } catch (e) {
    throw refused(`${file}: not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  if (!isProjectFileData(doc)) return parseFlat(doc, file, new Reader(file), null);
  const { file: pf, errors } = parseProjectFile(text, path.dirname(file), file);
  if (!pf) throw refused(`${file}: not a valid environment repository file:\n${errors.map((e) => `  ${e.line ? `line ${e.line}: ` : ""}${e.key ? `${e.key}: ` : ""}${e.message}`).join("\n")}`, { file, errors });
  if (!pf.environment) throw refused(`${file} has only a project section (the members of an environment repository); plan, up and doctor need its environment section, which agent-environment init proposes`, { file });
  return pf.environment;
}

/** Whether `file` is an environment repository's file with a project section and no environment section yet. */
export function projectOnly(file: string): boolean {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return false;
  }
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch {
    return false;
  }
  if (!isProjectFileData(doc)) return false;
  const { file: pf } = parseProjectFile(text, path.dirname(file), file);
  return pf !== null && pf.project !== undefined && pf.environment === undefined;
}

/** A project file (environment-repository roadmap 1.1): `schema`, `name`, a project section, an environment section, or both. */
export interface ProjectFile {
  readonly schema: 1;
  readonly name: string;
  readonly dir: string;
  readonly project?: Project;
  /** The environment section read as this product's manifest (its keys are the flat manifest's but version and project). */
  readonly environment?: Manifest;
}

/**
 * Parses a project file read from `dir`; never throws on bad input: every problem is an
 * error entry. The environment section holds the keys of the flat manifest except
 * `version` and `project` (the file's `schema` and `name` stand for them); without its
 * own `repositories` it takes the project's members, the main member as main.
 */
export function parseProjectFile(text: string, dir: string, file = path.join(dir, MANIFEST_NAME)): { file: ProjectFile | null; errors: ManifestError[] } {
  const s = readProjectSections(text, dir);
  const errors = [...s.errors];
  let environment: Manifest | undefined;
  if (s.environment !== undefined && s.name !== undefined && errors.length === 0) {
    const env = s.environment;
    for (const k of ["version", "project"]) if (k in env) errors.push({ key: `environment.${k}`, line: s.environmentLine, message: `the environment section takes no ${k}; the file's ${k === "version" ? "schema" : "name"} stands for it` });
    if (errors.length === 0) {
      const flat: Record<string, unknown> = { version: MANIFEST_VERSION, project: s.name, ...env };
      if (env.repositories === undefined && s.project) {
        const repos: Record<string, unknown> = {};
        for (const [m, member] of Object.entries(s.project.members)) repos[m] = { path: member.path, main: m === s.project.main };
        flat.repositories = repos;
      }
      try {
        environment = parseFlat(flat, file, new Reader(file, "environment."), s.project ?? null);
      } catch (e) {
        if (!(e instanceof EnvError)) throw e;
        errors.push({ key: "environment", line: s.environmentLine, message: e.message.startsWith(`${file}: `) ? e.message.slice(file.length + 2) : e.message });
      }
    }
  }
  if (errors.length || s.name === undefined) return { file: null, errors };
  return { file: { schema: SCHEMA, name: s.name, dir, ...(s.project ? { project: s.project } : {}), ...(environment ? { environment } : {}) }, errors: [] };
}

function parseFlat(doc: unknown, file: string, r: Reader, projectSection: Project | null): Manifest {
  const top = r.obj(doc, "manifest", ["version", "project", "repositories", "compose", "gateway", "env", "data", "links", "checks", "switches", "dev_servers", "dependencies", "queues", "mail", "outbound", "lifetime", "forbidden_hosts", "debug_keys"]);
  if (top.version !== MANIFEST_VERSION) r.bad("version", `expected ${MANIFEST_VERSION}; this agent-environment reads manifest version ${MANIFEST_VERSION}`);
  const dir = path.dirname(file);
  const project = r.str(top.project, "project", PROJECT_ID);

  const repositories: Record<string, Repository> = {};
  for (const [k, v] of Object.entries(r.map(top.repositories, "repositories"))) {
    if (!NAME.test(k)) r.bad("repositories", `${JSON.stringify(k)} is no repository name`);
    const o = r.obj(v, `repositories.${k}`, ["path", "main", "role"]);
    const role = o.role === undefined ? "required" : r.str(o.role, `repositories.${k}.role`);
    if (!(REPOSITORY_ROLES as readonly string[]).includes(role)) r.bad(`repositories.${k}.role`, `required or dependency, not ${JSON.stringify(role)}`);
    repositories[k] = { path: path.resolve(dir, r.str(o.path, `repositories.${k}.path`)), main: r.bool(o.main, `repositories.${k}.main`, false), role: role as RepositoryRole };
  }
  if (Object.keys(repositories).length === 0) repositories.main = { path: dir, main: true, role: "required" };
  const mains = Object.entries(repositories).filter(([, v]) => v.main);
  if (Object.keys(repositories).length === 1 && mains.length === 0) (Object.values(repositories)[0] as Repository).main = true;
  else if (mains.length !== 1) r.bad("repositories", "exactly one repository is main: true");
  const repo = (v: string | null, where: string): string | null => {
    if (v !== null && !(v in repositories)) r.bad(where, `no repository ${JSON.stringify(v)}`);
    return v;
  };

  const c = r.obj(top.compose, "compose", ["repository", "files", "env"]);
  const files = r.list(c.files, "compose.files").map((f, i) => r.str(f, `compose.files[${i}]`));
  if (!files.length) r.bad("compose.files", "name at least one Compose file");
  const compose = { repository: repo(r.optStr(c.repository, "compose.repository", NAME), "compose.repository"), files, env: c.env === undefined ? null : envSpec(r, c.env, "compose.env") };

  const g = r.obj(top.gateway, "gateway", ["image", "routes"]);
  const routes = r.list(g.routes, "gateway.routes").map((x, i) => {
    const o = r.obj(x, `gateway.routes[${i}]`, ["path", "service", "port", "strip"]);
    return { path: r.str(o.path, `gateway.routes[${i}].path`, ROUTE), service: r.str(o.service, `gateway.routes[${i}].service`, NAME), port: r.port(o.port, `gateway.routes[${i}].port`), strip: r.bool(o.strip, `gateway.routes[${i}].strip`, false) };
  });
  if (!routes.length) r.bad("gateway.routes", "name at least one route (the browser's entry)");
  const seen = new Set<string>();
  for (const rt of routes) {
    if (seen.has(rt.path)) r.bad("gateway.routes", `${rt.path} is routed twice`);
    seen.add(rt.path);
  }
  const gateway = { image: r.optStr(g.image, "gateway.image") ?? "nginx:alpine", routes };

  const env: Record<string, EnvSpec> = {};
  for (const [svc, v] of Object.entries(r.map(top.env, "env"))) {
    if (!NAME.test(svc)) r.bad("env", `${JSON.stringify(svc)} is no service name`);
    env[svc] = envSpec(r, v, `env.${svc}`);
    repo(env[svc].repository, `env.${svc}.repository`);
  }
  if (compose.env) repo(compose.env.repository, "compose.env.repository");

  const d = r.obj(top.data, "data", ["server", "databases", "caches", "template", "class"]);
  let server: DataServer | null = null;
  if (d.server !== undefined && d.server !== null) {
    const s = r.obj(d.server, "data.server", ["engine", "container", "user", "password_secret", "template", "copy"]);
    const eng = r.str(s.engine, "data.server.engine");
    if (eng !== "postgres" && eng !== "mysql" && eng !== "mariadb") r.bad("data.server.engine", "postgres, mysql or mariadb");
    const copy = r.optStr(s.copy, "data.server.copy") ?? "server-side";
    if (copy !== "server-side" && copy !== "dump") r.bad("data.server.copy", "server-side or dump");
    if (eng === "postgres" && s.copy !== undefined) r.bad("data.server.copy", "postgres copies with CREATE DATABASE … TEMPLATE; copy is for mysql and mariadb");
    server = {
      engine: eng as DbEngine,
      container: r.str(s.container, "data.server.container", NAME),
      user: r.optStr(s.user, "data.server.user", /^[A-Za-z0-9_]+$/) ?? (eng === "postgres" ? "postgres" : "root"),
      passwordSecret: r.optStr(s.password_secret, "data.server.password_secret", ENV_KEY),
      template: r.str(s.template, "data.server.template", DB_NAME),
      copy: copy as CopyStrategy,
    };
  }
  let template: TemplateSpec | null = null;
  if (d.template !== undefined && d.template !== null) {
    if (!server) r.bad("data.template", "a template needs data.server");
    const o = r.obj(d.template, "data.template", ["repository", "inputs", "build"]);
    const inputs = r.list(o.inputs, "data.template.inputs").map((x, i) => relPath(r, x, `data.template.inputs[${i}]`));
    if (!inputs.length) r.bad("data.template.inputs", "name the seed and migration paths whose content keys the template");
    const b = r.obj(o.build, "data.template.build", ["service", "command", "database_key"]);
    const command = Array.isArray(b.command) ? b.command.map((p, j) => r.str(p, `data.template.build.command[${j}]`)) : r.str(b.command, "data.template.build.command").split(/\s+/).filter(Boolean);
    template = {
      repository: repo(r.optStr(o.repository, "data.template.repository", NAME), "data.template.repository"),
      inputs,
      build: { service: r.str(b.service, "data.template.build.service", NAME), command, databaseKey: r.str(b.database_key, "data.template.build.database_key", ENV_KEY) },
    };
  }
  const klass = r.optStr(d.class, "data.class");
  if (klass !== null && klass !== "synthetic" && klass !== "real") r.bad("data.class", "synthetic or real");
  const databases = r.list(d.databases, "data.databases").map((x, i) => {
    const o = r.obj(x, `data.databases[${i}]`, ["name", "replaces"]);
    return { name: r.str(o.name, `data.databases[${i}].name`, DB_NAME), replaces: r.optStr(o.replaces, `data.databases[${i}].replaces`, NAME) };
  });
  if (databases.length && !server) r.bad("data.databases", "a database needs data.server");
  const caches = r.list(d.caches, "data.caches").map((x, i) => r.str(x, `data.caches[${i}]`, NAME));

  const links = r.list(top.links, "links").map((x, i) => {
    const o = r.obj(x, `links[${i}]`, ["from", "to", "probe", "timeout"]);
    const probe = Array.isArray(o.probe) ? o.probe.map((p, j) => r.str(p, `links[${i}].probe[${j}]`)) : r.str(o.probe, `links[${i}].probe`).split(/\s+/).filter(Boolean);
    const timeout = o.timeout === undefined ? 60 : Number(o.timeout);
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) r.bad(`links[${i}].timeout`, "seconds, 1 to 3600");
    return { from: r.str(o.from, `links[${i}].from`, NAME), to: r.str(o.to, `links[${i}].to`, NAME), probe, timeoutSec: timeout };
  });

  const checks = r.list(top.checks, "checks").map((x, i): Check => {
    const w = `checks[${i}]`;
    const o = r.obj(x, w, ["path", "status", "text", "location", "timeout", "required"]);
    const p = r.str(o.path, `${w}.path`, ROUTE);
    if (p.includes("//")) r.bad(`${w}.path`, "a path without an empty segment (//)");
    if (!routes.some((rt) => p === rt.path || p.startsWith(rt.path.endsWith("/") ? rt.path : `${rt.path}/`))) r.bad(`${w}.path`, `${p} is behind no gateway route (routes: ${routes.map((rt) => rt.path).join(", ")})`);
    const raw = o.status === undefined ? [200] : Array.isArray(o.status) ? o.status : [o.status];
    const status = raw.map((v) => Number(v));
    if (!status.length || status.some((n) => !Number.isInteger(n) || n < 100 || n > 599)) r.bad(`${w}.status`, "HTTP status codes, 100 to 599");
    const timeout = o.timeout === undefined ? 10 : Number(o.timeout);
    if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) r.bad(`${w}.timeout`, "seconds, 1 to 300");
    const text = o.text === undefined ? null : r.str(o.text, `${w}.text`);
    if (text !== null && (text.length === 0 || text.length > 200)) r.bad(`${w}.text`, "1 to 200 characters");
    const location = o.location === undefined ? null : r.str(o.location, `${w}.location`);
    if (location !== null && !status.some((n) => n >= 300 && n < 400)) r.bad(`${w}.location`, "a location needs a redirect status (3xx) in status");
    return { path: p, status: [...new Set(status)], text, location, timeoutSec: timeout, required: r.bool(o.required, `${w}.required`, true) };
  });

  const switches = parseSwitches(r, top.switches, top.dev_servers, repo);
  const dependencies: Record<string, DependencySpec> = {};
  for (const [svc, v] of Object.entries(r.map(top.dependencies, "dependencies"))) {
    if (!NAME.test(svc)) r.bad("dependencies", `${JSON.stringify(svc)} is no service name`);
    const o = r.obj(v, `dependencies.${svc}`, ["manager", "path"]);
    const manager = r.str(o.manager, `dependencies.${svc}.manager`);
    if (!(MANAGERS as readonly string[]).includes(manager)) r.bad(`dependencies.${svc}.manager`, MANAGERS.join(", "));
    const p = r.str(o.path, `dependencies.${svc}.path`, /^\/[A-Za-z0-9._\/-]+$/);
    dependencies[svc] = { manager: manager as PackageManager, path: p };
  }
  const effects = parseEffects(r, top);
  for (const q of effects.queues.servers) if (!caches.includes(q)) r.bad("queues.servers", `${q} holds queues but is not in data.caches, so environments would share it; list it there (one container per environment)`);

  const l = r.obj(top.lifetime, "lifetime", [...CLOCK_NAMES, "maximum"]);
  const lifetime: Partial<Record<ClockName, string>> = {};
  for (const k of CLOCK_NAMES) if (l[k] !== undefined) lifetime[k] = r.str(l[k], `lifetime.${k}`, CLOCK_VALUE);
  const lifetimeMaximum = l.maximum === undefined ? null : r.str(l.maximum, "lifetime.maximum", /^[1-9]\d*(m|h|d)$/);
  if (lifetimeMaximum && lifetime.lifetime) {
    const max = durationMs(lifetimeMaximum) as number;
    const own = durationMs(lifetime.lifetime);
    if (lifetime.lifetime === "never" || (own !== null && own > max)) r.bad("lifetime.lifetime", `longer than lifetime.maximum (${lifetimeMaximum})`);
  }

  const forbiddenHosts = r.list(top.forbidden_hosts, "forbidden_hosts").map((h, i) => r.str(h, `forbidden_hosts[${i}]`, /^[A-Za-z0-9.-]+$/).toLowerCase());

  const debugKeys = r.list(top.debug_keys, "debug_keys").map((k, i) => r.str(k, `debug_keys[${i}]`, ENV_KEY));

  return { version: MANIFEST_VERSION, file, dir, project, repositories, compose, gateway, env, data: { server, databases, caches, template, class: klass as DataClass | null }, links, checks, switches, dependencies, effects, lifetime, lifetimeMaximum, forbiddenHosts, debugKeys, projectSection };
}

function relPath(r: Reader, v: unknown, where: string): string {
  const p = r.str(v, where);
  if (path.isAbsolute(p) || p.split(/[\\/]/).includes("..")) r.bad(where, "a path inside the repository's tree, without ..");
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function meaning(r: Reader, v: unknown, where: string): Meaning {
  const out: Meaning = {};
  for (const [svc, vals] of Object.entries(r.map(v, where))) {
    if (!NAME.test(svc)) r.bad(where, `${JSON.stringify(svc)} is no service name`);
    if (vals === null || typeof vals !== "object" || Array.isArray(vals)) r.bad(`${where}.${svc}`, `the values one dependent part sees: ${where}: { <service>: { KEY: value } }`);
    out[svc] = {};
    for (const [k, val] of Object.entries(vals as Obj)) {
      if (!ENV_KEY.test(k)) r.bad(`${where}.${svc}`, `${JSON.stringify(k)} is no variable name`);
      if (typeof val !== "string" && typeof val !== "number" && typeof val !== "boolean") r.bad(`${where}.${svc}.${k}`, "expected a text value");
      (out[svc] as Record<string, string>)[k] = String(val);
    }
  }
  return out;
}

function parseSwitches(r: Reader, sw: unknown, dev: unknown, repo: (v: string | null, where: string) => string | null): Record<string, SwitchSpec> {
  const out: Record<string, SwitchSpec> = {};
  for (const [k, v] of Object.entries(r.map(sw, "switches"))) {
    if (!NAME.test(k)) r.bad("switches", `${JSON.stringify(k)} is no switch name`);
    const w = `switches.${k}`;
    const o = r.obj(v, w, ["default", "services", "on", "off", "shared", "own", "requires"]);
    const stack = o.shared !== undefined || o.own !== undefined;
    if (stack && o.on !== undefined) r.bad(w, "a part with its own stack has off, shared and own, not on");
    const values = stack ? ["off", "shared", "own"] : ["on", "off"];
    const dflt = r.optStr(o.default, `${w}.default`) ?? "off";
    if (!values.includes(dflt)) r.bad(`${w}.default`, values.join(" or "));
    const meanings: Record<string, Meaning> = { off: meaning(r, o.off, `${w}.off`) };
    let containers: string[] = [];
    if (stack) {
      const sh = r.obj(o.shared, `${w}.shared`, ["containers", "values"]);
      containers = r.list(sh.containers, `${w}.shared.containers`).map((c, i) => r.str(c, `${w}.shared.containers[${i}]`, NAME));
      if (o.shared !== undefined && o.shared !== null && !containers.length) r.bad(`${w}.shared.containers`, "name the main stack's running containers the environment points at");
      meanings.shared = meaning(r, sh.values, `${w}.shared.values`);
      meanings.own = meaning(r, o.own, `${w}.own`);
    } else meanings.on = meaning(r, o.on, `${w}.on`);
    out[k] = {
      kind: stack ? "stack" : "switch",
      default: dflt,
      values,
      services: r.list(o.services, `${w}.services`).map((s, i) => r.str(s, `${w}.services[${i}]`, NAME)),
      meanings,
      containers,
      requires: r.list(o.requires, `${w}.requires`).map((s, i) => r.str(s, `${w}.requires[${i}]`, NAME)),
      repository: null,
      paths: [],
    };
  }
  for (const [k, v] of Object.entries(r.map(dev, "dev_servers"))) {
    if (!NAME.test(k)) r.bad("dev_servers", `${JSON.stringify(k)} is no name`);
    if (k in out) r.bad("dev_servers", `${k} is also a switch`);
    const w = `dev_servers.${k}`;
    const o = r.obj(v, w, ["repository", "paths", "services", "watch", "built", "requires", "marker"]);
    const paths = r.list(o.paths, `${w}.paths`).map((p, i) => relPath(r, p, `${w}.paths[${i}]`));
    if (!paths.length) r.bad(`${w}.paths`, "name the front-end paths whose change gives this tree its own watcher");
    const services = r.list(o.services, `${w}.services`).map((s, i) => r.str(s, `${w}.services[${i}]`, NAME));
    if (!services.length) r.bad(`${w}.services`, "name the watcher service(s)");
    out[k] = {
      kind: "dev",
      default: "built",
      values: ["built", "watch"],
      services,
      meanings: { built: meaning(r, o.built, `${w}.built`), watch: meaning(r, o.watch, `${w}.watch`) },
      containers: [],
      requires: r.list(o.requires, `${w}.requires`).map((s, i) => r.str(s, `${w}.requires[${i}]`, NAME)),
      repository: repo(r.optStr(o.repository, `${w}.repository`, NAME), `${w}.repository`),
      paths,
      marker: o.marker === undefined ? null : noEmptySegment(r, r.str(o.marker, `${w}.marker`, ROUTE), `${w}.marker`),
    };
  }
  const owner = new Map<string, string>();
  for (const [k, s] of Object.entries(out)) {
    for (const q of s.requires) if (!(q in out)) r.bad(`switches.${k}.requires`, `no switch or dev server ${q}`);
    for (const svc of s.services) {
      const was = owner.get(svc);
      if (was) r.bad(`switches.${k}.services`, `${svc} is also switched by ${was}; a service belongs to one switch`);
      owner.set(svc, k);
    }
  }
  return out;
}

function parseEffects(r: Reader, top: Obj): EffectsSpec {
  const q = r.obj(top.queues, "queues", ["servers", "prefix"]);
  const prefix: Record<string, string[]> = {};
  for (const [svc, keys] of Object.entries(r.map(q.prefix, "queues.prefix"))) {
    if (!NAME.test(svc)) r.bad("queues.prefix", `${JSON.stringify(svc)} is no service name`);
    prefix[svc] = r.list(keys, `queues.prefix.${svc}`).map((k, i) => r.str(k, `queues.prefix.${svc}[${i}]`, ENV_KEY));
  }
  const queues = { servers: r.list(q.servers, "queues.servers").map((x, i) => r.str(x, `queues.servers[${i}]`, NAME)), prefix };

  let mail: EffectsSpec["mail"] = null;
  if (top.mail !== undefined && top.mail !== null) {
    const o = r.obj(top.mail, "mail", ["catcher", "values", "off"]);
    let catcher: { service: string; port: number } | null = null;
    if (o.catcher !== "off") {
      const c = r.obj(o.catcher, "mail.catcher", ["service", "port"]);
      catcher = { service: r.str(c.service, "mail.catcher.service", NAME), port: r.port(c.port, "mail.catcher.port") };
    }
    mail = { catcher, values: meaning(r, o.values, "mail.values"), off: meaning(r, o.off, "mail.off") };
    if (catcher === null && Object.keys(mail.values).length) r.bad("mail.values", "with catcher: off nothing receives mail; say what the parts see in mail.off");
  }

  const ob = r.obj(top.outbound, "outbound", ["catcher", "keys"]);
  let catcher: { service: string; url: string } | null = null;
  if (ob.catcher !== undefined && ob.catcher !== null) {
    const c = r.obj(ob.catcher, "outbound.catcher", ["service", "url"]);
    catcher = { service: r.str(c.service, "outbound.catcher.service", NAME), url: r.str(c.url, "outbound.catcher.url", /^https?:\/\/[A-Za-z0-9._-]+(:\d+)?(\/\S*)?$/) };
  }
  const keys: Record<string, Record<string, "catcher" | "block">> = {};
  for (const [svc, v] of Object.entries(r.map(ob.keys, "outbound.keys"))) {
    if (!NAME.test(svc)) r.bad("outbound.keys", `${JSON.stringify(svc)} is no service name`);
    keys[svc] = {};
    for (const [k, how] of Object.entries(r.map(v, `outbound.keys.${svc}`))) {
      if (!ENV_KEY.test(k)) r.bad(`outbound.keys.${svc}`, `${JSON.stringify(k)} is no variable name`);
      if (how !== "catcher" && how !== "block") r.bad(`outbound.keys.${svc}.${k}`, "catcher or block");
      (keys[svc] as Record<string, "catcher" | "block">)[k] = how;
    }
  }
  return { queues, mail, outbound: { catcher, keys } };
}

export function loadManifest(file: string): Manifest {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = fs.readFileSync(abs, "utf8");
  } catch (e) {
    throw usage(`${abs}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
  return parseManifest(text, abs);
}

/** The main repository's key. */
export const mainRepo = (m: Manifest): string => Object.entries(m.repositories).find(([, r]) => r.main)?.[0] as string;

/**
 * The manifest for `cwd`: `--manifest`, else agent-environment.yml in `cwd` or a
 * folder above it, else in `<repo>-environment/` beside the checkout `cwd` is in.
 */
export function findManifest(cwd: string, explicit?: string): string {
  if (explicit) return path.resolve(cwd, explicit);
  let dir = path.resolve(cwd);
  let checkout: string | null = null;
  for (;;) {
    const p = path.join(dir, MANIFEST_NAME);
    if (fs.existsSync(p)) return p;
    if (checkout === null && fs.existsSync(path.join(dir, ".git"))) checkout = dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (checkout) {
    const main = mainCheckoutOf(checkout);
    const beside = path.join(path.dirname(main), `${path.basename(main)}-environment`, MANIFEST_NAME);
    if (fs.existsSync(beside)) return beside;
  }
  throw usage(`no ${MANIFEST_NAME} in ${cwd} or above, and none in an environment repository beside it; agent-environment init proposes one (or give --manifest <file>)`);
}

/** A tree at `<main>/.worktrees/<name>` belongs to `<main>`. */
export function mainCheckoutOf(dir: string): string {
  const parts = path.resolve(dir).split(path.sep);
  const i = parts.lastIndexOf(".worktrees");
  return i > 0 ? parts.slice(0, i).join(path.sep) || path.sep : path.resolve(dir);
}

/** The tree name of `cwd`: the folder below `.worktrees/`, else main. */
export function treeOf(cwd: string): string {
  const parts = path.resolve(cwd).split(path.sep);
  const i = parts.lastIndexOf(".worktrees");
  return i > 0 && parts[i + 1] ? (parts[i + 1] as string) : "main";
}
