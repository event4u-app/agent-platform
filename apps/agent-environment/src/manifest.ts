// The manifest `agent-environment.yml`, schema 1. Strict: an unknown key is an error, so a typo never silently
// switches a part on; keys starting with `x-` are left to their owner. Every
// error names the key path and the line it was read from.
import * as fs from "node:fs";
import * as path from "node:path";
import { isMap, isScalar, isSeq, LineCounter, type Node, parseDocument } from "yaml";

import { notFound, refused } from "./errors.js";
import { insideReal } from "./sources.js";

export const MANIFEST_FILE = "agent-environment.yml";
export const SCHEMA = 1;

/** A project id: the same rule Agent Space uses, so one id names one project everywhere. */
export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** A role, part, service or member name. */
export const NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/;

export type Clock = { readonly ms: number } | "never";

export interface FileRef {
  /** A repository role of `environment.repositories`. */
  readonly repository: string;
  /** A relative path inside that repository; never absolute, never through `..`. */
  readonly path: string;
}

export interface Part {
  readonly repository: string;
  readonly services: readonly string[];
  /** Absent: the part always runs. `on` / `off`: switchable, with this default. */
  readonly switch?: "on" | "off";
  /** The values the other parts see while this part is off. */
  readonly whenOff: Readonly<Record<string, string>>;
}

export interface Member {
  readonly path: string;
  readonly remote?: string;
  readonly branch?: string;
  readonly optional: boolean;
}

export interface Manifest {
  readonly schema: 1;
  readonly name: string;
  /** The folder the manifest was read from; every relative path resolves against it. */
  readonly dir: string;
  /** The `project` section, owned by the environment-repository roadmap (its 1.1); read here only for its members. */
  readonly project?: { readonly main?: string; readonly members: Readonly<Record<string, Member>> };
  readonly environment: {
    /** Role → absolute folder of its main checkout. */
    readonly repositories: Readonly<Record<string, string>>;
    readonly compose: readonly FileRef[];
    readonly parts: Readonly<Record<string, Part>>;
    readonly entry: { readonly routes: Readonly<Record<string, { service: string; port: number }>>; readonly portBase?: number };
    readonly values: readonly { readonly template: FileRef; readonly parts: readonly string[] }[];
    readonly secrets: { readonly from: "main-checkout"; readonly keys: readonly string[] };
    readonly data: { readonly class: "synthetic" | "real" };
    readonly lifetime: { readonly default?: Clock; readonly maximum?: Clock; readonly retention?: Clock; readonly share?: Clock };
  };
}

export interface ManifestError {
  /** Dotted key path, e.g. `environment.parts.gps.switch`. */
  readonly key: string;
  /** 1-based line in the manifest; 0 when the key is missing. */
  readonly line: number;
  readonly message: string;
}

const UNITS: Readonly<Record<string, number>> = { m: 60_000, h: 3_600_000, d: 86_400_000 };

/** `30m`, `8h`, `7d` or `never`. */
export function parseClock(text: string): Clock | null {
  if (text === "never") return "never";
  const m = /^([1-9][0-9]{0,5})([mhd])$/.exec(text);
  return m ? { ms: Number(m[1]) * (UNITS[m[2] as string] as number) } : null;
}

export function formatClock(c: Clock): string {
  if (c === "never") return "never";
  for (const [u, n] of [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000]] as const) if (c.ms % n === 0) return `${c.ms / n}${u}`;
  return `${Math.round(c.ms / 60_000)}m`;
}

class Reader {
  readonly errors: ManifestError[] = [];
  private readonly lines = new LineCounter();
  readonly root: Node | null;

  constructor(text: string) {
    const doc = parseDocument(text, { lineCounter: this.lines, uniqueKeys: true, prettyErrors: false });
    for (const e of doc.errors) this.errors.push({ key: "", line: this.lines.linePos(e.pos[0]).line, message: e.message.split("\n")[0] as string });
    this.root = (doc.contents as Node | null) ?? null;
  }

