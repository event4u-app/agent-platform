// agent-environment.yml: what Compose cannot say. Parsed with the `yaml`
// package, then checked field by field; an unknown key is refused so a typo
// never silently means "default".
import * as fs from "node:fs";
import * as path from "node:path";

import { parse as parseYaml } from "yaml";

import { refused, usage } from "./errors.js";

export const MANIFEST_NAME = "agent-environment.yml";
export const MANIFEST_VERSION = 1;

export type ClockName = "lifetime" | "retention" | "share";
export const CLOCK_NAMES: readonly ClockName[] = ["lifetime", "retention", "share"];

export interface Repository {
  /** Absolute path of the main checkout. */
  path: string;
  main: boolean;
}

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

export interface GatewaySpec {
  image: string;
  routes: Route[];
}

export type DbEngine = "postgres" | "mysql";

export interface DataServer {
  engine: DbEngine;
  /** The running server container every environment's database lives in; it joins each environment's networks. */
  container: string;
  user: string;
  /** A key of the compose repository's main .env holding the server password. */
  passwordSecret: string | null;
  template: string;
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

/** Phase 6 seam: a part that can be switched, and what the others see while it is off. */
export interface SwitchSpec {
  default: "on" | "off";
  services: string[];
  off: Record<string, string>;
}

export interface Manifest {
  version: number;
  file: string;
  dir: string;
  project: string;
  repositories: Record<string, Repository>;
  compose: { repository: string | null; files: string[]; env: EnvSpec | null };
  gateway: GatewaySpec;
  env: Record<string, EnvSpec>;
  /** `class`: the data class sharing reads (roadmap 8.2); null when the manifest does not say. */
  data: { server: DataServer | null; databases: DatabaseSpec[]; caches: string[]; class: "synthetic" | "real" | null };
  links: Link[];
  switches: Record<string, SwitchSpec>;
  lifetime: Partial<Record<ClockName, string>>;
  /** lifetime.maximum: the longest one run may last (a duration); extending past it is a person's act. */
  lifetimeMaximum: string | null;
  forbiddenHosts: string[];
  /** Keys that switch a service's debug pages on; a share warns while one is on (roadmap 8.4). */
  debugKeys: string[];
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
  constructor(readonly file: string) {}
  bad(where: string, what: string): never {
    throw refused(`${this.file}: ${where}: ${what}`);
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
export function parseManifest(text: string, file: string): Manifest {
  const r = new Reader(file);
  let doc: unknown;
  try {
    doc = parseYaml(text, { prettyErrors: true });
  } catch (e) {
    throw refused(`${file}: not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const top = r.obj(doc, "manifest", ["version", "project", "repositories", "compose", "gateway", "env", "data", "links", "switches", "lifetime", "forbidden_hosts", "debug_keys"]);
  if (top.version !== MANIFEST_VERSION) r.bad("version", `expected ${MANIFEST_VERSION}; this agent-environment reads manifest version ${MANIFEST_VERSION}`);
  const dir = path.dirname(file);
  const project = r.str(top.project, "project", PROJECT_ID);

  const repositories: Record<string, Repository> = {};
  for (const [k, v] of Object.entries(r.map(top.repositories, "repositories"))) {
    if (!NAME.test(k)) r.bad("repositories", `${JSON.stringify(k)} is no repository name`);
    const o = r.obj(v, `repositories.${k}`, ["path", "main"]);
    repositories[k] = { path: path.resolve(dir, r.str(o.path, `repositories.${k}.path`)), main: r.bool(o.main, `repositories.${k}.main`, false) };
  }
  if (Object.keys(repositories).length === 0) repositories.main = { path: dir, main: true };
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

  const d = r.obj(top.data, "data", ["server", "databases", "caches", "class"]);
  const dataClass = r.optStr(d.class, "data.class");
  if (dataClass !== null && dataClass !== "synthetic" && dataClass !== "real") r.bad("data.class", "synthetic or real");
  let server: DataServer | null = null;
  if (d.server !== undefined && d.server !== null) {
    const s = r.obj(d.server, "data.server", ["engine", "container", "user", "password_secret", "template"]);
    const eng = r.str(s.engine, "data.server.engine");
    if (eng !== "postgres" && eng !== "mysql") r.bad("data.server.engine", "postgres or mysql");
    server = {
      engine: eng as DbEngine,
      container: r.str(s.container, "data.server.container", NAME),
      user: r.optStr(s.user, "data.server.user", /^[A-Za-z0-9_]+$/) ?? (eng === "postgres" ? "postgres" : "root"),
      passwordSecret: r.optStr(s.password_secret, "data.server.password_secret", ENV_KEY),
      template: r.str(s.template, "data.server.template", DB_NAME),
    };
  }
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

  const switches: Record<string, SwitchSpec> = {};
  for (const [k, v] of Object.entries(r.map(top.switches, "switches"))) {
    if (!NAME.test(k)) r.bad("switches", `${JSON.stringify(k)} is no switch name`);
    const o = r.obj(v, `switches.${k}`, ["default", "services", "off"]);
    const dflt = r.optStr(o.default, `switches.${k}.default`) ?? "off";
    if (dflt !== "on" && dflt !== "off") r.bad(`switches.${k}.default`, "on or off");
    const off: Record<string, string> = {};
    for (const [ok, ov] of Object.entries(r.map(o.off, `switches.${k}.off`))) off[r.str(ok, `switches.${k}.off`, ENV_KEY)] = String(ov);
    switches[k] = { default: dflt as "on" | "off", services: r.list(o.services, `switches.${k}.services`).map((s, i) => r.str(s, `switches.${k}.services[${i}]`, NAME)), off };
  }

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

  return { version: MANIFEST_VERSION, file, dir, project, repositories, compose, gateway, env, data: { server, databases, caches, class: dataClass as "synthetic" | "real" | null }, links, switches, lifetime, lifetimeMaximum, forbiddenHosts, debugKeys };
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