  line(node: Node | null | undefined): number {
    const at = node?.range?.[0];
    return at === undefined ? 0 : this.lines.linePos(at).line;
  }

  fail(key: string, node: Node | null | undefined, message: string): void {
    this.errors.push({ key, line: this.line(node), message });
  }

  /** The entries of a map node, checking keys against `known` (and `x-` extensions). */
  map(key: string, node: Node | null | undefined, known?: readonly string[]): [string, Node | null, Node][] {
    if (!isMap(node)) {
      this.fail(key, node, "expected a map");
      return [];
    }
    const out: [string, Node | null, Node][] = [];
    for (const pair of node.items) {
      const k = isScalar(pair.key) ? String(pair.key.value) : "";
      const at = key ? `${key}.${k}` : k;
      if (k.startsWith("x-")) continue;
      if (known && !known.includes(k)) {
        this.fail(at, pair.key as Node, `unknown key ${JSON.stringify(k)} (known: ${known.join(", ")})`);
        continue;
      }
      out.push([k, (pair.value as Node | null) ?? null, pair.key as Node]);
    }
    return out;
  }

  get(entries: [string, Node | null, Node][], name: string): Node | null | undefined {
    return entries.find(([k]) => k === name)?.[1];
  }

  str(key: string, node: Node | null | undefined, re?: RegExp): string | undefined {
    if (!isScalar(node) || typeof node.value !== "string" || node.value === "") {
      this.fail(key, node, "expected a non-empty string");
      return undefined;
    }
    if (re && !re.test(node.value)) {
      this.fail(key, node, `${JSON.stringify(node.value)} does not match ${re.source}`);
      return undefined;
    }
    return node.value;
  }

  strings(key: string, node: Node | null | undefined, re?: RegExp): string[] {
    if (!isSeq(node)) {
      this.fail(key, node, "expected a list");
      return [];
    }
    return node.items.flatMap((n, i) => this.str(`${key}[${i}]`, n as Node, re) ?? []);
  }

  clock(key: string, node: Node | null | undefined): Clock | undefined {
    const s = this.str(key, node);
    if (s === undefined) return undefined;
    const c = parseClock(s);
    if (c === null) this.fail(key, node, `${JSON.stringify(s)} is no duration: 30m, 8h, 7d or never`);
    return c ?? undefined;
  }
}

/** A Win32 device name (`con`, `nul.txt`, `COM1`…): Windows opens the device, not a file. */
export const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** A file-name segment every platform reads as written: no device name, no trailing dot or space. */
export function portableSegment(seg: string): boolean {
  return !WINDOWS_DEVICE.test(seg) && !/[. ]$/.test(seg);
}

/** A relative path inside a repository: forward slashes, no `..`, not absolute, no `:` (an NTFS stream), portable segments. */
function cleanRelative(p: string): boolean {
  if (p.startsWith("/") || p.includes(":") || p.includes("\\")) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== ".." && portableSegment(s));
}

/** Sets an own, enumerable property, even one named `__proto__`. */
function put<T>(rec: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(rec, key, { value, enumerable: true, writable: true, configurable: true });
}

function fileRef(r: Reader, key: string, node: Node | null | undefined, roles: ReadonlySet<string>): FileRef | undefined {
  const s = r.str(key, node);
  if (s === undefined) return undefined;
  const at = s.indexOf(":");
  const repository = at > 0 ? s.slice(0, at) : "";
  const rel = at > 0 ? s.slice(at + 1) : "";
  if (!repository || !cleanRelative(rel)) {
    r.fail(key, node, `${JSON.stringify(s)} is no <repository>:<relative path> (forward slashes, no .., no colon, no device name, no segment ending in a dot or space)`);
    return undefined;
  }
  if (!roles.has(repository)) {
    r.fail(key, node, `repository ${JSON.stringify(repository)} is not one of environment.repositories`);
    return undefined;
  }
  return { repository, path: rel };
}

/** Parses manifest text read from `dir`. Never throws on bad input: every problem is an error entry. */
export function parseManifest(text: string, dir: string): { manifest: Manifest | null; errors: ManifestError[] } {
  const r = new Reader(text.replace(/\r\n/g, "\n"));
  if (r.errors.length) return { manifest: null, errors: r.errors };
  const top = r.map("", r.root, ["schema", "name", "project", "environment"]);
  const schemaNode = r.get(top, "schema");
  if (!isScalar(schemaNode) || schemaNode.value !== SCHEMA) r.fail("schema", schemaNode, `schema must be ${SCHEMA}`);
  const name = r.str("name", r.get(top, "name"), PROJECT_ID);

  let project: Manifest["project"];
  const projectNode = r.get(top, "project");
  if (projectNode !== undefined) {
    const p = r.map("project", projectNode, ["main", "members", "modules"]);
    const members: Record<string, Member> = {};
    const membersNode = r.get(p, "members");
    if (membersNode !== undefined) {
      for (const [m, node] of r.map("project.members", membersNode)) {
        if (!NAME.test(m)) r.fail(`project.members.${m}`, node, `${JSON.stringify(m)} is no member name`);
        const f = r.map(`project.members.${m}`, node, ["path", "remote", "branch", "optional", "role"]);
        const mp = r.str(`project.members.${m}.path`, r.get(f, "path"));
        if (mp !== undefined && (path.isAbsolute(mp) || /^[A-Za-z]:/.test(mp))) r.fail(`project.members.${m}.path`, r.get(f, "path"), "a member path is relative to the manifest");
        const remoteNode = r.get(f, "remote");
        const branchNode = r.get(f, "branch");
        const optNode = r.get(f, "optional");
        const remote = remoteNode === undefined ? undefined : r.str(`project.members.${m}.remote`, remoteNode);
        const branch = branchNode === undefined ? undefined : r.str(`project.members.${m}.branch`, branchNode);
        if (optNode !== undefined && !(isScalar(optNode) && typeof optNode.value === "boolean")) r.fail(`project.members.${m}.optional`, optNode, "expected true or false");
        if (mp !== undefined) put(members, m, { path: mp, ...(remote ? { remote } : {}), ...(branch ? { branch } : {}), optional: isScalar(optNode) && optNode.value === true });
      }
    }
    const mainNode = r.get(p, "main");
    const main = mainNode === undefined ? undefined : r.str("project.main", mainNode, NAME);
    if (main !== undefined && !Object.hasOwn(members, main)) r.fail("project.main", mainNode, `main ${JSON.stringify(main)} is no member`);
    project = { ...(main ? { main } : {}), members };
  }

  const e = r.map("environment", r.get(top, "environment"), ["repositories", "compose", "parts", "entry", "values", "secrets", "data", "lifetime"]);
  const repositories: Record<string, string> = {};
  const repoNode = r.get(e, "repositories");
  if (repoNode !== undefined) {
    for (const [role, node] of r.map("environment.repositories", repoNode)) {
      if (!NAME.test(role)) r.fail(`environment.repositories.${role}`, node, `${JSON.stringify(role)} is no role name`);
      const rel = r.str(`environment.repositories.${role}`, node);
      if (rel === undefined) continue;
      if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.startsWith("~")) {
        r.fail(`environment.repositories.${role}`, node, "a repository is given relative to the manifest; an absolute path only works on one machine");
        continue;
      }
      put(repositories, role, path.resolve(dir, rel));
    }
  } else if (project && Object.keys(project.members).length) {
    for (const [m, member] of Object.entries(project.members)) put(repositories, m, path.resolve(dir, member.path));
  } else {
    r.fail("environment.repositories", null, "missing: name each repository's folder, or give project.members");
  }
  const roles = new Set(Object.keys(repositories));

  const composeNode = r.get(e, "compose");
  const compose: FileRef[] = [];
  if (!isSeq(composeNode) || composeNode.items.length === 0) r.fail("environment.compose", composeNode, "expected a list of at least one <repository>:<compose file>");
  else composeNode.items.forEach((n, i) => {
    const f = fileRef(r, `environment.compose[${i}]`, n as Node, roles);
    if (f) compose.push(f);
  });

  const parts: Record<string, Part> = {};
  const seenServices = new Map<string, string>();
  for (const [pn, node] of r.map("environment.parts", r.get(e, "parts"))) {
    const k = `environment.parts.${pn}`;
    if (!NAME.test(pn)) r.fail(k, node, `${JSON.stringify(pn)} is no part name`);
    const f = r.map(k, node, ["repository", "services", "switch", "when_off"]);
    const repository = r.str(`${k}.repository`, r.get(f, "repository"));
    if (repository !== undefined && !roles.has(repository)) r.fail(`${k}.repository`, r.get(f, "repository"), `repository ${JSON.stringify(repository)} is not one of environment.repositories`);
    const services = r.strings(`${k}.services`, r.get(f, "services"), NAME);
    for (const s of services) {
      const other = seenServices.get(s);
      if (other) r.fail(`${k}.services`, r.get(f, "services"), `service ${s} is in part ${other} already`);
      seenServices.set(s, pn);
    }
    const switchNode = r.get(f, "switch");
    let sw: "on" | "off" | undefined;
    if (switchNode !== undefined) {
      const v = isScalar(switchNode) ? switchNode.value : undefined;
      if (v === "on" || v === "off") sw = v;
      else r.fail(`${k}.switch`, switchNode, "expected on or off");
    }
    const whenOff: Record<string, string> = {};
    const whenOffNode = r.get(f, "when_off");
    if (whenOffNode !== undefined) {
      if (sw === undefined) r.fail(`${k}.when_off`, whenOffNode, "when_off belongs to a switchable part");
      for (const [key, v] of r.map(`${k}.when_off`, whenOffNode)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) r.fail(`${k}.when_off.${key}`, v, "expected an env key");
        if (isScalar(v) && (typeof v.value === "string" || typeof v.value === "number")) put(whenOff, key, String(v.value));
        else r.fail(`${k}.when_off.${key}`, v, "expected a string value");
      }
    }
    if (repository !== undefined) put(parts, pn, { repository, services, ...(sw ? { switch: sw } : {}), whenOff });
  }

  const routes: Record<string, { service: string; port: number }> = {};
  let portBase: number | undefined;
  const entryNode = r.get(e, "entry");
  if (entryNode !== undefined) {
    const en = r.map("environment.entry", entryNode, ["routes", "port_base"]);
    for (const [route, node] of r.map("environment.entry.routes", r.get(en, "routes"))) {
      const k = `environment.entry.routes.${route}`;
      if (!route.startsWith("/")) r.fail(k, node, "a route is a path starting with /");
      const target = r.str(k, node);
      const m = target === undefined ? null : /^([a-z0-9][a-z0-9_-]{0,62}):([1-9][0-9]{0,4})$/.exec(target);
      if (target !== undefined && !m) r.fail(k, node, `${JSON.stringify(target)} is no <service>:<container port>`);
      else if (m && Number(m[2]) > 65_535) r.fail(k, node, `container port ${m[2]} is not from 1 to 65535`);
      else if (m) {
        if (!seenServices.has(m[1] as string)) r.fail(k, node, `service ${m[1]} is in no part`);
        put(routes, route, { service: m[1] as string, port: Number(m[2]) });
      }
    }
    const pb = r.get(en, "port_base");
    if (pb !== undefined) {
      if (isScalar(pb) && Number.isInteger(pb.value) && (pb.value as number) >= 1024 && (pb.value as number) <= 64_000) portBase = pb.value as number;
      else r.fail("environment.entry.port_base", pb, "expected a whole number from 1024 to 64000");
    }
  }

  const values: { template: FileRef; parts: string[] }[] = [];
  const valuesNode = r.get(e, "values");
  if (valuesNode !== undefined) {
    if (!isSeq(valuesNode)) r.fail("environment.values", valuesNode, "expected a list");
    else valuesNode.items.forEach((n, i) => {
      const k = `environment.values[${i}]`;
      const f = r.map(k, n as Node, ["template", "parts"]);
      const template = fileRef(r, `${k}.template`, r.get(f, "template"), roles);
      const ps = r.strings(`${k}.parts`, r.get(f, "parts"), NAME);
      for (const p of ps) if (!Object.hasOwn(parts, p)) r.fail(`${k}.parts`, r.get(f, "parts"), `part ${p} is not declared`);
      if (template) values.push({ template, parts: ps });
    });
  }

  let keys: string[] = [];
  const secretsNode = r.get(e, "secrets");
  if (secretsNode !== undefined) {
    const s = r.map("environment.secrets", secretsNode, ["from", "keys"]);
    const from = r.str("environment.secrets.from", r.get(s, "from"));
    if (from !== undefined && from !== "main-checkout") r.fail("environment.secrets.from", r.get(s, "from"), "the only source in schema 1 is main-checkout");
    keys = r.strings("environment.secrets.keys", r.get(s, "keys"), /^[A-Za-z_][A-Za-z0-9_]*$/);
  }

  let dataClass: "synthetic" | "real" = "synthetic";
  const dataNode = r.get(e, "data");
  if (dataNode !== undefined) {
    const d = r.map("environment.data", dataNode, ["class"]);
    const c = r.str("environment.data.class", r.get(d, "class"));
    if (c === "synthetic" || c === "real") dataClass = c;
    else if (c !== undefined) r.fail("environment.data.class", r.get(d, "class"), "expected synthetic or real");
  }

  const lifetime: { default?: Clock; maximum?: Clock; retention?: Clock; share?: Clock } = {};
  const lifeNode = r.get(e, "lifetime");
  if (lifeNode !== undefined) {
    for (const [k, node] of r.map("environment.lifetime", lifeNode, ["default", "maximum", "retention", "share"])) {
      const c = r.clock(`environment.lifetime.${k}`, node);
      if (c !== undefined) lifetime[k as keyof typeof lifetime] = c;
    }
  }

  if (r.errors.length || name === undefined) return { manifest: null, errors: r.errors };
  return {
    manifest: {
      schema: SCHEMA,
      name,
      dir,
      ...(project ? { project } : {}),
      environment: {
        repositories,
        compose,
        parts,
        entry: { routes, ...(portBase !== undefined ? { portBase } : {}) },
        values,
        secrets: { from: "main-checkout", keys },
        data: { class: dataClass },
        lifetime,
      },
    },
    errors: [],
  };
}

/** The manifest at `file` (a file or a folder holding agent-environment.yml); refuses with every error listed. */
export function loadManifest(file: string): Manifest {
  let p = path.resolve(file);
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, MANIFEST_FILE);
  if (!fs.existsSync(p)) throw notFound(`no ${MANIFEST_FILE} at ${p}; agent-environment init proposes one`);
  const dir = path.dirname(fs.realpathSync.native(p));
  const { manifest, errors } = parseManifest(fs.readFileSync(p, "utf8"), dir);
  if (!manifest) {
    const list = errors.map((e) => `  ${path.basename(p)}:${e.line}${e.key ? ` ${e.key}` : ""}: ${e.message}`).join("\n");
    throw refused(`${p} is no valid manifest:\n${list}`, { file: p, errors });
  }
  return manifest;
}

/** The absolute path of a file reference. */
export function refPath(m: Manifest, ref: FileRef): string {
  return path.join(m.environment.repositories[ref.repository] as string, ...ref.path.split("/"));
}


/**
 * The real path of a file reference, refused (exit 2) when it leaves the
 * repository's real path through a symlink. A file that does not exist yet
 * resolves as far as its folders exist, so the caller still reports it missing.
 * Read a referenced file only through this, never through refPath.
 */
export function resolveRef(m: Manifest, ref: FileRef): string {
  const repo = m.environment.repositories[ref.repository] as string;
  const file = refPath(m, ref);
  const real = insideReal(repo, file);
  if (real === null) throw refused(`${ref.repository}:${ref.path} resolves outside its repository (${repo}) through a symlink; nothing is read from there`, { file });
  return fs.existsSync(real) ? real : file;
}
